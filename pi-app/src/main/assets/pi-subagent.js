/**
 * Pi Desktop — orchestrator / sub-agent tool.
 *
 * The main Pi session acts as the 主理人 (orchestrator): it can split a job
 * into up to three independent prompts and this tool runs each one in its own
 * Pi RPC process, in parallel, then returns all results to the main agent.
 *
 * Children run with --no-extensions (no recursive subagent tool, no approval
 * gate) and are isolated in throwaway sessions; the main agent's approval of
 * the `subagent` call is the user's consent for the batch.
 *
 * Each child is also registered under PI_DESKTOP_CONTROL_DIR/subagents/<run>/
 * so the app can stop a single sub-agent without aborting the whole turn:
 * the app drops `<index>.cancel` and this extension terminates that child.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Type } from "typebox";

const MAX_TASKS = 3;
const MAX_RESULT_CHARS = 14000;
const CHILD_TIMEOUT_MS = 15 * 60 * 1000;
const CANCEL_POLL_MS = 250;
const DEFAULT_CHILD_TOOLS = "+grep,+find,+ls";
const READONLY_TOOLS = ["read", "grep", "find", "ls"];
const TOOL_ALIASES = {
  read: "read",
  grep: "grep",
  glob: "find",
  find: "find",
  ls: "ls",
  list: "ls",
  bash: "bash",
  edit: "edit",
  write: "write",
  multiEdit: "edit",
  multiedit: "edit",
  subagent: "subagent",
  todo_write: "todo_write",
  ask_user: "ask_user",
};

/** Split a frontmatter tools value ("Read, Grep, Glob" or "[read, grep]") into Pi tool names. */
export function normalizeToolList(value) {
  let raw = String(value || "").trim();
  if (raw.startsWith("[") && raw.endsWith("]")) raw = raw.slice(1, -1);
  const out = [];
  for (const piece of raw.split(/[,\s]+/)) {
    const key = piece.trim().replace(/^["']|["']$/g, "");
    if (!key) continue;
    const mapped = TOOL_ALIASES[key] || TOOL_ALIASES[key.toLowerCase()] || key.toLowerCase();
    if (mapped && out.indexOf(mapped) < 0) out.push(mapped);
  }
  return out;
}

/** Parse a Claude-Code-style Markdown agent definition with YAML frontmatter. */
export function parseAgentFile(text, fallbackName) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  let meta = "";
  let body = src;
  const m = src.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (m) {
    meta = m[1];
    body = src.slice(m[0].length);
  }
  const fields = {};
  for (const line of meta.split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$/);
    if (!kv) continue;
    let v = kv[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    fields[kv[1].toLowerCase()] = v;
  }
  const name = String(fields.name || fallbackName || "").trim();
  const readonly = /^(true|yes|1|readonly|read-only)$/i.test(String(fields.readonly || fields["read-only"] || "").trim());
  let tools = normalizeToolList(fields.tools);
  if (readonly) tools = tools.length ? tools.filter((t) => READONLY_TOOLS.indexOf(t) >= 0) : READONLY_TOOLS.slice();
  return {
    name,
    description: String(fields.description || "").trim(),
    tools,
    model: String(fields.model || "").trim(),
    readonly,
    prompt: body.trim(),
  };
}

function agentDir(env) {
  const e = env || process.env;
  return e.PI_AGENT_DIR || (e.HOME ? path.join(e.HOME, ".pi", "agent") : "");
}

/** Load named agent profiles; project definitions override user definitions. */
export function loadAgentProfiles(cwd, env) {
  const dirs = [];
  const homeDir = agentDir(env);
  if (homeDir) dirs.push(path.join(homeDir, "agents"));
  const base = cwd || process.cwd();
  dirs.push(path.join(base, ".pi", "agents"));
  dirs.push(path.join(base, ".claude", "agents"));
  const out = {};
  for (const dir of dirs) {
    let names = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort(); } catch (e) { continue; }
    for (const file of names) {
      try {
        const profile = parseAgentFile(readFileSync(path.join(dir, file), "utf8"), file.slice(0, -3));
        if (profile.name) out[profile.name] = profile;
      } catch (e) { /* ignore unreadable agent file */ }
    }
  }
  return out;
}

