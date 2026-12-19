package dev.pidesktop;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.util.Base64;
import android.util.Log;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.TimeZone;

public class PiService extends Service implements RuntimeInstaller.Progress {

    public interface Listener {
        void onOutput(String b64);

        void onBoot(String msg);

        void onState(String state, String detail);

        void onRpcBoot(int slot, String msg);

        void onRpcLine(int slot, String b64);

        void onRpcLog(int slot, String line);

        void onRpcState(int slot, String state, String detail);

        void onAuthLine(String text);

        void onAuthState(String state, String detail);
    }

    public class LocalBinder extends Binder {
        public PiService getService() {
            return PiService.this;
        }
    }

    private static final String TAG = "PiDesktop";
    private static final String CHANNEL = "pi.session";
    private static final int NOTIF_ID = 101;

    /** Set by MainActivity; background replies still need a notification. */
    public static volatile boolean appForeground = false;
    /** Parallel chat slots: each one is an independent Pi RPC process. */
    public static final int MAX_SLOTS = 5;

    private final IBinder binder = new LocalBinder();
    private final Object lock = new Object();
    private final Object runtimeLock = new Object();
    private volatile Listener listener;
    private final Object pendingLock = new Object();
    @SuppressWarnings("unchecked")
    private final java.util.ArrayDeque<String>[] pendingLines =
            new java.util.ArrayDeque[MAX_SLOTS];
    private Session session;
    private final RpcSession[] rpcSlots = new RpcSession[MAX_SLOTS];
    private volatile boolean ttyShell;
    private AuthSession auth;
    private final java.util.ArrayDeque<String> pendingScheduled = new java.util.ArrayDeque<String>();
    private volatile boolean scheduledFlushRunning;
    private volatile boolean backgroundRun;
    private volatile boolean backgroundStartedRpc;
    private int scheduledAwaiting;
    private volatile int scheduledGen;
    public static volatile PiService CURRENT;
    private PrivServer privServer;

    /** 定时任务是否还有一轮在跑（含排队未发）。ScheduleReceiver 到点时据此跳过，不叠加。 */
    public static boolean isScheduledBusy() {
        PiService s = CURRENT;
        if (s == null) return false;
        synchronized (s.pendingScheduled) {
            return s.backgroundRun || s.scheduledAwaiting > 0
                    || !s.pendingScheduled.isEmpty() || s.scheduledFlushRunning;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        CURRENT = this;
        for (int i = 0; i < pendingLines.length; i++) pendingLines[i] = new java.util.ArrayDeque<String>();
        createChannel();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ScheduleReceiver.ACTION_RUN.equals(intent.getAction())) {
            try { startForeground(NOTIF_ID, buildNotification("定时任务正在启动…")); } catch (Throwable ignored) { }
            String prompt = intent.getStringExtra("prompt");
            if (prompt != null && prompt.trim().length() > 0) {
                synchronized (pendingScheduled) {
                    pendingScheduled.add(prompt);
                }
                backgroundRun = true;
                synchronized (lock) { backgroundStartedRpc = (rpcSlots[0] == null); }
                stopAuthSession();
                startRpc();
            }
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        Session s;
        AuthSession a;
        synchronized (lock) {
            s = session;
            session = null;
            a = auth;
            auth = null;
        }
        if (s != null) s.close();
        if (a != null) a.close();
        closeRpcSlots(takeAllRpc(), 1500);
        PrivServer ps = privServer;
        privServer = null;
        if (ps != null) try { ps.stop(); } catch (Throwable ignored) { }
        if (CURRENT == this) CURRENT = null;
        super.onDestroy();
    }

    public void setListener(Listener l) {
        listener = l;
        if (l != null) backgroundRun = false;
        Session s;
        RpcSession[] rs;
        AuthSession a;
        synchronized (lock) {
            s = session;
            rs = rpcSlots.clone();
            a = auth;
        }
        if (s != null) s.setListener(l);
        for (RpcSession r : rs) {
            if (r != null) r.setListener(l);
        }
        if (a != null) a.setListener(l);
        if (l != null) {
            // Replay lines that arrived while the Activity was gone (rotation,
            // WebView restart). Without this a turn resumed with missing text.
            synchronized (pendingLock) {
                for (int i = 0; i < pendingLines.length; i++) {
                    java.util.ArrayDeque<String> q = pendingLines[i];
                    while (q != null && !q.isEmpty()) {
                        String line = q.poll();
                        try {
                            l.onRpcLine(i, Base64.encodeToString(line.getBytes("UTF-8"), Base64.NO_WRAP));
                        } catch (Throwable ignored) {
                        }
                    }
                }
            }
        }
    }

    public void ensureStarted(int cols, int rows) {
        ttyShell = false;
        cols = clampCols(cols);
        rows = clampRows(rows);
        stopAuthSession();
        // Opening the terminal must not kill running chat slots.
        Session s;
        synchronized (lock) {
            s = session;
            if (s != null && s.isShell()) {
                Session old = s;
                session = null;
                old.close();
                old.join(1500);
                s = null;
            }
            if (s == null) {
                try {
                    startForeground(NOTIF_ID, buildNotification("Pi 终端正在启动…"));
                } catch (Throwable ignored) {
                }
                s = new Session(cols, rows, listener);
                session = s;
                s.start();
                return;
            }
        }
        s.attach(listener);
        s.resize(cols, rows);
    }

    public void startShell(int cols, int rows) {
        ttyShell = true;
        cols = clampCols(cols);
        rows = clampRows(rows);
        stopAuthSession();
        Session old;
        synchronized (lock) {
            old = session;
            session = null;
        }
        if (old != null) { old.close(); old.join(1500); }
        try {
            startForeground(NOTIF_ID, buildNotification("Shell 正在启动…"));
        } catch (Throwable ignored) { }
        synchronized (lock) {
            session = new Session(cols, rows, listener, true);
            session.start();
        }
    }

    public void restart(int cols, int rows) {
        cols = clampCols(cols);
        rows = clampRows(rows);
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 正在重启…"));
        } catch (Throwable ignored) {
        }
        Session old = null;
        synchronized (lock) {
            if (session != null) {
                old = session;
                session = null;
            }
        }
        if (old != null) {
            old.close();
            old.join(2500);
        }
        synchronized (lock) {
            if (session == null) {
                session = new Session(cols, rows, listener, ttyShell);
                session.start();
            } else {
                session.attach(listener);
                session.resize(cols, rows);
            }
        }
    }

    public void write(byte[] data) {
        Session s;
        synchronized (lock) {
            s = session;
        }
        if (s != null) s.write(data);
    }

    public void resize(int cols, int rows) {
        cols = clampCols(cols);
        rows = clampRows(rows);
        Session s;
        synchronized (lock) {
            s = session;
        }
        if (s != null) s.resize(cols, rows);
    }

    public void wake() {
        Session s;
        synchronized (lock) {
            s = session;
        }
        if (s != null) s.winch();
    }

    public void startRpc() {
        startRpcInternal(0, false);
    }

    /** Restart every slot that is currently running (settings changes apply to all). */
    public void restartRpc() {
        boolean any = false;
        for (int i = 0; i < MAX_SLOTS; i++) {
            boolean alive;
            synchronized (lock) {
                alive = rpcSlots[i] != null;
            }
            if (alive) {
                any = true;
                startRpcInternal(i, true);
            }
        }
        if (!any) startRpcInternal(0, true);
    }

    /** Start (or reconnect to) one parallel chat slot. Slots 1..3 are independent processes. */
    public void startRpcSlot(int slot) {
        if (slot < 0 || slot >= MAX_SLOTS) return;
        startRpcInternal(slot, false);
    }

    public void restartRpcSlot(int slot) {
        if (slot < 0 || slot >= MAX_SLOTS) return;
        startRpcInternal(slot, true);
    }

