package dev.pidesktop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.util.Base64
import android.util.Log
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.io.PrintWriter
import java.io.StringWriter
import java.util.TimeZone

/**
 * 从 Java 迁来（2026-12）：行为不变。
 * Listener / LocalBinder / MAX_SLOTS / appForeground / CURRENT 保持
 * Java 侧可见形态（MainActivity.kt 与 WebBridge.java 都按原样调用）。
 */
class PiService : Service(), RuntimeInstaller.Progress {

    interface Listener {
        fun onOutput(b64: String)
        fun onBoot(msg: String)
        fun onState(state: String, detail: String)
        fun onRpcBoot(slot: Int, msg: String)
        fun onRpcLine(slot: Int, b64: String?)
        fun onRpcLog(slot: Int, line: String)
        fun onRpcState(slot: Int, state: String, detail: String)
        fun onAuthLine(text: String)
        fun onAuthState(state: String, detail: String)
    }

    inner class LocalBinder : Binder() {
        val service: PiService
            get() = this@PiService
    }

    private val binder: IBinder = LocalBinder()
    private val lock = Any()
    private val runtimeLock = Any()
    /**
     * 停进程是阻塞的（等进程退出，最多 1.5 秒）。以前它跑在 WebView 的 JS
     * 桥线程上，切会话/切槽时主线程被卡住，整屏就卡一下。所有 start/stop
     * 现在都排到这条单线程队列上，调用方立刻返回。
     */
    private val rpcOps: java.util.concurrent.ExecutorService =
        java.util.concurrent.Executors.newSingleThreadExecutor()
    @Volatile private var listener: Listener? = null
    private val pendingLock = Any()
    private val pendingLines = arrayOfNulls<java.util.ArrayDeque<String>>(MAX_SLOTS)
    private var session: Session? = null
    private val rpcSlots = arrayOfNulls<RpcSession>(MAX_SLOTS)
    @Volatile private var ttyShell = false
    private var auth: AuthSession? = null
    private val pendingScheduled = java.util.ArrayDeque<String>()
    @Volatile private var scheduledFlushRunning = false
    @Volatile private var backgroundRun = false
    /** 组件安装是否占着前台服务（决定要不要写通知、要不要 stopForeground）。 */
    @Volatile private var componentForeground = false
    @Volatile private var backgroundStartedRpc = false
    private var scheduledAwaiting = 0
    @Volatile private var scheduledGen = 0
    private var privServer: PrivServer? = null

