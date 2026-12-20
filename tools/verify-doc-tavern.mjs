// Doc Tavern 四角色对抗评审套件门禁：角色档案、评分标准、流程与模板必须齐全且互相引用。
//
// 只做机械可判定检查：
//   - README / RUBRIC / SOP / review-template + personas/ 四份角色档案都在
//   - 四个角色名（Android 权限与路径安全红队、本地运行时 / ABI 专家、真实手机用户审稿人、
//     CI / 测试减熵评审员）在 README 与模板里一一出现
//   - 每份角色档案有职责与「一票否决（blocked）」节且不是占位空文
//   - RUBRIC 有量化的「≥3 条事实核查」与熵减「删/并/收口」，SOP 写明归档路径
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

const BASE = "docs/governance/doc-tavern";
const ROLES = [
  { name: "Android 权限与路径安全红队", file: `${BASE}/personas/01-android-security-red-team.md` },
  { name: "本地运行时 / ABI 专家", file: `${BASE}/personas/02-runtime-abi-expert.md` },
  { name: "真实手机用户审稿人", file: `${BASE}/personas/03-real-phone-user.md` },
  { name: "CI / 测试减熵评审员", file: `${BASE}/personas/04-ci-test-entropy.md` },
];

const readme = read(`${BASE}/README.md`);
must(readme !== "", `缺少 ${BASE}/README.md`);
must(readme.includes("双轨分治"), "README.md: 缺少双轨分治（确定性 CI vs Doc Tavern）边界");
must(readme.includes("事实核查"), "README.md: 缺少事实核查（一票否决）说明");
for (const r of ROLES) {
  must(readme.includes(r.name), `README.md: 缺少角色「${r.name}」`);
  const p = read(r.file);
  must(p !== "", `缺少角色档案 ${r.file}`);
  if (p) {
    must(/^#\s+\S/.test(p), `${r.file}: 缺少一级标题`);
    must(/##\s*职责/.test(p), `${r.file}: 缺少「## 职责」`);
    must(/##\s*必查项/.test(p), `${r.file}: 缺少「## 必查项」`);
    must(/##\s*一票否决/.test(p), `${r.file}: 缺少「## 一票否决（blocked）」`);
    const lines = p.split("\n").filter((l) => l.trim()).length;
    must(lines >= 8, `${r.file}: 角色检查表过短（${lines} 行，至少 8 行）`);
  }
}

const rubric = read(`${BASE}/RUBRIC.md`);
must(rubric !== "", `缺少 ${BASE}/RUBRIC.md`);
for (const k of ["事实核查", "≥3", "熵减", "删", "并", "收口", "一票否决"]) {
  must(rubric.includes(k), `RUBRIC.md: 缺少量化放行项「${k}」`);
}

const sop = read(`${BASE}/SOP.md`);
must(sop !== "", `缺少 ${BASE}/SOP.md`);
for (const k of [".pi/reviews/", "audit.jsonl", "governance-engine.mjs review", "只读归档"]) {
  must(sop.includes(k), `SOP.md: 缺少归档/流程约定「${k}」`);
}

const tpl = read(`${BASE}/review-template.md`);
must(tpl !== "", `缺少 ${BASE}/review-template.md`);
must(tpl.includes("事实核查"), "review-template.md: 缺少事实核查节");
for (const r of ROLES) must(tpl.includes(r.name), `review-template.md: 缺少角色「${r.name}」`);

const ci = read(".github/workflows/ci.yml");
must(ci.includes("tools/verify-doc-tavern.mjs"), "ci.yml 未运行 tools/verify-doc-tavern.mjs");
must(ci.includes("tools/verify-doc-tavern.test.mjs"), "ci.yml 未运行 tools/verify-doc-tavern.test.mjs");

if (failures.length) {
  console.error("DOC TAVERN GATE: FAIL");
  for (const f of failures) console.error("  x " + f);
  process.exit(1);
}
console.log("DOC TAVERN GATE: PASS（四角色档案 / RUBRIC / SOP / 模板齐全，CI 已接线）");
