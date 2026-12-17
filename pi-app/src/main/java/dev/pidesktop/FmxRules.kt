package dev.pidesktop

/**
 * 纯计算路径规则校验的 Fermix 试点模块（`pi-app/src/main/jni/fmx_rules.fmx`）。
 *
 * 核心逻辑由 Fermix 编写 → `fermix emit` 生成 fmx_rules.c，`fermix export-h` 生成
 * 稳定头文件，再由 fmx_rules_jni.c 这层极薄的 JNI 胶水编译成独立的 libfmx_rules.so。
 * 不碰文件系统、不调用系统调用；`libfmx_rules.so` 加载失败（架构不符 / 动态库出错）时
 * 退回下面同一规则的纯 Kotlin 实现。
 */
object FmxRules {
    private val loaded: Boolean = try {
        System.loadLibrary("fmx_rules")
        true
    } catch (t: Throwable) {
        false
    }

    private external fun nativePathWithinRoot(path: String, root: String): Boolean

    /** 判断 POSIX 风格绝对路径 path 是否落在 root 之内（拒绝 `.`/`..`/空段/前缀陷阱）。 */
    fun pathWithinRoot(path: String, root: String): Boolean {
        if (loaded) {
            try {
                return nativePathWithinRoot(path, root)
            } catch (t: Throwable) {
                // fall through to the Kotlin fallback
            }
        }
        return fallbackPathWithinRoot(path, root)
    }

    /** 与 fmx_rules.fmx 完全一致的纯 Kotlin 兜底实现。 */
    internal fun fallbackPathWithinRoot(path: String, root: String): Boolean {
        if (!validAbsPath(path) || !validAbsPath(root)) return false
        if (path.length < root.length) return false
        if (!path.startsWith(root)) return false
        if (root.length == 1) return true // root == "/"
        if (path.length == root.length) return true
        return path[root.length] == '/'
    }

    private fun validAbsPath(p: String): Boolean {
        val n = p.length
        if (n == 0 || p[0] != '/') return false
        var segStart = 1
        var j = 1
        while (j <= n) {
            val atEnd = j == n
            if (atEnd || p[j] == '/') {
                val segLen = j - segStart
                if (segLen == 0 && j != n) return false
                if (segLen == 0 && j == n && n > 1) return false
                if (segLen == 1 && p[segStart] == '.') return false
                if (segLen == 2 && p[segStart] == '.' && p[segStart + 1] == '.') return false
                segStart = j + 1
            }
            j++
        }
        return true
    }
}
