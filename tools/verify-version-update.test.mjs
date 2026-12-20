// verify-version-update.mjs 的自测：证明它真能拦住「把用户降级」。
//
// 这条门禁抓的是一类不会报错的 bug：改名后版本号变小，仓库里留着旧 tag，
// 纯比数字就会把旧版判成新版。自测里把封顶删掉，门禁必须红。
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
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + String(extra).slice(0, 400) : "")); }
}

const FILES = [
  "pi-app/src/main/java/dev/pidesktop/Versioning.kt",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];

function makeRepo(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ver-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-version-update.mjs"), path.join(dir, "tools/verify-version-update.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    let s = fs.readFileSync(path.join(root, rel), "utf8");
    if (mutate) s = mutate(rel, s);
    fs.writeFileSync(path.join(dir, rel), s);
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-version-update.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 900000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /VERSION UPDATE GATE PASS/.test(r.out), r.out.slice(0, 400));
}

// 2. 去掉旧序列封顶 → 必须红（这正是降级 bug）
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("Versioning.kt")) return s;
    return s.replace(/        val legacy = parts\(LEGACY_CEILING\)[\s\S]*?\n        \}\n/, "");
  });
  try {
    const r = runIn(dir);
    chk("catches_missing_ceiling", r.code !== 0 && /v1\.7\.2 vs 0\.1β/.test(r.out), r.out.slice(-500));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 3. 封顶写成「主版本小于」→ 会把 v0.2.0 这种正常升级挡掉，必须红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("Versioning.kt")) return s;
    return s.replace("if (legacy != null && t != null && t[0] == legacy[0]) {",
                     "if (legacy != null && t != null && t[0] <= legacy[0]) {");
  });
  try {
    const r = runIn(dir);
    chk("catches_overbroad_ceiling", r.code !== 0 && /v0\.2\.0/.test(r.out), r.out.slice(-500));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 4. 桥自己再算一遍（不委托）→ 必须红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("WebBridge.java")) return s;
    return s.replace("boolean newer = cmp != Integer.MIN_VALUE && Versioning.isNewer(tag, cur);",
                     "boolean newer = cmp != Integer.MIN_VALUE && cmp > 0;");
  });
  try {
    const r = runIn(dir);
    chk("catches_inline_logic", r.code !== 0 && /必须用 Versioning\.isNewer/.test(r.out), r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(`version gate self-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
