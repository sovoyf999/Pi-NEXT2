// PR 治理门禁：管「这个 PR 该不该进」，不管代码对不对（那是 ci.yml 的事）。
//
// 六项检查，每一项都对应一次真实踩过的坑：
//   1. Conventional Title   —— 标题决定 Release 分类，乱写就没法生成 changelog
//   2. 正文防摆设           —— 空正文 / 只有 "fix" / 只有模板占位符的 PR 直接拦
//   3. 爆炸半径             —— 单个 PR 改动文件数与行数上限，超了要求拆分
//   4. 门禁新鲜度           —— 分支落后 base 时，旧门禁跑绿没有意义
//   5. 凭据 / 外发守卫      —— 正文里不许贴真 Key、不许指向外部粘贴站
//   6. 版本一致性           —— 改了 versionCode 就必须同步改 CHANGELOG/SECURITY/AGENTS
//
// 本地没有 PR 上下文时（直接 node 跑），只做能静态确定的部分并如实说明跳过了什么。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const notes = [];

function fail(msg) { failures.push(msg); }
function note(msg) { notes.push(msg); }

function git(args) {
  return execFileSync("git", args, {
    cwd: root, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
}

const eventPath = process.env.GITHUB_EVENT_PATH;
let pr = null;
if (eventPath && fs.existsSync(eventPath)) {
  try {
    const ev = JSON.parse(fs.readFileSync(eventPath, "utf8"));
    pr = ev.pull_request || null;
  } catch (e) {
    note(`读不了事件载荷：${e.message}`);
  }
}

// 允许维护者在个别 PR 上豁免「半径」与「新鲜度」，但标题、正文、凭据三项不可豁免。
const labels = pr ? (pr.labels || []).map((l) => (typeof l === "string" ? l : l.name)) : [];
const WAIVE_BLAST = labels.includes("large-pr-approved");
const WAIVE_FRESH = labels.includes("stale-base-ok");

// ---------- 1. Conventional Title ----------
// 冒号后至少 2 个字符：中文标题 3–4 个字很常见（"fix: 修登录"），
// 但不能是 "fix: x" 这种一个字的敷衍。
const TITLE_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._-]+\))?!?: .{2,}/;
if (pr) {
  const title = String(pr.title || "");
  if (!TITLE_RE.test(title)) {
    fail(`PR 标题不符合 Conventional Commits：${JSON.stringify(title)}\n`
      + '    期望形如 feat(ui): 支持拖动调整底栏高度 / fix: 修复登录面板按钮被遮挡');
  }
  // 标题里带版本号是允许的，但不能只有版本号（Release 分类会变成一堆 "1.1.x"）
  if (/^v?\d+\.\d+\.\d+\s*$/.test(title.trim())) {
    fail("PR 标题不能只有版本号，需要说明这一版做了什么");
  }
} else {
  note("无 PR 上下文：跳过标题检查");
}

// ---------- 2. 正文防摆设 ----------
const PLACEHOLDER = /^\s*([-*]\s*)?(\[ \]|_No response_|无|N\/A|TBD|\.\.\.)\s*$/i;
function bodyIsStub(body) {
  const t = String(body || "").trim();
  if (t.length < 40) return "正文太短（< 40 字符），无法说明改了什么";
  // 去掉模板里的复选框与标题行，看看还剩多少真内容
  const meaningful = t.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !PLACEHOLDER.test(l))
    .filter((l) => !/^#{1,6}\s/.test(l))
    .filter((l) => !/^<!--/.test(l))
    .join("");
  if (meaningful.length < 60) return "正文几乎全是模板占位符，请写清动机、做法与验证";
  return "";
}
if (pr) {
  const why = bodyIsStub(pr.body);
  if (why) fail(`PR 正文不合格：${why}`);
} else {
  note("无 PR 上下文：跳过正文检查");
}

// ---------- 3. 爆炸半径 ----------
let changed = [];
let base = "";
if (pr && pr.base && pr.base.sha) base = pr.base.sha;
else if (process.env.GITHUB_BASE_SHA) base = process.env.GITHUB_BASE_SHA;

