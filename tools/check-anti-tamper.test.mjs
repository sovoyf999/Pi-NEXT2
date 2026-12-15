// check-anti-tamper.mjs 的自测。
//
// 一个悄悄失效的门禁比没有门禁更危险：它给人“已经检查过了”的错觉。
// 所以这里不去读脚本源码，而是真的在临时目录里搭一个假仓库，
// 真的改文件、真的跑脚本，看它会不会红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const realScript = path.join(here, "check-anti-tamper.mjs");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

/** 建一个最小假仓库：脚本 + 几个受保护文件。 */
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "at-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/jni"), { recursive: true });
  // 拷贝真脚本，保证测的就是要上线的那份
  fs.copyFileSync(realScript, path.join(dir, "tools/check-anti-tamper.mjs"));

  const files = {
    "tools/verify-governance.mjs": "// gate\n",
    "tools/verify-permission-unit.mjs": "// perm\n",
    "tools/verify-subagent-unit.mjs": "// sub\n",
    "tools/verify-governance.test.mjs": "// gate test\n",
    "tools/verify-permission-unit.test.mjs": "// perm test\n",
    "tools/verify-subagent-unit.test.mjs": "// sub test\n",
    ".github/workflows/ci.yml": "name: CI\n",
    ".github/workflows/codeql.yml": "name: CodeQL\n",
    ".github/workflows/scorecard.yml": "name: Scorecard\n",
    ".github/workflows/pr-governance.yml": "name: PR\n",
    ".github/workflows/release.yml": "name: Release\n",
    ".github/CODEOWNERS": "* @owner\n",
    "AGENTS.md": "# AGENTS\n",
    "SECURITY.md": "# SECURITY\n",
    "permission-extension.js": "// perm ext\n",
    "pi-app/src/main/assets/pi-permission.js": "// perm ext\n",
    "pi-app/src/main/java/dev/pidesktop/PiService.java": "class PiService {}\n",
    "pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.java": "class RuntimeInstaller {}\n",
    "pi-app/src/main/jni/pty.c": "int main(){return 0;}\n",
    "pi-app/src/main/assets/pi-subagent.js": "// subagent\n",
    "pi-app/src/main/assets/pi-memory.js": "// memory\n",
  };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

function run(dir, env = {}) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/check-anti-tamper.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env, ...env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// ---- 1. 首次建立清单 ----
const repo = makeRepo();
let r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("missing_manifest_fails", r.code !== 0 && /缺少 .*frozen-manifest/.test(r.out), r.out.slice(0, 120));

r = spawnSync(process.execPath, [path.join(repo, "tools/check-anti-tamper.mjs"), "--write"], {
  cwd: repo, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_PATH: "" },
});
chk("write_creates_manifest", r.status === 0 && fs.existsSync(path.join(repo, "tools/frozen-manifest.json")), r.status);

const manifest = JSON.parse(fs.readFileSync(path.join(repo, "tools/frozen-manifest.json"), "utf8"));
chk("manifest_has_two_groups", !!(manifest.groups.gate && manifest.groups.core));
chk("manifest_excludes_itself", !Object.values(manifest.groups).some((g) => g.files["tools/frozen-manifest.json"]));
chk("manifest_gate_count", Object.keys(manifest.groups.gate.files).length >= 15, Object.keys(manifest.groups.gate.files).length);

// ---- 2. 未改动时通过 ----
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("clean_passes", r.code === 0 && /anti-tamper gate OK/.test(r.out), r.out.slice(0, 200));

// ---- 3. 改受保护文件 → 红 ----
fs.appendFileSync(path.join(repo, "tools/verify-governance.mjs"), "// loosened\n");
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("modified_gate_fails", r.code !== 0 && /verify-governance\.mjs 被修改/.test(r.out), r.out.slice(0, 300));
chk("fails_without_label_hint", /allow-gate-edit/.test(r.out));

