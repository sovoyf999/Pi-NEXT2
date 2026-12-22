package dev.pidesktop

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.Paths
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/**
 * Termux 软件包安装器。
 *
 * 为什么单独一个类而不是塞进 ComponentInstaller：两者的产物形态不同。
 * ComponentInstaller 装的是「解压到一个私有目录、靠 bin 字段暴露单个可执行文件」，
 * 而 Termux 的 .deb 解出来是完整的前缀树（bin/ lib/ share/ …），必须合并进
 * 现有的 usr/ 才能被 PATH 找到，而且要重写 ELF 里的 RUNPATH 才能加载本机的库。
 *
 * 三条硬规矩：
 *   1. 只装清单里的包（`termux-packages.json`），清单项必须有 https URL 与 sha256；
 *   2. 先校验哈希再解包，对不上就删掉，一个字节都不落地；
 *   3. 解包先写 staging，全部成功再合并；失败把 staging 整个删掉。
 *
 * 前缀重写：Termux 的包把 `/data/data/com.termux/files` 写死在 ELF 的 RUNPATH、
 * 数据文件与 shebang 里。本应用的 filesDir 是 `/data/user/0/<pkg>/files`，
 * 长度不一样，不能直接替换。
 *
 * 解法是在 `/data/data/<pkg>/` 下放一个「等长软链名」：把 `<pkg>` 的长度补到
 * 与 `com.termux` 一样的 10 字节（applicationId 是 `dev.tau`，改用
 * `/data/data/dev.tau/xxxxxxxx` 共 27 字节，正好与 `/data/data/com.termux/files`
 * 同长），软链 `xxxxxxxx -> files`，然后把二进制里的 27 字节前缀原地替换成这个别名。
 * 长度不变 => ELF 布局、偏移全都不用动；解析后又落回真实的 filesDir。
 */
internal class TermuxPackages(private val context: Context) {

    interface Listener {
        fun progress(id: String, phase: String, done: Long, total: Long, message: String)
        fun finished(id: String, ok: Boolean, message: String)
    }

    companion object {
        private const val TAG = "PiTermuxPkg"
        private const val MAX_DOWNLOAD = 512L * 1024 * 1024
        // ghc 的 deb 只有 226 MB，但 data.tar 里单个 .p.a 静态库就有 797 MB，
        // 解压总量约 2.81 GB、19318 个条目。以前把下载上限 512 MB 当成单条目
        // 上限、总解压上限 2 GB，ghc 一到 512 MB 就报「单个条目过大」。
        // 三个上限各管各的，别再复用下载上限当解压上限。
        private const val MAX_ENTRY = 1024L * 1024 * 1024
        private const val MAX_UNPACKED = 6L * 1024 * 1024 * 1024
        private const val MAX_ENTRIES = 100000
        private const val CONNECT_TIMEOUT = 30000
        private const val READ_TIMEOUT = 180000
        /** 清单里所有包的 url 都以这个清华前缀开头；换源时只替换前缀。 */
        private const val TUNA_BASE = "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/"
        private const val PREFETCH_DIR = "termux-prefetch"

        /** Termux 包里写死的路径前缀（27 字节）。 */
        private const val FROM_FILES = "/data/data/com.termux/files"
        private const val FROM_ROOT = "/data/data/com.termux"

        private val ID_RE = Regex("^[a-z0-9][a-z0-9+.-]{0,63}$")
        private val SHA_RE = Regex("^[0-9a-f]{64}$")

        fun usrDir(context: Context): File = File(context.filesDir, "usr")
        fun registryFile(context: Context): File = File(usrDir(context), "var/lib/pi-termux/installed.json")
    }

    private val running = ConcurrentHashMap<String, Boolean>()
    /** 预取中的包（避免同一包被重复下载）。 */
    private val prefetching = ConcurrentHashMap<String, Boolean>()

    // ---------------- 清单 ----------------

    /**
     * 读取 assets/termux-packages.json。
     *
     * 清单分两组：
     *   - required：必装基础库（其它包要用的共享库）；
     *   - optional：可选工具，用户自己勾。
     * 每一项都带 url / sha256 / size / requires，缺一不可安装。
     */
    fun manifest(): String {
        return try {
            val out = JSONArray()
            for (e in normalizedPackages()) out.put(e)
            if (out.length() == 0) return err("清单里没有任何可安装的包")
            JSONObject()
                .put("ok", true)
                .put("packages", out)
                .put("installed", installed())
                .put("aliasOk", aliasPath() != null)
                .toString()
        } catch (t: Throwable) {
            err("读取软件包清单失败：" + t.message)
        }
    }

