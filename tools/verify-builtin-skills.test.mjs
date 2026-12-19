// verify-builtin-skills.mjs 的自测：逐条制造违规，确认每条都会真的变红。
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

const SKILLS = ["fermix", "ssot-engineering", "ssot-branch-pr-labels", "ssot-ci-concurrency",
  "ssot-hooks-sandbox-frontend", "tavern-review"];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "builtin-skills-gate-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-builtin-skills.mjs"), path.join(dir, "tools/verify-builtin-skills.mjs"));
  for (const id of SKILLS) {
    const to = path.join(dir, "pi-app/src/main/assets/skills", id, "SKILL.md");
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, "pi-app/src/main/assets/skills", id, "SKILL.md"), to);
  }
  fs.mkdirSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop"), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, "pi-app/src/main/java/dev/pidesktop/PiService.java"),
    path.join(dir, "pi-app/src/main/java/dev/pidesktop/PiService.java"));
  fs.copyFileSync(path.join(repoRoot, "pi-app/src/main/assets/pi-discipline.js"),
    path.join(dir, "pi-app/src/main/assets/pi-discipline.js"));
  fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"),
    "steps:\n  - run: node tools/verify-builtin-skills.mjs\n  - run: node tools/verify-builtin-skills.test.mjs\n");
  return dir;
}
function run(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-builtin-skills.mjs")], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const cleanup = [];
function repo() { const d = makeRepo(); cleanup.push(d); return d; }

// 1. 干净样例通过
let d = repo();
let r = run(d);
chk("clean_passes", r.code === 0 && /BUILTIN SKILLS GATE: PASS/.test(r.out), r.out.slice(0, 300));

// 2. 缺一个技能
d = repo();
fs.unlinkSync(path.join(d, "pi-app/src/main/assets/skills/tavern-review/SKILL.md"));
r = run(d);
chk("missing_skill_fails", r.code !== 0 && /缺少内置技能.*tavern-review/.test(r.out), r.out.slice(0, 300));

// 3. frontmatter name 与目录名不一致
d = repo();
const p = path.join(d, "pi-app/src/main/assets/skills/ssot-engineering/SKILL.md");
fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("name: ssot-engineering", "name: something-else"));
r = run(d);
chk("name_mismatch_fails", r.code !== 0 && /必须等于目录名/.test(r.out), r.out.slice(0, 300));

// 4. 缺 frontmatter
d = repo();
fs.writeFileSync(path.join(d, "pi-app/src/main/assets/skills/ssot-ci-concurrency/SKILL.md"), "# no frontmatter\n");
r = run(d);
chk("missing_frontmatter_fails", r.code !== 0 && /frontmatter/.test(r.out), r.out.slice(0, 300));

// 5. 提示词没指向内置技能
d = repo();
const disc = path.join(d, "pi-app/src/main/assets/pi-discipline.js");
fs.writeFileSync(disc, fs.readFileSync(disc, "utf8").replace(/tavern-review/g, "removed-skill"));
r = run(d);
chk("prompt_not_pointing_fails", r.code !== 0 && /工作纪律没有指向内置技能/.test(r.out), r.out.slice(0, 300));

// 6. 只挂 TUI 路径、RPC 路径不播种（干净安装后聊天里没有技能）
d = repo();
{
  const svcPath = path.join(d, "pi-app/src/main/java/dev/pidesktop/PiService.java");
  const body = fs.readFileSync(svcPath, "utf8");
  // 保留 TUI 那一处调用，删掉 RPC 那一处
  const idx = body.lastIndexOf("ensureBuiltinSkills();");
  const cut = body.slice(0, idx) + body.slice(idx + "ensureBuiltinSkills();".length);
  fs.writeFileSync(svcPath, cut);
}
r = run(d);
chk("rpc_path_not_seeded_fails", r.code !== 0 && /只被调用/.test(r.out), r.out.slice(0, 300));

// 7. CI 没跑门禁
d = repo();
fs.writeFileSync(path.join(d, ".github/workflows/ci.yml"), "steps:\n  - run: echo hi\n");
r = run(d);
chk("ci_missing_fails", r.code !== 0 && /ci.yml 未运行/.test(r.out), r.out.slice(0, 300));

for (const x of cleanup) fs.rmSync(x, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