if (base) {
  try {
    changed = git(["diff", "--name-only", `${base}...HEAD`]).split("\n").filter(Boolean);
    const stat = git(["diff", "--shortstat", `${base}...HEAD`]);
    const ins = Number((stat.match(/(\d+) insertion/) || [0, 0])[1]);
    const del = Number((stat.match(/(\d+) deletion/) || [0, 0])[1]);
    const MAX_FILES = 120;
    const MAX_LINES = 12000;
    if (!WAIVE_BLAST) {
      if (changed.length > MAX_FILES) {
        fail(`PR 改了 ${changed.length} 个文件，超过上限 ${MAX_FILES}。请拆分；确有必要请加 large-pr-approved 标签`);
      }
      if (ins + del > MAX_LINES) {
        fail(`PR 改动 ${ins + del} 行（+${ins}/-${del}），超过上限 ${MAX_LINES}。请拆分；确有必要请加 large-pr-approved 标签`);
      }
    } else {
      note(`已带 large-pr-approved：跳过半径检查（${changed.length} 文件 / +${ins}/-${del}）`);
    }
  } catch (e) {
    note(`无法计算 diff（${String(e.message).split("\n")[0]}），跳过半径检查`);
  }
} else {
  note("无 base sha：跳过爆炸半径与新鲜度检查");
}

// ---------- 4. 门禁新鲜度 ----------
// 分支落后 base 太多时，CI 跑的是旧门禁 + 旧依赖，绿了也不能说明问题。
if (base) {
  try {
    const behind = Number(git(["rev-list", "--count", `HEAD..${base}`]));
    const MAX_BEHIND = 25;
    if (behind > MAX_BEHIND && !WAIVE_FRESH) {
      fail(`分支落后 base ${behind} 个提交（上限 ${MAX_BEHIND}）。请先 rebase/merge 最新 base 再跑门禁；`
        + "确有必要请加 stale-base-ok 标签");
    }
  } catch (e) {
    note(`无法计算落后提交数（${String(e.message).split("\n")[0]}）`);
  }
}

// ---------- 5. 凭据 / 外发守卫 ----------
if (pr) {
  const hay = `${pr.title || ""}\n${pr.body || ""}`;
  // 只抓“看起来是真凭据”的形状，不抓示例里的占位符。
  const SECRETS = [
    [/\bsk-[A-Za-z0-9]{20,}/, "OpenAI 风格的 API Key"],
    [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic API Key"],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}/, "GitHub Token"],
    [/\bAKIA[0-9A-Z]{16}\b/, "AWS Access Key"],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, "Slack Token"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "JWT"],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "私钥"],
  ];
  for (const [re, name] of SECRETS) {
    if (re.test(hay)) fail(`PR 正文里疑似贴了 ${name}，请立刻吊销并改用环境变量/Secret`);
  }
  // 外发：让审阅者去外部粘贴站看代码，等于把仓库内容送出去，且不可审计
  const PASTE = /https?:\/\/(pastebin\.com|paste\.ee|gist\.github\.com|hastebin\.com|transfer\.sh|0x0\.st|termbin\.com)\//i;
  if (PASTE.test(hay)) {
    fail("PR 正文指向外部粘贴站。代码与日志请贴进 PR 正文或作为仓库内附件，便于审计与留存");
  }
} else {
  note("无 PR 上下文：跳过凭据/外发检查");
}

// ---------- 6. 版本一致性 ----------
// 改了 versionCode 就必须同步改三处文档 + CHANGELOG 段落，否则发布时二进制与文档对不上。
if (changed.length) {
  const gradleRel = "pi-app/build.gradle.kts";
  if (changed.includes(gradleRel)) {
    const g = fs.readFileSync(path.join(root, gradleRel), "utf8");
    const vc = (g.match(/versionCode\s*=\s*(\d+)/) || [])[1];
    const vn = (g.match(/versionName\s*=\s*"([^"]+)"/) || [])[1];
    if (vc && vn) {
      const need = `versionCode ${vc} / versionName ${vn}`;
      for (const rel of ["SECURITY.md", "AGENTS.md"]) {
        const body = fs.readFileSync(path.join(root, rel), "utf8");
        if (!body.includes(need)) fail(`${rel} 的版本基线没跟着改成「${need}」`);
      }
      const log = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
      if (!log.includes(`## ${vn} — versionCode ${vc}`)) {
        fail(`CHANGELOG.md 缺少「## ${vn} — versionCode ${vc}」段落`);
      }
      if (!changed.includes("CHANGELOG.md")) {
        fail("改了 versionCode 却没改 CHANGELOG.md");
      }
    }
  }
} else {
  note("没有可用的改动清单：跳过版本一致性检查");
}

// ---------- 输出 ----------
for (const n of notes) console.log("  ~ " + n);
if (failures.length) {
  console.error("PR GOVERNANCE FAILED:");
  for (const f of failures) console.error("  - " + f);
  console.error("");
  console.error("豁免标签（仅维护者可加）：large-pr-approved（半径）、stale-base-ok（新鲜度）");
  console.error("标题/正文/凭据三项不可豁免。");
  process.exit(1);
}
console.log(`pr governance OK: ${changed.length} files, conventional title, body substantive, no secrets/外发`);