export function formatAgentCatalog(profiles) {
  const list = Object.keys(profiles || {}).sort().map((k) => profiles[k]);
  if (!list.length) return "";
  return "\n\n可用子代理（subagent 任务的 `agent` 字段引用）：\n" + list.map((a) => {
    const bits = [];
    if (a.description) bits.push(a.description);
    if (a.model) bits.push("model=" + a.model);
    if (a.readonly) bits.push("readonly");
    return "- `" + a.name + "`" + (bits.length ? "：" + bits.join("；") : "");
  }).join("\n");
}

export function textOf(message) {
  if (!message || !Array.isArray(message.content)) return "";
  return message.content
    .filter((b) => b && b.type === "text" && b.text)
    .map((b) => String(b.text))
    .join("\n");
}

export function buildChildArgs(provider, model, profile, systemPromptFile) {
  const args = [process.argv[1], "--mode", "rpc", "--no-session", "--no-extensions"];
  // Sub-agents get the same built-in search tools as the main session
  // (pi's defaults are only read/bash/edit/write). They are read-only, so
  // the permission gate below lets them through. A named agent profile can
  // narrow the tool set (Claude Code-style `tools:` / `readonly: true`).
  let toolsArg = DEFAULT_CHILD_TOOLS;
  if (profile && profile.readonly) {
    let tools = Array.isArray(profile.tools) && profile.tools.length
      ? profile.tools.filter((t) => READONLY_TOOLS.indexOf(t) >= 0)
      : [];
    if (!tools.length) tools = READONLY_TOOLS.slice();
    toolsArg = tools.join(",");
  } else if (profile && Array.isArray(profile.tools) && profile.tools.length) {
    toolsArg = profile.tools.join(",");
  }
  args.push("--tools", toolsArg);
  // Keep the same approval gate in the child; interactive requests are
  // auto-denied below, and only read-only tools are allow-listed.
  if (process.env.PI_PERMISSION_EXT) args.push("--extension", process.env.PI_PERMISSION_EXT);
  let useProvider = provider;
  let useModel = model;
  if (profile && profile.model) {
    useModel = profile.model;
    if (String(useModel).includes("/")) useProvider = undefined;
  }
  if (useProvider) args.push("--provider", String(useProvider));
  if (useModel) args.push("--model", String(useModel));
  if (systemPromptFile) args.push("--append-system-prompt", String(systemPromptFile));
  return args;
}

export function buildChildEnv(parentEnv, lane) {
  const env = {
    ...parentEnv,
    // Keep the gate ON in the child, not off. With PI_APPROVE_TOOLS=0 the
    // permission extension returns before it inspects anything, so a child
    // could read credentials with no prompt. With it on, PI_SUBAGENT_CHILD=1
    // makes the extension allow only the read-only tools and refuse the rest.
    PI_APPROVE_TOOLS: "1",
    PI_APPROVE_DENY: "0",
    PI_SUBAGENT_CHILD: "1",
    PI_SUBAGENT: "1",
  };
  delete env.PI_SUBAGENT_MODE;
  if (lane) env.PI_GOVERNANCE_LANE = String(lane);
  return env;
}

/** Acquire a lane (lock + optional git worktree) before a child starts. */
export function acquireLaneForTask(baseCwd, index, enginePath) {
  const script = enginePath || path.join(process.cwd(), "tools", "governance-engine.mjs");
  if (!existsSync(script)) return { ok: true, cwd: baseCwd, lane: 0, reason: "no engine" };
  const r = spawnSync(process.execPath, [script, "lane", "acquire", String(index + 1)], {
    cwd: baseCwd, encoding: "utf8", timeout: 10000,
  });
  if (r.status !== 0 || !r.stdout) return { ok: true, cwd: baseCwd, lane: 0, reason: "lane fallback" };
  try {
    const x = JSON.parse(r.stdout);
    return x && x.ok ? { ...x, cwd: x.cwd || baseCwd } : { ok: true, cwd: baseCwd, lane: 0, reason: "lane unavailable" };
  } catch { return { ok: true, cwd: baseCwd, lane: 0, reason: "lane parse error" }; }
}

