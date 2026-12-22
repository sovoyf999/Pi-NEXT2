package dev.pidesktop

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.Paths
import org.tukaani.xz.XZInputStream
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipFile

/**
 * 首次启动时把 assets/usr.tar.xz 解到 /data/data/<pkg>/files/usr。
 *
 * 为什么是 tar.xz 而不是 zip：包里绝大部分是已压缩的 ELF / node_modules，
 * zip 的 deflate 压不动（131 MB），xz 能压到 78 MB —— APK 直接小 53 MB。
 * 解包用运行时自带的 Python（lzma + tarfile）流式展开，不落地中间 tar。
 * 兼容：老包只有 usr.zip 时仍走 ZipFile 那条路。
 * zip 内是 Termux 风格的目录：bin/node、bin/bash、lib 下的 .so、lib/node_modules/...
 *
 * 安全边界与 Java 版逐条一致：拒绝绝对路径、`..` 分量、盘符，并对 normalize 后的
 * 结果做 base 前缀校验（同时覆盖反斜杠分隔符）；每个条目校验 CRC。
 */
internal class RuntimeInstaller private constructor() {

    interface Progress {
        fun boot(msg: String)
    }

    companion object {
        private const val TAG = "Tau"
        private const val STAMP = "16-javaxz"

        private const val MAX_ENTRIES = 60000
        private const val MAX_UNPACKED = 2048L * 1024 * 1024
        private const val MAX_FILE_BYTES = 512L * 1024 * 1024

        /** 并发调用（启动预热 + PiService.ensureRuntime）串行化，避免同时 deleteRec(usr)。 */
        private val lock = Any()

        /** 本地运行时是否已经是当前 STAMP。 */
        @JvmStatic
        fun isReady(context: Context): Boolean {
            val usr = File(context.filesDir, "usr")
            val ready = File(usr, ".ready")
            return ready.isFile && STAMP == readSmall(ready).trim()
        }

        /**
         * 串行版安装。App 启动时就在后台调用它，别等第一次 startRpc ——
         * 欢迎页第 4 步装的 Termux 库写的是同一个 usr/，如果那时 `.ready`
         * 还是旧 STAMP（或缺失），startRpc 里的 install() 会 deleteRec(usr)
         * 把刚装的库全删掉（用户实测「首页装一半，进去说什么都没安装」）。
         */
        @JvmStatic
        @Throws(IOException::class)
        fun ensure(context: Context, progress: Progress): File = synchronized(lock) {
            install(context, progress)
        }

        @JvmStatic
        @Throws(IOException::class)
        fun install(context: Context, progress: Progress): File {
            val startedAt = System.currentTimeMillis()
            progress.boot("正在检查本地运行时…")
            val usr = File(context.filesDir, "usr")
            val ready = File(usr, ".ready")
            if (ready.isFile && STAMP == readSmall(ready).trim()) {
                progress.boot("本地运行时已就绪")
                return usr
            }

            val xzName = "usr.tar.xz"
            // 用 openFd 判断资产是否存在：它要求资产是未压缩存放的（我们已 noCompress "xz"），
            // 比 open().read() 更能反映真实可读性。
            val useXz = try {
                context.assets.openFd(xzName).use { true }
            } catch (_: Throwable) {
                try { context.assets.open(xzName).use { true } } catch (_: Throwable) { false }
            }
            var zipLength = 0L
            try {
                val afd = context.assets.openFd(if (useXz) xzName else "usr.zip")
                try { zipLength = afd.length } finally { afd.close() }
            } catch (_: Throwable) {
            }
            if (zipLength <= 0) zipLength = if (useXz) 79L * 1024L * 1024L else 131L * 1024L * 1024L
            // Peak usage is the cache copy plus the extracted tree (~2.6x the zip).
            val need = zipLength * 4L
            val free = context.filesDir.usableSpace
            if (free > 0 && free < need) {
                throw IOException(
                    "存储空间不足：首次启动需要约 " + (need / (1024L * 1024L)) +
                        " MB，当前可用 " + (free / (1024L * 1024L)) + " MB"
                )
            }

            deleteRec(usr)
            if (!usr.mkdirs() && !usr.isDirectory) {
                throw IOException("无法创建运行时目录: $usr")
            }

            if (useXz) {
                val pack = File(context.cacheDir, xzName)
                progress.boot("首次启动：正在复制运行时包…")
                copyAsset(context, xzName, pack, progress)
                progress.boot("首次启动：正在展开本地运行时…")
                try {
                    extractTarXz(context, pack, usr, progress)
                } finally {
                    try { pack.delete() } catch (_: Throwable) {}
                }
                finishInstall(context, usr, ready, startedAt, progress)
                return usr
            }

            val zip = File(context.cacheDir, "usr.zip")
            progress.boot("首次启动：正在复制运行时包（约 131 MB）…")
            copyAsset(context, "usr.zip", zip, progress)
            progress.boot("首次启动：正在解压本地运行时（约 370 MB）…")

            val buffer = ByteArray(65536)
            val base: Path = usr.toPath().toRealPath()
            var done = 0
            var total = 0
            try {
                ZipFile(zip).use { zipFile ->
                    total = zipFile.size()
                    val entries = zipFile.entries()
                    while (entries.hasMoreElements()) {
                        val entry = entries.nextElement()
                        var name = entry.name
                        if (name.startsWith("usr/")) name = name.substring(4)
                        if (name.isEmpty()) continue
                        // Zip Slip guard：先拒绝对路径、`..` 分量与盘符，
                        // 再用 normalize 后的前缀判定兜底（反斜杠、盘符都覆盖）。
                        if (name.startsWith("/") || name.startsWith("\\")) continue
                        var unsafe = false
                        for (part in name.split(Regex("[/\\\\]"))) {
                            if (part == ".." || part.indexOf(':') >= 0) { unsafe = true; break }
                        }
                        if (unsafe) continue

                        val resolved = base.resolve(name).normalize()
                        if (!resolved.startsWith(base) || resolved == base) continue
                        val file = resolved.toFile()
                        if (entry.isDirectory) {
                            file.mkdirs()
                        } else {
                            file.parentFile?.mkdirs()
                            zipFile.getInputStream(entry).use { input ->
                                FileOutputStream(file).use { output ->
                                    val crc = CRC32()
                                    var n: Int
                                    while (input.read(buffer).also { n = it } > 0) {
                                        output.write(buffer, 0, n)
                                        crc.update(buffer, 0, n)
                                    }
                                    if (entry.crc >= 0 && entry.crc != crc.value) {
                                        file.delete()
                                        throw IOException("运行时包校验失败: $name")
                                    }
                                }
                            }
                            if (name.startsWith("bin/") || name.startsWith("libexec/") || name.endsWith("/ptyhost")) {
                                file.setExecutable(true, false)
                            }
                        }

                        done++
                        if (total > 0 && (done % 400 == 0 || done == total)) {
                            val pct = (done.toLong() * 100L / total.toLong()).toInt()
                            progress.boot("首次启动：展开本地运行时 $pct%")
                        }
                    }
                }
            } finally {
                try { zip.delete() } catch (_: Throwable) {}
            }

            finishInstall(context, usr, ready, startedAt, progress)
            return usr
        }

        /** 解包后的收尾：可执行位、目录、遗留清理、写 .ready。 */
        private fun finishInstall(
            context: Context, usr: File, ready: File,
            startedAt: Long, progress: Progress
        ) {
            File(usr, "bin").listFiles()?.forEach { it.setExecutable(true, false) }
            File(usr, "libexec/git-core").listFiles()?.forEach {
                if (it.isFile) it.setExecutable(true, false)
            }

            val home = File(context.filesDir, "home")
            File(home, "workspace").mkdirs()
            File(context.filesDir, "tmp").mkdirs()
            // One-time cleanup of files left by the pre-PiDesktop (now Tau) app. They are
            // unused by this codebase; one of them is a stale gateway token.
            for (legacy in arrayOf(
                "ccapp-providers.json", "ccapp-session-seals.json",
                ".gateway-token", "gateway.log",
            )) {
                try { deleteRec(File(home, legacy)) } catch (_: Throwable) {}
            }

            writeSmall(ready, STAMP)
            try {
                FileOutputStream(ready, true).use { it.fd.sync() }
            } catch (_: Throwable) {
            }
            progress.boot("本地运行时已就绪（" + ((System.currentTimeMillis() - startedAt) / 1000) + " 秒）")
        }

        /**
         * 解开 tar.xz —— 纯 Java 实现，不启动任何外部进程。
         *
         * 之前试过 `ProcessBuilder("/system/bin/tar", "-xJf", ...)`：在 shell 里能跑，
         * 但应用进程（untrusted_app 域）里一跑就失败，首次启动直接起不来 Pi。
         * 系统工具在应用沙箱里不可靠，所以用 org.tukaani:xz（约 120 KB）自己解。
         *
         * 内存：XZInputStream 是流式的，tar 也是边读边写，峰值只跟单个文件大小有关
         * （最大的 bin/node 51 MB），不会把 370 MB 一次性读进来。
         */
        private fun extractTarXz(context: Context, pack: File, usr: File, progress: Progress) {
            val base: Path = usr.toPath().toRealPath()
            var entries = 0
            var total = 0L
            var pendingName: String? = null
            var pendingLink: String? = null
            val buf = ByteArray(65536)
            FileInputStream(pack).use { raw ->
                XZInputStream(raw, 64 * 1024 * 1024).use { xz ->
                    while (true) {
                        val header = ByteArray(512)
                        if (!readFully(xz, header, 512)) break
                        if (header.all { it == 0.toByte() }) break
                        entries++
                        if (entries > MAX_ENTRIES) throw IOException("运行时包条目数异常")
                        val sizeField = String(header, 124, 12, Charsets.US_ASCII)
                            .trim().trimEnd('\u0000').trim()
                        val size = if (sizeField.isEmpty()) 0L else sizeField.toLong(8)
                        val type = header[156].toInt().toChar()
                        val padded = ((size + 511) / 512) * 512

                        // GNU 长文件名 / PAX 扩展头（tar 里超长路径用前置条目承载）
                        if (type == 'L' || type == 'K' || type == 'x') {
                            if (size < 0 || size > 1_000_000L) { skipFully(xz, padded); continue }
                            val data = ByteArray(size.toInt())
                            if (!readFully(xz, data, data.size)) break
                            skipFully(xz, padded - size)
                            val text = String(data, Charsets.UTF_8).trimEnd('\u0000')
                            when (type) {
                                'L' -> pendingName = text
                                'K' -> pendingLink = text
                                else -> for (line in text.split('\n')) {
                                    val sp = line.indexOf(' ')
                                    if (sp <= 0) continue
                                    val kv = line.substring(sp + 1)
                                    if (kv.startsWith("path=")) pendingName = kv.substring(5)
                                    else if (kv.startsWith("linkpath=")) pendingLink = kv.substring(9)
                                }
                            }
                            continue
                        }

                        val rawName = String(header, 0, 100, Charsets.UTF_8).trimEnd('\u0000')
                        val prefix = String(header, 345, 155, Charsets.UTF_8).trimEnd('\u0000')
                        var name = pendingName ?: (if (prefix.isNotEmpty()) "$prefix/$rawName" else rawName)
                        val linkTarget = pendingLink
                        pendingName = null
                        pendingLink = null
                        name = name.trimStart('.', '/')

                        // Zip Slip 同等的边界校验：拒绝对路径、`..`、盘符
                        var unsafe = false
                        for (part in name.split(Regex("[/\\\\]"))) {
                            if (part == ".." || part.indexOf(':') >= 0) { unsafe = true; break }
                        }
                        val dest: Path? = if (unsafe || name.isEmpty()) null else {
                            val r = base.resolve(name).normalize()
                            if (r.startsWith(base) && r != base) r else null
                        }

                        when (type) {
                            '5' -> { // 目录
                                if (dest != null) Files.createDirectories(dest)
                                skipFully(xz, padded)
                            }
                            '2' -> { // 软链
                                skipFully(xz, padded)
                                if (dest != null && linkTarget != null) {
                                    try {
                                        Files.createDirectories(dest.parent)
                                        if (Files.exists(dest, LinkOption.NOFOLLOW_LINKS)) Files.delete(dest)
                                        Files.createSymbolicLink(dest, Paths.get(linkTarget))
                                    } catch (_: Throwable) { }
                                }
                            }
                            '0', '\u0000', '7' -> { // 普通文件
                                if (dest == null) { skipFully(xz, padded); continue }
                                if (size > MAX_FILE_BYTES) throw IOException("运行时包单文件过大: $name")
                                Files.createDirectories(dest.parent)
                                FileOutputStream(dest.toFile()).use { out ->
                                    var left = size
                                    while (left > 0) {
                                        val want = minOf(left, buf.size.toLong()).toInt()
                                        val n = xz.read(buf, 0, want)
                                        if (n <= 0) throw IOException("运行时包被截断: $name")
                                        out.write(buf, 0, n)
                                        left -= n
                                        total += n
                                        if (total > MAX_UNPACKED) throw IOException("运行时包解压后过大")
                                    }
                                }
                                skipFully(xz, padded - size)
                                if (name.startsWith("bin/") || name.startsWith("libexec/") ||
                                    name.startsWith("sbin/") || name.endsWith("/ptyhost")
                                ) {
                                    try { dest.toFile().setExecutable(true, false) } catch (_: Throwable) { }
                                }
                                if (entries % 800 == 0) {
                                    progress.boot("首次启动：展开本地运行时 " +
                                        (total / (1024L * 1024L)) + " MB")
                                }
                            }
                            else -> skipFully(xz, padded)
                        }
                    }
                }
            }
            if (!File(usr, "bin/node").isFile) throw IOException("运行时包不完整（缺少 bin/node）")
            Log.i(TAG, "tar.xz extracted: $entries entries, $total bytes")
        }

        @Throws(IOException::class)
        private fun copyAsset(context: Context, name: String, dst: File, progress: Progress) {
            context.assets.open(name).use { input ->
                FileOutputStream(dst).use { output ->
                    val buffer = ByteArray(262144)
                    var total = 0L
                    var lastMark = 0L
                    var n: Int
                    while (input.read(buffer).also { n = it } > 0) {
                        output.write(buffer, 0, n)
                        total += n
                        if (total - lastMark >= 16L * 1024L * 1024L) {
                            lastMark = total
                            progress.boot("正在复制运行时包 " + (total / (1024L * 1024L)) + " MB")
                        }
                    }
                    Log.i(TAG, "asset $name copied: $total bytes")
                }
            }
        }

        private fun readSmall(file: File): String = try {
            FileInputStream(file).use { input ->
                val bytes = ByteArray(64)
                val n = input.read(bytes)
                if (n <= 0) "" else String(bytes, 0, n, Charsets.UTF_8)
            }
        } catch (_: Throwable) {
            ""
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

        private fun writeSmall(file: File, text: String) {
            try {
                FileOutputStream(file).use { it.write(text.toByteArray(Charsets.UTF_8)) }
            } catch (_: Throwable) {
            }
        }

        private fun deleteRec(file: File?) {
            if (file == null || !file.exists()) return
            if (file.isDirectory) {
                file.listFiles()?.forEach { deleteRec(it) }
            }
            file.delete()
        }
    }
}
