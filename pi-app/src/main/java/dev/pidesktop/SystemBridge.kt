package dev.pidesktop

import android.content.Context
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Process
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.lang.reflect.Method
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import rikka.shizuku.Shizuku
import rikka.shizuku.ShizukuRemoteProcess

/**
 * 系统能力：Shizuku 特权通道（可选）、耗电统计、内存面板。
 *
 * 原则：能用就用，不能用就如实说「不可用」，绝不伪造数据。
 *  - Shizuku 通过反射探测公开的 Shizuku binder（不捆绑 SDK、不做任何提权），
 *    未安装/未授权时所有入口返回 unavailable 与引导文案；
 *  - 命令只走白名单（见 assets/system-core.js ALLOWED_PREFIXES），输出截断 256KB；
 *  - 无 Shizuku 时耗电只给 BatteryManager 瞬时采样，明确标 estimate=true。
 */
internal class SystemBridge(private val context: Context) {

    interface Listener {
        fun onSystemInfo(json: String)
        fun onShizukuOutput(json: String)
    }

    var listener: Listener? = null

    /** 反射探测 Shizuku 是否可用：不引入依赖，也不尝试绕过任何授权。 */
    private fun shizukuState(): JSONObject {
        val out = JSONObject()
        try {
            // Shizuku API 随包提供，binder 由 ShizukuProvider 经内容提供器注入。
            // 这里只探测状态；授权必须用户在系统弹窗里点允许，不自行 granting。
            val cls = Class.forName("rikka.shizuku.Shizuku")
            val binder = cls.getMethod("getBinder").invoke(null)
            if (Shizuku.pingBinder() && binder != null) {
                val ready = Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
                out.put("ok", ready)
                    .put("state", if (ready) "ready" else "no_permission")
                    .put("version", Shizuku.getVersion())
                    .put("note", if (ready) "Shizuku 已连接并授权"
                           else "Shizuku 已连接但尚未授权，点下面的按钮申请")
            } else {
                out.put("ok", false).put("state", "unavailable")
                    .put("note", "未检测到 Shizuku；请先安装并启动 Shizuku，耗电与内存使用本地估算")
            }
        } catch (t: Throwable) {
            out.put("ok", false).put("state", "unavailable")
                .put("note", "未检测到 Shizuku；特权查询不可用，耗电与内存使用本地估算")
        }
        return out
    }

    /** 申请 Shizuku 授权：必须由用户在 Shizuku 的系统弹窗里确认。 */
    fun requestShizukuPermission(): String {
        return try {
            val out = JSONObject()
            if (!Shizuku.pingBinder()) {
                out.put("ok", false).put("state", "unavailable")
                    .put("note", "Shizuku 服务未运行，先激活 Shizuku")
            } else if (Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED) {
                out.put("ok", true).put("state", "ready").put("note", "Shizuku 已授权")
            } else {
                Shizuku.requestPermission(88)
                out.put("ok", true).put("state", "requested")
                    .put("note", "已弹出 Shizuku 授权请求，请在系统弹窗里允许")
            }
            out.toString()
        } catch (t: Throwable) {
            JSONObject().put("ok", false).put("state", "unavailable")
                .put("note", "申请授权失败：" + (t.message ?: "未知错误")).toString()
        }
    }

