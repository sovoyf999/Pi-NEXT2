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
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.GZIPInputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream

/**
 * 可选组件安装器：下载 → SHA-256 校验 → 解压到 usr/components/<id> → 登记 installed.json。
 *
 * 几条硬规矩，和 assets/components-core.js 的纯逻辑保持一致：
 * - 清单项缺 https 或合法 sha256 就不可安装（宁可不装，也不装来历不明的东西）；
 * - 先校验哈希再解压，哈希对不上时下载文件直接删掉，一个字节都不落地；
 * - 解压先写 <id>.staging，全部成功后 rename 就位；失败把 staging 整个删掉，
 *   所以永远不存在“装了一半”的目录；
 * - 条目路径逐段校验，拒绝绝对路径、`..`、反斜杠与空段（Zip Slip）；
 * - 条目数 / 单条目大小 / 总解压量 / 压缩比都有上限（zip bomb）。
 */
internal class ComponentInstaller(private val context: Context) {

    interface Listener {
        /** phase: 解析清单/下载/校验/解压/完成/失败 */
        fun progress(id: String, phase: String, done: Long, total: Long, message: String)
        fun finished(id: String, ok: Boolean, message: String)
    }

    companion object {
        private const val TAG = "PiComponent"
        private const val MAX_TOTAL_BYTES = 512L * 1024 * 1024
        private const val MAX_ENTRY_BYTES = 256L * 1024 * 1024
        private const val MAX_ENTRIES = 20000
        private const val MAX_RATIO = 200L
        private const val MAX_DOWNLOAD_BYTES = 512L * 1024 * 1024
        private const val CONNECT_TIMEOUT = 30000
        private const val READ_TIMEOUT = 120000
        private val ID_RE = Regex("^[a-z0-9][a-z0-9.-]{0,63}$")
        private val SHA_RE = Regex("^[0-9a-f]{64}$")

        fun componentsDir(context: Context): File = File(context.filesDir, "usr/components")
        fun registryFile(context: Context): File = File(componentsDir(context), "installed.json")
    }

    /** 正在安装的 id；同一时刻每个 id 只允许一个任务。 */
    private val running = ConcurrentHashMap<String, Boolean>()

    // ---------------- 清单 ----------------

