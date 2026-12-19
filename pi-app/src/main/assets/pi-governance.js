/**
 * Pi Desktop — local-first governance workflow extension.
 *
 * Default `PI_GOVERNANCE_MODE=local`: no GitHub, no `gh`, no network.
 * `.pi/board.md` is the task source of truth, `.pi/gate.json` declares the
 * deterministic gates. This extension injects a short work contract into the
 * system prompt and enforces a Stop-equivalent check at `agent_before_settle`
 * (Pi's final actionable boundary). Continuations are bounded by `loop_limit`.
 *
 * Two rules keep this extension from ever getting in the user's way:
 *   1. It is OPT-IN per project: no `.pi/board.md` and no `.pi/gate.json`
 *      means no prompt injection, no stop blocking, no status line.
 *   2. It is FAIL-SAFE: every handler body is wrapped in try/catch. A broken
 *      governance setup must never turn into "扩展出错" in the chat.
 *
 * It also adds a hard guard (PreToolUse equivalent) that blocks destructive
 * shell commands and edits to governance/frozen files unless the project
 * explicitly authorizes them.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const BOARD_FILE = ".pi/board.md";
const GATE_FILE = ".pi/gate.json";
const REVIEW_DIR = ".pi/reviews";

function normTool(name) {
  return String(name || "").toLowerCase();
}

function readFileSafe(file) {
  // 单元门禁可以注入 __piGovernanceReadFile，真机走真实文件系统。
  if (typeof globalThis.__piGovernanceReadFile === "function") {
    try { return String(globalThis.__piGovernanceReadFile(file) ?? ""); } catch { return ""; }
  }
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(readFileSafe(file));
  } catch {
    return fallback;
  }
}

function existsFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function existsDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Governance only applies where the project opted in. */
export function governanceRoots(cwd) {
  const root = cwd || process.cwd();
  return {
    root,
    boardPath: path.join(root, BOARD_FILE),
    gatePath: path.join(root, GATE_FILE),
    hasBoard: existsFile(path.join(root, BOARD_FILE)),
    hasGate: existsFile(path.join(root, GATE_FILE)),
  };
}

/** A project counts as "the governance repo" only when it really is one. */
export function isGovernanceRepo(cwd) {
  const root = cwd || process.cwd();
  return existsFile(path.join(root, "tools", "frozen-manifest.json"))
    || (existsFile(path.join(root, "AGENTS.md")) && existsDir(path.join(root, ".github", "workflows")));
}

// ---------------------------------------------------------------- board ---

const TAG_RE = /\[([a-z]+:[a-z0-9-]+|claimed)\]/gi;

export function parseBoard(md) {
  const lines = String(md || "").split(/\r?\n/);
  const tasks = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const top = line.match(/^- \[([ xX])\]\s+(.*)$/);
    if (top) {
      const body = top[2];
      const tags = { humanArch: false, agentReady: false, lanes: [], track: "", claimed: false };
      let m;
      TAG_RE.lastIndex = 0;
      while ((m = TAG_RE.exec(body)) !== null) {
        const t = m[1].toLowerCase();
        if (t === "human:arch") tags.humanArch = true;
        else if (t === "agent:ready") tags.agentReady = true;
        else if (t === "claimed") tags.claimed = true;
        else if (t.startsWith("lane:")) {
          const n = Number(t.slice(5));
          if (n >= 1 && n <= 3) tags.lanes.push(n);
        } else if (t.startsWith("track:")) tags.track = t.slice(6);
      }
      current = {
        id: `task-${tasks.length + 1}`,
        index: tasks.length,
        line: i + 1,
        done: top[1].toLowerCase() === "x",
        title: body.replace(TAG_RE, "").trim(),
        tags,
        raw: line,
        items: [],
      };
      tasks.push(current);
      continue;
    }
    const sub = line.match(/^\s{2,}- \[([ xX])\]\s+(.*)$/);
    if (sub && current) {
      current.items.push({ line: i + 1, done: sub[1].toLowerCase() === "x", text: sub[2].trim() });
      continue;
    }
    if (line.trim() && !/^\s/.test(line)) current = null;
  }
  return tasks;
}

export function unfinishedItems(task) {
  if (!task) return [];
  if (task.items.length) return task.items.filter((it) => !it.done).map((it) => ({ ...it, implicit: false }));
  if (task.done) return [];
  return [{ line: task.line, done: false, text: task.title, implicit: true }];
}

