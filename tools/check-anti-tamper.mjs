// 防篡改门禁（Anti-Tamper）与核心冻结（Core Freeze）。
//
// 解决的问题：`tools/verify-governance.mjs` 与被测代码在同一棵树里，任何 PR
// 都能顺手把门禁改松、或者把工作流里的 required check 删掉，然后自己的改动
// 就“全绿”通过。AGENTS.md 里写了这条红线，但此前没有任何机器校验。
//
// 机制（两道）：
//   1. 冻结清单 `tools/frozen-manifest.json` 记录每个受保护文件的 SHA-256。
//      受保护文件被改动 = 门禁失败，除非 PR 带 `allow-gate-edit` 标签。
//   2. 核心冻结：`pi-app/src/main/jni/`、`permission-extension.js` 等
//      信任边界文件同样按哈希冻结，需要 `allow-core-edit` 标签放行。
//
// 本地运行时（没有 PR 上下文）只校验清单与文件是否一致，不阻断；
// 在 CI 里（有 GITHUB_EVENT_PATH）才按标签决定是否放行。
//
// 用法：
//   node tools/check-anti-tamper.mjs                  # 校验
//   node tools/check-anti-tamper.mjs --write          # 重写冻结清单（需在 PR 里带标签）
//   node tools/check-anti-tamper.mjs --list           # 列出受保护文件与当前状态
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = "tools/frozen-manifest.json";

const args = process.argv.slice(2);
const WRITE = args.includes("--write");
const LIST = args.includes("--list");

/**
 * 受保护文件分两组，分别对应两个放行标签。
 * 改这里本身也算改门禁（本文件在 gate 组里），所以想扩清单也得带标签。
 */
const GROUPS = {
  gate: {
    label: "allow-gate-edit",
    why: "治理门禁、工作流、CODEOWNERS —— 改这些等于改裁判",
    paths: [
      "tools/verify-governance.mjs",
      "tools/verify-permission-unit.mjs",
      "tools/verify-subagent-unit.mjs",
      "tools/verify-webview-ui.mjs",
      "tools/verify-css-vars.mjs",
      "tools/verify-protocol.mjs",
      "tools/verify-lint.mjs",
      "tools/verify-ask-unit.mjs",
      "tools/verify-pi-runtime.mjs",
      "tools/verify-keyboard-pos.mjs",
      "tools/verify-i18n.mjs",
      "tools/verify-app-ts.mjs",
      "tools/verify-app-ts.test.mjs",
      "tools/erase-types.mjs",
      "tools/build-app.mjs",
      "tools/ts-app/app.ts",
      "tools/ts-app/tsconfig.json",
      "tools/verify-accent-ink.mjs",
      "tools/verify-ask-unit.test.mjs",
      "tools/verify-pi-runtime.test.mjs",
      "tools/verify-keyboard-pos.test.mjs",
      "tools/verify-governance-unit.mjs",
      "tools/verify-governance-unit.test.mjs",
      "tools/governance-engine.mjs",
      "tools/governance-engine.test.mjs",
      "tools/governance-labels.mjs",
      "tools/governance-labels.test.mjs",
      "tools/sync-issue-checklist.mjs",
      "tools/sync-issue-checklist.test.mjs",
      "tools/check-anti-tamper.mjs",
      "tools/frozen-manifest.json",
      "tools/verify-governance.test.mjs",
      "tools/verify-permission-unit.test.mjs",
      "tools/verify-subagent-unit.test.mjs",
      "tools/verify-webview-ui.test.mjs",
      "tools/verify-css-vars.test.mjs",
      "tools/verify-protocol.test.mjs",
      "tools/verify-lint.test.mjs",
      "tools/verify-fermix.mjs",
      "tools/verify-fermix.test.mjs",
      "tools/verify-fmx-abi.mjs",
      "tools/verify-fmx-abi.test.mjs",
      "tools/verify-doc-tavern.mjs",
      "tools/verify-doc-tavern.test.mjs",
      "tools/verify-builtin-skills.mjs",
      "tools/verify-builtin-skills.test.mjs",
      "tools/verify-webfetch-unit.mjs",
      "tools/verify-webfetch-unit.test.mjs",
      "tools/css-vars-baseline.json",
      "eslint.config.mjs",
      "tools/ts/tsconfig.checkjs.json",
      "tools/ts/assets-globals.d.ts",
      "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
      ".github/workflows/ci.yml",
      ".github/workflows/codeql.yml",
      ".github/workflows/scorecard.yml",
      ".github/workflows/pr-governance.yml",
      ".github/workflows/sync-issue-checklist.yml",
      ".github/workflows/sync-agent-labels.yml",
      ".github/workflows/pr-cleanup.yml",
      ".github/workflows/ci-refresh-open-prs.yml",
      ".github/workflows/pr-auto-merge.yml",
      ".github/workflows/release.yml",
      ".github/PULL_REQUEST_TEMPLATE.md",
      "scripts/sync_agent_labels.py",
      "scripts/sync_issue_checklist.py",
      "scripts/pr_governance.py",
      "scripts/pr_cleanup.py",
      "scripts/refresh_open_prs.py",
      "scripts/auto_merge_policy.py",
      "scripts/setup_agent_labels.py",
      // CI 路径路由决定哪些 PR 跳过重型门禁 —— 改它等于改「谁不用被检查」。
      "scripts/ci_router.py",
      ".github/CODEOWNERS",
      ".pi/gate.json",
      ".pi/board.md",
      "AGENTS.md",
      "SECURITY.md",
      "permission-extension.js",
      "pi-app/src/main/assets/pi-permission.js",
    ],
  },
  core: {
    label: "allow-core-edit",
    why: "信任边界实现 —— 权限判定、进程拉起、原生 PTY",
    paths: [
      "pi-app/src/main/java/dev/pidesktop/PiService.kt",
      "pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt",
      // 独立更新会替换 Pi 本体的目录内容；能装什么版本、怎么换目录属于信任边界。
      "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt",
      "pi-app/src/main/jni/pty.c",
      "pi-app/src/main/assets/pi-subagent.js",
      "pi-app/src/main/assets/pi-memory.js",
      "pi-app/src/main/assets/pi-ask.js",
      "pi-app/src/main/assets/pi-governance.js",
      "pi-app/src/main/assets/pi-webfetch.js",
    ],
  },
};

