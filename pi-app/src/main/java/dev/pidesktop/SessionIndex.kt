package dev.pidesktop

import java.io.BufferedReader
import java.io.File
import java.io.FileInputStream
import java.io.InputStreamReader

/**
 * 会话全文索引（进程内、增量、带预算）。
 *
 * 为什么不是 SQLite FTS5：FTS5 的分词器没有一个能同时满足这里的两条硬要求。
 * unicode61 / porter 按词切，中文整句会变成一个 token，「部署」搜不到「今天部署完了」；
 * trigram 分词器能匹配中文子串，但**少于 3 个字符的查询直接返回空** ——
 * 而界面明确支持「至少两个字」，中文两字词（部署、报错、登录）是最常见的查询。
 * 所以这里自己做倒排：把每个会话正文读成一条小写字符串（匹配用）+ 原文（出摘要用）
 * + 行首偏移表（定位摘要所在行），查询就是一次 indexOf 扫描，语义与原来的逐行
 * 子串匹配完全一致，只是不再每次按键都把每个 .jsonl 重读一遍。
 *
 * 增量：文件 (mtime, size) 没变就复用缓存；变了才重读。LRU + 总字节预算防止
 * 会话多起来把内存吃穿（默认 8MB 原文，约 16MB 常驻，超出按最久未用淘汰）。
 *
 * 这个文件刻意不 import 任何 Android 类：tools/verify-session-index.mjs 会用
 * kotlinc 把它单独编出来在 JVM 上跑真实用例（中文两字、增量更新、预算淘汰、摘要边界）。
 */
object SessionIndex {

    /** 单文件最多索引 4MB，再大的会话只索引前 4MB（与 readSession 的上限一致）。 */
    private const val MAX_DOC_BYTES = 4 * 1024 * 1024

    /** 所有缓存文档的原文总预算。超了按最久未用淘汰。 */
    private const val MAX_TOTAL_CHARS = 4 * 1024 * 1024

    /** 单个会话最多索引这么多行，和旧实现的 20000 行上限一致。 */
    private const val MAX_LINES = 20000

    private class Doc(
        val path: String,
        val mtime: Long,
        val size: Long,
        val orig: String,
        val lower: String,
        /** 每行在 orig 里的起始偏移，用来把命中位置换算成行。 */
        val starts: IntArray,
    )

    private val lock = Any()

