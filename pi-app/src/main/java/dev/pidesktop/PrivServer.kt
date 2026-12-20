package dev.pidesktop

import android.content.Context
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * 回环 HTTP 端点：给 Pi 的 privileged_exec 扩展调用 Shizuku 特权命令。
 *
 * 安全边界：
 *  - 只监听 127.0.0.1，任何请求必须带启动时随机生成的 X-Pi-Token；
 *  - 只接受 POST /exec，请求体上限 64 KB，命令长度与超时在 SystemBridge 里再限制；
 *  - token 只通过 Pi 子进程环境变量 PI_PRIV_TOKEN 传递，不写日志、不暴露给 WebView。
 */
internal class PrivServer(context: Context) {
    private val appContext = context.applicationContext
    private val system = SystemBridge(appContext)
    private val token: String = buildString {
        val rnd = SecureRandom()
        val chars = "0123456789abcdef"
        repeat(48) { append(chars[rnd.nextInt(chars.length)]) }
    }
    private var socket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val pool = Executors.newFixedThreadPool(2)
    private val running = AtomicBoolean(false)
    @Volatile private var port = 0

    val url: String get() = if (port > 0) "http://127.0.0.1:$port" else ""
    fun token(): String = token

    fun start(): Int {
        if (running.get()) return port
        try {
            val ss = ServerSocket()
            ss.reuseAddress = true
            ss.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 8)
            socket = ss
            port = ss.localPort
            running.set(true)
            acceptThread = Thread({ acceptLoop() }, "pi-priv-accept").apply {
                isDaemon = true
                start()
            }
        } catch (_: Throwable) {
            running.set(false)
            port = 0
        }
        return port
    }

    fun stop() {
        running.set(false)
        try { socket?.close() } catch (_: Throwable) {}
        socket = null
        try { pool.shutdownNow() } catch (_: Throwable) {}
    }

    private fun acceptLoop() {
        while (running.get()) {
            var client: Socket? = null
            try {
                client = socket?.accept() ?: return
                val accepted = client
                pool.execute { serve(accepted) }
            } catch (_: Throwable) {
                try { client?.close() } catch (_: Throwable) {}
                if (!running.get()) return
            }
        }
    }

    private fun serve(client: Socket) {
        try {
            client.soTimeout = 15000
            val input = BufferedInputStream(client.getInputStream())
            val out = client.getOutputStream()
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(' ')
            val method = parts.getOrNull(0).orEmpty()
            val path = parts.getOrNull(1).orEmpty()
            var tokenHeader = ""
            var contentLength = -1
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx <= 0) continue
                val name = line.substring(0, idx).trim().lowercase()
                val value = line.substring(idx + 1).trim()
                if (name == "x-pi-token") tokenHeader = value
                if (name == "content-length") contentLength = value.toIntOrNull() ?: -1
            }
            if (method != "POST" || path != "/exec") {
                respond(out, 404, JSONObject().put("ok", false).put("error", "not found").toString())
                return
            }
            if (tokenHeader.isEmpty() || tokenHeader.length != token.length) {
                respond(out, 403, JSONObject().put("ok", false).put("error", "forbidden").toString())
                return
            }
            var diff = 0
            for (i in token.indices) diff = diff or (token[i].code xor tokenHeader[i].code)
            if (diff != 0) {
                respond(out, 403, JSONObject().put("ok", false).put("error", "forbidden").toString())
                return
            }
            if (contentLength <= 0 || contentLength > 64 * 1024) {
                respond(out, 413, JSONObject().put("ok", false).put("error", "请求体过大或为空").toString())
                return
            }
            val bodyBytes = ByteArray(contentLength)
            var got = 0
            while (got < contentLength) {
                val n = input.read(bodyBytes, got, contentLength - got)
                if (n < 0) break
                got += n
            }
            if (got != contentLength) {
                respond(out, 400, JSONObject().put("ok", false).put("error", "请求体不完整").toString())
                return
            }
            val req = try { JSONObject(String(bodyBytes, Charsets.UTF_8)) } catch (_: Throwable) {
                JSONObject()
            }
            val command = req.optString("command", "")
            val timeoutMs = req.optInt("timeout_ms", req.optInt("timeoutMs", 30000))
            val cwd = req.optString("cwd", "/")
            val result = system.execViaShizuku(command, timeoutMs, cwd)
            respond(out, 200, result)
        } catch (_: Throwable) {
            try {
                val out = client.getOutputStream()
                respond(out, 500, JSONObject().put("ok", false).put("error", "内部错误").toString())
            } catch (_: Throwable) {}
        } finally {
            try { client.close() } catch (_: Throwable) {}
        }
    }

    private fun respond(out: OutputStream, code: Int, json: String) {
        val body = json.toByteArray(Charsets.UTF_8)
        val head = buildString {
            append("HTTP/1.1 ").append(code).append(" ")
            append(when (code) {
                200 -> "OK"
                403 -> "Forbidden"
                404 -> "Not Found"
                413 -> "Payload Too Large"
                else -> "Bad Request"
            }).append("\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ").append(body.size).append("\r\n")
            append("Cache-Control: no-store\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(head.toByteArray(Charsets.UTF_8))
        out.write(body)
        out.flush()
    }

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        var current: Int
        while (input.read().also { current = it } >= 0) {
            if (current == '\n'.code) break
            if (current != '\r'.code) sb.append(current.toChar())
            if (sb.length > 8192) return null
        }
        return if (current < 0 && sb.isEmpty()) null else sb.toString()
    }
}
