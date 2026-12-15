package dev.pidesktop;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Loopback file server for the WebView.
 *
 * The chat used to hand media to the page as base64 data URLs, which means the
 * whole file had to fit in a Java string, a JS string and the WebView heap at
 * once — a 1 GB video could never open, and a 12 MB photo already hurt. This
 * serves workspace files over http://127.0.0.1:<port>/<token>/… with Range
 * support, so <video>, <audio>, <img> and PDF.js stream straight from disk and
 * seeking works.
 *
 * Only binds to loopback, only serves files under the workspace, requires the
 * random token that is generated at startup, and answers GET/HEAD only.
 */
final class MediaServer {
    private final File workspace;
    private final String token;
    private ServerSocket socket;
    private Thread acceptThread;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile int port = 0;

    MediaServer(File workspace) {
        this.workspace = workspace;
        StringBuilder sb = new StringBuilder();
        java.util.Random r = new java.util.Random();
        for (int i = 0; i < 24; i++) sb.append("0123456789abcdef".charAt(r.nextInt(16)));
        this.token = sb.toString();
    }

    int start() {
        if (running.get()) return port;
        try {
            ServerSocket ss = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            socket = ss;
            port = ss.getLocalPort();
            running.set(true);
            acceptThread = new Thread(new Runnable() {
                @Override public void run() { acceptLoop(); }
            }, "pi-media-accept");
            acceptThread.setDaemon(true);
            acceptThread.start();
        } catch (Throwable t) {
            running.set(false);
            port = 0;
        }
        return port;
    }

    void stop() {
        running.set(false);
        try { if (socket != null) socket.close(); } catch (Throwable ignored) { }
        socket = null;
        try { pool.shutdownNow(); } catch (Throwable ignored) { }
    }

    String urlFor(File f) {
        if (port <= 0 || f == null) return "";
        String base = workspace.getAbsolutePath();
        String abs = f.getAbsolutePath();
        String rel = abs.startsWith(base) ? abs.substring(base.length()) : abs;
        // A leading separator would make resolve() treat it as an absolute
        // path outside the workspace and answer 404.
        while (rel.startsWith(File.separator) || rel.startsWith("/")) rel = rel.substring(1);
        try {
            return "http://127.0.0.1:" + port + "/" + token + "/f?p=" +
                    java.net.URLEncoder.encode(rel, "UTF-8");
        } catch (Throwable t) {
            return "";
        }
    }

    private void acceptLoop() {
        while (running.get()) {
            Socket s = null;
            try {
                s = socket.accept();
                final Socket client = s;
                pool.execute(new Runnable() {
                    @Override public void run() { serve(client); }
                });
            } catch (Throwable t) {
                if (!running.get()) return;
                try { if (s != null) s.close(); } catch (Throwable ignored) { }
            }
        }
    }