function sha256(rel) {
  try {
    return createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex");
  } catch {
    return null;
  }
}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
  } catch {
    return null;
  }
}

/** 从 GitHub 事件载荷里读 PR 标签。本地没有事件时返回 null（不按标签放行）。 */
function prLabels() {
  const p = process.env.GITHUB_EVENT_PATH;
  if (!p || !fs.existsSync(p)) return null;
  try {
    const ev = JSON.parse(fs.readFileSync(p, "utf8"));
    const labels = (ev.pull_request && ev.pull_request.labels) || [];
    return labels.map((l) => (typeof l === "string" ? l : l.name)).filter(Boolean);
  } catch {
    return null;
  }
}

// 清单不能包含自身的哈希（自引用），它由下面的 base-diff 检查兜住。
const SELF = MANIFEST;

function buildManifest() {
  const out = { version: 1, note: "受保护文件的 SHA-256。改动需带对应标签，由 tools/check-anti-tamper.mjs 校验。", groups: {} };
  for (const [name, g] of Object.entries(GROUPS)) {
    out.groups[name] = { label: g.label, why: g.why, files: {} };
    for (const rel of g.paths) {
      if (rel === SELF) continue;
      const h = sha256(rel);
      if (h) out.groups[name].files[rel] = h;
    }
  }
  return out;
}

const manifest = readManifest();

if (WRITE) {
  // 只在明确要求时重写，并且必须已经带标签（CI 里），避免随手改冻结基线。
  const labels = prLabels();
  const needed = new Set(Object.values(GROUPS).map((g) => g.label));
  if (labels) {
    const missing = [...needed].filter((l) => !labels.includes(l));
    if (missing.length) {
      console.error(`拒绝重写冻结清单：本 PR 缺少标签 ${missing.join("、")}。`);
      process.exit(1);
    }
  }
  const next = buildManifest();
  fs.writeFileSync(path.join(root, MANIFEST), JSON.stringify(next, null, 2) + "\n");
  const n = Object.values(next.groups).reduce((a, g) => a + Object.keys(g.files).length, 0);
  console.log(`冻结清单已重写：${n} 个文件。`);
  process.exit(0);
}

if (!manifest) {
  console.error(`ANTI-TAMPER FAILED: 缺少 ${MANIFEST}。首次建立请运行 node tools/check-anti-tamper.mjs --write`);
  process.exit(1);
}

const labels = prLabels();
const failures = [];
const notes = [];

// ---- 第一道：相对 base 分支的 diff ----
// 这是真正拦得住的那道。哈希清单有个死角：攻击者可以同时改文件**和**清单，
// 两边自洽就通过了。所以只要在 PR 上下文里，就直接问 git「这个 PR 动了哪些文件」，
// 受保护路径出现在 diff 里就必须有标签，与清单内容无关。
function baseSha() {
  const p = process.env.GITHUB_EVENT_PATH;
  if (p && fs.existsSync(p)) {
    try {
      const ev = JSON.parse(fs.readFileSync(p, "utf8"));
      const b = ev.pull_request && ev.pull_request.base && ev.pull_request.base.sha;
      if (b) return b;
    } catch { /* 落到下面的环境变量 */ }
  }
  return process.env.GITHUB_BASE_SHA || process.env.BASE_SHA || "";
}