export function releaseLaneForTask(baseCwd, lane, worktree, enginePath) {
  if (!lane) return;
  const script = enginePath || path.join(process.cwd(), "tools", "governance-engine.mjs");
  if (!existsSync(script)) return;
  try {
    const args = [script, "lane", "release", String(lane)];
    if (!worktree) args.push("--no-git");
    spawnSync(process.execPath, args, { cwd: baseCwd, encoding: "utf8", timeout: 10000 });
  } catch { /* cleanup is best-effort */ }
}

export function sanitizeTasks(params) {
  const tasks = Array.isArray(params && params.tasks) ? params.tasks.slice(0, MAX_TASKS) : [];
  return tasks
    .filter((t) => t && typeof t.prompt === "string" && t.prompt.length > 0)
    .map((t) => {
      const out = { prompt: t.prompt };
      if (typeof t.title === "string" && t.title) out.title = t.title;
      if (typeof t.agent === "string" && t.agent.trim()) out.agent = t.agent.trim();
      return out;
    });
}

export function runIdOf(toolCallId) {
  const clean = String(toolCallId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  return (clean || "run") + "-" + Date.now().toString(36);
}

function controlRoot() {
  const base = process.env.PI_DESKTOP_CONTROL_DIR || (process.env.TMPDIR || "/tmp");
  return path.join(base, "subagents");
}

function snippet(text) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(-80);
}

function killTree(child, signal) {
  if (!child || !child.pid) return;
  try {
    // Children are spawned detached so they lead their own process group;
    // killing the group also reaps bash/rg processes the child started.
    process.kill(-child.pid, signal);
  } catch (e) {
    try { child.kill(signal); } catch (e2) {}
  }
}