    override fun onCreate() {
        super.onCreate()
        CURRENT = this
        for (i in pendingLines.indices) pendingLines[i] = java.util.ArrayDeque()
        createChannel()
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent != null && ACTION_COMPONENT == intent.action) {
            // 组件安装期间占住前台服务：关窗口、切后台、息屏都继续下载安装。
            // 以前安装跑在 WebBridge 的后台线程里，进程一被系统回收就断。
            try { startForeground(NOTIF_ID, buildNotification("正在安装组件…")) } catch (ignored: Throwable) { }
            componentForeground = true
            return START_NOT_STICKY
        }
        if (intent != null && ScheduleReceiver.ACTION_RUN == intent.action) {
            try { startForeground(NOTIF_ID, buildNotification("定时任务正在启动…")) } catch (ignored: Throwable) { }
            val prompt = intent.getStringExtra("prompt")
            if (prompt != null && prompt.trim().isNotEmpty()) {
                synchronized(pendingScheduled) {
                    pendingScheduled.add(prompt)
                }
                backgroundRun = true
                synchronized(lock) { backgroundStartedRpc = (rpcSlots[0] == null) }
                stopAuthSession()
                startRpc()
            }
        }
        return START_NOT_STICKY
    }

    /**
     * 组件安装进度写到通知栏。安装全部结束时调用 [endComponentForeground] 收尾。
     */
    fun setComponentProgress(text: String) {
        if (!componentForeground) return
        try { notifyText(text) } catch (ignored: Throwable) { }
    }

    fun endComponentForeground() {
        if (!componentForeground) return
        componentForeground = false
        try {
            if (android.os.Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE)
            else @Suppress("DEPRECATION") stopForeground(true)
        } catch (ignored: Throwable) { }
    }

    override fun onDestroy() {
        val s: Session?
        val a: AuthSession?
        synchronized(lock) {
            s = session
            session = null
            a = auth
            auth = null
        }
        s?.close()
        a?.close()
        closeRpcSlots(takeAllRpc(), 1500)
        try { rpcOps.shutdownNow() } catch (ignored: Throwable) { }
        val ps = privServer
        privServer = null
        if (ps != null) try { ps.stop() } catch (ignored: Throwable) { }
        if (CURRENT === this) CURRENT = null
        super.onDestroy()
    }

    fun setListener(l: Listener?) {
        listener = l
        if (l != null) backgroundRun = false
        val s: Session?
        val rs: Array<RpcSession?>
        val a: AuthSession?
        synchronized(lock) {
            s = session
            rs = rpcSlots.clone()
            a = auth
        }
        s?.setListener(l)
        for (r in rs) {
            r?.setListener(l)
        }
        a?.setListener(l)
        if (l != null) {
            // Replay lines that arrived while the Activity was gone (rotation,
            // WebView restart). Without this a turn resumed with missing text.
            synchronized(pendingLock) {
                for (i in pendingLines.indices) {
                    val q = pendingLines[i]
                    while (q != null && !q.isEmpty()) {
                        val line = q.poll()
                        try {
                            l.onRpcLine(i, Base64.encodeToString(line.toByteArray(Charsets.UTF_8), Base64.NO_WRAP))
                        } catch (ignored: Throwable) {
                        }
                    }
                }
            }
        }
    }

    fun ensureStarted(cols0: Int, rows0: Int) {
        ttyShell = false
        val cols = clampCols(cols0)
        val rows = clampRows(rows0)
        stopAuthSession()
        // Opening the terminal must not kill running chat slots.
        var s: Session?
        synchronized(lock) {
            s = session
            val cur = s
            if (cur != null && cur.isShell()) {
                session = null
                cur.close()
                cur.join(1500)
                s = null
            }
            if (s == null) {
                try {
                    startForeground(NOTIF_ID, buildNotification("Pi 终端正在启动…"))
                } catch (ignored: Throwable) {
                }
                val nu = Session(cols, rows, listener)
                session = nu
                nu.start()
                return
            }
        }
        s!!.attach(listener)
        s!!.resize(cols, rows)
    }

    fun startShell(cols0: Int, rows0: Int) {
        ttyShell = true
        val cols = clampCols(cols0)
        val rows = clampRows(rows0)
        stopAuthSession()
        val old: Session?
        synchronized(lock) {
            old = session
            session = null
        }
        if (old != null) { old.close(); old.join(1500) }
        try {
            startForeground(NOTIF_ID, buildNotification("Shell 正在启动…"))
        } catch (ignored: Throwable) { }
        synchronized(lock) {
            val nu = Session(cols, rows, listener, true)
            session = nu
            nu.start()
        }
    }

    fun restart(cols0: Int, rows0: Int) {
        val cols = clampCols(cols0)
        val rows = clampRows(rows0)
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 正在重启…"))
        } catch (ignored: Throwable) {
        }
        var old: Session? = null
        synchronized(lock) {
            if (session != null) {
                old = session
                session = null
            }
        }
        old?.let { it.close(); it.join(2500) }
        synchronized(lock) {
            val cur = session
            if (cur == null) {
                val nu = Session(cols, rows, listener, ttyShell)
                session = nu
                nu.start()
            } else {
                cur.attach(listener)
                cur.resize(cols, rows)
            }
        }
    }

    fun write(data: ByteArray) {
        val s: Session?
        synchronized(lock) { s = session }
        s?.write(data)
    }

    fun resize(cols0: Int, rows0: Int) {
        val cols = clampCols(cols0)
        val rows = clampRows(rows0)
        val s: Session?
        synchronized(lock) { s = session }
        s?.resize(cols, rows)
    }

    fun wake() {
        val s: Session?
        synchronized(lock) { s = session }
        s?.winch()
    }

    fun startRpc() {
        startRpcSlot(0)
    }

    /** Restart every slot that is currently running (settings changes apply to all). */
    fun restartRpc() {
        rpcOps.execute {
            var any = false
            for (i in 0 until MAX_SLOTS) {
                val alive: Boolean
                synchronized(lock) { alive = rpcSlots[i] != null }
                if (alive) {
                    any = true
                    startRpcInternal(i, true)
                }
            }
            if (!any) startRpcInternal(0, true)
        }
    }

    /** Start (or reconnect to) one parallel chat slot. Slots 1..3 are independent processes. */
    fun startRpcSlot(slot: Int) {
        if (slot < 0 || slot >= MAX_SLOTS) return
        rpcOps.execute { startRpcInternal(slot, false) }
    }

    fun restartRpcSlot(slot: Int) {
        if (slot < 0 || slot >= MAX_SLOTS) return
        rpcOps.execute { startRpcInternal(slot, true) }
    }

    private fun startRpcInternal(slot0: Int, force: Boolean) {
        var slot = slot0
        if (slot < 0 || slot >= MAX_SLOTS) slot = 0
        if (!force) {
            val a: AuthSession?
            synchronized(lock) { a = auth }
            if (a != null) {
                listener?.onAuthState("running", "")
                return
            }
            val existing: RpcSession?
            synchronized(lock) { existing = rpcSlots[slot] }
            if (existing != null && !(backgroundRun && listener == null)) {
                existing.setListener(listener)
                listener?.onRpcState(slot, "running", "")
                if (slot == 0) flushScheduled()
                return
            }
        }
        stopAuthSession()
        try {
            startForeground(NOTIF_ID, buildNotification(if (slot == 0) "Pi 聊天正在启动…" else "Pi 并行会话正在启动…"))
        } catch (ignored: Throwable) {
        }
        val oldTty: Session?
        val oldRpc: RpcSession?
        synchronized(lock) {
            // Only slot 0 shares the traditional TUI slot; starting parallel
            // chat 2/3 must not kick the terminal the user is reading.
            oldTty = if (slot == 0) session else null
            if (slot == 0) session = null
            oldRpc = rpcSlots[slot]
            rpcSlots[slot] = null
        }
        if (oldTty != null) {
            oldTty.close()
            oldTty.join(2500)
        }
        if (oldRpc != null) {
            oldRpc.close()
            oldRpc.join(1500)
        }
        synchronized(lock) {
            val nu = RpcSession(slot, listener)
            rpcSlots[slot] = nu
            if (backgroundRun && slot == 0) backgroundStartedRpc = true
            nu.start()
        }
    }

    /** Stop every chat slot. */
    fun stopRpc() {
        val all = takeAllRpc()
        rpcOps.execute { closeRpcSlots(all, 1500) }
    }

    fun stopRpcSlot(slot: Int) {
        if (slot < 0 || slot >= MAX_SLOTS) return
        rpcOps.execute {
            val r: RpcSession?
            synchronized(lock) {
                r = rpcSlots[slot]
                rpcSlots[slot] = null
            }
            if (r != null) {
                r.close()
                r.join(1500)
            }
        }
    }

    fun rpcSend(json: String) {
        rpcSendTo(0, json)
    }

    fun rpcSendTo(slot: Int, json: String) {
        val r: RpcSession?
        synchronized(lock) {
            r = if (slot in 0 until MAX_SLOTS) rpcSlots[slot] else null
        }
        r?.send(json)
    }

    private fun takeAllRpc(): Array<RpcSession?> {
        synchronized(lock) { return takeAllRpcLocked() }
    }

    private fun takeAllRpcLocked(): Array<RpcSession?> {
        val out = arrayOfNulls<RpcSession>(MAX_SLOTS)
        for (i in 0 until MAX_SLOTS) {
            out[i] = rpcSlots[i]
            rpcSlots[i] = null
        }
        return out
    }

    /** Caller must hold {@link #lock}. */
    private fun rpcIdleLocked(): Boolean {
        for (i in 0 until MAX_SLOTS) {
            if (rpcSlots[i] != null) return false
        }
        return true
    }

    private fun closeRpcSlots(slots: Array<RpcSession?>?, ms: Long) {
        if (slots == null) return
        for (r in slots) {
            if (r != null) {
                r.close()
                r.join(ms)
            }
        }
    }

    fun startOAuth(provider: String?) {
        if (provider == null || !provider.matches(Regex("[a-z0-9-]+"))) {
            postAuthState("error", "无效的 provider: $provider")
            return
        }
        stopAuthSession()
        val oldRpcs: Array<RpcSession?>
        val oldTty: Session?
        synchronized(lock) {
            oldRpcs = takeAllRpcLocked()
            oldTty = session
            session = null
        }
        closeRpcSlots(oldRpcs, 1200)
        if (oldTty != null) {
            oldTty.close()
            oldTty.join(1200)
        }
        try {
            startForeground(NOTIF_ID, buildNotification("Pi 正在登录…"))
        } catch (ignored: Throwable) {
        }
        synchronized(lock) {
            val a = AuthSession(provider, listener)
            auth = a
            a.start()
        }
    }

    fun authInput(text: String?) {
        val a: AuthSession?
        synchronized(lock) { a = auth }
        a?.write(text ?: "")
    }

    fun authCancel() {
        stopAuthSession()
        postAuthState("cancelled", "")
    }

    private fun stopAuthSession() {
        val a: AuthSession?
        synchronized(lock) {
            a = auth
            auth = null
        }
        if (a != null) {
            a.close()
            a.join(1200)
        }
    }

    private fun ensureRuntime(): File {
        synchronized(runtimeLock) {
            return RuntimeInstaller.install(this, this)
        }
    }

    /**
     * 每个会话一个独立工作目录。
     *
     * 用户的要求：workspace/ 下按任务分目录（「写脚本」「剪视频」），名字由模型起，
     * 每个新对话一个，互相看不到对方文件。这里只负责「取目录」：
     *   - slot 0 用 sharedPrefs 里记的 pi_task_dir/<slot>；
     *   - 还没有记录（新会话）就先给一个 `task-<时间戳>` 占位目录，
     *     模型在第一轮里会调 rename_task_dir 换成它起的名字；
     *   - 名字必须落在 workspace/ 之内，且只允许一层目录，防止串到别处。
     */
    private fun workDir(): File {
        return workDirFor(0)
    }

    private fun workDirFor(slot: Int): File {
        val home = File(filesDir, "home")
        val base = File(home, "workspace")
        home.mkdirs()
        base.mkdirs()
        val key = "dir$slot"
        var name = ""
        try {
            name = getSharedPreferences("pi_task_dir", MODE_PRIVATE).getString(key, "") ?: ""
        } catch (ignored: Throwable) {
        }
        if (name.isNotEmpty()) {
            val f = safeTaskDir(base, name)
            if (f != null) {
                if (f.isDirectory || f.mkdirs()) return f
            }
        }
        // 新会话：先建一个占位目录，名字等模型起。
        val stamp = java.text.SimpleDateFormat("MMdd-HHmmss", java.util.Locale.US)
            .format(java.util.Date())
        var placeholder = "task-$stamp"
        var n = 1
        while (File(base, placeholder).exists()) placeholder = "task-$stamp-${n++}"
        val dir = File(base, placeholder)
        if (dir.mkdirs()) {
            try {
                getSharedPreferences("pi_task_dir", MODE_PRIVATE).edit().putString(key, placeholder).apply()
            } catch (ignored: Throwable) {
            }
            return dir
        }
        return base
    }

    /**
     * 把模型给的名字变成 workspace 下的安全子目录。返回 null 表示这个名字不能用
     * （含路径分隔符、`..`、以点开头、空、超长），调用方应当回退到占位目录。
     */
    private fun safeTaskDir(base: File, raw: String): File? {
        var name = raw.trim()
        if (name.isEmpty() || name.length > 64) return null
        if (name.startsWith(".") || name.contains('/') || name.contains('\\')) return null
        if (name == ".." || name.contains('\u0000')) return null
        // 换掉文件系统不接受的字符，其余（含中文、空格）保留
        name = name.replace(Regex("[:*?\"<>|]"), "-").trim()
        if (name.isEmpty() || name == "." ) return null
        val f = File(base, name)
        return try {
            val bp = base.canonicalPath
            val fp = f.canonicalPath
            if (fp == bp || !fp.startsWith(bp + File.separator)) null else f
        } catch (ignored: Throwable) {
            null
        }
    }

    /**
     * 模型给这个会话的任务起名：把占位目录改名成它给的名字，并记进 prefs。
     * 目录正在被 Pi 当 cwd 用，rename 后进程的 cwd 会跟着走（Linux 语义），
     * 所以不需要重启 Pi。
     */
    fun renameTaskDir(slot: Int, rawName: String): String {
        val home = File(filesDir, "home")
        val base = File(home, "workspace")
        base.mkdirs()
        val key = "dir$slot"
        val cur = try {
            getSharedPreferences("pi_task_dir", MODE_PRIVATE).getString(key, "") ?: ""
        } catch (ignored: Throwable) { "" }
        if (cur.isEmpty()) return "{\"ok\":false,\"error\":\"还没有工作目录\"}"
        val from = safeTaskDir(base, cur) ?: return "{\"ok\":false,\"error\":\"当前目录不合法\"}"
        val to = safeTaskDir(base, rawName) ?: return "{\"ok\":false,\"error\":\"名字不合法：不能含斜杠、不能以点开头、不超过 64 字\"}"
        if (from.canonicalPath == to.canonicalPath) {
            return "{\"ok\":true,\"path\":\"" + to.absolutePath.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}"
        }
        // 扩展 pi-taskdir.js 已经 renameSync 改了目录：旧名字没了、新名字在 → 只同步 prefs 指针。
        if (!from.exists() && to.isDirectory) {
            try { getSharedPreferences("pi_task_dir", MODE_PRIVATE).edit().putString(key, to.name).apply() } catch (ignored: Throwable) { }
            val p2 = to.absolutePath.replace("\\", "\\\\").replace("\"", "\\\"")
            return "{\"ok\":true,\"path\":\"$p2\"}"
        }
        if (to.exists()) return "{\"ok\":false,\"error\":\"已经有同名目录\"}"
        if (!from.isDirectory) {
            if (!to.mkdirs()) return "{\"ok\":false,\"error\":\"创建目录失败\"}"
        } else if (!from.renameTo(to)) {
            return "{\"ok\":false,\"error\":\"重命名失败\"}"
        }
        try {
            getSharedPreferences("pi_task_dir", MODE_PRIVATE).edit().putString(key, to.name).apply()
        } catch (ignored: Throwable) {
        }
        val p = to.absolutePath.replace("\\", "\\\\").replace("\"", "\\\"")
        return "{\"ok\":true,\"path\":\"$p\"}"
    }

    /** 当前会话的工作目录路径（给前端与扩展读）。 */
    fun taskDirPath(slot: Int): String = workDirFor(slot).absolutePath

    /** 新会话：换一个占位目录，旧的保留（用户可能还要回去看）。 */
    fun rotateTaskDir(slot: Int) {
        try {
            getSharedPreferences("pi_task_dir", MODE_PRIVATE).edit().remove("dir$slot").apply()
        } catch (ignored: Throwable) {
        }
    }

    private fun pref(key: String, def: Boolean): Boolean {
        return try { getSharedPreferences("pi_settings", MODE_PRIVATE).getBoolean(key, def) }
        catch (t: Throwable) { def }
    }

    private fun thinkDefault(): String {
        return try { getSharedPreferences("pi_settings", MODE_PRIVATE).getString("think_default", "") ?: "" }
        catch (t: Throwable) { "" }
    }

    /**
     * Extensions ship as APK assets so they can be updated without repacking
     * the 120 MB runtime zip. Falls back to a runtime copy when one exists.
     */
    private fun extensionAsset(assetName: String, usr: File, fallbackRel: String?): File? {
        val target = File(filesDir, "home/$assetName")
        try {
            target.parentFile?.mkdirs()
            assets.open(assetName).use { input ->
                FileOutputStream(target).use { out ->
                    val buf = ByteArray(8192)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                    }
                }
            }
            if (target.isFile && target.length() > 0) return target
        } catch (ignored: Throwable) {
        }
        if (fallbackRel != null) {
            val fallback = File(usr, fallbackRel)
            if (fallback.isFile) return fallback
        }
        return null
    }

    private fun permissionExtensionFile(usr: File): File? =
        extensionAsset("pi-permission.js", usr, "share/pi/pi-permission.js")

    private fun subagentExtensionFile(usr: File): File? =
        extensionAsset("pi-subagent.js", usr, null)

    private fun memoryExtensionFile(usr: File): File? =
        extensionAsset("pi-memory.js", usr, null)

    /** ask_user：让模型把拿不准的问题抛回给用户（走 ctx.ui，手机上是确认面板）。 */
    private fun askExtensionFile(usr: File): File? =
        extensionAsset("pi-ask.js", usr, null)

    /** todo_write：多步任务的可视清单（照 Claude Code 的 TodoWrite 搬的）。 */
    private fun todoExtensionFile(usr: File): File? =
        extensionAsset("pi-todo.js", usr, null)

    /** 任务目录命名扩展：让模型给本对话的独立工作目录起名。 */
    private fun taskDirExtensionFile(usr: File): File? =
        extensionAsset("pi-taskdir.js", usr, null)

    /** enter_plan_mode / exit_plan_mode：动手前先把工具收成只读，方案要人批准。 */
    private fun planExtensionFile(usr: File): File? =
        extensionAsset("pi-plan.js", usr, null)

    /** webfetch：抓取公开 http(s) URL 的只读网页文本（OpenCode/Claude Code 对标）。 */
    private fun webfetchExtensionFile(usr: File): File? =
        extensionAsset("pi-webfetch.js", usr, null)

    /** privileged_exec：经 Shizuku 在沙箱外执行命令（root/shell 取决于 Shizuku）。 */
    private fun privilegedExtensionFile(usr: File): File? =
        extensionAsset("pi-shizuku.js", usr, null)

    /** web_search：免密钥联网搜索（DuckDuckGo + Bing 兜底），配合 webfetch 读正文。 */
    private fun webSearchExtensionFile(usr: File): File? =
        extensionAsset("pi-websearch.js", usr, null)

    @Synchronized
    private fun privServer(): PrivServer {
        var ps = privServer
        if (ps == null) {
            ps = PrivServer(applicationContext)
            privServer = ps
            ps.start()
        }
        return ps
    }

    /** 工作纪律：提示词约束 + 改前必读 + 重复调用/报错提示。 */
    private fun disciplineExtensionFile(usr: File): File? =
        extensionAsset("pi-discipline.js", usr, null)

    /** Local-first governance workflow: board, lanes, hard guards, Stop gate. */
    private fun governanceExtensionFile(usr: File): File? =
        extensionAsset("pi-governance.js", usr, null)

    /**
     * 内置技能：APK 里的 assets/skills/<id>/SKILL.md 在每次拉起 RPC 前播种到
     * ~/.pi/agent/skills/<id>/SKILL.md。目标已存在就不动（用户可在应用里改或删）；
     * 任何失败都静默忽略，不能影响 Pi 启动。
     */
    /**
     * 全局提示词（~/.pi/agent/AGENTS.md）的内置默认内容。
     * 播种和「设置 → 提示词与记忆」的编辑器共用这一份，避免两处文案漂移。
     */

    /**
     * 上一版内置的短提示词（6 条 bullet）。只有内容与它逐字相同时才升级成新版，
     * 用户自己改过的内容一律不动。
     *
     * ⚠️ 这段文本是逐字比对用的，**不要跟着改名一起改**：老版本写进用户
     * AGENTS.md 的就是「Pi Desktop 工作准则」这几个字，改掉会让升级检测
     * 永远匹配不上，用户就卡在旧提示词里。
     */
    private val LEGACY_AGENTS_MD = """# Pi Desktop 工作准则

- 先给结论，再给依据；回答要短、具体、可执行。
- 改代码只改用户要求的地方，顺手重构必须先说明。
- 不确定的事实先查本地文件或工具，不凭记忆下结论。
- 工具调用按类型合并展示，重复结果只保留最后一次。
- 任务完成前自己验证一遍：跑测试、看输出，再报告结果。
- 不要写空话、客套话和长篇免责声明。
"""

    private fun isLegacyDefaultAgentsMd(f: File): Boolean {
        return try {
            val len = f.length()
            if (len <= 0 || len > 4096) return false
            val buf = ByteArray(len.toInt())
            var off = 0
            FileInputStream(f).use { input ->
                while (off < buf.size) {
                    val n = input.read(buf, off, buf.size - off)
                    if (n <= 0) break
                    off += n
                }
            }
            String(buf, 0, off, Charsets.UTF_8).trim() == LEGACY_AGENTS_MD.trim()
        } catch (t: Throwable) {
            false
        }
    }

    private fun ensureBuiltinSkills() {
        try {
            // 首次拉起时把一份简短的全局提示词落到 ~/.pi/agent/AGENTS.md，
            // 用户随后可以在「设置 → 提示词与记忆」里改。只在文件不存在时写，
            // 不覆盖用户自己的内容。
            val agent = File(filesDir, "home/.pi/agent")
            val agentsMd = File(agent, "AGENTS.md")
            if (!agentsMd.isFile || agentsMd.length() == 0L || isLegacyDefaultAgentsMd(agentsMd)) {
                val boot = defaultAgentsMd()
                if (agent.isDirectory || agent.mkdirs()) {
                    FileOutputStream(agentsMd).use { out -> out.write(boot.toByteArray(Charsets.UTF_8)) }
                }
            }
            val ids = assets.list("skills")
            if (ids == null || ids.isEmpty()) return
            val base = File(filesDir, "home/.pi/agent/skills")
            for (id in ids) {
                if (id == null || !id.matches(Regex("[a-z0-9-]{1,40}"))) continue
                val dir = File(base, id)
                val md = File(dir, "SKILL.md")
                if (md.isFile && md.length() > 0) continue
                try {
                    assets.open("skills/$id/SKILL.md").use { input ->
                        if (!dir.isDirectory && !dir.mkdirs()) return@use
                        FileOutputStream(md).use { out ->
                            val buf = ByteArray(8192)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                out.write(buf, 0, n)
                            }
                        }
                    }
                } catch (ignored: Throwable) {
                }
            }
        } catch (ignored: Throwable) {
        }
    }

    private fun addPiFlags(cmd: MutableList<String>) {
        // 内置的 grep / find / ls 默认不启用（pi 的默认只有 read/bash/edit/write）。
        // 打开后模型能直接搜内容/找文件/列目录，不用在 bash 里手拼命令 —— 弱模型
        // 最容易拼错引号/选项的地方。+name 是「在默认选择上追加」，不是替换。
        cmd.add("--tools")
        cmd.add("+grep,+find,+ls")
        val b = pref("tool_bash", true); val r = pref("tool_read", true)
        val e = pref("tool_edit", true); val w = pref("tool_write", true)
        if (!(b && r && e && w)) {
            // --tools with bare names REPLACES the whole tool set and hides
            // extension/MCP tools (subagent, web_search, motus...). Remove only
            // the disabled built-ins instead.
            val off = ArrayList<String>()
            if (!b) off.add("bash")
            if (!r) off.add("read")
            if (!e) off.add("edit")
            if (!w) off.add("write")
            if (off.isNotEmpty()) {
                cmd.add("--exclude-tools")
                cmd.add(off.joinToString(","))
            }
        }
        if (!pref("skills", true)) cmd.add("--no-skills")
        if (!pref("mcp", true)) cmd.add("--no-mcp")
        // 扩展隔离默认关闭、不可开启：第三方扩展一律不加载。
        cmd.add("--no-extensions")
        val th = thinkDefault()
        if (th == "off" || th == "minimal" || th == "low" || th == "medium" || th == "high" || th == "xhigh" || th == "max") {
            cmd.add("--thinking")
            cmd.add(th)
        }
        val ps = getSharedPreferences("pi_settings", MODE_PRIVATE)
        val dm = ps.getString("default_model", "") ?: ""
        if (dm.isNotEmpty() && dm.length < 200) {
            val dp = ps.getString("default_provider", "") ?: ""
            if (dp.isNotEmpty() && dp.length < 120) {
                cmd.add("--provider")
                cmd.add(dp)
            }
            cmd.add("--model")
            cmd.add(dm)
        }
    }

    private fun buildEnv(usr: File, slot: Int = 0): Array<String> {
        val home = File(filesDir, "home")
        val work = workDirFor(slot)
        val tmp = File(filesDir, "tmp")
        home.mkdirs()
        tmp.mkdirs()
        val bin = File(usr, "bin")
        val lib = File(usr, "lib")
        val bash = File(bin, "bash")
        val tz = TimeZone.getDefault().id
        val ps = privServer()
        val privUrl = ps.url
        val privToken = ps.token()
        val permExt = permissionExtensionFile(usr)
        return arrayOf(
            "HOME=" + home.absolutePath,
            "TMPDIR=" + tmp.absolutePath,
            "PWD=" + work.absolutePath,
            "PATH=" + bin.absolutePath + ":/system/bin:/system/xbin",
            "LD_LIBRARY_PATH=" + lib.absolutePath,
            "SHELL=" + bash.absolutePath,
            "TERM=xterm-256color",
            "COLORTERM=truecolor",
            "LANG=en_US.UTF-8",
            "LC_ALL=en_US.UTF-8",
            "TZ=$tz",
            "OPENSSL_CONF=" + File(usr, "etc/tls/openssl.cnf").absolutePath,
            "SSL_CERT_FILE=" + File(usr, "etc/tls/cert.pem").absolutePath,
            "SSL_CERT_DIR=" + File(usr, "etc/tls/certs").absolutePath,
            "OPENSSL_MODULES=" + File(usr, "lib/ossl-modules").absolutePath,
            "PI_APPROVE_TOOLS=" + if (!backgroundRun && pref("approve_tools", true)) "1" else "0",
            "PI_APPROVE_DENY=" + if (backgroundRun || pref("approve_deny", false)) "1" else "0",
            "PI_APPROVE_BASH=" + if (pref("approve_bash", true)) "1" else "0",
            "PI_APPROVE_EDIT=" + if (pref("approve_edit", true)) "1" else "0",
            "PI_APPROVE_WRITE=" + if (pref("approve_write", true)) "1" else "0",
            "PI_DENY_BASH=" + if (pref("deny_bash", false)) "1" else "0",
            "PI_DENY_EDIT=" + if (pref("deny_edit", false)) "1" else "0",
            "PI_DENY_WRITE=" + if (pref("deny_write", false)) "1" else "0",
            "PI_DENY_READ=" + if (pref("deny_read", false)) "1" else "0",
            "PI_SUBAGENT_MODE=1",
            "PI_DESKTOP_CONTROL_DIR=" + File(filesDir, "control").absolutePath,
            "PI_PERMISSION_EXT=" + (permExt?.absolutePath ?: ""),
            "GIT_CONFIG_SYSTEM=/dev/null",
            "GIT_CONFIG_NOSYSTEM=1",
            "PAGER=cat",
            "GIT_PAGER=cat",
            "NO_COLOR=1",
            "PYTHONHOME=" + usr.absolutePath,
            "PYTHONIOENCODING=utf-8",
            "PYTHONDONTWRITEBYTECODE=1",
            "TYPST_FONT_PATHS=" + File.separator + "system" + File.separator + "fonts",
            "GIT_EXEC_PATH=" + File(usr, "libexec/git-core").absolutePath,
            "GIT_TEMPLATE_DIR=" + File(usr, "share/git-core/templates").absolutePath,
            "ANDROID_ROOT=" + envOr("ANDROID_ROOT", "/system"),
            "ANDROID_DATA=" + envOr("ANDROID_DATA", "/data"),
            "PI_PRIV_URL=$privUrl",
            "PI_PRIV_TOKEN=$privToken"
        )
    }

    override fun boot(msg: String) {
        if (msg.isNotEmpty()) {
            Log.i(TAG, "boot: $msg")
        }
        notifyText(msg)
        listener?.onBoot(msg)
    }

    private fun postState(state: String, detail: String) {
        listener?.onState(state, detail)
        when (state) {
            "running" -> notifyText("Pi 正在运行")
            "exited" -> notifyText("Pi 已停止")
            "error" -> notifyText("Pi 启动失败")
        }
    }

    private fun postOutput(data: ByteArray) {
        listener?.onOutput(Base64.encodeToString(data, Base64.NO_WRAP))
    }

    // Per-slot bookkeeping for the notification wording: a turn that failed or
    // produced no text must not be announced as "已经生成回复".
    private val turnHasText = BooleanArray(MAX_SLOTS)
    private val turnHadError = BooleanArray(MAX_SLOTS)

    private fun postRpcLine(slot: Int, line0: String) {
        val line = trimToolImages(line0)
        val type = jsonTopType(line)
        val extId = if ("extension_ui_request" == type) jsonTopId(line) else null
        if (slot in 0 until MAX_SLOTS) {
            if ("agent_start" == type) {
                turnHasText[slot] = false
                turnHadError[slot] = false
            } else if ("text_delta" == type || "message_end" == type) {
                // message_end of an assistant reply carries the final text; a
                // text_delta is proof enough that the model answered.
                if (line.contains("\"text\"") && !line.contains("\"text\":\"\"")) turnHasText[slot] = true
            } else if ("auto_retry_end" == type) {
                if (line.contains("\"success\":false")) turnHadError[slot] = true
            }
        }
        // The WebView is frozen once the app is in the background, so a reply
        // notification posted from JS never arrives. Emit exactly one native
        // notification per settled turn instead.
        if ("agent_settled" == type) {
            val aborted = line.contains("\"aborted\":true")
            val hadError = slot in 0 until MAX_SLOTS && turnHadError[slot]
            val hadText = slot in 0 until MAX_SLOTS && turnHasText[slot]
            if (aborted) notifyText("Pi 已停止")
            else if (hadError) notifyText("本轮出错")
            else notifyText("Pi 已就绪")
            if (!appForeground) notifyReplyDone(slot, aborted, hadText && !hadError)
            if (slot in 0 until MAX_SLOTS) {
                turnHasText[slot] = false
                turnHadError[slot] = false
            }
        }
        // Nobody can see a confirmation when the UI is gone or a scheduled run is headless:
        // cancel it at once instead of letting the tool call sit for 120 s.
        if ("extension_ui_request" == type && (listener == null || (backgroundRun && slot == 0))) {
            if (extId != null) {
                rpcSendTo(slot, "{\"type\":\"extension_ui_response\",\"id\":" + quoteJson(extId) + ",\"cancelled\":true}")
            }
        }
        if (backgroundRun && slot == 0 && "agent_start" == type) {
            scheduledGen++
        }
        if (backgroundRun && slot == 0 && "agent_settled" == type) {
            val done: Boolean
            synchronized(pendingScheduled) {
                if (scheduledAwaiting > 0) scheduledAwaiting--
                done = scheduledAwaiting <= 0 && pendingScheduled.isEmpty() && !scheduledFlushRunning
            }
            if (done) scheduleScheduledStop()
        }
        val l = listener
        if (l != null) {
            try {
                l.onRpcLine(slot, Base64.encodeToString(line.toByteArray(Charsets.UTF_8), Base64.NO_WRAP))
            } catch (ignored: Throwable) {
            }
        } else if (line.length < 200000) {
            synchronized(pendingLock) {
                var q = pendingLines[slot]
                if (q == null) { q = java.util.ArrayDeque(); pendingLines[slot] = q }
                q.addLast(line)
                while (q.size > 240) q.pollFirst()
            }
        }
    }

    private fun scheduleScheduledStop() {
        val gen = scheduledGen
        Thread({
            try { Thread.sleep(10000) } catch (ignored: InterruptedException) { }
            if (gen != scheduledGen || !backgroundRun) return@Thread
            synchronized(pendingScheduled) {
                if (scheduledAwaiting > 0 || !pendingScheduled.isEmpty() || scheduledFlushRunning) return@Thread
            }
            stopScheduledRunNow()
        }, "pi-scheduled-grace").start()
    }

    private fun stopScheduledRunNow() {
        if (!backgroundRun) return
        backgroundRun = false
        val own = backgroundStartedRpc
        backgroundStartedRpc = false
        Thread({
            try { Thread.sleep(300) } catch (ignored: InterruptedException) { }
            if (own) {
                stopRpcSlot(0)
                val s: Session?
                val a: AuthSession?
                synchronized(lock) { s = session; a = auth }
                if (s == null && a == null) {
                    @Suppress("DEPRECATION") try { stopForeground(true) } catch (ignored: Throwable) { }
                    stopSelf()
                }
            }
        }, "pi-scheduled-stop").start()
    }

    private fun notifyReplyDone(slot: Int, aborted: Boolean, produced: Boolean) {
        try {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                val ch = NotificationChannel(
                    "pi_done", "Pi 回复完成", NotificationManager.IMPORTANCE_DEFAULT)
                ch.description = "Pi 完成一次回复时提醒"
                nm.createNotificationChannel(ch)
            }
            val i = Intent(this, MainActivity::class.java)
            i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (android.os.Build.VERSION.SDK_INT >= 23) flags = flags or PendingIntent.FLAG_IMMUTABLE
            val pi = PendingIntent.getActivity(this, 9000 + slot, i, flags)
            val b = if (android.os.Build.VERSION.SDK_INT >= 26)
                Notification.Builder(this, "pi_done")
            else
                @Suppress("DEPRECATION") Notification.Builder(this)
            b.setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(if (produced) "Pi 回复完成" else "Pi 本轮结束")
                .setContentText("会话 " + (slot + 1) + (if (aborted) " 已停止"
                    else if (produced) " 已经生成回复" else " 没有返回内容，请打开查看"))
                .setAutoCancel(true)
                .setContentIntent(pi)
            nm.notify(9000 + slot, b.build())
        } catch (ignored: Throwable) {
        }
    }

    private fun postRpcLog(slot: Int, line: String) {
        // Never block the RPC reader on disk I/O; keep the log out of HOME so
        // the agent cannot read or grow it unboundedly.
        try {
            RPC_LOG.execute {
                try {
                    val dir = File(filesDir, "logs")
                    if (!dir.isDirectory) dir.mkdirs()
                    val f = File(dir, "pi-rpc.log")
                    if (f.length() > 512L * 1024L) f.delete()
                    FileOutputStream(f, true).use { out ->
                        out.write((java.text.SimpleDateFormat("MM-dd HH:mm:ss", java.util.Locale.US)
                            .format(java.util.Date()) + " " + line + "\n").toByteArray(Charsets.UTF_8))
                    }
                } catch (ignored: Throwable) {
                }
            }
        } catch (ignored: Throwable) {
        }
        listener?.onRpcLog(slot, line)
    }

    private fun postRpcBoot(slot: Int, msg: String) {
        if (msg.isNotEmpty()) {
            Log.i(TAG, "rpc boot[$slot]: $msg")
        }
        listener?.onRpcBoot(slot, msg)
    }

    private fun postAuthLine(text: String?) {
        val l = listener
        if (l != null && text != null && text.isNotEmpty()) {
            l.onAuthLine(text)
        }
    }

    private fun postAuthState(state: String, detail: String) {
        listener?.onAuthState(state, detail)
        when (state) {
            "running" -> notifyText("Pi 正在登录…")
            "success" -> notifyText("登录成功")
            "error" -> notifyText("登录失败")
        }
    }

    private fun postRpcState(slot: Int, state: String, detail: String) {
        listener?.onRpcState(slot, state, detail)
        when (state) {
            "running" -> {
                notifyText(if (slot == 0) "Pi 聊天中" else "Pi 并行会话 " + (slot + 1) + " 已就绪")
                if (slot == 0) flushScheduled()
            }
            "exited" -> {
                if (slot == 0) backgroundRun = false
                notifyText(if (slot == 0) "Pi 聊天已停止" else "Pi 并行会话 " + (slot + 1) + " 已停止")
            }
            "error" -> {
                if (slot == 0) backgroundRun = false
                notifyText(if (slot == 0) "Pi 聊天启动失败" else "Pi 并行会话 " + (slot + 1) + " 启动失败")
            }
        }
    }

    private fun flushScheduled() {
        synchronized(pendingScheduled) {
            if (pendingScheduled.isEmpty() || scheduledFlushRunning) return
            scheduledFlushRunning = true
        }
        Thread({
            try {
                Thread.sleep(1800)
                while (true) {
                    val prompt: String?
                    synchronized(pendingScheduled) {
                        prompt = pendingScheduled.poll()
                        if (prompt == null) break
                    }
                    synchronized(pendingScheduled) { scheduledAwaiting++; scheduledGen++ }
                    rpcSend("{\"type\":\"prompt\",\"message\":" + quoteJson(prompt!!) + "}")
                    Thread.sleep(400)
                }
            } catch (ignored: Throwable) {
            } finally {
                scheduledFlushRunning = false
            }
        }, "pi-scheduled").start()
    }

    private fun createChannel() {
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(CHANNEL, "Pi 终端", NotificationManager.IMPORTANCE_LOW)
        ch.setShowBadge(false)
        ch.setSound(null, null)
        nm.createNotificationChannel(ch)
        // 长任务进度走单独一条通道：IMPORTANCE_LOW 的通道在状态栏只显示图标，
        // Android 16 的 Live Updates 需要至少 DEFAULT 才会变成胶囊，所以这条
        // 单独建，且不带声音、不亮屏，避免每跑一个工具就响一下。
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            val live = NotificationChannel(LIVE_CHANNEL, "Pi 任务进度", NotificationManager.IMPORTANCE_DEFAULT)
            live.description = "长任务运行时显示进度（不响铃）"
            live.setShowBadge(false)
            live.setSound(null, null)
            live.enableVibration(false)
            nm.createNotificationChannel(live)
        }
    }

    /**
     * 长任务进度：Android 16（API 36）起用 Live Updates 的 ProgressStyle，
     * 状态栏会出现实时进度胶囊；更低版本退回 setProgress 的普通进度条。
     *
     * 关键点（踩过才知道）：
     *   - 必须复用同一个通知 id，否则每次更新都会新增一条通知；
     *   - 结束时要显式 setProgress(0,0,false) 并把 progress 样式换掉，
     *     否则胶囊会一直停在那里（系统不会因为 setOngoing(false) 自动收）；
     *   - setRequestPromotedOngoing 需要 POST_PROMOTED_NOTIFICATIONS 权限，
     *     缺权限时系统只是不提升，不会崩，所以包在 try 里。
     */
    fun notifyProgress(text: String?, percent: Int, max: Int) {
        try {
            val msg = (text ?: "").trim()
            if (msg.isEmpty()) return
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val i = Intent(this, MainActivity::class.java)
            i.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
            val pi = PendingIntent.getActivity(this, 0, i,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val b = Notification.Builder(this, LIVE_CHANNEL)
                .setContentTitle("Pi")
                .setContentText(msg)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
            if (android.os.Build.VERSION.SDK_INT >= 36) {
                val style = Notification.ProgressStyle()
                if (max > 0) {
                    style.setProgress(Math.max(0, Math.min(max, percent)))
                    style.setStyledByProgress(true)
                } else {
                    style.setProgressIndeterminate(true)
                }
                b.setStyle(style)
                try { b.setRequestPromotedOngoing(true) } catch (ignored: Throwable) { }
                try { b.setShortCriticalText(if (max > 0) percent.toString() + "%" else "运行中") } catch (ignored: Throwable) { }
            } else {
                b.setProgress(if (max > 0) max else 0, if (max > 0) percent else 0, max <= 0)
            }
            nm.notify(LIVE_ID, b.build())
        } catch (t: Throwable) {
            Log.w(TAG, "progress notify failed", t)
        }
    }

    /** 收掉进度胶囊（任务结束 / 中止时调用）。 */
    fun clearProgress() {
        try {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(LIVE_ID)
        } catch (ignored: Throwable) { }
    }

    private fun buildNotification(text: String): Notification {
        val i = Intent(this, MainActivity::class.java)
        i.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        val pi = PendingIntent.getActivity(this, 0, i,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setContentTitle("Pi")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    fun setWorkStatus(text: String?) {
        if (text == null || text.trim().isEmpty()) return
        notifyText(text.trim())
    }

    private fun notifyText(text: String) {
        try {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification(text))
        } catch (t: Throwable) {
            Log.w(TAG, "notify failed", t)
        }
    }

    private inner class Session(
        private val cols: Int,
        private val rows: Int,
        @Volatile private var listener: Listener?,
        private val shell: Boolean = false,
    ) : Runnable {
        @Volatile private var closed = false
        @Volatile private var failed = false
        @Volatile private var running = false
        @Volatile private var sawOutput = false
        @Volatile private var pid = -1
        @Volatile private var masterFd = -1
        private val ioLock = Any()
        @Volatile private var pfd: ParcelFileDescriptor? = null
        @Volatile private var inStream: FileInputStream? = null
        @Volatile private var outStream: FileOutputStream? = null
        private var thread: Thread? = null

        // 最近输出，供界面重建时回放
        private val history = ByteArrayOutputStream()

        fun setListener(l: Listener?) { listener = l }

        fun isShell(): Boolean = shell

        fun attach(l: Listener?) {
            listener = l
            val h: ByteArray
            synchronized(history) { h = history.toByteArray() }
            if (l != null && h.isNotEmpty()) {
                l.onOutput(Base64.encodeToString(h, Base64.NO_WRAP))
            }
        }

        fun start() {
            thread = Thread(this, "pi-session").also { it.start() }
        }

        override fun run() {
            try {
                boot("正在准备本地运行时…")
                Log.i(TAG, "session start")
                Thread({
                    try { Thread.sleep(12000) } catch (ignored: InterruptedException) { }
                    if (!running && !closed) {
                        boot("仍在启动…（已等待 12 秒，首次展开运行时会比较慢）")
                    }
                }, "pi-watchdog").start()

                val usr = ensureRuntime()
                if (closed) return
                ensureBuiltinSkills()
                boot(if (shell) "本地运行时已就绪，正在启动 Shell…" else "本地运行时已就绪，正在启动 Pi…")
                Log.i(TAG, "runtime ready at $usr")

                val work = workDir()
                val node = File(usr, "bin/node")
                val cli = File(usr,
                    "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")

                if (!node.isFile) throw IOException("缺少 node: $node")
                if (!cli.isFile) throw IOException("缺少 pi: $cli")

                val approveExt = permissionExtensionFile(usr)
                val tuiCmd = ArrayList<String>()
                if (shell) {
                    tuiCmd.add(File(usr, "bin/bash").absolutePath)
                    tuiCmd.add("-l")
                } else {
                    tuiCmd.add(node.absolutePath)
                    tuiCmd.add(cli.absolutePath)
                    // Explicit extensions still load with --no-extensions. The
                    // default isolation keeps third-party packages from
                    // colliding with our sub-agent tool.
                    tuiCmd.add("--no-extensions")
                    if (approveExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(approveExt.absolutePath)
                    }
                    val memExt = memoryExtensionFile(usr)
                    if (memExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(memExt.absolutePath)
                    }
                    val discExt = disciplineExtensionFile(usr)
                    if (discExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(discExt.absolutePath)
                    }
                    val govExt = governanceExtensionFile(usr)
                    if (govExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(govExt.absolutePath)
                    }
                    val askExt = askExtensionFile(usr)
                    if (askExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(askExt.absolutePath)
                    }
                    val taskDirExt = taskDirExtensionFile(usr)
                    if (taskDirExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(taskDirExt.absolutePath)
                    }
                    val todoExt = todoExtensionFile(usr)
                    if (todoExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(todoExt.absolutePath)
                    }
                    val planExt = planExtensionFile(usr)
                    if (planExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(planExt.absolutePath)
                    }
                    val webExt = webfetchExtensionFile(usr)
                    if (webExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(webExt.absolutePath)
                    }
                    val privExt = privilegedExtensionFile(usr)
                    if (privExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(privExt.absolutePath)
                    }
                    val searchExt = webSearchExtensionFile(usr)
                    if (searchExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(searchExt.absolutePath)
                    }
                    val subExt = subagentExtensionFile(usr)
                    if (subExt != null) {
                        tuiCmd.add("--extension")
                        tuiCmd.add(subExt.absolutePath)
                    }
                    addPiFlags(tuiCmd)
                }
                val argv = tuiCmd.toTypedArray()
                val env = buildEnv(usr)

                if (closed) return
                val pidOut = IntArray(1)
                Log.i(TAG, "forkpty cwd=" + work.absolutePath + " node=" + node.absolutePath)
                val fd = Pty.start(work.absolutePath, argv, env, cols, rows, pidOut)
                if (fd < 0) throw IOException("forkpty 失败")
                pid = pidOut[0]
                masterFd = fd
                Log.i(TAG, "pty started fd=$fd pid=$pid")

                val p = ParcelFileDescriptor.adoptFd(fd)
                pfd = p
                val input = FileInputStream(p.fileDescriptor)
                inStream = input
                outStream = FileOutputStream(p.fileDescriptor)

                boot("Pi 进程已启动，等待输出…")

                val buf = ByteArray(16384)
                val acc = ByteArrayOutputStream(16384)
                while (!closed) {
                    val n: Int
                    try {
                        n = input.read(buf)
                    } catch (e: IOException) {
                        break
                    }
                    if (n <= 0) break

                    acc.reset()
                    acc.write(buf, 0, n)
                    try { Thread.sleep(6) } catch (ignored: InterruptedException) { }
                    try {
                        while (!closed && acc.size() < 131072 && input.available() > 0) {
                            val m = input.read(buf)
                            if (m <= 0) break
                            acc.write(buf, 0, m)
                        }
                    } catch (ignored: IOException) {
                    }
                    emit(acc.toByteArray())
                }
            } catch (t: Throwable) {
                Log.e(TAG, "session failed", t)
                failed = true
                postState("error", stackTrace(t))
            }

            var code = -1
            if (pid > 0) {
                try { code = Pty.waitFor(pid) } catch (ignored: Throwable) { }
            }
            if (!closed && !failed) {
                postState("exited", code.toString())
            }
            val last: Boolean
            synchronized(lock) {
                if (session === this) session = null
                // A finished TUI/terminal must not take the parallel chat slots
                // down with it.
                last = rpcIdleLocked() && session == null && auth == null
            }
            if (!closed && last) {
                @Suppress("DEPRECATION") try { stopForeground(true) } catch (ignored: Throwable) { }
                stopSelf()
            }
            cleanup()
        }

        private fun emit(data: ByteArray) {
            if (!sawOutput) {
                sawOutput = true
                running = true
                Log.i(TAG, "first output " + data.size + " bytes")
                postState("running", "")
            }
            synchronized(history) {
                history.write(data, 0, data.size)
                if (history.size() > HISTORY_MAX) {
                    val all = history.toByteArray()
                    history.reset()
                    history.write(all, all.size - HISTORY_MAX, HISTORY_MAX)
                }
            }
            postOutput(data)
        }

        fun write(data: ByteArray) {
            val o: FileOutputStream?
            synchronized(ioLock) { o = outStream }
            if (o == null) return
            try {
                o.write(data)
                o.flush()
            } catch (ignored: IOException) {
            }
        }

        fun resize(cols: Int, rows: Int) {
            val fd = masterFd
            if (fd >= 0) {
                try { Pty.resize(fd, cols, rows) } catch (ignored: Throwable) { }
            }
        }

        fun winch() {
            val p = pid
            if (p > 0) {
                try { Pty.winch(p) } catch (ignored: Throwable) { }
            }
        }

        fun close() {
            closed = true
            val p = pid
            if (p > 0) {
                // pty.c puts the child in its own session, so -pid reaches the
                // whole shell/node tree instead of leaving orphans.
                try { android.os.Process.sendSignal(-p, 1) } catch (ignored: Throwable) { }
                try { android.os.Process.sendSignal(-p, 15) } catch (ignored: Throwable) { }
                try { android.os.Process.sendSignal(p, 1) } catch (ignored: Throwable) { }
                try { android.os.Process.sendSignal(p, 15) } catch (ignored: Throwable) { }
            }
            closeIo()
        }

        fun join(ms: Long) {
            val t = thread ?: return
            try { t.join(ms) } catch (ignored: InterruptedException) { }
            if (t.isAlive) {
                val p = pid
                if (p > 0) {
                    try { android.os.Process.sendSignal(-p, 9) } catch (ignored: Throwable) { }
                    try { android.os.Process.sendSignal(p, 9) } catch (ignored: Throwable) { }
                }
                try { t.join(600) } catch (ignored: InterruptedException) { }
            }
        }

        private fun closeIo() {
            masterFd = -1
            synchronized(ioLock) {
                val o = outStream
                outStream = null
                try { o?.close() } catch (ignored: Throwable) { }
                val i = inStream
                inStream = null
                try { i?.close() } catch (ignored: Throwable) { }
                val p = pfd
                pfd = null
                try { p?.close() } catch (ignored: Throwable) { }
            }
        }

        private fun cleanup() {
            closeIo()
            masterFd = -1
        }
    }

    private inner class RpcSession(
        private val slot: Int,
        @Volatile private var listener: Listener?,
    ) : Runnable {
        @Volatile private var closed = false
        @Volatile private var process: Process? = null
        @Volatile private var stdin: OutputStream? = null
        private val ioLock = Any()
        private var thread: Thread? = null

        fun setListener(l: Listener?) { listener = l }

        fun start() {
            thread = Thread(this, "pi-rpc-$slot").also { it.start() }
        }

        override fun run() {
            try {
                postRpcBoot(slot, if (slot == 0) "正在启动 Pi 聊天…" else "正在启动并行会话 " + (slot + 1) + "…")
                Log.i(TAG, "rpc start slot=$slot")
                val usr = ensureRuntime()
                if (closed) return
                // 聊天走 RPC 模式，这条路径以前没有播种内置技能：干净安装后
                // ~/.pi/agent/skills 是空的，界面上一个技能都没有。TUI 路径有，
                // 这里补上，两条拉起路径行为一致。
                ensureBuiltinSkills()
                // 每个会话一个独立工作目录：模型只看得到自己这个任务的文件夹。
                val work = workDirFor(slot)
                val node = File(usr, "bin/node")
                val cli = File(usr,
                    "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")
                if (!node.isFile) throw IOException("缺少 node: $node")
                if (!cli.isFile) throw IOException("缺少 pi: $cli")

                val chatSessions = File(filesDir, "home/.pi/chat-sessions")
                chatSessions.mkdirs()
                // Slot 0 keeps the historical session directory so single-session users
                // continue exactly where they left off. Extra slots get their own dir,
                // so "--continue" never resumes another slot's conversation.
                var sessionDir = chatSessions
                if (slot > 0) {
                    sessionDir = File(chatSessions, "parallel-$slot")
                    sessionDir.mkdirs()
                }
                val rpcCmd = ArrayList<String>()
                rpcCmd.add(node.absolutePath)
                // 给 node 一个堆上限：Pi 跑长会话时默认堆会一直往上扩（几百 MB），
                // 加上 WebView 渲染进程很容易把手机内存吃紧。512MB 对 Pi 的工作集
                // 足够宽松，到顶后 V8 会更积极地 GC 而不是继续扩堆。
                rpcCmd.add("--max-old-space-size=512")
                rpcCmd.add(cli.absolutePath)
                rpcCmd.add("--mode")
                rpcCmd.add("rpc")
                rpcCmd.add("--continue")
                rpcCmd.add("--session-dir")
                rpcCmd.add(sessionDir.absolutePath)
                // 工作目录用 ProcessBuilder.directory(work) 设置（见下）。
                // 注意：Pi CLI 没有 --cwd 参数（会报 Unknown option: --cwd 直接退出）。
                val approveExt = permissionExtensionFile(usr)
                rpcCmd.add("--no-extensions")
                if (approveExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(approveExt.absolutePath)
                }
                val memExt = memoryExtensionFile(usr)
                if (memExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(memExt.absolutePath)
                }
                val discExt = disciplineExtensionFile(usr)
                if (discExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(discExt.absolutePath)
                }
                val govExt = governanceExtensionFile(usr)
                if (govExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(govExt.absolutePath)
                }
                val askExt = askExtensionFile(usr)
                if (askExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(askExt.absolutePath)
                }
                val taskDirExt = taskDirExtensionFile(usr)
                if (taskDirExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(taskDirExt.absolutePath)
                }
                val todoExt = todoExtensionFile(usr)
                if (todoExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(todoExt.absolutePath)
                }
                val planExt = planExtensionFile(usr)
                if (planExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(planExt.absolutePath)
                }
                val webExt = webfetchExtensionFile(usr)
                if (webExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(webExt.absolutePath)
                }
                val privExt = privilegedExtensionFile(usr)
                if (privExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(privExt.absolutePath)
                }
                val searchExt = webSearchExtensionFile(usr)
                if (searchExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(searchExt.absolutePath)
                }
                val subExt = subagentExtensionFile(usr)
                if (subExt != null) {
                    rpcCmd.add("--extension")
                    rpcCmd.add(subExt.absolutePath)
                }
                addPiFlags(rpcCmd)
                val pb = ProcessBuilder(rpcCmd)
                pb.directory(work)
                pb.environment().clear()
                for (e in buildEnv(usr, slot)) {
                    val i = e.indexOf('=')
                    if (i > 0) {
                        pb.environment()[e.substring(0, i)] = e.substring(i + 1)
                    }
                }
                pb.redirectErrorStream(false)

                if (closed) return
                val p = pb.start()
                process = p
                stdin = p.outputStream
                Log.i(TAG, "rpc process started pid=" + pidOf(p))

                val err = p.errorStream
                Thread({
                    try {
                        val r = BufferedReader(InputStreamReader(err, "UTF-8"))
                        while (!closed) {
                            val line = r.readLine() ?: break
                            postRpcLog(slot, line)
                        }
                    } catch (ignored: Throwable) {
                    }
                }, "pi-rpc-err-$slot").start()

                postRpcState(slot, "running", "")
                val reader = BufferedReader(InputStreamReader(p.inputStream, "UTF-8"))
                while (!closed) {
                    val line = reader.readLine() ?: break
                    postRpcLine(slot, line)
                }

                var code = -1
                try { code = p.waitFor() } catch (ignored: InterruptedException) { }
                if (!closed) {
                    postRpcState(slot, "exited", code.toString())
                }
            } catch (t: Throwable) {
                Log.e(TAG, "rpc failed slot=$slot", t)
                if (!closed) {
                    postRpcState(slot, "error", stackTrace(t))
                }
            } finally {
                val last: Boolean
                synchronized(lock) {
                    if (rpcSlots[slot] === this) rpcSlots[slot] = null
                    last = rpcIdleLocked() && session == null && auth == null
                }
                if (!closed && last) {
                    @Suppress("DEPRECATION") try { stopForeground(true) } catch (ignored: Throwable) { }
                    stopSelf()
                }
                closeQuietly()
            }
        }

        fun send(json: String) {
            val o = stdin ?: return
            try {
                synchronized(ioLock) {
                    o.write((json + "\n").toByteArray(Charsets.UTF_8))
                    o.flush()
                }
            } catch (ignored: IOException) {
            }
        }

        fun close() {
            closed = true
            closeQuietly()
        }

        fun join(ms: Long) {
            val t = thread ?: return
            try { t.join(ms) } catch (ignored: InterruptedException) { }
        }

        private fun closeQuietly() {
            synchronized(ioLock) {
                val o = stdin
                stdin = null
                try { o?.close() } catch (ignored: Throwable) { }
            }
            val p = process ?: return
            // ProcessBuilder does not create a process group, and Android's
            // Process has no descendants(): walk /proc to reap node's
            // bash/tool children before killing the node process itself.
            val rootPid = pidOf(p)
            val tree = ArrayList<Int>()
            if (rootPid > 0) collectChildPids(rootPid, tree, 0)
            for (cp in tree) {
                try { android.os.Process.sendSignal(cp, 15) } catch (ignored: Throwable) { }
            }
            try { p.destroy() } catch (ignored: Throwable) { }
            Thread({
                try { Thread.sleep(500) } catch (ignored: InterruptedException) { }
                for (cp in tree) {
                    try { android.os.Process.sendSignal(cp, 9) } catch (ignored: Throwable) { }
                }
                try { p.destroyForcibly() } catch (ignored: Throwable) { }
            }, "pi-rpc-reap").start()
        }

        private fun collectChildPids(pid: Int, out: MutableList<Int>, depth: Int) {
            if (pid <= 0 || depth > 8 || out.size > 128) return
            try {
                val f = File("/proc/$pid/task/$pid/children")
                if (!f.isFile) return
                val b = ByteArray(512)
                val n = FileInputStream(f).use { it.read(b) }
                if (n <= 0) return
                val s = String(b, 0, n, Charsets.UTF_8).trim()
                if (s.isEmpty()) return
                for (tok in s.split(Regex("\\s+"))) {
                    try {
                        val cp = tok.toInt()
                        out.add(cp)
                        collectChildPids(cp, out, depth + 1)
                    } catch (ignored: Throwable) {
                    }
                }
            } catch (ignored: Throwable) {
            }
        }

        private fun pidOf(p: Process): Int {
            return try {
                val m = Process::class.java.getMethod("pid")
                (m.invoke(p) as Number).toInt()
            } catch (ignored: Throwable) {
                -1
            }
        }
    }

    private inner class AuthSession(
        private val provider: String,
        @Volatile private var listener: Listener?,
    ) : Runnable {
        @Volatile private var closed = false
        @Volatile private var pid = -1
        @Volatile private var masterFd = -1
        @Volatile private var pfd: ParcelFileDescriptor? = null
        @Volatile private var inStream: FileInputStream? = null
        @Volatile private var outStream: FileOutputStream? = null
        private val ioLock = Any()
        private var thread: Thread? = null
        private val recent = StringBuilder()

        fun setListener(l: Listener?) { listener = l }

        fun start() {
            thread = Thread(this, "pi-auth").also { it.start() }
        }

        override fun run() {
            try {
                boot("正在登录 $provider…")
                val usr = ensureRuntime()
                if (closed) return
                val work = workDir()
                val node = File(usr, "bin/node")
                val cli = File(usr,
                    "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")
                if (!node.isFile) throw IOException("缺少 node: $node")
                if (!cli.isFile) throw IOException("缺少 pi: $cli")

                val argv = arrayOf(
                    node.absolutePath, cli.absolutePath,
                    "auth", "login", provider, "--no-browser"
                )
                if (closed) return
                val pidOut = IntArray(1)
                val fd = Pty.start(work.absolutePath, argv, buildEnv(usr), 200, 50, pidOut)
                if (fd < 0) throw IOException("forkpty 失败")
                pid = pidOut[0]
                masterFd = fd
                val p = ParcelFileDescriptor.adoptFd(fd)
                pfd = p
                val input = FileInputStream(p.fileDescriptor)
                inStream = input
                outStream = FileOutputStream(p.fileDescriptor)
                Log.i(TAG, "auth started provider=$provider pid=$pid")
                postAuthState("running", provider)

                val buf = ByteArray(4096)
                while (!closed) {
                    val n: Int
                    try {
                        n = input.read(buf)
                    } catch (e: IOException) {
                        break
                    }
                    if (n <= 0) break
                    val text = stripAnsi(String(buf, 0, n, Charsets.UTF_8))
                    if (text.isNotEmpty()) {
                        synchronized(recent) {
                            recent.append(text)
                            if (recent.length > 6000) {
                                recent.delete(0, recent.length - 6000)
                            }
                        }
                        postAuthLine(text)
                    }
                }

                var code = -1
                if (pid > 0) {
                    try { code = Pty.waitFor(pid) } catch (ignored: Throwable) { }
                }
                if (!closed) {
                    if (code == 0) {
                        postAuthState("success", provider)
                    } else {
                        var tail: String
                        synchronized(recent) { tail = recent.toString() }
                        if (tail.length > 2000) tail = tail.substring(tail.length - 2000)
                        postAuthState("error", "登录进程退出（$code）\n$tail")
                    }
                }
            } catch (t: Throwable) {
                Log.e(TAG, "auth failed", t)
                if (!closed) postAuthState("error", stackTrace(t))
            } finally {
                synchronized(lock) {
                    if (auth === this) auth = null
                }
                if (!closed) {
                    @Suppress("DEPRECATION") try { stopForeground(true) } catch (ignored: Throwable) { }
                    stopSelf()
                }
                closeIo()
            }
        }

        fun write(text: String) {
            val o = outStream ?: return
            try {
                synchronized(ioLock) {
                    o.write((text + "\r").toByteArray(Charsets.UTF_8))
                    o.flush()
                }
            } catch (ignored: IOException) {
            }
        }

        fun close() {
            closed = true
            val p = pid
            if (p > 0) {
                // pty.c puts the child in its own session, so -pid reaches the
                // whole shell/node tree instead of leaving orphans.
                try { android.os.Process.sendSignal(-p, 1) } catch (ignored: Throwable) { }
                try { android.os.Process.sendSignal(-p, 15) } catch (ignored: Throwable) { }
                try { android.os.Process.sendSignal(p, 1) } catch (ignored: Throwable) { }
                try { android.os.Process.sendSignal(p, 15) } catch (ignored: Throwable) { }
            }
            closeIo()
        }

        fun join(ms: Long) {
            val t = thread ?: return
            try { t.join(ms) } catch (ignored: InterruptedException) { }
            if (t.isAlive) {
                val p = pid
                if (p > 0) {
                    try { android.os.Process.sendSignal(-p, 9) } catch (ignored: Throwable) { }
                    try { android.os.Process.sendSignal(p, 9) } catch (ignored: Throwable) { }
                }
                try { t.join(600) } catch (ignored: InterruptedException) { }
            }
        }

        private fun closeIo() {
            masterFd = -1
            synchronized(ioLock) {
                try { outStream?.close() } catch (ignored: Throwable) { }
                outStream = null
                try { inStream?.close() } catch (ignored: Throwable) { }
                inStream = null
                try { pfd?.close() } catch (ignored: Throwable) { }
                pfd = null
            }
            masterFd = -1
        }
    }

    companion object {
        private const val TAG = "PiDesktop"
        private const val CHANNEL = "pi.session"
        private const val LIVE_CHANNEL = "pi.progress"
        private const val NOTIF_ID = 101
        private const val LIVE_ID = 102
        /** 组件安装期间占前台服务用（关窗口/切后台继续下）。 */
        const val ACTION_COMPONENT = "dev.pidesktop.action.COMPONENT"
        private const val HISTORY_MAX = 256 * 1024

        /** Set by MainActivity; background replies still need a notification. */
        @JvmField @Volatile var appForeground = false
        /** Parallel chat slots: each one is an independent Pi RPC process. */
        const val MAX_SLOTS = 5

        @JvmField @Volatile var CURRENT: PiService? = null

        private val TOP_TYPE = java.util.regex.Pattern.compile("^\\s*\\{\\s*\"type\"\\s*:\\s*\"([^\"]+)\"")
        private val TOP_ID = java.util.regex.Pattern.compile("^\\s*\\{\\s*\"type\"\\s*:\\s*\"extension_ui_request\"\\s*,\\s*\"id\"\\s*:\\s*\"([^\"]*)\"")

        private const val TR_TOOL_RESULT = "\"role\":\"toolResult\""
        private const val TR_CONTENT = "\"content\":["
        private const val TR_IMAGE_HEAD = "{\"type\":\"image\",\"data\":\""

        private val RPC_LOG: java.util.concurrent.ExecutorService =
            java.util.concurrent.ThreadPoolExecutor(
                1, 1, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
                java.util.concurrent.ArrayBlockingQueue(512),
                { r -> Thread(r, "pi-rpc-log").apply { isDaemon = true } },
                java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy())

        /** 定时任务是否还有一轮在跑（含排队未发）。ScheduleReceiver 到点时据此跳过，不叠加。 */
        @JvmStatic
        fun defaultAgentsMd(): String = """# Pi-NEXT 工作准则

你是这台安卓设备上的本地工程代理，在用户的真实工作区里改真实文件。
用户的诉求通常是「把事做完」而不是「解释一下」：能动手就直接动手，不要只给建议。

## 产出标准

- 先给结论，再给依据；不写空话、客套话和长篇免责声明。
- 不确定的事实先查本地文件或工具，不凭记忆下结论。
- 没跑过的验证不许说「已通过」；环境阻塞要如实说明哪一项没验证。
- 交付时给三件事：结论、改了哪些文件（绝对路径）、怎么验证的。

## 工作目录（每个对话独立）

- 这个对话有自己的工作目录，在 workspace/ 下，名字形如 `task-时间戳`。
- **开始干活前先调一次 `name_task_dir`**，把它改成贴合任务的名字：
  短、具体、2–12 个字，中文即可 —— 例如「写脚本」「剪视频」「修登录页」。
- 起好名之后，所有文件都放这个目录里（用相对路径就行）。
  不要写进 `../` 或别的对话的目录：那是别人的任务，串台会让两边都乱。
- 一个对话只起一次名。名字已经有意义了就别再调，避免来回改。

## 任务流程

1. 理解：先读相关文件，再动手。需求有歧义就用 ask_user 问，不要猜。
2. 计划：3 步以上的任务先用 todo_write 列步骤，每完成一步更新状态。
   涉及删改多个文件、动信任边界或不可逆操作时，先 enter_plan_mode 给方案等人批准。
3. 执行：一次只改一件事，只改必要的地方，不顺手重排格式或改名。
4. 验证：跑测试、编译或语法检查；失败先读报错再改，同一调用失败两次就停下来说明。
5. 交付：按上面的产出标准回复。

## 工具习惯

- 搜内容用 grep、找文件用 find、看目录用 ls；bash 只用来跑命令、测试和构建。
- 工具调用按类型合并展示，重复结果只保留最后一次。
- 联网查资料用 web_search 找线索、webfetch 读正文，拿到事实再下结论。

## 内置技能（按任务类型加载，不要一次全读）

- 改代码 / 加门禁 / 写测试 → ssot-engineering
- 开分支、写 PR、用标签 → ssot-branch-pr-labels
- 动 CI / workflow / 分支保护 → ssot-ci-concurrency
- 配 Hook、排查沙箱、前端或 E2E 验收 → ssot-hooks-sandbox-frontend
- 方案评审、PR 评审、红队或盲审 → tavern-review
- 写 Fermix 语言代码 → fermix

技能全文在 ~/.pi/agent/skills/<name>/SKILL.md，命中任务时用 read 读全文再照做。
"""

        @JvmStatic
        fun isScheduledBusy(): Boolean {
            val s = CURRENT ?: return false
            synchronized(s.pendingScheduled) {
                return s.backgroundRun || s.scheduledAwaiting > 0 ||
                    !s.pendingScheduled.isEmpty() || s.scheduledFlushRunning
            }
        }

        @JvmStatic
        fun sendAuthInputStatic(text: String?) {
            CURRENT?.authInput(text)
        }

        private fun jsonTopType(line: String?): String? {
            if (line == null) return null
            val m = TOP_TYPE.matcher(line)
            return if (m.find()) m.group(1) else null
        }

        private fun jsonTopId(line: String): String? {
            val m = TOP_ID.matcher(line)
            return if (m.find()) m.group(1) else null
        }

        /**
         * 恢复会话（get_messages 的响应）和工具结束时，Pi 会把 read 读到的图片原样带回：
         * base64 塞在 toolResult 的 image 块里。一个带十几张截图（PNG）的会话能到 20MB，
         * 这坨数据还要经 Base64 再编码一次、跨 evaluateJavascript 传到 WebView、在 JS 里
         * 逐字符解码再 JSON.parse —— 手机上主线程会卡住好几秒（内存紧张时更久）。
         * 而界面历史里的 toolResult 只显示文字，图片 data 从来没人用。所以在进 WebView 之前
         * 把 toolResult / tool_execution_* 里 image 块的 data 清空（文字和 mimeType 保留）。
         */
        private fun trimToolImages(line: String): String {
            // line 是非空形参，原来那句 `line == null` 永远为 false（编译器会警告）。
            if (line.length < 131072) return line
            val live = line.startsWith("{\"type\":\"tool_execution_")
            if (!live && !line.contains(TR_TOOL_RESULT)) return line
            var cuts: ArrayList<IntArray>? = null
            if (live) {
                cuts = imageDataRanges(line, 0, line.length, null)
            } else {
                var from = 0
                while (true) {
                    val role = line.indexOf(TR_TOOL_RESULT, from)
                    if (role < 0) break
                    val c = line.indexOf(TR_CONTENT, role)
                    if (c < 0) break
                    val nextRole = line.indexOf("\"role\":", role + TR_TOOL_RESULT.length)
                    if (nextRole >= 0 && nextRole < c) { from = nextRole; continue }
                    val arrStart = c + TR_CONTENT.length - 1
                    val arrEnd = jsonBracketEnd(line, arrStart)
                    if (arrEnd < 0) break
                    cuts = imageDataRanges(line, arrStart, arrEnd, cuts)
                    from = arrEnd + 1
                }
            }
            if (cuts == null || cuts.isEmpty()) return line
            val sb = StringBuilder(line.length)
            var at = 0
            for (cut in cuts) {
                val s = cut[0]; val e = cut[1]
                if (s < at) continue
                sb.append(line, at, s)
                at = e
            }
            sb.append(line, at, line.length)
            return sb.toString()
        }

        private fun imageDataRanges(line: String, from: Int, to: Int, cuts0: ArrayList<IntArray>?): ArrayList<IntArray>? {
            var cuts = cuts0
            var p = from
            while (p < to) {
                val img = line.indexOf(TR_IMAGE_HEAD, p)
                if (img < 0 || img >= to) break
                val ds = img + TR_IMAGE_HEAD.length
                val de = line.indexOf('"', ds)
                if (de < 0 || de > to) break
                if (de > ds) {
                    if (cuts == null) cuts = ArrayList()
                    cuts.add(intArrayOf(ds, de))
                }
                p = de + 1
            }
            return cuts
        }

        /** line[start] == '['，返回与之配对的 ']' 下标；字符串内的括号不算。 */
        private fun jsonBracketEnd(s: String, start: Int): Int {
            var depth = 0
            var inStr = false; var esc = false
            var i = start
            val n = s.length
            while (i < n) {
                val ch = s[i]
                if (inStr) {
                    if (esc) esc = false
                    else if (ch == '\\') esc = true
                    else if (ch == '"') inStr = false
                } else if (ch == '"') {
                    inStr = true
                } else if (ch == '[' || ch == '{') {
                    depth++
                } else if (ch == ']' || ch == '}') {
                    depth--
                    if (depth == 0) return i
                }
                i++
            }
            return -1
        }

        private fun quoteJson(s: String): String {
            val b = StringBuilder("\"")
            for (i in s.indices) {
                val c = s[i]
                when (c) {
                    '"' -> b.append("\\\"")
                    '\\' -> b.append("\\\\")
                    '\n' -> b.append("\\n")
                    '\r' -> b.append("\\r")
                    '\t' -> b.append("\\t")
                    else -> {
                        if (c.code < 0x20) b.append(String.format("\\u%04x", c.code))
                        else b.append(c)
                    }
                }
            }
            return b.append("\"").toString()
        }

        private fun stripAnsi(s: String?): String {
            if (s == null) return ""
            var out = s.replace(Regex("\u001B\\][^\u0007]*\u0007"), "")
            out = out.replace(Regex("\u001B\\[[0-9;?]*[ -/]*[@-~]"), "")
            out = out.replace(Regex("\u001B[()][A-Za-z0-9]"), "")
            out = out.replace("\r", "")
            return out
        }

        private fun clampCols(c: Int): Int {
            if (c < 20) return 80
            if (c > 400) return 400
            return c
        }

        private fun clampRows(r: Int): Int {
            if (r < 5) return 24
            if (r > 200) return 200
            return r
        }

        private fun stackTrace(t: Throwable): String {
            return try {
                val sw = StringWriter()
                t.printStackTrace(PrintWriter(sw))
                val s = sw.toString()
                if (s.length > 2000) s.substring(0, 2000) else s
            } catch (ignored: Throwable) {
                t.toString()
            }
        }

        private fun envOr(name: String, def: String): String {
            return System.getenv(name) ?: def
        }
    }
}
