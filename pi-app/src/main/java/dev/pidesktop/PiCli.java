package dev.pidesktop;

import android.content.Context;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

/**
 * 一次性调用 `pi` 命令（不启动交互会话）。
 *
 * 应用的 MCP 面板需要 Pi 自己的判断：哪个服务器连上了、几个工具、报什么错。
 * 这些只有 `pi mcp list` 知道（它会真的去连每一个启用的服务器），所以这里
 * 用运行时里的 node + cli.js 跑一条子命令，把输出收回来交给页面。
 *
 * 子进程的 stdin 保持打开：`pi mcp login` 会把授权地址打到 stdout，然后在
 * stdin 上等用户粘贴回调地址，所以登录必须是一个长活任务，不能一次跑完。
 */
final class PiCli {
    interface Sink {
        /** 输出一行（stream 为 "out" 或 "err"）。 */
        void line(String stream, String text);

        void done(int code, String stdout, String stderr, boolean timedOut);
    }

    static final class Job {
        private final Process process;
        private volatile boolean closed;

        Job(Process p) {
            process = p;
        }

        void write(String text) {
            if (closed || text == null) return;
            try {
                OutputStream o = process.getOutputStream();
                o.write((text + "\n").getBytes("UTF-8"));
                o.flush();
            } catch (Throwable ignored) {
            }
        }

        void kill() {
            closed = true;
            try {
                // 子进程是自己那一组的组长（见 RuntimeInstaller 的 launcher），
                // 杀掉整组才不会留下 node 子进程。
                int pid = pidOf(process);
                if (pid > 0) {
                    try { android.os.Process.sendSignal(-pid, 15); } catch (Throwable ignored) { }
                }
                process.destroy();
            } catch (Throwable ignored) {
            }
        }

        boolean isAlive() {
            try {
                process.exitValue();
                return false;
            } catch (IllegalThreadStateException e) {
                return true;
            } catch (Throwable t) {
                return false;
            }
        }
    }

    private static int pidOf(Process p) {
        try {
            java.lang.reflect.Method m = Process.class.getMethod("pid");
            return ((Number) m.invoke(p)).intValue();
        } catch (Throwable ignored) {
            return -1;
        }
    }

    static File usrDir(Context ctx) {
        return new File(ctx.getFilesDir(), "usr");
    }

    static File nodeBin(Context ctx) {
        return new File(usrDir(ctx), "bin/node");
    }

    static File cliJs(Context ctx) {
        return new File(usrDir(ctx),
                "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
    }

    static String[] env(Context ctx, File cwd) {
        File usr = usrDir(ctx);
        File home = new File(ctx.getFilesDir(), "home");
        File tmp = new File(ctx.getFilesDir(), "tmp");
        home.mkdirs();
        tmp.mkdirs();
        return new String[]{
                "HOME=" + home.getAbsolutePath(),
                "TMPDIR=" + tmp.getAbsolutePath(),
                "PWD=" + (cwd == null ? home.getAbsolutePath() : cwd.getAbsolutePath()),
                "PATH=" + new File(usr, "bin").getAbsolutePath() + ":/system/bin:/system/xbin",
                "LD_LIBRARY_PATH=" + new File(usr, "lib").getAbsolutePath(),
                "TERM=dumb",
                "LANG=en_US.UTF-8",
                "LC_ALL=en_US.UTF-8",
                "TZ=" + TimeZone.getDefault().getID(),
                "SSL_CERT_FILE=" + new File(usr, "etc/tls/cert.pem").getAbsolutePath(),
                "SSL_CERT_DIR=" + new File(usr, "etc/tls/certs").getAbsolutePath(),
                "OPENSSL_CONF=" + new File(usr, "etc/tls/openssl.cnf").getAbsolutePath(),
                "NO_COLOR=1",
                "PAGER=cat",
                "GIT_CONFIG_SYSTEM=/dev/null",
                "GIT_CONFIG_NOSYSTEM=1",
        };
    }

    /**
     * 跑一条 pi 子命令。args 里不要带 node/cli.js，这里补。
     * timeoutMs <= 0 表示不限时（登录用）。
     */
    static Job run(Context ctx, File cwd, List<String> args, long timeoutMs, Sink sink) {
        File node = nodeBin(ctx);
        File cli = cliJs(ctx);
        if (!node.isFile() || !cli.isFile()) {
            if (sink != null) sink.done(-1, "", "本地运行时还没准备好", false);
            return null;
        }
        java.util.ArrayList<String> cmd = new java.util.ArrayList<String>();
        cmd.add(node.getAbsolutePath());
        cmd.add(cli.getAbsolutePath());
        cmd.addAll(args);
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(cwd == null ? new File(ctx.getFilesDir(), "home") : cwd);
        pb.environment().clear();
        for (String e : env(ctx, cwd)) {
            int i = e.indexOf('=');
            if (i > 0) pb.environment().put(e.substring(0, i), e.substring(i + 1));
        }
        pb.redirectErrorStream(false);

        final Process p;
        try {
            p = pb.start();
        } catch (Throwable t) {
            if (sink != null) sink.done(-1, "", String.valueOf(t.getMessage()), false);
            return null;
        }
        final Job job = new Job(p);
        final StringBuilder outBuf = new StringBuilder();
        final StringBuilder errBuf = new StringBuilder();

        Thread tOut = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), "UTF-8"));
                    String line;
                    while ((line = r.readLine()) != null) {
                        synchronized (outBuf) {
                            if (outBuf.length() < 512 * 1024) outBuf.append(line).append('\n');
                        }
                        if (sink != null) {
                            try { sink.line("out", line); } catch (Throwable ignored) { }
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
        }, "pi-cli-out");
        Thread tErr = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    BufferedReader r = new BufferedReader(new InputStreamReader(p.getErrorStream(), "UTF-8"));
                    String line;
                    while ((line = r.readLine()) != null) {
                        synchronized (errBuf) {
                            if (errBuf.length() < 128 * 1024) errBuf.append(line).append('\n');
                        }
                        if (sink != null) {
                            try { sink.line("err", line); } catch (Throwable ignored) { }
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
        }, "pi-cli-err");
        tOut.setDaemon(true);
        tErr.setDaemon(true);
        tOut.start();
        tErr.start();

        final boolean[] timedOut = new boolean[]{false};
        Thread waiter = new Thread(new Runnable() {
            @Override public void run() {
                int code;
                try {
                    if (timeoutMs > 0) {
                        // 用轮询代替 waitFor(timeout)：老系统上带超时的 waitFor 不可靠。
                        long deadline = System.currentTimeMillis() + timeoutMs;
                        while (System.currentTimeMillis() < deadline) {
                            if (!job.isAlive()) break;
                            try { Thread.sleep(120); } catch (InterruptedException ignored) { }
                        }
                        if (job.isAlive()) {
                            timedOut[0] = true;
                            job.kill();
                        }
                    }
                    code = p.waitFor();
                } catch (Throwable t) {
                    code = -1;
                }
                try { tOut.join(800); } catch (InterruptedException ignored) { }
                try { tErr.join(800); } catch (InterruptedException ignored) { }
                String o, e;
                synchronized (outBuf) { o = outBuf.toString(); }
                synchronized (errBuf) { e = errBuf.toString(); }
                if (sink != null) {
                    try { sink.done(code, o, e, timedOut[0]); } catch (Throwable ignored) { }
                }
            }
        }, "pi-cli-wait");
        waiter.setDaemon(true);
        waiter.start();
        return job;
    }

    private PiCli() {
    }
}