// ---- 4. 恢复 → 绿 ----
fs.writeFileSync(path.join(repo, "tools/verify-governance.mjs"), "// gate\n");
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("restore_passes", r.code === 0, r.out.slice(0, 200));

// ---- 5. 改 core 组文件 → 红，且提示 allow-core-edit ----
fs.appendFileSync(path.join(repo, "pi-app/src/main/jni/pty.c"), "// tweak\n");
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("modified_core_fails", r.code !== 0 && /pty\.c 被修改/.test(r.out), r.out.slice(0, 300));
chk("core_hint", /allow-core-edit/.test(r.out));
fs.writeFileSync(path.join(repo, "pi-app/src/main/jni/pty.c"), "int main(){return 0;}\n");

// ---- 6. PR 上下文 + 标签 → 放行 ----
const evDir = fs.mkdtempSync(path.join(os.tmpdir(), "at-ev-"));
function writeEvent(labels) {
  const p = path.join(evDir, "event.json");
  fs.writeFileSync(p, JSON.stringify({ pull_request: { labels: labels.map((n) => ({ name: n })), base: { sha: "HEAD" } } }));
  return p;
}
fs.appendFileSync(path.join(repo, "tools/verify-governance.mjs"), "// loosened again\n");
let ev = writeEvent(["allow-gate-edit"]);
r = run(repo, { GITHUB_EVENT_PATH: ev });
chk("gate_label_allows", r.code === 0, r.out.slice(0, 300));
chk("label_noted", /allow-gate-edit/.test(r.out));

// ---- 7. 改 core 但只有 gate 标签 → 仍然红（标签不能串用）----
fs.appendFileSync(path.join(repo, "pi-app/src/main/assets/pi-memory.js"), "// x\n");
r = run(repo, { GITHUB_EVENT_PATH: ev });
chk("wrong_label_still_fails", r.code !== 0 && /pi-memory\.js/.test(r.out), r.out.slice(0, 300));

// ---- 8. 受保护文件被删除 → 红 ----
fs.writeFileSync(path.join(repo, "pi-app/src/main/assets/pi-memory.js"), "// memory\n");
fs.unlinkSync(path.join(repo, "pi-app/src/main/assets/pi-subagent.js"));
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("deleted_protected_fails", r.code !== 0 && /pi-subagent\.js/.test(r.out), r.out.slice(0, 300));

// ---- 9. 清单里删掉某个条目 → 报“漏登记”，不能靠删清单绕过 ----
fs.writeFileSync(path.join(repo, "pi-app/src/main/assets/pi-subagent.js"), "// subagent\n");
const m2 = JSON.parse(fs.readFileSync(path.join(repo, "tools/frozen-manifest.json"), "utf8"));
delete m2.groups.core.files["pi-app/src/main/jni/pty.c"];
fs.writeFileSync(path.join(repo, "tools/frozen-manifest.json"), JSON.stringify(m2, null, 2));
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("removed_entry_fails", r.code !== 0 && /漏登记/.test(r.out), r.out.slice(0, 300));

// ---- 10. 清单整体被删 → 红 ----
fs.unlinkSync(path.join(repo, "tools/frozen-manifest.json"));
r = run(repo, { GITHUB_EVENT_PATH: "" });
chk("deleted_manifest_fails", r.code !== 0, r.out.slice(0, 200));

// ---- 11. --write 在无标签的 PR 上下文里被拒 ----
r = spawnSync(process.execPath, [path.join(repo, "tools/check-anti-tamper.mjs"), "--write"], {
  cwd: repo, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_PATH: writeEvent([]) },
});
chk("write_refused_without_labels", r.status !== 0 && /拒绝重写/.test((r.stdout || "") + (r.stderr || "")), r.status);

// 清理
for (const d of [repo, evDir]) fs.rmSync(d, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("ANTI-TAMPER SELFTEST FAILED"); process.exit(1); }
console.log("ANTI-TAMPER SELFTEST PASS");
