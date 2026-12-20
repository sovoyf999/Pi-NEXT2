package dev.pidesktop

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.util.concurrent.TimeUnit

/**
 * 文档转换与 OCR 的执行层：用组件管理器装好的 pandoc / tesseract 跑一次命令。
 *
 * 边界：
 * - 输入输出都必须是工作区内的真实文件，路径逐段拒绝符号链接与 `..`；
 * - 只跑固定命令 + 白名单参数，绝不拼 shell；
 * - 输出先写临时文件，成功才 rename 到位，失败不留半成品；
 * - 超时强制杀进程，返回码与 stderr 一起回报，不吞错误。
 */
internal class OfficeRunner(private val context: Context) {

    companion object {
        private const val TAG = "PiOffice"
        private const val MAX_OUTPUT_BYTES = 32L * 1024 * 1024
        private const val TIMEOUT_MS = 180000L
        private const val MAX_STDERR = 4096

        /**
         * 源码扩展名 → pandoc 认识的格式名。两者不是一回事：pandoc 没有 "md"/"txt"
         * 这两个名字，直接传会报 `Unknown input format md`。htm 同理。
         */
        private val PANDOC_SOURCE_NAMES = mapOf(
            "md" to "markdown", "markdown" to "markdown",
            "html" to "html", "htm" to "html",
            "docx" to "docx", "odt" to "odt", "epub" to "epub",
            "rtf" to "rtf", "txt" to "plain", "org" to "org",
        )
        /** 目标扩展名 → pandoc 写出格式名。 */
        private val PANDOC_TARGET_NAMES = mapOf(
            "docx" to "docx", "html" to "html", "md" to "markdown", "markdown" to "markdown",
            "epub" to "epub", "odt" to "odt", "rtf" to "rtf", "txt" to "plain",
        )
    }

    private fun workspace(): File = File(context.filesDir, "home/workspace")

    /**
     * 逐段解析工作区内的相对路径：拒绝绝对路径、`..`、空段、反斜杠与符号链接。
     * 返回文件（可以是尚不存在的输出），不合格返回 null。
     */
    private fun resolveInside(rel: String, mustExist: Boolean): File? {
        if (rel.isEmpty() || rel.length > 1024) return null
        if (rel.indexOf('\u0000') >= 0) return null
        if (rel.startsWith("/") || rel.startsWith("\\")) return null
        if (rel.contains('\\')) return null
        var s = rel
        while (s.startsWith("./")) s = s.substring(2)
        if (s.isEmpty()) return null
        val root = workspace()
        if (!root.isDirectory && !root.mkdirs()) return null
        var cur = root
        val parts = s.split('/')
        for (p in parts) {
            if (p.isEmpty() || p == "." || p == "..") return null
            cur = File(cur, p)
            if (cur.exists() && isSymlink(cur)) return null
        }
        // 最后再确认一次仍在根下（防御性：canonical 会把任何漏网的软链解开）
        val rootCanon = root.canonicalPath + File.separator
        val canon = try { cur.canonicalFile } catch (_: Throwable) { return null }
        if (!canon.path.startsWith(rootCanon)) return null
        if (mustExist && !canon.isFile) return null
        return canon
    }

    private fun isSymlink(f: File): Boolean {
        return try {
            val p = f.parentFile?.canonicalPath ?: return false
            File(p, f.name).canonicalPath != File(p, f.name).absolutePath
        } catch (_: Throwable) {
            true
        }
    }

    /** 已装组件的可执行文件路径；没装返回空串。 */
    private fun toolBin(id: String): String {
        val reg = File(File(context.filesDir, "usr/components"), "installed.json")
        if (!reg.isFile) return ""
        val bin = try {
            JSONObject(reg.readText()).optJSONObject(id)?.optString("bin", "") ?: ""
        } catch (_: Throwable) { "" }
        if (bin.isEmpty()) return ""
        val f = File(File(File(context.filesDir, "usr/components"), id), "bin/$bin")
        return if (f.isFile) f.absolutePath else ""
    }