    private fun normalizedPackages(): List<JSONObject> {
        val raw = context.assets.open("termux-packages.json").bufferedReader().use { it.readText() }
        val root = JSONObject(raw)
        val out = ArrayList<JSONObject>()
        val seen = HashSet<String>()
        for (key in listOf("required", "optional")) {
            val arr = root.optJSONArray(key) ?: continue
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val n = normalize(o) ?: continue
                val id = n.getString("id")
                if (!seen.add(id)) continue
                n.put("group", key)
                out.add(n)
            }
        }
        return out
    }

    private fun normalize(o: JSONObject): JSONObject? {
        val id = o.optString("id", "").trim()
        if (!ID_RE.matches(id)) return null
        val url = o.optString("url", "").trim()
        if (!url.startsWith("https://", true)) return null
        if (url.any { it.isWhitespace() || it == '"' || it == '\'' || it == '<' || it == '>' || it == '\\' }) return null
        val sha = o.optString("sha256", "").trim().lowercase()
        if (!SHA_RE.matches(sha)) return null
        val size = o.optLong("size", 0)
        if (size < 0 || size > MAX_DOWNLOAD) return null
        val requires = JSONArray()
        val req = o.optJSONArray("requires")
        if (req != null) {
            for (j in 0 until req.length()) {
                val dep = req.optString(j, "")
                if (!ID_RE.matches(dep) || dep == id) return null
                requires.put(dep)
            }
        }
        return JSONObject()
            .put("id", id)
            .put("name", o.optString("name", id))
            .put("desc", o.optString("desc", ""))
            .put("cat", o.optString("cat", ""))
            .put("version", o.optString("version", ""))
            .put("url", url)
            .put("sha256", sha)
            .put("size", size)
            .put("requires", requires)
    }

    // ---------------- 路径别名 ----------------

    /**
     * 算出与 `/data/data/com.termux/files` 等长（27 字节）的别名路径，
     * 形如 `/data/data/<pkg>/<x 补位>`。只计算，不落盘。
     */
    private fun aliasPath(): String? {
        val files = context.filesDir
        val pkg = files.parentFile?.name ?: return null
        if (pkg.isEmpty()) return null
        val prefix = "/data/data/$pkg/"
        val padLen = FROM_FILES.length - prefix.length
        if (padLen < 1) return null
        val alias = prefix + "x".repeat(padLen)
        return if (alias.length == FROM_FILES.length) alias else null
    }

    /**
     * 确保 `/data/user/0/<pkg>/<x 补位>` 是指向 `files` 的软链。
     * 同名却是个真实文件/目录时不抢，直接失败。
     */
    private fun ensureAlias(): String? {
        val alias = aliasPath() ?: return null
        val files = context.filesDir
        val padName = alias.substring(alias.lastIndexOf('/') + 1)
        val link = File(files.parentFile, padName)
        return try {
            val lp = link.toPath()
            if (Files.isSymbolicLink(lp)) {
                val t = Files.readSymbolicLink(lp).toString()
                if (t == "files" || t == files.absolutePath) return alias
                Files.delete(lp)
            } else if (link.exists()) {
                return null
            }
            Files.createSymbolicLink(lp, Paths.get("files"))
            alias
        } catch (t: Throwable) {
            Log.w(TAG, "alias create failed", t)
            null
        }
    }

    // ---------------- 登记表 ----------------

    fun installed(): JSONObject {
        val f = registryFile(context)
        if (!f.isFile) return JSONObject()
        return try { JSONObject(f.readText()) } catch (t: Throwable) { JSONObject() }
    }

    private fun writeRegistry(obj: JSONObject) {
        val f = registryFile(context)
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, "installed.json.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(obj.toString().toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        if (!tmp.renameTo(f)) { tmp.delete(); throw IllegalStateException("登记表写入失败") }
    }

    fun isBusy(id: String): Boolean = running.containsKey(id)

    // ---------------- 镜像源 ----------------

    /** 清单里的镜像源；解析失败时退回只有清华源。 */
    private fun mirrorList(): List<JSONObject> {
        val out = ArrayList<JSONObject>()
        try {
            val raw = context.assets.open("termux-packages.json").bufferedReader().use { it.readText() }
            val arr = JSONObject(raw).optJSONArray("mirrors")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val id = o.optString("id", "").trim()
                    val name = o.optString("name", id).trim()
                    val base = o.optString("base", "").trim()
                    if (!ID_RE.matches(id) || !base.startsWith("https://", true) || !base.endsWith("/")) continue
                    out.add(JSONObject().put("id", id).put("name", name).put("base", base))
                }
            }
        } catch (ignored: Throwable) { }
        if (out.isEmpty()) out.add(JSONObject().put("id", "tuna").put("name", "清华源").put("base", TUNA_BASE))
        return out
    }

    private fun mirrorPrefs() = context.getSharedPreferences("pi_termux_mirror", Context.MODE_PRIVATE)

    /** 当前选中的下载源 id；默认清华源。 */
    fun mirrorId(): String {
        val cur = try { mirrorPrefs().getString("id", "tuna") ?: "tuna" } catch (ignored: Throwable) { "tuna" }
        return if (mirrorList().any { it.optString("id") == cur }) cur else "tuna"
    }

    fun mirrorsJson(): String {
        return try {
            val cur = mirrorId()
            val arr = JSONArray()
            for (m in mirrorList()) {
                val id = m.getString("id")
                arr.put(JSONObject().put("id", id).put("name", m.getString("name"))
                    .put("base", m.getString("base")).put("current", id == cur))
            }
            JSONObject().put("ok", true).put("current", cur).put("mirrors", arr).toString()
        } catch (t: Throwable) {
            err("读取下载源失败：" + t.message)
        }
    }

    fun setMirror(id: String?): String {
        val mid = if (id == null) "" else id.trim()
        if (mirrorList().none { it.optString("id") == mid }) return err("没有这个下载源")
        try { mirrorPrefs().edit().putString("id", mid).apply() } catch (ignored: Throwable) { }
        return mirrorsJson()
    }

    /** 把清单里的清华地址换成当前选中镜像的同路径地址。 */
    fun mirrorUrl(url: String): String {
        if (!url.startsWith(TUNA_BASE)) return url
        val cur = mirrorId()
        val base = mirrorList().firstOrNull { it.optString("id") == cur }?.optString("base") ?: TUNA_BASE
        return base + url.substring(TUNA_BASE.length)
    }

    /**
     * 对全部镜像源测速（阻塞调用，务必在后台线程里跑）。
     * 用清单里第一个包（56KB）做真实下载，返回每个源的毫秒数和 KB/s。
     */
    fun speedTest(): String {
        return try {
            val first = normalizedPackages().firstOrNull() ?: return err("清单为空")
            val rel = first.optString("url").removePrefix(TUNA_BASE)
            if (rel.isEmpty() || rel == first.optString("url")) return err("清单地址格式异常")
            val list = mirrorList()
            val results = java.util.concurrent.ConcurrentHashMap<String, JSONObject>()
            val threads = ArrayList<Thread>()
            for (m in list) {
                val id = m.getString("id")
                val t = Thread {
                    val r = JSONObject().put("id", id)
                    val t0 = System.nanoTime()
                    var conn: HttpURLConnection? = null
                    try {
                        conn = (URL(m.getString("base") + rel).openConnection() as HttpURLConnection).apply {
                            connectTimeout = 8000
                            readTimeout = 15000
                            instanceFollowRedirects = true
                            setRequestProperty("User-Agent", "Tau/termux-pkg")
                        }
                        val code = conn.responseCode
                        if (code !in 200..299) throw IllegalStateException("HTTP $code")
                        var bytes = 0L
                        conn.inputStream.use { input ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                bytes += n
                                if (bytes >= 4L * 1024 * 1024) break
                            }
                        }
                        val ms = (System.nanoTime() - t0) / 1000000L
                        val kbps = if (ms > 0) (bytes / 1024.0 * 1000.0 / ms) else 0.0
                        r.put("ok", true).put("ms", ms).put("kbps", Math.round(kbps * 10) / 10.0)
                    } catch (t: Throwable) {
                        r.put("ok", false).put("error", t.message ?: t.toString())
                    } finally {
                        try { conn?.disconnect() } catch (ignored: Throwable) { }
                    }
                    results[id] = r
                }
                threads.add(t)
                t.isDaemon = true
                t.name = "pi-termux-speed"
                t.start()
            }
            for (t in threads) try { t.join(16000) } catch (ignored: Throwable) { }
            val arr = JSONArray()
            for (m in list) {
                val id = m.getString("id")
                arr.put(results[id] ?: JSONObject().put("id", id).put("ok", false).put("error", "超时"))
            }
            JSONObject().put("ok", true).put("results", arr).toString()
        } catch (t: Throwable) {
            err("测速失败：" + t.message)
        }
    }

    /** 预取缓存目录：和安装工作目录 termux-pkg-$id 分开，互不删文件。 */
    private fun prefetchDir(): File = File(context.cacheDir, PREFETCH_DIR)

    // ---------------- 安装 ----------------

    /**
     * 预取：把队列里还没下的包并行下载到缓存，安装时直接用。
     *
     * 串行下载时每个包都要「连接 → 握手 → 传完 → 关连接」，小包居多，
     * 一次安装 200+ 个包时握手开销比传输还大。这里开 4 条连接同时拉，
     * 安装线程仍然串行消费（解包/合并不能并发，会互相覆盖 usr/）。
     */
    fun prefetch(ids: List<String>) {
        val list = ids.filter { ID_RE.matches(it) }.distinct()
        if (list.isEmpty()) return
        val byId = normalizedPackages().associateBy { it.optString("id") }
        val reg = installed()
        val queue = java.util.concurrent.ConcurrentLinkedQueue<String>()
        for (id in list) {
            if (reg.has(id) || byId[id] == null) continue
            if (prefetching.putIfAbsent(id, true) != null) continue
            queue.add(id)
        }
        if (queue.isEmpty()) return
        val workers = Math.min(4, queue.size)
        for (w in 0 until workers) {
            Thread {
                while (true) {
                    val id = queue.poll() ?: break
                    try {
                        val e = byId[id] ?: continue
                        // 正在安装的包别碰：安装线程自己会下载，预取线程也写同一个
                        // 目录会互相 deleteTree → 用户实测的 openssl.deb ENOENT。
                        if (running.containsKey(id)) continue
                        if (installed().has(id)) continue
                        val dir = prefetchDir()
                        val deb = File(dir, "$id.deb")
                        val part = File(dir, "$id.deb.part")
                        // 已经下好了（上一轮预取成功）就不重复下。
                        if (deb.isFile && deb.length() == e.optLong("size") && sha256(deb).equals(e.getString("sha256"), true)) continue
                        dir.mkdirs()
                        part.delete()
                        download(mirrorUrl(e.getString("url")), part, id, NoopListener)
                        if (sha256(part).equals(e.getString("sha256"), true)) {
                            deb.delete()
                            if (!part.renameTo(deb)) part.delete()
                        } else {
                            part.delete()
                            Log.w(TAG, "prefetch $id: sha256 mismatch, dropped")
                        }
                    } catch (t: Throwable) {
                        Log.w(TAG, "prefetch $id failed", t)
                        // 只清自己的 .part，绝不碰安装线程的工作目录
                        try { File(prefetchDir(), "$id.deb.part").delete() } catch (ignored: Throwable) { }
                    } finally {
                        prefetching.remove(id)
                    }
                }
            }.apply { isDaemon = true; name = "pi-termux-prefetch" }.start()
        }
    }

    /** 预取用的空回调：进度不打扰界面（正式安装时会重新报一次）。 */
    private object NoopListener : Listener {
        override fun progress(id: String, phase: String, done: Long, total: Long, message: String) { }
        override fun finished(id: String, ok: Boolean, message: String) { }
    }

    fun install(id: String, listener: Listener) {
        if (!ID_RE.matches(id)) { listener.finished(id, false, "包名不合法"); return }
        if (running.putIfAbsent(id, true) != null) {
            listener.finished(id, false, "这个包正在安装")
            return
        }
        val work = File(context.cacheDir, "termux-pkg-$id")
        val deb = File(work, "$id.deb")
        val stage = File(work, "$id.stage")
        try {
            val alias = ensureAlias()
            if (alias == null) {
                listener.finished(id, false, "无法创建等长路径别名，前缀重写不可用")
                return
            }
            val e = normalizedPackages().firstOrNull { it.optString("id") == id }
            if (e == null) { listener.finished(id, false, "清单里没有这个包"); return }

            val reg = installed()
            val req = e.getJSONArray("requires")
            for (j in 0 until req.length()) {
                val dep = req.getString(j)
                if (!reg.has(dep)) { listener.finished(id, false, "请先安装依赖：" + dep); return }
            }

            // 预取缓存：独立目录（和安装工作目录分开，避免预取线程 deleteTree
            // 把正在下载的文件一起删掉 —— 用户实测的 openssl.deb ENOENT 就是这个竞态）。
            val pf = File(prefetchDir(), "$id.deb")
            if (pf.isFile && pf.length() == e.optLong("size") && sha256(pf).equals(e.getString("sha256"), true)) {
                deleteTree(work)
                work.mkdirs()
                if (!pf.renameTo(deb)) {
                    pf.copyTo(deb, overwrite = true)
                    pf.delete()
                }
            }
            // 预取已经下好且校验过：直接用，不再重复下载。
            val cached = deb.isFile && deb.length() == e.optLong("size") && sha256(deb).equals(e.getString("sha256"), true)
            if (!cached) {
                deleteTree(work)
                work.mkdirs()
                listener.progress(id, "download", 0, e.optLong("size"), "下载 " + e.optString("name"))
                download(mirrorUrl(e.getString("url")), deb, id, listener)
            } else {
                listener.progress(id, "download", e.optLong("size"), e.optLong("size"), "已下载")
            }

            listener.progress(id, "verify", 0, e.optLong("size"), "校验 SHA-256")
            if (!sha256(deb).equals(e.getString("sha256"), true)) {
                deb.delete()
                listener.finished(id, false, "SHA-256 不匹配，已丢弃下载文件")
                return
            }

            listener.progress(id, "extract", 0, 0, "解包")
            stage.mkdirs()
            // 大包（ghc 解压后 2.8 GB）以前解包全程没有进度回调，界面一直停在
            // 「解包 0 B / 216 MB」，用户以为卡死。边解边报已解压字节数。
            var lastUnpacked = 0L
            unpackDeb(deb, stage, id) { done ->
                lastUnpacked = done
                listener.progress(id, "extract", 0, 0, fmtBytes(done))
            }
            listener.progress(id, "extract", 0, 0, fmtBytes(lastUnpacked))

            listener.progress(id, "rewrite", 0, 0, "重写路径前缀")
            val leftovers = rewritePrefix(stage, alias) { done, total ->
                listener.progress(id, "rewrite", done, total, "")
            }
            if (leftovers > 0) Log.w(TAG, "$id: $leftovers leftover termux path refs")

            listener.progress(id, "merge", 0, 0, "合并到运行时")
            val added = mergeTree(stage, usrDir(context)) { done, total ->
                listener.progress(id, "merge", done, total, "")
            }

            val reg2 = installed()
            val filesArr = JSONArray()
            for (f in added) filesArr.put(f)
            reg2.put(id, JSONObject()
                .put("version", e.optString("version"))
                .put("at", System.currentTimeMillis())
                .put("sha256", e.getString("sha256"))
                .put("files", filesArr))
            writeRegistry(reg2)

            deb.delete()
            deleteTree(stage)
            listener.finished(id, true, e.optString("name") + " 已安装")
        } catch (t: Throwable) {
            Log.w(TAG, "install $id failed", t)
            try { deb.delete() } catch (ignored: Throwable) { }
            try { deleteTree(stage) } catch (ignored: Throwable) { }
            listener.finished(id, false, t.message ?: t.toString())
        } finally {
            running.remove(id)
        }
    }

    /**
     * 卸载：按安装时记下的文件清单删，不做「按包名猜路径」——
     * Termux 的包把文件摊进 bin/ lib/ share/，猜错就删掉别人的。
     */
    fun remove(id: String, listener: Listener) {
        if (!ID_RE.matches(id)) { listener.finished(id, false, "包名不合法"); return }
        if (running.putIfAbsent(id, true) != null) { listener.finished(id, false, "正在安装，稍后再卸"); return }
        try {
            val reg = installed()
            val rec = reg.optJSONObject(id) ?: run {
                listener.finished(id, false, "没有安装记录"); return
            }
            val files = rec.optJSONArray("files")
            val usr = usrDir(context)
            var n = 0
            if (files != null) {
                for (i in 0 until files.length()) {
                    val rel = files.optString(i, "")
                    if (rel.isEmpty() || rel.contains("..")) continue
                    val f = File(usr, rel)
                    try {
                        if (f.canonicalPath.startsWith(usr.canonicalPath + File.separator) &&
                            (f.isFile || Files.isSymbolicLink(f.toPath()))) {
                            if (f.delete()) n++
                        }
                    } catch (ignored: Throwable) { }
                }
            }
            reg.remove(id)
            writeRegistry(reg)
            listener.finished(id, true, "已卸载（删除 $n 个文件）")
        } catch (t: Throwable) {
            listener.finished(id, false, t.message ?: t.toString())
        } finally {
            running.remove(id)
        }
    }

    // ---------------- deb 解包 ----------------

    /**
     * .deb 是 ar 归档：`!<arch>\n` 开头，里面依次是 debian-binary /
     * control.tar.* / data.tar.*。只取 data.tar.*，其余跳过。
     */
    private fun unpackDeb(deb: File, outDir: File, id: String, onBytes: (Long) -> Unit = {}) {
        deb.inputStream().buffered().use { input ->
            val magic = ByteArray(8)
            if (!readFully(input, magic, 8)) throw IllegalStateException("不是合法的 deb（文件太短）")
            if (String(magic, Charsets.US_ASCII) != "!<arch>\n") throw IllegalStateException("不是 ar 归档")
            val header = ByteArray(60)
            while (true) {
                if (!readFully(input, header, 60)) break
                val name = String(header, 0, 16, Charsets.US_ASCII).trim()
                val size = String(header, 48, 10, Charsets.US_ASCII).trim().toLongOrNull()
                    ?: throw IllegalStateException("deb 头部损坏")
                if (size < 0 || size > MAX_DOWNLOAD) throw IllegalStateException("deb 条目过大")
                if (name.startsWith("data.tar")) {
                    extractTarStream(input, size, name, outDir, id, onBytes)
                    return
                }
                skipFully(input, size + (size % 2))
            }
            throw IllegalStateException("deb 里没有 data.tar")
        }
    }

    /** 读 size 字节的 data.tar.*（xz / gz / 未压缩）解到 outDir。 */
    private fun extractTarStream(input: InputStream, size: Long, name: String, outDir: File, id: String,
                                 onBytes: (Long) -> Unit = {}) {
        val head = ByteArray(6)
        if (size < 6 || !readFully(input, head, 6)) throw IllegalStateException("data.tar 为空")
        val isXz = head[0] == 0xFD.toByte() && head[1] == '7'.code.toByte() && head[2] == 'z'.code.toByte()
        val isGz = head[0] == 0x1F.toByte() && head[1] == 0x8B.toByte()

        if (isXz) {
            // 用 XZ for Java 在进程内解。以前靠运行时自带的 Python 的 lzma 模块，
            // 而 Python 本身就在必装库里 —— 全新安装时「装库需要 Python、Python 要装库」
            // 直接死锁，界面只报「缺少 Python，无法解压 .xz」，库永远装不上。
            // org.tukaani:xz 是纯 Java、无 native 依赖，RuntimeInstaller 已经在用。
            val wrapped = object : InputStream() {
                private var headOff = 0
                private var left = size
                override fun read(): Int {
                    val b = ByteArray(1)
                    return if (read(b, 0, 1) <= 0) -1 else (b[0].toInt() and 0xff)
                }
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    if (headOff < head.size) {
                        val n = minOf(len, head.size - headOff)
                        System.arraycopy(head, headOff, b, off, n)
                        headOff += n
                        return n
                    }
                    if (left <= 0) return -1
                    val want = minOf(len.toLong(), left).toInt()
                    val n = input.read(b, off, want)
                    if (n > 0) left -= n
                    return n
                }
            }
            // 64 MB 字典上限与 RuntimeInstaller 一致：Termux 包的 xz 字典远小于它，
            // 超出会抛 MemoryLimitException 而不是默默吃掉内存。
            org.tukaani.xz.XZInputStream(wrapped, 64 * 1024 * 1024).use { xz ->
                extractTar(xz.buffered(), outDir, onBytes)
            }
            return
        }

        val wrapped = object : InputStream() {
            private var headOff = 0
            private var left = size
            override fun read(): Int {
                val b = ByteArray(1)
                return if (read(b, 0, 1) <= 0) -1 else (b[0].toInt() and 0xff)
            }
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (headOff < head.size) {
                    val n = minOf(len, head.size - headOff)
                    System.arraycopy(head, headOff, b, off, n)
                    headOff += n
                    return n
                }
                if (left <= 0) return -1
                val want = minOf(len.toLong(), left).toInt()
                val n = input.read(b, off, want)
                if (n > 0) left -= n
                return n
            }
        }
        val plain: InputStream = if (isGz) java.util.zip.GZIPInputStream(wrapped) else wrapped
        plain.use { extractTar(it, outDir, onBytes) }
    }

    /**
     * 解 tar（只接受普通文件、目录与软链；设备文件/硬链接跳过）。
     * 软链目标也要做前缀重写：相对链接校验不许跑出 outDir，
     * 绝对链接只接受 /data/data/com.termux/... 下的（换成等长别名）。
     */
    private fun extractTar(input: InputStream, outDir: File, onBytes: (Long) -> Unit = {}) {
        var entries = 0
        var total = 0L
        var nextReport = 16L * 1024 * 1024
        val copyBuf = ByteArray(64 * 1024)
        val header = ByteArray(512)
        val rootPath = outDir.toPath().normalize()
        var longName: String? = null
        var longLink: String? = null
        while (true) {
            if (!readFully(input, header, 512)) break
            if (header.all { it == 0.toByte() }) break
            entries++
            if (entries > MAX_ENTRIES) throw IllegalStateException("条目数超过上限")
            val sizeField = String(header, 124, 12, Charsets.US_ASCII).trim().trimEnd('\u0000').trim()
            val size = if (sizeField.isEmpty()) 0L else sizeField.toLong(8)
            val type = header[156].toInt().toChar()
            val padded = ((size + 511) / 512) * 512

            // GNU 长文件名 ('L' / 'K') 与 PAX 扩展头 ('x')：路径超过 100 字节时 tar 把完整
            // 名字放在这个前置条目的数据里，下一条的 name 字段只是截断的 100 字节。
            // 不处理就会把截断名当真实路径（vim 的 editorconfig 目录就是这么撞成 EISDIR 的）。
            if (type == 'L' || type == 'K' || type == 'x' || type == 'g') {
                if (type == 'g' || size < 0 || size > 1_000_000L) { skipFully(input, padded); continue }
                val data = ByteArray(size.toInt())
                if (!readFully(input, data, data.size)) break
                skipFully(input, padded - size)
                val text = String(data, Charsets.UTF_8).trimEnd('\u0000')
                if (type == 'L') longName = text
                else if (type == 'K') longLink = text
                else {
                    for (line in text.split('\n')) {
                        val sp = line.indexOf(' ')
                        if (sp <= 0) continue
                        val kv = line.substring(sp + 1)
                        if (kv.startsWith("path=")) longName = kv.substring(5)
                        else if (kv.startsWith("linkpath=")) longLink = kv.substring(9)
                    }
                }
                continue
            }
            val rawName = String(header, 0, 100, Charsets.UTF_8).trimEnd('\u0000')
            val prefix = String(header, 345, 155, Charsets.UTF_8).trimEnd('\u0000')
            val baseName = if (prefix.isNotEmpty()) "$prefix/$rawName" else rawName
            val fullName = longName ?: baseName
            longName = null
            val pendingLink = longLink
            longLink = null
            val rel = safeRel(fullName)

            if (type == '2') {
                // 软链
                val linkName = pendingLink ?: String(header, 157, 100, Charsets.UTF_8).trimEnd('\u0000')
                skipFully(input, padded)
                if (rel == null) continue
                val dest = File(outDir, rel)
                dest.parentFile?.mkdirs()
                try {
                    if (dest.exists() || Files.isSymbolicLink(dest.toPath())) dest.delete()
                    val target = rewriteLink(linkName, dest, rootPath)
                    if (target != null) Files.createSymbolicLink(dest.toPath(), Paths.get(target))
                } catch (ignored: Throwable) { }
                continue
            }
            if (type == '5') {
                if (rel != null) File(outDir, rel).mkdirs()
                skipFully(input, padded)
                continue
            }
            if (type != '0' && type != '\u0000' && type != '7') {
                skipFully(input, padded)
                continue
            }
            if (rel == null) { skipFully(input, padded); continue }
            if (size > MAX_ENTRY) throw IllegalStateException("单个条目过大：$fullName")
            val dest = File(outDir, rel)
            dest.parentFile?.mkdirs()
            FileOutputStream(dest).use { out ->
                var left = size
                while (left > 0) {
                    val want = minOf(left, copyBuf.size.toLong()).toInt()
                    val r = input.read(copyBuf, 0, want)
                    if (r <= 0) throw IllegalStateException("归档被截断")
                    out.write(copyBuf, 0, r)
                    left -= r
                    total += r
                    if (total > MAX_UNPACKED) throw IllegalStateException("解压后总大小超过上限")
                    if (total >= nextReport) {
                        nextReport = total + 16L * 1024 * 1024
                        onBytes(total)
                    }
                }
            }
            skipFully(input, padded - size)
        }
    }

    /**
     * 软链目标归一：相对链接必须以 outDir 内为界；绝对链接只接受 termux 前缀
     * 并改写成本应用的等长别名。返回 null 表示丢弃。
     */
    private fun rewriteLink(linkName: String, dest: File, root: java.nio.file.Path): String? {
        if (linkName.isEmpty()) return null
        if (linkName.startsWith("/")) {
            if (linkName.startsWith("$FROM_FILES/") || linkName == FROM_FILES) {
                // 与文件内容同样的 27 字节原地替换：取自 context 的别名
                val alias = aliasPath() ?: return null
                return alias + linkName.substring(FROM_FILES.length)
            }
            return null
        }
        // 相对链接：目标必须仍在 outDir 内
        return try {
            val resolved = dest.parentFile.toPath().resolve(linkName).normalize()
            if (resolved.startsWith(root) || resolved == root) linkName else null
        } catch (t: Throwable) { null }
    }

    /**
     * Termux 的 deb 把文件放在 `./data/data/com.termux/files/usr/...`。
     * 剥掉前面整段，返回相对 usr 的路径；不属于该前缀的返回 null。
     */
    private fun safeRel(name: String): String? {
        var n = name.trim().removePrefix("./")
        val marker = "data/data/com.termux/files/usr/"
        val at = n.indexOf(marker)
        if (at < 0) return null
        n = n.substring(at + marker.length)
        if (n.isEmpty()) return null
        val parts = n.split('/')
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) return null
        return n
    }

    // ---------------- 前缀重写 ----------------

    /**
     * 把 staging 里所有文件中的 `/data/data/com.termux/files`（27 字节）
     * 替换成等长的本应用别名（27 字节）。长度不变 => 原地替换。
     * 返回替换后仍残留的 `/data/data/com.termux`（没有 /files 的）出现次数。
     */
    private fun rewritePrefix(root: File, alias: String, onProgress: (Long, Long) -> Unit = { _, _ -> }): Int {
        val from = FROM_FILES.toByteArray(Charsets.UTF_8)
        val to = alias.toByteArray(Charsets.UTF_8)
        if (from.size != to.size) throw IllegalStateException("前缀长度不一致，拒绝重写")
        val fromRoot = FROM_ROOT.toByteArray(Charsets.UTF_8)
        val files = ArrayList<File>()
        var totalBytes = 0L
        walkFiles(root) { f ->
            files.add(f)
            totalBytes += f.length()
        }
        if (files.isEmpty()) { onProgress(0, 0); return 0 }
        var leftovers = 0
        var doneBytes = 0L
        var lastAt = 0L
        for (f in files) {
            val len = f.length()
            if (len >= fromRoot.size) leftovers += rewriteFilePrefix(f, from, to, fromRoot)
            doneBytes += len
            val now = System.currentTimeMillis()
            if (now - lastAt >= 300 || doneBytes >= totalBytes) {
                lastAt = now
                onProgress(doneBytes, totalBytes)
            }
        }
        onProgress(doneBytes, totalBytes)
        return leftovers
    }

    /**
     * 流式原地替换单个文件里的等长前缀：1 MB 块 + 模式长度重叠。
     * 以前 readBytes() 整文件读进内存 —— ghc 的 247 MB 文件会直接 OOM，
     * 超过 256 MB 的 .p.a 还被跳过没重写。现在内存占用恒定，且全程有进度。
     */
    private fun rewriteFilePrefix(f: File, from: ByteArray, to: ByteArray, fromRoot: ByteArray): Int {
        val pat = maxOf(from.size, fromRoot.size)
        val buf = ByteArray(1024 * 1024 + pat)
        var leftovers = 0
        java.io.RandomAccessFile(f, "rw").use { raf ->
            val len = raf.length()
            var pos = 0L
            while (pos < len) {
                raf.seek(pos)
                val want = minOf(buf.size.toLong(), len - pos).toInt()
                var n = 0
                while (n < want) {
                    val r = raf.read(buf, n, want - n)
                    if (r <= 0) break
                    n += r
                }
                if (n <= 0) break
                val last = pos + n >= len
                val maxStart = if (last) n - fromRoot.size + 1 else n - pat + 1
                var i = 0
                var hit = false
                while (i < maxStart) {
                    if (i + from.size <= n && matchesAt(buf, i, from)) {
                        System.arraycopy(to, 0, buf, i, to.size)
                        hit = true
                        i += from.size
                        continue
                    }
                    if (i + fromRoot.size <= n && matchesAt(buf, i, fromRoot)) {
                        leftovers++
                        i += fromRoot.size
                        continue
                    }
                    i++
                }
                if (hit) {
                    raf.seek(pos)
                    raf.write(buf, 0, n)
                }
                if (last) break
                pos += maxStart
            }
        }
        return leftovers
    }

    private fun matchesAt(buf: ByteArray, off: Int, pat: ByteArray): Boolean {
        for (k in pat.indices) if (buf[off + k] != pat[k]) return false
        return true
    }

    // ---------------- 合并 ----------------

    /** 把 staging 内容合并进 usr/，返回新增的相对路径列表（供卸载）。 */
    private fun mergeTree(stage: File, usr: File, onProgress: (Long, Long) -> Unit = { _, _ -> }): List<String> {
        val added = ArrayList<String>()
        val files = ArrayList<File>()
        var totalBytes = 0L
        walkAll(stage) { f ->
            files.add(f)
            if (!Files.isSymbolicLink(f.toPath())) totalBytes += f.length()
        }
        if (files.isEmpty()) { onProgress(0, 0); return added }
        val base = stage.absolutePath.length + 1
        var doneBytes = 0L
        var lastAt = 0L
        for (f in files) {
            val rel = f.absolutePath.substring(base)
            val len = if (Files.isSymbolicLink(f.toPath())) 0L else f.length()
            val dst = File(usr, rel)
            dst.parentFile?.mkdirs()
            try {
                if (dst.exists() || Files.isSymbolicLink(dst.toPath())) dst.delete()
                if (!f.renameTo(dst)) {
                    f.inputStream().use { input ->
                        FileOutputStream(dst).use { out -> input.copyTo(out) }
                    }
                    f.delete()
                }
                if (rel.startsWith("bin/") || rel.startsWith("libexec/") || rel.startsWith("sbin/")) {
                    try { dst.setExecutable(true, false) } catch (ignored: Throwable) { }
                }
                added.add(rel)
            } catch (t: Throwable) {
                Log.w(TAG, "merge failed: $rel", t)
            }
            doneBytes += len
            val now = System.currentTimeMillis()
            if (now - lastAt >= 300 || doneBytes >= totalBytes) {
                lastAt = now
                onProgress(doneBytes, totalBytes)
            }
        }
        onProgress(doneBytes, totalBytes)
        return added
    }

    // ---------------- 工具 ----------------

    private fun download(url: String, dest: File, id: String, listener: Listener): Long {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = CONNECT_TIMEOUT
            readTimeout = READ_TIMEOUT
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Tau/termux-pkg")
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) throw IllegalStateException("下载失败：HTTP $code")
            val total = conn.contentLengthLong
            dest.parentFile?.mkdirs()
            var done = 0L
            conn.inputStream.use { input ->
                FileOutputStream(dest).use { out ->
                    val buf = ByteArray(64 * 1024)
                    var last = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        done += n
                        if (done > MAX_DOWNLOAD) throw IllegalStateException("下载超过上限")
                        // 2MB 一报：以前 512KB 一报，200+ 个包就是几千次跨线程回调，
                        // 每次都往 WebView 塞一条 JS 求值，主线程被拖着走。
                        if (done - last > 2 * 1024 * 1024) {
                            last = done
                            listener.progress(id, "download", done, total, "下载中")
                        }
                    }
                }
            }
            return done
        } finally {
            try { conn.disconnect() } catch (ignored: Throwable) { }
        }
    }

    private fun fmtBytes(n: Long): String {
        return when {
            n >= 1024L * 1024 * 1024 -> String.format(java.util.Locale.US, "%.2f GB", n / 1073741824.0)
            n >= 1024L * 1024 -> String.format(java.util.Locale.US, "%.1f MB", n / 1048576.0)
            n >= 1024L -> String.format(java.util.Locale.US, "%.0f KB", n / 1024.0)
            else -> "$n B"
        }
    }

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().buffered().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        val sb = StringBuilder()
        for (b in md.digest()) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    /** 只走普通文件（不跟随软链目录）。 */
    private fun walkFiles(root: File, fn: (File) -> Unit) {
        val kids = root.listFiles() ?: return
        for (k in kids) {
            if (Files.isSymbolicLink(k.toPath())) continue
            if (k.isDirectory) walkFiles(k, fn) else fn(k)
        }
    }

    /** 走普通文件 + 软链（合并时用）。 */
    private fun walkAll(root: File, fn: (File) -> Unit) {
        val kids = root.listFiles() ?: return
        for (k in kids) {
            if (Files.isSymbolicLink(k.toPath())) { fn(k); continue }
            if (k.isDirectory) walkAll(k, fn) else fn(k)
        }
    }

    private fun readFully(input: InputStream, buf: ByteArray, len: Int): Boolean {
        var off = 0
        while (off < len) {
            val n = input.read(buf, off, len - off)
            if (n <= 0) return false
            off += n
        }
        return true
    }

    private fun skipFully(input: InputStream, len: Long) {
        var left = len
        val buf = ByteArray(8192)
        while (left > 0) {
            val n = input.read(buf, 0, minOf(left, buf.size.toLong()).toInt())
            if (n <= 0) return
            left -= n
        }
    }

    private fun deleteTree(f: File) {
        if (Files.isSymbolicLink(f.toPath())) { f.delete(); return }
        if (!f.exists()) return
        val kids = f.listFiles()
        if (kids != null) for (k in kids) deleteTree(k)
        f.delete()
    }

    private fun err(msg: String) = JSONObject().put("ok", false).put("error", msg).toString()
}
