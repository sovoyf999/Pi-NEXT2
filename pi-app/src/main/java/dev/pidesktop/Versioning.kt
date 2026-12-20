package dev.pidesktop

/**
 * 版本号比较与「有没有新版」的判定。
 *
 * 抽出来的原因：改名 Pi-NEXT 时版本序列从 1.7.2 重启到 0.1β，仓库里还留着
 * 一串 v1.x 的旧 tag。纯比数字会把 v1.7.2 判成「有新版」，用户点下去等于
 * 被降回改名前的包 —— 这种 bug 不会报错，只会安静地做错事，所以它需要门禁。
 *
 * 本文件不 import 任何 Android 类：tools/verify-version-update.mjs 会用 kotlinc
 * 单独编出来在 JVM 上跑真用例。
 */
object Versioning {

    /**
     * 改名 Pi-NEXT 之前那一串版本的最高点。≤ 它的 tag 一律不算更新。
     * 以后 Pi-NEXT 自己升到 1.x 时会超过它，届时这个常量可以删掉。
     */
    const val LEGACY_CEILING = "1.7.2"

    /**
     * 取版本号里的 x[.y[.z]]。返回 null 表示这串不是版本号
     * （"nightly"、"release-notes" 之类），调用方必须把「无法比较」
     * 和「已是最新」区分开，否则会对着一个 nightly tag 告诉用户不用升级。
     */
    @JvmStatic
    fun parts(v: String?): IntArray? {
        if (v == null) return null
        val m = Regex("(\\d+)(?:\\.(\\d+))?(?:\\.(\\d+))?").find(v) ?: return null
        val out = intArrayOf(0, 0, 0)
        for (i in 0 until 3) {
            val g = m.groupValues.getOrNull(i + 1) ?: break
            if (g.isEmpty()) break
            out[i] = g.toIntOrNull() ?: return null
        }
        return out
    }

    /** 两边都能解析才比较；否则返回 null 表示「无法比较」。 */
    @JvmStatic
    fun compare(a: String?, b: String?): Int? {
        val x = parts(a) ?: return null
        val y = parts(b) ?: return null
        for (i in 0 until 3) {
            if (x[i] != y[i]) return if (x[i] < y[i]) -1 else 1
        }
        return 0
    }

    /** 远端 tag 是否比本机 current 更新（要提示用户升级）。 */
    @JvmStatic
    fun isNewer(tag: String?, current: String?): Boolean {
        val cmp = compare(tag, current) ?: return false
        if (cmp <= 0) return false
        // 版本序列重启后，旧序列的 tag 数字更大，但不是更新。
        //
        // 判据必须是「主版本号**等于**旧序列封顶的主版本号」，不能写成
        // 「小于」：Pi-NEXT 从 0.1 起步，而旧序列是 1.x，写「小于」会把
        // v0.2.0 这种正常升级也当成旧 tag 挡掉（这条是门禁先抓出来的）。
        // 也不能只比前两段就放过 v1.9.0 —— 1.x 整条线都属于旧序列。
        val legacy = parts(LEGACY_CEILING)
        val t = parts(tag)
        if (legacy != null && t != null && t[0] == legacy[0]) {
            val atOrBelow = t[1] < legacy[1] ||
                (t[1] == legacy[1] && t[2] <= legacy[2])
            if (atOrBelow) return false
        }
        return true
    }
}