    private fun env(): MutableMap<String, String> {
        val usr = File(context.filesDir, "usr")
        val home = File(context.filesDir, "home")
        val tmp = File(context.filesDir, "tmp")
        home.mkdirs()
        tmp.mkdirs()
        val m = HashMap<String, String>()
        m["HOME"] = home.absolutePath
        m["TMPDIR"] = tmp.absolutePath
        m["PATH"] = File(usr, "bin").absolutePath + ":/system/bin:/system/xbin"
        m["LD_LIBRARY_PATH"] = File(usr, "lib").absolutePath
        m["TESSDATA_PREFIX"] = File(usr, "share/tessdata").absolutePath
        m["LANG"] = "C.UTF-8"
        m["LC_ALL"] = "C.UTF-8"
        m["NO_COLOR"] = "1"
        return m
    }

    private class Result(val code: Int, val err: String, val timedOut: Boolean)

    private fun exec(argv: List<String>, cwd: File?): Result {
        val pb = ProcessBuilder(argv)
        pb.directory(cwd ?: workspace())
        pb.environment().clear()
        pb.environment().putAll(env())
        pb.redirectErrorStream(false)
        val p = try {
            pb.start()
        } catch (t: Throwable) {
            return Result(-1, t.message ?: "启动失败", false)
        }
        // stdout 必须有人读，否则缓冲区满了子进程会卡住
        val drain = Thread({
            try {
                p.inputStream.use { input ->
                    val buf = ByteArray(8192)
                    var total = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > MAX_OUTPUT_BYTES) break
                    }
                }
            } catch (_: Throwable) { }
        }, "pi-office-out")
        drain.isDaemon = true
        drain.start()
        val errBuf = StringBuilder()
        val errThread = Thread({
            try {
                BufferedReader(InputStreamReader(p.errorStream, Charsets.UTF_8)).use { r ->
                    var line = r.readLine()
                    while (line != null) {
                        if (errBuf.length < MAX_STDERR) errBuf.append(line).append('\n')
                        line = r.readLine()
                    }
                }
            } catch (_: Throwable) { }
        }, "pi-office-err")
        errThread.isDaemon = true
        errThread.start()
        val done = p.waitFor(TIMEOUT_MS, TimeUnit.MILLISECONDS)
        if (!done) {
            p.destroyForcibly()
            try { p.waitFor(3, TimeUnit.SECONDS) } catch (_: Throwable) { }
            drain.interrupt()
            errThread.interrupt()
            return Result(-1, "命令超时（${TIMEOUT_MS / 1000} 秒）", true)
        }
        try { errThread.join(2000) } catch (_: Throwable) { }
        return Result(p.exitValue(), errBuf.toString().trim(), false)
    }

    /** pandoc：工作区内 src → dst。返回 JSON 文本。 */
    fun pandoc(src: String, dst: String): String {
        val pandoc = toolBin("pandoc")
        if (pandoc.isEmpty()) return err("还没安装 Pandoc，请先在「组件」里安装")
        val inF = resolveInside(src, true) ?: return err("源文件不在工作区里，或路径不安全")
        val outF = resolveInside(dst, false) ?: return err("目标路径不合法")
        val srcExt = inF.name.substringAfterLast('.', "").lowercase()
        val dstExt = outF.name.substringAfterLast('.', "").lowercase()
        val from = PANDOC_SOURCE_NAMES[srcExt] ?: return err("不支持从 .$srcExt 转换")
        val to = PANDOC_TARGET_NAMES[dstExt] ?: return err("不支持转成 .$dstExt")
        if (inF.absolutePath == outF.absolutePath) return err("源和目标不能是同一个文件")
        outF.parentFile?.mkdirs()
        val tmp = File(outF.parentFile, "." + outF.name + ".tmp")
        tmp.delete()
        val r = exec(listOf(pandoc, "-f", from, "-t", to, "-o", tmp.absolutePath,
            "--resource-path=" + inF.parentFile.absolutePath, inF.absolutePath), inF.parentFile)
        if (r.code != 0) {
            tmp.delete()
            return err("Pandoc 失败（退出码 ${r.code}）：" + shortErr(r.err))
        }
        if (!tmp.isFile || tmp.length() <= 0) {
            tmp.delete()
            return err("Pandoc 没有产出文件")
        }
        if (outF.exists() && !outF.delete()) { tmp.delete(); return err("覆盖目标文件失败") }
        if (!tmp.renameTo(outF)) { tmp.delete(); return err("写入目标文件失败") }
        return JSONObject().put("ok", true)
            .put("path", outF.absolutePath).put("size", outF.length()).toString()
    }

    /** tesseract：图片 → 文本。lang 只接受 chi_sim / chi_tra / eng 的组合。 */
    fun ocr(src: String, dst: String, lang: String): String {
        val bin = toolBin("tesseract")
        val tesseract = if (bin.isNotEmpty()) bin
            else {
                val f = File(File(context.filesDir, "usr/bin"), "tesseract")
                if (f.isFile) f.absolutePath else ""
            }
        if (tesseract.isEmpty()) return err("这台设备没有 OCR 本体，无法识别")
        val inF = resolveInside(src, true) ?: return err("图片不在工作区里，或路径不安全")
        val ext = inF.name.substringAfterLast('.', "").lowercase()
        if (ext !in setOf("png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp")) return err("不支持 .$ext 格式的图片")
        val outF = resolveInside(dst, false) ?: return err("目标路径不合法")
        val wanted = lang.split('+').map { it.trim() }.filter { it.isNotEmpty() }
        if (wanted.isEmpty() || wanted.any { !Regex("^[a-z_]{2,16}$").matches(it) }) return err("语言参数不合法")
        val available = langs(tesseract)
        val usable = wanted.filter { available.contains(it) }
        if (usable.isEmpty()) return err("缺少训练数据：" + wanted.joinToString("+") + "，请先在「组件」里安装")
        outF.parentFile?.mkdirs()
        // tesseract 自己会加 .txt，所以先写到没有扩展名的临时名上
        val stem = File(outF.parentFile, "." + outF.nameWithoutExtension + ".ocr")
        stem.delete()
        File(stem.absolutePath + ".txt").delete()
        val r = exec(listOf(tesseract, inF.absolutePath, stem.absolutePath, "-l", usable.joinToString("+")),
            inF.parentFile)
        val produced = File(stem.absolutePath + ".txt")
        if (r.code != 0 || !produced.isFile) {
            produced.delete()
            return err("识别失败（退出码 ${r.code}）：" + shortErr(r.err))
        }
        if (outF.exists() && !outF.delete()) { produced.delete(); return err("覆盖目标文件失败") }
        if (!produced.renameTo(outF)) { produced.delete(); return err("写入目标文件失败") }
        return JSONObject().put("ok", true)
            .put("path", outF.absolutePath).put("size", outF.length())
            .put("lang", usable.joinToString("+")).toString()
    }

    /** 已安装的语言包，缓存一次；装/卸语言包后由 invalidateLangs() 清掉。 */
    private val langCache = HashMap<String, List<String>>()

    private fun langs(tesseract: String): List<String> {
        langCache[tesseract]?.let { return it }
        // 直接看 TESSDATA_PREFIX 目录：--list-langs 的输出要走 stdout，
        // 而这里只需要「装了哪些语言」，读目录更简单也更准。
        val out = ArrayList<String>()
        val dir = File(context.filesDir, "usr/share/tessdata")
        dir.listFiles()?.forEach { f ->
            if (f.isFile && f.name.endsWith(".traineddata")) out.add(f.name.removeSuffix(".traineddata"))
        }
        Log.i(TAG, "tesseract langs: ${out.joinToString(",")}")
        langCache[tesseract] = out
        return out
    }

    fun invalidateLangs() = langCache.clear()

    private fun shortErr(s: String): String {
        val t = s.trim()
        if (t.isEmpty()) return "没有输出错误信息"
        return if (t.length > 300) t.substring(0, 300) + "…" else t
    }

    private fun err(msg: String): String = JSONObject().put("ok", false).put("error", msg).toString()
}
