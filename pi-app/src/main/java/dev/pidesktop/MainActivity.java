package dev.pidesktop;

import androidx.activity.ComponentActivity;
import java.util.Locale;
import android.content.pm.PackageManager;
import android.speech.SpeechRecognizer;
import android.speech.RecognizerIntent;
import android.speech.RecognitionListener;
import android.Manifest;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.DialogInterface;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.provider.Settings;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;
import android.util.JsonReader;
import android.util.JsonWriter;
import android.util.Log;
import android.view.PixelCopy;
import android.view.WindowManager;
import android.view.View;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.JsPromptResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.EditText;
import android.widget.FrameLayout;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.StringWriter;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class MainActivity extends ComponentActivity implements PiService.Listener {

    WebView web;
    NativeDock.Handle dock;
    ComposerGlass.Handle composer;
    View pageBgView;
    private FrameLayout contentRoot;
    boolean predictiveBackOn = true;
    int lastBg = 0xFFF2F3F5;
    private boolean immersive = true;
    boolean themeLight = true;
    PiService service;
    private boolean bound;
    volatile boolean pageReady;
    private volatile boolean pageLoaded;
    private final StringBuilder diag = new StringBuilder();
    int pendingCols = 80;
    int pendingRows = 24;
    volatile boolean wantRpc;
    volatile boolean wantTty;
    volatile boolean wantShell;
    volatile String wantAuth;
    /** Extra parallel slots (1..3) requested while the service was not bound yet. */
    volatile int pendingSlotMask;
    volatile PiCli.Job mcpListJob;
    volatile PiCli.Job mcpLoginJob;
    volatile String mcpLoginName = "";
    /** Pi 运行时正在安装/回退；同一时刻只允许一个，否则两个线程会互相换目录。 */
    volatile boolean piRuntimeBusy;
    private ValueCallback<Uri[]> filePathCallback;
    SpeechRecognizer recognizer;
    android.speech.tts.TextToSpeech tts;
    boolean ttsReady;
    String ttsPending;
    String[] ttsChunks;
    int ttsChunkIndex;
    String ttsUtterBase;
    String pendingShareText;
    boolean pendingShareNew;
    MediaServer mediaServer;
    android.os.PowerManager.WakeLock wakeLock;
    volatile boolean voiceWanted;
    private static final int REQ_PICK_FILE = 1001;
    static final int REQ_CAMERA = 1002;
    static final int REQ_PICK_ATTACH = 1003;
    static final int REQ_AUDIO = 1003;
    static final int REQ_NOTIF = 1004;
    static final int REQ_STORAGE = 1005;
    private final java.util.ArrayList<String> outQueue = new java.util.ArrayList<String>();
    private boolean outScheduled;
    private static final int RPC_FLUSH_MS = 16;
    private static final int RPC_MAX_LINES = 256;
    private static final int RPC_MAX_CHARS = 512 * 1024;
    private final Object rpcLock = new Object();
    @SuppressWarnings("unchecked")
    private final java.util.ArrayDeque<String>[] rpcQueues =
            (java.util.ArrayDeque<String>[]) new java.util.ArrayDeque[PiService.MAX_SLOTS];
    private boolean rpcFlushScheduled;
    final Runnable rpcFlush = new Runnable() {
        @Override public void run() { flushRpcQueues(); }
    };
    final Handler uiHandler = new Handler(Looper.getMainLooper());
    private static final java.util.concurrent.ExecutorService LOG_EXEC =
            new java.util.concurrent.ThreadPoolExecutor(
                    1, 1, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
                    new java.util.concurrent.ArrayBlockingQueue<Runnable>(256),
                    new java.util.concurrent.ThreadFactory() {
                        @Override public Thread newThread(Runnable r) {
                            Thread t = new Thread(r, "pi-ui-log");
                            t.setDaemon(true);
                            return t;
                        }
                    },
                    new java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy());

    private final ServiceConnection conn = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            service = ((PiService.LocalBinder) binder).getService();
            bound = true;
            d("service connected");
            service.setListener(MainActivity.this);
            if (wantAuth != null) {
                service.startOAuth(wantAuth);
                wantAuth = null;
            } else if (wantRpc) {
                service.startRpc();
            } else if (wantShell) {
                service.startShell(pendingCols, pendingRows);
            } else if (wantTty) {
                service.ensureStarted(pendingCols, pendingRows);
            }
            startPendingRpcSlots();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            d("service disconnected");
            service = null;
            bound = false;
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        try {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);
            if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
            else getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION |
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
        } catch (Throwable ignored) { }
        d("onCreate");
        readShareIntent(getIntent());
        installCrashCatcher();
        try {
            android.content.SharedPreferences uiPrefs = getSharedPreferences("pi_ui", MODE_PRIVATE);
            // The HTML shell paints its saved theme before app.js runs; the
            // native surface behind it must start on the same side.
            boolean lastLight = uiPrefs.getBoolean("light", true);
            lastBg = uiPrefs.getInt("bg", lastLight ? 0xFFF2F3F5 : 0xFF111214);
            // Bars and the native dock must start on the saved side too; waiting
            // for the first JS setThemeChrome lets a white dock flash first.
            themeLight = lastLight;
        } catch (Throwable ignored) { }
        getWindow().setBackgroundDrawable(new ColorDrawable(lastBg));

        web = new WebView(this);
        try { web.setFitsSystemWindows(false); } catch (Throwable ignored) { }
        try { web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false); } catch (Throwable ignored) { }
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        // DocumentPicker returns content:// URIs; the renderer must be able to read
        // them or FileReader fails silently and attachments vanish.
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setTextZoom(100);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                d("console: " + cm.message() + " @ " + cm.sourceId() + ":" + cm.lineNumber());
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setPositiveButton("好", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.confirm(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override public void onCancel(DialogInterface d) { result.cancel(); }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.confirm(); }
                        })
                        .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.cancel(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override public void onCancel(DialogInterface d) { result.cancel(); }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue == null ? "" : defaultValue);
                input.setSelection(input.getText().length());
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message == null ? "" : message)
                        .setView(input)
                        .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.confirm(input.getText().toString()); }
                        })
                        .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                            @Override public void onClick(DialogInterface d, int w) { result.cancel(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override public void onCancel(DialogInterface d) { result.cancel(); }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = cb;
                try {
                    Intent i = params.createIntent();
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(i, REQ_PICK_FILE);
                    return true;
                } catch (Throwable t) {
                    filePathCallback = null;
                    return false;
                }
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request == null ? null : request.getUrl();
                String url = uri == null ? "" : uri.toString();
                if (url.startsWith("file:///android_asset/") || url.equals("about:blank")) {
                    return false;
                }
                openExternalUrl(url);
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return true;
                if (url.startsWith("file:///android_asset/") || url.equals("about:blank")) {
                    return false;
                }
                openExternalUrl(url);
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                d("WebView render process gone, restarting activity");
                try {
                    view.stopLoading();
                    view.destroy();
                } catch (Throwable ignored) { }
                web = null;
                try {
                    Intent i = new Intent(MainActivity.this, MainActivity.class);
                    i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                    finish();
                } catch (Throwable t) {
                    d("recover failed: " + t);
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                flushDiag();
                d("page finished: " + url);
                try {
                    float dd = getResources().getDisplayMetrics().density;
                    view.evaluateJavascript(
                        "document.documentElement.classList.add('native-shell');" +
                        "document.body&&document.body.classList.add('native-shell');" +
                        "document.documentElement.style.setProperty('--safe-t','" + (lastSafeTop / dd) + "px');" +
                        "document.documentElement.style.setProperty('--safe-b','" + (lastSafeBottom / dd) + "px');" +
                        "document.documentElement.style.setProperty('--ime-b','" + (lastIme / dd) + "px');", null);
                } catch (Throwable ignored) { }
                try { view.setBackgroundColor(Color.TRANSPARENT); } catch (Throwable ignored) { }
                if (dock != null) dock.refreshLater(900);
                new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        if (!pageReady) {
                            d("page loaded but bridge.ready was not called");
                        }
                    }
                }, 5000);
            }
        });
        web.addJavascriptInterface(new WebBridge(this), "AndroidBridge");
        try { web.setBackgroundColor(android.graphics.Color.TRANSPARENT); } catch (Throwable ignored) { }
        FrameLayout content = new FrameLayout(this);
        content.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        FrameLayout root = new FrameLayout(this);
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override public android.view.WindowInsets onApplyWindowInsets(View v, android.view.WindowInsets insets) {
                int top = 0, bottom = 0, ime = 0;
                try {
                    if (Build.VERSION.SDK_INT >= 30) {
                        android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                        android.graphics.Insets cut = insets.getInsets(android.view.WindowInsets.Type.displayCutout());
                        android.graphics.Insets kb = insets.getInsets(android.view.WindowInsets.Type.ime());
                        top = Math.max(bars.top, cut.top);
                        bottom = bars.bottom;
                        ime = kb.bottom;
                    } else {
                        top = insets.getSystemWindowInsetTop();
                        bottom = insets.getSystemWindowInsetBottom();
                    }
                } catch (Throwable ignored) { }
                lastSafeTop = top; lastSafeBottom = bottom;
                lastIme = ime;
                float d = getResources().getDisplayMetrics().density;
                js("document.documentElement.style.setProperty('--safe-t','" + (top / d) + "px');" +
                   "document.documentElement.style.setProperty('--safe-b','" + (bottom / d) + "px');" +
                   "document.documentElement.style.setProperty('--ime-b','" + (ime / d) + "px');" +
                   "window.piImeInset && window.piImeInset();");
                return insets;
            }
        });
        pageBgView = new View(this);
        pageBgView.setBackgroundColor(lastBg);
        root.addView(pageBgView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        try { composer = ComposerGlass.attach(this, root, web); }
        catch (Throwable t) { d("composer glass attach failed: " + t); }
        root.addView(content, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        applyImmersive();
        contentRoot = content;
        new Thread(new Runnable() {
            @Override public void run() { ensureModelReasoning(); }
        }, "pi-model-reasoning").start();
        installBackHandler();
        showLastCrash();
        try { dock = NativeDock.attach(this, root, web); }
        catch (Throwable t) { d("native dock attach failed: " + t); }
        try { if (composer != null && dock != null) composer.useStyle(dock.styleState()); }
        catch (Throwable t) { d("composer style bind failed: " + t); }
        // Media (video/audio/large images) streams from disk over loopback so the
        // WebView never has to hold a base64 copy of the file.
        try {
            mediaServer = new MediaServer(new File(getFilesDir(), "home/workspace"));
            mediaServer.start();
        } catch (Throwable t) { d("media server start failed: " + t); }
        web.loadUrl("file:///android_asset/index.html");


        try {
            ComponentName cn = startService(new Intent(this, PiService.class));
            d("startService -> " + cn);
        } catch (Throwable t) {
            d("startService failed: " + t);
        }
        try {
            boolean ok = bindService(new Intent(this, PiService.class), conn, Context.BIND_AUTO_CREATE);
            d("bindService -> " + ok);
        } catch (Throwable t) {
            d("bindService failed: " + t);
        }

        if (Build.VERSION.SDK_INT >= 33) {
            try {
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF);
            } catch (Throwable ignored) {
            }
        }
        // 共享存储权限：授予后 Pi 的 shell 工具可以直接读写 /sdcard（含 /sdcard/cccodroid）。
        // 只自动询问一次，之后可在系统面板里手动重试。
        try {
            root.postDelayed(new Runnable() {
                @Override public void run() { maybeRequestStorage(false); }
            }, 1200);
        } catch (Throwable ignored) {
        }
    }

    void maybeRequestStorage(boolean force) {
        try {
            if (checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) return;
            SharedPreferences sp = getSharedPreferences("pi_perms", MODE_PRIVATE);
            if (!force && sp.getBoolean("storage_asked", false)) return;
            sp.edit().putBoolean("storage_asked", true).apply();
            requestStoragePermissions();
        } catch (Throwable ignored) {
        }
    }

    void requestStoragePermissions() {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    requestPermissions(new String[]{
                            Manifest.permission.READ_EXTERNAL_STORAGE,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE
                    }, REQ_STORAGE);
                } catch (Throwable t) {
                    toast("申请存储权限失败：" + t.getMessage());
                }
            }
        });
    }

    void destroyRecognizer() {
        SpeechRecognizer r = recognizer;
        recognizer = null;
        if (r != null) {
            try { r.destroy(); } catch (Throwable ignored) { }
        }
    }

    /** 语音输入语言：设置页可选联合国六种官方语言，默认跟随系统。 */
    private String voiceLanguageTag() {
        try {
            String v = getSharedPreferences("pi_settings", MODE_PRIVATE).getString("voice_lang", "");
            if (v != null && v.matches("^(zh-CN|zh-TW|en-US|ja-JP|ko-KR|fr-FR|ru-RU|es-ES|ar-SA)$")) return v;
        } catch (Throwable ignored) { }
        return Locale.getDefault().toLanguageTag();
    }

    void startVoiceRecognition() {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    if (!SpeechRecognizer.isRecognitionAvailable(MainActivity.this)) {
                        toast("这台设备没有可用的语音识别服务");
                        return;
                    }
                    destroyRecognizer();
                    final SpeechRecognizer rec = SpeechRecognizer.createSpeechRecognizer(MainActivity.this);
                    recognizer = rec;
                    rec.setRecognitionListener(new RecognitionListener() {
                        @Override public void onReadyForSpeech(Bundle params) {}
                        @Override public void onBeginningOfSpeech() {}
                        @Override public void onRmsChanged(float rmsdB) {}
                        @Override public void onBufferReceived(byte[] buffer) {}
                        @Override public void onEndOfSpeech() {}
                        @Override public void onError(int error) {
                            if (!voiceWanted || recognizer != rec) return;
                            voiceWanted = false;
                            destroyRecognizer();
                            js("window.piVoiceError && window.piVoiceError(" + quote("语音识别失败（" + error + "）") + ")");
                        }
                        @Override public void onResults(Bundle results) {
                            if (!voiceWanted || recognizer != rec) return;
                            voiceWanted = false;
                            String text = firstResult(results);
                            destroyRecognizer();
                            js("window.piVoice && window.piVoice(" + quote(text) + ",true)");
                        }
                        @Override public void onPartialResults(Bundle partialResults) {
                            if (!voiceWanted || recognizer != rec) return;
                            String text = firstResult(partialResults);
                            if (text.length() > 0) js("window.piVoice && window.piVoice(" + quote(text) + ",false)");
                        }
                        @Override public void onEvent(int eventType, Bundle params) {}
                    });
                    voiceWanted = true;
                    Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                    i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, voiceLanguageTag());
                    i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, voiceLanguageTag());
                    rec.startListening(i);
                } catch (Throwable t) {
                    voiceWanted = false;
                    destroyRecognizer();
                    toast("语音识别不可用：" + t.getMessage());
                }
            }
        });
    }

    private static String firstResult(Bundle b) {
        if (b == null) return "";
        java.util.ArrayList<String> xs = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (xs == null || xs.isEmpty()) return "";
        return xs.get(0) == null ? "" : xs.get(0);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_NOTIF) {
            if (grantResults != null && grantResults.length > 0 && grantResults[0] != PackageManager.PERMISSION_GRANTED) {
                toast("通知已关闭：后台任务运行时不会显示通知");
            }
            return;
        }
        if (requestCode == REQ_AUDIO) {
            if (grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) startVoiceRecognition();
            else toast("没有录音权限");
            return;
        }
        if (requestCode == REQ_STORAGE) {
            boolean ok = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            toast(ok ? "已授予共享存储权限：Pi 可以读写 /sdcard 了"
                    : "未授予共享存储权限：可在系统面板里重新申请");
            try {
                if (web != null) web.evaluateJavascript(
                        "window.piRefreshSystem && window.piRefreshSystem()", null);
            } catch (Throwable ignored) { }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_PICK_FILE) {
            ValueCallback<Uri[]> cb = filePathCallback;
            filePathCallback = null;
            if (cb != null) cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            return;
        }
        if (requestCode == REQ_PICK_ATTACH) {
            if (resultCode != RESULT_OK || data == null) return;
            final java.util.ArrayList<Uri> uris = new java.util.ArrayList<Uri>();
            try {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    for (int i = 0; i < n; i++) uris.add(data.getClipData().getItemAt(i).getUri());
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
            } catch (Throwable ignored) { }
            if (uris.isEmpty()) return;
            // Stream every picked file straight to disk. Reading it into a byte[]
            // first capped attachments at 20 MB and made a 1 GB video impossible;
            // the chat now refers to the copied path and streams it over the
            // loopback media server.
            new Thread(new Runnable() {
                @Override public void run() {
                    StringWriter sw = new StringWriter();
                    try {
                        JsonWriter w = new JsonWriter(sw);
                        w.beginArray();
                        File dir = new File(getFilesDir(), "home/workspace/.pi-attachments");
                        if (!dir.isDirectory()) dir.mkdirs();
                        for (Uri u : uris) {
                            String name = "attachment";
                            String mime = null;
                            long size = 0;
                            try {
                                mime = getContentResolver().getType(u);
                                android.database.Cursor c = getContentResolver().query(u,
                                        new String[]{android.provider.OpenableColumns.DISPLAY_NAME,
                                                android.provider.OpenableColumns.SIZE}, null, null, null);
                                if (c != null) {
                                    if (c.moveToFirst()) {
                                        int ni = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                                        int si = c.getColumnIndex(android.provider.OpenableColumns.SIZE);
                                        if (ni >= 0) name = c.getString(ni);
                                        if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
                                    }
                                    c.close();
                                }
                            } catch (Throwable ignored) { }
                            String safe = name == null ? "file" : name.replaceAll("[^A-Za-z0-9._-]", "_");
                            if (safe.length() == 0 || safe.length() > 80) safe = "file";
                            File out = new File(dir, System.currentTimeMillis() + "-" + safe);
                            long written = 0;
                            java.io.InputStream in = null;
                            FileOutputStream fo = null;
                            try {
                                in = getContentResolver().openInputStream(u);
                                if (in == null) continue;
                                fo = new FileOutputStream(out);
                                byte[] buf = new byte[128 * 1024];
                                int n;
                                while ((n = in.read(buf)) > 0) {
                                    fo.write(buf, 0, n);
                                    written += n;
                                }
                                fo.flush();
                            } catch (Throwable t) {
                                d("attach copy failed: " + t);
                            } finally {
                                try { if (in != null) in.close(); } catch (Throwable ignored) { }
                                try { if (fo != null) fo.close(); } catch (Throwable ignored) { }
                            }
                            if (written <= 0) { try { out.delete(); } catch (Throwable ignored) { } continue; }
                            if (mime == null) mime = MediaServer.mimeOf(name);
                            w.beginObject();
                            w.name("name").value(name == null ? "attachment" : name);
                            w.name("mime").value(mime);
                            w.name("size").value(written);
                            w.name("path").value(out.getAbsolutePath());
                            w.endObject();
                        }
                        w.endArray();
                        w.close();
                        final String b64 = Base64.encodeToString(sw.toString().getBytes("UTF-8"), Base64.NO_WRAP);
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                js("window.piPickedFiles && window.piPickedFiles('" + b64 + "')");
                            }
                        });
                    } catch (Throwable t) {
                        d("pickAttachment failed: " + t);
                    }
                }
            }, "pi-pick-attach").start();
            return;
        }
        if (requestCode == REQ_CAMERA) {
            if (resultCode == RESULT_OK && data != null) {
                Object o = data.getExtras() == null ? null : data.getExtras().get("data");
                if (o instanceof Bitmap) {
                    try {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        ((Bitmap) o).compress(Bitmap.CompressFormat.JPEG, 82, bos);
                        final String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                js("window.piImage && window.piImage('" + b64 + "','image/jpeg','camera.jpg')");
                            }
                        });
                    } catch (Throwable ignored) {
                    }
                }
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onDestroy() {
        try { if (recognizer != null) { recognizer.destroy(); recognizer = null; } } catch (Throwable ignored) {}
        try { if (tts != null) { tts.stop(); tts.shutdown(); tts = null; } } catch (Throwable ignored) {}
        ttsReady = false;
        ttsPending = null;
        ttsChunks = null;
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); wakeLock = null; } catch (Throwable ignored) {}
        d("onDestroy");
        if (service != null) {
            service.setListener(null);
        }
        // Never stop the service because the Activity is being recreated
        // (rotation, cold start, OEM reclaim): RPC sessions may still be booting.
        // PiService stops itself once every session and slot is idle.
        if (bound) {
            try {
                unbindService(conn);
            } catch (Throwable ignored) {
            }
            bound = false;
        }
        service = null;
        try { if (dock != null) dock.stop(); } catch (Throwable ignored) {}
        try { if (web != null) { web.stopLoading(); web.destroy(); web = null; } } catch (Throwable ignored) {}
        super.onDestroy();
    }

    private int lastSafeTop = 0, lastSafeBottom = 0, lastIme = 0;

    // Immersive full screen: the page owns the whole display; a swipe from an
    // edge brings the transient system bars back.
    void applyImmersive() {
        // Immersive, not "hidden bars": the status/gesture bars stay visible,
        // transparent, and the page paints edge-to-edge behind them.
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                android.view.WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    c.show(android.view.WindowInsets.Type.statusBars()
                            | android.view.WindowInsets.Type.navigationBars());
                    int mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    c.setSystemBarsAppearance(themeLight ? mask : 0, mask);
                }
            } else {
                int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
                if (themeLight) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                getWindow().getDecorView().setSystemUiVisibility(flags);
            }
            if (Build.VERSION.SDK_INT >= 29) {
                getWindow().setNavigationBarContrastEnforced(false);
            }
        } catch (Throwable ignored) { }
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyImmersive();
        if (pageReady) {
            js("window.piSystemThemeChanged && window.piSystemThemeChanged()");
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readShareIntent(intent);
        if (pageReady) {
            js("window.piTakeShare && window.piTakeShare()");
        }
    }

    private void readShareIntent(Intent intent) {
        try {
            if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
            // Only text the user actually chose to share: any app on the device
            // can send ACTION_SEND, and appending its payload straight into the
            // composer let it inject instructions into a message about to be sent.
            String type = intent.getType();
            if (type != null && !type.startsWith("text/")) return;
            CharSequence t = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (t == null) return;
            String s = t.toString().trim();
            if (s.isEmpty()) return;
            if (s.length() > 20000) s = s.substring(0, 20000);
            pendingShareText = s;
            // The user must see where it came from: it lands in a separate
            // draft with an explicit marker, not silently appended.
            pendingShareNew = true;
        } catch (Throwable ignored) { }
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersive();
        PiService.appForeground = true;
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) for (int i = 0; i < PiService.MAX_SLOTS; i++) nm.cancel(9000 + i);
        } catch (Throwable ignored) { }
        try { if (web != null) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false); } catch (Throwable ignored) { }
        if (service != null) {
            service.wake();
        }
        if (pageReady) {
            js("window.piFit()");
            js("window.piOnResume && window.piOnResume()");
        }
    }

    @Override
    protected void onPause() {
        PiService.appForeground = false;
        uiHandler.post(rpcFlush);
        // Keep JS timers alive (background RPC events still need to be parsed),
        // but let the system demote the renderer while we are not visible.
        try { if (web != null) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true); } catch (Throwable ignored) { }
        super.onPause();
    }

    public void nativeTab(final int index) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (web == null) return;
                try { web.evaluateJavascript("window.piNativeTab && window.piNativeTab(" + index + ")", null); }
                catch (Throwable ignored) { }
            }
        });
    }

    void nativeDockSelected(final int index) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (dock != null) { dock.setIndex(index); dock.refreshLater(450); }
            }
        });
    }

    void nativeDockVisible(final boolean visible) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (dock != null) dock.setVisible(visible);
            }
        });
    }

    void nativeDockVisibleNow(final boolean visible) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (dock != null) dock.setVisibleNow(visible);
            }
        });
    }

    /**
     * Older custom-provider entries were written without `reasoning`, so Pi
     * clamped every thinking level to "off". Add the flag and a level map once;
     * the user can still switch thinking off per turn.
     *
     * Old custom providers were also saved without `input: ["text","image"]`,
     * so Pi replaced every attached photo with "(image omitted: model does not
     * support images)" before the model ever saw it. Mark those models as
     * image-capable too — a provider that is not multimodal simply ignores
     * the extra image blocks, while one that is multimodal now gets them.
     */
    @SuppressWarnings("unchecked")
    private void ensureModelReasoning() {
        try {
            File f = new File(getFilesDir(), "home/.pi/agent/models.json");
            if (!f.isFile() || f.length() <= 2 || f.length() > 4L * 1024 * 1024) return;
            Object parsed;
            JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
            try { parsed = readJson(r); } finally { r.close(); }
            if (!(parsed instanceof Map)) return;
            Map<String, Object> root = (Map<String, Object>) parsed;
            Object pobj = root.get("providers");
            if (!(pobj instanceof Map)) return;
            boolean changed = false;
            for (Object pv : ((Map<?, ?>) pobj).values()) {
                if (!(pv instanceof Map)) continue;
                Object mobj = ((Map<?, ?>) pv).get("models");
                if (!(mobj instanceof java.util.List)) continue;
                for (Object mv : (java.util.List<?>) mobj) {
                    if (!(mv instanceof Map)) continue;
                    Map<String, Object> m = (Map<String, Object>) mv;
                    if (!(m.get("reasoning") instanceof Boolean)) {
                        m.put("reasoning", true);
                        changed = true;
                    }
                    // Models saved before the multimodal checkbox existed have
                    // no `input`, which makes Pi erase attached images. Mark
                    // them as image-capable; non-vision endpoints just ignore
                    // the blocks, and the UI text note explains both cases.
                    if (!(m.get("input") instanceof java.util.List)) {
                        java.util.List<String> input = new ArrayList<String>();
                        input.add("text");
                        input.add("image");
                        m.put("input", input);
                        changed = true;
                    }
                    if (!(m.get("thinkingLevelMap") instanceof Map)) {
                        Map<String, Object> tm = new LinkedHashMap<String, Object>();
                        tm.put("off", "none");
                        tm.put("minimal", "minimal");
                        tm.put("low", "low");
                        tm.put("medium", "medium");
                        tm.put("high", "high");
                        tm.put("xhigh", "xhigh");
                        tm.put("max", "max");
                        m.put("thinkingLevelMap", tm);
                        changed = true;
                    }
                }
            }
            if (!changed) return;
            File tmp = new File(f.getParentFile(), "models.json.tmp");
            JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
            w.setIndent("  ");
            try { writeJson(w, root); } finally { w.close(); }
            if (!tmp.renameTo(f)) {
                FileInputStream in = new FileInputStream(tmp);
                FileOutputStream out = new FileOutputStream(f);
                try {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                } finally {
                    in.close();
                    out.close();
                }
                tmp.delete();
            }
        } catch (Throwable t) {
            d("model reasoning migration failed: " + t);
        }
    }

    private void installCrashCatcher() {
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override public void uncaughtException(Thread thread, Throwable e) {
                try {
                    java.io.StringWriter sw = new java.io.StringWriter();
                    e.printStackTrace(new java.io.PrintWriter(sw));
                    java.io.FileOutputStream out = new java.io.FileOutputStream(
                        new java.io.File(getFilesDir(), "last-crash.txt"));
                    out.write(sw.toString().getBytes("UTF-8"));
                    out.close();
                } catch (Throwable ignored) { }
                if (prev != null) prev.uncaughtException(thread, e);
            }
        });
    }

    private void showLastCrash() {
        try {
            final java.io.File f = new java.io.File(getFilesDir(), "last-crash.txt");
            if (!f.isFile()) return;
            byte[] data = new byte[(int) Math.min(f.length(), 60000L)];
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            int n = in.read(data);
            in.close();
            f.delete();
            final String txt = new String(data, 0, Math.max(0, n), "UTF-8");
            if (txt.trim().length() == 0) return;
            new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                @Override public void run() {
                    try {
                        android.widget.TextView tv = new android.widget.TextView(MainActivity.this);
                        tv.setTextSize(10f);
                        tv.setTextIsSelectable(true);
                        tv.setPadding(24, 24, 24, 24);
                        tv.setText(txt);
                        android.widget.ScrollView sv = new android.widget.ScrollView(MainActivity.this);
                        sv.addView(tv);
                        new AlertDialog.Builder(MainActivity.this)
                            .setTitle("上次崩溃日志")
                            .setView(sv)
                            .setPositiveButton("好", null)
                            .show();
                    } catch (Throwable ignored) { }
                }
            }, 1600L);
        } catch (Throwable ignored) { }
    }

    /** System back, wired through the AndroidX dispatcher so Android 13+ can
     *  deliver predictive-back progress and we can drive a real preview. */
    private void installBackHandler() {
        androidx.activity.OnBackPressedCallback cb = new androidx.activity.OnBackPressedCallback(true) {
            @Override public void handleOnBackStarted(androidx.activity.BackEventCompat e) {
            }

            @Override public void handleOnBackProgressed(androidx.activity.BackEventCompat e) {
                if (!predictiveBackOn || contentRoot == null) return;
                float p = Math.max(0f, Math.min(1f, e.getProgress()));
                contentRoot.setTranslationX(p * contentRoot.getWidth() * 0.16f);
                contentRoot.setAlpha(1f - p * 0.22f);
            }

            @Override public void handleOnBackPressed() {
                resetBackPreview();
                doBack();
            }

            @Override public void handleOnBackCancelled() {
                resetBackPreview();
            }
        };
        try {
            getOnBackPressedDispatcher().addCallback(this, cb);
        } catch (Throwable t) {
            d("back dispatcher failed: " + t);
        }
    }

    private void resetBackPreview() {
        if (contentRoot == null) return;
        contentRoot.animate().translationX(0f).alpha(1f).setDuration(160L).start();
    }

    private void doBack() {
        if (web == null) {
            moveTaskToBack(true);
            return;
        }
        try {
            web.evaluateJavascript("window.piBack ? window.piBack() : false", new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (!"true".equals(value)) {
                        moveTaskToBack(true);
                    }
                }
            });
        } catch (Throwable t) {
            moveTaskToBack(true);
        }
    }

    void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (isFinishing() || isDestroyed()) return;
                if (web != null) {
                    try {
                        web.evaluateJavascript(code, null);
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    @Override
    public void onOutput(String b64) {
        boolean schedule = false;
        synchronized (outQueue) {
            outQueue.add(b64);
            if (!outScheduled) {
                outScheduled = true;
                schedule = true;
            }
        }
        if (schedule) uiHandler.postDelayed(flushOutput, 40);
    }

    private final Runnable flushOutput = new Runnable() {
        @Override
        public void run() {
            String[] arr;
            synchronized (outQueue) {
                arr = outQueue.toArray(new String[0]);
                outQueue.clear();
                outScheduled = false;
            }
            if (arr.length == 0) return;
            StringBuilder b = new StringBuilder("window.piWriteMany([");
            for (int i = 0; i < arr.length; i++) {
                if (i > 0) b.append(',');
                b.append('"').append(arr[i]).append('"');
            }
            b.append("])");
            js(b.toString());
        }
    };

    @Override
    public void onBoot(String msg) {
        js("window.piBoot(" + quote(msg) + ")");
    }

    @Override
    public void onState(String state, String detail) {
        js("window.piState(" + quote(state) + "," + quote(detail) + ")");
    }

    @Override
    public void onRpcBoot(int slot, String msg) {
        js("window.piSlotBoot && window.piSlotBoot(" + slot + "," + quote(msg) + ")");
    }

    @Override
    public void onRpcLine(int slot, String b64) {
        if (b64 == null) return;
        if (slot < 0 || slot >= rpcQueues.length) slot = 0;
        boolean schedule = false;
        synchronized (rpcLock) {
            java.util.ArrayDeque<String> q = rpcQueues[slot];
            if (q == null) q = rpcQueues[slot] = new java.util.ArrayDeque<String>();
            q.addLast(b64);
            if (!rpcFlushScheduled) { rpcFlushScheduled = true; schedule = true; }
        }
        if (schedule && pageReady) uiHandler.postDelayed(rpcFlush, RPC_FLUSH_MS);
    }

    /** Main thread. Sends at most one batch per slot per frame. */
    private void flushRpcQueues() {
        if (isFinishing() || isDestroyed() || web == null) { clearRpcQueues(); return; }
        if (!pageReady) {
            synchronized (rpcLock) { rpcFlushScheduled = false; }
            return;
        }
        StringBuilder[] out = new StringBuilder[rpcQueues.length];
        boolean more = false;
        synchronized (rpcLock) {
            rpcFlushScheduled = false;
            for (int s = 0; s < rpcQueues.length; s++) {
                java.util.ArrayDeque<String> q = rpcQueues[s];
                if (q == null || q.isEmpty()) continue;
                StringBuilder b = new StringBuilder(96);
                b.append("window.piSlotRpcMany&&window.piSlotRpcMany(").append(s).append(",[");
                int n = 0, chars = 0;
                while (!q.isEmpty() && n < RPC_MAX_LINES && chars < RPC_MAX_CHARS) {
                    String x = q.pollFirst();
                    if (n++ > 0) b.append(',');
                    b.append('"').append(x).append('"');
                    chars += x.length();
                }
                b.append("])");
                out[s] = b;
                if (!q.isEmpty()) more = true;
            }
            if (more) rpcFlushScheduled = true;
        }
        for (StringBuilder b : out) {
            if (b == null) continue;
            try { web.evaluateJavascript(b.toString(), null); } catch (Throwable ignored) { }
        }
        if (more) uiHandler.post(rpcFlush);
    }

    /** State events must not overtake buffered lines. */
    private void jsAfterRpcFlush(final String code) {
        uiHandler.post(new Runnable() {
            @Override public void run() {
                drainRpcNow();
                if (isFinishing() || isDestroyed() || web == null) return;
                try { web.evaluateJavascript(code, null); } catch (Throwable ignored) { }
            }
        });
    }

    private void drainRpcNow() {
        if (isFinishing() || isDestroyed() || web == null || !pageReady) return;
        for (int guard = 0; guard < 64; guard++) {
            boolean any = false;
            synchronized (rpcLock) {
                for (int s = 0; s < rpcQueues.length; s++) {
                    java.util.ArrayDeque<String> q = rpcQueues[s];
                    if (q != null && !q.isEmpty()) { any = true; break; }
                }
            }
            if (!any) return;
            flushRpcQueues();
        }
    }

    private void clearRpcQueues() {
        synchronized (rpcLock) {
            for (int s = 0; s < rpcQueues.length; s++) {
                if (rpcQueues[s] != null) rpcQueues[s].clear();
            }
            rpcFlushScheduled = false;
        }
    }

    @Override
    public void onRpcLog(int slot, String line) {
        js("window.piSlotLog && window.piSlotLog(" + slot + "," + quote(line) + ")");
    }

    @Override
    public void onRpcState(int slot, String state, String detail) {
        jsAfterRpcFlush("window.piSlotState && window.piSlotState(" + slot + "," + quote(state) + "," + quote(detail) + ")");
    }

    @Override
    public void onAuthLine(String text) {
        js("window.piAuthLine && window.piAuthLine(" + quote(text) + ")");
    }

    @Override
    public void onAuthState(String state, String detail) {
        js("window.piAuthState && window.piAuthState(" + quote(state) + "," + quote(detail) + ")");
    }

    static int clampCols(int c) {
        if (c < 20) return 80;
        if (c > 400) return 400;
        return c;
    }

    static int clampRows(int r) {
        if (r < 5) return 24;
        if (r > 200) return 200;
        return r;
    }

    void flushDiag() {
        String backlog;
        synchronized (diag) {
            backlog = diag.toString();
        }
        if (backlog.length() == 0) return;
        for (String line : backlog.split("\n")) {
            if (line.length() > 0) {
                js("window.piLog && window.piLog(" + quote(line) + ")");
            }
        }
    }

    void sendScreenshot(Bitmap bmp) {
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 88, bos);
            bmp.recycle();
            final String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            js("window.piImage && window.piImage('" + b64 + "','image/jpeg','screenshot.jpg')");
        } catch (Throwable t) {
            toast("截屏处理失败");
        }
    }

    void d(final String s) {
        Log.i("PiDesktop", s);
        final String line = new java.text.SimpleDateFormat("MM-dd HH:mm:ss").format(new java.util.Date()) + " " + s + "\n";
        LOG_EXEC.execute(new Runnable() {
            @Override public void run() {
                try {
                    File dir = new File(getFilesDir(), "logs");
                    if (!dir.isDirectory()) dir.mkdirs();
                    File f = new File(dir, "pi-ui.log");
                    if (f.length() > 512L * 1024L) f.delete();
                    FileOutputStream out = new FileOutputStream(f, true);
                    try { out.write(line.getBytes("UTF-8")); } finally { out.close(); }
                } catch (Throwable ignored) {
                }
            }
        });
        synchronized (diag) {
            diag.append(s).append('\n');
            if (diag.length() > 12000) {
                diag.delete(0, diag.length() - 12000);
            }
        }
        // No per-line evaluateJavascript: the old window.piLog call had no
        // handler and forced a WebView round-trip for every diagnostic line.
    }

    static Object readJson(JsonReader r) throws IOException {
        switch (r.peek()) {
            case BEGIN_OBJECT: {
                Map<String, Object> m = new LinkedHashMap<String, Object>();
                r.beginObject();
                while (r.hasNext()) {
                    String name = r.nextName();
                    m.put(name, readJson(r));
                }
                r.endObject();
                return m;
            }
            case BEGIN_ARRAY: {
                List<Object> list = new ArrayList<Object>();
                r.beginArray();
                while (r.hasNext()) list.add(readJson(r));
                r.endArray();
                return list;
            }
            case STRING:
                return r.nextString();
            case NUMBER:
                return new BigDecimal(r.nextString());
            case BOOLEAN:
                return r.nextBoolean();
            case NULL:
                r.nextNull();
                return null;
            default:
                throw new IOException("unexpected json token");
        }
    }

    static void writeJson(JsonWriter w, Object v) throws IOException {
        if (v == null) {
            w.nullValue();
        } else if (v instanceof Map) {
            w.beginObject();
            for (Object o : ((Map<?, ?>) v).entrySet()) {
                Map.Entry<?, ?> e = (Map.Entry<?, ?>) o;
                w.name(String.valueOf(e.getKey()));
                writeJson(w, e.getValue());
            }
            w.endObject();
        } else if (v instanceof List) {
            w.beginArray();
            for (Object item : (List<?>) v) writeJson(w, item);
            w.endArray();
        } else if (v instanceof Boolean) {
            w.value(((Boolean) v).booleanValue());
        } else if (v instanceof BigDecimal) {
            w.value((BigDecimal) v);
        } else if (v instanceof Number) {
            w.value((Number) v);
        } else {
            w.value(String.valueOf(v));
        }
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> castMap(Object o) {
        return (Map<String, Object>) o;
    }

    static String readText(File f) throws IOException {
        FileInputStream in = new FileInputStream(f);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } finally {
            in.close();
        }
        return new String(out.toByteArray(), "UTF-8");
    }

    private void openExternalUrl(String url) {
        try {
            // Only hand real web/mail links to the system. A page or an
            // extension could otherwise fire intent://, market://, tel: …
            String low = url == null ? "" : url.trim().toLowerCase(java.util.Locale.US);
            if (!(low.startsWith("http://") || low.startsWith("https://") || low.startsWith("mailto:"))) return;
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Throwable ignored) {
        }
    }

    void toast(final String s) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, s, Toast.LENGTH_SHORT).show();
            }
        });
    }

    static String quote(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    b.append("\\\"");
                    break;
                case '\\':
                    b.append("\\\\");
                    break;
                case '\n':
                    b.append("\\n");
                    break;
                case '\r':
                    b.append("\\r");
                    break;
                case '\t':
                    b.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        String h = Integer.toHexString(c);
                        b.append("\\u");
                        for (int k = h.length(); k < 4; k++) b.append('0');
                        b.append(h);
                    } else {
                        b.append(c);
                    }
            }
        }
        return b.append('"').toString();
    }

    /** Starts extra parallel slots that JS asked for before the service finished binding. */
    void startPendingRpcSlots() {
        PiService s = service;
        if (s == null) return;
        int mask = pendingSlotMask;
        pendingSlotMask = 0;
        for (int i = 1; i < PiService.MAX_SLOTS; i++) {
            if ((mask & (1 << i)) != 0) s.startRpcSlot(i);
        }
    }
}
