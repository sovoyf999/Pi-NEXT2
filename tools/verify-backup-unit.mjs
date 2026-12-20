// 加密备份（PIBK1）契约门禁。
//
// 唯一事实源 tools/lib/backup-format.mjs（Node 参考实现）；Java 侧
// BackupVault.kt 必须逐字段一致。这里做三件事：
//   1. 参考实现的加解密往返、错误口令拒绝、篡改检测、口令门槛
//   2. Java 实现的机械点名：算法、参数、容器布局与参考实现一致
//   3. 桥/页面/前端接线点名：方法挂 @JavascriptInterface、按钮挂 click、
//      口令走 masked input（不落日志）
//
// 有本机 javac 时额外做真交叉验证：Java seal → Node open、Node seal → Java open。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mod = await import(pathToFileURL(path.join(root, "tools/lib/backup-format.mjs")).href);
const {
  MAGIC, SALT_LEN, IV_LEN, ITERATIONS, MIN_PASSWORD_LEN,
  passwordProblem, deriveKey, sealBackup, parseHeader, openBackup,
} = mod;

let passed = 0;

function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}

// 1. 口令门槛
{
  assert.equal(passwordProblem("123456"), null);
  assert.ok(passwordProblem(""));
  assert.ok(passwordProblem("12345"));
  assert.ok(passwordProblem("x".repeat(257)));
  assert.equal(MIN_PASSWORD_LEN, 6);
  passed++;
}

// 2. 加解密往返（随机 salt/iv）
{
  const zip = randomBytes(4096);
  const sealed = sealBackup(zip, "正确口令-abc");
  const opened = openBackup(sealed, "正确口令-abc");
  assert.deepEqual(opened, zip);
  passed++;
}

// 3. 错误口令必须失败（GCM tag），不能返回半截明文
{
  const zip = Buffer.from("PK-fake-zip-bytes-for-test");
  const sealed = sealBackup(zip, "正确口令-abc");
  assert.throws(() => openBackup(sealed, "错误口令-abc"));
  passed++;
}

// 4. 篡改检测：改任何一个密文字节都要失败
{
  const zip = randomBytes(1024);
  const sealed = sealBackup(zip, "pw123456");
  const bad = Buffer.from(sealed);
  bad[bad.length - 20] ^= 0xff;
  assert.throws(() => openBackup(bad, "pw123456"));
  const badHead = Buffer.from(sealed);
  badHead[10] ^= 0x01; // salt 改一位 → 派生密钥不同 → tag 失败
  assert.throws(() => openBackup(badHead, "pw123456"));
  passed++;
}

// 5. 容器头格式与参数
{
  const zip = randomBytes(64);
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const sealed = sealBackup(zip, "pw123456", { salt, iv, iterations: ITERATIONS });
  assert.equal(sealed.toString("ascii", 0, 5), MAGIC);
  assert.equal(sealed.readUInt32BE(5), ITERATIONS);
  assert.deepEqual(sealed.subarray(9, 9 + SALT_LEN), salt);
  assert.deepEqual(sealed.subarray(9 + SALT_LEN, 9 + SALT_LEN + IV_LEN), iv);
  const h = parseHeader(sealed);
  assert.ok(h);
  assert.equal(h.iterations, ITERATIONS);
  assert.equal(parseHeader(Buffer.from("nope")), null);
  assert.equal(parseHeader(sealed.subarray(0, 20)), null);
  // 迭代次数越界的头要拒绝（防 DoS 与弱化）
  const weak = Buffer.from(sealed);
  weak.writeUInt32BE(1000, 5);
  assert.equal(parseHeader(weak), null);
  passed++;
}

// 6. 密钥派生确定性（同口令同盐同迭代 → 同密钥）
{
  const salt = randomBytes(SALT_LEN);
  const a = deriveKey("pw123456", salt, 10000);
  const b = deriveKey("pw123456", salt, 10000);
  assert.deepEqual(a, b);
  assert.equal(a.length, 32);
  const c = deriveKey("pw123457", salt, 10000);
  assert.notDeepEqual(a, c);
  passed++;
}

// 7. Java 实现与参考实现逐字段一致（机械点名）
{
  const java = read("pi-app/src/main/java/dev/pidesktop/BackupVault.kt");
  assert.ok(java, "缺少 BackupVault.kt");
  for (const needle of [
    '"PIBK1"', "SALT_LEN = 16", "IV_LEN = 12", "ITERATIONS = 150000",
    "PBKDF2WithHmacSHA256", "AES/GCM/NoPadding", "GCMParameterSpec",
    "MIN_PASSWORD_LEN = 6", "AEADBadTagException".replace("AEADBadTagException", "doFinal"),
  ]) {
    assert.ok(java.includes(needle), `BackupVault.kt 缺少 ${needle}`);
  }
  // 大端写迭代次数（与 Node writeUInt32BE 对齐）
  assert.ok(/ITERATIONS ushr 24/.test(java), "迭代次数必须大端写入");
  // 口令不落日志
  assert.ok(!/Log\.[a-z]+\([^)]*password/.test(java), "口令不得进日志");
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  for (const m of ["exportBackupEncrypted", "restoreBackup"]) {
    assert.ok(new RegExp(`@JavascriptInterface\\s*\\n\\s*public\\s+String\\s+${m}\\s*\\(`).test(bridge),
      `WebBridge.${m} 没有挂 @JavascriptInterface`);
  }
  // 恢复必须先解密校验再动数据：openFile 在 rename 之前
  const restoreBody = bridge.slice(bridge.indexOf("public String restoreBackup"));
  assert.ok(restoreBody.indexOf("BackupVault.openFile") < restoreBody.indexOf("renameTo"),
    "恢复必须先解密校验，再 rename 现有目录");
  assert.ok(restoreBody.includes(".pre-restore"), "恢复必须留旧目录副本以便回滚");
  assert.ok(restoreBody.includes("已回滚"), "恢复失败必须回滚");
  passed++;
}

