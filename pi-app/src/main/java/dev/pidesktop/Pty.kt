package dev.pidesktop

/**
 * 原生 PTY 桥。JNI 符号在 jni/pty.c（Java_dev_pidesktop_Pty_*），
 * 类名与方法名保持不变，@JvmStatic 让 Java 侧仍按 Pty.start(...) 静态调用。
 */
internal object Pty {
    init {
        System.loadLibrary("pty")
    }

    @JvmStatic
    external fun start(cwd: String, argv: Array<String>, env: Array<String>, cols: Int, rows: Int, pidOut: IntArray): Int

    @JvmStatic
    external fun resize(fd: Int, cols: Int, rows: Int): Int

    @JvmStatic
    external fun waitFor(pid: Int): Int

    @JvmStatic
    external fun winch(pid: Int)
}