    /** accessOrder=true：get/put 都把条目移到队尾，淘汰时从队头取。 */
    private val docs = object : LinkedHashMap<String, Doc>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Doc>?): Boolean = false
    }

    private var totalChars = 0
    /** 累计从磁盘读了几个文件。增量是否生效只能看这个数（缓存大小不变不代表没重读）。 */
    private var builds = 0
    @Volatile private var warmStarted = false

    /** 后台预热：界面一打开就开始读，第一次搜索就不用等磁盘。 */
    @JvmStatic
    fun warmAsync(root: File) {
        if (warmStarted) return
        warmStarted = true
        val t = Thread({
            try { warm(root) } catch (ignored: Throwable) { }
        }, "pi-session-index")
        t.isDaemon = true
        t.start()
    }

    @JvmStatic
    fun warm(root: File) {
        refresh(collect(root))
    }

    /** 重命名 / 删除会话后调用，让下一次搜索重新读这个文件。 */
    @JvmStatic
    fun invalidate(path: String) {
        synchronized(lock) {
            val old = docs.remove(path) ?: return
            totalChars -= old.orig.length
        }
    }

    @JvmStatic
    fun clear() {
        synchronized(lock) {
            docs.clear()
            totalChars = 0
        }
    }

    /** 诊断用：缓存了多少文档、占了多少字符。门禁会读它。 */
    @JvmStatic
    fun stats(): String = synchronized(lock) {
        "{\"docs\":" + docs.size + ",\"chars\":" + totalChars + ",\"builds\":" + builds + "}"
    }

    /**
     * 搜索。返回 JSON 数组，字段与旧实现一致（path/name/snippet/time），
     * 前端 cleanSearchSnippet 不用改。
     */
    @JvmStatic
    @JvmOverloads
    fun search(root: File, rawQuery: String?, limit: Int = 40): String {
        val q = (rawQuery ?: "").trim().lowercase()
        if (q.length < 2) return "[]"
        val files = try { collect(root) } catch (ignored: Throwable) { return "[]" }
        files.sortWith(Comparator { a, b -> b.lastModified().compareTo(a.lastModified()) })
        try { refresh(files) } catch (ignored: Throwable) { }

        val sb = StringBuilder()
        sb.append('[')
        var hits = 0
        for (f in files) {
            if (hits >= limit) break
            val doc = get(f) ?: continue
            var from = 0
            while (hits < limit) {
                val at = doc.lower.indexOf(q, from)
                if (at < 0) break
                val (a, b) = snippetRange(doc, at, q.length)
                val snippet = doc.orig.substring(a, b)
                if (hits > 0) sb.append(',')
                sb.append("{\"path\":").append(json(doc.path))
                sb.append(",\"name\":").append(json(stamp(doc.mtime)))
                sb.append(",\"snippet\":").append(json(snippet))
                sb.append(",\"time\":").append(doc.mtime)
                sb.append('}')
                hits++
                from = at + q.length
            }
        }
        sb.append(']')
        return sb.toString()
    }

    // ---- 内部 ----

    private fun collect(dir: File): MutableList<File> {
        val out = ArrayList<File>()
        collectInto(dir, out, 1)
        return out
    }

    private fun collectInto(dir: File, out: MutableList<File>, depth: Int) {
        val fs = dir.listFiles() ?: return
        for (f in fs) {
            if (f.isFile && f.name.endsWith(".jsonl")) out.add(f)
            else if (f.isDirectory && depth > 0 && !f.name.startsWith(".")) {
                collectInto(f, out, depth - 1)
            }
        }
    }

    /** 只重读 (mtime, size) 变了的文件。 */
    private fun refresh(files: List<File>) {
        for (f in files) {
            val path = f.absolutePath
            val mtime = f.lastModified()
            val size = f.length()
            // 注意：这里必须用「先取布尔再判断」，不能靠 synchronized 块里的
            // return@ 跳出 —— 那只是退出同步块，函数还会继续往下建文档，
            // 增量就白做了（verify-session-index 用读计数拦这一条）。
            val fresh = synchronized(lock) {
                val cur = docs[path]
                cur != null && cur.mtime == mtime && cur.size == size
            }
            if (fresh) continue
            val doc = try { build(f, path, mtime, size) } catch (ignored: Throwable) { null } ?: continue
            synchronized(lock) {
                val old = docs.put(path, doc)
                if (old != null) totalChars -= old.orig.length
                totalChars += doc.orig.length
                trimLocked()
            }
        }
    }

    private fun get(f: File): Doc? {
        val path = f.absolutePath
        val mtime = f.lastModified()
        val size = f.length()
        synchronized(lock) {
            val cur = docs[path]
            if (cur != null && cur.mtime == mtime && cur.size == size) return cur
        }
        val doc = try { build(f, path, mtime, size) } catch (ignored: Throwable) { return null }
        synchronized(lock) {
            val old = docs.put(path, doc)
            if (old != null) totalChars -= old.orig.length
            totalChars += doc.orig.length
            trimLocked()
        }
        return doc
    }

    private fun trimLocked() {
        while (totalChars > MAX_TOTAL_CHARS && docs.isNotEmpty()) {
            val it = docs.entries.iterator()
            if (!it.hasNext()) break
            val eldest = it.next()
            it.remove()
            totalChars -= eldest.value.orig.length
        }
    }

    private fun build(f: File, path: String, mtime: Long, size: Long): Doc {
        val orig = StringBuilder()
        val starts = ArrayList<Int>()
        val br = BufferedReader(InputStreamReader(FileInputStream(f), Charsets.UTF_8), 1 shl 16)
        try {
            var line = br.readLine()
            var lines = 0
            while (line != null && lines < MAX_LINES && orig.length < MAX_DOC_BYTES) {
                starts.add(orig.length)
                orig.append(line)
                lines++
                line = br.readLine()
                if (line != null) orig.append('\n')
            }
        } finally {
            try { br.close() } catch (ignored: Throwable) { }
        }
        val text = orig.toString()
        synchronized(lock) { builds++ }
        return Doc(path, mtime, size, text, text.lowercase(), starts.toIntArray())
    }

    /** 命中位置 → 行内摘要区间：行首起，命中前最多 70 字符，命中后最多 120 字符。 */
    private fun snippetRange(doc: Doc, at: Int, qlen: Int): Pair<Int, Int> {
        val idx = lineOf(doc, at)
        val lineStart = if (idx >= 0) doc.starts[idx] else 0
        var lineEnd = if (idx + 1 < doc.starts.size) doc.starts[idx + 1] - 1 else doc.orig.length
        if (lineEnd < lineStart) lineEnd = doc.orig.length
        val a = maxOf(lineStart, at - 70)
        val b = minOf(lineEnd, at + qlen + 120)
        return Pair(a, maxOf(a, b))
    }

    /** 二分找命中所在行。 */
    private fun lineOf(doc: Doc, at: Int): Int {
        val s = doc.starts
        if (s.isEmpty()) return -1
        var lo = 0
        var hi = s.size - 1
        var ans = 0
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            if (s[mid] <= at) { ans = mid; lo = mid + 1 } else hi = mid - 1
        }
        return ans
    }

    private fun stamp(ms: Long): String {
        val fmt = java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.US)
        return fmt.format(java.util.Date(ms))
    }

    /** 最小 JSON 字符串转义（不引 org.json，JVM 侧门禁才能直接跑）。 */
    private fun json(s: String): String {
        val sb = StringBuilder(s.length + 16)
        sb.append('"')
        for (c in s) {
            when (c) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (c < ' ') sb.append("\\u").append(String.format("%04x", c.code)) else sb.append(c)
            }
        }
        sb.append('"')
        return sb.toString()
    }
}