    /** 读取并校验 assets/components.json，返回规范化后的数组（JSON 文本）。 */
    fun manifest(): String {
        val raw = try {
            context.assets.open("components.json").bufferedReader().use { it.readText() }
        } catch (t: Throwable) {
            return err("读取组件清单失败：" + t.message)
        }
        val parsed = try {
            JSONObject(raw)
        } catch (t: Throwable) {
            return err("组件清单不是合法 JSON：" + t.message)
        }
        val arr = parsed.optJSONArray("components")
            ?: return err("组件清单缺少 components 数组")
        val out = JSONArray()
        val seen = HashSet<String>()
        val requiresMap = HashMap<String, JSONArray>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: return err("第 ${i + 1} 项不是对象")
            val n = normalize(o) ?: return err("第 ${i + 1} 项字段不合法")
            val id = n.getString("id")
            if (!seen.add(id)) return err("重复的组件 id：$id")
            requiresMap[id] = n.getJSONArray("requires")
            out.put(n)
        }
        for (i in 0 until out.length()) {
            val o = out.getJSONObject(i)
            val id = o.getString("id")
            val req = requiresMap[id] ?: JSONArray()
            for (j in 0 until req.length()) {
                val dep = req.getString(j)
                if (!seen.contains(dep)) return err("$id：依赖的 $dep 不在清单里")
            }
        }
        return JSONObject().put("ok", true).put("components", out).toString()
    }

    private fun normalize(o: JSONObject): JSONObject? {
        val id = o.optString("id", "").trim()
        if (!ID_RE.matches(id)) return null
        val url = o.optString("url", "").trim()
        if (!url.startsWith("https://", ignoreCase = true)) return null
        if (url.any { it.isWhitespace() || it == '"' || it == '\'' || it == '<' || it == '>' || it == '\\' }) return null
        val sha = o.optString("sha256", "").trim().lowercase()
        if (!SHA_RE.matches(sha)) return null
        val size = o.optDouble("size", 0.0)
        if (size.isNaN() || size < 0 || size > MAX_TOTAL_BYTES.toDouble()) return null
        val requires = JSONArray()
        val req = o.optJSONArray("requires")
        if (req != null) {
            for (j in 0 until req.length()) {
                val dep = req.optString(j, "")
                if (!ID_RE.matches(dep) || dep == id) return null
                requires.put(dep)
            }
        }
        val bin = o.optString("bin", "").trim()
        if (bin.isNotEmpty() && !Regex("^[A-Za-z0-9._-]{1,64}$").matches(bin)) return null
        return JSONObject()
            .put("id", id)
            .put("name", o.optString("name", id))
            .put("desc", o.optString("desc", ""))
            .put("version", o.optString("version", ""))
            .put("url", url)
            .put("sha256", sha)
            .put("size", size.toLong())
            .put("bin", bin)
            .put("requires", requires)
    }

    // ---------------- 登记表 ----------------

    /** installed.json：{ "pandoc": { "version": "3.6.3", "at": 1700000000000, "sha256": "..." } } */
    fun installed(): JSONObject {
        val f = registryFile(context)
        if (!f.isFile) return JSONObject()
        return try {
            JSONObject(f.readText())
        } catch (t: Throwable) {
            Log.w(TAG, "installed.json 损坏，按空表处理", t)
            JSONObject()
        }
    }

    private fun writeRegistry(obj: JSONObject) {
        val dir = componentsDir(context)
        dir.mkdirs()
        val tmp = File(dir, "installed.json.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(obj.toString().toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        val target = registryFile(context)
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw IllegalStateException("登记表写入失败")
        }
    }

    fun list(): String {
        val man = JSONObject(manifest())
        if (!man.optBoolean("ok")) return man.toString()
        return JSONObject()
            .put("ok", true)
            .put("components", man.getJSONArray("components"))
            .put("installed", installed())
            .toString()
    }

    fun isBusy(id: String): Boolean = running.containsKey(id)

    // ---------------- 安装 / 卸载 ----------------

    /** 在后台线程跑安装；调用方保证在 worker 线程。 */
    fun install(id: String, listener: Listener) {
        if (!ID_RE.matches(id)) {
            listener.finished(id, false, "组件 id 不合法")
            return
        }
        if (running.putIfAbsent(id, true) != null) {
            listener.finished(id, false, "该组件正在安装")
            return
        }
        val dir = componentsDir(context)
        val staging = File(dir, "$id.staging")
        val target = File(dir, id)
        val tmp = File(dir, "$id.download")
        try {
            listener.progress(id, "manifest", 0, 0, "读取组件清单")
            val man = JSONObject(manifest())
            if (!man.optBoolean("ok")) {
                listener.finished(id, false, man.optString("error", "清单不可用"))
                return
            }
            val comps = man.getJSONArray("components")
            var entry: JSONObject? = null
            for (i in 0 until comps.length()) {
                val c = comps.getJSONObject(i)
                if (c.optString("id") == id) { entry = c; break }
            }
            if (entry == null) {
                listener.finished(id, false, "清单里没有这个组件")
                return
            }
            val e = entry
            val reg = installed()
            val req = e.getJSONArray("requires")
            for (j in 0 until req.length()) {
                val dep = req.getString(j)
                if (!reg.has(dep)) {
                    listener.finished(id, false, "请先安装依赖：" + dep)
                    return
                }
            }

            // 先把上一次留下的半成品清掉，避免 rename 冲突。
            deleteTree(staging)
            deleteTree(tmp)
            dir.mkdirs()

            listener.progress(id, "download", 0, e.optLong("size"), "下载中")
            val got = download(e.getString("url"), tmp, e.optLong("size"), id, listener)
            listener.progress(id, "verify", 0, got, "校验 SHA-256")
            val actual = sha256(tmp)
            val expect = e.getString("sha256")
            if (actual != expect) {
                tmp.delete()
                listener.finished(id, false, "SHA-256 校验失败，已删除下载文件")
                return
            }

            listener.progress(id, "extract", 0, 0, "解压")
            staging.mkdirs()
            val url = e.getString("url")
            if (url.endsWith(".tar.gz") || url.endsWith(".tgz")) {
                extractTarGz(tmp, staging)
            } else if (url.endsWith(".zip")) {
                extractZip(tmp, staging)
            } else {
                // 单文件组件（训练数据之类）：直接放进去，文件名取 URL 最后一段。
                val name = url.substringAfterLast('/').substringBefore('?')
                if (!ID_RE.matches(name.substringBefore('.')) && !name.matches(Regex("^[A-Za-z0-9._-]{1,128}$"))) {
                    deleteTree(staging)
                    listener.finished(id, false, "无法识别的单文件组件名")
                    return
                }
                val dest = File(staging, name)
                tmp.copyTo(dest, overwrite = true)
                dest.setReadable(true, true)
            }
            // pandoc 这类归档解开后多一层目录（pandoc-3.6.3/bin/pandoc），拍平到 bin/ 下。
            flattenSingleTopLevel(staging)

            deleteTree(target)
            if (!staging.renameTo(target)) {
                deleteTree(staging)
                listener.finished(id, false, "移动到安装目录失败")
                return
            }
            markExecutable(target, e.optString("bin"))
            // tessdata 这类组件要落在 tesseract 的搜索目录里，而不是组件自己的目录下。
            // 组件目录保留原件，卸载时按登记的 link 把落点也删掉，不留残渣。
            val link = when (e.optString("target")) {
                "tessdata" -> publishTessdata(id, target, e.getString("url"))
                else -> ""
            }

            reg.put(id, JSONObject()
                .put("link", link)
                .put("version", e.optString("version"))
                .put("sha256", expect)
                .put("at", System.currentTimeMillis())
                .put("bin", e.optString("bin")))
            writeRegistry(reg)
            tmp.delete()
            listener.progress(id, "done", got, got, "完成")
            listener.finished(id, true, "已安装 " + e.optString("name", id))
        } catch (t: Throwable) {
            Log.w(TAG, "install $id failed", t)
            deleteTree(staging)
            deleteTree(tmp)
            listener.finished(id, false, "安装失败：" + (t.message ?: t.javaClass.simpleName))
        } finally {
            running.remove(id)
        }
    }

    /** 卸载：删目录 + 摘登记。返回 JSON 文本。 */
    fun remove(id: String): String {
        if (!ID_RE.matches(id)) return err("组件 id 不合法")
        if (running.containsKey(id)) return err("该组件正在安装，稍后再卸载")
        val reg = installed()
        // 反向依赖检查：有别人依赖它就不能卸，否则装好的组件会突然跑不起来。
        val man = JSONObject(manifest())
        if (man.optBoolean("ok")) {
            val comps = man.getJSONArray("components")
            for (i in 0 until comps.length()) {
                val c = comps.getJSONObject(i)
                val other = c.optString("id")
                if (other == id || !reg.has(other)) continue
                val req = c.optJSONArray("requires") ?: continue
                for (j in 0 until req.length()) {
                    if (req.optString(j) == id) {
                        return err("先卸载依赖它的组件：" + other)
                    }
                }
            }
        }
        val target = File(componentsDir(context), id)
        // 发布到 tessdata 的副本也要删，否则卸了组件、tesseract 还能用它。
        val link = reg.optJSONObject(id)?.optString("link", "") ?: ""
        var linkGone = true
        if (link.isNotEmpty()) {
            val lf = File(link)
            val tessdata = File(File(context.filesDir, "usr/share/tessdata"), lf.name)
            // 只删 tesserdata 目录里的同名文件：登记表被改过也不能指向别处。
            if (lf.parentFile?.absolutePath == tessdata.parentFile?.absolutePath && lf.exists()) {
                linkGone = lf.delete()
            }
        }
        val had = target.exists() || reg.has(id)
        deleteTree(target)
        reg.remove(id)
        try {
            writeRegistry(reg)
        } catch (t: Throwable) {
            return err("卸载后登记表写入失败：" + t.message)
        }
        if (target.exists()) return err("目录没能删干净：" + target.absolutePath)
        if (!linkGone) return err("训练数据文件没能删掉：" + link)
        return JSONObject().put("ok", true).put("removed", had).toString()
    }

    /**
     * 把训练数据复制到 tesseract 的搜索目录 usr/share/tessdata/。
     * 只复制到这一处，绝不跟随符号链接（组件目录是新建的，正常不会有；
     * 但组件若被替换过，这里也不能成为写穿应用目录的口子）。
     * 返回落点绝对路径（失败返回空串，不影响组件本身装好）。
     */
    private fun publishTessdata(id: String, root: File, url: String): String {
        val src = File(root, url.substringAfterLast('/').substringBefore('?'))
        if (!src.isFile) return ""
        val dest = File(File(context.filesDir, "usr/share/tessdata"), src.name)
        val dir = dest.parentFile ?: return ""
        if (!dir.isDirectory && !dir.mkdirs()) return ""
        val tmp = File(dir, src.name + ".tmp")
        try {
            src.copyTo(tmp, overwrite = true)
            tmp.setReadable(true, true)
            if (dest.exists() && !dest.delete()) { tmp.delete(); return "" }
            if (!tmp.renameTo(dest)) { tmp.delete(); return "" }
            return dest.absolutePath
        } catch (t: Throwable) {
            Log.w(TAG, "publish tessdata $id failed", t)
            tmp.delete()
            return ""
        }
    }

    /** 组件可执行文件路径（未安装返回空串）。 */
    fun binPath(id: String): String {
        val reg = installed()
        if (!reg.has(id)) return ""
        val bin = reg.optJSONObject(id)?.optString("bin", "") ?: ""
        if (bin.isEmpty()) return ""
        val f = File(File(componentsDir(context), id), "bin/$bin")
        return if (f.isFile) f.absolutePath else ""
    }

    // ---------------- 下载与解压 ----------------

    private fun download(url: String, dest: File, expectSize: Long, id: String, listener: Listener): Long {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = CONNECT_TIMEOUT
            readTimeout = READ_TIMEOUT
            instanceFollowRedirects = true
            requestMethod = "GET"
            setRequestProperty("User-Agent", "PiDesktop-component-installer")
        }
        try {
            val code = conn.responseCode
            if (code != 200) throw IllegalStateException("下载失败，HTTP $code")
            val len = conn.contentLengthLong
            if (len > MAX_DOWNLOAD_BYTES) throw IllegalStateException("文件过大")
            var total = 0L
            var lastEmit = 0L
            FileOutputStream(dest).use { out ->
                conn.inputStream.use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > MAX_DOWNLOAD_BYTES) throw IllegalStateException("下载超过大小上限")
                        out.write(buf, 0, n)
                        val now = System.currentTimeMillis()
                        if (now - lastEmit > 200) {
                            lastEmit = now
                            listener.progress(id, "download", total, if (len > 0) len else expectSize, "下载中")
                        }
                    }
                }
                out.fd.sync()
            }
            if (total <= 0) throw IllegalStateException("下载内容为空")
            return total
        } finally {
            conn.disconnect()
        }
    }

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        val sb = StringBuilder(64)
        for (b in md.digest()) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    /** 条目路径校验，语义与 components-core.js 的 safeEntryPath 一致。 */
    private fun safePath(name: String): File? {
        if (name.isEmpty() || name.length > 1024) return null
        if (name.indexOf('\u0000') >= 0) return null
        if (name.startsWith("/") || name.startsWith("\\")) return null
        if (Regex("^[A-Za-z]:").containsMatchIn(name)) return null
        if (name.contains('\\')) return null
        var s = name
        while (s.startsWith("./")) s = s.substring(2)
        if (s.isEmpty()) return null
        val parts = s.split('/')
        val kept = ArrayList<String>(parts.size)
        for (p in parts) {
            if (p.isEmpty() || p == "." || p == "..") return null
            kept.add(p)
        }
        return kept.fold(File(".")) { acc, p -> File(acc, p) }
    }

    private fun extractZip(zipFile: File, outDir: File) {
        var entries = 0
        var total = 0L
        val compressed = zipFile.length()
        ZipInputStream(zipFile.inputStream().buffered()).use { zin ->
            while (true) {
                val e: ZipEntry = zin.nextEntry ?: break
                entries++
                if (entries > MAX_ENTRIES) throw IllegalStateException("条目数超过上限")
                // tar/zip 的目录条目名带尾斜杠（pandoc-3.6.3/），safePath 按 Zip Slip
                // 防线拒绝空段；目录条目先剥掉尾斜杠再做校验，仍拒绝 "a//b"、".." 等。
                val entryName = if (e.isDirectory) e.name.trimEnd('/') else e.name
                val rel = safePath(entryName) ?: throw IllegalStateException("条目路径不安全：" + e.name)
                val dest = File(outDir, rel.path)
                if (e.isDirectory) {
                    dest.mkdirs()
                    continue
                }
                val declared = e.size
                if (declared > MAX_ENTRY_BYTES) throw IllegalStateException("单个条目过大：" + e.name)
                dest.parentFile?.mkdirs()
                var n = 0L
                FileOutputStream(dest).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val r = zin.read(buf)
                        if (r <= 0) break
                        n += r
                        total += r
                        if (n > MAX_ENTRY_BYTES) throw IllegalStateException("单个条目过大：" + e.name)
                        if (total > MAX_TOTAL_BYTES) throw IllegalStateException("解压后总大小超过上限")
                        out.write(buf, 0, r)
                    }
                }
                checkRatio(total, compressed)
            }
        }
    }

    private fun extractTarGz(archive: File, outDir: File) {
        var entries = 0
        var total = 0L
        val compressed = archive.length()
        archive.inputStream().buffered().use { raw ->
            GZIPInputStream(raw).use { gz ->
                val header = ByteArray(512)
                while (true) {
                    if (!readFully(gz, header, 512)) break
                    if (header.all { it == 0.toByte() }) break
                    entries++
                    if (entries > MAX_ENTRIES) throw IllegalStateException("条目数超过上限")
                    val rawName = String(header, 0, 100, Charsets.UTF_8).trimEnd('\u0000')
                    val prefix = String(header, 345, 155, Charsets.UTF_8).trimEnd('\u0000')
                    val fullName = if (prefix.isNotEmpty()) "$prefix/$rawName" else rawName
                    val sizeField = String(header, 124, 12, Charsets.US_ASCII).trim().trimEnd('\u0000').trim()
                    val size = if (sizeField.isEmpty()) 0L else sizeField.toLong(8)
                    val type = header[156].toInt().toChar()
                    // tar 的目录条目名一律带尾部 '/'，safePath 拒空段；目录先去掉尾斜杠再校验。
                    val checkedName = if (type == '5') fullName.trimEnd('/') else fullName
                    val rel = safePath(checkedName) ?: throw IllegalStateException("条目路径不安全：$fullName")
                    val dest = File(outDir, rel.path)
                    if (type == '5') {
                        dest.mkdirs()
                        skipFully(gz, ((size + 511) / 512) * 512)
                        continue
                    }
                    // 只接受普通文件（'0' 或 '\0'）；符号链接、设备文件一律拒绝——
                    // 一个指向 /data/data/.../shared_prefs 的软链就能把应用私有数据带走。
                    if (type != '0' && type != '\u0000' && type != '7') {
                        skipFully(gz, ((size + 511) / 512) * 512)
                        continue
                    }
                    if (size > MAX_ENTRY_BYTES) throw IllegalStateException("单个条目过大：$fullName")
                    dest.parentFile?.mkdirs()
                    FileOutputStream(dest).use { out ->
                        var left = size
                        val buf = ByteArray(64 * 1024)
                        while (left > 0) {
                            val want = minOf(left, buf.size.toLong()).toInt()
                            val r = gz.read(buf, 0, want)
                            if (r <= 0) throw IllegalStateException("归档被截断")
                            out.write(buf, 0, r)
                            left -= r
                            total += r
                            if (total > MAX_TOTAL_BYTES) throw IllegalStateException("解压后总大小超过上限")
                        }
                    }
                    checkRatio(total, compressed)
                    skipFully(gz, ((size + 511) / 512) * 512 - size)
                }
            }
        }
    }

    private fun checkRatio(total: Long, compressed: Long) {
        if (compressed > 0 && total > compressed * MAX_RATIO) {
            throw IllegalStateException("压缩比异常，疑似压缩炸弹")
        }
    }

    private fun readFully(input: InputStream, buf: ByteArray, len: Int): Boolean {
        var off = 0
        while (off < len) {
            val n = input.read(buf, off, len - off)
            if (n <= 0) return off > 0 && false
            off += n
        }
        return true
    }

    private fun skipFully(input: InputStream, len: Long) {
        var left = len
        val buf = ByteArray(8 * 1024)
        while (left > 0) {
            val r = input.read(buf, 0, minOf(left, buf.size.toLong()).toInt())
            if (r <= 0) break
            left -= r
        }
    }

    /**
     * 归档若只有一个顶层目录，把它的内容提到组件根。
     * pandoc 的包是 pandoc-3.6.3/bin/pandoc + share/...，提上来后 bin/ 就在根上了。
     */
    private fun flattenSingleTopLevel(dir: File) {
        val kids = dir.listFiles() ?: return
        if (kids.size != 1 || !kids[0].isDirectory) return
        val inner = kids[0]
        val moved = inner.listFiles() ?: return
        var ok = true
        for (f in moved) {
            if (!f.renameTo(File(dir, f.name))) { ok = false; break }
        }
        if (ok) inner.delete()
    }

    private fun markExecutable(root: File, bin: String) {
        if (bin.isEmpty()) return
        val f = File(File(root, "bin"), bin)
        if (f.isFile) f.setExecutable(true, true)
    }

    private fun deleteTree(f: File) {
        if (!f.exists()) return
        if (f.isDirectory) {
            f.listFiles()?.forEach { deleteTree(it) }
        }
        f.delete()
    }

    private fun err(msg: String): String = JSONObject().put("ok", false).put("error", msg).toString()
}
