// Pi Desktop 加密备份容器（PIBK1）的唯一事实源。
//
// Java 侧 BackupVault.java 与本文件逐字段一致；tools/verify-backup-unit.mjs
// 用本参考实现加密、用固定参数交叉校验，保证两边不会悄悄漂移。
//
// 容器布局（全部大端）：
//   magic      5B   "PIBK1"
//   iterations 4B   uint32，PBKDF2 迭代次数（当前 150000）
//   salt       16B  随机
//   iv         12B  随机，AES-256-GCM
//   ciphertext nB   GCM 密文（含 16B tag），明文是一份 ZIP
//
// 密钥派生：PBKDF2WithHmacSHA256(password, salt, iterations, 256bit)。
// 口令本身永不落盘、不进日志。

export const MAGIC = "PIBK1";
export const SALT_LEN = 16;
export const IV_LEN = 12;
export const ITERATIONS = 150000;
export const KEY_BITS = 256;
export const MIN_PASSWORD_LEN = 6;

import { pbkdf2Sync, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** 口令强度门槛：太短的口令加密了也白加密。返回错误文案或 null。 */
export function passwordProblem(password) {
  const p = String(password || "");
  if (p.length < MIN_PASSWORD_LEN) return `口令至少 ${MIN_PASSWORD_LEN} 位`;
  if (p.length > 256) return "口令过长";
  return null;
}

export function deriveKey(password, salt, iterations) {
  return pbkdf2Sync(String(password), salt, iterations, KEY_BITS / 8, "sha256");
}

/** ZIP 字节 → PIBK1 容器字节。salt/iv 可注入以便测试。 */
export function sealBackup(zipBytes, password, opts) {
  const o = opts || {};
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const iterations = o.iterations || ITERATIONS;
  const salt = o.salt || randomBytes(SALT_LEN);
  const iv = o.iv || randomBytes(IV_LEN);
  if (salt.length !== SALT_LEN || iv.length !== IV_LEN) throw new Error("salt/iv 长度错误");
  const key = deriveKey(password, salt, iterations);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(zipBytes), cipher.final()]);
  const tag = cipher.getAuthTag();
  const head = Buffer.alloc(5 + 4 + SALT_LEN + IV_LEN);
  head.write(MAGIC, 0, "ascii");
  head.writeUInt32BE(iterations, 5);
  salt.copy(head, 9);
  iv.copy(head, 9 + SALT_LEN);
  return Buffer.concat([head, body, tag]);
}

/** 解析容器头。格式不对返回 null（调用方报错，不猜）。 */
export function parseHeader(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length < 5 + 4 + SALT_LEN + IV_LEN + 16) return null;
  if (buf.toString("ascii", 0, 5) !== MAGIC) return null;
  const iterations = buf.readUInt32BE(5);
  if (iterations < 10000 || iterations > 10_000_000) return null;
  return {
    iterations,
    salt: buf.subarray(9, 9 + SALT_LEN),
    iv: buf.subarray(9 + SALT_LEN, 9 + SALT_LEN + IV_LEN),
    body: buf.subarray(9 + SALT_LEN + IV_LEN, buf.length - 16),
    tag: buf.subarray(buf.length - 16),
  };
}

/** PIBK1 容器 → ZIP 字节。口令错误/被篡改时抛错（GCM tag 校验失败）。 */
export function openBackup(containerBytes, password) {
  const h = parseHeader(containerBytes);
  if (!h) throw new Error("不是有效的 PIBK1 备份文件");
  const key = deriveKey(password, h.salt, h.iterations);
  const decipher = createDecipheriv("aes-256-gcm", key, h.iv);
  decipher.setAuthTag(h.tag);
  return Buffer.concat([decipher.update(h.body), decipher.final()]);
}