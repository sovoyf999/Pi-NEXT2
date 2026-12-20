package dev.pidesktop

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Locale
import java.util.Random
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Loopback file server for the WebView. Streams workspace files over HTTP with
 * Range support so video/audio/PDF never go through a base64 Java→JS string.
 * Binds to loopback only, requires a startup-random token, answers GET/HEAD only.
 */
internal class MediaServer(private val workspace: File) {
    private val token: String = buildString {
        val random = Random()
        repeat(24) { append("0123456789abcdef"[random.nextInt(16)]) }
    }
    private var socket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val pool = Executors.newFixedThreadPool(4)
    private val running = AtomicBoolean(false)
    @Volatile private var port = 0

    fun start(): Int {
        if (running.get()) return port
        try {
            val serverSocket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
            socket = serverSocket
            port = serverSocket.localPort
            running.set(true)
            acceptThread = Thread({ acceptLoop() }, "pi-media-accept").apply {
                isDaemon = true
                start()
            }
        } catch (t: Throwable) {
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

    fun urlFor(file: File?): String {
        if (port <= 0 || file == null) return ""
        val base = workspace.absolutePath
        val absolute = file.absolutePath
        var relative = if (absolute.startsWith(base)) absolute.substring(base.length) else absolute
        while (relative.startsWith(File.separator) || relative.startsWith("/")) relative = relative.substring(1)
        return try {
            "http://127.0.0.1:$port/$token/f?p=" + URLEncoder.encode(relative, "UTF-8")
        } catch (t: Throwable) {
            ""
        }
    }

    private fun acceptLoop() {
        while (running.get()) {
            var client: Socket? = null
            try {
                client = socket?.accept() ?: return
                val accepted = client
                pool.execute { serve(accepted) }
            } catch (t: Throwable) {
                if (!running.get()) return
                try { client?.close() } catch (_: Throwable) {}
            }
        }
    }

    private fun serve(client: Socket) {
        try {
            client.soTimeout = 15000
            val raw = BufferedInputStream(client.getInputStream())
            val requestLine = readLine(raw) ?: run { client.close(); return }
            val parts = requestLine.split(" ", limit = 2)
            if (parts.size < 2) { client.close(); return }
            val method = parts[0]
            val target = parts[1]
            var rangeHeader: String? = null
            var originHeader: String? = null
            var line: String?
            var guard = 0
            while (readLine(raw).also { line = it } != null && line!!.isNotEmpty() && guard++ < 64) {
                val colon = line!!.indexOf(':')
                if (colon <= 0) continue
                val key = line!!.substring(0, colon).trim()
                if (key.equals("Range", ignoreCase = true)) {
                    rangeHeader = line!!.substring(colon + 1).trim()
                } else if (key.equals("Origin", ignoreCase = true)) {
                    originHeader = line!!.substring(colon + 1).trim()
                }
            }
            val out = BufferedOutputStream(client.getOutputStream(), 64 * 1024)
            if (method != "GET" && method != "HEAD") {
                writeStatus(out, 405, "Method Not Allowed", 0)
                out.flush(); client.close(); return
            }
            // 来源收紧：对端必须是回环；带 Origin 时只接受本机回环或 null（file://）。
            if (!originAllowed(originHeader, client.inetAddress?.hostAddress)) {
                writeStatus(out, 403, "Forbidden", 0)
                out.flush(); client.close(); return
            }
            val prefix = "/$token/f?p="
            if (!target.startsWith(prefix)) {
                writeStatus(out, 403, "Forbidden", 0)
                out.flush(); client.close(); return
            }
            val file = resolve(URLDecoder.decode(target.substring(prefix.length), "UTF-8"))
            if (file == null || !file.isFile) {
                writeStatus(out, 404, "Not Found", 0)
                out.flush(); client.close(); return
            }
            val size = file.length()
            val mime = mimeOf(file.name)
            var start = 0L
            var end = size - 1
            var partial = false
            if (rangeHeader?.startsWith("bytes=") == true) {
                try {
                    val spec = rangeHeader!!.substring(6).trim()
                    val dash = spec.indexOf('-')
                    if (dash >= 0) {
                        val a = spec.substring(0, dash).trim()
                        val b = spec.substring(dash + 1).trim()
                        if (a.isNotEmpty()) {
                            start = a.toLong()
                            if (b.isNotEmpty()) end = b.toLong()
                        } else if (b.isNotEmpty()) {
                            start = (size - b.toLong()).coerceAtLeast(0)
                        }
                        start = start.coerceAtLeast(0)
                        if (end >= size) end = size - 1
                        if (start > end) start = end
                        partial = true
                    }
                } catch (t: Throwable) {
                    partial = false; start = 0; end = size - 1
                }
            }
            val len = end - start + 1
            val head = buildString {
                append(if (partial) "HTTP/1.1 206 Partial Content\r\n" else "HTTP/1.1 200 OK\r\n")
                append("Content-Type: ").append(mime).append("\r\n")
                append("Content-Length: ").append(len).append("\r\n")
                if (partial) append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(size).append("\r\n")
                append("Accept-Ranges: bytes\r\nCache-Control: no-cache\r\n")
                append("Connection: close\r\n\r\n")
            }
            out.write(head.toByteArray(Charsets.UTF_8))
            if (method == "HEAD" || len <= 0) {
                out.flush(); client.close(); return
            }
            FileInputStream(file).use { input ->
                var skipped = 0L
                while (skipped < start) {
                    val n = input.skip(start - skipped)
                    if (n <= 0) break
                    skipped += n
                }
                val buffer = ByteArray(64 * 1024)
                var left = len
                while (left > 0 && running.get()) {
                    val want = minOf(buffer.size.toLong(), left).toInt()
                    val n = input.read(buffer, 0, want)
                    if (n <= 0) break
                    out.write(buffer, 0, n)
                    left -= n
                }
                out.flush()
            }
            client.close()
        } catch (t: Throwable) {
            try { client.close() } catch (_: Throwable) {}
        }
    }

    private fun resolve(relative: String?): File? = try {
        var path = relative?.trim().orEmpty()
        if (path.startsWith("file://")) path = path.substring(7)
        val file = File(if (path.startsWith("/")) path else File(workspace, path).absolutePath)
        val workspacePath = workspace.canonicalPath
        if (!file.canonicalPath.startsWith(workspacePath + File.separator)) null else file
    } catch (t: Throwable) {
        null
    }

    companion object {
        /**
         * 与 assets/path-core.js originAllowed 一致：只接受回环对端；带 Origin
         * 时必须是本机回环或 "null"（WebView 从 file:// 发起的请求）。
         */
        fun originAllowed(origin: String?, remote: String?): Boolean {
            val r = remote?.trim().orEmpty()
            if (r.isNotEmpty() && r != "127.0.0.1" && r != "::1" && r != "localhost") return false
            val o = origin?.trim()?.lowercase(Locale.US).orEmpty()
            if (o.isEmpty()) return true
            if (o == "null") return true
            return Regex("^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$").matches(o)
        }

        @JvmStatic
        fun mimeOf(name: String?): String {
            val lower = name?.lowercase(Locale.US) ?: ""
            return when {
                lower.endsWith(".mp4") || lower.endsWith(".m4v") -> "video/mp4"
                lower.endsWith(".webm") -> "video/webm"
                lower.endsWith(".mkv") -> "video/x-matroska"
                lower.endsWith(".mov") -> "video/quicktime"
                lower.endsWith(".3gp") -> "video/3gpp"
                lower.endsWith(".mp3") -> "audio/mpeg"
                lower.endsWith(".m4a") -> "audio/mp4"
                lower.endsWith(".wav") -> "audio/wav"
                lower.endsWith(".ogg") || lower.endsWith(".opus") -> "audio/ogg"
                lower.endsWith(".flac") -> "audio/flac"
                lower.endsWith(".png") -> "image/png"
                lower.endsWith(".gif") -> "image/gif"
                lower.endsWith(".webp") -> "image/webp"
                lower.endsWith(".bmp") -> "image/bmp"
                lower.endsWith(".svg") -> "image/svg+xml"
                lower.endsWith(".ico") -> "image/x-icon"
                lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
                lower.endsWith(".pdf") -> "application/pdf"
                lower.endsWith(".html") || lower.endsWith(".htm") -> "text/html; charset=utf-8"
                lower.endsWith(".txt") || lower.endsWith(".md") -> "text/plain; charset=utf-8"
                else -> "application/octet-stream"
            }
        }

        private fun readLine(input: InputStream): String? {
            val sb = StringBuilder()
            var current = -1
            while (input.read().also { current = it } >= 0) {
                if (current == '\n'.code) break
                if (current != '\r'.code) sb.append(current.toChar())
                if (sb.length > 8192) break
            }
            return if (current < 0 && sb.isEmpty()) null else sb.toString()
        }

        private fun writeStatus(out: OutputStream, code: Int, text: String, len: Long) {
            val head = "HTTP/1.1 $code $text\r\nContent-Length: $len\r\nConnection: close\r\n\r\n"
            out.write(head.toByteArray(Charsets.UTF_8))
        }
    }
}
