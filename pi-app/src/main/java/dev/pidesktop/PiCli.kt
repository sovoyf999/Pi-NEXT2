package dev.pidesktop

import android.content.Context
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.util.TimeZone

/**
 * 一次性调用 `pi` 子命令（不启动交互会话）。
 *
 * `pi mcp list` 会真的去连每个启用的服务器，只有它知道哪个连上了、几个工具、报什么错；
 * `pi mcp login` 会把授权地址打到 stdout 然后在 stdin 上等用户粘贴回调，所以登录必须
 * 是长活任务，不能一次跑完。
 *
 * 用 companion + @JvmStatic 保留 Java 侧的 `PiCli.run(...)` / `PiCli.Sink` / `PiCli.Job`
 * 调用形态，迁移期间不需要同时改 MainActivity。
 */
internal class PiCli private constructor() {

    interface Sink {
        /** 输出一行（stream 为 "out" 或 "err"）。 */
        fun line(stream: String, text: String)

        fun done(code: Int, stdout: String, stderr: String, timedOut: Boolean)
    }

    class Job internal constructor(private val process: Process) {
        @Volatile private var closed = false

        fun write(text: String?) {
            if (closed || text == null) return
            try {
                val out = process.outputStream
                out.write((text + "\n").toByteArray(Charsets.UTF_8))
                out.flush()
            } catch (_: Throwable) {
            }
        }

        fun kill() {
            closed = true
            try {
                // 子进程是自己那一组的组长（见 RuntimeInstaller 的 launcher），
                // 杀掉整组才不会留下 node 子进程。
                val pid = pidOf(process)
                if (pid > 0) {
                    try { android.os.Process.sendSignal(-pid, 15) } catch (_: Throwable) {}
                }
                process.destroy()
            } catch (_: Throwable) {
            }
        }

        fun isAlive(): Boolean = try {
            process.exitValue()
            false
        } catch (_: IllegalThreadStateException) {
            true
        } catch (_: Throwable) {
            false
        }
    }

    companion object {
        private fun pidOf(process: Process): Int = try {
            val method = Process::class.java.getMethod("pid")
            (method.invoke(process) as Number).toInt()
        } catch (_: Throwable) {
            -1
        }

        @JvmStatic
        fun usrDir(context: Context): File = File(context.filesDir, "usr")

        @JvmStatic
        fun nodeBin(context: Context): File = File(usrDir(context), "bin/node")

        @JvmStatic
        fun cliJs(context: Context): File =
            File(usrDir(context), "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")

        @JvmStatic
        fun env(context: Context, cwd: File?): Array<String> {
            val usr = usrDir(context)
            val home = File(context.filesDir, "home")
            val tmp = File(context.filesDir, "tmp")
            home.mkdirs()
            tmp.mkdirs()
            return arrayOf(
                "HOME=" + home.absolutePath,
                "TMPDIR=" + tmp.absolutePath,
                "PWD=" + (cwd?.absolutePath ?: home.absolutePath),
                "PATH=" + File(usr, "bin").absolutePath + ":/system/bin:/system/xbin",
                "LD_LIBRARY_PATH=" + File(usr, "lib").absolutePath,
                "TERM=dumb",
                "LANG=en_US.UTF-8",
                "LC_ALL=en_US.UTF-8",
                "TZ=" + TimeZone.getDefault().id,
                "SSL_CERT_FILE=" + File(usr, "etc/tls/cert.pem").absolutePath,
                "SSL_CERT_DIR=" + File(usr, "etc/tls/certs").absolutePath,
                "OPENSSL_CONF=" + File(usr, "etc/tls/openssl.cnf").absolutePath,
                "NO_COLOR=1",
                "PAGER=cat",
                "GIT_CONFIG_SYSTEM=/dev/null",
                "GIT_CONFIG_NOSYSTEM=1",
            )
        }

        /**
         * 跑一条 pi 子命令。args 里不要带 node/cli.js，这里补。
         * timeoutMs <= 0 表示不限时（登录用）。
         */
        @JvmStatic
        fun run(context: Context, cwd: File?, args: List<String>, timeoutMs: Long, sink: Sink?): Job? {
            val node = nodeBin(context)
            val cli = cliJs(context)
            if (!node.isFile || !cli.isFile) {
                sink?.done(-1, "", "本地运行时还没准备好", false)
                return null
            }
            val command = ArrayList<String>()
            command.add(node.absolutePath)
            command.add(cli.absolutePath)
            command.addAll(args)
            val builder = ProcessBuilder(command)
            builder.directory(cwd ?: File(context.filesDir, "home"))
            builder.environment().clear()
            for (entry in env(context, cwd)) {
                val i = entry.indexOf('=')
                if (i > 0) builder.environment()[entry.substring(0, i)] = entry.substring(i + 1)
            }
            builder.redirectErrorStream(false)

            val process = try {
                builder.start()
            } catch (t: Throwable) {
                sink?.done(-1, "", t.message ?: "", false)
                return null
            }
            val job = Job(process)
            val outBuf = StringBuilder()
            val errBuf = StringBuilder()

            val outThread = Thread({
                try {
                    BufferedReader(InputStreamReader(process.inputStream, Charsets.UTF_8)).use { reader ->
                        var line: String?
                        while (reader.readLine().also { line = it } != null) {
                            val text = line!!
                            synchronized(outBuf) {
                                if (outBuf.length < 512 * 1024) outBuf.append(text).append('\n')
                            }
                            try { sink?.line("out", text) } catch (_: Throwable) {}
                        }
                    }
                } catch (_: Throwable) {
                }
            }, "pi-cli-out")

            val errThread = Thread({
                try {
                    BufferedReader(InputStreamReader(process.errorStream, Charsets.UTF_8)).use { reader ->
                        var line: String?
                        while (reader.readLine().also { line = it } != null) {
                            val text = line!!
                            synchronized(errBuf) {
                                if (errBuf.length < 128 * 1024) errBuf.append(text).append('\n')
                            }
                            try { sink?.line("err", text) } catch (_: Throwable) {}
                        }
                    }
                } catch (_: Throwable) {
                }
            }, "pi-cli-err")
            outThread.isDaemon = true
            errThread.isDaemon = true
            outThread.start()
            errThread.start()

            val timedOut = booleanArrayOf(false)
            val waiter = Thread({
                var code: Int
                try {
                    if (timeoutMs > 0) {
                        // 用轮询代替 waitFor(timeout)：老系统上带超时的 waitFor 不可靠。
                        val deadline = System.currentTimeMillis() + timeoutMs
                        while (System.currentTimeMillis() < deadline) {
                            if (!job.isAlive()) break
                            try { Thread.sleep(120) } catch (_: InterruptedException) {}
                        }
                        if (job.isAlive()) {
                            timedOut[0] = true
                            job.kill()
                        }
                    }
                    code = process.waitFor()
                } catch (t: Throwable) {
                    code = -1
                }
                try { outThread.join(800) } catch (_: InterruptedException) {}
                try { errThread.join(800) } catch (_: InterruptedException) {}
                val out: String
                val err: String
                synchronized(outBuf) { out = outBuf.toString() }
                synchronized(errBuf) { err = errBuf.toString() }
                try { sink?.done(code, out, err, timedOut[0]) } catch (_: Throwable) {}
            }, "pi-cli-wait")
            waiter.isDaemon = true
            waiter.start()
            return job
        }
    }
}
