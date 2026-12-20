/**
 * Pi-NEXT — 计划模式（enter_plan_mode / exit_plan_mode）。
 *
 * 照 Claude Code 的 plan mode 搬过来。核心不是「多一个按钮」，而是**在动手前
 * 把工具集换成只读的**：模型只能看、不能改，于是它必须先给出方案让人确认。
 *
 * 状态怎么存：进程内存里放一份，磁盘上放一份（`plan-mode.json`）。磁盘那份
 * 是为了「RPC 重启后模型仍在计划模式」—— 否则用户刚说完「先别动」，重启一次
 * 工具就全恢复了。
 *
 * 进入时把原来的工具集记下来，退出时按这份记录恢复，而不是恢复成「全部工具」：
 * 用户可能在进入前就关掉过某些工具（设置页里的能力开关），恢复成全部等于
 * 把用户的设置覆盖掉。
 */
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Type } from "typebox";

/** 计划模式下允许调用的工具：只读 + 规划，不碰文件、不跑命令。 */
export const READ_ONLY = [
  "read", "ls", "find", "grep",
  "ask_user", "todo_write",
  "enter_plan_mode", "exit_plan_mode",
];

export function statePath(env) {
  const e = env || process.env;
  const base = e.PI_AGENT_DIR
    || (e.HOME ? path.join(e.HOME, ".pi", "agent") : null)
    || e.TMPDIR
    || "/tmp";
  return path.join(base, "plan-mode.json");
}

export function readState(file) {
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    if (!s || typeof s !== "object") return null;
    return {
      active: s.active === true,
      previousTools: Array.isArray(s.previousTools)
        ? s.previousTools.filter((x) => typeof x === "string") : null,
      since: typeof s.since === "number" ? s.since : 0,
    };
  } catch {
    return null;
  }
}

export function writeState(file, state) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}

export function clearState(file) {
  try { rmSync(file, { force: true }); return true; } catch { return false; }
}

/**
 * 计划模式该允许哪些工具。
 * previousTools 里如果本来就少了某些只读工具（用户关掉了），这里也尊重它：
 * 取「只读集合」和「原工具集」的交集，再并上两个模式开关。
 */
