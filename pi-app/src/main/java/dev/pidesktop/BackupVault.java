package dev.pidesktop;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.SecureRandom;
import java.security.spec.KeySpec;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 加密备份容器 PIBK1。唯一事实源是 tools/lib/backup-format.mjs，
 * 本实现与其逐字段一致（大端）：
 *
 *   magic 5B "PIBK1" | iterations 4B uint32 | salt 16B | iv 12B | GCM 密文（含 16B tag）
 *
 * PBKDF2WithHmacSHA256 → AES-256-GCM。口令只在内存里，不落盘、不进日志。
 */
final class BackupVault {
    static final String MAGIC = "PIBK1";
    static final int SALT_LEN = 16;
    static final int IV_LEN = 12;
    static final int ITERATIONS = 150000;
    static final int TAG_BITS = 128;
    static final int MIN_PASSWORD_LEN = 6;
    static final int HEADER_LEN = 5 + 4 + SALT_LEN + IV_LEN;

    private BackupVault() { }

    /** 口令门槛。返回错误文案或 null。 */
    static String passwordProblem(String password) {
        String p = password == null ? "" : password;
        if (p.length() < MIN_PASSWORD_LEN) return "口令至少 " + MIN_PASSWORD_LEN + " 位";
        if (p.length() > 256) return "口令过长";
        return null;
    }

    static SecretKey deriveKey(String password, byte[] salt, int iterations) throws Exception {
        SecretKeyFactory f = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
        KeySpec spec = new PBEKeySpec(password.toCharArray(), salt, iterations, 256);
        byte[] key = f.generateSecret(spec).getEncoded();
        return new SecretKeySpec(key, "AES");
    }

    /** 把一份 ZIP 文件加密成 PIBK1 容器文件。 */
    static void sealFile(File zip, File out, String password) throws Exception {
        String problem = passwordProblem(password);
        if (problem != null) throw new IllegalArgumentException(problem);
        SecureRandom rnd = new SecureRandom();
        byte[] salt = new byte[SALT_LEN];
        byte[] iv = new byte[IV_LEN];
        rnd.nextBytes(salt);
        rnd.nextBytes(iv);
        SecretKey key = deriveKey(password, salt, ITERATIONS);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
        FileOutputStream os = new FileOutputStream(out);
        try {
            os.write(MAGIC.getBytes("US-ASCII"));
            os.write((ITERATIONS >>> 24) & 0xff);
            os.write((ITERATIONS >>> 16) & 0xff);
            os.write((ITERATIONS >>> 8) & 0xff);
            os.write(ITERATIONS & 0xff);
            os.write(salt);
            os.write(iv);
            FileInputStream in = new FileInputStream(zip);
            try {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    byte[] enc = cipher.update(buf, 0, n);
                    if (enc != null) os.write(enc);
                }
            } finally { in.close(); }
            byte[] last = cipher.doFinal();
            if (last != null) os.write(last);
        } finally { os.close(); }
    }

    /** 解密 PIBK1 容器到 ZIP 文件。口令错误/文件损坏抛异常，不产出半成品。 */
    static void openFile(File container, File zipOut, String password) throws Exception {
        long len = container.length();
        if (len < HEADER_LEN + 16) throw new IOException("不是有效的 PIBK1 备份文件");
        FileInputStream in = new FileInputStream(container);
        try {
            byte[] head = new byte[HEADER_LEN];
            readFully(in, head);
            String magic = new String(head, 0, 5, "US-ASCII");
            if (!MAGIC.equals(magic)) throw new IOException("不是有效的 PIBK1 备份文件");
            int iterations = ((head[5] & 0xff) << 24) | ((head[6] & 0xff) << 16)
                    | ((head[7] & 0xff) << 8) | (head[8] & 0xff);
            if (iterations < 10000 || iterations > 10_000_000) throw new IOException("备份参数不合法");
            byte[] salt = new byte[SALT_LEN];
            byte[] iv = new byte[IV_LEN];
            System.arraycopy(head, 9, salt, 0, SALT_LEN);
            System.arraycopy(head, 9 + SALT_LEN, iv, 0, IV_LEN);
            SecretKey key = deriveKey(password, salt, iterations);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            long bodyLen = len - HEADER_LEN;
            FileOutputStream os = new FileOutputStream(zipOut);
            try {
                byte[] buf = new byte[65536];
                long left = bodyLen;
                while (left > 0) {
                    int n = in.read(buf, 0, (int) Math.min(buf.length, left));
                    if (n <= 0) throw new IOException("备份文件被截断");
                    left -= n;
                    byte[] dec = cipher.update(buf, 0, n);
                    if (dec != null) os.write(dec);
                }
                // GCM tag 在 doFinal 里校验；口令错误在这里抛 AEADBadTagException。
                byte[] last = cipher.doFinal();
                if (last != null) os.write(last);
            } finally { os.close(); }
        } finally { in.close(); }
    }

    private static void readFully(FileInputStream in, byte[] buf) throws IOException {
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n <= 0) throw new IOException("备份文件被截断");
            off += n;
        }
    }
}