    private void startRpcInternal(int slot, boolean force) {
        if (slot < 0 || slot >= MAX_SLOTS) slot = 0;
        if (!force) {
            AuthSession a;
            synchronized (lock) {
                a = auth;
            }
            if (a != null) {
                Listener l = listener;
                if (l != null) l.onAuthState("running", "");
                return;
            }
            RpcSession existing;
            synchronized (lock) {
                existing = rpcSlots[slot];
            }
            if (existing != null && !(backgroundRun && listener == null)) {
                existing.setListener(listener);
                Listener l = listener;
                if (l != null) l.onRpcState(slot, "running", "");
                if (slot == 0) flushScheduled();
                return;
            }
        }
        stopAuthSession();
        try {
            startForeground(NOTIF_ID, buildNotification(slot == 0 ? "Pi 聊天正在启动…" : "Pi 并行会话正在启动…"));
        } catch (Throwable ignored) {
        }
        Session oldTty;
        RpcSession oldRpc;
        synchronized (lock) {
            // Only slot 0 shares the traditional TUI slot; starting parallel
            // chat 2/3 must not kick the terminal the user is reading.
            oldTty = (slot == 0) ? session : null;
            if (slot == 0) session = null;
            oldRpc = rpcSlots[slot];
            rpcSlots[slot] = null;
        }
        if (oldTty != null) {
            oldTty.close();
            oldTty.join(2500);
        }
        if (oldRpc != null) {
            oldRpc.close();
            oldRpc.join(1500);
        }
        synchronized (lock) {
            RpcSession nu = new RpcSession(slot, listener);
            rpcSlots[slot] = nu;
            if (backgroundRun && slot == 0) backgroundStartedRpc = true;
            nu.start();
        }
    }

    /** Stop every chat slot. */
    public void stopRpc() {
        closeRpcSlots(takeAllRpc(), 1500);
    }

    public void stopRpcSlot(int slot) {
        RpcSession r = null;
        if (slot >= 0 && slot < MAX_SLOTS) {
            synchronized (lock) {
                r = rpcSlots[slot];
                rpcSlots[slot] = null;
            }
        }
        if (r != null) {
            r.close();
            r.join(1500);
        }
    }

    public void rpcSend(String json) {
        rpcSendTo(0, json);
    }

    public void rpcSendTo(int slot, String json) {
        RpcSession r;
        synchronized (lock) {
            r = (slot >= 0 && slot < MAX_SLOTS) ? rpcSlots[slot] : null;
        }
        if (r != null) r.send(json);
    }

    private RpcSession[] takeAllRpc() {
        synchronized (lock) {
            return takeAllRpcLocked();
        }
    }

    private RpcSession[] takeAllRpcLocked() {
        RpcSession[] out = new RpcSession[MAX_SLOTS];
        for (int i = 0; i < MAX_SLOTS; i++) {
            out[i] = rpcSlots[i];
            rpcSlots[i] = null;
        }
        return out;
    }

    /** Caller must hold {@link #lock}. */
    private boolean rpcIdleLocked() {
        for (int i = 0; i < MAX_SLOTS; i++) {
            if (rpcSlots[i] != null) return false;
        }
        return true;
    }

    private static void closeRpcSlots(RpcSession[] slots, long ms) {
        if (slots == null) return;
        for (RpcSession r : slots) {
            if (r != null) {
                r.close();
                r.join(ms);
            }
        }
    }