let diffChecked = false;
if (labels) {
  const base = baseSha();
  if (base) {
    let changed = [];
    try {
      changed = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], {
        cwd: root, encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      }).split("\n").filter(Boolean);
      diffChecked = true;
    } catch (e) {
      notes.push(`无法对比 base（${String(e.message).split("\n")[0]}），只做哈希校验`);
    }
    if (diffChecked) {
      for (const g of Object.values(GROUPS)) {
        const allowed = labels.includes(g.label);
        for (const rel of g.paths) {
          if (!changed.includes(rel)) continue;
          if (rel === SELF) continue; // 清单自身由下面的“改了清单要标签”规则处理
          if (allowed) { notes.push(`${rel} 相对 base 有改动，本 PR 带 ${g.label} 标签，放行`); continue; }
          failures.push(`${rel} 相对 base 被修改（${g.why}），需要标签 "${g.label}"`);
        }
      }
      // 清单本身被改也要标签 —— 否则“同时改文件和清单”这条路是敞开的
      if (changed.includes(SELF) && !labels.includes("allow-gate-edit")) {
        failures.push(`${SELF} 被修改（冻结基线），需要标签 "allow-gate-edit"`);
      }
    }
  } else {
    notes.push("PR 上下文里拿不到 base sha，跳过 diff 校验（哈希校验仍然生效）");
  }
}

for (const [name, g] of Object.entries(GROUPS)) {
  const rec = manifest.groups && manifest.groups[name];
  if (!rec) {
    failures.push(`冻结清单里缺少分组 "${name}"（${MANIFEST} 被删过？）`);
    continue;
  }
  const allowed = labels ? labels.includes(g.label) : null;
  for (const rel of g.paths) {
    if (rel === SELF) continue; // 自引用：由 diff 校验处理
    const want = rec.files[rel];
    const have = sha256(rel);
    if (LIST) {
      const st = !want ? "新增未冻结" : !have ? "文件缺失" : want === have ? "未改动" : "已改动";
      console.log(`[${name}] ${st.padEnd(6)} ${rel}`);
      continue;
    }
    if (!want) {
      // 文件还不存在 = 尚未创建，不算篡改；存在却没登记才是漏登记。
      if (!have) { notes.push(`${rel} 尚未创建（受保护清单里已列出，创建后需重写冻结清单）`); continue; }
      failures.push(`${rel} 在 ${g.why} 的保护范围内，但冻结清单里没有它的哈希（漏登记）`);
      continue;
    }
    if (!have) {
      failures.push(`${rel} 是受保护文件，但文件不存在（被删了？）`);
      continue;
    }
    if (want === have) continue;
    if (allowed === true) {
      notes.push(`${rel} 已被修改，本 PR 带 ${g.label} 标签，放行`);
      continue;
    }
    failures.push(
      `${rel} 被修改（${g.why}）。这是受保护文件，需要维护者加 "${g.label}" 标签才放行`
        + (allowed === false ? "" : "（本地无 PR 上下文，视为未授权）"),
    );
  }
  // 清单里多出来的文件（受保护清单缩了）不算错，但提示一下
  for (const rel of Object.keys(rec.files)) {
    if (!g.paths.includes(rel)) notes.push(`冻结清单里的 ${rel} 已不在 ${name} 组保护范围（清单可重写清理）`);
  }
}

if (LIST) process.exit(0);

// 最常见的踩坑不是恶意篡改，而是「改了门禁却忘了重写清单」：PR 上有标签所以
// 哈希不符被放行，合进 main 后没有标签就红（实测过一次：PR 全绿、main 变红）。
// 所以这一条**不管门禁最终过没过都要报**——带标签放行时它才是唯一的提醒。
const stale = [];
if (labels) {
  for (const [name, g] of Object.entries(GROUPS)) {
    const rec = manifest.groups && manifest.groups[name];
    if (!rec) continue;
    if (!labels.includes(g.label)) continue;
    for (const rel of g.paths) {
      if (rel === SELF) continue;
      const want = rec.files[rel], have = sha256(rel);
      if (want && have && want !== have) stale.push(rel);
    }
  }
}
if (stale.length) {
  console.log(`  ! 冻结清单没有跟上（本 PR 带标签放行了，合进 main 后会失败）：`);
  for (const rel of stale) console.log(`  !   ${rel}`);
  console.log(`  ! 请运行 node tools/check-anti-tamper.mjs --write 重写清单并提交。`);
}

for (const n of notes) console.log("  ~ " + n);
if (failures.length) {
  console.error("ANTI-TAMPER FAILED:");
  for (const f of failures) console.error("  - " + f);
  console.error("");
  console.error("如果你确实要改这些文件（例如升级门禁、修安全缺陷），请维护者在 PR 上加对应标签：");
  for (const [name, g] of Object.entries(GROUPS)) console.error(`  ${g.label.padEnd(18)} → ${name} 组（${g.why}）`);
  process.exit(1);
}
console.log(`anti-tamper gate OK: ${Object.values(GROUPS).reduce((a, g) => a + g.paths.length, 0)} 个受保护文件未越权改动`);
