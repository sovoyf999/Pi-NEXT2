// verify-backup-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-backup-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /backup unit gate OK: 9\/9/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-backup-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /9\/9/.test(real.out) && maxCase === 9, { maxCase });

// 回归一：参考实现被改成「错误口令也放行」（去掉 GCM tag 校验）→ 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-test-"));
try {
  fs.mkdirSync(path.join(dir, "tools/lib"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-backup-unit.mjs"), path.join(dir, "tools/verify-backup-unit.mjs"));
  const lib = fs.readFileSync(path.join(root, "tools/lib/backup-format.mjs"), "utf8");
  // 弱化：openBackup 不校验 tag（用 createDecipheriv 但不 setAuthTag 会抛；
  // 这里改成直接返回密文头后的明文假设——用 ECB 无认证模拟「忘了校验」）。
  const weak = lib.replace(
    /const decipher = createDecipheriv\("aes-256-gcm", key, h\.iv\);\s*\n\s*decipher\.setAuthTag\(h\.tag\);\s*\n\s*return Buffer\.concat\(\[decipher\.update\(h\.body\), decipher\.final\(\)\]\);/,
    'const decipher = createDecipheriv("aes-256-ctr", key.subarray(0, 32), Buffer.concat([h.iv, Buffer.alloc(4)]));\n  return Buffer.concat([decipher.update(h.body), decipher.final()]);'
  );
  if (weak === lib) throw new Error("回归注入失败：正则没命中");
  fs.writeFileSync(path.join(dir, "tools/lib/backup-format.mjs"), weak);
  for (const f of ["pi-app/src/main/java/dev/pidesktop/BackupVault.java", "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
    "pi-app/src/main/assets/index.html", "pi-app/src/main/assets/extras.js", "pi-app/src/main/assets/app.js"]) {
    fs.copyFileSync(path.join(root, f), path.join(dir, f));
  }
  const r = runIn(dir);
  chk("weak_crypto_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：恢复先 rename 再解密（顺序颠倒）→ 机械点名必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "backup-test2-"));
try {
  fs.mkdirSync(path.join(dir2, "tools/lib"), { recursive: true });
  fs.mkdirSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop"), { recursive: true });
  fs.mkdirSync(path.join(dir2, "pi-app/src/main/assets"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-backup-unit.mjs"), path.join(dir2, "tools/verify-backup-unit.mjs"));
  fs.copyFileSync(path.join(root, "tools/lib/backup-format.mjs"), path.join(dir2, "tools/lib/backup-format.mjs"));
  for (const f of ["pi-app/src/main/java/dev/pidesktop/BackupVault.java",
    "pi-app/src/main/assets/index.html", "pi-app/src/main/assets/extras.js", "pi-app/src/main/assets/app.js"]) {
    fs.copyFileSync(path.join(root, f), path.join(dir2, f));
  }
  let bridge = fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8");
  // 把解密挪到所有 rename 之后（catch 块里也有 renameTo，所以要挪到方法末尾）。
  bridge = bridge.replace("BackupVault.openFile(src, zip, password);", "/* moved */");
  const anchor = "public String restoreBackup";
  const start = bridge.indexOf(anchor);
  const end = bridge.indexOf("private static void copyFile", start);
  const body = bridge.slice(start, end);
  const lastBrace = body.lastIndexOf("}");
  const moved = body.slice(0, lastBrace) + "BackupVault.openFile(src, zip, password);\n    " + body.slice(lastBrace);
  bridge = bridge.slice(0, start) + moved + bridge.slice(end);
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), bridge);
  const r = runIn(dir2);
  chk("restore_order_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("BACKUP SELFTEST FAILED"); process.exit(1); }
console.log("BACKUP SELFTEST PASS");