package dev.pidesktop;

import android.content.Context;
import android.util.JsonWriter;
import java.io.File;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * Git 面板的原生执行层：用运行时自带的 git（usr/bin/git），环境变量与
 * PiService.buildEnv 同款白名单（GIT_CONFIG_NOSYSTEM / GIT_EXEC_PATH / PAGER=cat）。
 *
 * 边界：
 *  - 仓库目录必须在工作区内（调用方用 safeWorkspaceFile 校验后传入）。
 *  - 只读命令 + add/commit/checkout；没有 push、没有 reset --hard、没有分支删除。
 *  - 所有参数经 ProcessBuilder 数组传递，不经 shell，无注入面。
 *  - 输出截断 256KB；命令 20s 超时强杀。
 */
final class GitPanel {
    private static final long TIMEOUT_MS = 20000;
    private static final int MAX_OUT = 256 * 1024;

    private final Context ctx;

    GitPanel(Context ctx) { this.ctx = ctx; }

    private File usr() { return new File(ctx.getFilesDir(), "usr"); }

    private String[] env() {
        File usr = usr();
        File home = new File(ctx.getFilesDir(), "home");
        File tmp = new File(ctx.getFilesDir(), "tmp");
        tmp.mkdirs();
        return new String[]{
                "HOME=" + home.getAbsolutePath(),
                "TMPDIR=" + tmp.getAbsolutePath(),
                "PATH=" + new File(usr, "bin").getAbsolutePath() + ":/system/bin:/system/xbin",
                "LD_LIBRARY_PATH=" + new File(usr, "lib").getAbsolutePath(),
                "LANG=en_US.UTF-8",
                "LC_ALL=en_US.UTF-8",
                "TZ=" + java.util.TimeZone.getDefault().getID(),
                "GIT_CONFIG_NOSYSTEM=1",
                "GIT_CONFIG_SYSTEM=/dev/null",
                "GIT_PAGER=cat",
                "PAGER=cat",
                "NO_COLOR=1",
                "GIT_TERMINAL_PROMPT=0",
                "GIT_EXEC_PATH=" + new File(usr, "libexec/git-core").getAbsolutePath(),
                "GIT_TEMPLATE_DIR=" + new File(usr, "share/git-core/templates").getAbsolutePath(),
        };
    }

    private static final class Result {
        int code;
        String out;
        String err;
        boolean truncated;
    }

    private Result run(File repo, String... args) throws Exception {
        File git = new File(usr(), "bin/git");
        if (!git.isFile()) throw new IllegalStateException("运行时里没有 git");
        List<String> cmd = new ArrayList<String>();
        cmd.add(git.getAbsolutePath());
        cmd.add("-C");
        cmd.add(repo.getAbsolutePath());
        for (String a : args) cmd.add(a);
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(repo);
        pb.environment().clear();
        for (String e : env()) {
            int i = e.indexOf('=');
            if (i > 0) pb.environment().put(e.substring(0, i), e.substring(i + 1));
        }
        Process p = pb.start();
        p.getOutputStream().close();
        StringBuilder out = new StringBuilder();
        StringBuilder err = new StringBuilder();
        Thread to = drain(p.getInputStream(), out);
        Thread te = drain(p.getErrorStream(), err);
        boolean finished = p.waitFor(TIMEOUT_MS, TimeUnit.MILLISECONDS);
        if (!finished) {
            p.destroyForcibly();
            to.join(500);
            te.join(500);
            throw new IllegalStateException("git 命令超时");
        }
        to.join(2000);
        te.join(2000);
        Result r = new Result();
        r.code = p.exitValue();
        r.truncated = out.length() > MAX_OUT || err.length() > MAX_OUT;
        r.out = out.length() > MAX_OUT ? out.substring(0, MAX_OUT) : out.toString();
        r.err = err.length() > MAX_OUT ? err.substring(0, MAX_OUT) : err.toString();
        return r;
    }

    private static Thread drain(final java.io.InputStream in, final StringBuilder sb) {
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    java.io.InputStreamReader r = new java.io.InputStreamReader(in, "UTF-8");
                    char[] buf = new char[8192];
                    int n;
                    while ((n = r.read(buf)) > 0) {
                        synchronized (sb) {
                            if (sb.length() < MAX_OUT + 8192) sb.append(buf, 0, n);
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
        }, "git-drain");
        t.setDaemon(true);
        t.start();
        return t;
    }

    private static String err(String msg) {
        try {
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(false);
            w.name("error").value(msg == null ? "git 失败" : msg);
            w.endObject();
            w.close();
            return sw.toString();
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"git 失败\"}";
        }
    }

    /** 是不是 git 仓库（rev-parse --is-inside-work-tree）。 */
    boolean isRepo(File dir) {
        try {
            Result r = run(dir, "rev-parse", "--is-inside-work-tree");
            return r.code == 0 && r.out.trim().equals("true");
        } catch (Throwable t) {
            return false;
        }
    }

