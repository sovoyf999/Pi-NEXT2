package dev.pidesktop

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.file.Path
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipFile

/**
 * 首次启动时把 assets/usr.zip 解压到 /data/data/<pkg>/files/usr。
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
        private const val TAG = "PiDesktop"
        private const val STAMP = "14"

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

            var zipLength = 0L
            try {
                val afd = context.assets.openFd("usr.zip")
                try { zipLength = afd.length } finally { afd.close() }
            } catch (_: Throwable) {
            }
            if (zipLength <= 0) zipLength = 131L * 1024L * 1024L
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

            File(usr, "bin").listFiles()?.forEach { it.setExecutable(true, false) }
            File(usr, "libexec/git-core").listFiles()?.forEach {
                if (it.isFile) it.setExecutable(true, false)
            }

            val home = File(context.filesDir, "home")
            File(home, "workspace").mkdirs()
            File(context.filesDir, "tmp").mkdirs()
            // One-time cleanup of files left by the pre-PiDesktop app. They are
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
            return usr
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
