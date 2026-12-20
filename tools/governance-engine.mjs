#!/usr/bin/env node
// Platform-neutral local governance workflow engine.
//
// Used both by the Pi extension (pi-governance.js) and by the CLI below.
// Only Node built-ins: must run offline, without `gh`, without Android.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const BOARD_FILE = ".pi/board.md";
export const GATE_FILE = ".pi/gate.json";
export const REVIEW_DIR = ".pi/reviews";
export const LOCK_DIR = ".pi/locks";
export const WORKTREE_DIR = ".pi/worktrees";
export const MAX_LANES = 3;

export function resolveMode(env = {}, probe = {}) {
  const want = String(env.PI_GOVERNANCE_MODE || "local").trim().toLowerCase();
  if (want === "local" || want === "github") return want;
  if (want !== "auto") return "local";
  const origin = String(probe.originUrl || "");
  const githubOrigin = /(?:^|[@/:])github\.com[:/]/i.test(origin) || /github/i.test(origin);
  if (githubOrigin && (probe.hasGh || probe.hasToken)) return "github";
  return "local";
}

function readOriginUrl(cwd) {
  try {
    const cfg = fs.readFileSync(path.join(cwd, ".git", "config"), "utf8");
    const m = cfg.match(/\[remote "origin"\][\s\S]*?\n\s*url\s*=\s*([^\n]+)/);
    return m ? m[1].trim() : "";
  } catch { return ""; }
}