    /** porcelain v1 -z 状态 + 分支跟踪信息。解析交给前端 git-core.js。 */
    String status(File repo) {
        try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库");
            Result r = run(repo, "status", "--porcelain=v1", "-z", "--branch", "--untracked-files=normal");
            if (r.code != 0) return err(r.err.isEmpty() ? "git status 失败" : r.err.trim());
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("raw").value(r.out);
            w.name("truncated").value(r.truncated);
            w.endObject();
            w.close();
            return sw.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t.getMessage()));
        }
    }

    /** 单文件 diff（staged 可选）。path 必须是仓库内相对路径，拒绝 .. 与绝对路径。 */
    String diff(File repo, String path, boolean staged) {
        try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库");
            String p = path == null ? "" : path.trim();
            if (p.startsWith("/") || p.contains("..") || p.startsWith("-")) return err("路径不合法");
            List<String> args = new ArrayList<String>();
            args.add("diff");
            args.add("--no-color");
            if (staged) args.add("--cached");
            if (!p.isEmpty()) { args.add("--"); args.add(p); }
            Result r = run(repo, args.toArray(new String[0]));
            if (r.code != 0) return err(r.err.isEmpty() ? "git diff 失败" : r.err.trim());
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("diff").value(r.out);
            w.name("truncated").value(r.truncated);
            w.endObject();
            w.close();
            return sw.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t.getMessage()));
        }
    }
    /** 最近 n 条提交。 */
    String log(File repo, int n) {
        try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库");
            int lim = Math.max(1, Math.min(100, n <= 0 ? 20 : n));
            Result r = run(repo, "log", "-" + lim, "--no-color",
                    "--format=%x1e%H%x1f%an%x1f%aI%x1f%s");
            if (r.code != 0) return err(r.err.isEmpty() ? "还没有提交记录" : r.err.trim());
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("raw").value(r.out);
            w.endObject();
            w.close();
            return sw.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t.getMessage()));
        }
    }

    /** 本地分支列表。 */
    String branches(File repo) {
        try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库");
            Result r = run(repo, "branch", "--list", "--no-color");
            if (r.code != 0) return err(r.err.isEmpty() ? "git branch 失败" : r.err.trim());
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("raw").value(r.out);
            w.endObject();
            w.close();
            return sw.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t.getMessage()));
        }
    }

    /** 切换本地分支（不存在则拒绝，不自动创建）。 */
    String checkout(File repo, String name) {
        try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库");
            String n = name == null ? "" : name.trim();
            if (n.isEmpty() || n.length() > 120 || n.startsWith("-")
                    || n.contains("..") || n.contains(" ") || n.contains("~")
                    || n.contains("^") || n.contains(":") || n.contains("?")
                    || n.contains("*") || n.contains("[") || n.contains("\\")) {
                return err("分支名不合法");
            }
            Result has = run(repo, "show-ref", "--verify", "--quiet", "refs/heads/" + n);
            if (has.code != 0) return err("本地没有这个分支");
            Result r = run(repo, "checkout", n);
            if (r.code != 0) return err(r.err.isEmpty() ? "切换失败（可能有未提交改动）" : r.err.trim());
            return "{\"ok\":true}";
        } catch (Throwable t) {
            return err(String.valueOf(t.getMessage()));
        }
    }

    /**
     * add 指定路径 + commit。pathsJson 是 JSON 数组；空数组拒绝（不许全量 add）。
     * message 空拒绝。不 push —— 推送永远走 PR 流程。
     */
    String commit(File repo, String message, String pathsJson) {
        try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库");
            String msg = message == null ? "" : message.trim();
            if (msg.isEmpty()) return err("写一句提交说明");
            if (msg.length() > 2000) return err("提交说明过长");
            org.json.JSONArray paths;
            try { paths = new org.json.JSONArray(pathsJson == null ? "[]" : pathsJson); }
            catch (Throwable t) { return err("路径列表格式错误"); }
            if (paths.length() == 0) return err("先勾选要提交的文件");
            if (paths.length() > 200) return err("一次最多提交 200 个文件");
            List<String> add = new ArrayList<String>();
            add.add("add");
            add.add("--");
            for (int i = 0; i < paths.length(); i++) {
                String p = paths.optString(i, "").trim();
                if (p.isEmpty() || p.startsWith("/") || p.contains("..") || p.startsWith("-")) {
                    return err("路径不合法：" + p);
                }
                add.add(p);
            }
            Result ra = run(repo, add.toArray(new String[0]));
            if (ra.code != 0) return err(ra.err.isEmpty() ? "git add 失败" : ra.err.trim());
            Result rc = run(repo, "commit", "-m", msg);
            if (rc.code != 0) {
                String e = rc.err.isEmpty() ? rc.out : rc.err;
                return err(e.isEmpty() ? "git commit 失败" : e.trim());
            }
            StringWriter sw = new StringWriter();
            JsonWriter w = new JsonWriter(sw);
            w.beginObject();
            w.name("ok").value(true);
            w.name("output").value(rc.out.trim());
            w.endObject();
            w.close();
            return sw.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t.getMessage()));
        }
    }
}