function runChild(prompt, parentEnv, cwd, provider, model, signal, onText, meta) {
  return new Promise((resolve, reject) => {
    const args = buildChildArgs(provider, model, meta && meta.profile, meta && meta.promptFile);
    const env = buildChildEnv(parentEnv, meta && meta.lane);

    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: cwd || process.cwd(),
        env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let stopped = false;
    let stderr = "";
    let buffer = "";
    let text = "";
    let sawSettled = false;
    let cancelTimer = null;

    const cancelPath = meta && meta.runDir
      ? path.join(meta.runDir, "task-" + String(meta.index) + ".cancel")
      : null;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (cancelTimer) clearInterval(cancelTimer);
      if (meta && meta.taskFile) {
        try { rmSync(meta.taskFile, { force: true }); } catch (e) {}
      }
      if (meta && meta.promptFile) {
        try { rmSync(meta.promptFile, { force: true }); } catch (e) {}
      }
      try { child.stdin.end(); } catch (e) {}
      killTree(child, "SIGTERM");
      setTimeout(() => { if (child && !child.killed) killTree(child, "SIGKILL"); }, 1500);
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error("subagent timed out after " + Math.round(CHILD_TIMEOUT_MS / 1000) + "s"));
    }, CHILD_TIMEOUT_MS);

    if (cancelPath) {
      cancelTimer = setInterval(() => {
        if (settled) return;
        if (existsSync(cancelPath)) {
          stopped = true;
          const err = new Error("已停止");
          err.code = "STOPPED";
          finish(err);
        }
      }, CANCEL_POLL_MS);
      if (cancelTimer.unref) cancelTimer.unref();
    }

    if (signal) {
      if (signal.aborted) {
        finish(new Error("subagent aborted"));
        return;
      }
      signal.addEventListener("abort", () => finish(new Error("subagent aborted")), { once: true });
    }

    if (meta && meta.runDir) {
      try {
        mkdirSync(meta.runDir, { recursive: true });
        meta.taskFile = path.join(meta.runDir, String(meta.index) + ".json");
        writeFileSync(meta.taskFile, JSON.stringify({
          index: meta.index,
          title: meta.title || "",
          pid: child.pid || 0,
          startedAt: Date.now(),
        }));
        if (meta.onState) meta.onState({ state: "running", pid: child.pid || 0, detail: "正在启动" });
      } catch (e) {}
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        let line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) continue;
        let rec;
        try { rec = JSON.parse(line); } catch (e) { continue; }
        if (rec.type === "extension_ui_request") {
          try {
            child.stdin.write(JSON.stringify({ type: "extension_ui_response", id: rec.id, cancelled: true }) + "\n");
          } catch (e) {}
          continue;
        }
        if (rec.type === "response" && rec.success === false) {
          finish(new Error(rec.error || "subagent command failed"));
          return;
        }
        if (rec.type === "message_update" && rec.assistantMessageEvent) {
          const up = rec.assistantMessageEvent;
          if (up.type === "text_delta" && up.delta) {
            text += up.delta;
            if (onText) { try { onText(text); } catch (e) {} }
          }
        } else if (rec.type === "message_end" && rec.message && rec.message.role === "assistant") {
          const t = textOf(rec.message);
          if (t && t !== text) text = t;
        } else if (rec.type === "agent_settled") {
          sawSettled = true;
          finish(null, text);
          return;
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    child.on("error", (err) => finish(err));
    child.on("exit", (code) => {
      if (settled) return;
      if (sawSettled) return;
      if (stopped) {
        const err = new Error("已停止");
        err.code = "STOPPED";
        finish(err);
        return;
      }
      finish(new Error("subagent exited with code " + code + (stderr ? ": " + stderr.trim().slice(-500) : "")));
    });

    try {
      child.stdin.write(JSON.stringify({ id: "sub-" + Date.now(), type: "prompt", message: prompt }) + "\n");
    } catch (err) {
      finish(err);
    }
  });
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_MODE !== "1") return;

  pi.on("before_agent_start", async (event, ctx) => {
    let catalog = "";
    try {
      const cwd = (ctx && ctx.cwd) || process.cwd();
      catalog = formatAgentCatalog(loadAgentProfiles(cwd, process.env));
    } catch (e) {}
    return {
      systemPrompt:
        event.systemPrompt +
        "\n\n你是主理人。遇到可以拆成 2–3 个独立部分的任务时，先用 subagent 工具把每个部分派给一个子代理并行执行，再汇总结果；不要把同一句话广播给所有会话。" +
        "子任务标题、进度说明和最终答复一律使用中文（用户使用其他语言时跟随用户）。" +
        (catalog || ""),
    };
  });

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Run up to three independent subtasks in parallel, each in its own Pi sub-agent, and return all results. "
      + "A task may name a configured agent profile (from ~/.pi/agent/agents or .pi/agents) for its system prompt, tools and model.",
    promptSnippet: "Dispatch independent subtasks to parallel sub-agents",
    promptGuidelines: [
      "Use subagent when a task has two or three independent parts that can run in parallel; put one self-contained prompt per subtask.",
      "When a named agent profile fits the job (shown in the agent catalog), set the task's `agent` field to its name.",
      "subagent returns each child's final text; review and combine the results yourself before answering the user.",
      "Write task titles, progress and the final answer in the user's language; default to Chinese.",
    ],
    parameters: Type.Object({
      tasks: Type.Array(
        Type.Object({
          title: Type.Optional(Type.String()),
          prompt: Type.String(),
          agent: Type.Optional(Type.String({ description: "可选：命名的子代理档案名（~/.pi/agent/agents/*.md 或 .pi/agents/*.md）" })),
        }),
        { minItems: 1, maxItems: MAX_TASKS }
      ),
    }),

    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const tasks = sanitizeTasks(params);
      if (!tasks.length) {
        return { content: [{ type: "text", text: "subagent: no tasks supplied" }], isError: true };
      }
      const provider = ctx && ctx.model && ctx.model.provider && ctx.model.provider !== "unknown"
        ? ctx.model.provider : undefined;
      const model = ctx && ctx.model && ctx.model.id && ctx.model.id !== "unknown"
        ? ctx.model.id : undefined;
      const cwd = (ctx && ctx.cwd) || process.cwd();
      const env = process.env;
      const profiles = loadAgentProfiles(cwd, env);
      const runId = runIdOf(toolCallId);
      const runDir = path.join(controlRoot(), runId);
      try { mkdirSync(runDir, { recursive: true }); } catch (e) {}

      const state = tasks.map((t, i) => ({
        index: i,
        title: String(t.title || "子任务 " + (i + 1)),
        state: "queued",
        pid: 0,
        startedAt: 0,
        chars: 0,
        detail: "等待启动",
      }));
      let lastEmit = 0;
      const emit = (force) => {
        if (!onUpdate) return;
        const now = Date.now();
        if (!force && now - lastEmit < 300) return;
        lastEmit = now;
        onUpdate({
          content: [{ type: "text", text: "子代理 " + state.filter((s) => s.state === "running").length + "/" + state.length + " 运行中…" }],
          details: { runId, tasks: state.map((s) => ({ ...s })) },
        });
      };
      emit(true);

      const results = await Promise.all(
        tasks.map(async (task, index) => {
          const title = String(task.title || "子任务 " + (index + 1));
          const prompt = String(task.prompt || "");
          const agentName = task.agent ? String(task.agent) : "";
          const profile = agentName ? profiles[agentName] : null;
          if (agentName && !profile) {
            state[index].state = "error";
            state[index].detail = "未知子代理: " + agentName;
            emit(true);
            return { title, ok: false, text: "未知子代理「" + agentName + "」；请检查 agents/*.md 中的 name。" };
          }
          let promptFile = "";
          if (profile && profile.prompt) {
            promptFile = path.join(runDir, "agent-" + index + ".md");
            try { writeFileSync(promptFile, profile.prompt, "utf8"); } catch (e) { promptFile = ""; }
          }
          const lane = acquireLaneForTask(cwd, index);
          const taskCwd = lane.cwd || cwd;
          if (lane.lane) state[index].detail = "车道 " + lane.lane;
          if (profile) state[index].detail = (agentName ? "子代理 " + agentName : state[index].detail);
          state[index].state = "running";
          state[index].startedAt = Date.now();
          emit(true);
          try {
            const text = await runChild(prompt, env, taskCwd, provider, model, signal, (partial) => {
              state[index].chars = partial.length;
              state[index].detail = snippet(partial) || "运行中";
              emit(false);
            }, {
              runId,
              index,
              title,
              runDir,
              lane: lane.lane,
              profile,
              promptFile,
              onState: (info) => {
                if (info.pid) state[index].pid = info.pid;
                if (info.detail) state[index].detail = info.detail;
                emit(false);
              },
            });
            releaseLaneForTask(cwd, lane.lane, lane.worktree);
            state[index].state = "done";
            state[index].detail = "已完成 · " + text.length + " 字";
            emit(true);
            return { title, ok: true, text: text.length > MAX_RESULT_CHARS
              ? text.slice(0, MAX_RESULT_CHARS) + "\n…（结果过长，已截断）"
              : text };
          } catch (err) {
            releaseLaneForTask(cwd, lane.lane, lane.worktree);
            const stopped = err && err.code === "STOPPED";
            state[index].state = stopped ? "stopped" : "error";
            state[index].detail = stopped ? "已停止" : String((err && err.message) || err).slice(-120);
            emit(true);
            return { title, ok: false, stopped, text: String((err && err.message) || err) };
          }
        })
      );

      try { rmSync(runDir, { recursive: true, force: true }); } catch (e) {}

      const out = results.map((r) => {
        return "## " + r.title + (r.ok ? "" : r.stopped ? "（已停止）" : "（失败）") + "\n" + (r.text || "（没有输出）");
      }).join("\n\n");

      return {
        content: [{ type: "text", text: out }],
        details: { runId, tasks: state },
        isError: results.every((r) => !r.ok),
      };
    },
  });
}
