package dev.pidesktop

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * Pi 运行时（`@earendil-works/pi-coding-agent`）的独立更新。
 *
 * 为什么要单独一条路：Pi 本身迭代很快，而它躺在 usr.zip 里，跟着 APK 走 ——
 * 上游发一个版本就得重打 137 MB 的运行时包再发一个 APK。这里改成从 npm 装：
 * 运行时自带 node 与 npm，用它们把新版本装到暂存目录，校验通过后整目录换上去。
 *
 * 为什么用 `--install-strategy=nested`：默认的 hoist 会把依赖摊到 `node_modules/`
 * 顶层，那样就没法整目录替换，也可能和运行时里已有的包互相顶掉。嵌套安装后
 * `pi-coding-agent/` 是自包含的，换目录等于换版本。
 *
 * 为什么 `--ignore-scripts`：安装脚本是任意代码执行，而我们只需要 dist。上游
 * 唯一的 postinstall（protobufjs）只是写点生成代码，dist 里已经有产物。
 *
 * 失败不留半成品：先在 `usr-update/stage` 装完并校验版本号，再 rename 换目录；
 * rename 失败会把备份 rename 回去。旧版本保留为 `pi-coding-agent.prev`，可以来回切。
 */
internal class PiUpdater private constructor() {

    interface Progress {
        fun onProgress(msg: String)
        /** pct 为 -1 表示不确定进度（还在解析包，不知道总量）。 */
        fun onPercent(pct: Int) {}
    }

