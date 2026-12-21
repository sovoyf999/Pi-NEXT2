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
import android.view.ViewGroup;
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

/**
 * WebView JavaScript 桥的实现。140 个 JavascriptInterface 方法从 MainActivity.Bridge
 * 整体搬来；宿主能力通过 {@code host} 访问，JS 可见契约不变。
 */
final class WebBridge {
    private final MainActivity host;

    WebBridge(MainActivity host) { this.host = host; }

    @JavascriptInterface
    public void dockSelected(final int index) { host.nativeDockSelected(index); }

    @JavascriptInterface
    public void dockVisible(final boolean visible) { host.nativeDockVisible(visible); }

    @JavascriptInterface
    public void dockVisibleNow(final boolean visible) { host.nativeDockVisibleNow(visible); }

    @JavascriptInterface
    public void dockRefresh() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.refreshLater(60);
            }
        });
    }

    @JavascriptInterface
    public void dockGlass(final boolean on) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setGlassEnabled(on);
            }
        });
    }

    @JavascriptInterface
    public void dockBlur(final boolean on) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setBlurEnabled(on);
            }
        });
    }

    @JavascriptInterface
    public void setUiStyle(final String style) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setUiStyle(style == null ? "miuix" : style);
            }
        });
    }

    @JavascriptInterface
    public void dockFloat(final boolean on) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setFloatEnabled(on);
            }
        });
    }

    /** 界面语言切换时下发底栏四个标签（"|" 分隔）。原生 Compose 绘制，DOM 翻译够不着。 */
    @JavascriptInterface
    public void dockLabels(final String joined) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setLabels(joined == null ? "" : joined);
            }
        });
    }

    @JavascriptInterface
    public void dockTheme(final boolean dark) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setThemeDark(dark);
                if (host.composer != null) host.composer.setThemeDark(dark);
            }
        });
    }

    @JavascriptInterface
    public void setDefaultModel(final String provider, final String modelId) {
        host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).edit()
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
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.setAccentColor(accent);
            }
        });
    }

    @JavascriptInterface
    public void notifyDone(final String title, final String text) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    android.app.NotificationManager nm =
                        (android.app.NotificationManager) host.getSystemService(Context.NOTIFICATION_SERVICE);
                    if (nm == null) return;
                    if (Build.VERSION.SDK_INT >= 26) {
                        android.app.NotificationChannel ch = new android.app.NotificationChannel(
                            "pi_done", "Pi 完成提醒", android.app.NotificationManager.IMPORTANCE_DEFAULT);
                        ch.setDescription("任务完成时提醒");
                        nm.createNotificationChannel(ch);
                    }
                    android.app.Notification.Builder b = Build.VERSION.SDK_INT >= 26
                        ? new android.app.Notification.Builder(host, "pi_done")
                        : new android.app.Notification.Builder(host);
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
            host.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try { host.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, MainActivity.REQ_NOTIF); }
                    catch (Throwable ignored) { }
                }
            });
        }
    }

    @JavascriptInterface
    public void setPredictiveBack(final boolean on) {
        host.predictiveBackOn = on;
    }

    @JavascriptInterface
    public void pageBg(final String color) {
        final int c;
        try {
            c = android.graphics.Color.parseColor(color.trim());
        } catch (Throwable t) {
            return;
        }
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.pageBgView != null) host.pageBgView.setBackgroundColor(c);
                if (host.dock != null) host.dock.setPageBg(c);
                if (host.composer != null) host.composer.setPageBg(c);
            }
        });
    }

    @JavascriptInterface
    public void composerRect(final double l, final double t, final double w,
                             final double h, final double r, final boolean vis) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.composer != null) {
                    host.composer.setRect((float) l, (float) t, (float) w, (float) h, (float) r, vis);
                }
            }
        });
    }

    @JavascriptInterface
    public void composerRefresh() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.composer != null) host.composer.refreshLater(60);
            }
        });
    }

    @JavascriptInterface
    public String glassGet() {
        try { return host.dock != null ? host.dock.glassJson() : "{}"; } catch (Throwable t) { return "{}"; }
    }

    @JavascriptInterface
    public void glassApply(final String json) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.glassApply(json);
            }
        });
    }

    @JavascriptInterface
    public void glassSave() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.glassSave();
            }
        });
    }

    @JavascriptInterface
    public void glassRevert() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.glassRevert();
            }
        });
    }

    @JavascriptInterface
    public void glassReset() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.glassReset();
            }
        });
    }

    @JavascriptInterface
    public void glassPreset(final String name) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.dock != null) host.dock.glassPreset(name);
            }
        });
    }

    @JavascriptInterface
    public boolean nativeDockEnabled() { return true; }

    @JavascriptInterface
    public void ready(final int cols, final int rows) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.pageReady = true;
                host.uiHandler.post(host.rpcFlush);
                host.pendingCols = MainActivity.clampCols(cols);
                host.pendingRows = MainActivity.clampRows(rows);
                host.flushDiag();
                host.d("bridge ready " + host.pendingCols + "x" + host.pendingRows);
                if (host.service != null) {
                    if (host.wantAuth != null) { host.service.startOAuth(host.wantAuth); host.wantAuth = null; }
                    if (host.wantRpc) host.service.startRpc();
                    if (host.wantShell) host.service.startShell(host.pendingCols, host.pendingRows);
                    else if (host.wantTty) host.service.ensureStarted(host.pendingCols, host.pendingRows);
                    host.startPendingRpcSlots();
                }
            }
        });
    }

    @JavascriptInterface
    public void startOAuth(final String provider) {
        host.wantRpc = false;
        host.wantTty = false;
        host.wantShell = false;
        PiService s = host.service;
        if (s == null) {
            host.wantAuth = provider;
            host.toast("服务连上后会自动开始登录");
            return;
        }
        s.startOAuth(provider);
        host.d("startOAuth " + provider);
    }

    @JavascriptInterface
    public void authInput(final String text) {
        PiService s = host.service;
        if (s != null) s.authInput(text);
    }

    @JavascriptInterface
    public void authCancel() {
        PiService s = host.service;
        if (s != null) s.authCancel();
        host.d("authCancel");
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
            File dir = new File(host.getFilesDir(), "home/.pi/agent");
            if (!dir.isDirectory() && !dir.mkdirs()) {
                return "error: 无法创建配置目录";
            }
            File f = new File(dir, "auth.json");
            // auth.json 坏了就报错，不能拿空 Map 顶上：那会把用户其他 provider
            // 的登录凭据整份覆盖掉，而界面还提示保存成功。
            Map<String, Object> root = readMapFileStrict(f);
            Map<String, Object> cred = new LinkedHashMap<String, Object>();
            cred.put("type", "api_key");
            cred.put("key", key.trim());
            root.put(provider, cred);

            File tmp = new File(dir, "auth.json.tmp");
            JsonWriter w = new JsonWriter(new OutputStreamWriter(new FileOutputStream(tmp), "UTF-8"));
            w.setIndent("  ");
            try {
                MainActivity.writeJson(w, root);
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

    /**
     * 会话标签缓存：path → [lastModified, length, label]。
     * listSessions() 原来每次都要把每个 .jsonl 的前 8KB（甚至前 600 行）读一遍来
     * 猜标题，几百个会话就是几百次文件读取；抽屉每开一次要跑两遍，界面就卡住。
     * 文件没变（mtime + 大小一致）时直接复用上次算好的标题。
     */
    private static final java.util.HashMap<String, long[]> SESSION_LABEL_META = new java.util.HashMap<String, long[]>();
    private static final java.util.HashMap<String, String> SESSION_LABEL_TEXT = new java.util.HashMap<String, String>();

    @JavascriptInterface
    public String listSessions() {
        try {
            File dir = new File(host.getFilesDir(), "home/.pi/chat-sessions");
            // 抽屉一打开就把正文索引在后台热起来，第一次搜索不用等磁盘。
            SessionIndex.warmAsync(dir);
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
                String label;
                String abs = f.getAbsolutePath();
                long mtime = f.lastModified(), len2 = f.length();
                synchronized (SESSION_LABEL_META) {
                    long[] meta = SESSION_LABEL_META.get(abs);
                    if (meta != null && meta[0] == mtime && meta[1] == len2) {
                        label = SESSION_LABEL_TEXT.get(abs);
                    } else {
                        label = null;
                    }
                }
                if (label == null) {
                    label = "";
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
                    if (label.length() == 0) label = firstUserText(f);
                    synchronized (SESSION_LABEL_META) {
                        SESSION_LABEL_META.put(abs, new long[]{mtime, len2});
                        SESSION_LABEL_TEXT.put(abs, label);
                    }
                }
                String custom = host.getSharedPreferences("pi_session_names", Context.MODE_PRIVATE)
                        .getString(f.getAbsolutePath(), "");
                if (custom != null && custom.length() > 0) label = custom;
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
            SharedPreferences.Editor ed = host.getSharedPreferences("pi_session_names", Context.MODE_PRIVATE).edit();
            if (name == null || name.trim().length() == 0) ed.remove(f.getAbsolutePath());
            else ed.putString(f.getAbsolutePath(), name.trim());
            ed.apply();
            synchronized (SESSION_LABEL_META) {
                SESSION_LABEL_META.remove(f.getAbsolutePath());
                SESSION_LABEL_TEXT.remove(f.getAbsolutePath());
            }
            SessionIndex.invalidate(f.getAbsolutePath());
            return "{\"ok\":true}";
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"重命名失败\"}";
        }
    }

    /** 读取会话 jsonl 供前端导出（session-export.js 纯函数渲染），上限 4MB。 */
    @JavascriptInterface
    public String readSession(final String path) {
        try {
            File f = new File(path == null ? "" : path);
            File root = new File(host.getFilesDir(), "home/.pi/chat-sessions");
            String rp = root.getCanonicalPath(), fp = f.getCanonicalPath();
            if (!fp.startsWith(rp + File.separator) || !f.isFile()) return fileError("会话不存在");
            if (java.nio.file.Files.isSymbolicLink(f.toPath())) return fileError("会话路径不合法");
            int limit = (int) Math.min(f.length(), 4L * 1024 * 1024);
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
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("name").value(f.getName());
            w.name("truncated").value(f.length() > limit);
            w.name("text").value(new String(data, 0, off, "UTF-8"));
            w.endObject(); w.close();
            return sw.toString();
        } catch (Throwable t) {
            return fileError("读取会话失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public String shareSession(final String path) {
        try {
            File f = new File(path == null ? "" : path);
            File root = new File(host.getFilesDir(), "home/.pi/chat-sessions");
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
            host.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_SEND);
                        i.setType("text/plain");
                        i.putExtra(Intent.EXTRA_SUBJECT, "Pi 会话");
                        i.putExtra(Intent.EXTRA_TEXT, shareText);
                        host.startActivity(Intent.createChooser(i, "分享会话"));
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
            File root = new File(host.getFilesDir(), "home/.pi/chat-sessions");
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
            host.getSharedPreferences("pi_session_names", Context.MODE_PRIVATE).edit().remove(f.getAbsolutePath()).apply();
            synchronized (SESSION_LABEL_META) {
                SESSION_LABEL_META.remove(f.getAbsolutePath());
                SESSION_LABEL_TEXT.remove(f.getAbsolutePath());
            }
            SessionIndex.invalidate(f.getAbsolutePath());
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
        File base = new File(host.getFilesDir(), "home/workspace");
        if (!base.isDirectory()) base.mkdirs();
        String rel = host.getSharedPreferences("pi_project", Context.MODE_PRIVATE).getString("path", "");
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
            File root, f;
            if (s.startsWith("/")) {
                // Tools report the files they wrote as absolute paths (cwd is the
                // workspace). Resolve those against the whole workspace instead of
                // joining them onto the current project dir, which made every
                // artifact click fail with "文件不存在". Absolute access stays
                // inside home/workspace so .pi credentials remain unreachable.
                root = new File(host.getFilesDir(), "home/workspace");
                f = new File(s);
            } else {
                root = workspaceRoot();
                f = new File(root, s);
            }
            // 真实路径核对：canonical 必须落在工作区内。
            String rp = root.getCanonicalPath();
            String fp = f.getCanonicalPath();
            if (!fp.equals(rp) && !fp.startsWith(rp + File.separator)) return null;
            // 字面路径核对：从根到目标逐段看有没有符号链接。只比 canonical
            // 拦不住「工作区内的链接指向外部」之后再被 replace 的竞态。
            if (!literalWithinRoot(root, f)) return null;
            return f;
        } catch (Throwable t) {
            return null;
        }
    }

    /** 字面路径逐段校验：每一段都必须是根目录下的真实子项，且自身不是符号链接。 */
    private static boolean literalWithinRoot(File root, File target) {
        try {
            String r = root.getAbsolutePath();
            String t = target.getAbsolutePath();
            if (!t.equals(r) && !t.startsWith(r + File.separator)) return false;
            if (t.equals(r)) return true;
            String rest = t.substring(r.length() + 1);
            File cursor = new File(r);
            for (String seg : rest.split(File.separator)) {
                if (seg.isEmpty() || seg.equals(".")) continue;
                if (seg.equals("..")) return false;
                cursor = new File(cursor, seg);
                if (java.nio.file.Files.isSymbolicLink(cursor.toPath())) return false;
            }
            return true;
        } catch (Throwable t) {
            return false;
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
            if (host.mediaServer == null) return "";
            File f = safeWorkspaceFile(rel);
            if (f == null || !f.isFile()) return "";
            return host.mediaServer.urlFor(f);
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
            w.name("url").value(host.mediaServer == null ? "" : host.mediaServer.urlFor(f));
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
            File dir = new File(host.getFilesDir(), "home/workspace/.pi-attachments/frames");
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
            File ws = new File(host.getFilesDir(), "home/workspace");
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
            File root = new File(host.getFilesDir(), "control/subagents");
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

    /**
     * Office 文档预览：用运行时自带 python3 + zipfile/xml 提取纯文本/行列，
     * 不引入第三方解析器。文件名与支持的扩展名由调用方（前端）判断；
     * 这里再做一次扩展名白名单与大小上限，输出 512KB 封顶。
     */
    @JavascriptInterface
    public String officePreview(final String rel) {
        File f = safeWorkspaceFile(rel);
        if (f == null || !f.isFile()) return fileError("文件不存在");
        String n = f.getName().toLowerCase(java.util.Locale.US);
        if (!n.endsWith(".docx") && !n.endsWith(".xlsx") && !n.endsWith(".pptx")) {
            return fileError("只支持 docx / xlsx / pptx");
        }
        if (f.length() > 120L * 1024 * 1024) return fileError("文档超过 120 MB");
        File usr = new File(host.getFilesDir(), "usr");
        File py = new File(usr, "bin/python3");
        File script = new File(usr, "share/pi/office_extract.py");
        if (!py.isFile() || !script.isFile()) return fileError("运行时缺少文档解析脚本");
        ProcessBuilder pb = new ProcessBuilder(py.getAbsolutePath(), script.getAbsolutePath(), f.getAbsolutePath());
        pb.directory(host.getFilesDir());
        pb.environment().clear();
        pb.environment().put("PATH", new File(usr, "bin").getAbsolutePath() + ":/system/bin");
        pb.environment().put("HOME", new File(host.getFilesDir(), "home").getAbsolutePath());
        pb.environment().put("LD_LIBRARY_PATH", new File(usr, "lib").getAbsolutePath());
        pb.environment().put("LANG", "en_US.UTF-8");
        pb.environment().put("PYTHONHOME", usr.getAbsolutePath());
        pb.environment().put("PYTHONDONTWRITEBYTECODE", "1");
        Process p = null;
        try {
            p = pb.start();
            p.getOutputStream().close();
            StringBuilder sb = new StringBuilder();
            java.io.InputStream is = p.getInputStream();
            byte[] buf = new byte[8192];
            int r, total = 0;
            while ((r = is.read(buf)) > 0 && total < 524288) { sb.append(new String(buf, 0, r, "UTF-8")); total += r; }
            is.close();
            boolean done = p.waitFor(15000, java.util.concurrent.TimeUnit.MILLISECONDS);
            if (!done) { p.destroyForcibly(); return fileError("文档解析超时"); }
            if (p.exitValue() != 0) return fileError("文档解析失败（可能是加密或损坏的文件）");
            return sb.toString();
        } catch (Throwable t) {
            return fileError("文档解析失败：" + t.getMessage());
        } finally {
            try { if (p != null) p.destroy(); } catch (Throwable ignored) { }
        }
    }

    /** PDF 合并：把多个 PDF 按页渲染后写入新 PDF（保真但转图片，避免引入 PDF 写库）。 */
    @JavascriptInterface
    public String pdfMerge(final String pathsJson, final String outRel) {
        try {
            org.json.JSONArray arr = new org.json.JSONArray(pathsJson == null ? "[]" : pathsJson);
            if (arr.length() < 2 || arr.length() > 20) return fileError("请选择 2–20 个 PDF");
            File out = safeWorkspaceFile(outRel);
            if (out == null || !out.getName().toLowerCase(java.util.Locale.US).endsWith(".pdf")) {
                return fileError("输出必须是工作区里的 .pdf 文件");
            }
            File parent = out.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs()) return fileError("无法创建输出目录");
            android.graphics.pdf.PdfDocument doc = new android.graphics.pdf.PdfDocument();
            int pages = 0;
            for (int k = 0; k < arr.length(); k++) {
                File src = safeWorkspaceFile(arr.optString(k, ""));
                if (src == null || !src.isFile()) return fileError("第 " + (k + 1) + " 个文件不存在");
                android.os.ParcelFileDescriptor pfd = android.os.ParcelFileDescriptor.open(src,
                        android.os.ParcelFileDescriptor.MODE_READ_ONLY);
                android.graphics.pdf.PdfRenderer renderer = new android.graphics.pdf.PdfRenderer(pfd);
                try {
                    int n = renderer.getPageCount();
                    for (int i = 0; i < n; i++) {
                        android.graphics.pdf.PdfRenderer.Page page = renderer.openPage(i);
                        int w = 1240, h = (int) (w * (double) page.getHeight() / Math.max(1, page.getWidth()));
                        android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(w, h,
                                android.graphics.Bitmap.Config.ARGB_8888);
                        bm.eraseColor(android.graphics.Color.WHITE);
                        page.render(bm, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                        android.graphics.pdf.PdfDocument.PageInfo pi =
                                new android.graphics.pdf.PdfDocument.PageInfo.Builder(w, h, 1).create();
                        android.graphics.pdf.PdfDocument.Page dst = doc.startPage(pi);
                        dst.getCanvas().drawBitmap(bm, 0, 0, null);
                        doc.finishPage(dst);
                        bm.recycle();
                        page.close();
                        pages++;
                    }
                } finally { renderer.close(); pfd.close(); }
            }
            FileOutputStream os = new FileOutputStream(out);
            try { doc.writeTo(os); } finally { os.close(); doc.close(); }
            return "{\"ok\":true,\"path\":\"" + out.getAbsolutePath() + "\",\"pages\":" + pages + "}";
        } catch (Throwable t) {
            return fileError("PDF 合并失败：" + t.getMessage());
        }
    }

    /** PDF 拆分：按 1-based 页范围导出新 PDF。 */
    @JavascriptInterface
    public String pdfSplit(final String rel, final int from, final int to, final String outRel) {
        try {
            File src = safeWorkspaceFile(rel);
            if (src == null || !src.isFile()) return fileError("PDF 不存在");
            File out = safeWorkspaceFile(outRel);
            if (out == null || !out.getName().toLowerCase(java.util.Locale.US).endsWith(".pdf")) {
                return fileError("输出必须是工作区里的 .pdf 文件");
            }
            File parent = out.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs()) return fileError("无法创建输出目录");
            android.os.ParcelFileDescriptor pfd = android.os.ParcelFileDescriptor.open(src,
                    android.os.ParcelFileDescriptor.MODE_READ_ONLY);
            android.graphics.pdf.PdfRenderer renderer = new android.graphics.pdf.PdfRenderer(pfd);
            android.graphics.pdf.PdfDocument doc = new android.graphics.pdf.PdfDocument();
            int pages = 0;
            try {
                int n = renderer.getPageCount();
                int a = Math.max(1, from <= 0 ? 1 : from), b = Math.min(n, to <= 0 ? n : to);
                if (a > b) return fileError("页范围不合法");
                for (int i = a - 1; i < b; i++) {
                    android.graphics.pdf.PdfRenderer.Page page = renderer.openPage(i);
                    int w = 1240, h = (int) (w * (double) page.getHeight() / Math.max(1, page.getWidth()));
                    android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(w, h,
                            android.graphics.Bitmap.Config.ARGB_8888);
                    bm.eraseColor(android.graphics.Color.WHITE);
                    page.render(bm, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    android.graphics.pdf.PdfDocument.PageInfo pi =
                            new android.graphics.pdf.PdfDocument.PageInfo.Builder(w, h, 1).create();
                    android.graphics.pdf.PdfDocument.Page dst = doc.startPage(pi);
                    dst.getCanvas().drawBitmap(bm, 0, 0, null);
                    doc.finishPage(dst);
                    bm.recycle(); page.close(); pages++;
                }
            } finally { renderer.close(); pfd.close(); }
            FileOutputStream os = new FileOutputStream(out);
            try { doc.writeTo(os); } finally { os.close(); doc.close(); }
            return "{\"ok\":true,\"path\":\"" + out.getAbsolutePath() + "\",\"pages\":" + pages + "}";
        } catch (Throwable t) {
            return fileError("PDF 拆分失败：" + t.getMessage());
        }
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
            boolean bomb = false;
            final long limit = 300L * 1024 * 1024;
            final int maxEntries = 2000;
            final long perEntry = 64L * 1024 * 1024;
            final long ratioLimit = 100L;
            java.util.zip.ZipFile z = new java.util.zip.ZipFile(src);
            try {
                java.util.Enumeration<? extends java.util.zip.ZipEntry> en = z.entries();
                int guard = 0;
                while (!aborted && en.hasMoreElements() && guard++ < maxEntries) {
                    java.util.zip.ZipEntry e = en.nextElement();
                    String name = e.getName();
                    if (zipNameUnsafe(name)) continue;
                    File out = new File(outDir, name);
                    if (!out.getCanonicalPath().startsWith(prefix)) continue;
                    // 字面路径逐段核对：拒绝符号链接（含先校验后替换的 TOCTOU）。
                    if (!literalWithinRoot(outDir, out)) continue;
                    if (e.isDirectory()) { out.mkdirs(); continue; }
                    File parent = out.getParentFile();
                    if (parent != null && !parent.isDirectory() && !parent.mkdirs()) continue;
                    // 压缩炸弹防线：单条目解压上限、压缩比上限。
                    long declared = e.getSize();
                    long packed = e.getCompressedSize();
                    if (declared > perEntry) { bomb = true; continue; }
                    if (declared > 1024 * 1024 && packed > 0 && declared / packed > ratioLimit) {
                        bomb = true; continue;
                    }
                    // Check the budget BEFORE writing: the old code wrote first
                    // and only then broke the inner loop, so the outer loop kept
                    // creating entries and blew past the 300 MB cap.
                    if (total >= limit) { aborted = true; break; }
                    java.io.InputStream in = z.getInputStream(e);
                    java.io.FileOutputStream os = new java.io.FileOutputStream(out);
                    long written = 0;
                    try {
                        byte[] buf = new byte[65536]; int r;
                        while ((r = in.read(buf)) > 0) {
                            if (total + r > limit || written + r > perEntry) { aborted = true; break; }
                            total += r;
                            written += r;
                            os.write(buf, 0, r);
                        }
                    } finally { try { in.close(); } catch (Throwable ignored) { } try { os.close(); } catch (Throwable ignored) { } }
                    if (aborted) { try { out.delete(); } catch (Throwable ignored) { } break; }
                    files++;
                }
                if (en.hasMoreElements()) aborted = true;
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
            File ws = new File(host.getFilesDir(), "home/workspace");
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
                    host, "dev.pidesktop.files", f);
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
            host.startActivity(Intent.createChooser(i, "分享文件"));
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
                    host, "dev.pidesktop.files", f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            host.startActivity(i);
            return "{\"ok\":true}";
        } catch (Throwable t) {
            return fileError("无法打开安装器：" + t.getMessage());
        }
    }

    /**
     * 会话导出：内容由前端 session-export.js 渲染（纯函数、可测），这里只负责
     * 落到工作区 exports/ 下并做路径/大小校验。name 只允许安全字符。
     */
    @JavascriptInterface
    public String exportSession(final String name, final String content) {
        try {
            if (content == null || content.length() == 0) return fileError("没有可导出的内容");
            if (content.length() > 4 * 1024 * 1024) return fileError("导出内容超过 4 MB");
            String safe = name == null ? "session" : name.replaceAll("[^A-Za-z0-9._-]", "_");
            if (safe.length() == 0 || safe.length() > 80) safe = "session";
            String lower = safe.toLowerCase(java.util.Locale.US);
            if (!lower.endsWith(".md") && !lower.endsWith(".html")) return fileError("只支持 .md 或 .html");
            File dir = safeWorkspaceFile("exports");
            if (dir == null) return fileError("无法访问工作区 exports 目录");
            if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法创建 exports 目录");
            File out = new File(dir, safe);
            if (safeWorkspaceFile("exports/" + safe) == null) return fileError("目标路径不合法");
            FileOutputStream os = new FileOutputStream(out);
            try { os.write(content.getBytes("UTF-8")); } finally { os.close(); }
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("path").value("exports/" + safe);
            w.name("bytes").value(out.length());
            w.endObject(); w.close();
            return sw.toString();
        } catch (Throwable t) {
            return fileError("导出失败：" + t.getMessage());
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
            File dir = new File(host.getFilesDir(), "home/.pi/agent");
            if (!dir.isDirectory() && !dir.mkdirs()) return "error: 无法创建配置目录";
            File f = new File(dir, "models.json");
            Map<String, Object> root = new LinkedHashMap<String, Object>();
            if (f.isFile() && f.length() > 0) {
                JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
                Object parsed;
                try {
                    parsed = MainActivity.readJson(r);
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
                MainActivity.writeJson(w, root);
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
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent i = new Intent(host, OAuthActivity.class);
                    i.putExtra("url", url);
                    host.startActivity(i);
                } catch (Throwable t) {
                    host.toast("无法打开登录页");
                }
            }
        });
    }

    @JavascriptInterface
    public void startRpc() {
        host.wantRpc = true;
        host.wantTty = false;
        host.wantShell = false;
        host.wantAuth = null;
        PiService s = host.service;
        if (s != null) s.startRpc();
        host.d("startRpc");
    }

    @JavascriptInterface
    public void restartRpc() {
        host.wantRpc = true;
        host.wantTty = false;
        host.wantShell = false;
        host.wantAuth = null;
        PiService s = host.service;
        if (s != null) s.restartRpc();
        host.d("restartRpc");
    }

    @JavascriptInterface
    public void startRpcSlot(final int slot) {
        if (slot < 0 || slot >= PiService.MAX_SLOTS) return;
        host.wantRpc = true;
        host.wantTty = false;
        host.wantShell = false;
        host.wantAuth = null;
        PiService s = host.service;
        if (s != null) s.startRpcSlot(slot);
        else host.pendingSlotMask |= (1 << slot);
        host.d("startRpcSlot " + slot);
    }

    @JavascriptInterface
    public void restartRpcSlot(final int slot) {
        if (slot < 0 || slot >= PiService.MAX_SLOTS) return;
        host.wantRpc = true;
        host.wantTty = false;
        host.wantShell = false;
        host.wantAuth = null;
        PiService s = host.service;
        if (s != null) s.restartRpcSlot(slot);
        else host.pendingSlotMask |= (1 << slot);
        host.d("restartRpcSlot " + slot);
    }

    @JavascriptInterface
    public void stopRpcSlot(final int slot) {
        PiService s = host.service;
        if (s != null) s.stopRpcSlot(slot);
        host.pendingSlotMask &= ~(1 << slot);
        host.d("stopRpcSlot " + slot);
    }

    @JavascriptInterface
    public int getParallelSlots() {
        int n;
        try {
            n = host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).getInt("parallel_slots", 1);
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
        host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).edit().putInt("parallel_slots", v).apply();
        host.d("setParallelSlots " + v);
        return v;
    }

    @JavascriptInterface
    public void startTty(final int cols, final int rows) {
        host.wantRpc = false;
        host.wantTty = true;
        host.wantShell = false;
        host.wantAuth = null;
        host.pendingCols = MainActivity.clampCols(cols);
        host.pendingRows = MainActivity.clampRows(rows);
        PiService s = host.service;
        if (s != null) s.ensureStarted(host.pendingCols, host.pendingRows);
        host.d("startTty " + host.pendingCols + "x" + host.pendingRows);
    }

    @JavascriptInterface
    public void startVoice() {
        if (host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            host.runOnUiThread(new Runnable() { @Override public void run() {
                host.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MainActivity.REQ_AUDIO);
            }});
            return;
        }
        host.startVoiceRecognition();
    }

    @JavascriptInterface
    public void stopVoice() {
        host.voiceWanted = false;
        host.runOnUiThread(new Runnable() { @Override public void run() {
            try { if (host.recognizer != null) host.recognizer.stopListening(); } catch (Throwable ignored) {}
            host.destroyRecognizer();
        }});
    }

    @JavascriptInterface
    public void captureScreen() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    final int w = host.web == null ? 0 : host.web.getWidth();
                    final int h = host.web == null ? 0 : host.web.getHeight();
                    if (w <= 0 || h <= 0) { host.toast("截屏失败：界面还没准备好"); return; }
                    final Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                    if (Build.VERSION.SDK_INT >= 26) {
                        PixelCopy.request(host.getWindow(), bmp, new PixelCopy.OnPixelCopyFinishedListener() {
                            @Override public void onPixelCopyFinished(int result) {
                                if (result == PixelCopy.SUCCESS) host.sendScreenshot(bmp);
                                else { bmp.recycle(); host.toast("截屏失败（" + result + "）"); }
                            }
                        }, host.uiHandler);
                    } else {
                        host.toast("系统版本不支持截屏");
                    }
                } catch (Throwable t) {
                    host.toast("截屏失败：" + t.getMessage());
                }
            }
        });
    }

    // A native picker that returns the bytes to JS. The WebView <input type=file>
