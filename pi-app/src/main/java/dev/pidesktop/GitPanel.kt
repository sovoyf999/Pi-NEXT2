package dev.pidesktop

import android.content.Context
import android.util.JsonWriter
import java.io.File
import java.io.StringWriter
import java.util.concurrent.TimeUnit

/**
 * Git 面板的原生执行层：用运行时自带的 git（usr/bin/git），环境变量与
 * PiService.buildEnv 同款白名单（GIT_CONFIG_NOSYSTEM / GIT_EXEC_PATH / PAGER=cat）。
 *
 * 边界：
 *  - 仓库目录必须在工作区内（调用方用 safeWorkspaceFile 校验后传入）。
 *  - 只读命令 + add/commit/checkout；没有 push、没有 reset --hard、没有分支删除。
 *  - 所有参数经 ProcessBuilder 数组传递，不经 shell，无注入面。
 *  - 输出截断 256KB；命令 20s 超时强杀。
 *
 * 从 Java 迁来（2026-12）：行为不变，方法签名保持 Java 侧调用形态。
 */
internal class GitPanel(private val ctx: Context) {

    private fun usr(): File = File(ctx.filesDir, "usr")

    private fun env(): Array<String> {
        val usr = usr()
        val home = File(ctx.filesDir, "home")
        val tmp = File(ctx.filesDir, "tmp")
        tmp.mkdirs()
        return arrayOf(
            "HOME=" + home.absolutePath,
            "TMPDIR=" + tmp.absolutePath,
            "PATH=" + File(usr, "bin").absolutePath + ":/system/bin:/system/xbin",
            "LD_LIBRARY_PATH=" + File(usr, "lib").absolutePath,
            "LANG=en_US.UTF-8",
            "LC_ALL=en_US.UTF-8",
            "TZ=" + java.util.TimeZone.getDefault().id,
            "GIT_CONFIG_NOSYSTEM=1",
            "GIT_CONFIG_SYSTEM=/dev/null",
            "GIT_PAGER=cat",
            "PAGER=cat",
            "NO_COLOR=1",
            "GIT_TERMINAL_PROMPT=0",
            "GIT_EXEC_PATH=" + File(usr, "libexec/git-core").absolutePath,
            "GIT_TEMPLATE_DIR=" + File(usr, "share/git-core/templates").absolutePath,
        )
    }

    private class Result {
        var code: Int = 0
        var out: String = ""
        var err: String = ""
        var truncated: Boolean = false
    }

    private fun run(repo: File, vararg args: String): Result {
        val git = File(usr(), "bin/git")
        if (!git.isFile) throw IllegalStateException("运行时里没有 git")
        val cmd = ArrayList<String>()
        cmd.add(git.absolutePath)
        cmd.add("-C")
        cmd.add(repo.absolutePath)
        for (a in args) cmd.add(a)
        val pb = ProcessBuilder(cmd)
        pb.directory(repo)
        pb.environment().clear()
        for (e in env()) {
            val i = e.indexOf('=')
            if (i > 0) pb.environment()[e.substring(0, i)] = e.substring(i + 1)
        }
        val p = pb.start()
        p.outputStream.close()
        val out = StringBuilder()
        val err = StringBuilder()
        val to = drain(p.inputStream, out)
        val te = drain(p.errorStream, err)
        val finished = p.waitFor(TIMEOUT_MS, TimeUnit.MILLISECONDS)
        if (!finished) {
            p.destroyForcibly()
            to.join(500)
            te.join(500)
            throw IllegalStateException("git 命令超时")
        }
        to.join(2000)
        te.join(2000)
        val r = Result()
        r.code = p.exitValue()
        r.truncated = out.length > MAX_OUT || err.length > MAX_OUT
        r.out = if (out.length > MAX_OUT) out.substring(0, MAX_OUT) else out.toString()
        r.err = if (err.length > MAX_OUT) err.substring(0, MAX_OUT) else err.toString()
        return r
    }

    private fun drain(input: java.io.InputStream, sb: StringBuilder): Thread {
        val t = Thread({
            try {
                val r = java.io.InputStreamReader(input, "UTF-8")
                val buf = CharArray(8192)
                while (true) {
                    val n = r.read(buf)
                    if (n <= 0) break
                    synchronized(sb) {
                        if (sb.length < MAX_OUT + 8192) sb.append(buf, 0, n)
                    }
                }
            } catch (ignored: Throwable) {
            }
        }, "git-drain")
        t.isDaemon = true
        t.start()
        return t
    }

    private fun err(msg: String?): String {
        return try {
            val sw = StringWriter()
            val w = JsonWriter(sw)
            w.beginObject()
            w.name("ok").value(false)
            w.name("error").value(msg ?: "git 失败")
            w.endObject()
            w.close()
            sw.toString()
        } catch (t: Throwable) {
            "{\"ok\":false,\"error\":\"git 失败\"}"
        }
    }

    /** 是不是 git 仓库（rev-parse --is-inside-work-tree）。 */
    fun isRepo(dir: File): Boolean {
        return try {
            val r = run(dir, "rev-parse", "--is-inside-work-tree")
            r.code == 0 && r.out.trim() == "true"
        } catch (t: Throwable) {
            false
        }
    }