export function selectClaimedTask(tasks, env) {
  const e = env || {};
  const want = String(e.PI_GOVERNANCE_TASK || e.PI_GOVERNANCE_TASK_ID || "").trim();
  if (want) {
    const hit = tasks.find((t) => t.id === want || String(t.index + 1) === want || t.title === want);
    if (hit) return hit;
  }
  return tasks.find((t) => t.tags.claimed) || null;
}

// ----------------------------------------------------------------- gate ---

export function loadGateConfig(cwd) {
  const root = cwd || process.cwd();
  const base = {
    loop_limit: 3,
    board: BOARD_FILE,
    gate_commands: [],
    require_clean_git: true,
    require_pushed_in_github: true,
    auto_stash: null,
    source: "default",
  };
  const raw = readJsonSafe(path.join(root, GATE_FILE), null);
  if (raw && typeof raw === "object") {
    return {
      ...base,
      ...raw,
      gate_commands: Array.isArray(raw.gate_commands)
        ? raw.gate_commands.filter((x) => typeof x === "string")
        : base.gate_commands,
      source: GATE_FILE,
    };
  }
  const agents = readFileSafe(path.join(root, "AGENTS.md"));
  if (agents) {
    const cmds = [...agents.matchAll(/^\s*node\s+(tools\/[A-Za-z0-9._-]+\.mjs)/gm)].map((m) => `node ${m[1]}`);
    if (cmds.length) return { ...base, gate_commands: [...new Set(cmds)], source: "AGENTS.md" };
  }
  return base;
}

/** Locate tools/governance-engine.mjs: project copy first, then the shipped one. */
function enginePath(cwd) {
  const candidates = [
    path.join(cwd || process.cwd(), "tools", "governance-engine.mjs"),
    path.join(process.env.HOME || "", "tools", "governance-engine.mjs"),
  ];
  for (const c of candidates) if (existsFile(c)) return c;
  return "";
}

/** One deterministic gate command, run through the local engine CLI. */
export function runGateCommand(cwd, command, opts) {
  // 单元门禁注入的假执行器（真机没有这个全局）。
  if (typeof globalThis.__piGovernanceRunGate === "function") {
    try {
      const r = globalThis.__piGovernanceRunGate("run-gate", { command, cwd });
      return (r && typeof r === "object") ? r : { ok: true, command };
    } catch (e) {
      return { ok: false, command, code: 1, summary: String(e && e.message ? e.message : e) };
    }
  }
  const script = enginePath(cwd);
  if (!script) {
    // No engine on this device: the Stop gate stays advisory instead of
    // blocking on a check we cannot actually run.
    return { ok: true, skipped: true, command };
  }
  let status = 1, out = "";
  try {
    const r = spawnSync(process.execPath, [script, "run-gate", `--cmd=${command}`], {
      cwd: cwd || process.cwd(),
      encoding: "utf8",
      timeout: (opts && opts.timeoutMs) || 150000,
    });
    status = r.status == null ? 1 : r.status;
    out = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
  } catch (e) {
    out = String(e && e.message ? e.message : e);
  }
  if (status === 0) return { ok: true, command };
  let parsed = null;
  try { parsed = JSON.parse(out.split("\n").filter(Boolean).pop() || "null"); } catch { parsed = null; }
  return {
    ok: false,
    command,
    code: (parsed && parsed.code) || status,
    summary: (parsed && parsed.summary) || out.slice(-500) || "(无输出)",
  };
}

export function runGateCommands(commands, cwd, opts) {
  const failures = [];
  for (const command of commands || []) {
    const r = runGateCommand(cwd, command, opts);
    if (r.ok) continue;
    failures.push({ command, code: r.code, summary: r.summary });
  }
  return failures;
}