// path depends on onShowFileChooser and silently does nothing on some ROMs;
// this works everywhere and lets the host.composer show image thumbnails.
    @JavascriptInterface
    public void pickAttachment() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    host.startActivityForResult(i, MainActivity.REQ_PICK_ATTACH);
                } catch (Throwable t) {
                    host.toast("打不开文件选择器：" + t.getMessage());
                }
            }
        });
    }

    @JavascriptInterface
    public void workStatus(final String text) {
        try { if (host.service != null) host.service.setWorkStatus(text); } catch (Throwable ignored) { }
    }

    /**
     * 长任务进度（Android 16 Live Updates）。percent 取 0..100 显示确定进度，
     * 取 -1 显示不确定进度（还在跑、不知道总量）。同一时间只有一条胶囊。
     */
    @JavascriptInterface
    public void workProgress(final String text, final int percent) {
        try {
            PiService svc = host.service;
            if (svc == null) return;
            svc.notifyProgress(text, Math.max(0, Math.min(100, percent)), percent < 0 ? 0 : 100);
        } catch (Throwable ignored) { }
    }

    /** 任务结束/中止时收掉进度胶囊。 */
    @JavascriptInterface
    public void workProgressDone() {
        try {
            PiService svc = host.service;
            if (svc != null) svc.clearProgress();
        } catch (Throwable ignored) { }
    }

    @JavascriptInterface
    public void setAwake(final boolean on) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    if (on) {
                        if (host.wakeLock == null) {
                            android.os.PowerManager pm = (android.os.PowerManager) host.getSystemService(Context.POWER_SERVICE);
                            if (pm == null) return;
                            host.wakeLock = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "pi:turn");
                            host.wakeLock.setReferenceCounted(false);
                        }
                        // Re-acquire on every turn: the 30-minute timeout is
                        // per acquire, so a long session must renew it.
                        if (host.wakeLock.isHeld()) host.wakeLock.release();
                        host.wakeLock.acquire(30 * 60 * 1000L);
                    } else if (host.wakeLock != null && host.wakeLock.isHeld()) {
                        host.wakeLock.release();
                    }
                } catch (Throwable ignored) { }
            }
        });
    }

    @JavascriptInterface
    public void speak(final String text) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                String t = text == null ? "" : text.trim();
                if (t.isEmpty()) { stopSpeak(); return; }
                // Keep the whole reply; speakPending() splits it into chunks
                // the platform TTS engine actually accepts (usually 4000).
                host.ttsPending = t.length() > 30000 ? t.substring(0, 30000) : t;
                if (host.tts == null) {
                    host.tts = new android.speech.tts.TextToSpeech(host, new android.speech.tts.TextToSpeech.OnInitListener() {
                        @Override public void onInit(int status) {
                            if (host.tts == null) return; // activity already destroyed
                            if (status != android.speech.tts.TextToSpeech.SUCCESS) {
                                // Allow a later tap to retry instead of staying dead.
                                try { host.tts.shutdown(); } catch (Throwable ignored) { }
                                host.tts = null;
                                host.ttsReady = false;
                                host.js("window.piTtsDone && window.piTtsDone()");
                                return;
                            }
                            host.ttsReady = true;
                            try { host.tts.setLanguage(java.util.Locale.getDefault()); } catch (Throwable ignored) { }
                            host.tts.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                                @Override public void onStart(String id) { }
                                @Override public void onDone(final String id) {
                                    host.runOnUiThread(new Runnable() { @Override public void run() {
                                        if (host.ttsUtterBase != null && id != null && id.startsWith(host.ttsUtterBase)) {
                                            host.ttsChunkIndex++;
                                            speakNextChunk();
                                        }
                                    }});
                                }
                                @Override public void onError(final String id) {
                                    host.runOnUiThread(new Runnable() { @Override public void run() {
                                        host.ttsChunks = null;
                                        host.js("window.piTtsDone && window.piTtsDone()");
                                    }});
                                }
                            });
                            speakPending();
                        }
                    });
                } else if (host.ttsReady) {
                    speakPending();
                }
            }
        });
    }

    private void speakPending() {
        if (!host.ttsReady || host.tts == null || host.ttsPending == null) return;
        String t = host.ttsPending;
        host.ttsPending = null;
        int max = 3500;
        try {
            int m = host.tts.getMaxSpeechInputLength();
            if (m > 500) max = Math.max(500, Math.min(3500, m - 300));
        } catch (Throwable ignored) { }
        java.util.List<String> parts = splitTtsText(t, max);
        if (parts.isEmpty()) { host.js("window.piTtsDone && window.piTtsDone()"); return; }
        host.ttsChunks = parts.toArray(new String[0]);
        host.ttsChunkIndex = 0;
        host.ttsUtterBase = "pi-" + System.currentTimeMillis() + "-";
        speakNextChunk();
    }

    private void speakNextChunk() {
        if (host.tts == null || !host.ttsReady || host.ttsChunks == null) {
            host.js("window.piTtsDone && window.piTtsDone()");
            return;
        }
        if (host.ttsChunkIndex >= host.ttsChunks.length) {
            host.ttsChunks = null;
            host.js("window.piTtsDone && window.piTtsDone()");
            return;
        }
        try {
            host.tts.speak(host.ttsChunks[host.ttsChunkIndex], android.speech.tts.TextToSpeech.QUEUE_FLUSH,
                    null, host.ttsUtterBase + host.ttsChunkIndex);
        } catch (Throwable t) {
            host.ttsChunks = null;
            host.js("window.piTtsDone && window.piTtsDone()");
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
        host.ttsPending = null;
        host.ttsChunks = null;
        host.runOnUiThread(new Runnable() { @Override public void run() {
            try { if (host.tts != null) host.tts.stop(); } catch (Throwable ignored) { }
        }});
    }

    @JavascriptInterface
    public String takeSharedText() {
        String t = host.pendingShareText;
        host.pendingShareText = null;
        return t == null ? "" : t;
    }

    @JavascriptInterface
    public boolean takeSharedIsNew() {
        boolean n = host.pendingShareNew;
        host.pendingShareNew = false;
        return n;
    }

    @JavascriptInterface
    public void shareText(final String text) {
        if (text == null || text.trim().isEmpty()) return;
        host.runOnUiThread(new Runnable() {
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
                    host.startActivity(Intent.createChooser(i, "分享"));
                } catch (Throwable t) {
                    host.toast("分享失败：" + t.getMessage());
                }
            }
        });
    }

    @JavascriptInterface
    public void takePhoto() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                try {
                    Intent i = new Intent("android.media.action.IMAGE_CAPTURE");
                    host.startActivityForResult(i, MainActivity.REQ_CAMERA);
                } catch (Throwable t) {
                    host.toast("打不开相机：" + t.getMessage());
                }
            }
        });
    }

    @JavascriptInterface
    public String getPiSettings() {
        android.content.SharedPreferences p = host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE);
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
            // 默认接口 / 默认模型：前端用来显示「默认接口」那一行，
            // 也是 PiService 拼 --provider / --model 时读的两个键。
            w.name("default_provider").value(p.getString("default_provider", ""));
            w.name("default_model").value(p.getString("default_model", ""));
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
        android.content.SharedPreferences.Editor e = host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).edit();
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
        return host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).getBoolean("approve_tools", true);
    }

    @JavascriptInterface
    public boolean getPermissionDeny() {
        return host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).getBoolean("approve_deny", false);
    }

    /** 手动「立即运行」：只发一次，不碰闹钟计划；后台也可执行。 */
    @JavascriptInterface
    public void runScheduleNow(final String prompt) {
        try {
            if (prompt == null || prompt.trim().isEmpty()) return;
            android.content.Intent svc = new android.content.Intent(host, PiService.class)
                    .setAction(ScheduleReceiver.ACTION_RUN);
            svc.putExtra("prompt", prompt);
            if (android.os.Build.VERSION.SDK_INT >= 26) host.startForegroundService(svc);
            else host.startService(svc);
        } catch (Throwable t) {
            Log.e("PiDesktop", "runScheduleNow failed", t);
        }
    }

    @JavascriptInterface
    public void setSchedules(final String json) {
        try {
            // Keep the schedule outside HOME: the agent can write HOME, and a
    // scheduled prompt there would be a persistence backdoor.
            File dir = host.getFilesDir();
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
            ScheduleReceiver.rescheduleAll(host);
        } catch (Throwable t) {
            Log.e("PiDesktop", "setSchedules failed", t);
        }
    }

    @JavascriptInterface
    public void setApproveTools(final boolean on) {
        host.getSharedPreferences("pi_settings", Context.MODE_PRIVATE).edit().putBoolean("approve_tools", on).apply();
    }

    @JavascriptInterface
    public void setThemeChrome(final boolean light) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                int bg = light ? 0xFFF2F3F5 : 0xFF111214;
                host.themeLight = light;
                int fg = light ? 0xFF191A1C : 0xFFF2F3F5;
                try {
                    host.lastBg = bg;
                    host.getSharedPreferences("pi_ui", Context.MODE_PRIVATE).edit()
                            .putInt("bg", bg).putBoolean("light", light).apply();
                    host.getWindow().setStatusBarColor(Color.TRANSPARENT);
                    host.getWindow().setNavigationBarColor(Color.TRANSPARENT);
                    // keep the WebView transparent so the native glass layers show through
                    if (host.web != null) host.web.setBackgroundColor(Color.TRANSPARENT);
                    if (host.pageBgView != null) host.pageBgView.setBackgroundColor(bg);
                    // one source of truth: the native surfaces follow the same theme flag
                    if (host.dock != null) host.dock.setPageBg(bg);
                    if (host.composer != null) host.composer.setPageBg(bg);
                    host.getWindow().setBackgroundDrawable(new ColorDrawable(bg));
                    int flags = host.getWindow().getDecorView().getSystemUiVisibility();
                    if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    else flags &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                    host.getWindow().getDecorView().setSystemUiVisibility(flags);
                    host.applyImmersive();
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @JavascriptInterface
    public void startShell(final int cols, final int rows) {
        host.wantRpc = false;
        host.wantTty = true;
        host.wantShell = true;
        host.wantAuth = null;
        host.pendingCols = MainActivity.clampCols(cols);
        host.pendingRows = MainActivity.clampRows(rows);
        PiService s = host.service;
        if (s != null) s.startShell(host.pendingCols, host.pendingRows);
        host.d("startShell " + host.pendingCols + "x" + host.pendingRows);
    }

    @JavascriptInterface
    public void rpcSend(final String json) {
        PiService s = host.service;
        if (s != null && json != null) s.rpcSend(json);
    }

    @JavascriptInterface
    public void rpcSendTo(final int slot, final String json) {
        PiService s = host.service;
        if (s != null && json != null) s.rpcSendTo(slot, json);
    }

    @JavascriptInterface
    public void stopRpc() {
        host.wantRpc = false;
        host.wantShell = false;
        host.wantAuth = null;
        host.pendingSlotMask = 0;
        PiService s = host.service;
        if (s != null) s.stopRpc();
    }

    // ---------------- Git 面板 ----------------
    // 原生执行层在 GitPanel（运行时自带 git，参数数组传递不经 shell）。
    // 这里只做路径校验与委托；解析在前端 git-core.js（有 Node 契约测试）。

    private GitPanel gitPanel;

    private synchronized GitPanel git() {
        if (gitPanel == null) gitPanel = new GitPanel(host);
        return gitPanel;
    }

    private File gitRepo(String rel) {
        File f = safeWorkspaceFile(rel == null || rel.trim().isEmpty() ? "." : rel);
        if (f == null || !f.isDirectory()) return null;
        return f;
    }

    @JavascriptInterface
    public String gitStatus(final String rel) {
        File repo = gitRepo(rel);
        if (repo == null) return fileError("目录不在工作区里");
        return git().status(repo);
    }

    @JavascriptInterface
    public String gitDiff(final String rel, final String path, final boolean staged) {
        File repo = gitRepo(rel);
        if (repo == null) return fileError("目录不在工作区里");
        return git().diff(repo, path, staged);
    }

    @JavascriptInterface
    public String gitLog(final String rel, final int n) {
        File repo = gitRepo(rel);
        if (repo == null) return fileError("目录不在工作区里");
        return git().log(repo, n);
    }

    @JavascriptInterface
    public String gitBranches(final String rel) {
        File repo = gitRepo(rel);
        if (repo == null) return fileError("目录不在工作区里");
        return git().branches(repo);
    }

    @JavascriptInterface
    public String gitCheckout(final String rel, final String name) {
        File repo = gitRepo(rel);
        if (repo == null) return fileError("目录不在工作区里");
        return git().checkout(repo, name);
    }

    @JavascriptInterface
    public String gitCommit(final String rel, final String message, final String pathsJson) {
        File repo = gitRepo(rel);
        if (repo == null) return fileError("目录不在工作区里");
        return git().commit(repo, message, pathsJson);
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

    /**
     * 会话全文搜索。正文索引在 SessionIndex 里（进程内、按 mtime+size 增量、
     * 带内存预算），这里只负责定位目录并把结果原样返回。旧实现每按一次键都把
     * 每个 .jsonl 从头读一遍，会话一多输入框就卡；现在只有改动过的文件会重读。
     */
    @JavascriptInterface
    public String searchSessions(final String query) {
        try {
            File dir = new File(host.getFilesDir(), "home/.pi/chat-sessions");
            return SessionIndex.search(dir, query, 40);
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
            File files = host.getFilesDir();
            SizeStats ws = new SizeStats();
            walkSize(new File(files, "home/workspace"), 0, 8, new int[]{0}, deadline, ws, true);
            SizeStats at = new SizeStats();
            walkAttachments(new File(files, "home/workspace"), 0, 4, new int[]{0}, deadline, at, false);
            SizeStats ses = new SizeStats();
            walkSize(new File(files, "home/.pi/chat-sessions"), 0, 4, new int[]{0}, deadline, ses, false);
            SizeStats ag = new SizeStats();
            walkSize(new File(files, "home/.pi/agent"), 0, 4, new int[]{0}, deadline, ag, false);
            SizeStats cache = new SizeStats();
            walkSize(host.getCacheDir(), 0, 4, new int[]{0}, deadline, cache, false);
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
        return exportBackupImpl(false, null, false);
    }

    /**
     * 加密完整备份（PIBK1 容器，见 BackupVault）。includeKeys=1 时连
     * auth.json / models.json / models-store.json 一起打包 —— 所以必须先加密。
     * 口令只进内存，不落盘、不进日志。
     */
    @JavascriptInterface
    public String exportBackupEncrypted(final String password, final boolean includeKeys) {
        String problem = BackupVault.passwordProblem(password);
        if (problem != null) return fileError(problem);
        return exportBackupImpl(true, password, includeKeys);
    }

    private String exportBackupImpl(boolean encrypted, String password, boolean includeKeys) {
        File out = null;
        File plain = null;
        try {
            File files = host.getFilesDir();
            File dir = new File("/sdcard/cccodroid");
            if (!dir.isDirectory() && !dir.mkdirs()) return fileError("无法写入 /sdcard/cccodroid");
            String stamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US)
                    .format(new java.util.Date());
            out = new File(dir, "pi-backup-" + stamp + (encrypted ? ".pibk" : ".zip"));
            File zipTarget = encrypted ? File.createTempFile("pi-bk-", ".zip", host.getCacheDir()) : out;
            plain = encrypted ? zipTarget : null;
            boolean keys = encrypted && includeKeys;
            long[] total = new long[]{0};
            int[] count = new int[]{0};
            java.util.zip.ZipOutputStream zos =
                    new java.util.zip.ZipOutputStream(new java.io.BufferedOutputStream(new FileOutputStream(zipTarget), 65536));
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
                if (keys) {
                    for (String n : new String[]{"auth.json", "models.json", "models-store.json", "settings.json"}) {
                        addZipTree(new File(agent, n), "keys/" + n, zos, total, count, 0);
                    }
                }
                java.util.zip.ZipEntry m = new java.util.zip.ZipEntry("MANIFEST.txt");
                zos.putNextEntry(m);
                zos.write(("Pi-NEXT backup\ncreated=" + stamp + "\nformat=pibk1\nincludeKeys=" + (keys ? "1" : "0")
                        + "\nnote=" + (keys ? "contains API keys, encrypted" : "API keys and auth.json are excluded") + "\n")
                        .getBytes("UTF-8"));
                zos.closeEntry();
            } finally { zos.close(); }
            if (encrypted) {
                try {
                    BackupVault.sealFile(zipTarget, out, password);
                } catch (Throwable t) {
                    try { out.delete(); } catch (Throwable ignored) { }
                    return fileError("加密失败：" + t.getMessage());
                } finally {
                    try { zipTarget.delete(); } catch (Throwable ignored) { }
                    plain = null;
                }
            }
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("path").value(out.getAbsolutePath());
            w.name("bytes").value(out.length());
            w.name("files").value(count[0]);
            w.name("encrypted").value(encrypted);
            w.name("includeKeys").value(keys);
            w.endObject(); w.close();
            return sw.toString();
        } catch (Throwable t) {
            try { if (out != null) out.delete(); } catch (Throwable ignored) { }
            return fileError(t.getMessage());
        } finally {
            try { if (plain != null) plain.delete(); } catch (Throwable ignored) { }
        }
    }

    /**
     * 恢复加密备份：解密到临时目录 → 校验 MANIFEST 与 zip 完整性 → 旧目录整体
     * rename 成 .pre-restore → 解压新数据 → 成功后删旧目录；任何一步失败都把
     * 旧目录 rename 回来。口令错误在解密阶段就失败，现有数据一个字节都不动。
     */
    @JavascriptInterface
    public String restoreBackup(final String path, final String password) {
        File stage = null;
        File zip = null;
        try {
            File src = new File(path == null ? "" : path.trim());
            // 只接受共享目录里的备份文件，且必须是普通文件（不跟符号链接）。
            File shared = new File("/sdcard/cccodroid");
            String sp = shared.getCanonicalPath();
            String fp = src.getCanonicalPath();
            if (!fp.startsWith(sp + File.separator) || isLink(src) || !src.isFile()) {
                return fileError("备份文件必须在 /sdcard/cccodroid 里");
            }
            if (src.length() > 600L * 1024 * 1024) return fileError("备份文件过大");
            if (BackupVault.passwordProblem(password) != null) return fileError("请输入备份口令");
            File cache = host.getCacheDir();
            zip = File.createTempFile("pi-restore-", ".zip", cache);
            try {
                BackupVault.openFile(src, zip, password);
            } catch (javax.crypto.AEADBadTagException bad) {
                return fileError("口令错误，或备份文件已损坏");
            } catch (Throwable t) {
                return fileError("无法解密备份：" + t.getMessage());
            }
            stage = new File(cache, "pi-restore-stage-" + System.currentTimeMillis());
            if (!stage.mkdirs()) return fileError("无法创建恢复暂存目录");
            // 先完整解压到暂存目录并校验：路径边界、总量帽、MANIFEST 必须在。
            long total = 0;
            int files = 0;
            boolean hasManifest = false;
            String prefix = stage.getCanonicalPath() + File.separator;
            java.util.zip.ZipFile z = new java.util.zip.ZipFile(zip);
            try {
                java.util.Enumeration<? extends java.util.zip.ZipEntry> en = z.entries();
                int guard = 0;
                while (en.hasMoreElements() && guard++ < 20000) {
                    java.util.zip.ZipEntry e = en.nextElement();
                    if (zipNameUnsafe(e.getName())) continue;
                    File out = new File(stage, e.getName());
                    if (!out.getCanonicalPath().startsWith(prefix)) continue;
                    if (e.isDirectory()) { out.mkdirs(); continue; }
                    if (e.getName().equals("MANIFEST.txt")) hasManifest = true;
                    File parent = out.getParentFile();
                    if (parent != null && !parent.isDirectory() && !parent.mkdirs()) continue;
                    if (total >= 400L * 1024 * 1024) return fileError("备份内容超过恢复上限");
                    java.io.InputStream in = z.getInputStream(e);
                    java.io.FileOutputStream os = new java.io.FileOutputStream(out);
                    try {
                        byte[] buf = new byte[65536];
                        int r;
                        while ((r = in.read(buf)) > 0) {
                            total += r;
                            if (total > 400L * 1024 * 1024) return fileError("备份内容超过恢复上限");
                            os.write(buf, 0, r);
                        }
                    } finally {
                        try { in.close(); } catch (Throwable ignored) { }
                        try { os.close(); } catch (Throwable ignored) { }
                    }
                    files++;
                }
            } finally { z.close(); }
            if (!hasManifest) return fileError("备份缺少 MANIFEST，拒绝恢复");
            if (files == 0) return fileError("备份是空的，拒绝恢复");
            // 原子替换：逐棵目录 rename 旧→.pre-restore，再 rename 新→正式。
            File home = new File(host.getFilesDir(), "home");
            String[][] moves = {
                    {"workspace", "home/workspace"},
                    {"sessions", "home/.pi/chat-sessions"},
                    {"agent", "home/.pi/agent"},
            };
            java.util.List<File[]> done = new ArrayList<File[]>();
            try {
                for (String[] mv : moves) {
                    File from = new File(stage, mv[0]);
                    if (!from.isDirectory()) continue;
                    File to = new File(host.getFilesDir(), mv[1]);
                    File old = new File(to.getParentFile(), to.getName() + ".pre-restore");
                    deleteNoFollow(old);
                    if (to.exists() && !to.renameTo(old)) throw new IOException("无法备份现有目录：" + mv[1]);
                    if (!from.renameTo(to)) {
                        if (old.exists()) old.renameTo(to);
                        throw new IOException("无法就位新目录：" + mv[1]);
                    }
                    done.add(new File[]{to, old});
                }
                // keys/ 只在备份包含时恢复，逐文件覆盖（不整目录替换，避免丢掉别的配置）。
                File keys = new File(stage, "keys");
                if (keys.isDirectory()) {
                    File agent = new File(host.getFilesDir(), "home/.pi/agent");
                    File[] ks = keys.listFiles();
                    if (ks != null) for (File k : ks) {
                        if (!k.isFile()) continue;
                        String n = k.getName();
                        if (!n.equals("auth.json") && !n.equals("models.json")
                                && !n.equals("models-store.json") && !n.equals("settings.json")) continue;
                        File dst = new File(agent, n);
                        copyFile(k, dst);
                    }
                }
            } catch (Throwable t) {
                // 回滚：把已经就位的删掉，把 .pre-restore rename 回去。
                for (int i = done.size() - 1; i >= 0; i--) {
                    File to = done.get(i)[0], old = done.get(i)[1];
                    deleteNoFollow(to);
                    if (old.exists()) old.renameTo(to);
                }
                return fileError("恢复失败，已回滚：" + t.getMessage());
            }
            for (File[] pair : done) deleteNoFollow(pair[1]);
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("files").value(files);
            w.name("bytes").value(total);
            w.endObject(); w.close();
            return sw.toString();
        } catch (Throwable t) {
            return fileError("恢复失败：" + t.getMessage());
        } finally {
            try { if (zip != null) zip.delete(); } catch (Throwable ignored) { }
            try { if (stage != null) deleteNoFollow(stage); } catch (Throwable ignored) { }
        }
    }

    private static void copyFile(File from, File to) throws IOException {
        File parent = to.getParentFile();
        if (parent != null && !parent.isDirectory()) parent.mkdirs();
        FileInputStream in = new FileInputStream(from);
        try {
            FileOutputStream os = new FileOutputStream(to);
            try {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            } finally { os.close(); }
        } finally { in.close(); }
    }

    @JavascriptInterface
    public String cleanStorage(final String kind) {
        String k = kind == null ? "" : kind.trim().toLowerCase(java.util.Locale.US);
        if (!k.equals("cache") && !k.equals("logs") && !k.equals("tmp") && !k.equals("attachments")) {
            return fileError("不允许的清理类型");
        }
        try {
            File files = host.getFilesDir();
            long freed = 0;
            if (k.equals("cache")) {
                File dir = host.getCacheDir();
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

    /** 用量统计要扫描会话文件，不能占用 JS 线程；结果按天数回填。 */
    @JavascriptInterface
    public void usageHistoryAsync(final int daysIn) {
        final int days = Math.max(1, Math.min(31, daysIn <= 0 ? 14 : daysIn));
        BG.execute(new Runnable() {
            @Override public void run() {
                String body;
                try {
                    body = usageHistory(days);
                } catch (Throwable t) {
                    body = fileError(String.valueOf(t.getMessage()));
                }
                final String js = "window.piUsageHistoryResult && window.piUsageHistoryResult("
                        + days + "," + (body == null ? "{}" : body) + ")";
                host.runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (host.isFinishing() || host.isDestroyed() || host.web == null) return;
                        try { host.web.evaluateJavascript(js, null); } catch (Throwable ignored) { }
                    }
                });
            }
        });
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

            File root = new File(host.getFilesDir(), "home/.pi/chat-sessions");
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
        String custom = host.getSharedPreferences("pi_session_names", Context.MODE_PRIVATE)
                .getString(f.getAbsolutePath(), "");
        if (custom != null && custom.length() > 0) return custom;
        String first = firstUserText(f);
        if (first.length() > 0) return first;
        return new java.text.SimpleDateFormat("MM-dd HH:mm").format(new java.util.Date(f.lastModified()));
    }

    @JavascriptInterface
    public String listPiExtensions() {
        try {
            File agent = new File(host.getFilesDir(), "home/.pi/agent");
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
                        Object root = MainActivity.readJson(r);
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
                        Object root = MainActivity.readJson(r);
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
        return new File(host.getFilesDir(), "home/.pi/agent");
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
            Object o = MainActivity.readJson(r);
            if (!(o instanceof Map)) throw new IOException("配置格式不对（不是 JSON 对象）");
            return MainActivity.castMap(o);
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
                Object o = MainActivity.readJson(r);
                if (o instanceof Map) return MainActivity.castMap(o);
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
            host.writeJson(jw, data);
        } finally {
            jw.close();
            w.close();
        }
        if (!tmp.renameTo(f)) {
            byte[] data2 = MainActivity.readText(tmp).getBytes("UTF-8");
            FileOutputStream o = new FileOutputStream(f);
            try { o.write(data2); } finally { o.close(); }
            tmp.delete();
        }
    }

    /** 让 Pi 自己去连一遍所有服务器，结果（状态、工具数、报错）异步推回页面。 */
    @JavascriptInterface
    public boolean mcpList() {
        PiCli.Job old = host.mcpListJob;
        if (old != null) old.kill();
        host.mcpListJob = PiCli.run(host, new File(host.getFilesDir(), "home"),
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
                            payload = "{\"servers\":[],\"errors\":[{\"message\":" + MainActivity.quote(
                                    msg.length() == 0 ? ("pi mcp list 退出码 " + code) : msg) + "}]}";
                        }
                        host.js("window.piMcpList && window.piMcpList(" + MainActivity.quote(payload) + ")");
                    }
                });
        return host.mcpListJob != null;
    }

    /** 新增或修改一个服务器：只动 mcpServers 里这一项，别的字段原样保留。 */
    @JavascriptInterface
    public String mcpSaveServer(final String name, final String json) {
        try {
            if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return fileError("名字只能用字母、数字、_ 和 -");
            Map<String, Object> entry;
            try {
                JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
                Object o = MainActivity.readJson(r);
                r.close();
                if (!(o instanceof Map)) return fileError("配置必须是一个 JSON 对象");
                entry = MainActivity.castMap(o);
            } catch (Throwable t) {
                return fileError("JSON 格式错误");
            }
            File f = mcpConfigFile();
            Map<String, Object> root = readMapFileStrict(f);
            Object servers = root.get("mcpServers");
            Map<String, Object> sm = servers instanceof Map
                    ? MainActivity.castMap(servers) : new LinkedHashMap<String, Object>();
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
                Object o = MainActivity.readJson(r);
                r.close();
                if (!(o instanceof Map)) return fileError("配置必须是一个 JSON 对象");
                patch = MainActivity.castMap(o);
            } catch (Throwable t) {
                return fileError("JSON 格式错误");
            }
            File f = mcpConfigFile();
            Map<String, Object> root = readMapFileStrict(f);
            Object servers = root.get("mcpServers");
            if (!(servers instanceof Map)) return fileError("还没有配置服务器");
            Map<String, Object> sm = MainActivity.castMap(servers);
            Object cur = sm.get(name);
            Map<String, Object> entry = cur instanceof Map
                    ? MainActivity.castMap(cur) : new LinkedHashMap<String, Object>();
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
            Map<String, Object> sm = MainActivity.castMap(servers);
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
        PiCli.Job old = host.mcpLoginJob;
        if (old != null) old.kill();
        host.mcpLoginName = name;
        final String who = name;
        host.mcpLoginJob = PiCli.run(host, new File(host.getFilesDir(), "home"),
                Arrays.asList("mcp", "login", who), 0,
                new PiCli.Sink() {
                    @Override public void line(String stream, String text) {
                        host.js("window.piMcpLoginLine && window.piMcpLoginLine(" +
                                MainActivity.quote(who) + "," + MainActivity.quote(stream) + "," + MainActivity.quote(text) + ")");
                    }

                    @Override public void done(int code, String stdout, String stderr, boolean timedOut) {
                        String msg = "";
                        if (code != 0) {
                            msg = stderr != null && stderr.trim().length() > 0
                                    ? stderr.trim() : (stdout == null ? "" : stdout.trim());
                            if (msg.length() > 600) msg = msg.substring(msg.length() - 600);
                        }
                        host.js("window.piMcpLoginDone && window.piMcpLoginDone(" +
                                MainActivity.quote(who) + "," + code + "," + MainActivity.quote(msg) + ")");
                    }
                });
        return host.mcpLoginJob != null;
    }

    @JavascriptInterface
    public void mcpLoginInput(final String text) {
        PiCli.Job j = host.mcpLoginJob;
        if (j != null) j.write(text == null ? "" : text.trim());
    }

    @JavascriptInterface
    public void mcpLoginCancel() {
        PiCli.Job j = host.mcpLoginJob;
        host.mcpLoginJob = null;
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
            Map<String, Object> cm = comp instanceof Map ? MainActivity.castMap(comp) : new LinkedHashMap<String, Object>();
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
                Object o = MainActivity.readJson(r);
                r.close();
                if (!(o instanceof Map)) return fileError("参数格式错误");
                patch = MainActivity.castMap(o);
            } catch (Throwable t) {
                return fileError("JSON 格式错误");
            }
            File f = settingsFile();
            Map<String, Object> root = readMapFileStrict(f);

            Object comp = root.get("compaction");
            Map<String, Object> cm = comp instanceof Map
                    ? MainActivity.castMap(comp) : new LinkedHashMap<String, Object>();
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
            File dir = new File(host.getFilesDir(), "home");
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
            File f = new File(host.getFilesDir(), "home/pi-bookmarks.jsonl");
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
            File f = new File(host.getFilesDir(), "home/pi-bookmarks.jsonl");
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
            if (!f.isFile() || ("AGENTS.md".equals(name) && f.length() == 0)) {
                String def = "mcp.json".equals(name) ? "{\n  \"mcpServers\": {}\n}\n"
                        : ("AGENTS.md".equals(name) ? PiService.defaultAgentsMd() : "");
                // 全局提示词的内置默认值必须真的写下去：编辑器打开时看到的就是
                // 模型实际拿到的那份，而不是一片空白。
                if ("AGENTS.md".equals(name) && def.length() > 0) {
                    try {
                        File dir = f.getParentFile();
                        if (dir != null && !dir.isDirectory()) dir.mkdirs();
                        FileOutputStream out = new FileOutputStream(f);
                        try { out.write(def.getBytes("UTF-8")); }
                        finally { try { out.close(); } catch (Throwable ignored) { } }
                    } catch (Throwable ignored) {
                    }
                }
                return "{\"ok\":true,\"content\":" + MainActivity.quote(def) + "}";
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
            return "{\"ok\":true,\"content\":" + MainActivity.quote(new String(data, 0, off, "UTF-8")) + "}";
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
            File f = new File(new File(host.getFilesDir(), "home/.pi/agent"), "models.json");
            if (!f.isFile() || f.length() == 0) return "[]";
            JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
            Object parsed;
            try { parsed = MainActivity.readJson(r); } finally { r.close(); }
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
                    + MainActivity.quote("读取接口配置失败：" + String.valueOf(t.getMessage())) + "}";
        }
    }

    @JavascriptInterface
    public String deleteCustomProvider(final String id) {
        if (id == null || id.trim().length() == 0) return "error: 缺少标识";
        try {
            File dir = new File(host.getFilesDir(), "home/.pi/agent");
            File f = new File(dir, "models.json");
            if (!f.isFile()) return "error: 没有已保存的接口";
            JsonReader r = new JsonReader(new InputStreamReader(new FileInputStream(f), "UTF-8"));
            Object parsed;
            try { parsed = MainActivity.readJson(r); } finally { r.close(); }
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
            try { host.writeJson(w, root); } finally { w.close(); }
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
        return new File(new File(host.getFilesDir(), "home/.pi/agent"), name);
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
                Map<?, ?> v = MainActivity.castMap(en.getValue());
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
                    + MainActivity.quote("读取登录状态失败：" + String.valueOf(t.getMessage())) + "}";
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
                try { o = MainActivity.readJson(r); } finally { r.close(); }
                if (!(o instanceof Map)) return "error: 参数格式错误";
                p = MainActivity.castMap(o);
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
                        if (mid.equals(MainActivity.castMap(em).get("id"))) { dup = true; break; }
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

            File dir = new File(host.getFilesDir(), "home/.pi/agent");
            File f = new File(dir, "models.json");
            Map<String, Object> root = readMapFileStrict(f);
            if (!root.containsKey("$schema")) root.put("$schema", "https://pi.dev/schemas/models.schema.json");
            Map<String, Object> providers;
            Object pobj = root.get("providers");
            if (pobj instanceof Map) providers = MainActivity.castMap(pobj);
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
                    Object oldKey = MainActivity.castMap(oldProv).get("apiKey");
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
            Map<String, Object> providers = MainActivity.castMap(pobj);
            Object po = providers.get(id);
            if (!(po instanceof Map)) return "error: 接口不存在";
            Map<String, Object> prov = MainActivity.castMap(po);
            prov.put("apiKey", "local");
            writeMapFile(f, root);
            return "ok";
        } catch (Throwable t) {
            return fileError(t.getMessage());
        }
    }

    /** 测一下接口能不能连：GET 模型列表，返回状态码和发现的模型数。 */
    // ---------------- 主线程不得阻塞：网络/子进程一律丢到后台线程 ----------------
    // WebView 的 @JavascriptInterface 调用跑在 WebCore 的 JS 线程上，而 JS 线程和
    // UI 渲染共用一条消息循环：在这里同步等 HTTP 超时（6-8s）或 python 子进程
    // （15s），整个界面就是冻住的。下面这组异步版把工作挪到后台线程，结果经
    // window.<callback> 回传；原同步方法保留（单元门禁与旧调用方仍在用）。

    private static final java.util.concurrent.ExecutorService BG =
            java.util.concurrent.Executors.newFixedThreadPool(4, new java.util.concurrent.ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "pi-bridge-bg");
                    t.setDaemon(true);
                    return t;
                }
            });

    /** 把一段可能阻塞的产出作为 JSON 字面量回调给页面。 */
    private void bgCallback(final String cb, final java.util.concurrent.Callable<String> job) {
        BG.execute(new Runnable() {
            @Override public void run() {
                String r;
                try {
                    r = job.call();
                } catch (Throwable t) {
                    r = fileError(String.valueOf(t.getMessage()));
                }
                final String js = "window." + cb + " && window." + cb + "(" + (r == null ? "{}" : r) + ")";
                host.runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (host.isFinishing() || host.isDestroyed() || host.web == null) return;
                        try { host.web.evaluateJavascript(js, null); } catch (Throwable ignored) { }
                    }
                });
            }
        });
    }

    @JavascriptInterface
    public void officePreviewAsync(final String rel) {
        bgCallback("piOfficePreviewResult", new java.util.concurrent.Callable<String>() {
            @Override public String call() { return officePreview(rel); }
        });
    }

    @JavascriptInterface
    public void testProviderAsync(final String json) {
        bgCallback("piTestProviderResult", new java.util.concurrent.Callable<String>() {
            @Override public String call() { return testProviderJson(json); }
        });
    }

    /** 额度查询：结果里带上厂商 id，前端才能把值填回对应那一行。 */
    @JavascriptInterface
    public void queryProviderQuotaAsync(final String json) {
        String provider = "";
        try {
            JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
            Object o;
            try { o = MainActivity.readJson(r); } finally { r.close(); }
            if (o instanceof Map) provider = strOf(MainActivity.castMap(o).get("provider"), "");
        } catch (Throwable ignored) { }
        final String pid = provider == null ? "" : provider;
        BG.execute(new Runnable() {
            @Override public void run() {
                String body;
                try {
                    body = queryProviderQuota(json);
                } catch (Throwable t) {
                    body = fileError(String.valueOf(t.getMessage()));
                }
                final String js = "window.piQuotaResult && window.piQuotaResult("
                        + "{\"provider\":" + MainActivity.quote(pid) + ",\"result\":" + (body == null ? "{}" : body) + "})";
                host.runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (host.isFinishing() || host.isDestroyed() || host.web == null) return;
                        try { host.web.evaluateJavascript(js, null); } catch (Throwable ignored) { }
                    }
                });
            }
        });
    }

    @JavascriptInterface
    public void fetchProviderModelsAsync(final String json) {
        bgCallback("piProviderModelsResult", new java.util.concurrent.Callable<String>() {
            @Override public String call() { return fetchProviderModels(json); }
        });
    }

    @JavascriptInterface
    public String testProviderJson(final String json) {
        String url = "", modelsUrl = "", key = "", api = "openai-completions", id = "";
        boolean authHeader = true;
        try {
            JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
            Object o;
            try { o = MainActivity.readJson(r); } finally { r.close(); }
            if (o instanceof Map) {
                Map<String, Object> m = MainActivity.castMap(o);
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
                    Object po = MainActivity.castMap(pobj).get(id);
                    if (po instanceof Map) {
                        String k2 = strOf(MainActivity.castMap(po).get("apiKey"), "");
                        if (k2.length() > 0 && !"local".equals(k2)) key = k2;
                    }
                }
            } catch (Throwable t) {
                // 读不出 key 就别发请求：否则服务端回 401，界面会说「Key 无效」，
                // 用户会去重填一个本来正确的 Key。
                return "{\"ok\":false,\"status\":0,\"detail\":"
                        + MainActivity.quote("读取已保存的 Key 失败：" + String.valueOf(t.getMessage())) + "}";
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
                    + ",\"status\":" + code + ",\"detail\":" + MainActivity.quote(detail) + "}";
        } catch (Throwable t) {
            String m = String.valueOf(t.getMessage());
            if (m.length() > 200) m = m.substring(0, 200);
            return "{\"ok\":false,\"status\":0,\"detail\":" + MainActivity.quote(m) + "}";
        } finally {
            try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) {
            }
        }
    }

    /**
     * 自动拉取接口的模型清单：GET /models，把 id 和能猜到的上下文窗口返回给页面。
     * 返回 {"ok":true,"status":200,"models":[{"id":"x","contextWindow":128000}],"detail":""}
     */
    /**
     * 查询厂商套餐余额。只接受内置的公开余额端点（白名单在 quota-core.js），
     * Key 从本机已保存配置读或从参数临时传入；HTTP 请求只带 Authorization /
     * api_key，不拼任何本机路径。查询失败如实返回，不编数字。
     */
    @JavascriptInterface
    public String queryProviderQuota(final String json) {
        String provider = "", key = "", url = "";
        boolean bearer = true;
        try {
            JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
            Object o;
            try { o = MainActivity.readJson(r); } finally { r.close(); }
            if (o instanceof Map) {
                Map<String, Object> m = MainActivity.castMap(o);
                provider = strOf(m.get("provider"), "").trim();
                key = strOf(m.get("key"), "").trim();
                url = strOf(m.get("url"), "").trim();
                Object b = m.get("bearer");
                bearer = !(b instanceof Boolean) || Boolean.TRUE.equals(b);
            }
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"参数格式错误\"}";
        }
        // 端点白名单：只允许 quota-core.js 里三个已知 URL，防 SSRF / 本地接口探测。
        boolean known = url.equals("https://api.moonshot.cn/v1/users/me/balance")
                || url.startsWith("https://api.minimaxi.com/v1/payin/get_balance")
                || url.equals("https://openrouter.ai/api/v1/credits");
        if (!known) return "{\"ok\":false,\"error\":\"不支持的额度查询端点\"}";
        if (key.isEmpty() && !provider.isEmpty()) {
            try {
                Map<String, Object> root = readMapFileStrict(agentConfigFile("models.json"));
                Object pobj = root.get("providers");
                if (pobj instanceof Map) {
                    Object po = MainActivity.castMap(pobj).get(provider);
                    if (po instanceof Map) key = strOf(MainActivity.castMap(po).get("apiKey"), "");
                }
            } catch (Throwable t) { /* 读不到就当没 Key，下面如实报错 */ }
        }
        if (key.isEmpty() || "local".equals(key)) {
            return "{\"ok\":false,\"error\":\"这个厂商没有配置 API Key，无法查询额度\"}";
        }
        java.net.HttpURLConnection conn = null;
        try {
            conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            conn.setInstanceFollowRedirects(false);
            if (bearer) conn.setRequestProperty("Authorization", "Bearer " + key);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "PiDesktop-Android");
            int code = conn.getResponseCode();
            java.io.InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                java.io.BufferedReader br = new java.io.BufferedReader(new InputStreamReader(is, "UTF-8"));
                char[] buf = new char[4096];
                int n, tot = 0;
                while ((n = br.read(buf)) > 0 && tot < 65536) { sb.append(buf, 0, n); tot += n; }
                br.close();
            }
            if (code < 200 || code >= 300) {
                return "{\"ok\":false,\"error\":\"额度接口返回 HTTP " + code + "（Key 或套餐不支持）\"}";
            }
            return "{\"ok\":true,\"body\":" + MainActivity.quote(sb.toString()) + "}";
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"额度查询失败：" + String.valueOf(t.getMessage()) + "\"}";
        } finally {
            try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) { }
        }
    }

    @JavascriptInterface
    public String fetchProviderModels(final String json) {
        String url = "", modelsUrl = "", key = "", api = "openai-completions", id = "";
        boolean authHeader = true;
        try {
            JsonReader r = new JsonReader(new java.io.StringReader(json == null ? "" : json));
            Object o;
            try { o = MainActivity.readJson(r); } finally { r.close(); }
            if (o instanceof Map) {
                Map<String, Object> m = MainActivity.castMap(o);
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
                    Object po = MainActivity.castMap(pobj).get(id);
                    if (po instanceof Map) {
                        String k2 = strOf(MainActivity.castMap(po).get("apiKey"), "");
                        if (k2.length() > 0 && !"local".equals(k2)) key = k2;
                    }
                }
            } catch (Throwable t) {
                // 读不出 key 就别发请求：否则服务端回 401，界面会说「Key 无效」，
                // 用户会去重填一个本来正确的 Key。
                return "{\"ok\":false,\"status\":0,\"detail\":"
                        + MainActivity.quote("读取已保存的 Key 失败：" + String.valueOf(t.getMessage())) + "}";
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
                return "{\"ok\":false,\"status\":" + code + ",\"detail\":" + MainActivity.quote(detail) + "}";
            }
            java.util.List<Object> list = new java.util.ArrayList<Object>();
            try {
                JsonReader jr = new JsonReader(new java.io.StringReader(body));
                Object parsed;
                try { parsed = MainActivity.readJson(jr); } finally { jr.close(); }
                Object arr = null;
                if (parsed instanceof List) arr = parsed;
                else if (parsed instanceof Map) {
                    Map<String, Object> m = host.castMap(parsed);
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
            return "{\"ok\":false,\"status\":0,\"detail\":" + host.quote(m) + "}";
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
            android.content.pm.PackageInfo pi = host.getPackageManager().getPackageInfo(host.getPackageName(), 0);
            // piVer 读不到就留空，piVersionState 说明原因，别让界面把「读失败」
            // 和「运行时没装」混成同一句话。
            String piVer = "";
            String piVerState = "missing";
            try {
                File pkg = new File(host.getFilesDir(),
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
            w.name("packageName").value(host.getPackageName());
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
        return Versioning.parts(v);
    }

    /** 只有两边都能解析成版本号时才比较；否则返回 Integer.MIN_VALUE 表示「无法比较」。 */
    private static int compareVersions(String a, String b) {
        Integer c = Versioning.compare(a, b);
        return c == null ? Integer.MIN_VALUE : c;
    }

    // ---- Pi 运行时独立更新 ----
    // 运行时版本不再只跟着 APK 走：这里用运行时自带的 npm 从 registry 装新版本，
    // 前端「更新」面板里单独一行管它。四个方法都同步返回小 JSON，耗时的安装走
    // piRuntimeUpdateAsync，避免把 WebView 的 JS 线程按住几分钟。

    @JavascriptInterface
    public String piRuntimeInfo() {
        try {
            return PiUpdater.info(host);
        } catch (Throwable t) {
            return fileError(String.valueOf(t.getMessage()));
        }
    }

    /** 查 npm 上最新版本。网络请求，别在 JS 线程上调，用下面的异步版。 */
    @JavascriptInterface
    public String piRuntimeCheck() {
        try {
            return PiUpdater.latestVersion();
        } catch (Throwable t) {
            return fileError(String.valueOf(t.getMessage()));
        }
    }

    @JavascriptInterface
    public void piRuntimeCheckAsync() {
        new Thread(new Runnable() {
            @Override public void run() {
                String r;
                try {
                    r = PiUpdater.latestVersion();
                } catch (Throwable t) {
                    r = fileError(String.valueOf(t.getMessage()));
                }
                host.js("window.piRuntimeCheckResult && window.piRuntimeCheckResult(" + r + ")");
            }
        }, "pi-runtime-check").start();
    }

    /**
     * 装一个新版本。先把所有 Pi 会话停掉再换目录 —— 正在跑的 node 会一直读到旧
     * 文件句柄，换掉之后新起的进程才用新版本，不先停就会出现「版本对不上」的假象。
     */
    @JavascriptInterface
    public void piRuntimeUpdateAsync(final String version) {
        if (host.piRuntimeBusy) return;
        host.piRuntimeBusy = true;
        new Thread(new Runnable() {
            @Override public void run() {
                String r;
                try {
                    if (host.service != null) host.service.stopRpc();
                    r = PiUpdater.install(host, version == null ? "" : version.trim(),
                            new PiUpdater.Progress() {
                                @Override public void onProgress(String msg) {
                                    host.js("window.piRuntimeProgress && window.piRuntimeProgress(" +
                                            MainActivity.quote(msg) + ")");
                                    // 运行时更新是 Pi 最长的任务（下载 200 MB + npm 安装），
                                    // 放一条 Live Updates 胶囊，用户切出去也能看到进度。
                                    workProgress(msg, -1);
                                }

                                @Override public void onPercent(final int pct) {
                                    host.js("window.piRuntimePercent && window.piRuntimePercent(" + pct + ")");
                                    workProgress("正在更新 Pi 运行时 " + pct + "%", pct);
                                }
                            });
                } catch (Throwable t) {
                    r = fileError(String.valueOf(t.getMessage()));
                } finally {
                    host.piRuntimeBusy = false;
                    workProgressDone();
                }
                host.js("window.piRuntimeUpdateResult && window.piRuntimeUpdateResult(" + r + ")");
            }
        }, "pi-runtime-update").start();
    }

    @JavascriptInterface
    public void piRuntimeRollbackAsync() {
        if (host.piRuntimeBusy) return;
        host.piRuntimeBusy = true;
        new Thread(new Runnable() {
            @Override public void run() {
                String r;
                try {
                    if (host.service != null) host.service.stopRpc();
                    r = PiUpdater.rollback(host, new PiUpdater.Progress() {
                        @Override public void onProgress(String msg) {
                            host.js("window.piRuntimeProgress && window.piRuntimeProgress(" +
                                    MainActivity.quote(msg) + ")");
                            workProgress(msg, -1);
                        }
                    });
                } catch (Throwable t) {
                    r = fileError(String.valueOf(t.getMessage()));
                } finally {
                    host.piRuntimeBusy = false;
                    workProgressDone();
                }
                host.js("window.piRuntimeUpdateResult && window.piRuntimeUpdateResult(" + r + ")");
            }
        }, "pi-runtime-rollback").start();
    }

    /** 查 GitHub 最新 Release，和本机版本比较。只读公开接口，不上传任何本机信息。 */
    @JavascriptInterface
    public String checkUpdate() {
        java.net.HttpURLConnection conn = null;
        try {
            String api = "https://api.github.com/repos/sovoyf999/Pi-NEXT2/releases/latest";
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
            try { parsed = host.readJson(jr); } finally { jr.close(); }
            if (!(parsed instanceof Map)) return "{\"ok\":false,\"status\":" + code + ",\"detail\":\"返回格式错误\"}";
            Map<String, Object> m = host.castMap(parsed);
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
            android.content.pm.PackageInfo pi = host.getPackageManager().getPackageInfo(host.getPackageName(), 0);
            String cur = pi.versionName == null ? "" : pi.versionName;
            int cmp = compareVersions(tag, cur);
            // cmp == MIN_VALUE：tag 不是版本号，别假装比过。
            // 旧序列封顶（v1.7.2 及更低永远不算更新）在 Versioning.isNewer 里，
            // 由 tools/verify-version-update.mjs 用真用例锁住。
            boolean newer = cmp != Integer.MIN_VALUE && Versioning.isNewer(tag, cur);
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
            return "{\"ok\":false,\"status\":0,\"detail\":" + host.quote(msg) + "}";
        } finally {
            try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) {
            }
        }
    }

    /**
     * 异步版检查更新：网络请求放到后台线程，结果用 host.js() 回调页面，
     * 避免同步 JavascriptInterface 调用把 WebView 的 JS 线程卡住十几秒。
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
                    r = "{\"ok\":false,\"status\":0,\"detail\":" + host.quote(String.valueOf(t.getMessage())) + "}";
                }
                host.js("window.piUpdateResult && window.piUpdateResult(" + r + ")");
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
                host.js("window.piUpdateDownload && window.piUpdateDownload(" + r + ")");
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
            File dir = new File(WebBridge.this.host.getFilesDir(), "home/workspace/downloads");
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
                        + WebBridge.this.host.quote(out.getAbsolutePath()) + ",\"bytes\":" + got + "}";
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
        return new File(new File(host.getFilesDir(), "home/.pi/agent"), name);
    }

    @JavascriptInterface
    public String versionName() {
        try {
            return host.getPackageManager().getPackageInfo(host.getPackageName(), 0).versionName;
        } catch (Throwable t) {
            return "";
        }
    }

    @JavascriptInterface
    public boolean authConfigured() {
        try {
            File agent = new File(host.getFilesDir(), "home/.pi/agent");
            File[] candidates = new File[]{
                    new File(agent, "auth.json"),
                    new File(agent, "models-store.json"),
                    new File(agent, "models.json"),
                    new File(host.getFilesDir(), "home/.pi/pi-glass-agent/models.json")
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
            SharedPreferences p = host.getSharedPreferences("pi_onboard", Context.MODE_PRIVATE);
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
        host.getSharedPreferences("pi_onboard", Context.MODE_PRIVATE).edit().putBoolean("done", true).apply();
    }

    // ---------------- 系统面板：Shizuku 状态 / 内存 / 耗电 ----------------
    // 纯逻辑与 assets/system-core.js 对齐；原生实现见 SystemBridge.kt。

    private SystemBridge systemBridge;

    private synchronized SystemBridge system() {
        if (systemBridge == null) systemBridge = new SystemBridge(host);
        return systemBridge;
    }

    @JavascriptInterface
    public String systemInfo() {
        try {
            return system().info();
        } catch (Throwable t) {
            return fileError("读取系统信息失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public String storageAccess() {
        try {
            org.json.JSONObject out = new org.json.JSONObject();
            boolean read = host.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
            boolean write = host.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
            out.put("ok", read);
            out.put("read", read);
            out.put("write", write);
            out.put("note", read
                    ? "Pi 的 shell 工具可以读写 /sdcard（包括 /sdcard/cccodroid）"
                    : "未授权时 Pi 只能访问自己的私有工作区，无法读 /sdcard");
            return out.toString();
        } catch (Throwable t) {
            return fileError("读取存储权限状态失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public void requestStorageAccess() {
        try {
            host.requestStoragePermissions();
        } catch (Throwable t) {
            Log.w("PiDesktop", "requestStorageAccess: " + t);
        }
    }

    @JavascriptInterface
    public String shizukuRequestPermission() {
        try {
            return system().requestShizukuPermission();
        } catch (Throwable t) {
            return fileError("申请 Shizuku 授权失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public String memoryInfo() {
        try {
            return system().memoryInfo();
        } catch (Throwable t) {
            return fileError("读取内存失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public String batteryInfo() {
        try {
            return system().batteryInfo();
        } catch (Throwable t) {
            return fileError("读取电量失败：" + t.getMessage());
        }
    }

    // ---------------- 可选组件管理器：pandoc / OCR ----------------
    // 纯逻辑与 assets/components-core.js 对齐；下载、校验、解压见 ComponentInstaller.kt。

    private ComponentInstaller components;
    private java.util.concurrent.ExecutorService componentPool;

    private synchronized ComponentInstaller components() {
        if (components == null) components = new ComponentInstaller(host);
        return components;
    }

    private synchronized java.util.concurrent.ExecutorService componentPool() {
        if (componentPool == null) {
            componentPool = java.util.concurrent.Executors.newFixedThreadPool(2, new java.util.concurrent.ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "pi-component");
                    t.setDaemon(true);
                    return t;
                }
            });
        }
        return componentPool;
    }

    @JavascriptInterface
    public String componentList() {
        try {
            return components().list();
        } catch (Throwable t) {
            return fileError("读取组件列表失败：" + t.getMessage());
        }
    }

    /** 组件是否已安装（含版本），给文档转换/OCR 入口判断用。 */
    @JavascriptInterface
    public String componentStatus(final String id) {
        try {
            ComponentInstaller ci = components();
            org.json.JSONObject reg = ci.installed();
            org.json.JSONObject o = reg.optJSONObject(id);
            org.json.JSONObject out = new org.json.JSONObject();
            out.put("ok", true);
            out.put("installed", o != null);
            out.put("busy", ci.isBusy(id));
            if (o != null) out.put("version", o.optString("version"));
            out.put("bin", ci.binPath(id));
            return out.toString();
        } catch (Throwable t) {
            return fileError("读取组件状态失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public void componentInstall(final String id) {
        final String cid = id == null ? "" : id;
        try {
            componentPool().execute(new Runnable() {
                @Override public void run() {
                    components().install(cid, new ComponentInstaller.Listener() {
                        @Override public void progress(String pid, String phase, long done, long total, String msg) {
                            componentCallback("piComponentProgress", pid, phase, done, total, msg, null);
                        }
                        @Override public void finished(String pid, boolean ok, String msg) {
                            componentCallback("piComponentResult", pid, "done", 0, 0, msg, ok);
                        }
                    });
                }
            });
        } catch (Throwable t) {
            componentCallback("piComponentResult", cid, "done", 0, 0,
                    "无法启动安装线程：" + t.getMessage(), false);
        }
    }

    @JavascriptInterface
    public void componentRemove(final String id) {
        final String cid = id == null ? "" : id;
        try {
            componentPool().execute(new Runnable() {
                @Override public void run() {
                    String res;
                    try {
                        res = components().remove(cid);
                    } catch (Throwable t) {
                        res = fileError("卸载失败：" + t.getMessage());
                    }
                    componentCallback("piComponentResult", cid, "removed", 0, 0, res, null);
                }
            });
        } catch (Throwable t) {
            componentCallback("piComponentResult", cid, "removed", 0, 0,
                    fileError("无法启动卸载线程：" + t.getMessage()), null);
        }
    }

    // ---------------- Termux 扩展包（清华镜像 aarch64 deb） ----------------
    // 下载、校验、解包、等长前缀重写见 TermuxPackages.kt；清单在 assets/termux-packages.json。

    private TermuxPackages termuxPackages;

    private synchronized TermuxPackages termux() {
        if (termuxPackages == null) termuxPackages = new TermuxPackages(host);
        return termuxPackages;
    }

    /** 本地运行时是否已展开到当前版本。前端闸门必须在它返回 true 后才判必装库。 */
    @JavascriptInterface
    public boolean runtimeReady() {
        try {
            return RuntimeInstaller.isReady(host);
        } catch (Throwable t) {
            return true;
        }
    }

    @JavascriptInterface
    public String termuxList() {
        try {
            return termux().manifest();
        } catch (Throwable t) {
            return fileError("读取扩展包清单失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public String termuxStatus(final String id) {
        try {
            TermuxPackages tp = termux();
            org.json.JSONObject reg = tp.installed();
            org.json.JSONObject o = reg.optJSONObject(id);
            org.json.JSONObject out = new org.json.JSONObject();
            out.put("ok", true);
            out.put("installed", o != null);
            out.put("busy", tp.isBusy(id));
            if (o != null) out.put("version", o.optString("version"));
            return out.toString();
        } catch (Throwable t) {
            return fileError("读取扩展包状态失败：" + t.getMessage());
        }
    }

    @JavascriptInterface
    public void termuxInstall(final String id) {
        final String tid = id == null ? "" : id;
        try {
            ensureComponentForeground();
            componentPool().execute(new Runnable() {
                @Override public void run() {
                    termux().install(tid, new TermuxPackages.Listener() {
                        @Override public void progress(String pid, String phase, long done, long total, String msg) {
                            componentCallback("piTermuxProgress", pid, phase, done, total, msg, null);
                            componentNote(pid, phase, done, total, msg);
                        }
                        @Override public void finished(String pid, boolean ok, String msg) {
                            componentCallback("piTermuxResult", pid, "done", 0, 0, msg, ok);
                            componentNote(pid, "done", 0, 0, msg);
                        }
                    });
                }
            });
        } catch (Throwable t) {
            componentCallback("piTermuxResult", tid, "done", 0, 0,
                    "无法启动安装线程：" + t.getMessage(), false);
        }
    }

    /**
     * 安装期间占住前台服务：关掉组件库窗口、切到后台、息屏，下载和安装都继续。
     * 不加这一步，进程一被系统回收，装到一半的包就断了。
     */
    private void ensureComponentForeground() {
        try {
            android.content.Intent it = new android.content.Intent(host, PiService.class);
            it.setAction(PiService.ACTION_COMPONENT);
            if (android.os.Build.VERSION.SDK_INT >= 26) host.startForegroundService(it);
            else host.startService(it);
        } catch (Throwable t) {
            Log.w("WebBridge", "component foreground failed", t);
        }
    }

    /** 把安装进度同步到通知栏（只在前台服务已启动时生效）。 */
    private void componentNote(String id, String phase, long done, long total, String msg) {
        try {
            PiService svc = host.service;
            if (svc == null) return;
            String text;
            if ("download".equals(phase) && total > 0) {
                text = "下载 " + id + " · " + (done * 100 / Math.max(1, total)) + "%";
            } else if ("done".equals(phase)) {
                text = msg == null ? ("已安装 " + id) : msg;
            } else {
                text = msg == null ? ("正在处理 " + id) : msg;
            }
            svc.setComponentProgress(text);
        } catch (Throwable ignored) {
        }
    }

    /**
     * 预取队列：前端点「全部安装」时先把整条队列交给原生，4 条连接并行下，
     * 安装线程再串行解包合并。串行下载时每个小包都要重新握手，200 多个包
     * 光握手就占掉大半时间。
     */
    @JavascriptInterface
    public void termuxPrefetch(final String idsJson) {
        try {
            org.json.JSONArray arr = new org.json.JSONArray(idsJson == null ? "[]" : idsJson);
            final java.util.List<String> ids = new java.util.ArrayList<String>();
            for (int i = 0; i < arr.length() && i < 400; i++) {
                String id = arr.optString(i, "");
                if (id.length() > 0) ids.add(id);
            }
            if (ids.isEmpty()) return;
            componentPool().execute(new Runnable() {
                @Override public void run() {
                    try { termux().prefetch(ids); } catch (Throwable t) { }
                }
            });
        } catch (Throwable ignored) {
        }
    }

    /** 安装队列跑完：撤掉前台服务，通知栏那条「正在安装」消失。 */
    @JavascriptInterface
    public void termuxEndBatch() {
        try {
            PiService svc = host.service;
            if (svc != null) svc.endComponentForeground();
        } catch (Throwable ignored) {
        }
    }

    /** 下载源列表：{ok,current,mirrors:[{id,name,base,current}]}。 */
    @JavascriptInterface
    public String termuxMirrors() {
        try {
            return termux().mirrorsJson();
        } catch (Throwable t) {
            return fileError("读取下载源失败：" + t.getMessage());
        }
    }

    /** 选择下载源（例如 tuna / ustc / bfsu …），返回更新后的列表。 */
    @JavascriptInterface
    public String termuxSetMirror(final String id) {
        try {
            return termux().setMirror(id);
        } catch (Throwable t) {
            return fileError("切换下载源失败：" + t.getMessage());
        }
    }

    /** 测速全部下载源（独立后台线程，完成后回调页面 window.piMirrorSpeed）。 */
    @JavascriptInterface
    public void termuxSpeedTest() {
        try {
            Thread t = new Thread(new Runnable() {
                @Override public void run() {
                    String json;
                    try { json = termux().speedTest(); }
                    catch (Throwable t) { json = "{\"ok\":false,\"error\":\"测速失败\"}"; }
                    final String out = json;
                    host.runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (host.isFinishing() || host.isDestroyed() || host.web == null) return;
                            try {
                                host.web.evaluateJavascript(
                                    "window.piMirrorSpeed && window.piMirrorSpeed(" + out + ")", null);
                            } catch (Throwable ignored) {
                            }
                        }
                    });
                }
            }, "pi-mirror-speed");
            t.setDaemon(true);
            t.start();
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public void termuxRemove(final String id) {
        final String tid = id == null ? "" : id;
        try {
            componentPool().execute(new Runnable() {
                @Override public void run() {
                    termux().remove(tid, new TermuxPackages.Listener() {
                        @Override public void progress(String pid, String phase, long done, long total, String msg) { }
                        @Override public void finished(String pid, boolean ok, String msg) {
                            componentCallback("piTermuxResult", pid, "removed", 0, 0, msg, ok);
                        }
                    });
                }
            });
        } catch (Throwable t) {
            componentCallback("piTermuxResult", tid, "removed", 0, 0,
                    "无法启动卸载线程：" + t.getMessage(), false);
        }
    }

    /**
     * 回调进页面。ok 为 null 时是进度事件，否则是结果事件。
     * 走 host 的 UI 线程，且只发 JSON 字面量——不做字符串拼接执行。
     */
    private void componentCallback(final String fn, final String id, final String phase,
                                   final long done, final long total, final String msg, final Boolean ok) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.isFinishing() || host.isDestroyed() || host.web == null) return;
                try {
                    StringWriter sw = new StringWriter();
                    JsonWriter w = new JsonWriter(sw);
                    w.beginObject();
                    w.name("id").value(id == null ? "" : id);
                    w.name("phase").value(phase == null ? "" : phase);
                    w.name("done").value(done);
                    w.name("total").value(total);
                    w.name("message").value(msg == null ? "" : msg);
                    if (ok != null) w.name("ok").value(ok.booleanValue());
                    w.endObject();
                    w.close();
                    String js = "window." + fn + " && window." + fn + "(" + sw.toString() + ")";
                    host.web.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    // ---------------- 文档转换 / OCR：pandoc 与 tesseract ----------------
    // 执行层见 OfficeRunner.kt：只跑固定命令 + 白名单参数，输入输出限定在工作区内。

    private OfficeRunner officeRunner;

    private synchronized OfficeRunner office() {
        if (officeRunner == null) officeRunner = new OfficeRunner(host);
        return officeRunner;
    }

    /** src、dst 都是工作区相对路径。 */
    @JavascriptInterface
    public void pandocConvertAsync(final String src, final String dst) {
        runOfficeJob("pandoc", new java.util.concurrent.Callable<String>() {
            @Override public String call() { return office().pandoc(src, dst); }
        });
    }

    @JavascriptInterface
    public void ocrImageAsync(final String src, final String dst, final String lang) {
        runOfficeJob("ocr", new java.util.concurrent.Callable<String>() {
            @Override public String call() { return office().ocr(src, dst, lang); }
        });
    }

    private void runOfficeJob(final String kind, final java.util.concurrent.Callable<String> job) {
        try {
            componentPool().execute(new Runnable() {
                @Override public void run() {
                    String res;
                    try {
                        res = job.call();
                    } catch (Throwable t) {
                        res = fileError("执行失败：" + t.getMessage());
                    }
                    // 装/卸语言包之后缓存会过期；每次跑完都清一遍，代价可以忽略。
                    try { office().invalidateLangs(); } catch (Throwable ignored) { }
                    officeCallback(kind, res);
                }
            });
        } catch (Throwable t) {
            officeCallback(kind, fileError("无法启动任务：" + t.getMessage()));
        }
    }

    private void officeCallback(final String kind, final String json) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (host.isFinishing() || host.isDestroyed() || host.web == null) return;
                try {
                    StringWriter sw = new StringWriter();
                    JsonWriter w = new JsonWriter(sw);
                    w.beginObject();
                    w.name("kind").value(kind);
                    w.name("result").value(json == null ? "{}" : json);
                    w.endObject();
                    w.close();
                    host.web.evaluateJavascript(
                            "window.piOfficeResult && window.piOfficeResult(" + sw.toString() + ")", null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @JavascriptInterface
    public boolean isIgnoringBatteryOptimizations() {
        try {
            PowerManager pm = (PowerManager) host.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(host.getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean requestIgnoreBatteryOptimizations() {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            i.setData(Uri.parse("package:" + host.getPackageName()));
            host.startActivity(i);
            return true;
        } catch (Throwable t) {
            try {
                host.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                return true;
            } catch (Throwable ignored) {
                host.d("battery settings unavailable");
                return false;
            }
        }
    }

    @JavascriptInterface
    public boolean openAppSettings() {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            i.setData(Uri.parse("package:" + host.getPackageName()));
            host.startActivity(i);
            return true;
        } catch (Throwable t) {
            host.d("app settings unavailable");
            return false;
        }
    }

    /**
     * 当前会话的工作目录。每个对话一个独立子目录（名字由模型起），
     * 所以这里读 PiService 记的 per-slot 目录，而不是全局项目路径。
     */
    @JavascriptInterface
    public String workspacePath() {
        try {
            if (host.service != null) return host.service.taskDirPath(0);
        } catch (Throwable ignored) {
        }
        return new java.io.File(host.getFilesDir(), "home/workspace").getAbsolutePath();
    }

    /** 指定会话槽的工作目录（并行会话各自一个）。 */
    @JavascriptInterface
    public String taskDir(final int slot) {
        try {
            if (host.service != null) return host.service.taskDirPath(slot);
        } catch (Throwable ignored) {
        }
        return "";
    }

    /** 模型给当前任务目录起名；返回 {ok, path} 或 {ok:false, error}。 */
    @JavascriptInterface
    public String renameTaskDir(final int slot, final String name) {
        try {
            if (host.service == null) return "{\"ok\":false,\"error\":\"服务未连接\"}";
            return host.service.renameTaskDir(slot, name == null ? "" : name);
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"重命名失败\"}";
        }
    }

    /** 新会话：换一个新的占位目录。 */
    @JavascriptInterface
    public void rotateTaskDir(final int slot) {
        try {
            if (host.service != null) host.service.rotateTaskDir(slot);
        } catch (Throwable ignored) {
        }
    }

    /** 工作区根（不含当前项目子目录），给「转换/OCR」算相对路径用。 */
    @JavascriptInterface
    public String workspaceRootPath() {
        return new java.io.File(host.getFilesDir(), "home/workspace").getAbsolutePath();
    }

    /**
     * 当前任务目录里新产出的文件（按修改时间正序，去重，最多 60 个）。
     *
     * 产出文件按钮以前靠猜工具命令里的路径：中文名没点号（`1点TXT`）猜不到，
     * 引号里的路径猜不到。直接问文件系统最可靠 —— 工作目录是Pi的 cwd，
     * 这一段里写出来的文件都在这里，不用解析任何命令文本。
     */
    @JavascriptInterface
    public String recentTaskFiles(final int slot, final long since) {
        java.util.List<File> list = new java.util.ArrayList<File>();
        try {
            if (host.service != null) {
                String p = host.service.taskDirPath(slot);
                File dir = p == null ? null : new File(p);
                File[] fs = dir == null || !dir.isDirectory() ? null : dir.listFiles();
                if (fs != null) {
                    for (File f : fs) {
                        if (f == null || !f.isFile()) continue;
                        if (f.getName().startsWith(".")) continue;
                        if (since > 0 && f.lastModified() < since) continue;
                        list.add(f);
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        java.util.Collections.sort(list, new Comparator<File>() {
            @Override public int compare(File a, File b) {
                return Long.compare(a.lastModified(), b.lastModified());
            }
        });
        try {
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginArray();
            int n = 0;
            for (File f : list) {
                if (n++ >= 60) break;
                w.beginObject();
                w.name("path").value(f.getAbsolutePath());
                w.name("name").value(f.getName());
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

    /**
     * 把当前任务目录改名，并同步会话标题 / 侧栏路径（一个名字三处用）。
     * 返回 {ok, name, path}。
     */
    @JavascriptInterface
    public String syncTaskName(final int slot, final String rawName) {
        String name = rawName == null ? "" : rawName.trim();
        if (name.length() == 0 || name.length() > 64) return "{\"ok\":false,\"error\":\"名字不合法\"}";
        try {
            if (host.service != null) {
                String r = host.service.renameTaskDir(slot, name);
                org.json.JSONObject o = new org.json.JSONObject(r);
                if (!o.optBoolean("ok", false)) return r;
                String path = o.optString("path", "");
                return "{\"ok\":true,\"name\":\"" + name.replace("\\", "\\\\").replace("\"", "\\\"")
                    + "\",\"path\":\"" + path.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
            }
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"" + String.valueOf(t.getMessage()).replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
        }
        return "{\"ok\":false,\"error\":\"服务未就绪\"}";
    }

    @JavascriptInterface
    public String listProjects() {
        try {
            java.io.File base = new java.io.File(host.getFilesDir(), "home/workspace");
            base.mkdirs();
            String cur = host.getSharedPreferences("pi_project", Context.MODE_PRIVATE).getString("path", "");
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
            java.io.File base = new java.io.File(host.getFilesDir(), "home/workspace");
            java.io.File f = new java.io.File(base, rel == null ? "" : rel);
            String bp = base.getCanonicalPath(), fp = f.getCanonicalPath();
            if (!fp.equals(bp) && !fp.startsWith(bp + java.io.File.separator)) return "{\"ok\":false,\"error\":\"路径不在工作区\"}";
            if (!f.isDirectory() && !f.mkdirs()) return "{\"ok\":false,\"error\":\"项目目录不存在\"}";
            host.getSharedPreferences("pi_project", Context.MODE_PRIVATE).edit().putString("path", rel == null ? "" : rel).apply();
            return "{\"ok\":true}";
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"切换失败\"}";
        }
    }

    @JavascriptInterface
    public void send(final String b64) {
        PiService s = host.service;
        if (s != null && b64 != null) {
            try {
                s.write(Base64.decode(b64, Base64.NO_WRAP));
            } catch (Throwable ignored) {
            }
        }
    }

    @JavascriptInterface
    public void resize(final int cols, final int rows) {
        host.pendingCols = host.clampCols(cols);
        host.pendingRows = host.clampRows(rows);
        PiService s = host.service;
        if (s != null) s.resize(host.pendingCols, host.pendingRows);
    }

    @JavascriptInterface
    public void action(final String a) {
        PiService s = host.service;
        if (s == null || a == null) return;
        if ("restart".equals(a)) {
            s.restart(host.pendingCols, host.pendingRows);
        } else if ("redraw".equals(a)) {
            s.resize(host.pendingCols, host.pendingRows);
        } else if ("focus".equals(a)) {
            host.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (host.web != null) {
                        host.web.requestFocus();
                        host.web.evaluateJavascript("window.piFocus && window.piFocus()", null);
                    }
                }
            });
        }
    }

    @JavascriptInterface
    public void copyText(final String text) {
        try {
            ClipboardManager cm = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("Pi", text == null ? "" : text));
            host.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(host, "已复制", Toast.LENGTH_SHORT).show();
                }
            });
        } catch (Throwable t) {
            Log.w("PiDesktop", "copyText failed", t);
        }
    }

    // ---------------- 应用内浏览器 ----------------
    // 只接受 http/https；元素选取结果交给前端 window.piBrowserPicked。

    private BrowserPanel browserPanel;

    private synchronized BrowserPanel browser() {
        if (browserPanel == null) {
            ViewGroup parent = (ViewGroup) host.findViewById(android.R.id.content);
            browserPanel = new BrowserPanel(host, parent);
            browserPanel.setListener(new BrowserPanel.Listener() {
                @Override public void onBrowserUrl(String u) {
                    try {
                        if (u != null && !u.isEmpty()) {
                            host.js("window.piBrowserUrl && window.piBrowserUrl(" + MainActivity.quote(u) + ")");
                        }
                    } catch (Throwable ignored) { }
                }

                @Override public void onBrowserPick(String html) {
                    try {
                        host.js("window.piBrowserPicked && window.piBrowserPicked(" + MainActivity.quote(html) + ")");
                    } catch (Throwable ignored) { }
                }
            });
        }
        return browserPanel;
    }

    @JavascriptInterface
    public void browserOpen(final String url) {
        if (url == null) return;
        String u = url.trim();
        if (!(u.startsWith("http://") || u.startsWith("https://"))) return;
        host.runOnUiThread(new Runnable() {
            @Override public void run() { try { browser().show(u); } catch (Throwable ignored) { } }
        });
    }

    @JavascriptInterface
    public void browserClose() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() { try { if (browserPanel != null) browserPanel.close(); } catch (Throwable ignored) { } }
        });
    }

    @JavascriptInterface
    public void browserBack() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() { try { if (browserPanel != null) browserPanel.goBack(); } catch (Throwable ignored) { } }
        });
    }

    @JavascriptInterface
    public void browserReload() {
        host.runOnUiThread(new Runnable() {
            @Override public void run() { try { if (browserPanel != null) browserPanel.reload(); } catch (Throwable ignored) { } }
        });
    }

    @JavascriptInterface
    public void browserPick(final boolean on) {
        host.runOnUiThread(new Runnable() {
            @Override public void run() { try { browser().setPicking(on); } catch (Throwable ignored) { } }
        });
    }

    @JavascriptInterface
    public void openUrl(final String url) {
        if (url == null) return;
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    host.startActivity(i);
                } catch (Throwable t) {
                    Toast.makeText(host, "无法打开链接", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    @JavascriptInterface
    public void copyLog(final String text) {
        try {
            ClipboardManager cm = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("Pi log", text == null ? "" : text));
            host.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(host, "日志已复制", Toast.LENGTH_SHORT).show();
                }
            });
        } catch (Throwable t) {
            Log.w("PiDesktop", "copyLog failed", t);
        }
    }
}