function commandOnPath(name, envPath) {
  for (const dir of String(envPath || "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch { /* keep looking */ }
  }
  return false;
}

export function detectMode(cwd = process.cwd(), env = process.env) {
  const originUrl = readOriginUrl(cwd);
  const hasGh = commandOnPath("gh", env.PATH);
  const home = env.HOME || "";
  const hasToken = !!(env.GH_TOKEN || env.GITHUB_TOKEN)
    || (home && fs.existsSync(path.join(home, ".config", "gh", "hosts.yml")));
  return resolveMode(env, { originUrl, hasGh, hasToken });
}

const TAG_RE = /\[([a-z]+:[a-z0-9-]+|claimed)\]/gi;

export function parseBoard(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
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
          if (n >= 1 && n <= MAX_LANES) tags.lanes.push(n);
        } else if (t.startsWith("track:")) tags.track = t.slice(6);
      }
      const title = body.replace(TAG_RE, "").trim();
      current = {
        id: `task-${tasks.length + 1}`,
        index: tasks.length,
        line: i + 1,
        done: top[1].toLowerCase() === "x",
        title,
        tags,
        raw: line,
        items: [],
      };
      tasks.push(current);
      continue;
    }
    const sub = line.match(/^\s{2,}- \[([ xX])\]\s+(.*)$/);
    if (sub && current) {
      current.items.push({
        line: i + 1,
        done: sub[1].toLowerCase() === "x",
        text: sub[2].trim(),
        raw: line,
      });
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

export function nextTodo(task) {
  const list = unfinishedItems(task);
  return list.length ? list[0].text : "";
}

export function selectClaimedTask(tasks, env = {}) {
  const want = String(env.PI_GOVERNANCE_TASK || env.PI_GOVERNANCE_TASK_ID || "").trim();
  if (want) {
    const hit = tasks.find((t) => t.id === want || String(t.index + 1) === want || t.title === want);
    if (hit) return hit;
  }
  return tasks.find((t) => t.tags.claimed) || null;
}

export function claimTask(markdown, query, opts = {}) {
  const tasks = parseBoard(markdown);
  const hit = tasks.find((t) => t.id === query || String(t.index + 1) === query || t.title === query);
  if (!hit) return { ok: false, reason: `找不到任务: ${query}`, markdown };
  if (hit.tags.humanArch && !opts.force) {
    return { ok: false, reason: "human:arch 任务归人类，Agent 不能自动认领", markdown };
  }
  if (!hit.tags.agentReady && !opts.force) {
    return { ok: false, reason: "任务缺少 [agent:ready]，规格尚未锁死", markdown };
  }
  const lines = String(markdown).split(/\r?\n/);
  let changed = false;
  for (const t of tasks) {
    const i = t.line - 1;
    if (t.id === hit.id) {
      if (!t.tags.claimed) {
        lines[i] = lines[i].replace(/^- \[([ xX])\]\s+/, (all) => all + "[claimed] ");
        changed = true;
      }
    } else if (/\[claimed\]/i.test(lines[i])) {
      lines[i] = lines[i].replace(/\[claimed\]\s*/i, "");
      changed = true;
    }
  }
  return { ok: true, changed, markdown: lines.join("\n"), task: hit };
}

export function toggleBoardItem(markdown, opts = {}) {
  const tasks = parseBoard(markdown);
  const task = opts.task != null ? tasks.find((t) => t.id === opts.task || String(t.index + 1) === opts.task)
    : tasks.find((t) => t.tags.claimed);
  if (!task) return { ok: false, markdown, reason: "没有找到任务" };
  const lines = String(markdown).split(/\r?\n/);
  const done = opts.done !== false;
  if (task.items.length && opts.text) {
    const it = task.items.find((x) => x.text.includes(opts.text));
    if (!it) return { ok: false, markdown, reason: `找不到待办: ${opts.text}` };
    lines[it.line - 1] = lines[it.line - 1].replace(/- \[[ xX]\]/, `- [${done ? "x" : " "}]`);
    return { ok: true, markdown: lines.join("\n") };
  }
  if (!task.items.length) {
    lines[task.line - 1] = lines[task.line - 1].replace(/- \[[ xX]\]/, `- [${done ? "x" : " "}]`);
    return { ok: true, markdown: lines.join("\n") };
  }
  const first = task.items.find((x) => !x.done) || task.items[0];
  lines[first.line - 1] = lines[first.line - 1].replace(/- \[[ xX]\]/, `- [${done ? "x" : " "}]`);
  return { ok: true, markdown: lines.join("\n") };
}

export function loadGateConfig(cwd = process.cwd()) {
  const base = {
    loop_limit: 3,
    board: BOARD_FILE,
    gate_commands: [],
    require_clean_git: true,
    require_pushed_in_github: true,
    auto_stash: null,
    source: "default",
  };
  try {
    const raw = fs.readFileSync(path.join(cwd, GATE_FILE), "utf8");
    const obj = JSON.parse(raw);
    if (obj && typeof obj === "object") {
      return {
        ...base,
        ...obj,
        gate_commands: Array.isArray(obj.gate_commands) ? obj.gate_commands.filter((x) => typeof x === "string") : base.gate_commands,
        source: GATE_FILE,
      };
    }
  } catch { /* fall through to AGENTS.md */ }
  try {
    const agents = fs.readFileSync(path.join(cwd, "AGENTS.md"), "utf8");
    const cmds = [...agents.matchAll(/^\s*node\s+(tools\/[A-Za-z0-9._-]+\.mjs)/gm)]
      .map((m) => `node ${m[1]}`);
    if (cmds.length) {
      return { ...base, gate_commands: [...new Set(cmds)], source: "AGENTS.md" };
    }
  } catch { /* no AGENTS.md either */ }
  return base;
}

function defaultRunner(cmd, opts) {
  const r = spawnSync(cmd, {
    cwd: opts.cwd,
    shell: true,
    encoding: "utf8",
    timeout: opts.timeoutMs || 120000,
    env: { ...process.env, ...(opts.env || {}) },
  });
  return { status: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

export function runGateCommands(commands, opts = {}) {
  const runner = opts.runner || defaultRunner;
  const failures = [];
  for (const command of commands || []) {
    let r;
    try {
      r = runner(command, { cwd: opts.cwd, timeoutMs: opts.timeoutMs, env: opts.env });
    } catch (e) {
      r = { status: 1, stdout: "", stderr: String(e && e.message ? e.message : e) };
    }
    if (!r || r.status === 0) continue;
    const out = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
    failures.push({
      command,
      code: r.status == null ? 1 : r.status,
      summary: out.slice(-500) || "(无输出)",
    });
  }
  return failures;
}

function defaultGitRunner(args, cwd) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  return { status: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

export function gitInfo(cwd, runner = defaultGitRunner) {
  const inside = runner(["rev-parse", "--is-inside-work-tree"], cwd);
  if (!inside || inside.status !== 0 || !/true/.test(inside.stdout)) {
    return { isGit: false, dirty: false, dirtyFiles: [], unpushed: 0, hasUpstream: false, branch: "" };
  }
  const branchR = runner(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  const statusR = runner(["status", "--porcelain"], cwd);
  const dirtyFiles = String(statusR.stdout || "").split(/\r?\n/).filter(Boolean);
  const upR = runner(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], cwd);
  let hasUpstream = !!(upR && upR.status === 0 && String(upR.stdout).trim());
  let unpushed = 0;
  if (hasUpstream) {
    const cnt = runner(["rev-list", "--count", "@{u}..HEAD"], cwd);
    unpushed = cnt && cnt.status === 0 ? Number(String(cnt.stdout).trim()) || 0 : 0;
  }
  return {
    isGit: true,
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
    unpushed,
    hasUpstream,
    branch: String((branchR && branchR.stdout) || "").trim(),
  };
}

export function evaluateStop(opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const mode = opts.mode || "local";
  const config = opts.config || loadGateConfig(cwd);
  const env = opts.env || process.env;
  const boardRel = config.board || BOARD_FILE;
  const boardPath = path.isAbsolute(boardRel) ? boardRel : path.join(cwd, boardRel);
  const reasons = [];
  let boardText = "";
  try { boardText = fs.readFileSync(boardPath, "utf8"); } catch { boardText = ""; }
  if (boardText) {
    const task = selectClaimedTask(parseBoard(boardText), env);
    const pending = unfinishedItems(task);
    if (task && pending.length) {
      reasons.push({
        kind: "board",
        message: `认领任务「${task.title}」还有 ${pending.length} 条待办未完成：${pending[0].text}`,
        nextTodo: pending[0].text,
        remaining: pending.length,
      });
    }
  }
  const gateFailures = runGateCommands(config.gate_commands || [], {
    cwd, runner: opts.runner, timeoutMs: config.gate_timeout_ms, env: opts.env,
  });
  for (const f of gateFailures) {
    reasons.push({
      kind: "gate",
      code: f.code,
      command: f.command,
      message: `门禁失败（exit ${f.code}）：${f.command}\n${f.summary}`,
    });
  }
  const git = opts.git || gitInfo(cwd, opts.gitRunner);
  if (git.isGit && config.require_clean_git !== false && git.dirty) {
    reasons.push({
      kind: "git-dirty",
      message: `工作区有 ${git.dirtyFiles.length} 个未提交改动，请先 commit：${git.dirtyFiles.slice(0, 8).join("、")}`,
    });
  }
  if (git.isGit && mode === "github" && config.require_pushed_in_github !== false) {
    if (!git.hasUpstream) {
      reasons.push({ kind: "git-unpushed", message: "当前分支没有上游远程，github 模式下请先 push（git push -u origin <branch>）" });
    } else if (git.unpushed > 0) {
      reasons.push({ kind: "git-unpushed", message: `还有 ${git.unpushed} 个提交未推送到远程，请先 git push` });
    }
  }
  return { ok: reasons.length === 0, reasons, feedback: reasons.map((r) => r.message).join("\n\n"), git };
}

function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function inWindow(now, start, end) {
  const s = minutesOf(start), e = minutesOf(end);
  if (s == null || e == null) return false;
  const d = now instanceof Date ? now : new Date(now);
  const cur = d.getHours() * 60 + d.getMinutes();
  if (s === e) return true;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

export function shouldAutoStash(opts = {}) {
  const cfg = opts.config && opts.config.auto_stash;
  if (!cfg || typeof cfg !== "object") return { yes: false, reason: "" };
  const now = opts.now || new Date();
  if (Array.isArray(cfg.off_peak) && cfg.off_peak.length === 2 && inWindow(now, cfg.off_peak[0], cfg.off_peak[1])) {
    return { yes: true, reason: `处于低谷窗口 ${cfg.off_peak[0]}–${cfg.off_peak[1]}` };
  }
  const used = Number(opts.usedTokens || 0);
  if (cfg.budget_threshold && used >= Number(cfg.budget_threshold)) {
    return { yes: true, reason: `预算用量 ${used} 达到阈值 ${cfg.budget_threshold}` };
  }
  return { yes: false, reason: "" };
}

export function autoStashIfNeeded(opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const git = opts.git || gitInfo(cwd, opts.gitRunner);
  if (!git.isGit || !git.dirty) return { ran: false, reason: "没有未提交改动" };
  const decision = shouldAutoStash({ now: opts.now, config: opts.config, usedTokens: opts.usedTokens });
  if (!decision.yes) return { ran: false, reason: decision.reason || "不在自动暂存策略内" };
  const runner = opts.runner || ((args, dir) => defaultGitRunner(args, dir));
  const r = runner(["stash", "push", "-u", "-m", "pi-governance auto-stash"], cwd);
  return { ran: r.status === 0, reason: decision.reason, status: r.status };
}

export function laneLockPath(cwd, lane) {
  return path.join(cwd, LOCK_DIR, `lane-${Number(lane)}.lock`);
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}

export function acquireLaneLock(cwd, lane, meta = {}) {
  const n = Number(lane);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LANES) return { ok: false, error: `lane 只能是 1..${MAX_LANES}` };
  const file = laneLockPath(cwd, n);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = JSON.stringify({
    lane: n,
    pid: process.pid,
    at: Date.now(),
    paths: Array.isArray(meta.paths) ? meta.paths.map(String) : [],
    owner: String(meta.owner || ""),
  });
  const tryOpen = () => {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeFileSync(fd, payload);
      fs.closeSync(fd);
      return { ok: true };
    } catch (e) {
      if (e && e.code === "EEXIST") return { ok: false, exists: true };
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  };
  let r = tryOpen();
  if (r.ok) return { ok: true, lane: n, lockFile: file };
  if (r.error) return { ok: false, error: r.error };
  let holder = {};
  try { holder = JSON.parse(fs.readFileSync(file, "utf8")); } catch { holder = {}; }
  const maxAge = Number(meta.maxAgeMs) || 6 * 60 * 60 * 1000;
  const stale = (holder.at && Date.now() - Number(holder.at) > maxAge) || (holder.pid && !pidAlive(holder.pid));
  if (stale) {
    try { fs.unlinkSync(file); } catch { /* raced */ }
    r = tryOpen();
    if (r.ok) return { ok: true, lane: n, lockFile: file, tookOverStale: true };
  }
  return { ok: false, conflict: true, lane: n, lockFile: file, holder };
}

export function releaseLaneLock(cwd, lane) {
  const file = laneLockPath(cwd, lane);
  try { fs.unlinkSync(file); return true; } catch { return false; }
}

export function pathsOverlap(a, b) {
  const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.startsWith(y + "/") || y.startsWith(x + "/") || x === "*" || y === "*";
}

export function acquireLane(cwd, startLane = 1, opts = {}) {
  const isGit = opts.isGit != null ? !!opts.isGit : gitInfo(cwd, opts.gitRunner).isGit;
  const runner = opts.gitRunner || ((args, dir) => defaultGitRunner(args, dir));
  const start = Math.max(1, Math.min(MAX_LANES, Number(startLane) || 1));
  for (let lane = start; lane <= MAX_LANES; lane++) {
    const lock = acquireLaneLock(cwd, lane, { paths: opts.paths, owner: opts.owner, maxAgeMs: opts.maxAgeMs });
    if (!lock.ok) continue;
    let workdir = cwd;
    let worktree = false;
    if (isGit) {
      const wt = path.join(cwd, WORKTREE_DIR, `lane-${lane}`);
      workdir = wt;
      if (!fs.existsSync(wt)) {
        fs.mkdirSync(path.dirname(wt), { recursive: true });
        const r = runner(["worktree", "add", "--detach", wt, "HEAD"], cwd);
        if (!r || r.status !== 0) {
          releaseLaneLock(cwd, lane);
          return {
            ok: false,
            error: `git worktree 创建失败（lane ${lane}）：${String((r && r.stderr) || "").trim()}`,
          };
        }
      }
      worktree = true;
    }
    return { ok: true, lane, cwd: workdir, baseCwd: cwd, lockFile: lock.lockFile, worktree, paths: opts.paths || [] };
  }
  return { ok: false, error: "三条 lane 都被占用" };
}

export function releaseLane(cwd, lane, opts = {}) {
  const n = Number(lane);
  const released = releaseLaneLock(cwd, n);
  let worktreeRemoved = false;
  if (opts.worktree !== false && opts.isGit) {
    const wt = path.join(cwd, WORKTREE_DIR, `lane-${n}`);
    if (fs.existsSync(wt)) {
      const runner = opts.gitRunner || ((args, dir) => defaultGitRunner(args, dir));
      const r = runner(["worktree", "remove", "--force", wt], cwd);
      worktreeRemoved = !!(r && r.status === 0);
    }
  }
  return { ok: released, released, worktreeRemoved };
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function slug(s) {
  return String(s || "review").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "review";
}

export function renderDiscussionArchive(review) {
  const r = review || {};
  const roles = Array.isArray(r.roles) ? r.roles.join("、") : String(r.roles || "");
  const lines = [
    "<!-- pi-governance: read-only archive (paste into GitHub Discussions) -->",
    `# Doc Tavern 评审归档：${r.title || "未命名评审"}`,
    "",
    `- 模式：${r.mode || "local"}`,
    `- 角色：${roles || "（未指定）"}`,
    `- 结论：${r.verdict || "（未填写）"}`,
    `- 事实核查：${r.factCheck || "（未填写）"}`,
    "",
    "## 发现",
    ...(Array.isArray(r.findings) && r.findings.length ? r.findings.map((x) => `- ${x}`) : ["- 无"]),
    "",
    "## 熵减清单（删 / 并 / 收口）",
    ...(Array.isArray(r.entropy) && r.entropy.length ? r.entropy.map((x) => `- [ ] ${x}`) : ["- 无"]),
    "",
    "## 放行条件",
    ...(Array.isArray(r.releaseCriteria) && r.releaseCriteria.length
      ? r.releaseCriteria.map((x) => `- [ ] ${x}`) : ["- 见 docs/governance/doc-tavern/README.md 的量化放行标准"]),
    "",
    "> 本文件为只读归档；代码正确性由确定性 CI 门禁判定，Doc Tavern 只评审文档与结构可读性。",
    "",
  ];
  return lines.join("\n");
}

export function archiveReview(cwd, review = {}) {
  const dir = path.join(cwd, REVIEW_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const now = review.at instanceof Date ? review.at : new Date();
  const name = `${stamp(now)}-${slug(review.title)}.md`;
  const file = path.join(dir, name);
  const body = renderDiscussionArchive({ ...review, mode: review.mode || "local" });
  fs.writeFileSync(file, body, "utf8");
  const audit = path.join(dir, "audit.jsonl");
  const entry = {
    at: now.toISOString(),
    kind: review.kind || "doc-tavern",
    title: review.title || "",
    verdict: review.verdict || "",
    mode: review.mode || "local",
    file: `${REVIEW_DIR}/${name}`,
  };
  try { fs.appendFileSync(audit, JSON.stringify(entry) + "\n", "utf8"); } catch { /* best effort */ }
  return { path: file, relative: `${REVIEW_DIR}/${name}`, archiveText: body };
}

export function renderBoardStatus(tasks, env = {}) {
  const claimed = selectClaimedTask(tasks, env);
  const lines = [];
  if (claimed) {
    const pending = unfinishedItems(claimed);
    lines.push(`认领任务：${claimed.title}（剩余 ${pending.length} 条待办）`);
    if (pending.length) lines.push(`下一条：${pending[0].text}`);
  } else {
    const ready = tasks.filter((t) => t.tags.agentReady && !t.tags.humanArch && !t.done);
    lines.push(ready.length ? `未认领；有 ${ready.length} 个 agent:ready 任务可认领` : "未认领任何任务");
  }
  return lines.join("\n");
}

function cli(argv) {
  const [cmd, ...rest] = argv;
  const cwd = process.cwd();
  if (cmd === "mode") {
    console.log(detectMode(cwd, process.env));
    return 0;
  }
  if (cmd === "board") {
    const file = path.join(cwd, BOARD_FILE);
    const text = fs.readFileSync(file, "utf8");
    const tasks = parseBoard(text);
    if (!rest.length || rest[0] === "list") {
      console.log(JSON.stringify(tasks, null, 2));
      return 0;
    }
    if (rest[0] === "claim" && rest[1]) {
      const r = claimTask(text, rest[1]);
      if (!r.ok) { console.error(r.reason); return 1; }
      fs.writeFileSync(file, r.markdown, "utf8");
      console.log(`已认领：${r.task.title}`);
      return 0;
    }
    if (rest[0] === "check" && rest[1]) {
      const r = toggleBoardItem(text, { task: rest[1], text: rest[2], done: true });
      if (!r.ok) { console.error(r.reason); return 1; }
      fs.writeFileSync(file, r.markdown, "utf8");
      console.log("已勾选");
      return 0;
    }
  }
  if (cmd === "lane") {
    if (rest[0] === "acquire") {
      const r = acquireLane(cwd, Number(rest[1]) || 1, {
        isGit: !rest.includes("--no-git"),
        paths: (rest.find((x) => x.startsWith("--paths=")) || "").slice(8).split(",").filter(Boolean),
      });
      console.log(JSON.stringify(r));
      return r.ok ? 0 : 1;
    }
    if (rest[0] === "release") {
      console.log(JSON.stringify(releaseLane(cwd, Number(rest[1]) || 1, { isGit: !rest.includes("--no-git") })));
      return 0;
    }
  }
  if (cmd === "gate") {
    const cfg = loadGateConfig(cwd);
    const failures = runGateCommands(cfg.gate_commands, { cwd });
    if (failures.length) {
      for (const f of failures) console.error(`xx ${f.command} (exit ${f.code})\n${f.summary}`);
      return 1;
    }
    console.log(`gate OK: ${cfg.gate_commands.length} command(s)`);
    return 0;
  }
  if (cmd === "run-gate") {
    // One gate command at a time, machine-readable, for the Pi extension.
    // The command travels as ONE argument (--cmd=<exact string>) so quotes
    // inside it survive: joining argv with spaces would mangle them.
    let command = "";
    const opts = {};
    for (const x of rest) {
      const m = x.match(/^--(\w+)=(.*)$/s);
      if (!m) continue;
      if (m[1] === "cmd") command = m[2];
      else opts[m[1]] = m[2];
    }
    if (!command) { console.error("run-gate 需要 --cmd=<命令>"); return 2; }
    const failures = runGateCommands([command], { cwd: opts.cwd || cwd });
    if (failures.length) {
      console.log(JSON.stringify({ ok: false, ...failures[0] }));
      return 1;
    }
    console.log(JSON.stringify({ ok: true, command }));
    return 0;
  }
  if (cmd === "stop") {
    const r = evaluateStop({ cwd, mode: detectMode(cwd, process.env), env: process.env });
    if (!r.ok) { console.error(r.feedback); return 1; }
    console.log("stop OK");
    return 0;
  }
  if (cmd === "review") {
    const title = rest.join(" ") || "review";
    const r = archiveReview(cwd, { title, verdict: process.env.PI_REVIEW_VERDICT || "pass", roles: ["事实核查官"] });
    console.log(r.relative);
    console.log(r.archiveText);
    return 0;
  }
  console.error("usage: governance-engine.mjs <mode|board|lane|gate|stop|review>");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(cli(process.argv.slice(2)));
}