    /** porcelain v1 -z 状态 + 分支跟踪信息。解析交给前端 git-core.js。 */
    fun status(repo: File): String {
        return try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库")
            val r = run(repo, "status", "--porcelain=v1", "-z", "--branch", "--untracked-files=normal")
            if (r.code != 0) return err(if (r.err.isEmpty()) "git status 失败" else r.err.trim())
            val sw = StringWriter()
            val w = JsonWriter(sw)
            w.beginObject()
            w.name("ok").value(true)
            w.name("raw").value(r.out)
            w.name("truncated").value(r.truncated)
            w.endObject()
            w.close()
            sw.toString()
        } catch (t: Throwable) {
            err(t.message.toString())
        }
    }

    /** 单文件 diff（staged 可选）。path 必须是仓库内相对路径，拒绝 .. 与绝对路径。 */
    fun diff(repo: File, path: String?, staged: Boolean): String {
        return try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库")
            val p = path?.trim() ?: ""
            if (p.startsWith("/") || p.contains("..") || p.startsWith("-")) return err("路径不合法")
            val args = ArrayList<String>()
            args.add("diff")
            args.add("--no-color")
            if (staged) args.add("--cached")
            if (p.isNotEmpty()) { args.add("--"); args.add(p) }
            val r = run(repo, *args.toTypedArray())
            if (r.code != 0) return err(if (r.err.isEmpty()) "git diff 失败" else r.err.trim())
            val sw = StringWriter()
            val w = JsonWriter(sw)
            w.beginObject()
            w.name("ok").value(true)
            w.name("diff").value(r.out)
            w.name("truncated").value(r.truncated)
            w.endObject()
            w.close()
            sw.toString()
        } catch (t: Throwable) {
            err(t.message.toString())
        }
    }

    /** 最近 n 条提交。 */
    fun log(repo: File, n: Int): String {
        return try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库")
            val lim = maxOf(1, minOf(100, if (n <= 0) 20 else n))
            val r = run(repo, "log", "-$lim", "--no-color",
                "--format=%x1e%H%x1f%an%x1f%aI%x1f%s")
            if (r.code != 0) return err(if (r.err.isEmpty()) "还没有提交记录" else r.err.trim())
            val sw = StringWriter()
            val w = JsonWriter(sw)
            w.beginObject()
            w.name("ok").value(true)
            w.name("raw").value(r.out)
            w.endObject()
            w.close()
            sw.toString()
        } catch (t: Throwable) {
            err(t.message.toString())
        }
    }

    /** 本地分支列表。 */
    fun branches(repo: File): String {
        return try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库")
            val r = run(repo, "branch", "--list", "--no-color")
            if (r.code != 0) return err(if (r.err.isEmpty()) "git branch 失败" else r.err.trim())
            val sw = StringWriter()
            val w = JsonWriter(sw)
            w.beginObject()
            w.name("ok").value(true)
            w.name("raw").value(r.out)
            w.endObject()
            w.close()
            sw.toString()
        } catch (t: Throwable) {
            err(t.message.toString())
        }
    }

    /** 切换本地分支（不存在则拒绝，不自动创建）。 */
    fun checkout(repo: File, name: String?): String {
        return try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库")
            val n = name?.trim() ?: ""
            if (n.isEmpty() || n.length > 120 || n.startsWith("-")
                || n.contains("..") || n.contains(" ") || n.contains("~")
                || n.contains("^") || n.contains(":") || n.contains("?")
                || n.contains("*") || n.contains("[") || n.contains("\\")
            ) {
                return err("分支名不合法")
            }
            val has = run(repo, "show-ref", "--verify", "--quiet", "refs/heads/$n")
            if (has.code != 0) return err("本地没有这个分支")
            val r = run(repo, "checkout", n)
            if (r.code != 0) return err(if (r.err.isEmpty()) "切换失败（可能有未提交改动）" else r.err.trim())
            "{\"ok\":true}"
        } catch (t: Throwable) {
            err(t.message.toString())
        }
    }

    /**
     * add 指定路径 + commit。pathsJson 是 JSON 数组；空数组拒绝（不许全量 add）。
     * message 空拒绝。不 push —— 推送永远走 PR 流程。
     */
    fun commit(repo: File, message: String?, pathsJson: String?): String {
        return try {
            if (!isRepo(repo)) return err("这个目录不是 git 仓库")
            val msg = message?.trim() ?: ""
            if (msg.isEmpty()) return err("写一句提交说明")
            if (msg.length > 2000) return err("提交说明过长")
            val paths: org.json.JSONArray = try {
                org.json.JSONArray(pathsJson ?: "[]")
            } catch (t: Throwable) {
                return err("路径列表格式错误")
            }
            if (paths.length() == 0) return err("先勾选要提交的文件")
            if (paths.length() > 200) return err("一次最多提交 200 个文件")
            val add = ArrayList<String>()
            add.add("add")
            add.add("--")
            for (i in 0 until paths.length()) {
                val p = paths.optString(i, "").trim()
                if (p.isEmpty() || p.startsWith("/") || p.contains("..") || p.startsWith("-")) {
                    return err("路径不合法：$p")
                }
                add.add(p)
            }
            val ra = run(repo, *add.toTypedArray())
            if (ra.code != 0) return err(if (ra.err.isEmpty()) "git add 失败" else ra.err.trim())
            val rc = run(repo, "commit", "-m", msg)
            if (rc.code != 0) {
                val e = if (rc.err.isEmpty()) rc.out else rc.err
                return err(if (e.isEmpty()) "git commit 失败" else e.trim())
            }
            val sw = StringWriter()
            val w = JsonWriter(sw)
            w.beginObject()
            w.name("ok").value(true)
            w.name("output").value(rc.out.trim())
            w.endObject()
            w.close()
            sw.toString()
        } catch (t: Throwable) {
            err(t.message.toString())
        }
    }

    companion object {
        private const val TIMEOUT_MS = 20000L
        private const val MAX_OUT = 256 * 1024
    }
}