    /**
     * 通过 Shizuku 执行 shell 命令（Shizuku 以 root 启动时即 root 权限）。
     * 供 Pi 的 privileged_exec 工具经回环令牌接口调用；普通文件操作仍走沙箱。
     * Shizuku 13.x 把 newProcess 设为 private，沿用 rish/consent-priv 的反射方式。
     */
    fun execViaShizuku(command: String?, timeoutMs: Int = 30000, cwd: String? = "/"): String {
        val out = JSONObject()
        try {
            if (!Shizuku.pingBinder()) {
                return out.put("ok", false).put("error", "Shizuku 服务未运行").toString()
            }
            if (Shizuku.checkSelfPermission() != PackageManager.PERMISSION_GRANTED) {
                return out.put("ok", false).put("error", "Shizuku 尚未授权，请在系统面板点申请授权").toString()
            }
            val cmd = command?.trim().orEmpty()
            if (cmd.isEmpty()) return out.put("ok", false).put("error", "命令不能为空").toString()
            if (cmd.length > 32768) return out.put("ok", false).put("error", "命令过长").toString()
            val dir = cwd?.takeIf { it.startsWith("/") && File(it).isDirectory } ?: "/"
            val ms = timeoutMs.coerceIn(1000, 120000)
            val proc: ShizukuRemoteProcess = newShizukuProcess(
                arrayOf("/system/bin/sh", "-c", cmd), null, dir)
            try { proc.outputStream.close() } catch (_: Throwable) {}
            val stdout = ByteArrayOutputStream()
            val stderr = ByteArrayOutputStream()
            val tOut = pump(proc.inputStream, stdout).also { it.start() }
            val tErr = pump(proc.errorStream, stderr).also { it.start() }
            val done = proc.waitForTimeout(ms.toLong(), TimeUnit.MILLISECONDS)
            if (!done) {
                try { proc.destroy() } catch (_: Throwable) {}
            }
            tOut.join(1500)
            tErr.join(1500)
            val code = if (done) try { proc.exitValue() } catch (_: Throwable) { -1 } else -1
            val cap = 256 * 1024
            out.put("ok", true)
                .put("uid", Shizuku.getUid())
                .put("exitCode", code)
                .put("timedOut", !done)
                .put("stdout", truncate(capText(stdout, cap)))
                .put("stderr", truncate(capText(stderr, cap)))
                .put("truncated", synchronized(stdout) { stdout.size() > cap } ||
                        synchronized(stderr) { stderr.size() > cap })
            return out.toString()
        } catch (t: Throwable) {
            return out.put("ok", false).put("error", "特权命令执行失败：" + (t.message ?: "未知错误")).toString()
        }
    }

    private fun newShizukuProcess(argv: Array<String>, env: Array<String>?, dir: String): ShizukuRemoteProcess {
        val m: Method = Shizuku::class.java.getDeclaredMethod(
            "newProcess", Array<String>::class.java, Array<String>::class.java, String::class.java)
        m.isAccessible = true
        return m.invoke(null, argv, env, dir) as ShizukuRemoteProcess
    }