export function planTools(previousTools, allTools) {
  const allowed = new Set(READ_ONLY);
  const all = Array.isArray(allTools) ? allTools : [];
  const prev = Array.isArray(previousTools) ? previousTools : null;
  const out = [];
  for (const t of all.length ? all : READ_ONLY) {
    if (!allowed.has(t)) continue;
    // 原工具集里明确没有的只读工具，说明用户关过它，别偷偷打开。
    if (prev && prev.length && !prev.includes(t) && t !== "enter_plan_mode" && t !== "exit_plan_mode") {
      continue;
    }
    out.push(t);
  }
  for (const t of ["enter_plan_mode", "exit_plan_mode"]) {
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  const file = statePath();
  let state = readState(file) || { active: false, previousTools: null, since: 0 };

  function currentTools() {
    try {
      const all = typeof pi.getAllTools === "function" ? pi.getAllTools() : [];
      return (all || []).map((t) => (typeof t === "string" ? t : t && t.name)).filter(Boolean);
    } catch {
      return [];
    }
  }

  function enter() {
    if (state.active) return { changed: false };
    state = {
      active: true,
      previousTools: currentTools(),
      since: Date.now(),
    };
    writeState(file, state);
    const tools = planTools(state.previousTools, currentTools());
    try { pi.setActiveTools(tools); } catch { /* 不支持时至少把状态记上 */ }
    return { changed: true, tools };
  }

  function exit() {
    if (!state.active) return { changed: false, restored: null };
    const prev = state.previousTools;
    state = { active: false, previousTools: null, since: 0 };
    clearState(file);
    try {
      if (Array.isArray(prev) && prev.length) pi.setActiveTools(prev);
    } catch { /* 同上 */ }
    return { changed: true, restored: prev };
  }

  pi.registerTool({
    name: "enter_plan_mode",
    label: "Enter plan mode",
    description:
      "Switch to read-only planning: from now on you can only read, search and ask — no edits, "
      + "no shell commands. Use it when the task is big enough that the user should approve a plan first.",
    promptSnippet: "Enter read-only planning mode before a large change",
    promptGuidelines: [
      "Call enter_plan_mode before starting a change that touches many files or is hard to undo; then investigate and present a plan.",
      "While in plan mode you cannot edit files or run commands. Do not promise work you cannot do yet — write the plan first.",
      "When the plan is ready, call exit_plan_mode with the full plan; the user approves it there and tools come back.",
    ],
    parameters: Type.Object({}),
    executionMode: "sequential",
    async execute() {
      const r = enter();
      return {
        content: [{
          type: "text",
          text: r.changed
            ? "已进入计划模式：现在只有只读工具。先把方案摸清楚，再用 exit_plan_mode 交给用户确认。"
            : "已经在计划模式里了。",
        }],
        details: { active: true, tools: r.tools || planTools(state.previousTools, currentTools()) },
      };
    },
  });

  pi.registerTool({
    name: "exit_plan_mode",
    label: "Exit plan mode",
    description:
      "Present the finished plan to the user for approval. They confirm in the app; on approval the "
      + "previous tool set is restored and you can start implementing.",
    promptSnippet: "Hand the plan to the user and ask for approval",
    promptGuidelines: [
      "Call exit_plan_mode with the complete plan: what you will change, in what order, and how you will verify it.",
      "Do not start editing until the user approves — exit_plan_mode is the approval gate.",
    ],
    parameters: Type.Object({
      plan: Type.String({ description: "完整方案：改什么、按什么顺序、怎么验证" }),
    }),
    executionMode: "sequential",
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const plan = String((params && params.plan) || "").trim();
      if (!plan) {
        return { content: [{ type: "text", text: "exit_plan_mode: 没有给方案" }], isError: true };
      }
      // 让人确认。ctx.ui.select 在手机上是确认面板；两选项的措辞决定它读起来
      // 是「批准方案」还是「允许某个工具」。
      let approved = false;
      try {
        const answer = await ctx.ui.select(
          "方案已就绪，开始执行？\n\n" + plan.slice(0, 1200),
          ["批准，开始执行", "不批准，继续改方案"],
          { timeout: 10 * 60 * 1000, blockedKind: "question" },
        );
        approved = answer === "批准，开始执行";
      } catch {
        approved = false;
      }
      if (!approved) {
        return {
          content: [{
            type: "text",
            text: "用户没有批准这份方案。继续在计划模式里改，改完再调一次 exit_plan_mode。",
          }],
          details: { approved: false, active: true },
        };
      }
      const r = exit();
      return {
        content: [{
          type: "text",
          text: "用户批准了方案，已退出计划模式，工具已恢复。按方案开始执行。",
        }],
        details: { approved: true, active: false, restored: r.restored },
      };
    },
  });

  // 会话重启后把状态接回来：磁盘说在计划模式，就把工具集再收一次。
  pi.on("session_start", async (_event, ctx) => {
    const disk = readState(file);
    if (!disk || !disk.active) {
      state = { active: false, previousTools: null, since: 0 };
      return;
    }
    state = disk;
    try { pi.setActiveTools(planTools(state.previousTools, currentTools())); } catch { /* ignore */ }
    // 不再用 ctx.ui.setStatus("plan", ...) 挂常驻状态：那行状态没有对应的清除
    // 路径，退出计划模式后模型已经能跑命令了，界面上还留着「计划模式」。
    // 真正的模式状态由磁盘文件 + 模型收到的【计划模式】提示词保证。
    void ctx;
  });

  pi.on("before_agent_start", async (event) => {
    if (!state.active) return;
    return {
      systemPrompt: event.systemPrompt
        + "\n\n【计划模式】现在只有只读工具：不能改文件、不能跑命令。"
        + "先把现状查清楚，写出一份可执行的方案（改什么、什么顺序、怎么验证），"
        + "再调用 exit_plan_mode 让用户批准。用户不批准就继续改方案。",
    };
  });
}
