// verify-doc-tavern.mjs 的自测：逐条制造违规，确认每条都会真的变红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

const DOC_FILES = [
  "README.md",
  "RUBRIC.md",
  "SOP.md",
  "review-template.md",
  "personas/01-android-security-red-team.md",
  "personas/02-runtime-abi-expert.md",
  "personas/03-real-phone-user.md",
  "personas/04-ci-test-entropy.md",
];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-tavern-gate-"));
  const base = path.join(dir, "docs/governance/doc-tavern");
  fs.mkdirSync(path.join(base, "personas"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-doc-tavern.mjs"), path.join(dir, "tools/verify-doc-tavern.mjs"));
  for (const rel of DOC_FILES) {
    fs.copyFileSync(path.join(repoRoot, "docs/governance/doc-tavern", rel), path.join(base, rel));
  }
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"),
    "steps:\n  - run: node tools/verify-doc-tavern.mjs\n  - run: node tools/verify-doc-tavern.test.mjs\n");
  return dir;
}
function run(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-doc-tavern.mjs")], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function edit(dir, rel, body) {
  const p = path.join(dir, "docs/governance/doc-tavern", rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}
const cleanup = [];
function repo() { const d = makeRepo(); cleanup.push(d); return d; }

// 1. 干净样例通过
let d = repo();
let r = run(d);
chk("clean_passes", r.code === 0 && /DOC TAVERN GATE: PASS/.test(r.out), r.out.slice(0, 300));

// 2. 缺角色档案
d = repo(); fs.unlinkSync(path.join(d, "docs/governance/doc-tavern/personas/03-real-phone-user.md"));
r = run(d);
chk("missing_persona_fails", r.code !== 0 && /缺少角色档案/.test(r.out), r.out.slice(0, 200));

// 3. 角色档案没有一票否决节
d = repo();
edit(d, "personas/01-android-security-red-team.md", "# Android 权限与路径安全红队\n\n## 职责\n写点什么\n");
r = run(d);
chk("persona_missing_veto_fails", r.code !== 0 && /一票否决/.test(r.out), r.out.slice(0, 200));

// 4. 角色档案是空占位（行数不足）
d = repo();
edit(d, "personas/02-runtime-abi-expert.md", "# 本地运行时 / ABI 专家\n\n## 职责\n## 必查项\n## 一票否决\n");
r = run(d);
chk("persona_too_short_fails", r.code !== 0 && /过短/.test(r.out), r.out.slice(0, 200));

// 5. README 少了某个角色
d = repo();
edit(d, "README.md", fs.readFileSync(path.join(repoRoot, "docs/governance/doc-tavern/README.md"), "utf8")
  .split("真实手机用户审稿人").join("普通用户"));
r = run(d);
chk("readme_missing_role_fails", r.code !== 0 && /缺少角色「真实手机用户审稿人」/.test(r.out), r.out.slice(0, 200));

// 6. 模板缺角色小节
d = repo();
edit(d, "review-template.md", "## 事实核查\n\n## 放行条件\n");
r = run(d);
chk("template_missing_roles_fails", r.code !== 0 && /review-template\.md/.test(r.out), r.out.slice(0, 200));

// 7. RUBRIC 缺量化项（≥3）
d = repo();
edit(d, "RUBRIC.md", "事实核查 熵减 删 并 收口 一票否决\n");
r = run(d);
chk("rubric_missing_quant_fails", r.code !== 0 && /RUBRIC\.md: 缺少量化放行项「≥3」/.test(r.out), r.out.slice(0, 200));

// 8. SOP 没写归档路径
d = repo();
edit(d, "SOP.md", "流程说明，没有归档。\n");
r = run(d);
chk("sop_missing_archive_fails", r.code !== 0 && /SOP\.md/.test(r.out), r.out.slice(0, 200));

// 9. ci.yml 没接线
d = repo();
fs.writeFileSync(path.join(d, ".github/workflows/ci.yml"), "steps: []\n");
r = run(d);
chk("ci_missing_fails", r.code !== 0 && /verify-doc-tavern\.mjs/.test(r.out), r.out.slice(0, 200));

for (const x of cleanup) fs.rmSync(x, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("VERIFY DOC TAVERN SELFTEST FAILED"); process.exit(1); }
console.log("VERIFY DOC TAVERN SELFTEST PASS");