    companion object {
        private const val TAG = "PiDesktop"
        private const val PKG = "@earendil-works/pi-coding-agent"
        private const val DIST_TAGS =
            "https://registry.npmjs.org/-/package/@earendil-works%2fpi-coding-agent/dist-tags"
        private const val NPM_TIMEOUT_MS = 10 * 60 * 1000L
        /** 实测 1.10.0 装完 183 个包，用来把 fetch 条数换算成百分比。 */
        private const val EST_PACKAGES = 183

        /** 暂存目录 + 换目录时两份并存，留足余量。 */
        private const val NEED_BYTES = 600L * 1024L * 1024L

        private val VERSION_RE =
            Regex("^\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.\\-]{1,32})?$")

        private fun err(msg: String): String = JSONObject()
            .put("ok", false)
            .put("error", msg)
            .toString()

        private fun scopeDir(context: Context): File =
            File(context.filesDir, "usr/lib/node_modules/@earendil-works")

        private fun pkgDir(context: Context): File = File(scopeDir(context), "pi-coding-agent")

        private fun prevDir(context: Context): File = File(scopeDir(context), "pi-coding-agent.prev")

        /** 读某个目录里 package.json 的 version，读不到返回空串。 */
        private fun versionOf(dir: File): String {
            val pkg = File(dir, "package.json")
            if (!pkg.isFile) return ""
            return try {
                val text = pkg.readText(Charsets.UTF_8)
                JSONObject(text).optString("version", "")
            } catch (_: Throwable) {
                ""
            }
        }

        @JvmStatic
        fun info(context: Context): String {
            val cur = versionOf(pkgDir(context))
            val prev = versionOf(prevDir(context))
            return JSONObject()
                .put("ok", true)
                .put("installed", cur)
                .put("previous", prev)
                .put("canRollback", prev.isNotEmpty())
                .toString()
        }

        /**
         * 查 npm 上 latest 标签的版本。只读公开接口，不带任何本机信息。
         * dist-tags 只有几十字节，比整份 packument 小两个数量级。
         */
        @JvmStatic
        fun latestVersion(): String {
            var conn: java.net.HttpURLConnection? = null
            try {
                conn = java.net.URL(DIST_TAGS).openConnection() as java.net.HttpURLConnection
                conn.requestMethod = "GET"
                conn.connectTimeout = 8000
                conn.readTimeout = 10000
                conn.setRequestProperty("Accept", "application/json")
                conn.setRequestProperty("User-Agent", "PiDesktop-Android")
                val code = conn.responseCode
                if (code < 200 || code >= 300) return err("npm 返回 HTTP $code")
                val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val latest = JSONObject(text).optString("latest", "")
                if (!VERSION_RE.matches(latest)) return err("npm 返回的版本号无法识别")
                return JSONObject().put("ok", true).put("latest", latest).toString()
            } catch (t: Throwable) {
                // Kotlin 的 String 是 kotlin.String，没有静态 valueOf。
                val m = java.lang.String.valueOf(t.message)
                return err("连不上 npm：" + (if (m.length > 160) m.substring(0, 160) else m))
            } finally {
                try { conn?.disconnect() } catch (_: Throwable) {}
            }
        }

        /**
         * 装一个指定版本并换上去。调用方必须先停掉所有 Pi 会话（RPC / 终端），
         * 否则正在跑的 node 进程会读到一个半换掉的目录。
         */
        @JvmStatic
        fun install(context: Context, version: String, progress: Progress): String {
            if (!VERSION_RE.matches(version)) return err("版本号不合法")
            val usr = File(context.filesDir, "usr")
            val node = File(usr, "bin/node")
            val npmCli = File(usr, "lib/node_modules/npm/bin/npm-cli.js")
            if (!node.isFile || !npmCli.isFile) return err("本地运行时里没有 npm，无法在线更新 Pi")

            val free = context.filesDir.usableSpace
            if (free in 1 until NEED_BYTES) {
                return err("存储空间不足：更新 Pi 需要约 " + (NEED_BYTES / (1024 * 1024)) +
                    " MB，当前可用 " + (free / (1024 * 1024)) + " MB")
            }

            val stageRoot = File(context.filesDir, "usr-update")
            val stage = File(stageRoot, "stage")
            deleteRec(stageRoot)
            if (!stage.mkdirs() && !stage.isDirectory) return err("无法创建暂存目录")

            try {
                progress.onProgress("正在下载 Pi $version（约 200 MB，视网络 1–3 分钟）…")
                val fail = runNpm(context, node, npmCli, stage, version, progress)
                if (fail != null) return err(fail)

                progress.onPercent(96)
                progress.onProgress("正在校验安装结果…")
                val staged = File(stage, "node_modules/$PKG")
                val got = versionOf(staged)
                if (got != version) {
                    return err("安装结果版本不符：期望 $version，实际 " +
                        (if (got.isEmpty()) "读不到" else got))
                }
                if (!File(staged, "dist/bundle/cli.js").isFile) return err("安装结果缺少 cli.js")

                progress.onPercent(98)
                progress.onProgress("正在替换运行时…")
                val target = pkgDir(context)
                val prev = prevDir(context)
                target.parentFile?.mkdirs()
                deleteRec(prev)
                val hadOld = target.isDirectory
                if (hadOld && !target.renameTo(prev)) {
                    return err("无法备份旧版本（可能有 Pi 进程还在用）")
                }
                if (!staged.renameTo(target)) {
                    if (hadOld) prev.renameTo(target)
                    return err("替换失败，已恢复原版本")
                }
                Log.i(TAG, "pi runtime updated to $version (backup=${hadOld})")
                progress.onPercent(100)
                progress.onProgress("已更新到 Pi $version")
                return JSONObject()
                    .put("ok", true)
                    .put("installed", version)
                    .put("canRollback", prev.isDirectory)
                    .toString()
            } finally {
                deleteRec(stageRoot)
            }
        }

        /** 在当前版本与 `pi-coding-agent.prev` 之间对调，等于在两次更新之间来回切。 */
        @JvmStatic
        fun rollback(context: Context, progress: Progress): String {
            val target = pkgDir(context)
            val prev = prevDir(context)
            if (!prev.isDirectory) return err("没有可回退的版本")
            if (!target.isDirectory) {
                if (!prev.renameTo(target)) return err("回退失败")
                progress.onProgress("已回退")
                return JSONObject().put("ok", true).put("installed", versionOf(target)).toString()
            }
            val aside = File(scopeDir(context), "pi-coding-agent.rollback")
            deleteRec(aside)
            if (!target.renameTo(aside)) return err("无法移动当前版本（可能有 Pi 进程还在用）")
            if (!prev.renameTo(target)) {
                aside.renameTo(target)
                return err("回退失败，已保持原版本")
            }
            if (!aside.renameTo(prev)) {
                // 备份位没换成功不影响主目录，只是下次不能回退；如实告知。
                deleteRec(aside)
            }
            val now = versionOf(target)
            progress.onProgress("已回退到 Pi $now")
            return JSONObject()
                .put("ok", true)
                .put("installed", now)
                .put("canRollback", prev.isDirectory)
                .toString()
        }

        /**
         * 用运行时自带的 npm 做一次嵌套安装。返回 null 表示成功，否则返回给用户看的错误。
         */
        private fun runNpm(
            context: Context,
            node: File,
            npmCli: File,
            stage: File,
            version: String,
            progress: Progress,
        ): String? {
            val cmd = listOf(
                node.absolutePath,
                npmCli.absolutePath,
                "install",
                "$PKG@$version",
                "--prefix", stage.absolutePath,
                "--install-strategy=nested",
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
                // http 级别会逐条打印每个包的下载，我们据此估算进度。
                // 正常成功时这些行也只在日志里，不影响结果。
                "--loglevel=http",
            )
            val pb = ProcessBuilder(cmd)
            pb.directory(stage)
            pb.environment().clear()
            for (entry in PiCli.env(context, stage)) {
                val i = entry.indexOf('=')
                if (i > 0) pb.environment()[entry.substring(0, i)] = entry.substring(i + 1)
            }
            pb.redirectErrorStream(true)

            val process = try {
                pb.start()
            } catch (t: Throwable) {
                return "启动 npm 失败：" + (t.message ?: "")
            }
            val tail = StringBuilder()
            // 读取线程写、进度回调读，用原子量避免可见性问题（局部变量不能 @Volatile）。
            val fetched = java.util.concurrent.atomic.AtomicInteger(0)
            val reader = Thread({
                try {
                    process.inputStream.bufferedReader(Charsets.UTF_8).use { r ->
                        var line: String?
                        var n = 0
                        while (r.readLine().also { line = it } != null) {
                            val text = line!!
                            if (text.isBlank()) continue
                            synchronized(tail) {
                                tail.append(text).append('\n')
                                if (tail.length > 4000) tail.delete(0, tail.length - 4000)
                            }
                            n++
                            // npm 每个包一行 "http fetch GET 200 <url> <ms>"。
                            // 用已完成的 fetch 条数估进度：总包数装完后才知道，
                            // 所以先按 183（实测）做分母，超过就封顶 95%。
                            if (text.contains("http fetch") || text.contains("http GET")) {
                                val got = fetched.incrementAndGet()
                                progress.onPercent(Math.min(95, got * 100 / EST_PACKAGES))
                                progress.onProgress("正在下载 Pi $version（已取 $got 个包）…")
                            }
                        }
                    }
                } catch (_: Throwable) {
                }
            }, "pi-update-npm")
            reader.isDaemon = true
            reader.start()

            val deadline = System.currentTimeMillis() + NPM_TIMEOUT_MS
            while (true) {
                try {
                    process.exitValue()
                    break
                } catch (_: IllegalThreadStateException) {
                }
                if (System.currentTimeMillis() > deadline) {
                    try { process.destroy() } catch (_: Throwable) {}
                    return "npm 超时（超过 " + (NPM_TIMEOUT_MS / 60000) + " 分钟），已中止"
                }
                try { Thread.sleep(200) } catch (_: InterruptedException) {}
            }
            try { reader.join(1500) } catch (_: InterruptedException) {}
            val code = try { process.exitValue() } catch (_: Throwable) { -1 }
            if (code != 0) {
                val detail = synchronized(tail) { tail.toString() }.trim()
                val last = if (detail.length > 400) detail.substring(detail.length - 400) else detail
                return "npm 安装失败（退出码 $code）" + (if (last.isEmpty()) "" else "：" + last)
            }
            return null
        }

        private fun deleteRec(file: File?) {
            if (file == null || !file.exists()) return
            if (file.isDirectory) file.listFiles()?.forEach { deleteRec(it) }
            file.delete()
        }
    }
}