export function gitState(cwd) {
  const run = (args) => {
    try {
      const r = spawnSync("git", args, {
        cwd: cwd || process.cwd(),
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      });
      return { status: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
    } catch {
      return { status: 1, stdout: "", stderr: "" };
    }
  };
  const inside = run(["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || !/true/.test(inside.stdout)) {
    return { isGit: false, dirty: false, dirtyFiles: [], unpushed: 0, hasUpstream: false };
  }
  const statusR = run(["status", "--porcelain"]);
  const dirtyFiles = String(statusR.stdout || "").split(/\r?\n/).filter(Boolean);
  const upR = run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const hasUpstream = upR.status === 0 && !!String(upR.stdout).trim();
  let unpushed = 0;
  if (hasUpstream) {
    const cnt = run(["rev-list", "--count", "@{u}..HEAD"]);
    unpushed = cnt.status === 0 ? Number(String(cnt.stdout).trim()) || 0 : 0;
  }
  return { isGit: true, dirty: dirtyFiles.length > 0, dirtyFiles, unpushed, hasUpstream };
}

/** The Stop-equivalent check. Returns what is missing, if anything. */
export function evaluateStop(opts) {
  const o = opts || {};
  const cwd = o.cwd || process.cwd();
  const mode = String(o.mode || "local").toLowerCase();
  const env = o.env || process.env;
  const roots = governanceRoots(cwd);
  const needs = [];
  let boardFeedback = "";
  let gateFailures = [];
  let gitFeedback = "";

  if (roots.hasBoard) {
    const tasks = parseBoard(readFileSafe(roots.boardPath));
    const task = selectClaimedTask(tasks, env);
    const pending = unfinishedItems(task);
    if (task && pending.length) {
      boardFeedback = `认领任务「${task.title}」还有 ${pending.length} 条待办未完成：${pending[0].text}`;
      needs.push(boardFeedback);
    }
  }

  const config = roots.hasGate ? loadGateConfig(cwd) : null;
  if (config && config.gate_commands.length) {
    gateFailures = runGateCommands(config.gate_commands, cwd);
    for (const f of gateFailures) {
      needs.push(`门禁失败（exit ${f.code}）：${f.command}\n${f.summary}`);
    }
  }

  if (config) {
    const git = gitState(cwd);
    if (git.isGit && config.require_clean_git !== false && git.dirty) {
      gitFeedback = `工作区有 ${git.dirtyFiles.length} 个未提交改动，请先 commit`;
      needs.push(gitFeedback);
    }
    if (git.isGit && mode === "github" && config.require_pushed_in_github !== false) {
      if (!git.hasUpstream) {
        gitFeedback = "当前分支没有上游远程，github 模式下请先 push";
        needs.push(gitFeedback);
      } else if (git.unpushed > 0) {
        gitFeedback = `还有 ${git.unpushed} 个提交未推送到远程，请先 git push`;
        needs.push(gitFeedback);
      }
    }
  }
  return { needs, boardFeedback, gateFailures, gitFeedback, active: roots.hasBoard || !!config };
}

// ------------------------------------------------------------ hard guard ---

export function dangerOf(name, input, env) {
  const tool = normTool(name);
  const obj = input && typeof input === "object" ? input : {};
  if (tool !== "bash" && tool !== "shell") return "";
  const text = [obj.command, obj.cmd, obj.script].filter((x) => typeof x === "string").join("\n");
  if (!text) return "";
  const e = env || process.env;
  const mode = String(e.PI_GOVERNANCE_MODE || "").toLowerCase();
  for (const raw of text.split(/\r?\n|&&|\|\||;/)) {
    const c = raw.trim().replace(/^sudo\s+/, "");
    if (/^rm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~\/?|\$HOME(?:\/|\s|$))/i.test(c)) {
      return "禁止 rm -rf 根目录或主目录";
    }
    if (/^git\s+reset\s+--hard(\s|$)/i.test(c)) return "禁止 git reset --hard（用 git restore 指定文件）";
    if (/^git\s+push(\s+[^\s]+)*\s+--force(-with-lease)?(\s|$)/i.test(c)
      || /^git\s+push\s+--force(-with-lease)?/i.test(c)) return "禁止 git push --force";
    if (/^git\s+push\b[^\n]*\b(origin\s+)?(main|master)\b/i.test(c)
      || /^git\s+push\b[^\n]*HEAD\s*:\s*(refs\/heads\/)?(main|master)\b/i.test(c)) {
      return "禁止直接推送 main/master，请先走 PR";
    }
    if (mode === "github" && /^gh\s+pr\s+merge(\s|$)/i.test(c)) {
      return "github 模式下禁止 Agent 无人值守 gh pr merge";
    }
  }
  return "";
}

const PROTECTED = [
  /^AGENTS\.md$/,
  /^SECURITY\.md$/,
  /^eslint\.config\.mjs$/,
  /^permission-extension\.js$/,
  /^tools\/frozen-manifest\.json$/,
  /^tools\/.*\.(mjs|test\.mjs)$/,
  /^\.github\/workflows\//,
  /^\.github\/CODEOWNERS$/,
  /^\.husky\//,
  /^\.claude\/settings(\.local)?\.json$/,
  /^pi-app\/src\/main\/assets\/pi-(permission|governance)\.js$/,
];

export function protectedPathHit(name, input, cwd) {
  const tool = normTool(name);
  if (!(tool === "edit" || tool === "write" || tool === "bash")) return "";
  // Only the governance repo protects its own gates; a random project that
  // happens to have a tools/ directory is not blocked.
  if (!isGovernanceRepo(cwd)) return "";
  const obj = input && typeof input === "object" ? input : {};
  const candidates = [obj.path, obj.file_path, obj.filePath, obj.file];
  if (tool === "bash") {
    const c = String(obj.command || obj.cmd || "");
    for (const m of c.matchAll(/(?:>>{0,1}|tee|rm|mv|cp|sed\s+-i|perl\s+-pi)\s+([^\s;&|>]+)/g)) {
      candidates.push(m[1].replace(/^["']|["']$/g, ""));
    }
  }
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const p = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    for (const re of PROTECTED) {
      if (re.test(p)) return p;
    }
  }
  return "";
}

export function evaluateSettle(opts) {
  const o = opts || {};
  const limit = Math.max(1, Number(o.loop_limit || 3));
  const count = Number(o.count || 0);
  const needs = Array.isArray(o.needs) ? o.needs.filter(Boolean) : [];
  // 兼容逐字段的形式（引擎与旧调用方都会这么传）。
  if (o.boardFeedback) needs.push(String(o.boardFeedback));
  for (const f of Array.isArray(o.gateFailures) ? o.gateFailures : []) {
    needs.push(String(f && f.message ? f.message : f));
  }
  if (o.gitFeedback) needs.push(String(o.gitFeedback));
  if (!needs.length) return { continue: false, feedback: "", exhausted: false };
  if (count >= limit) {
    return {
      continue: false,
      exhausted: true,
      feedback: `治理收工门禁已达 loop_limit=${limit}，停止自动续轮，请人工处理：\n${needs.join("\n\n")}`,
    };
  }
  return {
    continue: true,
    exhausted: false,
    feedback: `治理收工门禁未通过（第 ${count + 1}/${limit} 轮）：\n${needs.join("\n\n")}\n\n请逐条完成后再结束。`,
  };
}

// -------------------------------------------------------------- archive ---

export function archiveReview(cwd, review) {
  const r = review || {};
  const dir = path.join(cwd || process.cwd(), REVIEW_DIR);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
    const slug = String(r.title || "review").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "review";
    const file = path.join(dir, `${stamp}-${slug}.md`);
    const body = [
      "# Doc Tavern 评审归档",
      "",
      `- 标题：${r.title || ""}`,
      `- 结论：${r.verdict || ""}`,
      `- 模式：${r.mode || "local"}`,
      "",
      "## 发现",
      ...(Array.isArray(r.findings) && r.findings.length ? r.findings.map((x) => `- ${x}`) : ["- 无"]),
      "",
      "## 熵减清单",
      ...(Array.isArray(r.entropy) && r.entropy.length ? r.entropy.map((x) => `- [ ] ${x}`) : ["- 无"]),
      "",
      "> 只读归档；代码正确性由确定性 CI 门禁判定，Doc Tavern 只评审文档与结构可读性。",
      "",
    ].join("\n");
    fs.writeFileSync(file, body, "utf8");
    try {
      fs.appendFileSync(path.join(dir, "audit.jsonl"), JSON.stringify({
        at: now.toISOString(), title: r.title || "", verdict: r.verdict || "", mode: r.mode || "local",
      }) + "\n", "utf8");
    } catch { /* audit is best-effort */ }
    return { path: file };
  } catch {
    return null;
  }
}

// --------------------------------------------------------------- plugin ---

export default function register(pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;
  if (String(process.env.PI_GOVERNANCE_MODE || "").toLowerCase() === "off") return;

  let loopCount = 0;

  pi.on("before_agent_start", async (event, ctx) => {
    try {
      const cwd = String((ctx && ctx.cwd) || process.cwd());
      const roots = governanceRoots(cwd);
      // Opt-in only: a project without a board says nothing about governance.
      if (!roots.hasBoard && !roots.hasGate) return;
      const mode = String(process.env.PI_GOVERNANCE_MODE
        || (roots.hasGate ? (loadGateConfig(cwd).mode || "local") : "local")).toLowerCase();
      const tasks = roots.hasBoard ? parseBoard(readFileSafe(roots.boardPath)) : [];
      const task = selectClaimedTask(tasks, process.env);
      const pending = unfinishedItems(task);
      const state = task
        ? `认领任务：${task.title}（剩余 ${pending.length} 条待办）${pending.length ? "；下一条：" + pending[0].text : ""}`
        : (tasks.filter((t) => t.tags.agentReady && !t.tags.humanArch && !t.done).length
          ? "看板里有 agent:ready 任务可认领，但当前没有认领任务"
          : "看板里没有待认领的 agent:ready 任务");
      const note = [
        "【本地治理工作流】",
        `模式：${mode}；任务事实源：${mode === "local" ? ".pi/board.md" : ".pi/board.md（github 镜像）"}`,
        state,
        "结束前必须完成认领任务的全部 - [ ] 待办，并跑过 .pi/gate.json / AGENTS.md 声明的门禁；不得改门禁本身来放行。",
        "human:architecture / agent:ready 分权；并发使用 lane:1..3 与 .pi/locks 隔离；docs-tests 轨道不得触碰 pi-app 核心源码。",
        "评审/审计类任务按酒馆 v5.0：先跑 Stage 0 确定性探针，再让每个激活角色在独立子代理里盲审，最后冷仲裁单选一个方向给二元 Pass/Fail（详见内置技能 tavern-review）。",
      ].join("\n");
      return { systemPrompt: String((event && event.systemPrompt) || "") + "\n\n" + note };
    } catch {
      // 治理配置坏了也不能让整轮对话失败。
      return;
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    try {
      const name = event && event.toolName;
      const input = (event && event.input) || {};
      const cwd = String((ctx && ctx.cwd) || process.cwd());
      const danger = dangerOf(name, input, process.env);
      if (danger) return { block: true, reason: danger };
      const hit = protectedPathHit(name, input, cwd);
      if (hit) {
        const auth = String(process.env.PI_GOVERNANCE_ALLOW_GATE_EDIT || "").toLowerCase();
        if (auth !== "1") {
          return {
            block: true,
            reason: `治理/冻结文件 ${hit} 需要显式授权（PI_GOVERNANCE_ALLOW_GATE_EDIT=1），禁止靠改门禁放行`,
          };
        }
      }
    } catch {
      // 护栏自身出错时必须放行而不是卡住用户：fail-open 只发生在「护栏自己坏了」，
      // 凭据与破坏命令的拦截仍在 permission-extension.js 里（fail-closed）。
    }
    return;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    try {
      const cwd = String((ctx && ctx.cwd) || process.cwd());
      const roots = governanceRoots(cwd);
      if (!roots.hasBoard && !roots.hasGate) return;
      const config = roots.hasGate ? loadGateConfig(cwd) : { loop_limit: 3 };
      const mode = String(process.env.PI_GOVERNANCE_MODE || config.mode || "local").toLowerCase();
      const stop = evaluateStop({ cwd, mode, env: process.env });
      if (!stop.needs.length) return;
      loopCount++;
      const decision = evaluateSettle({ loop_limit: config.loop_limit || 3, count: loopCount, needs: stop.needs });
      if (!decision.continue) {
        archiveReview(cwd, {
          title: "收工门禁循环上限",
          verdict: "blocked",
          mode,
          findings: stop.needs,
          entropy: [],
        });
        if (ctx && ctx.ui && ctx.ui.notify) ctx.ui.notify("治理收工门禁已达上限", "warning");
        return;
      }
      const entries = Array.isArray(event.entries) ? event.entries.slice() : [];
      entries.push({
        type: "custom_message",
        customType: "governance-stop-hook",
        content: decision.feedback,
        display: true,
      });
      archiveReview(cwd, {
        title: "收工门禁审计",
        verdict: "needs-work",
        mode,
        findings: stop.needs,
        entropy: [],
      });
      return { entries, continue: true };
    } catch {
      // 同上：治理检查出错不阻断收工。
      return;
    }
  });
}