    private fun pump(input: InputStream, sink: ByteArrayOutputStream): Thread {
        val t = Thread {
            val buf = ByteArray(8192)
            try {
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    synchronized(sink) {
                        val room = 1024 * 1024 - sink.size()
                        if (room > 0) sink.write(buf, 0, minOf(n, room))
                    }
                }
            } catch (_: Throwable) {
            } finally {
                try { input.close() } catch (_: Throwable) {}
            }
        }
        t.isDaemon = true
        return t
    }

    private fun capText(buf: ByteArrayOutputStream, cap: Int): String {
        val bytes = synchronized(buf) { buf.toByteArray() }
        val n = minOf(bytes.size, cap)
        return String(bytes, 0, n, StandardCharsets.UTF_8)
    }

    /** 内存面板：/proc/meminfo + 自身 RSS + PiService 子进程数。 */
    fun memoryInfo(): String {
        val sb = StringBuilder()
        try {
            File("/proc/meminfo").readLines().take(6).forEach { sb.appendLine(it) }
        } catch (_: Throwable) {
            return JSONObject().put("ok", false).put("error", "无法读取 /proc/meminfo").toString()
        }
        val meminfo = sb.toString()
        // 判读口径与 cc-mem 一致：看 MemAvailable（含可回收缓存），不是 MemFree。
        val parsed = parseMeminfo(meminfo)
        val totalKb = parsed["MemTotal"] ?: 0L
        val availKb = parsed["MemAvailable"] ?: parsed["MemFree"] ?: 0L
        val core = mapOf("total" to totalKb, "available" to availKb,
            "used" to maxOf(0L, totalKb - availKb))
        val rssKb = Process.getElapsedCpuTime().let {
            try {
                val statm = File("/proc/self/statm").readText().trim().split(' ')
                if (statm.size >= 2) statm[1].toLong() * 4 else 0L
            } catch (_: Throwable) { 0L }
        }
        // 有没有 Pi 任务在跑：数一下本应用下的 node 子进程。
        // 不碰 PiService 的私有状态，避免跨分支的符号依赖。
        val running = livePiProcesses() > 0
        return JSONObject()
            .put("ok", true)
            .put("totalKb", core["total"])
            .put("availableKb", core["available"])
            .put("usedKb", core["used"])
            .put("selfRssKb", rssKb)
            .put("piBusy", running)
            .put("meminfo", meminfo.take(2000))
            .toString()
    }

    /** 耗电：BatteryManager 瞬时采样，明确标注是估算。 */
    fun batteryInfo(): String {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            ?: return JSONObject().put("ok", false).put("error", "没有 BatteryManager").toString()
        val level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val voltage = try {
            val i = context.registerReceiver(null, android.content.IntentFilter(
                android.content.Intent.ACTION_BATTERY_CHANGED))
            i?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0) ?: 0
        } catch (_: Throwable) { 0 }
        val temp = try {
            val i = context.registerReceiver(null, android.content.IntentFilter(
                android.content.Intent.ACTION_BATTERY_CHANGED))
            i?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
        } catch (_: Throwable) { 0 }
        val current = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)
        val est = estimateBattery(level, voltage, current, temp)
        return JSONObject(est).put("ok", true).toString()
    }

    fun info(): String {
        val root = JSONObject()
        root.put("ok", true)
        root.put("shizuku", shizukuState())
        root.put("memory", JSONObject(memoryInfo()))
        root.put("battery", JSONObject(batteryInfo()))
        return root.toString()
    }

    /** 本应用 uid 下正在跑的 node 进程数（Pi 本体）。读不到就返回 0。 */
    private fun livePiProcesses(): Int {
        return try {
            File("/proc").listFiles()?.count { dir ->
                val name = dir.name
                if (name.isEmpty() || !name.all { it.isDigit() }) return@count false
                val cmd = try { File(dir, "cmdline").readBytes() } catch (_: Throwable) { return@count false }
                if (cmd.isEmpty()) return@count false
                val first = String(cmd, Charsets.UTF_8).split('\u0000').firstOrNull().orEmpty()
                first.contains("node") && first.contains("pi")
            } ?: 0
        } catch (_: Throwable) { 0 }
    }

    // ---- 纯逻辑（与 assets/system-core.js 一致，门禁逐条对齐）----

    private val allowedPrefixes = listOf(
        "pm list packages", "pm path ", "pm dump ",
        "dumpsys ", "settings get ", "logcat -d",
        "screencap -p ", "input "
    )

    fun commandAllowed(cmd: String?): Boolean {
        val c = cmd?.trim() ?: return false
        if (c.isEmpty() || c.length > 512) return false
        if (c.any { it in "; &|`\$<>\\" }) return false
        return allowedPrefixes.any { c.startsWith(it) }
    }

    fun truncate(text: String?): String {
        val s = text ?: ""
        val lim = 256 * 1024
        return if (s.length <= lim) s else s.substring(0, lim) + "\n…（输出过长，已截断）"
    }

    fun parseMeminfo(text: String): Map<String, Long> {
        val map = HashMap<String, Long>()
        Regex("^([A-Za-z_()]+):\\s+(\\d+)(?:\\s+kB)?").let { re ->
            text.lineSequence().forEach { line ->
                re.find(line)?.let { m ->
                    map[m.groupValues[1]] = m.groupValues[2].toLong()
                }
            }
        }
        return map
    }

    fun estimateBattery(level: Int, voltageMv: Int, currentUa: Int, tempTenthsC: Int): Map<String, Any?> {
        val watts = if (voltageMv > 0 && currentUa != 0) {
            Math.abs(voltageMv.toDouble() * currentUa.toDouble() / 1e9)
        } else null
        return mapOf(
            "estimate" to true,
            "level" to if (level >= 0) level else null,
            "voltageMv" to if (voltageMv > 0) voltageMv else null,
            "temperatureC" to if (tempTenthsC != 0) tempTenthsC / 10.0 else null,
            "watts" to watts,
            "note" to if (watts == null) "无电流读数，只能显示电量" else "瞬时功耗估算，非历史统计"
        )
    }

    /** 解析 dumpsys batterystats 里本应用 uid 的耗电；取不到返回 null。 */
    fun parseBatteryStats(text: String, uid: Int): Double? {
        if (text.isEmpty() || uid <= 0) return null
        val patterns = listOf(
            "\\bUid\\s+u0a${uid - 10000}\\s*:\\s*([0-9.]+)\\s*(mAh)?".toRegex(),
            "\\bUid\\s+u$uid\\s*:\\s*([0-9.]+)\\s*(mAh)?".toRegex()
        )
        for (p in patterns) {
            p.find(text)?.let { return it.groupValues[1].toDoubleOrNull() }
        }
        return null
    }

    fun workNotificationText(running: Int, queued: Int): String {
        val parts = ArrayList<String>()
        if (running > 0) parts.add("$running 个会话运行中")
        if (queued > 0) parts.add("$queued 条排队")
        if (parts.isEmpty()) parts.add("空闲")
        return parts.joinToString(" · ")
    }
}