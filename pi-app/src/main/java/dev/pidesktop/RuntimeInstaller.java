package dev.pidesktop;

import android.content.Context;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Path;
import java.util.Enumeration;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * 首次启动时把 assets/usr.zip 解压到 /data/data/<pkg>/files/usr。
 * zip 内是 Termux 风格的目录：bin/node、bin/bash、lib/*.so、lib/node_modules/...
 */
final class RuntimeInstaller {
    interface Progress {
        void boot(String msg);
    }

    private static final String TAG = "PiDesktop";
    private static final String STAMP = "14";

    private RuntimeInstaller() {
    }

    static File install(Context ctx, Progress p) throws IOException {
        long t0 = System.currentTimeMillis();
        p.boot("正在检查本地运行时…");
        File usr = new File(ctx.getFilesDir(), "usr");
        File ready = new File(usr, ".ready");
        if (ready.isFile() && STAMP.equals(readSmall(ready).trim())) {
            p.boot("本地运行时已就绪");
            return usr;
        }

        long zipLen = 0;
        try {
            android.content.res.AssetFileDescriptor afd = ctx.getAssets().openFd("usr.zip");
            try { zipLen = afd.getLength(); } finally { afd.close(); }
        } catch (Throwable ignored) { }
        if (zipLen <= 0) zipLen = 131L * 1024L * 1024L;
        // Peak usage is the cache copy plus the extracted tree (~2.6x the zip).
        long need = zipLen * 4L;
        long free = ctx.getFilesDir().getUsableSpace();
        if (free > 0 && free < need) {
            throw new IOException("存储空间不足：首次启动需要约 " + (need / (1024L * 1024L))
                    + " MB，当前可用 " + (free / (1024L * 1024L)) + " MB");
        }

        deleteRec(usr);
        if (!usr.mkdirs() && !usr.isDirectory()) {
            throw new IOException("无法创建运行时目录: " + usr);
        }

        File zip = new File(ctx.getCacheDir(), "usr.zip");
        p.boot("首次启动：正在复制运行时包（约 131 MB）…");
        copyAsset(ctx, "usr.zip", zip, p);
        p.boot("首次启动：正在解压本地运行时（约 370 MB）…");

        int total;
        int done = 0;
        byte[] buf = new byte[65536];
        Path base = usr.toPath().toRealPath();
        ZipFile zf = null;
        try {
            zf = new ZipFile(zip);
            total = zf.size();
            Enumeration<? extends ZipEntry> en = zf.entries();
            while (en.hasMoreElements()) {
                ZipEntry e = en.nextElement();
                String name = e.getName();
                if (name.startsWith("usr/")) name = name.substring(4);
                if (name.length() == 0) continue;
                // Zip Slip guard. Resolve the entry against the target directory,
                // normalise it, and require the result to still be under the
                // target. Reject absolute entries and ".." components up front so
                // the reject reason is obvious, but the normalised-prefix test is
                // what actually decides: it also covers backslash separators and
                // drive letters that the component test would miss.
                if (name.startsWith("/") || name.startsWith("\\")) continue;
                boolean unsafe = false;
                for (String part : name.split("[/\\\\]")) {
                    if ("..".equals(part) || part.indexOf(':') >= 0) { unsafe = true; break; }
                }
                if (unsafe) continue;

                Path resolved = base.resolve(name).normalize();
                if (!resolved.startsWith(base) || resolved.equals(base)) continue;
                File f = resolved.toFile();
                if (e.isDirectory()) {
                    f.mkdirs();
                } else {
                    File parent = f.getParentFile();
                    if (parent != null) parent.mkdirs();
                    InputStream in = zf.getInputStream(e);
                    FileOutputStream out = new FileOutputStream(f);
                    java.util.zip.CRC32 crc = new java.util.zip.CRC32();
                    try {
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            out.write(buf, 0, n);
                            crc.update(buf, 0, n);
                        }
                    } finally {
                        try { in.close(); } catch (IOException ignored) { }
                        try { out.close(); } catch (IOException ignored) { }
                    }
                    if (e.getCrc() >= 0 && e.getCrc() != crc.getValue()) {
                        f.delete();
                        throw new IOException("运行时包校验失败: " + name);
                    }
                    if (name.startsWith("bin/") || name.startsWith("libexec/") || name.endsWith("/ptyhost")) {
                        f.setExecutable(true, false);
                    }
                }

                done++;
                if (total > 0 && (done % 400 == 0 || done == total)) {
                    int pct = (int) ((long) done * 100L / (long) total);
                    p.boot("首次启动：展开本地运行时 " + pct + "%");
                }
            }
        } finally {
            if (zf != null) {
                try { zf.close(); } catch (IOException ignored) { }
            }
            try { zip.delete(); } catch (Throwable ignored) { }
        }

        File bin = new File(usr, "bin");
        File[] bins = bin.listFiles();
        if (bins != null) {
            for (File f : bins) {
                f.setExecutable(true, false);
            }
        }
        File gitCore = new File(usr, "libexec/git-core");
        File[] gits = gitCore.listFiles();
        if (gits != null) {
            for (File f : gits) {
                if (f.isFile()) f.setExecutable(true, false);
            }
        }

        File home = new File(ctx.getFilesDir(), "home");
        new File(home, "workspace").mkdirs();
        new File(ctx.getFilesDir(), "tmp").mkdirs();
        // One-time cleanup of files left by the pre-PiDesktop app. They are
        // unused by this codebase; one of them is a stale gateway token.
        for (String legacy : new String[]{
                "ccapp-providers.json", "ccapp-session-seals.json",
                ".gateway-token", "gateway.log"}) {
            try { deleteRec(new File(home, legacy)); } catch (Throwable ignored) { }
        }

        writeSmall(ready, STAMP);
        try {
            FileOutputStream fs = new FileOutputStream(ready, true);
            try { fs.getFD().sync(); } finally { fs.close(); }
        } catch (Throwable ignored) { }
        p.boot("本地运行时已就绪（" + ((System.currentTimeMillis() - t0) / 1000) + " 秒）");
        return usr;
    }

    private static void copyAsset(Context ctx, String name, File dst, Progress p) throws IOException {
        InputStream in = ctx.getAssets().open(name);
        FileOutputStream out = new FileOutputStream(dst);
        byte[] buf = new byte[262144];
        try {
            int n;
            long total = 0;
            long lastMark = 0;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                total += n;
                if (total - lastMark >= 16L * 1024L * 1024L) {
                    lastMark = total;
                    p.boot("正在复制运行时包 " + (total / (1024L * 1024L)) + " MB");
                }
            }
            Log.i(TAG, "asset " + name + " copied: " + total + " bytes");
        } finally {
            try { in.close(); } catch (IOException ignored) { }
            try { out.close(); } catch (IOException ignored) { }
        }
    }

    private static String readSmall(File f) {
        try {
            FileInputStream in = new FileInputStream(f);
            byte[] b = new byte[64];
            int n = in.read(b);
            in.close();
            if (n <= 0) return "";
            return new String(b, 0, n, "UTF-8");
        } catch (Throwable t) {
            return "";
        }
    }

    private static void writeSmall(File f, String s) {
        try {
            FileOutputStream out = new FileOutputStream(f);
            out.write(s.getBytes("UTF-8"));
            out.close();
        } catch (Throwable ignored) {
        }
    }

    private static void deleteRec(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) deleteRec(k);
            }
        }
        f.delete();
    }
}