package dev.pidesktop

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * 加密备份容器 PIBK1。唯一事实源是 tools/lib/backup-format.mjs，
 * 本实现与其逐字段一致（大端）：
 *
 *   magic 5B "PIBK1" | iterations 4B uint32 | salt 16B | iv 12B | GCM 密文（含 16B tag）
 *
 * PBKDF2WithHmacSHA256 → AES-256-GCM。口令只在内存里，不落盘、不进日志。
 *
 * 从 Java 迁来（2026-12）：行为逐字段不变，@JvmStatic 保留 Java 侧
 * 静态调用形态（WebBridge 仍是 Java 时按 BackupVault.sealFile 调）。
 */
internal object BackupVault {
    const val MAGIC = "PIBK1"
    const val SALT_LEN = 16
    const val IV_LEN = 12
    const val ITERATIONS = 150000
    const val TAG_BITS = 128
    const val MIN_PASSWORD_LEN = 6
    const val HEADER_LEN = 5 + 4 + SALT_LEN + IV_LEN

    /** 口令门槛。返回错误文案或 null。 */
    @JvmStatic
    fun passwordProblem(password: String?): String? {
        val p = password ?: ""
        if (p.length < MIN_PASSWORD_LEN) return "口令至少 $MIN_PASSWORD_LEN 位"
        if (p.length > 256) return "口令过长"
        return null
    }

    @JvmStatic
    fun deriveKey(password: String, salt: ByteArray, iterations: Int): SecretKey {
        val f = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        val spec = PBEKeySpec(password.toCharArray(), salt, iterations, 256)
        val key = f.generateSecret(spec).encoded
        return SecretKeySpec(key, "AES")
    }

    /** 把一份 ZIP 文件加密成 PIBK1 容器文件。 */
    @JvmStatic
    fun sealFile(zip: File, out: File, password: String) {
        val problem = passwordProblem(password)
        if (problem != null) throw IllegalArgumentException(problem)
        val rnd = SecureRandom()
        val salt = ByteArray(SALT_LEN)
        val iv = ByteArray(IV_LEN)
        rnd.nextBytes(salt)
        rnd.nextBytes(iv)
        val key = deriveKey(password, salt, ITERATIONS)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
        FileOutputStream(out).use { os ->
            os.write(MAGIC.toByteArray(Charsets.US_ASCII))
            os.write((ITERATIONS ushr 24) and 0xff)
            os.write((ITERATIONS ushr 16) and 0xff)
            os.write((ITERATIONS ushr 8) and 0xff)
            os.write(ITERATIONS and 0xff)
            os.write(salt)
            os.write(iv)
            FileInputStream(zip).use { input ->
                val buf = ByteArray(65536)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    val enc = cipher.update(buf, 0, n)
                    if (enc != null) os.write(enc)
                }
            }
            val last = cipher.doFinal()
            if (last != null) os.write(last)
        }
    }

    /** 解密 PIBK1 容器到 ZIP 文件。口令错误/文件损坏抛异常，不产出半成品。 */
    // @Throws 让 Java 调用方仍能 catch AEADBadTagException（Kotlin 默认
    // 不声明 checked exception，Java 侧会报「从未抛出」编译错）。
    @JvmStatic
    @Throws(javax.crypto.AEADBadTagException::class, java.io.IOException::class)
    fun openFile(container: File, zipOut: File, password: String) {
        val len = container.length()
        if (len < HEADER_LEN + 16) throw IOException("不是有效的 PIBK1 备份文件")
        FileInputStream(container).use { input ->
            val head = ByteArray(HEADER_LEN)
            readFully(input, head)
            val magic = String(head, 0, 5, Charsets.US_ASCII)
            if (MAGIC != magic) throw IOException("不是有效的 PIBK1 备份文件")
            val iterations = ((head[5].toInt() and 0xff) shl 24) or ((head[6].toInt() and 0xff) shl 16) or
                    ((head[7].toInt() and 0xff) shl 8) or (head[8].toInt() and 0xff)
            if (iterations < 10000 || iterations > 10_000_000) throw IOException("备份参数不合法")
            val salt = ByteArray(SALT_LEN)
            val iv = ByteArray(IV_LEN)
            System.arraycopy(head, 9, salt, 0, SALT_LEN)
            System.arraycopy(head, 9 + SALT_LEN, iv, 0, IV_LEN)
            val key = deriveKey(password, salt, iterations)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            val bodyLen = len - HEADER_LEN
            FileOutputStream(zipOut).use { os ->
                val buf = ByteArray(65536)
                var left = bodyLen
                while (left > 0) {
                    val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                    if (n <= 0) throw IOException("备份文件被截断")
                    left -= n.toLong()
                    val dec = cipher.update(buf, 0, n)
                    if (dec != null) os.write(dec)
                }
                // GCM tag 在 doFinal 里校验；口令错误在这里抛 AEADBadTagException。
                val last = cipher.doFinal()
                if (last != null) os.write(last)
            }
        }
    }

    private fun readFully(input: FileInputStream, buf: ByteArray) {
        var off = 0
        while (off < buf.size) {
            val n = input.read(buf, off, buf.size - off)
            if (n <= 0) throw IOException("备份文件被截断")
            off += n
        }
    }
}
