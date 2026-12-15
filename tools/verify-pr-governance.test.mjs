// verify-pr-governance.mjs 的自测。
//
// 做法：在一个临时 git 仓库里造出「base → HEAD」的改动，
// 再用伪造的 GITHUB_EVENT_PATH 喂不同的 PR 标题/正文/标签，
// 看门禁是不是按预期红或绿。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const realScript = path.join(here, "verify-pr-governance.mjs");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prg-test-"));
fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
fs.mkdirSync(path.join(dir, "pi-app"), { recursive: true });
fs.copyFileSync(realScript, path.join(dir, "tools/verify-pr-governance.mjs"));

const GITENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
};
function git(args) { return execFileSync("git", args, { cwd: dir, encoding: "utf8", env: GITENV }).trim(); }

git(["init", "-q", "-b", "main"]);
git(["config", "user.email", "t@t"]);
git(["config", "user.name", "t"]);

// base 提交
fs.writeFileSync(path.join(dir, "AGENTS.md"), "versionCode 1 / versionName 0.0.1\n");
fs.writeFileSync(path.join(dir, "SECURITY.md"), "versionCode 1 / versionName 0.0.1\n");
fs.writeFileSync(path.join(dir, "CHANGELOG.md"), "## 0.0.1 — versionCode 1\n");
fs.mkdirSync(path.join(dir, "pi-app"), { recursive: true });
fs.writeFileSync(path.join(dir, "pi-app/build.gradle.kts"), 'versionCode = 1\nversionName = "0.0.1"\n');
git(["add", "-A"]);
git(["commit", "-q", "-m", "base"]);
const baseSha = git(["rev-parse", "HEAD"]);

// HEAD 提交：改一个普通文件
fs.writeFileSync(path.join(dir, "feature.txt"), "hello\n");
git(["add", "-A"]);
git(["commit", "-q", "-m", "feature"]);

const evDir = fs.mkdtempSync(path.join(os.tmpdir(), "prg-ev-"));
function ev(pr, name = "e.json") {
  const p = path.join(evDir, name);
  fs.writeFileSync(p, JSON.stringify({ pull_request: { number: 1, base: { sha: baseSha }, ...pr } }));
  return p;
}
function run(eventPath) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-pr-governance.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const GOOD_BODY = "## 动机\n小屏机型上底栏占掉太多可视区域，聊天内容被压得只剩两行，读起来很累。\n\n"
  + "## 做法\n把底栏高度改成从配置读，拖动结束后写回，限制在 52–76px 之间。\n\n"
  + "## 验证\nnode --check 通过；jsdom 断言拖动后高度落在区间内；本地 assembleRelease 成功。";

// ---- 1. 合规 PR 通过 ----
let r = run(ev({ title: "feat(ui): 支持拖动调整底栏高度", body: GOOD_BODY, labels: [] }));
chk("good_pr_passes", r.code === 0 && /pr governance OK/.test(r.out), r.out.slice(0, 300));

// ---- 2. 非 Conventional 标题 ----
r = run(ev({ title: "修了点东西", body: GOOD_BODY, labels: [] }));
chk("bad_title_fails", r.code !== 0 && /Conventional Commits/.test(r.out), r.out.slice(0, 200));

// ---- 3. 标题只有版本号 ----
r = run(ev({ title: "1.4.2", body: GOOD_BODY, labels: [] }));
chk("version_only_title_fails", r.code !== 0, r.out.slice(0, 200));

// ---- 4. 空正文 / 占位符正文 ----
r = run(ev({ title: "feat: 加个东西", body: "fix", labels: [] }));
chk("stub_body_fails", r.code !== 0 && /正文/.test(r.out), r.out.slice(0, 200));

r = run(ev({ title: "feat: 加个东西", body: "- [ ] 待填\n- [ ] 待填\n_No response_\nTBD\n无\nN/A", labels: [] }));
chk("placeholder_body_fails", r.code !== 0 && /正文/.test(r.out), r.out.slice(0, 200));

// ---- 5. 正文里贴真凭据 ----
r = run(ev({ title: "fix: 修登录", body: GOOD_BODY + "\n\n测试 key: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123", labels: [] }));
chk("secret_detected", r.code !== 0 && /Anthropic API Key/.test(r.out), r.out.slice(0, 200));

r = run(ev({ title: "fix: 修登录", body: GOOD_BODY + "\n\nghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", labels: [] }));
chk("github_token_detected", r.code !== 0 && /GitHub Token/.test(r.out), r.out.slice(0, 200));

// ---- 6. 指向外部粘贴站 ----
r = run(ev({ title: "fix: 修登录", body: GOOD_BODY + "\n\n详细日志见 https://pastebin.com/abc123", labels: [] }));
chk("pastebin_rejected", r.code !== 0 && /粘贴站/.test(r.out), r.out.slice(0, 200));

// ---- 7. 占位符里的假 key 不该误报 ----
r = run(ev({ title: "fix: 修登录", body: GOOD_BODY + "\n\n配置示例：`sk-xxxx`（占位符，不是真 key）", labels: [] }));
chk("placeholder_key_ok", r.code === 0, r.out.slice(0, 200));

// ---- 8. 改 versionCode 但没同步文档 ----
fs.writeFileSync(path.join(dir, "pi-app/build.gradle.kts"), 'versionCode = 2\nversionName = "0.0.2"\n');
git(["add", "-A"]); git(["commit", "-q", "-m", "bump"]);
r = run(ev({ title: "chore: 升版本", body: GOOD_BODY, labels: [] }));
chk("version_docs_drift_fails", r.code !== 0 && /SECURITY\.md|AGENTS\.md|CHANGELOG/.test(r.out), r.out.slice(0, 400));

// ---- 9. 同步了文档 → 通过 ----
fs.writeFileSync(path.join(dir, "AGENTS.md"), "versionCode 2 / versionName 0.0.2\n");
fs.writeFileSync(path.join(dir, "SECURITY.md"), "versionCode 2 / versionName 0.0.2\n");
fs.writeFileSync(path.join(dir, "CHANGELOG.md"), "## 0.0.2 — versionCode 2\n");
git(["add", "-A"]); git(["commit", "-q", "-m", "docs"]);
r = run(ev({ title: "chore: 升版本", body: GOOD_BODY, labels: [] }));
chk("version_docs_synced_ok", r.code === 0, r.out.slice(0, 400));

// ---- 10. 爆炸半径：一次改 200 个文件 ----
for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), "x\n");
git(["add", "-A"]); git(["commit", "-q", "-m", "big"]);
r = run(ev({ title: "feat: 大批量", body: GOOD_BODY, labels: [] }));
chk("blast_radius_fails", r.code !== 0 && /超过上限/.test(r.out), r.out.slice(0, 300));

// ---- 11. 带 large-pr-approved 豁免 ----
r = run(ev({ title: "feat: 大批量", body: GOOD_BODY, labels: [{ name: "large-pr-approved" }] }));
chk("blast_radius_waived", r.code === 0, r.out.slice(0, 300));

// ---- 12. 无 PR 上下文：只警告不失败 ----
r = spawnSync(process.execPath, [path.join(dir, "tools/verify-pr-governance.mjs")], {
  cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_PATH: "" },
});
chk("no_pr_context_ok", r.status === 0 && /跳过/.test(r.stdout || ""), (r.stdout || "").slice(0, 200));

for (const d of [dir, evDir]) fs.rmSync(d, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("PR GOVERNANCE SELFTEST FAILED"); process.exit(1); }
console.log("PR GOVERNANCE SELFTEST PASS");
