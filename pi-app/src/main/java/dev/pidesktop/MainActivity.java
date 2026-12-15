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

    private WebView web;
    private NativeDock.Handle dock;
    private ComposerGlass.Handle composer;
    private View pageBgView;
    private FrameLayout contentRoot;
    private boolean predictiveBackOn = true;
    private int lastBg = 0xFFF2F3F5;
    private boolean immersive = true;
    private boolean themeLight = true;
    private PiService service;
    private boolean bound;
    private volatile boolean pageReady;
    private volatile boolean pageLoaded;
    private final StringBuilder diag = new StringBuilder();
    private int pendingCols = 80;
    private int pendingRows = 24;
    private volatile boolean wantRpc;
    private volatile boolean wantTty;
    private volatile boolean wantShell;
    private volatile String wantAuth;
    /** Extra parallel slots (1..3) requested while the service was not bound yet. */
    private volatile int pendingSlotMask;
    private volatile PiCli.Job mcpListJob;
    private volatile PiCli.Job mcpLoginJob;
    private volatile String mcpLoginName = "";
    private ValueCallback<Uri[]> filePathCallback;
    private SpeechRecognizer recognizer;
    private android.speech.tts.TextToSpeech tts;
    private boolean ttsReady;
    private String ttsPending;
    private String[] ttsChunks;
    private int ttsChunkIndex;
    private String ttsUtterBase;
    private String pendingShareText;
    private boolean pendingShareNew;
    private MediaServer mediaServer;
    private android.os.PowerManager.WakeLock wakeLock;
    private volatile boolean voiceWanted;
    private static final int REQ_PICK_FILE = 1001;
    private static final int REQ_CAMERA = 1002;
    private static final int REQ_PICK_ATTACH = 1003;
    private static final int REQ_AUDIO = 1003;
    private static final int REQ_NOTIF = 1004;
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
    private final Runnable rpcFlush = new Runnable() {
        @Override public void run() { flushRpcQueues(); }
    };
    private final Handler uiHandler = new Handler(Looper.getMainLooper());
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
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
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
    }

    private void destroyRecognizer() {
        SpeechRecognizer r = recognizer;
        recognizer = null;
        if (r != null) {
            try { r.destroy(); } catch (Throwable ignored) { }
        }
    }

    private void startVoiceRecognition() {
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
                    i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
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
    private void applyImmersive() {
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

    private void js(final String code) {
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

    private static int clampCols(int c) {
        if (c < 20) return 80;
        if (c > 400) return 400;
        return c;
    }

    private static int clampRows(int r) {
        if (r < 5) return 24;
        if (r > 200) return 200;
        return r;
    }

    private void flushDiag() {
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

    private void sendScreenshot(Bitmap bmp) {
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

    private void d(final String s) {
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

    private static Object readJson(JsonReader r) throws IOException {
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

    private static void writeJson(JsonWriter w, Object v) throws IOException {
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
    private static Map<String, Object> castMap(Object o) {
        return (Map<String, Object>) o;
    }

    private static String readText(File f) throws IOException {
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

    private void toast(final String s) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, s, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private static String quote(String s) {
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
    private void startPendingRpcSlots() {
        PiService s = service;
        if (s == null) return;
        int mask = pendingSlotMask;
        pendingSlotMask = 0;
        for (int i = 1; i < PiService.MAX_SLOTS; i++) {
            if ((mask & (1 << i)) != 0) s.startRpcSlot(i);
        }
    }

    class Bridge {
        @JavascriptInterface
        public void dockSelected(final int index) { nativeDockSelected(index); }

        @JavascriptInterface
        public void dockVisible(final boolean visible) { nativeDockVisible(visible); }

        @JavascriptInterface
        public void dockVisibleNow(final boolean visible) { nativeDockVisibleNow(visible); }

        @JavascriptInterface
        public void dockRefresh() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.refreshLater(60);
                }
            });
        }

        @JavascriptInterface
        public void dockGlass(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.setGlassEnabled(on);
                }
            });
        }

        @JavascriptInterface
        public void dockBlur(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.setBlurEnabled(on);
                }
            });
        }

        @JavascriptInterface
        public void dockFloat(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.setFloatEnabled(on);
                }
            });
        }

        @JavascriptInterface
        public void dockTheme(final boolean dark) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.setThemeDark(dark);
                    if (composer != null) composer.setThemeDark(dark);
                }
            });
        }

        @JavascriptInterface
        public void setDefaultModel(final String provider, final String modelId) {
            getSharedPreferences("pi_settings", MODE_PRIVATE).edit()
                    .putString("default_provider", provider == null ? "" : provider.trim())
                    .putString("default_model", modelId == null ? "" : modelId.trim())
                    .apply();
        }

        @JavascriptInterface
        public void setDockAccent(final String color) {
            final int accent;
            try {
                String s = color == null ? "" : color.trim().replace("#", "");
                // CSS writes #RRGGBBAA; Android wants #AARRGGBB.
                if (s.length() == 8) s = s.substring(6, 8) + s.substring(0, 6);
                else if (s.length() == 6) s = "FF" + s;
                if (s.length() != 8) return;
                accent = (int) Long.parseLong(s, 16);
            } catch (Throwable t) {
                return;
            }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.setAccentColor(accent);
                }
            });
        }

        @JavascriptInterface
        public void notifyDone(final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        android.app.NotificationManager nm =
                            (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                        if (nm == null) return;
                        if (Build.VERSION.SDK_INT >= 26) {
                            android.app.NotificationChannel ch = new android.app.NotificationChannel(
                                "pi_done", "Pi 完成提醒", android.app.NotificationManager.IMPORTANCE_DEFAULT);
                            ch.setDescription("任务完成时提醒");
                            nm.createNotificationChannel(ch);
                        }
                        android.app.Notification.Builder b = Build.VERSION.SDK_INT >= 26
                            ? new android.app.Notification.Builder(MainActivity.this, "pi_done")
                            : new android.app.Notification.Builder(MainActivity.this);
                        b.setSmallIcon(R.drawable.icon)
                         .setContentTitle(title == null ? "Pi" : title)
                         .setContentText(text == null ? "" : text)
                         .setAutoCancel(true);
                        nm.notify((int) (System.currentTimeMillis() & 0xffffff), b.build());
                    } catch (Throwable ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void requestNotifPermission() {
            if (Build.VERSION.SDK_INT >= 33) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try { requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF); }
                        catch (Throwable ignored) { }
                    }
                });
            }
        }

        @JavascriptInterface
        public void setPredictiveBack(final boolean on) {
            predictiveBackOn = on;
        }

        @JavascriptInterface
        public void pageBg(final String color) {
            final int c;
            try {
                c = android.graphics.Color.parseColor(color.trim());
            } catch (Throwable t) {
                return;
            }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pageBgView != null) pageBgView.setBackgroundColor(c);
                    if (dock != null) dock.setPageBg(c);
                    if (composer != null) composer.setPageBg(c);
                }
            });
        }

        @JavascriptInterface
        public void composerRect(final double l, final double t, final double w,
                                 final double h, final double r, final boolean vis) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (composer != null) {
                        composer.setRect((float) l, (float) t, (float) w, (float) h, (float) r, vis);
                    }
                }
            });
        }

        @JavascriptInterface
        public void composerRefresh() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (composer != null) composer.refreshLater(60);
                }
            });
        }

        @JavascriptInterface
        public String glassGet() {
            try { return dock != null ? dock.glassJson() : "{}"; } catch (Throwable t) { return "{}"; }
        }

        @JavascriptInterface
        public void glassApply(final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.glassApply(json);
                }
            });
        }

        @JavascriptInterface
        public void glassSave() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.glassSave();
                }
            });
        }

        @JavascriptInterface
        public void glassRevert() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.glassRevert();
                }
            });
        }

        @JavascriptInterface
        public void glassReset() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.glassReset();
                }
            });
        }

        @JavascriptInterface
        public void glassPreset(final String name) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (dock != null) dock.glassPreset(name);
                }
            });
        }

        @JavascriptInterface
        public boolean nativeDockEnabled() { return true; }

        @JavascriptInterface
        public void ready(final int cols, final int rows) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pageReady = true;
                    uiHandler.post(rpcFlush);
                    pendingCols = clampCols(cols);
                    pendingRows = clampRows(rows);
                    flushDiag();
                    d("bridge ready " + pendingCols + "x" + pendingRows);
                    if (service != null) {
                        if (wantAuth != null) { service.startOAuth(wantAuth); wantAuth = null; }
                        if (wantRpc) service.startRpc();
                        if (wantShell) service.startShell(pendingCols, pendingRows);
                        else if (wantTty) service.ensureStarted(pendingCols, pendingRows);
                        startPendingRpcSlots();
                    }
                }
            });
        }

        @JavascriptInterface
        public void startOAuth(final String provider) {
            wantRpc = false;
            wantTty = false;
            wantShell = false;
            PiService s = service;
            if (s == null) {
                wantAuth = provider;
                toast("服务连上后会自动开始登录");
                return;
            }
            s.startOAuth(provider);
            d("startOAuth " + provider);
        }

        @JavascriptInterface
        public void authInput(final String text) {
            PiService s = service;
            if (s != null) s.authInput(text);
        }

        @JavascriptInterface
        public void authCancel() {
            PiService s = service;
            if (s != null) s.authCancel();
            d("authCancel");
        }

        @JavascriptInterface
        public String saveApiKey(final String provider, final String key) {
            if (provider == null || !provider.matches("[a-z0-9-]+")) {
                return "error: 无效的 provider";
            }
            if (key == null || key.trim().length() == 0) {
                return "error: API Key 不能为空";
            }
            try {
                File dir = new File(getFilesDir(), "home/.pi/agent");
                if (!dir.isDirectory() && !dir.mkdirs()) {
                    return "error: 无法创建配置目录";
                }
                File f = new File(dir, "auth.json");
                Map<String, Object> root = new LinkedHashMap<String, Object>();
                if (f.isFile() && f.length() > 0) {
                    JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                    Object parsed;
                    try {
                        parsed = readJson(r);
                    } finally {
                        r.close();
                    }
                    if (parsed instanceof Map) {
                        //noinspection unchecked
                        root = (Map<String, Object>) parsed;
                    }
                }
                Map<String, Object> cred = new LinkedHashMap<String, Object>();
                cred.put("type", "api_key");
                cred.put("key", key.trim());
                root.put(provider, cred);

                File tmp = new File(dir, "auth.json.tmp");
                JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
                w.setIndent("  ");
                try {
                    writeJson(w, root);
                } finally {
                    w.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                return "ok";
            } catch (Throwable t) {
                return "error: " + t.getMessage();
            }
        }

        private String firstUserText(File f) {
            java.io.BufferedReader br = null;
            try {
                br = new java.io.BufferedReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                String line;
                int lines = 0;
                long chars = 0;
                while ((line = br.readLine()) != null && lines++ < 600 && chars < 262144) {
                    chars += line.length();
                    int rm = line.indexOf("\"role\":\"user\"");
                    if (rm < 0) rm = line.indexOf("\"role\": \"user\"");
                    if (rm < 0) continue;
                    int ti = line.indexOf("\"text\":\"", rm);
                    if (ti < 0) ti = line.indexOf("\"content\":\"", rm);
                    if (ti < 0) continue;
                    int start = line.indexOf(':', ti) + 2;
                    StringBuilder sb = new StringBuilder();
                    boolean esc = false;
                    for (int i = start; i < line.length() && sb.length() < 120; i++) {
                        char c = line.charAt(i);
                        if (esc) {
                            if (c == 'n' || c == 'r' || c == 't') sb.append(' ');
                            else if (c == 'u' && i + 4 < line.length()) {
                                try { sb.append((char) Integer.parseInt(line.substring(i + 1, i + 5), 16)); i += 4; } catch (Throwable ignored) { }
                            } else sb.append(c);
                            esc = false;
                        } else if (c == '\\') {
                            esc = true;
                        } else if (c == '"') {
                            break;
                        } else {
                            sb.append(c);
                        }
                    }
                    String s = sb.toString().replace('\n', ' ').trim();
                    if (s.length() > 64) s = s.substring(0, 64) + "…";
                    if (s.length() > 0) return s;
                }
            } catch (Throwable ignored) {
            } finally {
                try { if (br != null) br.close(); } catch (Throwable ignored) { }
            }
            return "";
        }

        @JavascriptInterface
        public String listSessions() {
            try {
                File dir = new File(getFilesDir(), "home/.pi/chat-sessions");
                java.util.List<File> files = new java.util.ArrayList<File>();
                collectSessionFiles(dir, files, 1);
                java.util.Collections.sort(files, new Comparator<File>() {
                    @Override
                    public int compare(File a, File b) {
                        return Long.compare(b.lastModified(), a.lastModified());
                    }
                });
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int n = 0;
                for (File f : files) {
                    if (f == null || !f.isFile() || !f.getName().endsWith(".jsonl")) continue;
                    if (n++ >= 500) break;
                    String label = "";
                    try {
                        FileInputStream in = new FileInputStream(f);
                        byte[] buf = new byte[8192];
                        int len = in.read(buf);
                        in.close();
                        if (len > 0) {
                            String head = new String(buf, 0, len, "UTF-8");
                            int keyAt = head.indexOf("\"sessionName\"");
                            if (keyAt >= 0) {
                                int q1 = head.indexOf('"', keyAt + 13);
                                int q2 = q1 >= 0 ? head.indexOf('"', q1 + 1) : -1;
                                if (q2 > q1 + 1) {
                                    label = head.substring(q1 + 1, Math.min(q2, q1 + 81));
                                }
                            }
                        }
                    } catch (Throwable ignored) {
                    }
                    String custom = getSharedPreferences("pi_session_names", MODE_PRIVATE)
                            .getString(f.getAbsolutePath(), "");
                    if (custom != null && custom.length() > 0) label = custom;
                    if (label.length() == 0) label = firstUserText(f);
                    if (label.length() == 0) {
                        java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("MM-dd HH:mm");
                        label = "新会话 · " + fmt.format(new java.util.Date(f.lastModified()));
                    }
                    int slot = sessionSlot(f, dir);
                    // Keep the label identical to the top slot chip. The slot
                    // number travels separately so the drawer can badge it.
                    w.beginObject();
                    w.name("path").value(f.getAbsolutePath());
                    w.name("name").value(label);
                    w.name("slot").value(slot);
                    w.name("time").value(f.lastModified());
                    w.name("size").value(f.length());
                    w.endObject();
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String renameSession(final String path, final String name) {
            try {
                File f = new File(path == null ? "" : path);
                if (!f.isFile() || !f.getName().endsWith(".jsonl")) return "{\"ok\":false,\"error\":\"会话不存在\"}";
                SharedPreferences.Editor ed = getSharedPreferences("pi_session_names", MODE_PRIVATE).edit();
                if (name == null || name.trim().length() == 0) ed.remove(f.getAbsolutePath());
                else ed.putString(f.getAbsolutePath(), name.trim());
                ed.apply();
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"重命名失败\"}";
            }
        }

        @JavascriptInterface
        public String shareSession(final String path) {
            try {
                File f = new File(path == null ? "" : path);
                File root = new File(getFilesDir(), "home/.pi/chat-sessions");
                String rp = root.getCanonicalPath(), fp = f.getCanonicalPath();
                if (!fp.startsWith(rp + File.separator) || !f.isFile()) return "{\"ok\":false,\"error\":\"会话不存在\"}";
                int limit = (int) Math.min(f.length(), 1024 * 1024);
                byte[] data = new byte[limit];
                FileInputStream in = new FileInputStream(f);
                int off = 0;
                try {
                    while (off < limit) {
                        int n = in.read(data, off, limit - off);
                        if (n <= 0) break;
                        off += n;
                    }
                } finally {
                    in.close();
                }
                String text = "Pi 会话 " + f.getName() + "\n\n" + new String(data, 0, off, "UTF-8");
                final String shareText = text;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try {
                            Intent i = new Intent(Intent.ACTION_SEND);
                            i.setType("text/plain");
                            i.putExtra(Intent.EXTRA_SUBJECT, "Pi 会话");
                            i.putExtra(Intent.EXTRA_TEXT, shareText);
                            startActivity(Intent.createChooser(i, "分享会话"));
                        } catch (Throwable ignored) {
                        }
                    }
                });
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"分享失败\"}";
            }
        }

        @JavascriptInterface
        public String deleteSession(final String path) {
            try {
                File f = new File(path == null ? "" : path);
                File root = new File(getFilesDir(), "home/.pi/chat-sessions");
                String rp = root.getCanonicalPath();
                String fp = f.getCanonicalPath();
                if (!fp.startsWith(rp + File.separator) || !f.getName().endsWith(".jsonl")) {
                    return "{\"ok\":false,\"error\":\"路径不在会话目录里\"}";
                }
                if (!f.delete()) return "{\"ok\":false,\"error\":\"删除失败\"}";
                // Pi keeps sidecar artifacts next to the .jsonl under the same
                // basename; deleting only the file left those directories forever.
                String base = f.getName();
                if (base.endsWith(".jsonl")) base = base.substring(0, base.length() - 6);
                File side = new File(f.getParentFile(), base);
                if (side.isDirectory()) deleteTree(side);
                getSharedPreferences("pi_session_names", MODE_PRIVATE).edit().remove(f.getAbsolutePath()).apply();
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"删除失败\"}";
            }
        }

        private static void collectSessionFiles(File dir, java.util.List<File> out, int depth) {
            File[] fs = dir.listFiles();
            if (fs == null) return;
            for (File f : fs) {
                if (f.isFile() && f.getName().endsWith(".jsonl")) out.add(f);
                else if (f.isDirectory() && depth > 0 && !f.getName().startsWith(".")) {
                    collectSessionFiles(f, out, depth - 1);
                }
            }
        }

        private static int sessionSlot(File f, File root) {
            try {
                String parent = f.getParentFile().getName();
                if (parent.startsWith("parallel-")) {
                    return Integer.parseInt(parent.substring("parallel-".length()));
                }
            } catch (Throwable ignored) {
            }
            return 0;
        }

        private static void deleteTree(File f) {
            if (f == null || !f.exists()) return;
            if (f.isDirectory()) {
                File[] kids = f.listFiles();
                if (kids != null) for (File k : kids) deleteTree(k);
            }
            f.delete();
        }

        private File workspaceRoot() {
            File base = new File(getFilesDir(), "home/workspace");
            if (!base.isDirectory()) base.mkdirs();
            String rel = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
            try {
                File f = new File(base, rel == null ? "" : rel);
                String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
                if ((fp.equals(bp) || fp.startsWith(bp + File.separator)) && (f.isDirectory() || f.mkdirs())) return f;
            } catch (Throwable ignored) {
            }
            return base;
        }

        private File safeWorkspaceFile(String rel) {
            try {
                String s = rel == null ? "" : rel.trim();
                if (s.startsWith("/")) {
                    // Tools report the files they wrote as absolute paths (cwd is the
                    // workspace). Resolve those against the whole workspace instead of
                    // joining them onto the current project dir, which made every
                    // artifact click fail with "文件不存在". Absolute access stays
                    // inside home/workspace so .pi credentials remain unreachable.
                    File workspace = new File(getFilesDir(), "home/workspace");
                    File f = new File(s);
                    String wp = workspace.getCanonicalPath();
                    String fp = f.getCanonicalPath();
                    if (!fp.equals(wp) && !fp.startsWith(wp + File.separator)) return null;
                    return f;
                }
                File root = workspaceRoot();
                File f = new File(root, s);
                String rp = root.getCanonicalPath();
                String fp = f.getCanonicalPath();
                if (!fp.equals(rp) && !fp.startsWith(rp + File.separator)) return null;
                return f;
            } catch (Throwable t) {
                return null;
            }
        }

        @JavascriptInterface
        public String listFiles(final String rel) {
            try {
                File dir = safeWorkspaceFile(rel);
                if (dir == null || !dir.isDirectory()) return "[]";
                File[] files = dir.listFiles();
                if (files == null) return "[]";
                Arrays.sort(files, new Comparator<File>() {
                    @Override
                    public int compare(File a, File b) {
                        if (a.isDirectory() != b.isDirectory()) return a.isDirectory() ? -1 : 1;
                        return a.getName().compareToIgnoreCase(b.getName());
                    }
                });
                String base = rel == null ? "" : rel;
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int n = 0;
                for (File f : files) {
                    if (n++ >= 500) break;
                    String name = f.getName();
                    String path = base.length() == 0 ? name : base + "/" + name;
                    w.beginObject();
                    w.name("name").value(name);
                    w.name("path").value(path);
                    w.name("dir").value(f.isDirectory());
                    w.name("size").value(f.isDirectory() ? 0 : f.length());
                    w.name("time").value(f.lastModified());
                    w.endObject();
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String mediaUrl(final String rel) {
            // Returns a loopback URL that streams the file with Range support, so
            // <video>/<audio> can seek in a 1 GB file without loading it into JS.
            try {
                if (mediaServer == null) return "";
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return "";
                return mediaServer.urlFor(f);
            } catch (Throwable t) {
                return "";
            }
        }

        /**
         * Decode an image file at a bounded size and return it as base64 JPEG.
         * The model needs the bytes inline, but a 12 MP phone photo must never
         * travel as-is: downscale and re-encode so a 1 GB attachment still works.
         */
        @JavascriptInterface
        public String prepareImage(final String rel, final int maxPx) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                int max = Math.max(256, Math.min(maxPx <= 0 ? 1568 : maxPx, 2048));
                android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                android.graphics.BitmapFactory.decodeFile(f.getAbsolutePath(), bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return fileError("不是图片");
                int sample = 1;
                while (bounds.outWidth / (sample * 2) >= max && bounds.outHeight / (sample * 2) >= max) sample *= 2;
                android.graphics.BitmapFactory.Options opts = new android.graphics.BitmapFactory.Options();
                opts.inSampleSize = sample;
                android.graphics.Bitmap bm = android.graphics.BitmapFactory.decodeFile(f.getAbsolutePath(), opts);
                if (bm == null) return fileError("解码失败");
                int longest = Math.max(bm.getWidth(), bm.getHeight());
                if (longest > max) {
                    float sc = (float) max / longest;
                    android.graphics.Bitmap small = android.graphics.Bitmap.createScaledBitmap(bm,
                            Math.max(1, Math.round(bm.getWidth() * sc)),
                            Math.max(1, Math.round(bm.getHeight() * sc)), true);
                    if (small != bm) bm.recycle();
                    bm = small;
                }
                java.io.ByteArrayOutputStream bout = new java.io.ByteArrayOutputStream();
                bm.compress(android.graphics.Bitmap.CompressFormat.JPEG, 86, bout);
                int w = bm.getWidth(), h = bm.getHeight();
                bm.recycle();
                StringWriter sw = new StringWriter();
                JsonWriter wj = new JsonWriter(sw);
                wj.beginObject();
                wj.name("ok").value(true);
                wj.name("mime").value("image/jpeg");
                wj.name("width").value(w);
                wj.name("height").value(h);
                wj.name("data").value(Base64.encodeToString(bout.toByteArray(), Base64.NO_WRAP));
                wj.endObject(); wj.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError("图片处理失败：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String mediaInfo(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                android.media.MediaMetadataRetriever mm = new android.media.MediaMetadataRetriever();
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                long durationMs = 0, w0 = 0, h0 = 0;
                try {
                    mm.setDataSource(f.getAbsolutePath());
                    durationMs = num(mm.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION));
                    w0 = num(mm.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                    h0 = num(mm.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                    String rot = mm.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
                    if (("90".equals(rot) || "270".equals(rot)) && w0 > 0 && h0 > 0) {
                        long tmp = w0; w0 = h0; h0 = tmp;
                    }
                } catch (Throwable ignored) {
                } finally {
                    try { mm.release(); } catch (Throwable ignored) { }
                }
                w.beginObject();
                w.name("ok").value(true);
                w.name("name").value(f.getName());
                w.name("size").value(f.length());
                w.name("mime").value(MediaServer.mimeOf(f.getName()));
                w.name("durationMs").value(durationMs);
                w.name("width").value(w0);
                w.name("height").value(h0);
                w.name("url").value(mediaServer == null ? "" : mediaServer.urlFor(f));
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError("读取媒体信息失败：" + t.getMessage());
            }
        }

        private long num(String s) {
            try { return s == null ? 0 : Long.parseLong(s.trim()); } catch (Throwable t) { return 0; }
        }

        /**
         * Extract evenly spaced frames to .pi-attachments/frames and return their
         * paths. The model cannot watch a video, so a short film is handed over
         * as a handful of stills plus its metadata.
         */
        @JavascriptInterface
        public String videoFrames(final String rel, final int count, final int maxPx) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                int n = Math.max(1, Math.min(count <= 0 ? 6 : count, 12));
                int max = Math.max(240, Math.min(maxPx <= 0 ? 1024 : maxPx, 1600));
                File dir = new File(getFilesDir(), "home/workspace/.pi-attachments/frames");
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建抽帧目录");
                android.media.MediaMetadataRetriever mm = new android.media.MediaMetadataRetriever();
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                try {
                    mm.setDataSource(f.getAbsolutePath());
                    long durationMs = num(mm.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION));
                    w.beginObject();
                    w.name("ok").value(true);
                    w.name("durationMs").value(durationMs);
                    w.name("frames").beginArray();
                    String base = f.getName().replaceAll("[^A-Za-z0-9._-]", "_");
                    for (int i = 0; i < n; i++) {
                        long atUs = durationMs <= 0 ? 0 : (durationMs * 1000L * (i * 2 + 1)) / (2L * n);
                        android.graphics.Bitmap bm = null;
                        if (Build.VERSION.SDK_INT >= 27) {
                            try {
                                bm = mm.getScaledFrameAtTime(atUs, android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC, max, max);
                            } catch (Throwable ignored) { }
                        }
                        if (bm == null) bm = mm.getFrameAtTime(atUs, android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                        if (bm == null) continue;
                        int longest = Math.max(bm.getWidth(), bm.getHeight());
                        if (longest > max) {
                            float sc = (float) max / longest;
                            android.graphics.Bitmap small = android.graphics.Bitmap.createScaledBitmap(bm,
                                    Math.max(1, Math.round(bm.getWidth() * sc)),
                                    Math.max(1, Math.round(bm.getHeight() * sc)), true);
                            if (small != bm) bm.recycle();
                            bm = small;
                        }
                        File out = new File(dir, System.currentTimeMillis() + "-" + i + "-" + base + ".jpg");
                        FileOutputStream fo = new FileOutputStream(out);
                        try {
                            bm.compress(android.graphics.Bitmap.CompressFormat.JPEG, 88, fo);
                        } finally {
                            try { fo.close(); } catch (Throwable ignored) { }
                            bm.recycle();
                        }
                        w.beginObject();
                        w.name("path").value(out.getAbsolutePath());
                        w.name("atMs").value(atUs / 1000L);
                        w.endObject();
                    }
                    w.endArray();
                    w.endObject(); w.close();
                    return sw.toString();
                } finally {
                    try { mm.release(); } catch (Throwable ignored) { }
                }
            } catch (Throwable t) {
                return fileError("抽帧失败：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String imageThumb(final String rel, final int maxPx) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                int max = Math.max(64, Math.min(maxPx <= 0 ? 360 : maxPx, 1024));
                android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                android.graphics.BitmapFactory.decodeFile(f.getAbsolutePath(), bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return fileError("不是图片");
                int sample = 1;
                while (bounds.outWidth / (sample * 2) >= max && bounds.outHeight / (sample * 2) >= max) sample *= 2;
                android.graphics.BitmapFactory.Options opts = new android.graphics.BitmapFactory.Options();
                opts.inSampleSize = sample;
                android.graphics.Bitmap src = android.graphics.BitmapFactory.decodeFile(f.getAbsolutePath(), opts);
                if (src == null) return fileError("解码失败");
                float scale = Math.min(1f, (float) max / Math.max(src.getWidth(), src.getHeight()));
                int w = Math.max(1, Math.round(src.getWidth() * scale));
                int h = Math.max(1, Math.round(src.getHeight() * scale));
                android.graphics.Bitmap out = android.graphics.Bitmap.createScaledBitmap(src, w, h, true);
                if (out != src) src.recycle();
                java.io.ByteArrayOutputStream bout = new java.io.ByteArrayOutputStream();
                out.compress(android.graphics.Bitmap.CompressFormat.JPEG, 82, bout);
                out.recycle();
                StringWriter sw = new StringWriter();
                JsonWriter wj = new JsonWriter(sw);
                wj.beginObject();
                wj.name("ok").value(true);
                wj.name("mime").value("image/jpeg");
                wj.name("width").value(w);
                wj.name("height").value(h);
                wj.name("data").value(Base64.encodeToString(bout.toByteArray(), Base64.NO_WRAP));
                wj.endObject(); wj.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError("缩略图失败：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String resolveFile(final String raw) {
            try {
                String p = raw == null ? "" : raw.trim();
                if (p.startsWith("file://")) p = p.substring(7);
                if (p.startsWith("~/")) p = p.substring(2);
                File f = safeWorkspaceFile(p);
                if (f != null && f.isFile()) return f.getCanonicalPath();
                // A relative path may have been recorded against the project
                // root while the file browser now points at another project.
                f = safeWorkspaceFile(p.startsWith("./") ? p.substring(2) : p);
                if (f != null && f.isFile()) return f.getCanonicalPath();
                File ws = new File(getFilesDir(), "home/workspace");
                f = safeWorkspaceFile(new File(ws, p).getAbsolutePath());
                if (f != null && f.isFile()) return f.getCanonicalPath();
                // Last resort: newest file with the same basename.
                String base = new File(p).getName();
                if (base.length() > 0) {
                    java.util.List<File> found = new java.util.ArrayList<File>();
                    findByName(ws, base, 0, 4, found);
                    if (found.size() == 1) {
                        File only = safeWorkspaceFile(found.get(0).getAbsolutePath());
                        if (only != null && only.isFile()) return only.getCanonicalPath();
                    }
                    // Multiple same-name files: do not silently open the newest
                    // unrelated project file. Let the UI say it is missing.
                    return "";
                }
                return "";
            } catch (Throwable t) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean cancelSubagent(final String runId, final int index) {
            // Per-child stop for the subagent extension: drop a marker file in
            // the control directory; the extension polls it and terminates
            // only that child process group.
            try {
                if (runId == null || !runId.matches("[A-Za-z0-9_-]{1,80}")) return false;
                if (index < 0 || index > 7) return false;
                File root = new File(getFilesDir(), "control/subagents");
                String prefix = root.getCanonicalPath() + File.separator;
                File dir = new File(root, runId);
                if (!dir.getCanonicalPath().startsWith(prefix)) return false;
                if (!dir.isDirectory() && !dir.mkdirs()) return false;
                File marker = new File(dir, "task-" + index + ".cancel");
                return marker.createNewFile() || marker.isFile();
            } catch (Throwable t) {
                return false;
            }
        }

        private static void findByName(File dir, String name, int depth, int maxDepth, java.util.List<File> out) {
            if (dir == null || depth > maxDepth || out.size() > 200) return;
            File[] kids = dir.listFiles();
            if (kids == null) return;
            for (File k : kids) {
                if (k.isFile() && k.getName().equals(name)) out.add(k);
                else if (k.isDirectory() && !k.getName().startsWith(".")) findByName(k, name, depth + 1, maxDepth, out);
            }
        }

        private static boolean zipNameUnsafe(String name) {
            if (name == null || name.isEmpty()) return true;
            String n = name.replace('\\', '/');
            if (n.startsWith("/") || n.indexOf(':') >= 0) return true;
            for (String seg : n.split("/")) if (seg.equals("..")) return true;
            return false;
        }

        @JavascriptInterface
        public String pdfInfo(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("PDF 不存在");
                android.os.ParcelFileDescriptor pfd = android.os.ParcelFileDescriptor.open(
                        f, android.os.ParcelFileDescriptor.MODE_READ_ONLY);
                android.graphics.pdf.PdfRenderer r = new android.graphics.pdf.PdfRenderer(pfd);
                try {
                    return "{\"ok\":true,\"pages\":" + r.getPageCount() + "}";
                } finally { r.close(); pfd.close(); }
            } catch (Throwable t) {
                return fileError("无法打开 PDF：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String pdfPage(final String rel, final int index, final int maxPx) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("PDF 不存在");
                android.os.ParcelFileDescriptor pfd = android.os.ParcelFileDescriptor.open(
                        f, android.os.ParcelFileDescriptor.MODE_READ_ONLY);
                android.graphics.pdf.PdfRenderer r = new android.graphics.pdf.PdfRenderer(pfd);
                try {
                    int n = r.getPageCount();
                    if (n <= 0) return fileError("PDF 没有页面");
                    int i = Math.max(0, Math.min(n - 1, index));
                    android.graphics.pdf.PdfRenderer.Page p = r.openPage(i);
                    try {
                        int limit = Math.max(400, Math.min(2400, maxPx));
                        float scale = Math.min(1f, (float) limit / Math.max(p.getWidth(), p.getHeight()));
                        int w = Math.max(1, Math.round(p.getWidth() * scale));
                        int h = Math.max(1, Math.round(p.getHeight() * scale));
                        android.graphics.Bitmap bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888);
                        android.graphics.Canvas c = new android.graphics.Canvas(bmp);
                        c.drawColor(android.graphics.Color.WHITE);
                        android.graphics.Matrix m = new android.graphics.Matrix();
                        m.setScale(scale, scale);
                        p.render(bmp, null, m, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                        bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 92, bos);
                        bmp.recycle();
                        String b64 = android.util.Base64.encodeToString(bos.toByteArray(), android.util.Base64.NO_WRAP);
                        return "{\"ok\":true,\"page\":" + i + ",\"pages\":" + n + ",\"data\":\"" + b64 + "\"}";
                    } finally { p.close(); }
                } finally { r.close(); pfd.close(); }
            } catch (Throwable t) {
                return fileError("PDF 渲染失败：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String listArchive(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("压缩包不存在");
                java.util.zip.ZipFile z = new java.util.zip.ZipFile(f);
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject(); w.name("ok").value(true); w.name("entries").beginArray();
                try {
                    java.util.Enumeration<? extends java.util.zip.ZipEntry> en = z.entries();
                    int n = 0;
                    while (en.hasMoreElements() && n++ < 1000) {
                        java.util.zip.ZipEntry e = en.nextElement();
                        if (zipNameUnsafe(e.getName())) continue;
                        w.beginObject();
                        w.name("name").value(e.getName());
                        w.name("size").value(Math.max(0, e.getSize()));
                        w.name("dir").value(e.isDirectory());
                        w.endObject();
                    }
                } finally { z.close(); }
                w.endArray(); w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError("无法读取压缩包：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String extractArchive(final String rel, final String destRel) {
            try {
                File src = safeWorkspaceFile(rel);
                if (src == null || !src.isFile()) return fileError("压缩包不存在");
                String base = src.getName();
                int dot = base.lastIndexOf('.');
                if (dot > 0) base = base.substring(0, dot);
                String dest = (destRel == null || destRel.trim().isEmpty())
                        ? "extracted/" + base : destRel.trim();
                File outDir = safeWorkspaceFile(dest);
                if (outDir == null) return fileError("目标目录不在工作区里");
                if (!outDir.isDirectory() && !outDir.mkdirs()) return fileError("无法创建目标目录");
                String prefix = outDir.getCanonicalPath() + File.separator;
                long total = 0; int files = 0;
                boolean aborted = false;
                final long limit = 300L * 1024 * 1024;
                java.util.zip.ZipFile z = new java.util.zip.ZipFile(src);
                try {
                    java.util.Enumeration<? extends java.util.zip.ZipEntry> en = z.entries();
                    int guard = 0;
                    while (!aborted && en.hasMoreElements() && guard++ < 5000) {
                        java.util.zip.ZipEntry e = en.nextElement();
                        String name = e.getName();
                        if (zipNameUnsafe(name)) continue;
                        File out = new File(outDir, name);
                        if (!out.getCanonicalPath().startsWith(prefix)) continue;
                        if (e.isDirectory()) { out.mkdirs(); continue; }
                        File parent = out.getParentFile();
                        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) continue;
                        // Check the budget BEFORE writing: the old code wrote first
                        // and only then broke the inner loop, so the outer loop kept
                        // creating entries and blew past the 300 MB cap.
                        if (total >= limit) { aborted = true; break; }
                        java.io.InputStream in = z.getInputStream(e);
                        java.io.FileOutputStream os = new java.io.FileOutputStream(out);
                        try {
                            byte[] buf = new byte[65536]; int r;
                            while ((r = in.read(buf)) > 0) {
                                if (total + r > limit) { aborted = true; break; }
                                total += r;
                                os.write(buf, 0, r);
                            }
                        } finally { try { in.close(); } catch (Throwable ignored) { } try { os.close(); } catch (Throwable ignored) { } }
                        if (aborted) { try { out.delete(); } catch (Throwable ignored) { } break; }
                        files++;
                    }
                } finally { z.close(); }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject(); w.name("ok").value(true);
                w.name("dir").value(dest); w.name("files").value(files); w.name("bytes").value(total);
                w.name("truncated").value(aborted);
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError("解压失败：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String readFile(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                long size = f.length();
                String name = f.getName();
                String lower = name.toLowerCase(java.util.Locale.US);
                boolean image = lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                        || lower.endsWith(".gif") || lower.endsWith(".webp") || lower.endsWith(".bmp")
                        || lower.endsWith(".svg") || lower.endsWith(".ico");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("path").value(rel == null ? "" : rel);
                w.name("name").value(name);
                w.name("size").value(size);
                if (image) {
                    if (size > 12L * 1024 * 1024) {
                        w.endObject(); w.close(); return fileError("图片太大（超过 12 MB）");
                    }
                    byte[] data = new byte[(int) size];
                    FileInputStream in = new FileInputStream(f);
                    int off = 0;
                    try {
                        while (off < data.length) {
                            int n = in.read(data, off, data.length - off);
                            if (n <= 0) break;
                            off += n;
                        }
                    } finally {
                        in.close();
                    }
                    String mime = lower.endsWith(".png") ? "image/png"
                            : lower.endsWith(".gif") ? "image/gif"
                            : lower.endsWith(".webp") ? "image/webp"
                            : lower.endsWith(".bmp") ? "image/bmp"
                            : lower.endsWith(".svg") ? "image/svg+xml"
                            : lower.endsWith(".ico") ? "image/x-icon" : "image/jpeg";
                    w.name("type").value("image");
                    w.name("mime").value(mime);
                    w.name("data").value(Base64.encodeToString(data, Base64.NO_WRAP));
                } else {
                    int limit = (int) Math.min(size, 1024 * 1024);
                    byte[] data = new byte[limit];
                    FileInputStream in = new FileInputStream(f);
                    int off = 0;
                    try {
                        while (off < limit) {
                            int n = in.read(data, off, limit - off);
                            if (n <= 0) break;
                            off += n;
                        }
                    } finally {
                        in.close();
                    }
                    w.name("type").value("text");
                    w.name("truncated").value(size > limit);
                    w.name("content").value(new String(data, 0, off, "UTF-8"));
                }
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String mkdir(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null) return fileError("路径不在工作区里");
                if (f.isDirectory()) return "{\"ok\":true}";
                if (!f.mkdirs()) return fileError("无法创建文件夹");
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public boolean fileExists(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                return f != null && f.isFile();
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public String deleteFile(final String rel) {
            try {
                File ws = new File(getFilesDir(), "home/workspace");
                File f = safeWorkspaceFile(rel);
                if (f == null) return fileError("路径不在工作区里");
                if (f.getCanonicalPath().equals(ws.getCanonicalPath())) return fileError("不能删除工作区根目录");
                if (!f.exists() && !isLink(f)) return fileError("文件不存在");
                long freed = deleteNoFollow(f);
                return "{\"ok\":true,\"freed\":" + freed + "}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String shareFile(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("文件不存在");
                if (f.length() > 2L * 1024 * 1024 * 1024) return fileError("文件超过 2 GB");
                android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(
                        MainActivity.this, "dev.pidesktop.files", f);
                String n = f.getName().toLowerCase(java.util.Locale.US);
                String mime = n.endsWith(".png") ? "image/png" : n.endsWith(".jpg") || n.endsWith(".jpeg") ? "image/jpeg"
                        : n.endsWith(".gif") ? "image/gif" : n.endsWith(".webp") ? "image/webp"
                        : n.endsWith(".pdf") ? "application/pdf" : n.endsWith(".zip") ? "application/zip"
                        : n.endsWith(".apk") ? "application/vnd.android.package-archive"
                        : n.endsWith(".mp4") ? "video/mp4" : n.endsWith(".mp3") ? "audio/mpeg"
                        : n.endsWith(".json") ? "application/json" : "application/octet-stream";
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_STREAM, uri);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(i, "分享文件"));
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError("分享失败：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String installApk(final String rel) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null || !f.isFile()) return fileError("APK 不存在");
                if (!f.getName().toLowerCase(java.util.Locale.US).endsWith(".apk")) return fileError("不是 APK 文件");
                android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(
                        MainActivity.this, "dev.pidesktop.files", f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError("无法打开安装器：" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String saveFile(final String rel, final String text) {
            try {
                File f = safeWorkspaceFile(rel);
                if (f == null) return fileError("路径不在工作区里");
                if (text != null && text.length() > 5 * 1024 * 1024) return fileError("文件太大（超过 5 MB）");
                File parent = f.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) return fileError("无法创建目录");
                File tmp = new File(f.getAbsolutePath() + ".tmp");
                FileOutputStream out = new FileOutputStream(tmp);
                try {
                    out.write((text == null ? "" : text).getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("size").value(f.length());
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private String fileError(String msg) {
            try {
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(false);
                w.name("error").value(msg == null ? "读取失败" : msg);
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"读取失败\"}";
            }
        }

        @JavascriptInterface
        public String saveCustomProvider(final String id, final String name, final String baseUrl,
                                         final String api, final String key, final String modelsCsv,
                                         final int contextWindow) {
            if (id == null || !id.matches("[a-z0-9][a-z0-9-]{0,40}")) {
                return "error: 标识只能用 a-z、0-9 和 -";
            }
            if (baseUrl == null || !(baseUrl.startsWith("http://") || baseUrl.startsWith("https://"))) {
                return "error: 接口地址要以 http:// 或 https:// 开头";
            }
            if (!("openai-completions".equals(api) || "anthropic-messages".equals(api)
                    || "openai-responses".equals(api))) {
                return "error: 不支持的协议";
            }
            java.util.List<String> mids = new ArrayList<String>();
            if (modelsCsv != null) {
                for (String s : modelsCsv.split("[,\\n]")) {
                    s = s.trim();
                    if (s.length() > 0 && !mids.contains(s)) mids.add(s);
                    if (mids.size() >= 50) break;
                }
            }
            if (mids.isEmpty()) return "error: 至少填一个模型 ID";
            try {
                File dir = new File(getFilesDir(), "home/.pi/agent");
                if (!dir.isDirectory() && !dir.mkdirs()) return "error: 无法创建配置目录";
                File f = new File(dir, "models.json");
                Map<String, Object> root = new LinkedHashMap<String, Object>();
                if (f.isFile() && f.length() > 0) {
                    JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                    Object parsed;
                    try {
                        parsed = readJson(r);
                    } finally {
                        r.close();
                    }
                    if (parsed instanceof Map) {
                        //noinspection unchecked
                        root = (Map<String, Object>) parsed;
                    }
                }
                if (!root.containsKey("$schema")) {
                    root.put("$schema", "https://pi.dev/schemas/models.schema.json");
                }
                Object pobj = root.get("providers");
                Map<String, Object> providers;
                if (pobj instanceof Map) {
                    //noinspection unchecked
                    providers = (Map<String, Object>) pobj;
                } else {
                    providers = new LinkedHashMap<String, Object>();
                    root.put("providers", providers);
                }
                Map<String, Object> prov = new LinkedHashMap<String, Object>();
                if (name != null && name.trim().length() > 0) prov.put("name", name.trim());
                prov.put("baseUrl", baseUrl.trim());
                prov.put("api", api);
                prov.put("authHeader", api.startsWith("openai"));
                String k = key == null ? "" : key.trim();
                if (k.length() == 0) {
                    Object oldProv = providers.get(id);
                    if (oldProv instanceof Map) {
                        Object oldKey = ((Map<?, ?>) oldProv).get("apiKey");
                        if (oldKey instanceof String && ((String) oldKey).trim().length() > 0) {
                            k = ((String) oldKey).trim();
                        }
                    }
                }
                prov.put("apiKey", k.length() > 0 ? k : "local");
                java.util.List<Object> models = new ArrayList<Object>();
                for (String mid : mids) {
                    Map<String, Object> m = new LinkedHashMap<String, Object>();
                    m.put("id", mid);
                    m.put("name", mid);
                    if (contextWindow > 0) m.put("contextWindow", contextWindow);
                    // Custom endpoints were silently clamped to "off" because Pi
                    // only offers thinking levels for models marked reasoning.
                    m.put("reasoning", true);
                    Map<String, Object> tmap = new LinkedHashMap<String, Object>();
                    tmap.put("off", "none");
                    tmap.put("minimal", "minimal");
                    tmap.put("low", "low");
                    tmap.put("medium", "medium");
                    tmap.put("high", "high");
                    tmap.put("xhigh", "xhigh");
                    tmap.put("max", "max");
                    m.put("thinkingLevelMap", tmap);
                    models.add(m);
                }
                prov.put("models", models);
                providers.put(id, prov);

                File tmp = new File(dir, "models.json.tmp");
                JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
                w.setIndent("  ");
                try {
                    writeJson(w, root);
                } finally {
                    w.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                return "ok";
            } catch (Throwable t) {
                return "error: " + t.getMessage();
            }
        }

        @JavascriptInterface
        public void openOAuth(final String url) {
            if (url == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(MainActivity.this, OAuthActivity.class);
                        i.putExtra("url", url);
                        startActivity(i);
                    } catch (Throwable t) {
                        toast("无法打开登录页");
                    }
                }
            });
        }

        @JavascriptInterface
        public void startRpc() {
            wantRpc = true;
            wantTty = false;
            wantShell = false;
            wantAuth = null;
            PiService s = service;
            if (s != null) s.startRpc();
            d("startRpc");
        }

        @JavascriptInterface
        public void restartRpc() {
            wantRpc = true;
            wantTty = false;
            wantShell = false;
            wantAuth = null;
            PiService s = service;
            if (s != null) s.restartRpc();
            d("restartRpc");
        }

        @JavascriptInterface
        public void startRpcSlot(final int slot) {
            if (slot < 0 || slot >= PiService.MAX_SLOTS) return;
            wantRpc = true;
            wantTty = false;
            wantShell = false;
            wantAuth = null;
            PiService s = service;
            if (s != null) s.startRpcSlot(slot);
            else pendingSlotMask |= (1 << slot);
            d("startRpcSlot " + slot);
        }

        @JavascriptInterface
        public void restartRpcSlot(final int slot) {
            if (slot < 0 || slot >= PiService.MAX_SLOTS) return;
            wantRpc = true;
            wantTty = false;
            wantShell = false;
            wantAuth = null;
            PiService s = service;
            if (s != null) s.restartRpcSlot(slot);
            else pendingSlotMask |= (1 << slot);
            d("restartRpcSlot " + slot);
        }

        @JavascriptInterface
        public void stopRpcSlot(final int slot) {
            PiService s = service;
            if (s != null) s.stopRpcSlot(slot);
            pendingSlotMask &= ~(1 << slot);
            d("stopRpcSlot " + slot);
        }

        @JavascriptInterface
        public int getParallelSlots() {
            int n;
            try {
                n = getSharedPreferences("pi_settings", MODE_PRIVATE).getInt("parallel_slots", 1);
            } catch (Throwable t) {
                n = 1;
            }
            if (n < 1) return 1;
            return Math.min(n, PiService.MAX_SLOTS);
        }

        @JavascriptInterface
        public int setParallelSlots(final int n) {
            int v = n;
            if (v < 1) v = 1;
            if (v > PiService.MAX_SLOTS) v = PiService.MAX_SLOTS;
            getSharedPreferences("pi_settings", MODE_PRIVATE).edit().putInt("parallel_slots", v).apply();
            d("setParallelSlots " + v);
            return v;
        }

        @JavascriptInterface
        public void startTty(final int cols, final int rows) {
            wantRpc = false;
            wantTty = true;
            wantShell = false;
            wantAuth = null;
            pendingCols = clampCols(cols);
            pendingRows = clampRows(rows);
            PiService s = service;
            if (s != null) s.ensureStarted(pendingCols, pendingRows);
            d("startTty " + pendingCols + "x" + pendingRows);
        }

        @JavascriptInterface
        public void startVoice() {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(new Runnable() { @Override public void run() {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
                }});
                return;
            }
            startVoiceRecognition();
        }

        @JavascriptInterface
        public void stopVoice() {
            voiceWanted = false;
            runOnUiThread(new Runnable() { @Override public void run() {
                try { if (recognizer != null) recognizer.stopListening(); } catch (Throwable ignored) {}
                destroyRecognizer();
            }});
        }

        @JavascriptInterface
        public void captureScreen() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        final int w = web == null ? 0 : web.getWidth();
                        final int h = web == null ? 0 : web.getHeight();
                        if (w <= 0 || h <= 0) { toast("截屏失败：界面还没准备好"); return; }
                        final Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                        if (Build.VERSION.SDK_INT >= 26) {
                            PixelCopy.request(getWindow(), bmp, new PixelCopy.OnPixelCopyFinishedListener() {
                                @Override public void onPixelCopyFinished(int result) {
                                    if (result == PixelCopy.SUCCESS) sendScreenshot(bmp);
                                    else { bmp.recycle(); toast("截屏失败（" + result + "）"); }
                                }
                            }, uiHandler);
                        } else {
                            toast("系统版本不支持截屏");
                        }
                    } catch (Throwable t) {
                        toast("截屏失败：" + t.getMessage());
                    }
                }
            });
        }

        // A native picker that returns the bytes to JS. The WebView <input type=file>
// path depends on onShowFileChooser and silently does nothing on some ROMs;
// this works everywhere and lets the composer show image thumbnails.
        @JavascriptInterface
        public void pickAttachment() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        i.addCategory(Intent.CATEGORY_OPENABLE);
                        i.setType("*/*");
                        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        startActivityForResult(i, REQ_PICK_ATTACH);
                    } catch (Throwable t) {
                        toast("打不开文件选择器：" + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void workStatus(final String text) {
            try { if (service != null) service.setWorkStatus(text); } catch (Throwable ignored) { }
        }

        @JavascriptInterface
        public void setAwake(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        if (on) {
                            if (wakeLock == null) {
                                android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
                                if (pm == null) return;
                                wakeLock = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "pi:turn");
                                wakeLock.setReferenceCounted(false);
                            }
                            // Re-acquire on every turn: the 30-minute timeout is
                            // per acquire, so a long session must renew it.
                            if (wakeLock.isHeld()) wakeLock.release();
                            wakeLock.acquire(30 * 60 * 1000L);
                        } else if (wakeLock != null && wakeLock.isHeld()) {
                            wakeLock.release();
                        }
                    } catch (Throwable ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void speak(final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    String t = text == null ? "" : text.trim();
                    if (t.isEmpty()) { stopSpeak(); return; }
                    // Keep the whole reply; speakPending() splits it into chunks
                    // the platform TTS engine actually accepts (usually 4000).
                    ttsPending = t.length() > 30000 ? t.substring(0, 30000) : t;
                    if (tts == null) {
                        tts = new android.speech.tts.TextToSpeech(MainActivity.this, new android.speech.tts.TextToSpeech.OnInitListener() {
                            @Override public void onInit(int status) {
                                if (tts == null) return; // activity already destroyed
                                if (status != android.speech.tts.TextToSpeech.SUCCESS) {
                                    // Allow a later tap to retry instead of staying dead.
                                    try { tts.shutdown(); } catch (Throwable ignored) { }
                                    tts = null;
                                    ttsReady = false;
                                    js("window.piTtsDone && window.piTtsDone()");
                                    return;
                                }
                                ttsReady = true;
                                try { tts.setLanguage(java.util.Locale.getDefault()); } catch (Throwable ignored) { }
                                tts.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                                    @Override public void onStart(String id) { }
                                    @Override public void onDone(final String id) {
                                        runOnUiThread(new Runnable() { @Override public void run() {
                                            if (ttsUtterBase != null && id != null && id.startsWith(ttsUtterBase)) {
                                                ttsChunkIndex++;
                                                speakNextChunk();
                                            }
                                        }});
                                    }
                                    @Override public void onError(final String id) {
                                        runOnUiThread(new Runnable() { @Override public void run() {
                                            ttsChunks = null;
                                            js("window.piTtsDone && window.piTtsDone()");
                                        }});
                                    }
                                });
                                speakPending();
                            }
                        });
                    } else if (ttsReady) {
                        speakPending();
                    }
                }
            });
        }

        private void speakPending() {
            if (!ttsReady || tts == null || ttsPending == null) return;
            String t = ttsPending;
            ttsPending = null;
            int max = 3500;
            try {
                int m = tts.getMaxSpeechInputLength();
                if (m > 500) max = Math.max(500, Math.min(3500, m - 300));
            } catch (Throwable ignored) { }
            java.util.List<String> parts = splitTtsText(t, max);
            if (parts.isEmpty()) { js("window.piTtsDone && window.piTtsDone()"); return; }
            ttsChunks = parts.toArray(new String[0]);
            ttsChunkIndex = 0;
            ttsUtterBase = "pi-" + System.currentTimeMillis() + "-";
            speakNextChunk();
        }

        private void speakNextChunk() {
            if (tts == null || !ttsReady || ttsChunks == null) {
                js("window.piTtsDone && window.piTtsDone()");
                return;
            }
            if (ttsChunkIndex >= ttsChunks.length) {
                ttsChunks = null;
                js("window.piTtsDone && window.piTtsDone()");
                return;
            }
            try {
                tts.speak(ttsChunks[ttsChunkIndex], android.speech.tts.TextToSpeech.QUEUE_FLUSH,
                        null, ttsUtterBase + ttsChunkIndex);
            } catch (Throwable t) {
                ttsChunks = null;
                js("window.piTtsDone && window.piTtsDone()");
            }
        }

        private static java.util.List<String> splitTtsText(String text, int max) {
            java.util.List<String> out = new java.util.ArrayList<String>();
            String s = text == null ? "" : text.trim();
            while (!s.isEmpty()) {
                if (s.length() <= max) { out.add(s); break; }
                int cut = max;
                // Prefer a sentence boundary in the last fifth of the window.
                int floor = Math.max(1, max - max / 5);
                for (int i = max - 1; i >= floor; i--) {
                    char c = s.charAt(i);
                    if (c == '。' || c == '！' || c == '？' || c == '!' || c == '?' || c == ';' || c == '；' || c == '\n') {
                        cut = i + 1;
                        break;
                    }
                }
                if (cut <= 0) cut = max;
                String part = s.substring(0, cut).trim();
                if (!part.isEmpty()) out.add(part);
                s = s.substring(cut).trim();
            }
            return out;
        }

        @JavascriptInterface
        public void stopSpeak() {
            ttsPending = null;
            ttsChunks = null;
            runOnUiThread(new Runnable() { @Override public void run() {
                try { if (tts != null) tts.stop(); } catch (Throwable ignored) { }
            }});
        }

        @JavascriptInterface
        public String takeSharedText() {
            String t = pendingShareText;
            pendingShareText = null;
            return t == null ? "" : t;
        }

        @JavascriptInterface
        public boolean takeSharedIsNew() {
            boolean n = pendingShareNew;
            pendingShareNew = false;
            return n;
        }

        @JavascriptInterface
        public void shareText(final String text) {
            if (text == null || text.trim().isEmpty()) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_SEND);
                        i.setType("text/plain");
                        // Binder transactions are ~1 MB; huge conversations would
                        // throw TransactionTooLargeException at the chooser.
                        String body = text;
                        if (body.length() > 180000) {
                            body = body.substring(0, 180000) + "\n\n…（内容过长，已截断）";
                        }
                        i.putExtra(Intent.EXTRA_TEXT, body);
                        startActivity(Intent.createChooser(i, "分享"));
                    } catch (Throwable t) {
                        toast("分享失败：" + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void takePhoto() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent("android.media.action.IMAGE_CAPTURE");
                        startActivityForResult(i, REQ_CAMERA);
                    } catch (Throwable t) {
                        toast("打不开相机：" + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public String getPiSettings() {
            android.content.SharedPreferences p = getSharedPreferences("pi_settings", MODE_PRIVATE);
            try {
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                for (String k : new String[]{"approve_tools", "approve_deny", "approve_bash", "approve_edit", "approve_write",
                        "deny_bash", "deny_edit", "deny_write", "deny_read", "subagent_mode", "ext_isolation",
                        "tool_bash", "tool_read", "tool_edit", "tool_write", "skills", "mcp", "extensions"}) {
                    w.name(k).value(p.getBoolean(k, true));
                }
                w.name("think_default").value(p.getString("think_default", ""));
                int slots;
                try { slots = p.getInt("parallel_slots", 1); } catch (Throwable t) { slots = 2; }
                if (slots < 1) slots = 1;
                if (slots > PiService.MAX_SLOTS) slots = PiService.MAX_SLOTS;
                w.name("parallel_slots").value(slots);
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{}";
            }
        }

        @JavascriptInterface
        public boolean setPiPref(final String key, final String value) {
            android.content.SharedPreferences.Editor e = getSharedPreferences("pi_settings", MODE_PRIVATE).edit();
            if ("think_default".equals(key)) {
                String v = value == null ? "" : value.trim();
                if (v.length() == 0 || "off".equals(v) || "minimal".equals(v) || "low".equals(v) || "medium".equals(v) || "high".equals(v) || "xhigh".equals(v) || "max".equals(v)) e.putString(key, v);
            } else if ("parallel_slots".equals(key)) {
                int n = 1;
                try { n = Integer.parseInt(value == null ? "1" : value.trim()); } catch (Throwable ignored) { }
                if (n < 1) n = 1;
                if (n > PiService.MAX_SLOTS) n = PiService.MAX_SLOTS;
                e.putInt(key, n);
            } else if (key != null && key.matches("(approve|tool|deny)_(tools|bash|edit|write|read|deny)|skills|mcp|extensions|subagent_mode|ext_isolation")) {
                String v = value == null ? "" : value.trim().toLowerCase(java.util.Locale.ROOT);
                boolean b;
                if ("1".equals(v) || "true".equals(v) || "on".equals(v) || "yes".equals(v)) b = true;
                else if ("0".equals(v) || "false".equals(v) || "off".equals(v) || "no".equals(v)) b = false;
                else return false;
                e.putBoolean(key, b);
            } else {
                return false;
            }
            e.apply();
            return true;
        }

        @JavascriptInterface
        public boolean getApproveTools() {
            return getSharedPreferences("pi_settings", MODE_PRIVATE).getBoolean("approve_tools", true);
        }

        @JavascriptInterface
        public boolean getPermissionDeny() {
            return getSharedPreferences("pi_settings", MODE_PRIVATE).getBoolean("approve_deny", false);
        }

        @JavascriptInterface
        public void setSchedules(final String json) {
            try {
                // Keep the schedule outside HOME: the agent can write HOME, and a
        // scheduled prompt there would be a persistence backdoor.
                File dir = getFilesDir();
                if (!dir.isDirectory()) dir.mkdirs();
                File f = new File(dir, "schedules.json");
                File tmp = new File(dir, "schedules.json.tmp");
                File legacy = new File(new File(dir, "home"), "pi-schedules.json");
                FileOutputStream out = new FileOutputStream(tmp);
                try { out.write((json == null ? "[]" : json).getBytes("UTF-8")); } finally { out.close(); }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally { in.close(); o2.close(); }
                    tmp.delete();
                }
                try { if (legacy.isFile()) legacy.delete(); } catch (Throwable ignored) { }
                ScheduleReceiver.rescheduleAll(MainActivity.this);
            } catch (Throwable t) {
                Log.e("PiDesktop", "setSchedules failed", t);
            }
        }

        @JavascriptInterface
        public void setApproveTools(final boolean on) {
            getSharedPreferences("pi_settings", MODE_PRIVATE).edit().putBoolean("approve_tools", on).apply();
        }

        @JavascriptInterface
        public void setThemeChrome(final boolean light) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    int bg = light ? 0xFFF2F3F5 : 0xFF111214;
                    themeLight = light;
                    int fg = light ? 0xFF191A1C : 0xFFF2F3F5;
                    try {
                        lastBg = bg;
                        getSharedPreferences("pi_ui", MODE_PRIVATE).edit()
                                .putInt("bg", bg).putBoolean("light", light).apply();
                        getWindow().setStatusBarColor(Color.TRANSPARENT);
                        getWindow().setNavigationBarColor(Color.TRANSPARENT);
                        // keep the WebView transparent so the native glass layers show through
                        if (web != null) web.setBackgroundColor(Color.TRANSPARENT);
                        if (pageBgView != null) pageBgView.setBackgroundColor(bg);
                        // one source of truth: the native surfaces follow the same theme flag
                        if (dock != null) dock.setPageBg(bg);
                        if (composer != null) composer.setPageBg(bg);
                        getWindow().setBackgroundDrawable(new ColorDrawable(bg));
                        int flags = getWindow().getDecorView().getSystemUiVisibility();
                        if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                        else flags &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                        getWindow().getDecorView().setSystemUiVisibility(flags);
                        applyImmersive();
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void startShell(final int cols, final int rows) {
            wantRpc = false;
            wantTty = true;
            wantShell = true;
            wantAuth = null;
            pendingCols = clampCols(cols);
            pendingRows = clampRows(rows);
            PiService s = service;
            if (s != null) s.startShell(pendingCols, pendingRows);
            d("startShell " + pendingCols + "x" + pendingRows);
        }

        @JavascriptInterface
        public void rpcSend(final String json) {
            PiService s = service;
            if (s != null && json != null) s.rpcSend(json);
        }

        @JavascriptInterface
        public void rpcSendTo(final int slot, final String json) {
            PiService s = service;
            if (s != null && json != null) s.rpcSendTo(slot, json);
        }

        @JavascriptInterface
        public void stopRpc() {
            wantRpc = false;
            wantShell = false;
            wantAuth = null;
            pendingSlotMask = 0;
            PiService s = service;
            if (s != null) s.stopRpc();
        }

        @JavascriptInterface
        public String listRecentFiles() {
            try {
                File root = workspaceRoot();
                final java.util.List<File> all = new ArrayList<File>();
                walkFiles(root, all, 0);
                java.util.Collections.sort(all, new Comparator<File>() {
                    @Override public int compare(File a, File b) { return Long.compare(b.lastModified(), a.lastModified()); }
                });
                String rootPath = root.getCanonicalPath();
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int n = 0;
                for (File f : all) {
                    if (n++ >= 120) break;
                    String rel = f.getCanonicalPath().substring(rootPath.length());
                    if (rel.startsWith("/")) rel = rel.substring(1);
                    w.beginObject();
                    w.name("name").value(f.getName());
                    w.name("path").value(rel);
                    w.name("size").value(f.length());
                    w.name("time").value(f.lastModified());
                    w.endObject();
                }
                w.endArray(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        private void walkFiles(File dir, java.util.List<File> out, int depth) {
            if (depth > 4 || out.size() > 1200) return;
            File[] fs = dir.listFiles();
            if (fs == null) return;
            for (File f : fs) {
                if (f == null || f.getName().startsWith(".")) continue;
                if (f.isDirectory()) walkFiles(f, out, depth + 1);
                else if (f.isFile() && f.length() <= 50 * 1024 * 1024) out.add(f);
            }
        }

        @JavascriptInterface
        public String searchSessions(final String query) {
            try {
                String q = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
                if (q.length() < 2) return "[]";
                File dir = new File(getFilesDir(), "home/.pi/chat-sessions");
                java.util.List<File> files = new java.util.ArrayList<File>();
                collectSessionFiles(dir, files, 1);
                java.util.Collections.sort(files, new Comparator<File>() {
                    @Override public int compare(File a, File b) { return Long.compare(b.lastModified(), a.lastModified()); }
                });
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                int hits = 0;
                for (File f : files) {
                    if (hits >= 40) break;
                    if (f == null || !f.isFile() || !f.getName().endsWith(".jsonl")) continue;
                    java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                    String line;
                    int lines = 0;
                    try {
                        while ((line = r.readLine()) != null && lines++ < 20000 && hits < 40) {
                            String low = line.toLowerCase(Locale.ROOT);
                            int at = low.indexOf(q);
                            if (at < 0) continue;
                            int a = Math.max(0, at - 70), b = Math.min(line.length(), at + q.length() + 120);
                            String snippet = line.substring(a, b).replace("\\n", " ").replace("\\t", " ");
                            w.beginObject();
                            w.name("path").value(f.getAbsolutePath());
                            w.name("name").value(new java.text.SimpleDateFormat("MM-dd HH:mm").format(new java.util.Date(f.lastModified())));
                            w.name("snippet").value(snippet);
                            w.name("time").value(f.lastModified());
                            w.endObject();
                            hits++;
                        }
                    } finally { r.close(); }
                }
                w.endArray(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String writePiSkill(final String id, final String content) {
            try {
                if (id == null || !id.matches("[a-z0-9-]{1,40}")) return fileError("技能名不允许");
                File base = new File(agentDir(), "skills");
                File dir = new File(base, id);
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建技能目录");
                if (!dir.getCanonicalPath().startsWith(base.getCanonicalPath() + File.separator)) return fileError("路径不合法");
                File f = new File(dir, "SKILL.md");
                // 不覆盖链接指向的文件：先删链接，再写临时文件改名过去
                try { if (java.nio.file.Files.isSymbolicLink(f.toPath())) f.delete(); } catch (Throwable ignored) { }
                File tmp = new File(dir, ".SKILL.md.tmp");
                FileOutputStream out = new FileOutputStream(tmp);
                try {
                    out.write((content == null ? "" : content).getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                if (!tmp.renameTo(f)) { tmp.delete(); return fileError("保存失败"); }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        static class SizeStats {
            long bytes;
            int files;
            boolean truncated;
        }

        private static void walkSize(File f, int depth, int maxDepth, int[] count,
                                     long deadline, SizeStats st, boolean skipAttachments) {
            if (f == null || st.truncated) return;
            if (System.currentTimeMillis() > deadline || count[0] > 20000) { st.truncated = true; return; }
            java.nio.file.attribute.BasicFileAttributes a;
            try {
                a = java.nio.file.Files.readAttributes(f.toPath(),
                        java.nio.file.attribute.BasicFileAttributes.class,
                        java.nio.file.LinkOption.NOFOLLOW_LINKS);
            } catch (Throwable t) { return; }
            if (a.isSymbolicLink()) return;
            if (a.isRegularFile()) {
                st.bytes += a.size();
                st.files++;
                count[0]++;
                return;
            }
            if (!a.isDirectory()) return;
            if (skipAttachments && ".pi-attachments".equals(f.getName())) return;
            if (depth >= maxDepth) return;
            File[] kids = f.listFiles();
            if (kids == null) return;
            for (File k : kids) walkSize(k, depth + 1, maxDepth, count, deadline, st, skipAttachments);
        }

        private static boolean isLink(File f) {
            if (f == null) return false;
            try { return java.nio.file.Files.isSymbolicLink(f.toPath()); } catch (Throwable t) { return true; }
        }

        private static void walkAttachments(File dir, int depth, int maxDepth, int[] count,
                                            long deadline, SizeStats st, boolean delete) {
            if (dir == null || st.truncated) return;
            if (isLink(dir)) return;
            if (System.currentTimeMillis() > deadline) { st.truncated = true; return; }
            if (".pi-attachments".equals(dir.getName())) {
                if (delete) st.bytes += deleteNoFollow(dir);
                else walkSize(dir, depth, depth + 4, count, deadline, st, false);
                return;
            }
            if (depth >= maxDepth) return;
            File[] kids = dir.listFiles();
            if (kids == null) return;
            for (File k : kids) {
                if (isLink(k)) { if (delete) k.delete(); continue; }
                if (k.isDirectory()) walkAttachments(k, depth + 1, maxDepth, count, deadline, st, delete);
            }
        }

        private static long deleteNoFollow(File f) {
            if (f == null) return 0;
            java.nio.file.attribute.BasicFileAttributes a;
            try {
                a = java.nio.file.Files.readAttributes(f.toPath(),
                        java.nio.file.attribute.BasicFileAttributes.class,
                        java.nio.file.LinkOption.NOFOLLOW_LINKS);
            } catch (Throwable t) { return 0; }
            if (a.isSymbolicLink()) { f.delete(); return 0; }
            if (a.isDirectory()) {
                long n = 0;
                File[] kids = f.listFiles();
                if (kids != null) for (File k : kids) n += deleteNoFollow(k);
                f.delete();
                return n;
            }
            long len = a.size();
            f.delete();
            return len;
        }

        @JavascriptInterface
        public String storageStats() {
            try {
                long deadline = System.currentTimeMillis() + 900;
                File files = getFilesDir();
                SizeStats ws = new SizeStats();
                walkSize(new File(files, "home/workspace"), 0, 8, new int[]{0}, deadline, ws, true);
                SizeStats at = new SizeStats();
                walkAttachments(new File(files, "home/workspace"), 0, 4, new int[]{0}, deadline, at, false);
                SizeStats ses = new SizeStats();
                walkSize(new File(files, "home/.pi/chat-sessions"), 0, 4, new int[]{0}, deadline, ses, false);
                SizeStats ag = new SizeStats();
                walkSize(new File(files, "home/.pi/agent"), 0, 4, new int[]{0}, deadline, ag, false);
                SizeStats cache = new SizeStats();
                walkSize(getCacheDir(), 0, 4, new int[]{0}, deadline, cache, false);
                SizeStats logs = new SizeStats();
                walkSize(new File(files, "logs"), 0, 2, new int[]{0}, deadline, logs, false);
                File crash = new File(files, "last-crash.txt");
                if (crash.isFile()) { logs.bytes += crash.length(); logs.files++; }
                SizeStats tmp = new SizeStats();
                walkSize(new File(files, "tmp"), 0, 3, new int[]{0}, deadline, tmp, false);
                SizeStats usr = new SizeStats();
                walkSize(new File(files, "usr"), 0, 3, new int[]{0}, deadline, usr, false);

                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("free").value(files.getUsableSpace());
                w.name("items").beginArray();
                storageItem(w, "workspace", "工作区", ws, false, "项目文件（不含附件）");
                storageItem(w, "sessions", "会话", ses, false, "聊天记录");
                storageItem(w, "attachments", "附件", at, true, ".pi-attachments");
                storageItem(w, "cache", "缓存", cache, true, "可安全重建");
                storageItem(w, "logs", "日志", logs, true, "ui / rpc / 崩溃");
                storageItem(w, "tmp", "临时文件", tmp, true, "仅清理 24 小时前");
                storageItem(w, "runtime", "运行时", usr, false, "Node + Pi + 工具");
                storageItem(w, "agent", "配置与技能", ag, false, "密钥、技能、npm，勿删");
                w.endArray();
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private void storageItem(JsonWriter w, String kind, String label, SizeStats st,
                                 boolean cleanable, String detail) throws IOException {
            w.beginObject();
            w.name("kind").value(kind);
            w.name("label").value(label);
            w.name("bytes").value(st.bytes);
            w.name("files").value(st.files);
            w.name("cleanable").value(cleanable);
            w.name("truncated").value(st.truncated);
            w.name("detail").value(detail);
            w.endObject();
        }

        private static void addZipTree(File f, String name, java.util.zip.ZipOutputStream zos,
                                       long[] total, int[] count, int depth) throws IOException {
            if (f == null || depth > 24 || total[0] > 300L * 1024 * 1024) return;
            if (isLink(f)) return;
            if (f.isDirectory()) {
                File[] kids = f.listFiles();
                if (kids == null) return;
                if (kids.length == 0) {
                    zos.putNextEntry(new java.util.zip.ZipEntry(name + "/"));
                    zos.closeEntry();
                }
                for (File k : kids) addZipTree(k, name + "/" + k.getName(), zos, total, count, depth + 1);
                return;
            }
            if (!f.isFile()) return;
            long len = f.length();
            if (total[0] + len > 300L * 1024 * 1024) return;
            java.util.zip.ZipEntry e = new java.util.zip.ZipEntry(name);
            e.setTime(f.lastModified());
            zos.putNextEntry(e);
            FileInputStream in = new FileInputStream(f);
            try {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) { zos.write(buf, 0, n); total[0] += n; }
            } finally { in.close(); }
            zos.closeEntry();
            count[0]++;
        }

        @JavascriptInterface
        public String exportBackup() {
            File out = null;
            try {
                File files = getFilesDir();
                File dir = new File("/sdcard/cccodroid");
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法写入 /sdcard/cccodroid");
                String stamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US)
                        .format(new java.util.Date());
                out = new File(dir, "pi-backup-" + stamp + ".zip");
                long[] total = new long[]{0};
                int[] count = new int[]{0};
                java.util.zip.ZipOutputStream zos =
                        new java.util.zip.ZipOutputStream(new java.io.BufferedOutputStream(new FileOutputStream(out), 65536));
                try {
                    addZipTree(new File(files, "home/workspace"), "workspace", zos, total, count, 0);
                    addZipTree(new File(files, "home/.pi/chat-sessions"), "sessions", zos, total, count, 0);
                    File agent = new File(files, "home/.pi/agent");
                    for (String n : new String[]{"AGENTS.md", "APPEND_SYSTEM.md", "MEMORY.md", "mcp.json"}) {
                        addZipTree(new File(agent, n), "agent/" + n, zos, total, count, 0);
                    }
                    addZipTree(new File(agent, "skills"), "agent/skills", zos, total, count, 0);
                    addZipTree(new File(agent, "prompts"), "agent/prompts", zos, total, count, 0);
                    addZipTree(new File(agent, "extensions"), "agent/extensions", zos, total, count, 0);
                    java.util.zip.ZipEntry m = new java.util.zip.ZipEntry("MANIFEST.txt");
                    zos.putNextEntry(m);
                    zos.write(("Pi Desktop backup\ncreated=" + stamp + "\nnote=API keys and auth.json are excluded\n")
                            .getBytes("UTF-8"));
                    zos.closeEntry();
                } finally { zos.close(); }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("path").value(out.getAbsolutePath());
                w.name("bytes").value(total[0]);
                w.name("files").value(count[0]);
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                try { if (out != null) out.delete(); } catch (Throwable ignored) { }
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String cleanStorage(final String kind) {
            String k = kind == null ? "" : kind.trim().toLowerCase(java.util.Locale.US);
            if (!k.equals("cache") && !k.equals("logs") && !k.equals("tmp") && !k.equals("attachments")) {
                return fileError("不允许的清理类型");
            }
            try {
                File files = getFilesDir();
                long freed = 0;
                if (k.equals("cache")) {
                    File dir = getCacheDir();
                    File[] kids = isLink(dir) ? null : dir.listFiles();
                    if (kids != null) for (File f : kids) freed += deleteNoFollow(f);
                } else if (k.equals("logs")) {
                    File dir = new File(files, "logs");
                    File[] kids = isLink(dir) ? null : dir.listFiles();
                    if (kids != null) for (File f : kids) freed += deleteNoFollow(f);
                    File crash = new File(files, "last-crash.txt");
                    if (!isLink(crash)) freed += deleteNoFollow(crash);
                } else if (k.equals("tmp")) {
                    long cutoff = System.currentTimeMillis() - 24L * 3600 * 1000;
                    File dir = new File(files, "tmp");
                    File[] kids = isLink(dir) ? null : dir.listFiles();
                    if (kids != null) for (File f : kids) {
                        if (f.lastModified() < cutoff) freed += deleteNoFollow(f);
                    }
                } else {
                    SizeStats st = new SizeStats();
                    walkAttachments(new File(files, "home/workspace"), 0, 4, new int[]{0},
                            System.currentTimeMillis() + 2000, st, true);
                    freed = st.bytes;
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("kind").value(k);
                w.name("freed").value(freed);
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String usageHistory(final int daysIn) {
            final int days = Math.max(1, Math.min(31, daysIn <= 0 ? 14 : daysIn));
            try {
                long deadline = System.currentTimeMillis() + 700;
                java.time.LocalDate today = java.time.LocalDate.now();
                java.time.LocalDate start = today.minusDays(days - 1);
                java.util.LinkedHashMap<String, long[]> daily = new java.util.LinkedHashMap<String, long[]>();
                for (int i = 0; i < days; i++) {
                    daily.put(start.plusDays(i).toString(), new long[]{0, 0, 0, 0, 0});
                }
                java.util.LinkedHashMap<String, long[]> byModel = new java.util.LinkedHashMap<String, long[]>();
                java.util.LinkedHashMap<String, long[]> bySession = new java.util.LinkedHashMap<String, long[]>();
                java.util.LinkedHashMap<String, File> sessionFile = new java.util.LinkedHashMap<String, File>();
                java.util.HashSet<String> seen = new java.util.HashSet<String>();
                long[] month = new long[]{0, 0, 0, 0};
                String monthKey = today.toString().substring(0, 7);
                int files = 0, errors = 0;
                boolean truncated = false;

                File root = new File(getFilesDir(), "home/.pi/chat-sessions");
                java.util.List<File> list = new java.util.ArrayList<File>();
                collectSessionFiles(root, list, 1);
                java.util.Collections.sort(list, new java.util.Comparator<File>() {
                    @Override public int compare(File a, File b) { return Long.compare(b.lastModified(), a.lastModified()); }
                });
                for (File f : list) {
                    if (files >= 120 || System.currentTimeMillis() > deadline) { truncated = true; break; }
                    if (f == null || !f.isFile() || !f.getName().endsWith(".jsonl")) continue;
                    if (f.lastModified() < System.currentTimeMillis() - (days + 2L) * 86400000L) continue;
                    files++;
                    java.io.BufferedReader r = null;
                    try {
                        r = new java.io.BufferedReader(new java.io.InputStreamReader(new java.io.FileInputStream(f), "UTF-8"));
                        String line;
                        int lines = 0;
                        while ((line = r.readLine()) != null && lines++ < 20000) {
                            if (line.length() > 256 * 1024) continue;
                            if (line.indexOf("\"usage\"") < 0) continue;
                            org.json.JSONObject o;
                            try { o = new org.json.JSONObject(line); } catch (Throwable t) { errors++; continue; }
                            String id = o.optString("id", "");
                            // Deduplicate after a usable usage record is found: a
                            // message_start line may share the id but carry no usage.
                            if (!id.isEmpty() && seen.contains(id)) continue;
                            org.json.JSONObject usage = o.optJSONObject("usage");
                            String type = o.optString("type", "");
                            if (usage == null) {
                                org.json.JSONObject msg = o.optJSONObject("message");
                                if (msg != null) usage = msg.optJSONObject("usage");
                            }
                            if (usage == null) continue;
                            String ts = o.optString("timestamp", "");
                            java.time.LocalDate ld;
                            try {
                                ld = java.time.ZonedDateTime.ofInstant(java.time.Instant.parse(ts),
                                        java.time.ZoneId.systemDefault()).toLocalDate();
                            } catch (Throwable t) { continue; }
                            long in = usage.optLong("input", 0), out = usage.optLong("output", 0);
                            long cr = usage.optLong("cacheRead", 0), cw = usage.optLong("cacheWrite", 0);
                            long tok = in + out + cr + cw;
                            if (tok <= 0) continue;
                            if (!id.isEmpty()) seen.add(id);
                            long[] d = daily.get(ld.toString());
                            if (d != null) { d[0] += in; d[1] += out; d[2] += cr; d[3] += cw; d[4] += tok; }
                            if (ld.toString().startsWith(monthKey)) {
                                month[0] += in; month[1] += out; month[2] += cr; month[3] += cw;
                            }
                            org.json.JSONObject msg = o.optJSONObject("message");
                            String model = "";
                            String provider = "";
                            if (msg != null) {
                                model = msg.optString("responseModel", msg.optString("model", ""));
                                provider = msg.optString("provider", "");
                            }
                            if (model.isEmpty()) model = "unknown";
                            String key = (provider.isEmpty() ? "" : provider + "/") + model;
                            long[] m = byModel.get(key);
                            if (m == null) byModel.put(key, m = new long[]{0, 0, 0, 0});
                            m[0] += in; m[1] += out; m[2] += cr; m[3] += cw;
                            String pk = f.getAbsolutePath();
                            long[] s = bySession.get(pk);
                            if (s == null) { bySession.put(pk, s = new long[]{0, 0, 0, 0}); sessionFile.put(pk, f); }
                            s[0] += in; s[1] += out; s[2] += cr; s[3] += cw;
                        }
                    } catch (Throwable t) {
                        errors++;
                    } finally {
                        try { if (r != null) r.close(); } catch (Throwable ignored) { }
                    }
                }

                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("days").value(days);
                w.name("truncated").value(truncated);
                w.name("files").value(files);
                w.name("parseErrors").value(errors);
                w.name("daily").beginArray();
                for (java.util.Map.Entry<String, long[]> e : daily.entrySet()) {
                    long[] v = e.getValue();
                    w.beginObject();
                    w.name("day").value(e.getKey());
                    w.name("input").value(v[0]);
                    w.name("output").value(v[1]);
                    w.name("cacheRead").value(v[2]);
                    w.name("cacheWrite").value(v[3]);
                    w.name("tokens").value(v[4]);
                    w.endObject();
                }
                w.endArray();
                w.name("month").beginObject();
                w.name("input").value(month[0]);
                w.name("output").value(month[1]);
                w.name("cacheRead").value(month[2]);
                w.name("cacheWrite").value(month[3]);
                w.name("tokens").value(month[0] + month[1] + month[2] + month[3]);
                w.endObject();
                w.name("byModel").beginArray();
                java.util.List<java.util.Map.Entry<String, long[]>> ml =
                        new java.util.ArrayList<java.util.Map.Entry<String, long[]>>(byModel.entrySet());
                java.util.Collections.sort(ml, new java.util.Comparator<java.util.Map.Entry<String, long[]>>() {
                    @Override public int compare(java.util.Map.Entry<String, long[]> a, java.util.Map.Entry<String, long[]> b) {
                        return Long.compare(b.getValue()[0] + b.getValue()[1] + b.getValue()[2] + b.getValue()[3],
                                a.getValue()[0] + a.getValue()[1] + a.getValue()[2] + a.getValue()[3]);
                    }
                });
                int mi = 0;
                for (java.util.Map.Entry<String, long[]> e : ml) {
                    if (mi++ >= 12) break;
                    long[] v = e.getValue();
                    w.beginObject();
                    w.name("key").value(e.getKey());
                    w.name("input").value(v[0]);
                    w.name("output").value(v[1]);
                    w.name("cacheRead").value(v[2]);
                    w.name("cacheWrite").value(v[3]);
                    w.name("tokens").value(v[0] + v[1] + v[2] + v[3]);
                    w.endObject();
                }
                w.endArray();
                w.name("topSessions").beginArray();
                java.util.List<java.util.Map.Entry<String, long[]>> sl =
                        new java.util.ArrayList<java.util.Map.Entry<String, long[]>>(bySession.entrySet());
                java.util.Collections.sort(sl, new java.util.Comparator<java.util.Map.Entry<String, long[]>>() {
                    @Override public int compare(java.util.Map.Entry<String, long[]> a, java.util.Map.Entry<String, long[]> b) {
                        return Long.compare(b.getValue()[0] + b.getValue()[1] + b.getValue()[2] + b.getValue()[3],
                                a.getValue()[0] + a.getValue()[1] + a.getValue()[2] + a.getValue()[3]);
                    }
                });
                int si = 0;
                for (java.util.Map.Entry<String, long[]> e : sl) {
                    if (si++ >= 5) break;
                    File f = sessionFile.get(e.getKey());
                    long[] v = e.getValue();
                    w.beginObject();
                    w.name("path").value(e.getKey());
                    w.name("name").value(sessionLabel(f));
                    w.name("tokens").value(v[0] + v[1] + v[2] + v[3]);
                    w.endObject();
                }
                w.endArray();
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private String sessionLabel(File f) {
            if (f == null) return "未命名会话";
            String custom = getSharedPreferences("pi_session_names", MODE_PRIVATE)
                    .getString(f.getAbsolutePath(), "");
            if (custom != null && custom.length() > 0) return custom;
            String first = firstUserText(f);
            if (first.length() > 0) return first;
            return new java.text.SimpleDateFormat("MM-dd HH:mm").format(new java.util.Date(f.lastModified()));
        }

        @JavascriptInterface
        public String listPiExtensions() {
            try {
                File agent = new File(getFilesDir(), "home/.pi/agent");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("extensions"); writeNames(w, new File(agent, "extensions"));
                w.name("skills"); writeNames(w, new File(agent, "skills"));
                w.name("prompts"); writeNames(w, new File(agent, "prompts"));
                w.name("mcp"); w.beginArray();
                try {
                    File mf = new File(agent, "mcp.json");
                    if (mf.isFile()) {
                        JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(mf), "UTF-8"));
                        try {
                            Object root = readJson(r);
                            if (root instanceof Map) {
                                Object s = ((Map<?, ?>) root).get("mcpServers");
                                if (s instanceof Map) for (Object k : ((Map<?, ?>) s).keySet()) w.value(String.valueOf(k));
                            }
                        } finally { r.close(); }
                    }
                } catch (Throwable ignored) {}
                w.endArray();
                w.name("packages");
                w.beginArray();
                try {
                    File sf = new File(agent, "settings.json");
                    if (sf.isFile()) {
                        JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(sf), "UTF-8"));
                        try {
                            Object root = readJson(r);
                            if (root instanceof Map) {
                                Object pk = ((Map<?, ?>) root).get("packages");
                                if (pk instanceof java.util.List) {
                                    for (Object o : (java.util.List<?>) pk) {
                                        if (o instanceof String) w.value((String) o);
                                        else if (o instanceof Map) {
                                            Object n = ((Map<?, ?>) o).get("name");
                                            Object s = ((Map<?, ?>) o).get("source");
                                            Object use = n != null ? n : s;
                                            if (use != null) w.value(String.valueOf(use));
                                        }
                                    }
                                }
                            }
                        } finally { r.close(); }
                    }
                } catch (Throwable ignored) {}
                w.endArray();
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{\"extensions\":[],\"skills\":[],\"prompts\":[],\"mcp\":[]}";
            }
        }

        // ---------------- MCP 服务器管理 ----------------

        private File agentDir() {
            return new File(getFilesDir(), "home/.pi/agent");
        }

        private File mcpConfigFile() {
            File dir = agentDir();
            if (!dir.isDirectory()) dir.mkdirs();
            return new File(dir, "mcp.json");
        }

        /**
         * 读配置；文件存在但解析不了时抛异常，而不是当成空配置。
         * 只读展示用 readMapFile（失败退回空），凡是「读出来改完再写回去」的路径
         * 必须用这个：否则一份被写坏的 models.json 会被当成空文件整份覆盖，
         * 用户已有的接口和密钥全部消失，而界面还提示保存成功。
         */
        private Map<String, Object> readMapFileStrict(File f) throws IOException {
            if (!f.isFile() || f.length() == 0) return new LinkedHashMap<String, Object>();
            JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
            try {
                Object o = readJson(r);
                if (!(o instanceof Map)) throw new IOException("配置格式不对（不是 JSON 对象）");
                return castMap(o);
            } catch (IOException e) {
                throw e;
            } catch (Throwable t) {
                throw new IOException("配置文件解析失败：" + t.getMessage());
            } finally {
                try { r.close(); } catch (Throwable ignored) {
                }
            }
        }

        private Map<String, Object> readMapFile(File f) {
            if (!f.isFile()) return new LinkedHashMap<String, Object>();
            try {
                JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                try {
                    Object o = readJson(r);
                    if (o instanceof Map) return castMap(o);
                } finally {
                    r.close();
                }
            } catch (Throwable ignored) {
            }
            return new LinkedHashMap<String, Object>();
        }

        private void writeMapFile(File f, Map<String, Object> data) throws IOException {
            File dir = f.getParentFile();
            if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建目录");
            File tmp = new File(f.getAbsolutePath() + ".tmp");
            java.io.OutputStreamWriter w = new java.io.OutputStreamWriter(new FileOutputStream(tmp), "UTF-8");
            JsonWriter jw = new JsonWriter(w);
            jw.setIndent("  ");
            try {
                writeJson(jw, data);
            } finally {
                jw.close();
                w.close();
            }
            if (!tmp.renameTo(f)) {
                byte[] data2 = readText(tmp).getBytes("UTF-8");
                FileOutputStream o = new FileOutputStream(f);
                try { o.write(data2); } finally { o.close(); }
                tmp.delete();
            }
        }

        /** 让 Pi 自己去连一遍所有服务器，结果（状态、工具数、报错）异步推回页面。 */
        @JavascriptInterface
        public boolean mcpList() {
            PiCli.Job old = mcpListJob;
            if (old != null) old.kill();
            mcpListJob = PiCli.run(MainActivity.this, new File(getFilesDir(), "home"),
                    Arrays.asList("mcp", "list", "--json"), 100000,
                    new PiCli.Sink() {
                        @Override public void line(String stream, String text) { }

                        @Override public void done(int code, String stdout, String stderr, boolean timedOut) {
                            String payload;
                            if (timedOut) {
                                payload = "{\"servers\":[],\"errors\":[{\"message\":\"检查超时，可能有服务器连不上\"}]}";
                            } else if (stdout != null && stdout.trim().startsWith("{")) {
                                payload = stdout.trim();
                            } else {
                                String msg = (stderr == null ? "" : stderr.trim());
                                if (msg.length() > 400) msg = msg.substring(msg.length() - 400);
                                payload = "{\"servers\":[],\"errors\":[{\"message\":" + quote(
                                        msg.length() == 0 ? ("pi mcp list 退出码 " + code) : msg) + "}]}";
                            }
                            js("window.piMcpList && window.piMcpList(" + quote(payload) + ")");
                        }
                    });
            return mcpListJob != null;
        }

        /** 新增或修改一个服务器：只动 mcpServers 里这一项，别的字段原样保留。 */
        @JavascriptInterface
        public String mcpSaveServer(final String name, final String json) {
            try {
                if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return fileError("名字只能用字母、数字、_ 和 -");
                Map<String, Object> entry;
                try {
                    JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                    Object o = readJson(r);
                    r.close();
                    if (!(o instanceof Map)) return fileError("配置必须是一个 JSON 对象");
                    entry = castMap(o);
                } catch (Throwable t) {
                    return fileError("JSON 格式错误");
                }
                File f = mcpConfigFile();
                Map<String, Object> root = readMapFile(f);
                Object servers = root.get("mcpServers");
                Map<String, Object> sm = servers instanceof Map
                        ? castMap(servers) : new LinkedHashMap<String, Object>();
                sm.put(name, entry);
                root.put("mcpServers", sm);
                writeMapFile(f, root);
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        /** 只改某台服务器的个别字段（启停、exposure），其余保持不动。 */
        @JavascriptInterface
        public String mcpPatchServer(final String name, final String json) {
            try {
                if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return fileError("名字不合法");
                Map<String, Object> patch;
                try {
                    JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                    Object o = readJson(r);
                    r.close();
                    if (!(o instanceof Map)) return fileError("配置必须是一个 JSON 对象");
                    patch = castMap(o);
                } catch (Throwable t) {
                    return fileError("JSON 格式错误");
                }
                File f = mcpConfigFile();
                Map<String, Object> root = readMapFile(f);
                Object servers = root.get("mcpServers");
                if (!(servers instanceof Map)) return fileError("还没有配置服务器");
                Map<String, Object> sm = castMap(servers);
                Object cur = sm.get(name);
                Map<String, Object> entry = cur instanceof Map
                        ? castMap(cur) : new LinkedHashMap<String, Object>();
                for (Map.Entry<String, Object> e : patch.entrySet()) {
                    if (e.getValue() == null) entry.remove(e.getKey());
                    else entry.put(e.getKey(), e.getValue());
                }
                sm.put(name, entry);
                root.put("mcpServers", sm);
                writeMapFile(f, root);
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String mcpDeleteServer(final String name) {
            try {
                if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return fileError("名字不合法");
                File f = mcpConfigFile();
                Map<String, Object> root = readMapFile(f);
                Object servers = root.get("mcpServers");
                if (!(servers instanceof Map)) return "{\"ok\":true}";
                Map<String, Object> sm = castMap(servers);
                sm.remove(name);
                root.put("mcpServers", sm);
                writeMapFile(f, root);
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        /** OAuth 登录：起一个长活进程，授权地址逐行推回页面，用户粘贴回调地址后回填。 */
        @JavascriptInterface
        public boolean mcpLoginStart(final String name) {
            if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return false;
            PiCli.Job old = mcpLoginJob;
            if (old != null) old.kill();
            mcpLoginName = name;
            final String who = name;
            mcpLoginJob = PiCli.run(MainActivity.this, new File(getFilesDir(), "home"),
                    Arrays.asList("mcp", "login", who), 0,
                    new PiCli.Sink() {
                        @Override public void line(String stream, String text) {
                            js("window.piMcpLoginLine && window.piMcpLoginLine(" +
                                    quote(who) + "," + quote(stream) + "," + quote(text) + ")");
                        }

                        @Override public void done(int code, String stdout, String stderr, boolean timedOut) {
                            String msg = "";
                            if (code != 0) {
                                msg = stderr != null && stderr.trim().length() > 0
                                        ? stderr.trim() : (stdout == null ? "" : stdout.trim());
                                if (msg.length() > 600) msg = msg.substring(msg.length() - 600);
                            }
                            js("window.piMcpLoginDone && window.piMcpLoginDone(" +
                                    quote(who) + "," + code + "," + quote(msg) + ")");
                        }
                    });
            return mcpLoginJob != null;
        }

        @JavascriptInterface
        public void mcpLoginInput(final String text) {
            PiCli.Job j = mcpLoginJob;
            if (j != null) j.write(text == null ? "" : text.trim());
        }

        @JavascriptInterface
        public void mcpLoginCancel() {
            PiCli.Job j = mcpLoginJob;
            mcpLoginJob = null;
            if (j != null) j.kill();
        }

        @JavascriptInterface
        public String mcpLogTail(final int lines) {
            try {
                File f = new File(agentDir(), "mcp.log");
                if (!f.isFile()) return "{\"ok\":true,\"text\":\"\"}";
                int want = lines <= 0 ? 60 : Math.min(lines, 400);
                long len = f.length();
                int take = (int) Math.min(len, 64 * 1024);
                byte[] buf = new byte[take];
                java.io.RandomAccessFile raf = new java.io.RandomAccessFile(f, "r");
                try {
                    raf.seek(len - take);
                    raf.readFully(buf);
                } finally {
                    raf.close();
                }
                String[] all = new String(buf, "UTF-8").split("\n");
                int from = Math.max(0, all.length - want);
                StringBuilder b = new StringBuilder();
                for (int i = from; i < all.length; i++) {
                    if (all[i].trim().length() == 0) continue;
                    b.append(all[i]).append('\n');
                }
                String text = b.toString();
                if (text.length() > 20000) text = text.substring(text.length() - 20000);
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("text").value(text);
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        // ---------------- 技能 ----------------

        /** 列出技能目录里的 SKILL.md，连 frontmatter 的 name / description 一起读出来。 */
        @JavascriptInterface
        public String listPiSkills() {
            try {
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                File dir = new File(agentDir(), "skills");
                File[] fs = dir.listFiles();
                if (fs != null) {
                    Arrays.sort(fs, new Comparator<File>() {
                        @Override public int compare(File a, File b) { return a.getName().compareToIgnoreCase(b.getName()); }
                    });
                    for (File d : fs) {
                        if (d == null || !d.isDirectory() || d.getName().startsWith(".")) continue;
                        File md = new File(d, "SKILL.md");
                        if (!md.isFile()) md = new File(d, "skill.md");
                        if (!md.isFile()) continue;
                        try {
                            // 别让指向目录外的链接把别处文件的开头当成技能描述读出来
                            if (!md.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)) continue;
                        } catch (Throwable ignored) { continue; }
                        String head = "";
                        try {
                            int take = (int) Math.min(md.length(), 4096);
                            byte[] buf = new byte[take];
                            FileInputStream in = new FileInputStream(md);
                            try { in.read(buf); } finally { in.close(); }
                            head = new String(buf, "UTF-8");
                        } catch (Throwable ignored) { }
                        String name = d.getName();
                        String desc = "";
                        boolean hidden = false;
                        if (head.startsWith("---")) {
                            int end = head.indexOf("\n---", 3);
                            String fm = end > 0 ? head.substring(3, end) : head.substring(3);
                            for (String ln : fm.split("\n")) {
                                int c = ln.indexOf(':');
                                if (c <= 0) continue;
                                String k = ln.substring(0, c).trim().toLowerCase(Locale.US);
                                String v = ln.substring(c + 1).trim();
                                if (v.startsWith("\"") && v.endsWith("\"") && v.length() > 1) {
                                    // 编辑器的 description 统一写成双引号并转义，这里还原
                                    v = v.substring(1, v.length() - 1).replace("\\\"", "\"").replace("\\\\", "\\");
                                } else if (v.startsWith("'") && v.endsWith("'") && v.length() > 1) {
                                    v = v.substring(1, v.length() - 1).replace("''", "'");
                                }
                                if ("name".equals(k) && v.length() > 0) name = v;
                                else if ("description".equals(k)) desc = v;
                                else if ("disable-model-invocation".equals(k)) hidden = "true".equalsIgnoreCase(v);
                            }
                        }
                        w.beginObject();
                        w.name("id").value(d.getName());
                        w.name("name").value(name);
                        w.name("description").value(desc);
                        w.name("hidden").value(hidden);
                        w.name("files").value(countFiles(d));
                        w.endObject();
                    }
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        private int countFiles(File dir) {
            int n = 0;
            File[] fs = dir.listFiles();
            if (fs == null) return 0;
            for (File f : fs) {
                if (f == null || f.getName().startsWith(".")) continue;
                n += f.isDirectory() ? countFiles(f) : 1;
                if (n > 500) return 500;
            }
            return n;
        }

        @JavascriptInterface
        public String readPiSkill(final String id) {
            try {
                if (id == null || !id.matches("[a-z0-9-]{1,40}")) return fileError("技能名不合法");
                File md = new File(new File(agentDir(), "skills/" + id), "SKILL.md");
                if (!md.isFile()) return fileError("技能不存在");
                if (!md.getCanonicalPath().startsWith(new File(agentDir(), "skills").getCanonicalPath() + File.separator)) {
                    return fileError("路径不合法");
                }
                int take = (int) Math.min(md.length(), 256 * 1024);
                byte[] buf = new byte[take];
                FileInputStream in = new FileInputStream(md);
                int off = 0;
                try {
                    while (off < take) {
                        int n = in.read(buf, off, take - off);
                        if (n <= 0) break;
                        off += n;
                    }
                } finally {
                    in.close();
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("content").value(new String(buf, 0, off, "UTF-8"));
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String deletePiSkill(final String id) {
            try {
                if (id == null || !id.matches("[a-z0-9-]{1,40}")) return fileError("技能名不合法");
                File dir = new File(agentDir(), "skills/" + id);
                String base = new File(agentDir(), "skills").getCanonicalPath();
                if (!dir.getCanonicalPath().startsWith(base + File.separator)) return fileError("路径不合法");
                deleteSkillTree(dir);
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        /** 删技能目录：遇到符号链接只删链接本身，不跟着它删到工作区外面去。 */
        private void deleteSkillTree(File f) {
            if (f == null) return;
            try {
                if (java.nio.file.Files.isSymbolicLink(f.toPath())) { f.delete(); return; }
            } catch (Throwable ignored) { }
            if (f.isDirectory()) {
                File[] kids = f.listFiles();
                if (kids != null) for (File k : kids) deleteSkillTree(k);
            }
            f.delete();
        }

        // ---------------- 行为设置（settings.json） ----------------

        private File settingsFile() {
            File dir = agentDir();
            if (!dir.isDirectory()) dir.mkdirs();
            return new File(dir, "settings.json");
        }

        /** 只暴露与上下文压缩、消息投递、默认工具相关的键。 */
        @JavascriptInterface
        public String getAgentSettings() {
            try {
                Map<String, Object> root = readMapFile(settingsFile());
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                Object comp = root.get("compaction");
                Map<String, Object> cm = comp instanceof Map ? castMap(comp) : new LinkedHashMap<String, Object>();
                w.name("compactionEnabled");
                Object en = cm.get("enabled");
                w.value(!(en instanceof Boolean) || ((Boolean) en).booleanValue());
                w.name("reserveTokens").value(numOf(cm.get("reserveTokens"), 16384));
                w.name("keepRecentTokens").value(numOf(cm.get("keepRecentTokens"), 20000));
                w.name("defaultThinkingLevel").value(strOf(root.get("defaultThinkingLevel"), ""));
                w.name("steeringMode").value(strOf(root.get("steeringMode"), "one-at-a-time"));
                w.name("followUpMode").value(strOf(root.get("followUpMode"), "one-at-a-time"));
                Object dt = root.get("defaultTools");
                w.name("defaultTools");
                w.beginArray();
                if (dt instanceof List) for (Object o : (List<?>) dt) w.value(String.valueOf(o));
                w.endArray();
                w.name("enableSkillCommands");
                Object esc = root.get("enableSkillCommands");
                w.value(!(esc instanceof Boolean) || ((Boolean) esc).booleanValue());
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{}";
            }
        }

        private static long numOf(Object o, long def) {
            if (o instanceof BigDecimal) return ((BigDecimal) o).longValue();
            if (o instanceof Number) return ((Number) o).longValue();
            return def;
        }

        private static String strOf(Object o, String def) {
            return o instanceof String ? (String) o : def;
        }

        /** 保存行为设置：null 表示删除该键，回到 Pi 的默认值。 */
        @JavascriptInterface
        public String saveAgentSettings(final String json) {
            try {
                Map<String, Object> patch;
                try {
                    JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                    Object o = readJson(r);
                    r.close();
                    if (!(o instanceof Map)) return fileError("参数格式错误");
                    patch = castMap(o);
                } catch (Throwable t) {
                    return fileError("JSON 格式错误");
                }
                File f = settingsFile();
                Map<String, Object> root = readMapFile(f);

                Object comp = root.get("compaction");
                Map<String, Object> cm = comp instanceof Map
                        ? castMap(comp) : new LinkedHashMap<String, Object>();
                if (patch.containsKey("compactionEnabled")) {
                    Object v = patch.get("compactionEnabled");
                    cm.put("enabled", Boolean.TRUE.equals(v));
                }
                if (patch.containsKey("reserveTokens")) {
                    Object v = patch.get("reserveTokens");
                    long n = numOf(v, -1);
                    if (n < 0) cm.remove("reserveTokens"); else cm.put("reserveTokens", n);
                }
                if (patch.containsKey("keepRecentTokens")) {
                    Object v = patch.get("keepRecentTokens");
                    long n = numOf(v, -1);
                    if (n < 0) cm.remove("keepRecentTokens"); else cm.put("keepRecentTokens", n);
                }
                if (!cm.isEmpty()) root.put("compaction", cm);
                else root.remove("compaction");

                for (String k : new String[]{"defaultThinkingLevel", "steeringMode", "followUpMode"}) {
                    if (!patch.containsKey(k)) continue;
                    Object v = patch.get(k);
                    if (v == null || String.valueOf(v).length() == 0) root.remove(k);
                    else root.put(k, String.valueOf(v));
                }
                if (patch.containsKey("enableSkillCommands")) {
                    root.put("enableSkillCommands", Boolean.TRUE.equals(patch.get("enableSkillCommands")));
                }
                if (patch.containsKey("defaultTools")) {
                    Object v = patch.get("defaultTools");
                    if (v instanceof List) {
                        java.util.ArrayList<String> list = new java.util.ArrayList<String>();
                        for (Object o : (List<?>) v) {
                            String s = String.valueOf(o).trim();
                            if (s.length() > 0) list.add(s);
                        }
                        if (list.isEmpty()) root.remove("defaultTools");
                        else root.put("defaultTools", list);
                    }
                }
                writeMapFile(f, root);
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private void writeNames(JsonWriter w, File dir) throws IOException {
            w.beginArray();
            File[] fs = dir.listFiles();
            if (fs != null) {
                Arrays.sort(fs, new Comparator<File>() {
                    @Override public int compare(File a, File b) { return a.getName().compareToIgnoreCase(b.getName()); }
                });
                for (File f : fs) {
                    if (f == null || f.getName().startsWith(".")) continue;
                    w.value(f.getName());
                }
            }
            w.endArray();
        }

        @JavascriptInterface
        public String importFile(final String name, final String b64) {
            try {
                if (b64 == null || b64.length() == 0) return fileError("空文件");
                byte[] data = Base64.decode(b64, Base64.NO_WRAP);
                if (data.length > 30 * 1024 * 1024) return fileError("文件太大（超过 30 MB）");
                File root = workspaceRoot();
                File dir = new File(root, ".pi-attachments");
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建附件目录");
                String safe = name == null ? "file" : name.replaceAll("[^A-Za-z0-9._-]", "_");
                if (safe.length() == 0 || safe.length() > 80) safe = "file";
                String fn = System.currentTimeMillis() + "-" + safe;
                File f = new File(dir, fn);
                FileOutputStream out = new FileOutputStream(f);
                try {
                    out.write(data);
                } finally {
                    out.close();
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("path").value(".pi-attachments/" + fn);
                w.endObject(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private boolean bookmarkExists(File f, String role, String text, String session) {
            if (!f.isFile()) return false;
            java.io.BufferedReader r = null;
            try {
                r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                String line;
                int n = 0;
                while ((line = r.readLine()) != null && n++ < 500) {
                    line = line.trim();
                    if (!line.startsWith("{")) continue;
                    JsonReader jr = new JsonReader(new java.io.StringReader(line));
                    try {
                        String rr = "", tt = "", ss = "";
                        jr.beginObject();
                        while (jr.hasNext()) {
                            String name = jr.nextName();
                            if ("role".equals(name)) rr = jr.nextString();
                            else if ("text".equals(name)) tt = jr.nextString();
                            else if ("session".equals(name)) ss = jr.nextString();
                            else jr.skipValue();
                        }
                        jr.endObject();
                        if (rr.equals(role) && ss.equals(session) && tt.equals(text)) return true;
                    } catch (Throwable ignored) {
                    } finally {
                        try { jr.close(); } catch (Throwable ignored) { }
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                try { if (r != null) r.close(); } catch (Throwable ignored) { }
            }
            return false;
        }

        @JavascriptInterface
        public String addBookmark(final String role, final String text, final String session) {
            try {
                if (text == null || text.trim().length() == 0) return fileError("内容为空");
                File dir = new File(getFilesDir(), "home");
                if (!dir.isDirectory()) dir.mkdirs();
                File f = new File(dir, "pi-bookmarks.jsonl");
                String useRole = role == null ? "note" : role;
                String useSession = session == null ? "" : session;
                String useText = text.length() > 8000 ? text.substring(0, 8000) : text;
                if (bookmarkExists(f, useRole, useText, useSession)) return "{\"ok\":true,\"duplicate\":true}";
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("id").value(String.valueOf(System.currentTimeMillis()));
                w.name("role").value(useRole);
                w.name("text").value(useText);
                w.name("session").value(useSession);
                w.name("time").value(System.currentTimeMillis());
                w.endObject(); w.close();
                FileOutputStream out = new FileOutputStream(f, true);
                try {
                    out.write((sw.toString() + "\n").getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String listBookmarks() {
            try {
                File f = new File(getFilesDir(), "home/pi-bookmarks.jsonl");
                if (!f.isFile()) return "[]";
                java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                StringBuilder sb = new StringBuilder("[");
                String line;
                int n = 0;
                try {
                    while ((line = r.readLine()) != null && n < 300) {
                        line = line.trim();
                        if (!line.startsWith("{")) continue;
                        if (n++ > 0) sb.append(',');
                        sb.append(line);
                    }
                } finally {
                    r.close();
                }
                sb.append(']');
                return sb.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String deleteBookmark(final String id) {
            try {
                File f = new File(getFilesDir(), "home/pi-bookmarks.jsonl");
                if (!f.isFile()) return "{\"ok\":true}";
                java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(new FileInputStream(f), "UTF-8"));
                StringBuilder sb = new StringBuilder();
                String line;
                String needle = "\"id\":\"" + (id == null ? "" : id.replace("\"", "")) + "\"";
                try {
                    while ((line = r.readLine()) != null) {
                        if (line.contains(needle)) continue;
                        sb.append(line).append('\n');
                    }
                } finally {
                    r.close();
                }
                FileOutputStream out = new FileOutputStream(f);
                try {
                    out.write(sb.toString().getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String readPiConfig(final String name) {
            try {
                File f = piConfigFile(name);
                if (f == null) return fileError("配置名不允许");
                if (!f.isFile()) {
                    String def = "mcp.json".equals(name) ? "{\n  \"mcpServers\": {}\n}\n" : "";
                    return "{\"ok\":true,\"content\":" + quote(def) + "}";
                }
                int limit = (int) Math.min(f.length(), 512 * 1024);
                byte[] data = new byte[limit];
                FileInputStream in = new FileInputStream(f);
                int off = 0;
                try {
                    while (off < limit) {
                        int n = in.read(data, off, limit - off);
                        if (n <= 0) break;
                        off += n;
                    }
                } finally {
                    in.close();
                }
                return "{\"ok\":true,\"content\":" + quote(new String(data, 0, off, "UTF-8")) + "}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String savePiConfig(final String name, final String content) {
            try {
                File f = piConfigFile(name);
                if (f == null) return fileError("配置名不允许");
                File dir = f.getParentFile();
                if (dir != null && !dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建配置目录");
                File tmp = new File(f.getAbsolutePath() + ".tmp");
                FileOutputStream out = new FileOutputStream(tmp);
                try {
                    out.write((content == null ? "" : content).getBytes("UTF-8"));
                } finally {
                    out.close();
                }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally {
                        in.close();
                        o2.close();
                    }
                    tmp.delete();
                }
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        @JavascriptInterface
        public String listCustomProviders() {
            try {
                File f = new File(new File(getFilesDir(), "home/.pi/agent"), "models.json");
                if (!f.isFile() || f.length() == 0) return "[]";
                JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                Object parsed;
                try { parsed = readJson(r); } finally { r.close(); }
                if (!(parsed instanceof Map)) return "[]";
                Object pobj = ((Map<?, ?>) parsed).get("providers");
                if (!(pobj instanceof Map)) return "[]";
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                for (Map.Entry<?, ?> en : ((Map<?, ?>) pobj).entrySet()) {
                    if (!(en.getValue() instanceof Map)) continue;
                    Map<?, ?> p = (Map<?, ?>) en.getValue();
                    w.beginObject();
                    w.name("id").value(String.valueOf(en.getKey()));
                    Object nm = p.get("name");
                    if (nm instanceof String) w.name("name").value((String) nm);
                    Object bu = p.get("baseUrl");
                    if (bu instanceof String) w.name("baseUrl").value((String) bu);
                    Object api = p.get("api");
                    if (api instanceof String) w.name("api").value((String) api);
                    Object key = p.get("apiKey");
                    w.name("hasKey").value(key instanceof String && ((String) key).length() > 2
                            && !"local".equals(key));
                    w.name("models").beginArray();
                    Object models = p.get("models");
                    if (models instanceof java.util.List) {
                        for (Object mo : (java.util.List<?>) models) {
                            if (mo instanceof Map) {
                                Object mid = ((Map<?, ?>) mo).get("id");
                                if (mid != null) w.value(String.valueOf(mid));
                            } else if (mo instanceof String) {
                                w.value((String) mo);
                            }
                        }
                    }
                    w.endArray();
                    Object ah = p.get("authHeader");
                    if (ah instanceof Boolean) w.name("authHeader").value(((Boolean) ah).booleanValue());
                    boolean anyImg = false;
                    w.name("modelList").beginArray();
                    if (models instanceof java.util.List) {
                        for (Object mo2 : (java.util.List<?>) models) {
                            if (!(mo2 instanceof Map)) continue;
                            Map<?, ?> mm = (Map<?, ?>) mo2;
                            Object mid2 = mm.get("id");
                            if (mid2 == null) continue;
                            w.beginObject();
                            w.name("id").value(String.valueOf(mid2));
                            Object cw2 = mm.get("contextWindow");
                            if (cw2 instanceof Number) w.name("contextWindow").value(((Number) cw2).longValue());
                            w.endObject();
                            Object inp = mm.get("input");
                            if (inp instanceof java.util.List && ((java.util.List<?>) inp).contains("image")) anyImg = true;
                        }
                    }
                    w.endArray();
                    w.name("supportsImages").value(anyImg);
                    Object cw = p.get("contextWindow");
                    if (cw instanceof Number) w.name("contextWindow").value(((Number) cw).longValue());
                    else {
                        Object firstCw = null;
                        if (models instanceof java.util.List) {
                            for (Object mo : (java.util.List<?>) models) {
                                if (mo instanceof Map && ((Map<?, ?>) mo).get("contextWindow") instanceof Number) {
                                    firstCw = ((Map<?, ?>) mo).get("contextWindow");
                                    break;
                                }
                            }
                        }
                        if (firstCw instanceof Number) w.name("contextWindow").value(((Number) firstCw).longValue());
                    }
                    w.endObject();
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                // 读失败不能报成「没有接口」，否则用户会以为配置丢了再存一次，
                // 那一次写入才是真的把文件抹掉。
                return "{\"ok\":false,\"error\":"
                        + quote("读取接口配置失败：" + String.valueOf(t.getMessage())) + "}";
            }
        }

        @JavascriptInterface
        public String deleteCustomProvider(final String id) {
            if (id == null || id.trim().length() == 0) return "error: 缺少标识";
            try {
                File dir = new File(getFilesDir(), "home/.pi/agent");
                File f = new File(dir, "models.json");
                if (!f.isFile()) return "error: 没有已保存的接口";
                JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                Object parsed;
                try { parsed = readJson(r); } finally { r.close(); }
                if (!(parsed instanceof Map)) return "error: 配置格式不对";
                Map<String, Object> root = (Map<String, Object>) parsed;
                Object pobj = root.get("providers");
                if (!(pobj instanceof Map)) return "error: 配置里没有接口";
                Map<String, Object> providers = (Map<String, Object>) pobj;
                if (!providers.containsKey(id)) return "error: 接口不存在";
                providers.remove(id);
                File tmp = new File(dir, "models.json.tmp");
                JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
                w.setIndent("  ");
                try { writeJson(w, root); } finally { w.close(); }
                if (!tmp.renameTo(f)) {
                    FileInputStream in = new FileInputStream(tmp);
                    FileOutputStream o2 = new FileOutputStream(f);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o2.write(buf, 0, n);
                    } finally { in.close(); o2.close(); }
                    tmp.delete();
                }
                return "ok";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        private File agentConfigFile(String name) {
            return new File(new File(getFilesDir(), "home/.pi/agent"), name);
        }

        /** auth.json 里有条目的 provider（只回类型，不回密钥）。 */
        @JavascriptInterface
        public String listAuthProviders() {
            try {
                File f = agentConfigFile("auth.json");
                if (!f.isFile() || f.length() == 0) return "[]";
                Map<String, Object> root = readMapFile(f);
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                for (Map.Entry<String, Object> en : root.entrySet()) {
                    if (!(en.getValue() instanceof Map)) continue;
                    Map<?, ?> v = castMap(en.getValue());
                    Object t = v.get("type");
                    w.beginObject();
                    w.name("id").value(en.getKey());
                    w.name("type").value(t instanceof String ? (String) t : "api_key");
                    w.endObject();
                }
                w.endArray();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":"
                        + quote("读取登录状态失败：" + String.valueOf(t.getMessage())) + "}";
            }
        }

        /** 清除某个内置 provider 保存的 API Key。 */
        @JavascriptInterface
        public String clearAuthProvider(final String id) {
            if (id == null || !id.matches("[a-z0-9-]+")) return "error: 无效的 provider";
            try {
                File f = agentConfigFile("auth.json");
                if (!f.isFile()) return "ok";
                Map<String, Object> root = readMapFileStrict(f);
                if (root.remove(id) == null) return "error: 配置里没有这个条目";
                writeMapFile(f, root);
                return "ok";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        /** 扩展版自定义接口保存：协议、认证头、每模型窗口、图片输入、key 留空保留。 */
        @JavascriptInterface
        public String saveCustomProviderEx(final String json) {
            try {
                Map<String, Object> p;
                try {
                    JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                    Object o;
                    try { o = readJson(r); } finally { r.close(); }
                    if (!(o instanceof Map)) return "error: 参数格式错误";
                    p = castMap(o);
                } catch (Throwable t) {
                    return "error: JSON 格式错误";
                }
                String id = strOf(p.get("id"), "").trim().toLowerCase(Locale.US);
                if (!id.matches("[a-z0-9][a-z0-9-]{0,40}")) return "error: 标识只能用 a-z、0-9 和 -";
                String name = strOf(p.get("name"), "").trim();
                String baseUrl = strOf(p.get("baseUrl"), "").trim();
                if (!(baseUrl.startsWith("http://") || baseUrl.startsWith("https://"))) return "error: 接口地址要以 http:// 或 https:// 开头";
                String api = strOf(p.get("api"), "openai-completions");
                if (!("openai-completions".equals(api) || "anthropic-messages".equals(api) || "openai-responses".equals(api))) return "error: 不支持的协议";
                Object ahObj = p.get("authHeader");
                boolean authHeader = !(ahObj instanceof Boolean) || Boolean.TRUE.equals(ahObj);
                boolean images = Boolean.TRUE.equals(p.get("supportsImages"));
                long ctx = numOf(p.get("contextWindow"), 0);
                if (ctx < 0) ctx = 0;
                if (ctx > 10000000) ctx = 10000000;

                List<Object> outModels = new ArrayList<Object>();
                Object mo = p.get("models");
                if (mo instanceof List) {
                    for (Object x : (List<?>) mo) {
                        String mid = null;
                        long cw = 0;
                        if (x instanceof String) mid = ((String) x).trim();
                        else if (x instanceof Map) {
                            Map<?, ?> mm = (Map<?, ?>) x;
                            mid = strOf(mm.get("id"), "").trim();
                            cw = numOf(mm.get("contextWindow"), 0);
                        }
                        if (mid == null || mid.length() == 0) continue;
                        boolean dup = false;
                        for (Object em : outModels) {
                            if (mid.equals(castMap(em).get("id"))) { dup = true; break; }
                        }
                        if (dup) continue;
                        if (outModels.size() >= 100) break;
                        Map<String, Object> m = new LinkedHashMap<String, Object>();
                        m.put("id", mid);
                        m.put("name", mid);
                        long useCw = cw > 0 ? cw : ctx;
                        if (useCw > 0) m.put("contextWindow", Math.min(useCw, 10000000L));
                        m.put("reasoning", true);
                        if (images) {
                            List<String> inp = new ArrayList<String>();
                            inp.add("text");
                            inp.add("image");
                            m.put("input", inp);
                        }
                        Map<String, Object> tmap = new LinkedHashMap<String, Object>();
                        tmap.put("off", "none");
                        tmap.put("minimal", "minimal");
                        tmap.put("low", "low");
                        tmap.put("medium", "medium");
                        tmap.put("high", "high");
                        tmap.put("xhigh", "xhigh");
                        tmap.put("max", "max");
                        m.put("thinkingLevelMap", tmap);
                        outModels.add(m);
                    }
                }
                if (outModels.isEmpty()) return "error: 至少填一个模型 ID";

                File dir = new File(getFilesDir(), "home/.pi/agent");
                File f = new File(dir, "models.json");
                Map<String, Object> root = readMapFileStrict(f);
                if (!root.containsKey("$schema")) root.put("$schema", "https://pi.dev/schemas/models.schema.json");
                Map<String, Object> providers;
                Object pobj = root.get("providers");
                if (pobj instanceof Map) providers = castMap(pobj);
                else { providers = new LinkedHashMap<String, Object>(); root.put("providers", providers); }

                Map<String, Object> prov = new LinkedHashMap<String, Object>();
                if (name.length() > 0) prov.put("name", name);
                prov.put("baseUrl", baseUrl);
                prov.put("api", api);
                prov.put("authHeader", authHeader);
                String k = strOf(p.get("key"), "").trim();
                if (k.length() == 0) {
                    Object oldProv = providers.get(id);
                    if (oldProv instanceof Map) {
                        Object oldKey = castMap(oldProv).get("apiKey");
                        if (oldKey instanceof String && ((String) oldKey).trim().length() > 0) k = ((String) oldKey).trim();
                    }
                }
                prov.put("apiKey", k.length() > 0 ? k : "local");
                prov.put("models", outModels);
                providers.put(id, prov);
                writeMapFile(f, root);
                return "ok";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        /** 清除自定义接口里的 API Key（保留接口与模型，key 变回占位 local）。 */
        @JavascriptInterface
        public String clearCustomProviderKey(final String id) {
            if (id == null || !id.matches("[a-z0-9][a-z0-9-]{0,40}")) return "error: 无效的标识";
            try {
                File f = agentConfigFile("models.json");
                if (!f.isFile()) return "error: 没有已保存的接口";
                Map<String, Object> root = readMapFileStrict(f);
                Object pobj = root.get("providers");
                if (!(pobj instanceof Map)) return "error: 配置里没有接口";
                Map<String, Object> providers = castMap(pobj);
                Object po = providers.get(id);
                if (!(po instanceof Map)) return "error: 接口不存在";
                Map<String, Object> prov = castMap(po);
                prov.put("apiKey", "local");
                writeMapFile(f, root);
                return "ok";
            } catch (Throwable t) {
                return fileError(t.getMessage());
            }
        }

        /** 测一下接口能不能连：GET 模型列表，返回状态码和发现的模型数。 */
        @JavascriptInterface
        public String testProviderJson(final String json) {
            String url = "", modelsUrl = "", key = "", api = "openai-completions", id = "";
            boolean authHeader = true;
            try {
                JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                Object o;
                try { o = readJson(r); } finally { r.close(); }
                if (o instanceof Map) {
                    Map<String, Object> m = castMap(o);
                    url = strOf(m.get("url"), "").trim();
                    modelsUrl = strOf(m.get("modelsUrl"), "").trim();
                    key = strOf(m.get("key"), "").trim();
                    api = strOf(m.get("api"), "openai-completions");
                    id = strOf(m.get("id"), "").trim();
                    Object ah = m.get("authHeader");
                    authHeader = !(ah instanceof Boolean) || Boolean.TRUE.equals(ah);
                }
            } catch (Throwable t) {
                return "{\"ok\":false,\"status\":0,\"detail\":\"参数格式错误\"}";
            }
            if (key.length() == 0 && id.length() > 0) {
                try {
                    Map<String, Object> root = readMapFileStrict(agentConfigFile("models.json"));
                    Object pobj = root.get("providers");
                    if (pobj instanceof Map) {
                        Object po = castMap(pobj).get(id);
                        if (po instanceof Map) {
                            String k2 = strOf(castMap(po).get("apiKey"), "");
                            if (k2.length() > 0 && !"local".equals(k2)) key = k2;
                        }
                    }
                } catch (Throwable t) {
                    // 读不出 key 就别发请求：否则服务端回 401，界面会说「Key 无效」，
                    // 用户会去重填一个本来正确的 Key。
                    return "{\"ok\":false,\"status\":0,\"detail\":"
                            + quote("读取已保存的 Key 失败：" + String.valueOf(t.getMessage())) + "}";
                }
            }
            String probe = modelsUrl;
            if (probe.length() == 0) {
                if (!(url.startsWith("http://") || url.startsWith("https://"))) {
                    return "{\"ok\":false,\"status\":0,\"detail\":\"接口地址要以 http:// 或 https:// 开头\"}";
                }
                String base = url;
                while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
                if (base.endsWith("/models")) probe = base;
                else if (base.endsWith("/v1") || base.endsWith("/v1beta")) probe = base + "/models";
                else if ("anthropic-messages".equals(api)) probe = base + "/v1/models";
                else probe = base + "/models";
            }
            java.net.HttpURLConnection conn = null;
            try {
                java.net.URL u = new java.net.URL(probe);
                conn = (java.net.HttpURLConnection) u.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setInstanceFollowRedirects(false);
                if (key.length() > 0) {
                    if (authHeader) conn.setRequestProperty("Authorization", "Bearer " + key);
                    else conn.setRequestProperty("x-api-key", key);
                }
                if ("anthropic-messages".equals(api)) conn.setRequestProperty("anthropic-version", "2023-06-01");
                conn.setRequestProperty("Accept", "application/json");
                int code = conn.getResponseCode();
                java.io.InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                StringBuilder sb = new StringBuilder();
                if (is != null) {
                    java.io.BufferedReader br = new java.io.BufferedReader(new InputStreamReader(is, "UTF-8"));
                    char[] buf = new char[4096];
                    int n;
                    int tot = 0;
                    while ((n = br.read(buf)) > 0 && tot < 65536) {
                        sb.append(buf, 0, n);
                        tot += n;
                    }
                    br.close();
                }
                String body = sb.toString();
                String detail = "";
                boolean ok = code >= 200 && code < 300;
                if (ok) {
                    int cnt = 0;
                    int at = 0;
                    while (true) {
                        int i1 = body.indexOf("\"id\"", at);
                        if (i1 < 0 || cnt >= 100000) break;
                        cnt++;
                        at = i1 + 4;
                    }
                    if (cnt > 0) {
                        detail = "发现 " + cnt + " 个模型";
                    } else {
                        // 2xx 但拿不到模型列表：多半是地址指到了网页或代理门户，
                        // 报「连接成功」会让用户带着一个用不了的接口去聊天。
                        String head = body.trim();
                        if (head.length() > 120) head = head.substring(0, 120);
                        head = head.replace('\n', ' ').replace('\r', ' ');
                        ok = false;
                        detail = "HTTP " + code + " 但没返回模型列表（响应 " + body.length() + " 字节）：" + head;
                    }
                } else {
                    detail = body.replace('\n', ' ').replace('\r', ' ');
                    if (detail.length() > 240) detail = detail.substring(0, 240);
                }
                return "{\"ok\":" + (ok ? "true" : "false")
                        + ",\"status\":" + code + ",\"detail\":" + quote(detail) + "}";
            } catch (Throwable t) {
                String m = String.valueOf(t.getMessage());
                if (m.length() > 200) m = m.substring(0, 200);
                return "{\"ok\":false,\"status\":0,\"detail\":" + quote(m) + "}";
            } finally {
                try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) {
                }
            }
        }

        /**
         * 自动拉取接口的模型清单：GET /models，把 id 和能猜到的上下文窗口返回给页面。
         * 返回 {"ok":true,"status":200,"models":[{"id":"x","contextWindow":128000}],"detail":""}
         */
        @JavascriptInterface
        public String fetchProviderModels(final String json) {
            String url = "", modelsUrl = "", key = "", api = "openai-completions", id = "";
            boolean authHeader = true;
            try {
                JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                Object o;
                try { o = readJson(r); } finally { r.close(); }
                if (o instanceof Map) {
                    Map<String, Object> m = castMap(o);
                    url = strOf(m.get("url"), "").trim();
                    modelsUrl = strOf(m.get("modelsUrl"), "").trim();
                    key = strOf(m.get("key"), "").trim();
                    api = strOf(m.get("api"), "openai-completions");
                    id = strOf(m.get("id"), "").trim();
                    Object ah = m.get("authHeader");
                    authHeader = !(ah instanceof Boolean) || Boolean.TRUE.equals(ah);
                }
            } catch (Throwable t) {
                return "{\"ok\":false,\"status\":0,\"detail\":\"参数格式错误\"}";
            }
            if (key.length() == 0 && id.length() > 0) {
                try {
                    Map<String, Object> root = readMapFileStrict(agentConfigFile("models.json"));
                    Object pobj = root.get("providers");
                    if (pobj instanceof Map) {
                        Object po = castMap(pobj).get(id);
                        if (po instanceof Map) {
                            String k2 = strOf(castMap(po).get("apiKey"), "");
                            if (k2.length() > 0 && !"local".equals(k2)) key = k2;
                        }
                    }
                } catch (Throwable t) {
                    // 读不出 key 就别发请求：否则服务端回 401，界面会说「Key 无效」，
                    // 用户会去重填一个本来正确的 Key。
                    return "{\"ok\":false,\"status\":0,\"detail\":"
                            + quote("读取已保存的 Key 失败：" + String.valueOf(t.getMessage())) + "}";
                }
            }
            String probe = modelsUrl;
            if (probe.length() == 0) {
                if (!(url.startsWith("http://") || url.startsWith("https://"))) {
                    return "{\"ok\":false,\"status\":0,\"detail\":\"接口地址要以 http:// 或 https:// 开头\"}";
                }
                String base = url;
                while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
                if (base.endsWith("/models")) probe = base;
                else if (base.endsWith("/v1") || base.endsWith("/v1beta")) probe = base + "/models";
                else if ("anthropic-messages".equals(api)) probe = base + "/v1/models";
                else probe = base + "/models";
            }
            java.net.HttpURLConnection conn = null;
            try {
                java.net.URL u = new java.net.URL(probe);
                conn = (java.net.HttpURLConnection) u.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(10000);
                conn.setInstanceFollowRedirects(false);
                if (key.length() > 0) {
                    if (authHeader) conn.setRequestProperty("Authorization", "Bearer " + key);
                    else conn.setRequestProperty("x-api-key", key);
                }
                if ("anthropic-messages".equals(api)) conn.setRequestProperty("anthropic-version", "2023-06-01");
                conn.setRequestProperty("Accept", "application/json");
                int code = conn.getResponseCode();
                java.io.InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                StringBuilder sb = new StringBuilder();
                if (is != null) {
                    java.io.BufferedReader br = new java.io.BufferedReader(new InputStreamReader(is, "UTF-8"));
                    char[] buf = new char[4096];
                    int n;
                    int tot = 0;
                    while ((n = br.read(buf)) > 0 && tot < 262144) {
                        sb.append(buf, 0, n);
                        tot += n;
                    }
                    br.close();
                }
                String body = sb.toString();
                if (code < 200 || code >= 300) {
                    String detail = body.replace('\n', ' ').replace('\r', ' ');
                    if (detail.length() > 240) detail = detail.substring(0, 240);
                    return "{\"ok\":false,\"status\":" + code + ",\"detail\":" + quote(detail) + "}";
                }
                java.util.List<Object> list = new java.util.ArrayList<Object>();
                try {
                    JsonReader jr = new JsonReader(new java.io.StringReader(body));
                    Object parsed;
                    try { parsed = readJson(jr); } finally { jr.close(); }
                    Object arr = null;
                    if (parsed instanceof List) arr = parsed;
                    else if (parsed instanceof Map) {
                        Map<String, Object> m = castMap(parsed);
                        if (m.get("data") instanceof List) arr = m.get("data");
                        else if (m.get("models") instanceof List) arr = m.get("models");
                    }
                    if (arr instanceof List) {
                        java.util.Set<String> seen = new java.util.HashSet<String>();
                        for (Object it : (List<?>) arr) {
                            String mid = null;
                            long cw = 0;
                            if (it instanceof String) mid = ((String) it).trim();
                            else if (it instanceof Map) {
                                Map<?, ?> mm = (Map<?, ?>) it;
                                Object oid = mm.get("id");
                                if (oid == null) oid = mm.get("name");
                                if (oid != null) mid = String.valueOf(oid).trim();
                                String[] cwKeys = new String[]{"contextWindow", "context_window", "context_length",
                                        "max_context_length", "maxContextLength", "max_input_tokens", "inputTokenLimit"};
                                for (String ck : cwKeys) {
                                    Object cv = mm.get(ck);
                                    if (cv instanceof Number) { cw = ((Number) cv).longValue(); break; }
                                }
                                if (cw == 0) {
                                    Object lim = mm.get("limit");
                                    if (lim instanceof Map && ((Map<?, ?>) lim).get("context") instanceof Number) {
                                        cw = ((Number) ((Map<?, ?>) lim).get("context")).longValue();
                                    }
                                }
                            }
                            if (mid == null || mid.length() == 0) continue;
                            if (!seen.add(mid)) continue;
                            if (cw < 0) cw = 0;
                            if (cw > 10000000) cw = 10000000;
                            Map<String, Object> m = new LinkedHashMap<String, Object>();
                            m.put("id", mid);
                            if (cw > 0) m.put("contextWindow", cw);
                            list.add(m);
                            if (list.size() >= 500) break;
                        }
                    }
                } catch (Throwable parseErr) {
                    return "{\"ok\":false,\"status\":" + code + ",\"detail\":\"返回的不是 JSON 模型清单\"}";
                }
                if (list.isEmpty()) {
                    return "{\"ok\":false,\"status\":" + code + ",\"detail\":\"接口没有返回模型\"}";
                }
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("status").value(code);
                w.name("models").beginArray();
                for (Object mo : list) {
                    Map<?, ?> mm = (Map<?, ?>) mo;
                    w.beginObject();
                    w.name("id").value(String.valueOf(mm.get("id")));
                    Object cw = mm.get("contextWindow");
                    if (cw instanceof Number) w.name("contextWindow").value(((Number) cw).longValue());
                    w.endObject();
                }
                w.endArray();
                w.name("detail").value("发现 " + list.size() + " 个模型");
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                String m = String.valueOf(t.getMessage());
                if (m.length() > 200) m = m.substring(0, 200);
                return "{\"ok\":false,\"status\":0,\"detail\":" + quote(m) + "}";
            } finally {
                try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) {
                }
            }
        }

        /** 应用与运行时版本信息（运行时版本从 usr 里的 package.json 读，不写死）。 */
        @JavascriptInterface
        public String appInfo() {
            StringWriter sw = new StringWriter();
            try {
                android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                // piVer 读不到就留空，piVersionState 说明原因，别让界面把「读失败」
                // 和「运行时没装」混成同一句话。
                String piVer = "";
                String piVerState = "missing";
                try {
                    File pkg = new File(getFilesDir(),
                            "usr/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
                    if (pkg.isFile()) {
                        String txt = new String(readSmall(pkg, 8192), "UTF-8");
                        java.util.regex.Matcher m = java.util.regex.Pattern
                                .compile("\"version\"\s*:\s*\"([^\"]+)\"").matcher(txt);
                        if (m.find()) {
                            piVer = m.group(1);
                            piVerState = "ok";
                        } else {
                            piVerState = "unreadable";
                        }
                    }
                } catch (Throwable t) {
                    piVerState = "unreadable";
                }
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("versionName").value(pi.versionName == null ? "" : pi.versionName);
                w.name("versionCode").value(pi.getLongVersionCode());
                w.name("piVersion").value(piVer);
                w.name("piVersionState").value(piVerState);
                w.name("packageName").value(getPackageName());
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "{\"versionName\":\"\",\"versionCode\":0,\"piVersion\":\"\","
                        + "\"piVersionState\":\"error\"}";
            }
        }

        /**
         * 取版本号里的第一段 x[.y[.z]]。返回 null 表示这个 tag 根本不是版本号
         * （如 "nightly"、"release-notes"），调用方必须把「无法比较」和
         * 「已是最新」区分开，否则会对着一个 nightly tag 告诉用户不用升级。
         */
        private static int[] versionParts(String v) {
            if (v == null) return null;
            java.util.regex.Matcher m = java.util.regex.Pattern
                    .compile("(\\d+)(?:\\.(\\d+))?(?:\\.(\\d+))?").matcher(v);
            if (!m.find()) return null;
            int[] out = new int[]{0, 0, 0};
            for (int i = 0; i < 3; i++) {
                String g = m.group(i + 1);
                if (g == null) break;
                try { out[i] = Integer.parseInt(g); } catch (Throwable ignored) {
                    return null;
                }
            }
            return out;
        }

        /** 只有两边都能解析成版本号时才比较；否则返回 Integer.MIN_VALUE 表示「无法比较」。 */
        private static int compareVersions(String a, String b) {
            int[] x = versionParts(a), y = versionParts(b);
            if (x == null || y == null) return Integer.MIN_VALUE;
            for (int i = 0; i < 3; i++) {
                if (x[i] != y[i]) return x[i] < y[i] ? -1 : 1;
            }
            return 0;
        }

        /** 查 GitHub 最新 Release，和本机版本比较。只读公开接口，不上传任何本机信息。 */
        @JavascriptInterface
        public String checkUpdate() {
            java.net.HttpURLConnection conn = null;
            try {
                String api = "https://api.github.com/repos/sovoyf999/pi-desktop/releases/latest";
                conn = (java.net.HttpURLConnection) new java.net.URL(api).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(10000);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("User-Agent", "PiDesktop-Android");
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    return "{\"ok\":false,\"status\":" + code + ",\"detail\":\"GitHub 返回 HTTP " + code + "\"}";
                }
                StringBuilder sb = new StringBuilder();
                java.io.BufferedReader br = new java.io.BufferedReader(
                        new InputStreamReader(conn.getInputStream(), "UTF-8"));
                char[] buf = new char[4096];
                int n, tot = 0;
                while ((n = br.read(buf)) > 0 && tot < 524288) { sb.append(buf, 0, n); tot += n; }
                br.close();
                JsonReader jr = new JsonReader(new java.io.StringReader(sb.toString()));
                Object parsed;
                try { parsed = readJson(jr); } finally { jr.close(); }
                if (!(parsed instanceof Map)) return "{\"ok\":false,\"status\":" + code + ",\"detail\":\"返回格式错误\"}";
                Map<String, Object> m = castMap(parsed);
                String tag = strOf(m.get("tag_name"), "");
                String name = strOf(m.get("name"), tag);
                String body = strOf(m.get("body"), "");
                if (body.length() > 6000) body = body.substring(0, 6000);
                String published = strOf(m.get("published_at"), "");
                String apkUrl = "", apkName = "";
                long apkSize = 0;
                Object assets = m.get("assets");
                if (assets instanceof List) {
                    for (Object a : (List<?>) assets) {
                        if (!(a instanceof Map)) continue;
                        Map<?, ?> am = (Map<?, ?>) a;
                        String an = strOf(am.get("name"), "");
                        String au = strOf(am.get("browser_download_url"), "");
                        if (!an.toLowerCase(Locale.US).endsWith(".apk") || au.length() == 0) continue;
                        apkUrl = au;
                        apkName = an;
                        Object sz = am.get("size");
                        if (sz instanceof Number) apkSize = ((Number) sz).longValue();
                        break;
                    }
                }
                android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                String cur = pi.versionName == null ? "" : pi.versionName;
                int cmp = compareVersions(tag, cur);
                // cmp == MIN_VALUE：tag 不是版本号，别假装比过
                boolean newer = cmp != Integer.MIN_VALUE && cmp > 0;
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginObject();
                w.name("ok").value(true);
                w.name("status").value(code);
                w.name("current").value(cur);
                w.name("tag").value(tag);
                w.name("name").value(name);
                w.name("notes").value(body);
                w.name("publishedAt").value(published);
                w.name("apkUrl").value(apkUrl);
                w.name("apkName").value(apkName);
                w.name("apkSize").value(apkSize);
                w.name("newer").value(newer);
                w.name("comparable").value(cmp != Integer.MIN_VALUE);
                w.endObject();
                w.close();
                return sw.toString();
            } catch (Throwable t) {
                String msg = String.valueOf(t.getMessage());
                if (msg.length() > 200) msg = msg.substring(0, 200);
                return "{\"ok\":false,\"status\":0,\"detail\":" + quote(msg) + "}";
            } finally {
                try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) {
                }
            }
        }

        /**
         * 异步版检查更新：网络请求放到后台线程，结果用 js() 回调页面，
         * 避免同步 @JavascriptInterface 调用把 WebView 的 JS 线程卡住十几秒。
         */
        @JavascriptInterface
        public void checkUpdateAsync() {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    String r;
                    try {
                        r = checkUpdate();
                    } catch (Throwable t) {
                        r = "{\"ok\":false,\"status\":0,\"detail\":" + quote(String.valueOf(t.getMessage())) + "}";
                    }
                    js("window.piUpdateResult && window.piUpdateResult(" + r + ")");
                }
            }, "pi-update-check").start();
        }

        /** 异步版下载：大文件下载同样不能占着 JS 线程。 */
        @JavascriptInterface
        public void downloadUpdateAsync(final String url, final String name) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    String r;
                    try {
                        r = downloadUpdate(url, name);
                    } catch (Throwable t) {
                        r = fileError("下载失败：" + t.getMessage());
                    }
                    js("window.piUpdateDownload && window.piUpdateDownload(" + r + ")");
                }
            }, "pi-update-download").start();
        }

        /** 更新包只允许从 GitHub 的发布域名下载。 */
        private static boolean isUpdateHost(String host) {
            return "github.com".equals(host)
                    || "objects.githubusercontent.com".equals(host)
                    || "release-assets.githubusercontent.com".equals(host);
        }

        /** 下载新版本 APK 到工作区 downloads/，返回相对路径给页面点安装。 */
        @JavascriptInterface
        public String downloadUpdate(final String url, final String name) {
            File tmp = null;
            try {
                if (url == null || !url.startsWith("https://")) return fileError("只接受 https 下载地址");
                java.net.URL u = new java.net.URL(url);
                String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.US);
                if (!isUpdateHost(host)) return fileError("下载地址不在允许的域名内");
                String safe = (name == null ? "update.apk" : name).replaceAll("[^A-Za-z0-9._-]", "_");
                if (!safe.toLowerCase(Locale.US).endsWith(".apk")) safe = safe + ".apk";
                File dir = new File(getFilesDir(), "home/workspace/downloads");
                if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建下载目录");
                File out = new File(dir, safe);
                tmp = new File(dir, safe + ".part");
                // 逐跳校验重定向：只放行 https 与 GitHub 发布域名，避免被跳去任意主机。
                java.net.URL cur = u;
                int hops = 0;
                while (true) {
                    java.net.HttpURLConnection c = (java.net.HttpURLConnection) cur.openConnection();
                    c.setRequestMethod("GET");
                    c.setConnectTimeout(10000);
                    c.setReadTimeout(20000);
                    c.setInstanceFollowRedirects(false);
                    c.setRequestProperty("User-Agent", "PiDesktop-Android");
                    int code = c.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = c.getHeaderField("Location");
                        try { c.disconnect(); } catch (Throwable ignored) {
                        }
                        if (loc == null || loc.length() == 0) return fileError("下载失败：重定向缺少地址");
                        if (++hops > 5) return fileError("下载失败：重定向次数过多");
                        java.net.URL next = new java.net.URL(cur, loc);
                        if (!"https".equalsIgnoreCase(next.getProtocol())) return fileError("只接受 https 下载地址");
                        String nh = next.getHost() == null ? "" : next.getHost().toLowerCase(Locale.US);
                        if (!isUpdateHost(nh)) return fileError("下载地址不在允许的域名内");
                        cur = next;
                        continue;
                    }
                    if (code < 200 || code >= 300) {
                        try { c.disconnect(); } catch (Throwable ignored) {
                        }
                        return fileError("下载失败：HTTP " + code);
                    }
                    long got = 0;
                    long expect = c.getContentLengthLong();
                    String tooBig = null;
                    try {
                        FileOutputStream fo = new FileOutputStream(tmp);
                        try {
                            java.io.InputStream in = c.getInputStream();
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                got += n;
                                if (got > 400L * 1024 * 1024) { tooBig = "安装包超过 400 MB，已中止"; break; }
                                fo.write(buf, 0, n);
                            }
                        } finally {
                            fo.close();
                        }
                    } finally {
                        try { c.disconnect(); } catch (Throwable ignored) {
                        }
                    }
                    if (tooBig != null) return fileError(tooBig);
                    if (got < 1024) return fileError("下载内容不完整");
                    // 服务器给了长度就必须对得上：中途断流时 read 返回 -1 不抛异常，
                    // 只靠 got>=1024 会把截断的 APK 当成下载成功交给安装器。
                    if (expect > 0 && got != expect) {
                        return fileError("下载不完整：收到 " + got + " / " + expect + " 字节");
                    }
                    if (out.exists() && !out.delete()) return fileError("无法覆盖旧的安装包");
                    if (!tmp.renameTo(out)) {
                        FileInputStream in2 = new FileInputStream(tmp);
                        FileOutputStream o2 = new FileOutputStream(out);
                        try {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in2.read(buf)) > 0) o2.write(buf, 0, n);
                        } finally {
                            in2.close();
                            o2.close();
                        }
                        if (!tmp.delete()) tmp.deleteOnExit();
                    }
                    tmp = null;
                    // path 给界面显示，abs 给安装器用：workspaceRoot() 可能停在某个子项目，
                    // 相对路径在切换项目后就解析不到这个文件了。
                    return "{\"ok\":true,\"path\":\"downloads/" + safe + "\",\"abs\":"
                            + quote(out.getAbsolutePath()) + ",\"bytes\":" + got + "}";
                }
            } catch (Throwable t) {
                return fileError("下载失败：" + t.getMessage());
            } finally {
                // 中途失败时别把半个安装包留在 downloads/ 里
                if (tmp != null && tmp.exists() && !tmp.delete()) tmp.deleteOnExit();
            }
        }

        private File piConfigFile(String name) {
            // Editable text configs only. models.json contains plaintext API keys
            // and is never exposed to page JS; auth.json stays private as well.
            if (!"mcp.json".equals(name) && !"AGENTS.md".equals(name)
                    && !"APPEND_SYSTEM.md".equals(name) && !"MEMORY.md".equals(name)) return null;
            return new File(new File(getFilesDir(), "home/.pi/agent"), name);
        }

        @JavascriptInterface
        public String versionName() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Throwable t) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean authConfigured() {
            try {
                File agent = new File(getFilesDir(), "home/.pi/agent");
                File[] candidates = new File[]{
                        new File(agent, "auth.json"),
                        new File(agent, "models-store.json"),
                        new File(agent, "models.json"),
                        new File(getFilesDir(), "home/.pi/pi-glass-agent/models.json")
                };
                for (File f : candidates) {
                    if (f == null || !f.isFile() || f.length() <= 4) continue;
                    String s = new String(readSmall(f, 4096), "UTF-8").trim();
                    if (s.length() <= 2 || s.equals("{}") || s.equals("[]")) continue;
                    if (f.getName().equals("auth.json")) return true;
                    if (s.contains("\"apiKey\"") || s.contains("\"baseUrl\"")) return true;
                }
            } catch (Throwable ignored) {
            }
            return false;
        }

        private byte[] readSmall(File f, int max) {
            FileInputStream in = null;
            try {
                in = new FileInputStream(f);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[1024];
                int n;
                while ((n = in.read(buf)) > 0 && out.size() < max) out.write(buf, 0, Math.min(n, max - out.size()));
                return out.toByteArray();
            } catch (Throwable t) {
                return new byte[0];
            } finally {
                try { if (in != null) in.close(); } catch (Throwable ignored) { }
            }
        }

        @JavascriptInterface
        public boolean needsOnboarding() {
            try {
                SharedPreferences p = getSharedPreferences("pi_onboard", MODE_PRIVATE);
                if (p.getBoolean("done", false)) return false;
                if (authConfigured()) {
                    p.edit().putBoolean("done", true).apply();
                    return false;
                }
                return true;
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public void completeOnboarding() {
            getSharedPreferences("pi_onboard", MODE_PRIVATE).edit().putBoolean("done", true).apply();
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean requestIgnoreBatteryOptimizations() {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
                return true;
            } catch (Throwable t) {
                try {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    return true;
                } catch (Throwable ignored) {
                    d("battery settings unavailable");
                    return false;
                }
            }
        }

        @JavascriptInterface
        public boolean openAppSettings() {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
                return true;
            } catch (Throwable t) {
                d("app settings unavailable");
                return false;
            }
        }

        @JavascriptInterface
        public String workspacePath() {
            java.io.File base = new java.io.File(getFilesDir(), "home/workspace");
            String rel = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
            try {
                java.io.File f = new java.io.File(base, rel == null ? "" : rel);
                String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
                if (fp.equals(bp) || fp.startsWith(bp + java.io.File.separator)) return f.getAbsolutePath();
            } catch (Throwable ignored) {
            }
            return base.getAbsolutePath();
        }

        @JavascriptInterface
        public String listProjects() {
            try {
                java.io.File base = new java.io.File(getFilesDir(), "home/workspace");
                base.mkdirs();
                String cur = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
                StringWriter sw = new StringWriter();
                JsonWriter w = new JsonWriter(sw);
                w.beginArray();
                w.beginObject(); w.name("name").value("工作区根目录"); w.name("path").value(""); w.name("current").value(cur == null || cur.length() == 0); w.endObject();
                java.io.File[] fs = base.listFiles();
                if (fs != null) {
                    Arrays.sort(fs, new Comparator<java.io.File>() {
                        @Override public int compare(java.io.File a, java.io.File b) { return a.getName().compareToIgnoreCase(b.getName()); }
                    });
                    for (java.io.File f : fs) {
                        if (f == null || !f.isDirectory() || f.getName().startsWith(".")) continue;
                        w.beginObject(); w.name("name").value(f.getName()); w.name("path").value(f.getName()); w.name("current").value(f.getName().equals(cur)); w.endObject();
                    }
                }
                w.endArray(); w.close();
                return sw.toString();
            } catch (Throwable t) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String selectProject(final String rel) {
            try {
                java.io.File base = new java.io.File(getFilesDir(), "home/workspace");
                java.io.File f = new java.io.File(base, rel == null ? "" : rel);
                String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
                if (!fp.equals(bp) && !fp.startsWith(bp + java.io.File.separator)) return "{\"ok\":false,\"error\":\"路径不在工作区\"}";
                if (!f.isDirectory() && !f.mkdirs()) return "{\"ok\":false,\"error\":\"项目目录不存在\"}";
                getSharedPreferences("pi_project", MODE_PRIVATE).edit().putString("path", rel == null ? "" : rel).apply();
                return "{\"ok\":true}";
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":\"切换失败\"}";
            }
        }

        @JavascriptInterface
        public void send(final String b64) {
            PiService s = service;
            if (s != null && b64 != null) {
                try {
                    s.write(Base64.decode(b64, Base64.NO_WRAP));
                } catch (Throwable ignored) {
                }
            }
        }

        @JavascriptInterface
        public void resize(final int cols, final int rows) {
            pendingCols = clampCols(cols);
            pendingRows = clampRows(rows);
            PiService s = service;
            if (s != null) s.resize(pendingCols, pendingRows);
        }

        @JavascriptInterface
        public void action(final String a) {
            PiService s = service;
            if (s == null || a == null) return;
            if ("restart".equals(a)) {
                s.restart(pendingCols, pendingRows);
            } else if ("redraw".equals(a)) {
                s.resize(pendingCols, pendingRows);
            } else if ("focus".equals(a)) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (web != null) {
                            web.requestFocus();
                            web.evaluateJavascript("window.piFocus && window.piFocus()", null);
                        }
                    }
                });
            }
        }

        @JavascriptInterface
        public void copyText(final String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("Pi", text == null ? "" : text));
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this, "已复制", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (Throwable t) {
                Log.w("PiDesktop", "copyText failed", t);
            }
        }

        @JavascriptInterface
        public void openUrl(final String url) {
            if (url == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Throwable t) {
                        Toast.makeText(MainActivity.this, "无法打开链接", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void copyLog(final String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("Pi log", text == null ? "" : text));
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this, "日志已复制", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (Throwable t) {
                Log.w("PiDesktop", "copyLog failed", t);
            }
        }
    }
}