    public void startOAuth(String provider) {
        if (provider == null || !provider.matches("[a-z0-9-]+")) {
            postAuthState("error", "无效的 provider: " + provider);
            return;
        }
        stopAuthSession();
        RpcSession[] oldRpcs;
        Session oldTty;
        synchronized (lock) {
            oldRpcs = takeAllRpcLocked();
            oldTty = session;
            session = null;
        }
        closeRpcSlots(oldRpcs, 1200);
        if (oldTty != null) {
            oldTty.close();
            oldTty.join(1200);
        }
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 正在登录…"));
        } catch (Throwable ignored) {
        }
        synchronized (lock) {
            auth = new AuthSession(provider, listener);
            auth.start();
        }
    }

    public void authInput(String text) {
        AuthSession a;
        synchronized (lock) {
            a = auth;
        }
        if (a != null) a.write(text == null ? "" : text);
    }

    public void authCancel() {
        stopAuthSession();
        postAuthState("cancelled", "");
    }

    public static void sendAuthInputStatic(String text) {
        PiService p = CURRENT;
        if (p != null) p.authInput(text);
    }

    private void stopAuthSession() {
        AuthSession a;
        synchronized (lock) {
            a = auth;
            auth = null;
        }
        if (a != null) {
            a.close();
            a.join(1200);
        }
    }

    private File ensureRuntime() throws IOException {
        synchronized (runtimeLock) {
            return RuntimeInstaller.install(this, this);
        }
    }

    private File workDir() {
        File home = new File(getFilesDir(), "home");
        File base = new File(home, "workspace");
        home.mkdirs();
        base.mkdirs();
        String rel = "";
        try {
            rel = getSharedPreferences("pi_project", MODE_PRIVATE).getString("path", "");
        } catch (Throwable ignored) {
        }
        try {
            File f = new File(base, rel == null ? "" : rel);
            String bp = base.getCanonicalPath();
            String fp = f.getCanonicalPath();
            if (fp.equals(bp) || fp.startsWith(bp + File.separator)) {
                if (f.isDirectory() || f.mkdirs()) return f;
            }
        } catch (Throwable ignored) {
        }
        return base;
    }

    private boolean pref(String key, boolean def) {
        try { return getSharedPreferences("pi_settings", MODE_PRIVATE).getBoolean(key, def); }
        catch (Throwable t) { return def; }
    }

    private String thinkDefault() {
        try { return getSharedPreferences("pi_settings", MODE_PRIVATE).getString("think_default", ""); }
        catch (Throwable t) { return ""; }
    }

    /**
     * Extensions ship as APK assets so they can be updated without repacking
     * the 120 MB runtime zip. Falls back to a runtime copy when one exists.
     */
    private File extensionAsset(String assetName, File usr, String fallbackRel) {
        File target = new File(getFilesDir(), "home/" + assetName);
        try {
            File parent = target.getParentFile();
            if (parent != null) parent.mkdirs();
            java.io.InputStream in = getAssets().open(assetName);
            FileOutputStream out = new FileOutputStream(target);
            try {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            } finally {
                try { in.close(); } catch (Throwable ignored) { }
                try { out.close(); } catch (Throwable ignored) { }
            }
            if (target.isFile() && target.length() > 0) return target;
        } catch (Throwable ignored) {
        }
        if (fallbackRel != null) {
            File fallback = new File(usr, fallbackRel);
            if (fallback.isFile()) return fallback;
        }
        return null;
    }

    private File permissionExtensionFile(File usr) {
        return extensionAsset("pi-permission.js", usr, "share/pi/pi-permission.js");
    }

    private File subagentExtensionFile(File usr) {
        return extensionAsset("pi-subagent.js", usr, null);
    }

    private File memoryExtensionFile(File usr) {
        return extensionAsset("pi-memory.js", usr, null);
    }

    /** ask_user：让模型把拿不准的问题抛回给用户（走 ctx.ui，手机上是确认面板）。 */
    private File askExtensionFile(File usr) {
        return extensionAsset("pi-ask.js", usr, null);
    }

    /** todo_write：多步任务的可视清单（照 Claude Code 的 TodoWrite 搬的）。 */
    private File todoExtensionFile(File usr) {
        return extensionAsset("pi-todo.js", usr, null);
    }

    /** enter_plan_mode / exit_plan_mode：动手前先把工具收成只读，方案要人批准。 */
    private File planExtensionFile(File usr) {
        return extensionAsset("pi-plan.js", usr, null);
    }

    /** webfetch：抓取公开 http(s) URL 的只读网页文本（OpenCode/Claude Code 对标）。 */
    private File webfetchExtensionFile(File usr) {
        return extensionAsset("pi-webfetch.js", usr, null);
    }

    /** privileged_exec：经 Shizuku 在沙箱外执行命令（root/shell 取决于 Shizuku）。 */
    private File privilegedExtensionFile(File usr) {
        return extensionAsset("pi-shizuku.js", usr, null);
    }

    /** web_search：免密钥联网搜索（DuckDuckGo + Bing 兜底），配合 webfetch 读正文。 */
    private File webSearchExtensionFile(File usr) {
        return extensionAsset("pi-websearch.js", usr, null);
    }

    private synchronized PrivServer privServer() {
        if (privServer == null) {
            privServer = new PrivServer(getApplicationContext());
            privServer.start();
        }
        return privServer;
    }

    /** 工作纪律：提示词约束 + 改前必读 + 重复调用/报错提示。 */
    private File disciplineExtensionFile(File usr) {
        return extensionAsset("pi-discipline.js", usr, null);
    }

    /** Local-first governance workflow: board, lanes, hard guards, Stop gate. */
    private File governanceExtensionFile(File usr) {
        return extensionAsset("pi-governance.js", usr, null);
    }

    /**
     * 内置技能：APK 里的 assets/skills/<id>/SKILL.md 在每次拉起 RPC 前播种到
     * ~/.pi/agent/skills/<id>/SKILL.md。目标已存在就不动（用户可在应用里改或删）；
     * 任何失败都静默忽略，不能影响 Pi 启动。
     */
    private void ensureBuiltinSkills() {
        try {
            String[] ids = getAssets().list("skills");
            if (ids == null || ids.length == 0) return;
            File base = new File(getFilesDir(), "home/.pi/agent/skills");
            for (String id : ids) {
                if (id == null || !id.matches("[a-z0-9-]{1,40}")) continue;
                File dir = new File(base, id);
                File md = new File(dir, "SKILL.md");
                if (md.isFile() && md.length() > 0) continue;
                InputStream in = null;
                try {
                    in = getAssets().open("skills/" + id + "/SKILL.md");
                    if (!dir.isDirectory() && !dir.mkdirs()) continue;
                    FileOutputStream out = new FileOutputStream(md);
                    try {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    } finally {
                        try { out.close(); } catch (Throwable ignored) { }
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (in != null) try { in.close(); } catch (Throwable ignored) { }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    /** The user may already have the pi-subagents package installed; loading
     *  our own copy then fails with a duplicate tool name and kills Pi. */
    private boolean installedSubagentPackage() {
        File f = new File(getFilesDir(), "home/.pi/agent/npm/node_modules/pi-subagents");
        return f.isDirectory();
    }

    private void addPiFlags(java.util.List<String> cmd) {
        // 内置的 grep / find / ls 默认不启用（pi 的默认只有 read/bash/edit/write）。
        // 打开后模型能直接搜内容/找文件/列目录，不用在 bash 里手拼命令 —— 弱模型
        // 最容易拼错引号/选项的地方。+name 是「在默认选择上追加」，不是替换。
        cmd.add("--tools");
        cmd.add("+grep,+find,+ls");
        boolean b = pref("tool_bash", true), r = pref("tool_read", true),
                e = pref("tool_edit", true), w = pref("tool_write", true);
        if (!(b && r && e && w)) {
            // --tools with bare names REPLACES the whole tool set and hides
            // extension/MCP tools (subagent, web_search, motus...). Remove only
            // the disabled built-ins instead.
            java.util.List<String> off = new java.util.ArrayList<String>();
            if (!b) off.add("bash");
            if (!r) off.add("read");
            if (!e) off.add("edit");
            if (!w) off.add("write");
            if (!off.isEmpty()) {
                cmd.add("--exclude-tools");
                cmd.add(joinComma(off));
            }
        }
        if (!pref("skills", true)) cmd.add("--no-skills");
        if (!pref("mcp", true)) cmd.add("--no-mcp");
        if (!pref("extensions", true)) cmd.add("--no-extensions");
        String th = thinkDefault();
        if ("off".equals(th) || "minimal".equals(th) || "low".equals(th) || "medium".equals(th) || "high".equals(th) || "xhigh".equals(th) || "max".equals(th)) {
            cmd.add("--thinking");
            cmd.add(th);
        }
        android.content.SharedPreferences ps = getSharedPreferences("pi_settings", MODE_PRIVATE);
        String dm = ps.getString("default_model", "");
        if (dm != null && dm.length() > 0 && dm.length() < 200) {
            String dp = ps.getString("default_provider", "");
            if (dp != null && dp.length() > 0 && dp.length() < 120) {
                cmd.add("--provider");
                cmd.add(dp);
            }
            cmd.add("--model");
            cmd.add(dm);
        }
    }

    private static String joinComma(java.util.List<String> xs) {
        StringBuilder b = new StringBuilder();
        for (String x : xs) { if (b.length() > 0) b.append(','); b.append(x); }
        return b.toString();
    }

    private String[] buildEnv(File usr) {
        File home = new File(getFilesDir(), "home");
        File work = workDir();
        File tmp = new File(getFilesDir(), "tmp");
        home.mkdirs();
        tmp.mkdirs();
        File bin = new File(usr, "bin");
        File lib = new File(usr, "lib");
        File bash = new File(bin, "bash");
        String tz = TimeZone.getDefault().getID();
        PrivServer ps = privServer();
        String privUrl = ps != null ? ps.getUrl() : "";
        String privToken = ps != null ? ps.token() : "";
        return new String[]{
                "HOME=" + home.getAbsolutePath(),
                "TMPDIR=" + tmp.getAbsolutePath(),
                "PWD=" + work.getAbsolutePath(),
                "PATH=" + bin.getAbsolutePath() + ":/system/bin:/system/xbin",
                "LD_LIBRARY_PATH=" + lib.getAbsolutePath(),
                "SHELL=" + bash.getAbsolutePath(),
                "TERM=xterm-256color",
                "COLORTERM=truecolor",
                "LANG=en_US.UTF-8",
                "LC_ALL=en_US.UTF-8",
                "TZ=" + tz,
                "OPENSSL_CONF=" + new File(usr, "etc/tls/openssl.cnf").getAbsolutePath(),
                "SSL_CERT_FILE=" + new File(usr, "etc/tls/cert.pem").getAbsolutePath(),
                "SSL_CERT_DIR=" + new File(usr, "etc/tls/certs").getAbsolutePath(),
                "OPENSSL_MODULES=" + new File(usr, "lib/ossl-modules").getAbsolutePath(),
                "PI_APPROVE_TOOLS=" + (!backgroundRun && pref("approve_tools", true) ? "1" : "0"),
                "PI_APPROVE_DENY=" + ((backgroundRun || pref("approve_deny", false)) ? "1" : "0"),
                "PI_APPROVE_BASH=" + (pref("approve_bash", true) ? "1" : "0"),
                "PI_APPROVE_EDIT=" + (pref("approve_edit", true) ? "1" : "0"),
                "PI_APPROVE_WRITE=" + (pref("approve_write", true) ? "1" : "0"),
                "PI_DENY_BASH=" + (pref("deny_bash", false) ? "1" : "0"),
                "PI_DENY_EDIT=" + (pref("deny_edit", false) ? "1" : "0"),
                "PI_DENY_WRITE=" + (pref("deny_write", false) ? "1" : "0"),
                "PI_DENY_READ=" + (pref("deny_read", false) ? "1" : "0"),
                "PI_SUBAGENT_MODE=" + (pref("subagent_mode", true) ? "1" : "0"),
                "PI_DESKTOP_CONTROL_DIR=" + new File(getFilesDir(), "control").getAbsolutePath(),
                "PI_PERMISSION_EXT=" + (permissionExtensionFile(usr) != null ? permissionExtensionFile(usr).getAbsolutePath() : ""),
                "GIT_CONFIG_SYSTEM=/dev/null",
                "GIT_CONFIG_NOSYSTEM=1",
                "PAGER=cat",
                "GIT_PAGER=cat",
                "NO_COLOR=1",
                "PYTHONHOME=" + usr.getAbsolutePath(),
                "PYTHONIOENCODING=utf-8",
                "PYTHONDONTWRITEBYTECODE=1",
                "TYPST_FONT_PATHS=" + File.separator + "system" + File.separator + "fonts",
                "GIT_EXEC_PATH=" + new File(usr, "libexec/git-core").getAbsolutePath(),
                "GIT_TEMPLATE_DIR=" + new File(usr, "share/git-core/templates").getAbsolutePath(),
                "ANDROID_ROOT=" + envOr("ANDROID_ROOT", "/system"),
                "ANDROID_DATA=" + envOr("ANDROID_DATA", "/data"),
                "PI_PRIV_URL=" + privUrl,
                "PI_PRIV_TOKEN=" + privToken
        };
    }

    @Override
    public void boot(String msg) {
        if (msg != null && msg.length() > 0) {
            Log.i(TAG, "boot: " + msg);
        }
        notifyText(msg);
        Listener l = listener;
        if (l != null) l.onBoot(msg);
    }

    private void postState(String state, String detail) {
        Listener l = listener;
        if (l != null) l.onState(state, detail);
        if ("running".equals(state)) {
            notifyText("Pi 正在运行");
        } else if ("exited".equals(state)) {
            notifyText("Pi 已停止");
        } else if ("error".equals(state)) {
            notifyText("Pi 启动失败");
        }
    }

    private void postOutput(byte[] data) {
        Listener l = listener;
        if (l != null) {
            l.onOutput(Base64.encodeToString(data, Base64.NO_WRAP));
        }
    }

    private static final java.util.regex.Pattern TOP_TYPE =
            java.util.regex.Pattern.compile("^\\s*\\{\\s*\"type\"\\s*:\\s*\"([^\"]+)\"");
    private static final java.util.regex.Pattern TOP_ID =
            java.util.regex.Pattern.compile("^\\s*\\{\\s*\"type\"\\s*:\\s*\"extension_ui_request\"\\s*,\\s*\"id\"\\s*:\\s*\"([^\"]*)\"");

    private static String jsonTopType(String line) {
        if (line == null) return null;
        java.util.regex.Matcher m = TOP_TYPE.matcher(line);
        return m.find() ? m.group(1) : null;
    }

    private static String jsonTopId(String line) {
        java.util.regex.Matcher m = TOP_ID.matcher(line);
        return m.find() ? m.group(1) : null;
    }

    // Per-slot bookkeeping for the notification wording: a turn that failed or
    // produced no text must not be announced as "已经生成回复".
    private final boolean[] turnHasText = new boolean[MAX_SLOTS];
    private final boolean[] turnHadError = new boolean[MAX_SLOTS];

    private static final String TR_TOOL_RESULT = "\"role\":\"toolResult\"";
    private static final String TR_CONTENT = "\"content\":[";
    private static final String TR_IMAGE_HEAD = "{\"type\":\"image\",\"data\":\"";

    /**
     * 恢复会话（get_messages 的响应）和工具结束时，Pi 会把 read 读到的图片原样带回：
     * base64 塞在 toolResult 的 image 块里。一个带十几张截图（PNG）的会话能到 20MB，
     * 这坨数据还要经 Base64 再编码一次、跨 evaluateJavascript 传到 WebView、在 JS 里
     * 逐字符解码再 JSON.parse —— 手机上主线程会卡住好几秒（内存紧张时更久）。
     * 而界面历史里的 toolResult 只显示文字，图片 data 从来没人用。所以在进 WebView 之前
     * 把 toolResult / tool_execution_* 里 image 块的 data 清空（文字和 mimeType 保留）。
     */
    private static String trimToolImages(String line) {
        if (line == null || line.length() < 131072) return line;
        boolean live = line.startsWith("{\"type\":\"tool_execution_");
        if (!live && line.indexOf(TR_TOOL_RESULT) < 0) return line;
        java.util.ArrayList<int[]> cuts = null;
        if (live) {
            cuts = imageDataRanges(line, 0, line.length(), null);
        } else {
            int from = 0;
            while (true) {
                int role = line.indexOf(TR_TOOL_RESULT, from);
                if (role < 0) break;
                int c = line.indexOf(TR_CONTENT, role);
                if (c < 0) break;
                int nextRole = line.indexOf("\"role\":", role + TR_TOOL_RESULT.length());
                if (nextRole >= 0 && nextRole < c) { from = nextRole; continue; }
                int arrStart = c + TR_CONTENT.length() - 1;
                int arrEnd = jsonBracketEnd(line, arrStart);
                if (arrEnd < 0) break;
                cuts = imageDataRanges(line, arrStart, arrEnd, cuts);
                from = arrEnd + 1;
            }
        }
        if (cuts == null || cuts.isEmpty()) return line;
        StringBuilder sb = new StringBuilder(line.length());
        int at = 0;
        for (int i = 0; i < cuts.size(); i++) {
            int s = cuts.get(i)[0], e = cuts.get(i)[1];
            if (s < at) continue;
            sb.append(line, at, s);
            at = e;
        }
        sb.append(line, at, line.length());
        return sb.toString();
    }

    private static java.util.ArrayList<int[]> imageDataRanges(String line, int from, int to, java.util.ArrayList<int[]> cuts) {
        int p = from;
        while (p < to) {
            int img = line.indexOf(TR_IMAGE_HEAD, p);
            if (img < 0 || img >= to) break;
            int ds = img + TR_IMAGE_HEAD.length();
            int de = line.indexOf('"', ds);
            if (de < 0 || de > to) break;
            if (de > ds) {
                if (cuts == null) cuts = new java.util.ArrayList<int[]>();
                cuts.add(new int[]{ds, de});
            }
            p = de + 1;
        }
        return cuts;
    }

    /** line[start] == '['，返回与之配对的 ']' 下标；字符串内的括号不算。 */
    private static int jsonBracketEnd(String s, int start) {
        int depth = 0;
        boolean inStr = false, esc = false;
        for (int i = start, n = s.length(); i < n; i++) {
            char ch = s.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (ch == '\\') esc = true;
                else if (ch == '"') inStr = false;
            } else if (ch == '"') {
                inStr = true;
            } else if (ch == '[' || ch == '{') {
                depth++;
            } else if (ch == ']' || ch == '}') {
                depth--;
                if (depth == 0) return i;
            }
        }
        return -1;
    }

    private void postRpcLine(int slot, String line) {
        line = trimToolImages(line);
        String type = jsonTopType(line);
        String extId = "extension_ui_request".equals(type) ? jsonTopId(line) : null;
        if (slot >= 0 && slot < MAX_SLOTS) {
            if ("agent_start".equals(type)) {
                turnHasText[slot] = false;
                turnHadError[slot] = false;
            } else if ("text_delta".equals(type) || "message_end".equals(type)) {
                // message_end of an assistant reply carries the final text; a
                // text_delta is proof enough that the model answered.
                if (line.indexOf("\"text\"") >= 0 && line.indexOf("\"text\":\"\"") < 0) turnHasText[slot] = true;
            } else if ("auto_retry_end".equals(type)) {
                if (line.indexOf("\"success\":false") >= 0) turnHadError[slot] = true;
            }
        }
        // The WebView is frozen once the app is in the background, so a reply
        // notification posted from JS never arrives. Emit exactly one native
        // notification per settled turn instead.
        if ("agent_settled".equals(type)) {
            boolean aborted = line.indexOf("\"aborted\":true") >= 0;
            boolean hadError = slot >= 0 && slot < MAX_SLOTS && turnHadError[slot];
            boolean hadText = slot >= 0 && slot < MAX_SLOTS && turnHasText[slot];
            if (aborted) notifyText("Pi 已停止");
            else if (hadError) notifyText("本轮出错");
            else notifyText("Pi 已就绪");
            if (!appForeground) notifyReplyDone(slot, aborted, hadText && !hadError);
            if (slot >= 0 && slot < MAX_SLOTS) {
                turnHasText[slot] = false;
                turnHadError[slot] = false;
            }
        }
        // Nobody can see a confirmation when the UI is gone or a scheduled run is headless:
        // cancel it at once instead of letting the tool call sit for 120 s.
        if ("extension_ui_request".equals(type) && (listener == null || (backgroundRun && slot == 0))) {
            if (extId != null) {
                rpcSendTo(slot, "{\"type\":\"extension_ui_response\",\"id\":" + quoteJson(extId) + ",\"cancelled\":true}");
            }
        }
        if (backgroundRun && slot == 0 && "agent_start".equals(type)) {
            scheduledGen++;
        }
        if (backgroundRun && slot == 0 && "agent_settled".equals(type)) {
            boolean done;
            synchronized (pendingScheduled) {
                if (scheduledAwaiting > 0) scheduledAwaiting--;
                done = scheduledAwaiting <= 0 && pendingScheduled.isEmpty() && !scheduledFlushRunning;
            }
            if (done) scheduleScheduledStop();
        }
        Listener l = listener;
        if (l != null) {
            try {
                l.onRpcLine(slot, Base64.encodeToString(line.getBytes("UTF-8"), Base64.NO_WRAP));
            } catch (Throwable ignored) {
            }
        } else if (line.length() < 200000) {
            synchronized (pendingLock) {
                java.util.ArrayDeque<String> q = pendingLines[slot];
                if (q == null) q = pendingLines[slot] = new java.util.ArrayDeque<String>();
                q.addLast(line);
                while (q.size() > 240) q.pollFirst();
            }
        }
    }

    private void scheduleScheduledStop() {
        final int gen = scheduledGen;
        new Thread(new Runnable() { @Override public void run() {
            try { Thread.sleep(10000); } catch (InterruptedException ignored) { }
            if (gen != scheduledGen || !backgroundRun) return;
            synchronized (pendingScheduled) {
                if (scheduledAwaiting > 0 || !pendingScheduled.isEmpty() || scheduledFlushRunning) return;
            }
            stopScheduledRunNow();
        }}, "pi-scheduled-grace").start();
    }

    private void stopScheduledRunNow() {
        if (!backgroundRun) return;
        backgroundRun = false;
        final boolean own = backgroundStartedRpc;
        backgroundStartedRpc = false;
        new Thread(new Runnable() { @Override public void run() {
            try { Thread.sleep(300); } catch (InterruptedException ignored) { }
            if (own) {
                stopRpcSlot(0);
                Session s;
                AuthSession a;
                synchronized (lock) { s = session; a = auth; }
                if (s == null && a == null) {
                    try { stopForeground(true); } catch (Throwable ignored) { }
                    stopSelf();
                }
            }
        }}, "pi-scheduled-stop").start();
    }

    private void notifyReplyDone(int slot, boolean aborted, boolean produced) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(
                        "pi_done", "Pi 回复完成", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Pi 完成一次回复时提醒");
                nm.createNotificationChannel(ch);
            }
            Intent i = new Intent(this, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (android.os.Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, 9000 + slot, i, flags);
            Notification.Builder b = android.os.Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, "pi_done")
                    : new Notification.Builder(this);
            b.setSmallIcon(android.R.drawable.stat_notify_chat)
                    .setContentTitle(produced ? "Pi 回复完成" : "Pi 本轮结束")
                    .setContentText("会话 " + (slot + 1) + (aborted ? " 已停止"
                            : (produced ? " 已经生成回复" : " 没有返回内容，请打开查看")))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(9000 + slot, b.build());
        } catch (Throwable ignored) {
        }
    }

    private static final java.util.concurrent.ExecutorService RPC_LOG =
            new java.util.concurrent.ThreadPoolExecutor(
                    1, 1, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
                    new java.util.concurrent.ArrayBlockingQueue<Runnable>(512),
                    new java.util.concurrent.ThreadFactory() {
                        @Override public Thread newThread(Runnable r) {
                            Thread t = new Thread(r, "pi-rpc-log");
                            t.setDaemon(true);
                            return t;
                        }
                    },
                    new java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy());

    private void postRpcLog(final int slot, final String line) {
        // Never block the RPC reader on disk I/O; keep the log out of HOME so
        // the agent cannot read or grow it unboundedly.
        try {
            RPC_LOG.execute(new Runnable() {
                @Override public void run() {
                    try {
                        File dir = new File(getFilesDir(), "logs");
                        if (!dir.isDirectory()) dir.mkdirs();
                        File f = new File(dir, "pi-rpc.log");
                        if (f.length() > 512L * 1024L) f.delete();
                        FileOutputStream out = new FileOutputStream(f, true);
                        try {
                            out.write((new java.text.SimpleDateFormat("MM-dd HH:mm:ss")
                                    .format(new java.util.Date()) + " " + line + "\n").getBytes("UTF-8"));
                        } finally {
                            out.close();
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        } catch (Throwable ignored) {
        }
        Listener l = listener;
        if (l != null) l.onRpcLog(slot, line);
    }

    private void postRpcBoot(int slot, String msg) {
        if (msg != null && msg.length() > 0) {
            Log.i(TAG, "rpc boot[" + slot + "]: " + msg);
        }
        Listener l = listener;
        if (l != null) l.onRpcBoot(slot, msg);
    }

    private void postAuthLine(String text) {
        Listener l = listener;
        if (l != null && text != null && text.length() > 0) {
            l.onAuthLine(text);
        }
    }

    private void postAuthState(String state, String detail) {
        Listener l = listener;
        if (l != null) l.onAuthState(state, detail);
        if ("running".equals(state)) {
            notifyText("Pi 正在登录…");
        } else if ("success".equals(state)) {
            notifyText("登录成功");
        } else if ("error".equals(state)) {
            notifyText("登录失败");
        }
    }

    private static String stripAnsi(String s) {
        if (s == null) return "";
        s = s.replaceAll("\u001B\\][^\u0007]*\u0007", "");
        s = s.replaceAll("\u001B\\[[0-9;?]*[ -/]*[@-~]", "");
        s = s.replaceAll("\u001B[()][A-Za-z0-9]", "");
        s = s.replace("\r", "");
        return s;
    }

    private void postRpcState(int slot, String state, String detail) {
        Listener l = listener;
        if (l != null) l.onRpcState(slot, state, detail);
        if ("running".equals(state)) {
            notifyText(slot == 0 ? "Pi 聊天中" : "Pi 并行会话 " + (slot + 1) + " 已就绪");
            if (slot == 0) flushScheduled();
        } else if ("exited".equals(state)) {
            if (slot == 0) backgroundRun = false;
            notifyText(slot == 0 ? "Pi 聊天已停止" : "Pi 并行会话 " + (slot + 1) + " 已停止");
        } else if ("error".equals(state)) {
            if (slot == 0) backgroundRun = false;
            notifyText(slot == 0 ? "Pi 聊天启动失败" : "Pi 并行会话 " + (slot + 1) + " 启动失败");
        }
    }

    private void flushScheduled() {
        synchronized (pendingScheduled) {
            if (pendingScheduled.isEmpty() || scheduledFlushRunning) return;
            scheduledFlushRunning = true;
        }
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Thread.sleep(1800);
                    while (true) {
                        String prompt;
                        synchronized (pendingScheduled) {
                            prompt = pendingScheduled.poll();
                            if (prompt == null) break;
                        }
                        synchronized (pendingScheduled) { scheduledAwaiting++; scheduledGen++; }
                        rpcSend("{\"type\":\"prompt\",\"message\":" + quoteJson(prompt) + "}");
                        Thread.sleep(400);
                    }
                } catch (Throwable ignored) {
                } finally {
                    scheduledFlushRunning = false;
                }
            }
        }, "pi-scheduled").start();
    }

    private static String quoteJson(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        return b.append("\"").toString();
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Pi 终端", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification(String text) {
        Intent i = new Intent(this, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setContentTitle("Pi")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    public void setWorkStatus(final String text) {
        if (text == null || text.trim().isEmpty()) return;
        notifyText(text.trim());
    }

    private void notifyText(String text) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.notify(NOTIF_ID, buildNotification(text));
        } catch (Throwable t) {
            Log.w(TAG, "notify failed", t);
        }
    }

    private final class Session implements Runnable {
        private final int cols;
        private final int rows;
        private volatile Listener listener;
        private volatile boolean closed;
        private volatile boolean failed;
        private volatile boolean running;
        private volatile boolean sawOutput;
        private volatile int pid = -1;
        private volatile int masterFd = -1;
        private final Object ioLock = new Object();
        private volatile ParcelFileDescriptor pfd;
        private volatile FileInputStream in;
        private volatile FileOutputStream out;
        private Thread thread;

        // 最近输出，供界面重建时回放
        private final ByteArrayOutputStream history = new ByteArrayOutputStream();
        private static final int HISTORY_MAX = 256 * 1024;

        private final boolean shell;

        Session(int cols, int rows, Listener l) {
            this(cols, rows, l, false);
        }

        Session(int cols, int rows, Listener l, boolean shell) {
            this.cols = cols;
            this.rows = rows;
            this.listener = l;
            this.shell = shell;
        }

        void setListener(Listener l) {
            listener = l;
        }

        boolean isShell() {
            return shell;
        }

        void attach(Listener l) {
            listener = l;
            byte[] h;
            synchronized (history) {
                h = history.toByteArray();
            }
            if (l != null && h.length > 0) {
                l.onOutput(Base64.encodeToString(h, Base64.NO_WRAP));
            }
        }

        void start() {
            thread = new Thread(this, "pi-session");
            thread.start();
        }

        @Override
        public void run() {
            try {
                boot("正在准备本地运行时…");
                Log.i(TAG, "session start");
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            Thread.sleep(12000);
                        } catch (InterruptedException ignored) {
                        }
                        if (!running && !closed) {
                            boot("仍在启动…（已等待 12 秒，首次展开运行时会比较慢）");
                        }
                    }
                }, "pi-watchdog").start();

                File usr = ensureRuntime();
                if (closed) return;
                ensureBuiltinSkills();
                boot(shell ? "本地运行时已就绪，正在启动 Shell…" : "本地运行时已就绪，正在启动 Pi…");
                Log.i(TAG, "runtime ready at " + usr);

                File work = workDir();
                File node = new File(usr, "bin/node");
                File cli = new File(usr,
                        "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");

                if (!node.isFile()) throw new IOException("缺少 node: " + node);
                if (!cli.isFile()) throw new IOException("缺少 pi: " + cli);

                File approveExt = permissionExtensionFile(usr);
                java.util.List<String> tuiCmd = new java.util.ArrayList<String>();
                if (shell) {
                    tuiCmd.add(new File(usr, "bin/bash").getAbsolutePath());
                    tuiCmd.add("-l");
                } else {
                    tuiCmd.add(node.getAbsolutePath());
                    tuiCmd.add(cli.getAbsolutePath());
                    // Explicit extensions still load with --no-extensions. The
                    // default isolation keeps third-party packages from
                    // colliding with our sub-agent tool.
                    if (pref("ext_isolation", true)) tuiCmd.add("--no-extensions");
                    if (approveExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(approveExt.getAbsolutePath());
                    }
                    File memExt = memoryExtensionFile(usr);
                    if (memExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(memExt.getAbsolutePath());
                    }
                    File discExt = disciplineExtensionFile(usr);
                    if (discExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(discExt.getAbsolutePath());
                    }
                    File govExt = governanceExtensionFile(usr);
                    if (govExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(govExt.getAbsolutePath());
                    }
                    File askExt = askExtensionFile(usr);
                    if (askExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(askExt.getAbsolutePath());
                    }
                    File todoExt = todoExtensionFile(usr);
                    if (todoExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(todoExt.getAbsolutePath());
                    }
                    File planExt = planExtensionFile(usr);
                    if (planExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(planExt.getAbsolutePath());
                    }
                    File webExt = webfetchExtensionFile(usr);
                    if (webExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(webExt.getAbsolutePath());
                    }
                    File privExt = privilegedExtensionFile(usr);
                    if (privExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(privExt.getAbsolutePath());
                    }
                    File searchExt = webSearchExtensionFile(usr);
                    if (searchExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(searchExt.getAbsolutePath());
                    }
                    File subExt = (pref("subagent_mode", true)
                            && (pref("ext_isolation", true) || !installedSubagentPackage()))
                            ? subagentExtensionFile(usr) : null;
                    if (subExt != null) {
                        tuiCmd.add("--extension");
                        tuiCmd.add(subExt.getAbsolutePath());
                    }
                    addPiFlags(tuiCmd);
                }
                String[] argv = tuiCmd.toArray(new String[0]);
                String[] env = buildEnv(usr);

                if (closed) return;
                int[] pidOut = new int[1];
                Log.i(TAG, "forkpty cwd=" + work.getAbsolutePath() + " node=" + node.getAbsolutePath());
                int fd = Pty.start(work.getAbsolutePath(), argv, env, this.cols, this.rows, pidOut);
                if (fd < 0) throw new IOException("forkpty 失败");
                pid = pidOut[0];
                masterFd = fd;
                Log.i(TAG, "pty started fd=" + fd + " pid=" + pid);

                pfd = ParcelFileDescriptor.adoptFd(fd);
                in = new FileInputStream(pfd.getFileDescriptor());
                out = new FileOutputStream(pfd.getFileDescriptor());

                boot("Pi 进程已启动，等待输出…");

                byte[] buf = new byte[16384];
                ByteArrayOutputStream acc = new ByteArrayOutputStream(16384);
                FileInputStream input = in;
                while (!closed) {
                    int n;
                    try {
                        n = input.read(buf);
                    } catch (IOException e) {
                        break;
                    }
                    if (n <= 0) break;

                    acc.reset();
                    acc.write(buf, 0, n);
                    try {
                        Thread.sleep(6);
                    } catch (InterruptedException ignored) {
                    }
                    try {
                        while (!closed && acc.size() < 131072 && input.available() > 0) {
                            int m = input.read(buf);
                            if (m <= 0) break;
                            acc.write(buf, 0, m);
                        }
                    } catch (IOException ignored) {
                    }
                    emit(acc.toByteArray());
                }
            } catch (Throwable t) {
                Log.e(TAG, "session failed", t);
                failed = true;
                postState("error", stackTrace(t));
            }

            int code = -1;
            if (pid > 0) {
                try {
                    code = Pty.waitFor(pid);
                } catch (Throwable ignored) {
                }
            }
            if (!closed && !failed) {
                postState("exited", String.valueOf(code));
            }
            boolean last;
            synchronized (lock) {
                if (session == this) session = null;
                // A finished TUI/terminal must not take the parallel chat slots
                // down with it.
                last = rpcIdleLocked() && session == null && auth == null;
            }
            if (!closed && last) {
                try {
                    stopForeground(true);
                } catch (Throwable ignored) {
                }
                stopSelf();
            }
            cleanup();
        }

        private void emit(byte[] data) {
            if (!sawOutput) {
                sawOutput = true;
                running = true;
                Log.i(TAG, "first output " + data.length + " bytes");
                postState("running", "");
            }
            synchronized (history) {
                history.write(data, 0, data.length);
                if (history.size() > HISTORY_MAX) {
                    byte[] all = history.toByteArray();
                    history.reset();
                    history.write(all, all.length - HISTORY_MAX, HISTORY_MAX);
                }
            }
            postOutput(data);
        }

        void write(byte[] data) {
            FileOutputStream o;
            synchronized (ioLock) {
                o = out;
            }
            if (o == null) return;
            try {
                o.write(data);
                o.flush();
            } catch (IOException ignored) {
            }
        }

        void resize(int cols, int rows) {
            int fd = masterFd;
            if (fd >= 0) {
                try {
                    Pty.resize(fd, cols, rows);
                } catch (Throwable ignored) {
                }
            }
        }

        void winch() {
            int p = pid;
            if (p > 0) {
                try {
                    Pty.winch(p);
                } catch (Throwable ignored) {
                }
            }
        }

        void close() {
            closed = true;
            int p = pid;
            if (p > 0) {
                // pty.c puts the child in its own session, so -pid reaches the
                // whole shell/node tree instead of leaving orphans.
                try { android.os.Process.sendSignal(-p, 1); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(-p, 15); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(p, 1); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(p, 15); } catch (Throwable ignored) { }
            }
            closeIo();
        }

        void join(long ms) {
            Thread t = thread;
            if (t != null) {
                try {
                    t.join(ms);
                } catch (InterruptedException ignored) {
                }
                if (t.isAlive()) {
                    int p = pid;
                    if (p > 0) {
                        try { android.os.Process.sendSignal(-p, 9); } catch (Throwable ignored) { }
                        try { android.os.Process.sendSignal(p, 9); } catch (Throwable ignored) { }
                    }
                    try { t.join(600); } catch (InterruptedException ignored) { }
                }
            }
        }

        private void closeIo() {
            masterFd = -1;
            synchronized (ioLock) {
                FileOutputStream o = out;
                out = null;
                if (o != null) {
                    try { o.close(); } catch (Throwable ignored) { }
                }
                FileInputStream i = in;
                in = null;
                if (i != null) {
                    try { i.close(); } catch (Throwable ignored) { }
                }
                ParcelFileDescriptor p = pfd;
                pfd = null;
                if (p != null) {
                    try { p.close(); } catch (Throwable ignored) { }
                }
            }
        }

        private void cleanup() {
            closeIo();
            masterFd = -1;
        }
    }

    private final class RpcSession implements Runnable {
        private final int slot;
        private volatile Listener listener;
        private volatile boolean closed;
        private volatile Process process;
        private volatile OutputStream stdin;
        private final Object ioLock = new Object();
        private Thread thread;

        RpcSession(int slot, Listener l) {
            this.slot = slot;
            listener = l;
        }

        void setListener(Listener l) {
            listener = l;
        }

        void start() {
            thread = new Thread(this, "pi-rpc-" + slot);
            thread.start();
        }

        @Override
        public void run() {
            try {
                postRpcBoot(slot, slot == 0 ? "正在启动 Pi 聊天…" : "正在启动并行会话 " + (slot + 1) + "…");
                Log.i(TAG, "rpc start slot=" + slot);
                File usr = ensureRuntime();
                if (closed) return;
                // 聊天走 RPC 模式，这条路径以前没有播种内置技能：干净安装后
                // ~/.pi/agent/skills 是空的，界面上一个技能都没有。TUI 路径有，
                // 这里补上，两条拉起路径行为一致。
                ensureBuiltinSkills();
                File work = workDir();
                File node = new File(usr, "bin/node");
                File cli = new File(usr,
                        "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
                if (!node.isFile()) throw new IOException("缺少 node: " + node);
                if (!cli.isFile()) throw new IOException("缺少 pi: " + cli);

                File chatSessions = new File(getFilesDir(), "home/.pi/chat-sessions");
                chatSessions.mkdirs();
                // Slot 0 keeps the historical session directory so single-session users
                // continue exactly where they left off. Extra slots get their own dir,
                // so "--continue" never resumes another slot's conversation.
                File sessionDir = chatSessions;
                if (slot > 0) {
                    sessionDir = new File(chatSessions, "parallel-" + slot);
                    sessionDir.mkdirs();
                }
                java.util.List<String> rpcCmd = new java.util.ArrayList<String>();
                rpcCmd.add(node.getAbsolutePath());
                rpcCmd.add(cli.getAbsolutePath());
                rpcCmd.add("--mode");
                rpcCmd.add("rpc");
                rpcCmd.add("--continue");
                rpcCmd.add("--session-dir");
                rpcCmd.add(sessionDir.getAbsolutePath());
                File approveExt = permissionExtensionFile(usr);
                if (pref("ext_isolation", true)) rpcCmd.add("--no-extensions");
                if (approveExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(approveExt.getAbsolutePath());
                }
                File memExt = memoryExtensionFile(usr);
                if (memExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(memExt.getAbsolutePath());
                }
                File discExt = disciplineExtensionFile(usr);
                if (discExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(discExt.getAbsolutePath());
                }
                File govExt = governanceExtensionFile(usr);
                if (govExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(govExt.getAbsolutePath());
                }
                File askExt = askExtensionFile(usr);
                if (askExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(askExt.getAbsolutePath());
                }
                File todoExt = todoExtensionFile(usr);
                if (todoExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(todoExt.getAbsolutePath());
                }
                File planExt = planExtensionFile(usr);
                if (planExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(planExt.getAbsolutePath());
                }
                File webExt = webfetchExtensionFile(usr);
                if (webExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(webExt.getAbsolutePath());
                }
                File privExt = privilegedExtensionFile(usr);
                if (privExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(privExt.getAbsolutePath());
                }
                File searchExt = webSearchExtensionFile(usr);
                if (searchExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(searchExt.getAbsolutePath());
                }
                File subExt = (pref("subagent_mode", true)
                        && (pref("ext_isolation", true) || !installedSubagentPackage()))
                        ? subagentExtensionFile(usr) : null;
                if (subExt != null) {
                    rpcCmd.add("--extension");
                    rpcCmd.add(subExt.getAbsolutePath());
                }
                addPiFlags(rpcCmd);
                ProcessBuilder pb = new ProcessBuilder(rpcCmd);
                pb.directory(work);
                pb.environment().clear();
                for (String e : buildEnv(usr)) {
                    int i = e.indexOf('=');
                    if (i > 0) {
                        pb.environment().put(e.substring(0, i), e.substring(i + 1));
                    }
                }
                pb.redirectErrorStream(false);

                if (closed) return;
                Process p = pb.start();
                process = p;
                stdin = p.getOutputStream();
                Log.i(TAG, "rpc process started pid=" + pidOf(p));

                final InputStream err = p.getErrorStream();
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            BufferedReader r = new BufferedReader(new InputStreamReader(err, "UTF-8"));
                            String line;
                            while (!closed && (line = r.readLine()) != null) {
                                postRpcLog(slot, line);
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                }, "pi-rpc-err-" + slot).start();

                postRpcState(slot, "running", "");
                BufferedReader reader = new BufferedReader(new InputStreamReader(p.getInputStream(), "UTF-8"));
                String line;
                while (!closed && (line = reader.readLine()) != null) {
                    postRpcLine(slot, line);
                }

                int code = -1;
                try {
                    code = p.waitFor();
                } catch (InterruptedException ignored) {
                }
                if (!closed) {
                    postRpcState(slot, "exited", String.valueOf(code));
                }
            } catch (Throwable t) {
                Log.e(TAG, "rpc failed slot=" + slot, t);
                if (!closed) {
                    postRpcState(slot, "error", stackTrace(t));
                }
            } finally {
                boolean last;
                synchronized (lock) {
                    if (rpcSlots[slot] == this) rpcSlots[slot] = null;
                    last = rpcIdleLocked() && session == null && auth == null;
                }
                if (!closed && last) {
                    try {
                        stopForeground(true);
                    } catch (Throwable ignored) {
                    }
                    stopSelf();
                }
                closeQuietly();
            }
        }

        void send(String json) {
            OutputStream o = stdin;
            if (o == null) return;
            try {
                synchronized (ioLock) {
                    o.write((json + "\n").getBytes("UTF-8"));
                    o.flush();
                }
            } catch (IOException ignored) {
            }
        }

        void close() {
            closed = true;
            closeQuietly();
        }

        void join(long ms) {
            Thread t = thread;
            if (t != null) {
                try {
                    t.join(ms);
                } catch (InterruptedException ignored) {
                }
            }
        }

        private void closeQuietly() {
            synchronized (ioLock) {
                OutputStream o = stdin;
                stdin = null;
                if (o != null) {
                    try { o.close(); } catch (Throwable ignored) { }
                }
            }
            Process p = process;
            if (p != null) {
                // ProcessBuilder does not create a process group, and Android's
                // Process has no descendants(): walk /proc to reap node's
                // bash/tool children before killing the node process itself.
                int rootPid = pidOf(p);
                final java.util.List<Integer> tree = new java.util.ArrayList<Integer>();
                if (rootPid > 0) collectChildPids(rootPid, tree, 0);
                for (int cp : tree) {
                    try { android.os.Process.sendSignal(cp, 15); } catch (Throwable ignored) { }
                }
                try { p.destroy(); } catch (Throwable ignored) { }
                new Thread(new Runnable() {
                    @Override public void run() {
                        try { Thread.sleep(500); } catch (InterruptedException ignored) { }
                        for (int cp : tree) {
                            try { android.os.Process.sendSignal(cp, 9); } catch (Throwable ignored) { }
                        }
                        try { p.destroyForcibly(); } catch (Throwable ignored) { }
                    }
                }, "pi-rpc-reap").start();
            }
        }

        private void collectChildPids(int pid, java.util.List<Integer> out, int depth) {
            if (pid <= 0 || depth > 8 || out.size() > 128) return;
            try {
                File f = new File("/proc/" + pid + "/task/" + pid + "/children");
                if (!f.isFile()) return;
                byte[] b = new byte[512];
                FileInputStream in = new FileInputStream(f);
                int n;
                try { n = in.read(b); } finally { in.close(); }
                if (n <= 0) return;
                String s = new String(b, 0, n, "UTF-8").trim();
                if (s.length() == 0) return;
                for (String tok : s.split("\\s+")) {
                    try {
                        int cp = Integer.parseInt(tok);
                        out.add(cp);
                        collectChildPids(cp, out, depth + 1);
                    } catch (Throwable ignored) {
                    }
                }
            } catch (Throwable ignored) {
            }
        }

        private int pidOf(Process p) {
            try {
                java.lang.reflect.Method m = Process.class.getMethod("pid");
                return ((Number) m.invoke(p)).intValue();
            } catch (Throwable ignored) {
                return -1;
            }
        }
    }

    private final class AuthSession implements Runnable {
        private final String provider;
        private volatile Listener listener;
        private volatile boolean closed;
        private volatile int pid = -1;
        private volatile int masterFd = -1;
        private volatile ParcelFileDescriptor pfd;
        private volatile FileInputStream in;
        private volatile FileOutputStream out;
        private final Object ioLock = new Object();
        private Thread thread;
        private final StringBuilder recent = new StringBuilder();

        AuthSession(String provider, Listener l) {
            this.provider = provider;
            this.listener = l;
        }

        void setListener(Listener l) {
            listener = l;
        }

        void start() {
            thread = new Thread(this, "pi-auth");
            thread.start();
        }

        @Override
        public void run() {
            try {
                boot("正在登录 " + provider + "…");
                File usr = ensureRuntime();
                if (closed) return;
                File work = workDir();
                File node = new File(usr, "bin/node");
                File cli = new File(usr,
                        "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
                if (!node.isFile()) throw new IOException("缺少 node: " + node);
                if (!cli.isFile()) throw new IOException("缺少 pi: " + cli);

                String[] argv = new String[]{
                        node.getAbsolutePath(), cli.getAbsolutePath(),
                        "auth", "login", provider, "--no-browser"
                };
                if (closed) return;
                int[] pidOut = new int[1];
                int fd = Pty.start(work.getAbsolutePath(), argv, buildEnv(usr), 200, 50, pidOut);
                if (fd < 0) throw new IOException("forkpty 失败");
                pid = pidOut[0];
                masterFd = fd;
                pfd = ParcelFileDescriptor.adoptFd(fd);
                in = new FileInputStream(pfd.getFileDescriptor());
                out = new FileOutputStream(pfd.getFileDescriptor());
                Log.i(TAG, "auth started provider=" + provider + " pid=" + pid);
                postAuthState("running", provider);

                byte[] buf = new byte[4096];
                while (!closed) {
                    int n;
                    try {
                        n = in.read(buf);
                    } catch (IOException e) {
                        break;
                    }
                    if (n <= 0) break;
                    String text = stripAnsi(new String(buf, 0, n, "UTF-8"));
                    if (text.length() > 0) {
                        synchronized (recent) {
                            recent.append(text);
                            if (recent.length() > 6000) {
                                recent.delete(0, recent.length() - 6000);
                            }
                        }
                        postAuthLine(text);
                    }
                }

                int code = -1;
                if (pid > 0) {
                    try {
                        code = Pty.waitFor(pid);
                    } catch (Throwable ignored) {
                    }
                }
                if (!closed) {
                    if (code == 0) {
                        postAuthState("success", provider);
                    } else {
                        String tail;
                        synchronized (recent) {
                            tail = recent.toString();
                        }
                        if (tail.length() > 2000) tail = tail.substring(tail.length() - 2000);
                        postAuthState("error", "登录进程退出（" + code + "）\n" + tail);
                    }
                }
            } catch (Throwable t) {
                Log.e(TAG, "auth failed", t);
                if (!closed) postAuthState("error", stackTrace(t));
            } finally {
                synchronized (lock) {
                    if (auth == this) auth = null;
                }
                if (!closed) {
                    try {
                        stopForeground(true);
                    } catch (Throwable ignored) {
                    }
                    stopSelf();
                }
                closeIo();
            }
        }

        void write(String text) {
            FileOutputStream o = out;
            if (o == null) return;
            try {
                synchronized (ioLock) {
                    o.write((text + "\r").getBytes("UTF-8"));
                    o.flush();
                }
            } catch (IOException ignored) {
            }
        }

        void close() {
            closed = true;
            int p = pid;
            if (p > 0) {
                // pty.c puts the child in its own session, so -pid reaches the
                // whole shell/node tree instead of leaving orphans.
                try { android.os.Process.sendSignal(-p, 1); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(-p, 15); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(p, 1); } catch (Throwable ignored) { }
                try { android.os.Process.sendSignal(p, 15); } catch (Throwable ignored) { }
            }
            closeIo();
        }

        void join(long ms) {
            Thread t = thread;
            if (t != null) {
                try {
                    t.join(ms);
                } catch (InterruptedException ignored) {
                }
                if (t.isAlive()) {
                    int p = pid;
                    if (p > 0) {
                        try { android.os.Process.sendSignal(-p, 9); } catch (Throwable ignored) { }
                        try { android.os.Process.sendSignal(p, 9); } catch (Throwable ignored) { }
                    }
                    try { t.join(600); } catch (InterruptedException ignored) { }
                }
            }
        }

        private void closeIo() {
            masterFd = -1;
            synchronized (ioLock) {
                if (out != null) {
                    try { out.close(); } catch (Throwable ignored) { }
                    out = null;
                }
                if (in != null) {
                    try { in.close(); } catch (Throwable ignored) { }
                    in = null;
                }
                if (pfd != null) {
                    try { pfd.close(); } catch (Throwable ignored) { }
                    pfd = null;
                }
            }
            masterFd = -1;
        }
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

    private static String stackTrace(Throwable t) {
        try {
            StringWriter sw = new StringWriter();
            t.printStackTrace(new PrintWriter(sw));
            String s = sw.toString();
            return s.length() > 2000 ? s.substring(0, 2000) : s;
        } catch (Throwable ignored) {
            return String.valueOf(t);
        }
    }

    private static String envOr(String name, String def) {
        String v = System.getenv(name);
        return v == null ? def : v;
    }
}