    private void serve(Socket client) {
        try {
            client.setSoTimeout(15000);
            InputStream raw = new BufferedInputStream(client.getInputStream());
            String requestLine = readLine(raw);
            if (requestLine == null) { client.close(); return; }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) { client.close(); return; }
            String method = parts[0];
            String target = parts[1];
            String rangeHeader = null;
            String line;
            int guard = 0;
            while ((line = readLine(raw)) != null && line.length() > 0 && guard++ < 64) {
                int c = line.indexOf(':');
                if (c <= 0) continue;
                if (line.substring(0, c).trim().equalsIgnoreCase("Range")) {
                    rangeHeader = line.substring(c + 1).trim();
                }
            }
            OutputStream out = new BufferedOutputStream(client.getOutputStream(), 64 * 1024);
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                writeStatus(out, 405, "Method Not Allowed", null, 0);
                out.flush();
                client.close();
                return;
            }
            String prefix = "/" + token + "/f?p=";
            if (!target.startsWith(prefix)) {
                writeStatus(out, 403, "Forbidden", null, 0);
                out.flush();
                client.close();
                return;
            }
            String rel = URLDecoder.decode(target.substring(prefix.length()), "UTF-8");
            File f = resolve(rel);
            if (f == null || !f.isFile()) {
                writeStatus(out, 404, "Not Found", null, 0);
                out.flush();
                client.close();
                return;
            }
            long size = f.length();
            String mime = mimeOf(f.getName());
            String extra = "Accept-Ranges: bytes\r\nCache-Control: no-cache\r\n";
            long start = 0;
            long end = size - 1;
            boolean partial = false;
            if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
                try {
                    String spec = rangeHeader.substring(6).trim();
                    int dash = spec.indexOf('-');
                    if (dash >= 0) {
                        String a = spec.substring(0, dash).trim();
                        String b = spec.substring(dash + 1).trim();
                        if (a.length() > 0) {
                            start = Long.parseLong(a);
                            if (b.length() > 0) end = Long.parseLong(b);
                        } else if (b.length() > 0) {
                            long suffix = Long.parseLong(b);
                            start = Math.max(0, size - suffix);
                        }
                        if (start < 0) start = 0;
                        if (end >= size) end = size - 1;
                        if (start > end) start = end;
                        partial = true;
                    }
                } catch (Throwable ignored) { partial = false; start = 0; end = size - 1; }
            }
            long len = end - start + 1;
            StringBuilder head = new StringBuilder();
            head.append(partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
            head.append("Content-Type: ").append(mime).append("\r\n");
            head.append("Content-Length: ").append(len).append("\r\n");
            if (partial) {
                head.append("Content-Range: bytes ").append(start).append("-").append(end)
                        .append("/").append(size).append("\r\n");
            }
            head.append(extra);
            head.append("Connection: close\r\n\r\n");
            out.write(head.toString().getBytes("UTF-8"));
            if ("HEAD".equals(method) || len <= 0) {
                out.flush();
                client.close();
                return;
            }
            FileInputStream in = new FileInputStream(f);
            try {
                long skipped = 0;
                while (skipped < start) {
                    long n = in.skip(start - skipped);
                    if (n <= 0) break;
                    skipped += n;
                }
                byte[] buf = new byte[64 * 1024];
                long left = len;
                while (left > 0 && running.get()) {
                    int want = (int) Math.min(buf.length, left);
                    int n = in.read(buf, 0, want);
                    if (n <= 0) break;
                    out.write(buf, 0, n);
                    left -= n;
                }
                out.flush();
            } finally {
                try { in.close(); } catch (Throwable ignored) { }
            }
            client.close();
        } catch (Throwable t) {
            try { client.close(); } catch (Throwable ignored) { }
        }
    }

    private File resolve(String rel) {
        try {
            String s = rel == null ? "" : rel.trim();
            if (s.startsWith("file://")) s = s.substring(7);
            File f = new File(s.startsWith("/") ? s : new File(workspace, s).getAbsolutePath());
            String wp = workspace.getCanonicalPath();
            String fp = f.getCanonicalPath();
            if (!fp.startsWith(wp + File.separator)) return null;
            return f;
        } catch (Throwable t) {
            return null;
        }
    }

    private static String readLine(InputStream in) throws IOException {
        StringBuilder sb = new StringBuilder();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') sb.append((char) c);
            if (sb.length() > 8192) break;
        }
        if (c < 0 && sb.length() == 0) return null;
        return sb.toString();
    }

    private static void writeStatus(OutputStream out, int code, String text, String mime, long len) throws IOException {
        String head = "HTTP/1.1 " + code + " " + text + "\r\n" +
                "Content-Length: " + len + "\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes("UTF-8"));
    }

    static String mimeOf(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.US);
        if (n.endsWith(".mp4") || n.endsWith(".m4v")) return "video/mp4";
        if (n.endsWith(".webm")) return "video/webm";
        if (n.endsWith(".mkv")) return "video/x-matroska";
        if (n.endsWith(".mov")) return "video/quicktime";
        if (n.endsWith(".3gp")) return "video/3gpp";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".m4a")) return "audio/mp4";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".ogg") || n.endsWith(".opus")) return "audio/ogg";
        if (n.endsWith(".flac")) return "audio/flac";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".bmp")) return "image/bmp";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".ico")) return "image/x-icon";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html; charset=utf-8";
        if (n.endsWith(".txt") || n.endsWith(".md")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }
}