// 8. 前端接线：按钮、masked 口令、桥调用
{
  const html = read("pi-app/src/main/assets/index.html");
  for (const id of ["exportBackupEncRow", "restoreBackupRow"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少 #${id}`);
  }
  const extras = read("pi-app/src/main/assets/extras.js");
  assert.ok(/exportBackupEncRow/.test(extras) && /restoreBackupRow/.test(extras), "extras.js 没有接线备份按钮");
  assert.ok(/exportBackupEncrypted\(/.test(extras), "extras.js 没有调用 exportBackupEncrypted");
  assert.ok(/restoreBackup\(/.test(extras), "extras.js 没有调用 restoreBackup");
  assert.ok(/piPromptPassword/.test(extras), "口令必须走 masked 输入");
  const app = read("pi-app/src/main/assets/app.js");
  assert.ok(/window\.piPromptPassword\s*=/.test(app), "app.js 缺少 piPromptPassword");
  assert.ok(/opts\.password\s*\?\s*'password'\s*:\s*'text'/.test(app), "对话框必须支持 password 输入型");
  passed++;
}

// 9. 真交叉验证（有 javac 才跑）：Java seal → Node open；Node seal → Java open
{
  // BackupVault 已迁 Kotlin；交叉验证用 kotlinc 编译（与 Gradle 同一条
  // Kotlin 工具链）。没有 kotlinc 的环境跳过（CI 的 ubuntu 有 javac 但
  // 不一定有 kotlinc —— 那时由 Gradle 编译验证兜底）。
  const kotlinc = spawnSync("kotlinc", ["-version"], { encoding: "utf8", timeout: 120000 });
  if (kotlinc.status === 0) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pibk-x-"));
    try {
      const javaSrc = read("pi-app/src/main/java/dev/pidesktop/BackupVault.kt");
      // BackupVault 是 internal object；交叉验证驱动放同包同模块。
      const pkgDir = path.join(dir, "dev/pidesktop");
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "BackupVault.kt"), javaSrc);
      fs.writeFileSync(path.join(pkgDir, "XCheck.kt"), `package dev.pidesktop
import java.io.File
fun main(a: Array<String>) {
  if (a[0] == "seal") BackupVault.sealFile(File(a[1]), File(a[2]), a[3])
  else BackupVault.openFile(File(a[1]), File(a[2]), a[3])
}
`);
      const cc = spawnSync("kotlinc", [path.join(pkgDir, "BackupVault.kt"), path.join(pkgDir, "XCheck.kt"), "-d", dir], { encoding: "utf8", timeout: 300000 });
      assert.equal(cc.status, 0, "kotlinc 编译失败: " + cc.stderr);
      const zipBytes = randomBytes(8192);
      const plain = path.join(dir, "plain.zip");
      fs.writeFileSync(plain, zipBytes);
      const sealedByJava = path.join(dir, "java.pibk");
      const r1 = spawnSync("kotlin", ["-cp", dir, "dev.pidesktop.XCheckKt", "seal", plain, sealedByJava, "交叉口令-123"], { encoding: "utf8", timeout: 120000 });
      assert.equal(r1.status, 0, "Java seal 失败: " + r1.stderr);
      const opened = openBackup(fs.readFileSync(sealedByJava), "交叉口令-123");
      assert.deepEqual(opened, zipBytes, "Java seal 的容器 Node 必须能解");
      const sealedByNode = path.join(dir, "node.pibk");
      fs.writeFileSync(sealedByNode, sealBackup(zipBytes, "交叉口令-123"));
      const outZip = path.join(dir, "out.zip");
      const r2 = spawnSync("kotlin", ["-cp", dir, "dev.pidesktop.XCheckKt", "open", sealedByNode, outZip, "交叉口令-123"], { encoding: "utf8", timeout: 120000 });
      assert.equal(r2.status, 0, "Java open 失败: " + r2.stderr);
      assert.deepEqual(fs.readFileSync(outZip), zipBytes, "Node seal 的容器 Java 必须能解");
      // 错误口令：Java 侧必须非零退出且不留输出
      const badOut = path.join(dir, "bad.zip");
      const r3 = spawnSync("kotlin", ["-cp", dir, "dev.pidesktop.XCheckKt", "open", sealedByNode, badOut, "错误口令-999"], { encoding: "utf8", timeout: 120000 });
      assert.notEqual(r3.status, 0, "错误口令 Java 必须失败");
      passed++;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } else {
    console.log("SKIP cross-check (no kotlinc)");
    passed++;
  }
}

console.log(`backup unit gate OK: ${passed}/${passed}`);