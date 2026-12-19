// 内置技能门禁：APK 自带的 assets/skills/<id>/SKILL.md 决定 Pi 开箱会哪些技能。
//
// 只做机械可判定检查：
//   - 必需的 6 个技能目录都在（fermix + 5 个 SSOT/酒馆技能）
//   - 每份 SKILL.md 有 YAML frontmatter，name 与目录名一致，description 非空
//   - PiService.java 仍有 ensureBuiltinSkills 的播种逻辑
//   - 工作纪律提示词真的指向这 5 个技能（否则模型不知道要按需加载）
//   - ci.yml 真的运行本门禁和它的自测
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
function must(cond, msg) { if (!cond) failures.push(msg); }
function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}

const SKILLS = [
  "fermix",
  "ssot-engineering",
  "ssot-branch-pr-labels",
  "ssot-ci-concurrency",
  "ssot-hooks-sandbox-frontend",
  "tavern-review",
];

for (const id of SKILLS) {
  const rel = `pi-app/src/main/assets/skills/${id}/SKILL.md`;
  const body = read(rel);
  must(body !== "", `缺少内置技能 ${rel}`);
  if (!body) continue;
  const fm = body.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  must(!!fm, `${rel}: 缺少 YAML frontmatter`);
  if (!fm) continue;
  const name = (fm[1].match(/^name:\s*(.+?)\s*$/m) || [])[1] || "";
  const desc = (fm[1].match(/^description:\s*([\s\S]+?)(?:\r?\n[a-zA-Z-]+:|$)/m) || [])[1] || "";
  must(name.replace(/^["']|["']$/g, "") === id, `${rel}: frontmatter name（${name}）必须等于目录名 ${id}`);
  must(desc.trim().length >= 20, `${rel}: description 太短，模型无法判断何时加载`);
}

const svc = read("pi-app/src/main/java/dev/pidesktop/PiService.java");
must(svc.includes("ensureBuiltinSkills"), "PiService.java: 缺少 ensureBuiltinSkills 内置技能播种");
// 播种必须两条拉起路径都调用：TUI（Shell 模式）与 RPC（聊天）。只挂 TUI 时，
// 干净安装后聊天界面的技能列表是空的 —— 用户看到的「一个技能都没有」就是这么来的。
{
  const calls = (svc.match(/^\s*ensureBuiltinSkills\(\);\s*$/gm) || []).length;
  must(calls >= 2,
    `PiService.java: ensureBuiltinSkills() 只被调用 ${calls} 次；TUI 与 RPC 两条拉起路径都要播种`);
}

const disc = read("pi-app/src/main/assets/pi-discipline.js");
for (const id of ["ssot-engineering", "ssot-branch-pr-labels", "ssot-ci-concurrency",
  "ssot-hooks-sandbox-frontend", "tavern-review"]) {
  must(disc.includes(id), `pi-discipline.js: 工作纪律没有指向内置技能 ${id}`);
}

const ci = read(".github/workflows/ci.yml");
must(ci.includes("tools/verify-builtin-skills.mjs"), "ci.yml 未运行 tools/verify-builtin-skills.mjs");
must(ci.includes("tools/verify-builtin-skills.test.mjs"), "ci.yml 未运行 tools/verify-builtin-skills.test.mjs");

if (failures.length) {
  console.error("BUILTIN SKILLS GATE FAILED:");
  for (const msg of failures) console.error("  - " + msg);
  process.exit(1);
}
console.log(`BUILTIN SKILLS GATE: PASS（${SKILLS.length} 个内置技能齐全，提示词与播种逻辑已对齐）`);
