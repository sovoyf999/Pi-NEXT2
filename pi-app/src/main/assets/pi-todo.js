/**
 * Pi Desktop — TodoWrite 待办清单。
 *
 * 照 Claude Code / claw-code 的 TodoWrite 设计搬过来，语义逐条对齐：
 *   - 每次调用提交**完整**清单（不是增量），旧清单从磁盘读出来一起返回，
 *     模型能看到自己上一轮写了什么、这轮改了什么。
 *   - 状态只有 pending / in_progress / completed 三种。
 *   - 全部完成时清空持久化文件：一份全绿的清单留在磁盘上只会让下次会话
 *     以为还有活没干。
 *   - 「收尾提醒」：全部完成、条目 ≥3、却没有一条写的是验证 —— 这时在结果里
 *     加一句提醒。这是 claw-code 里 `verification_nudge_needed` 的等价物，
 *     它治的是「模型把活干完就宣布胜利、从没跑过测试」这个高频毛病。
 *
 * 和 claw-code 的差异：它存 settings 目录，我们存在 agent 目录下的
 * `todos.json`，并且额外写一份 `details`，让手机端能画成清单卡片。
 */
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Type } from "typebox";

const MAX_TODOS = 40;
const MAX_TEXT = 200;

export const STATUS = ["pending", "in_progress", "completed"];

const TodoItem = Type.Object({
  content: Type.String({ description: "这件事要做什么（祈使句，一句话）" }),
  activeForm: Type.String({ description: "正在做时显示的文字（「正在跑测试」）" }),
  status: Type.String({ description: "pending / in_progress / completed" }),
});

/** 待办文件路径：agent 目录下，跟着会话走。 */
export function storePath(env) {
  const e = env || process.env;
  const base = e.PI_AGENT_DIR
    || (e.HOME ? path.join(e.HOME, ".pi", "agent") : null)
    || e.TMPDIR
    || "/tmp";
  return path.join(base, "todos.json");
}

/** 把模型给的清单收拾干净：截断、去空、状态归一到三种之一。 */
export function normalizeTodos(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const t of list.slice(0, MAX_TODOS)) {
    if (!t || typeof t !== "object") continue;
    const content = String(t.content || "").trim().slice(0, MAX_TEXT);
    if (!content) continue;
    const status = STATUS.indexOf(String(t.status || "").trim()) >= 0
      ? String(t.status).trim() : "pending";
    const activeForm = String(t.activeForm || "").trim().slice(0, MAX_TEXT) || content;
    out.push({ content, activeForm, status });
  }
  return out;
}

export function readTodos(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return normalizeTodos(parsed);
  } catch {
    return [];
  }
}

export function writeTodos(file, todos) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(todos, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}

export function clearTodos(file) {
  try { rmSync(file, { force: true }); return true; } catch { return false; }
}

/**
 * 全做完时是否该提醒模型去验证。
 * 条件是 claw-code 那三条：全部 completed、条目 ≥3、没有一条在说验证。
 */
export function needsVerificationNudge(todos) {
  if (!Array.isArray(todos) || todos.length < 3) return false;
  if (!todos.every((t) => t.status === "completed")) return false;
  const hasVerify = todos.some((t) => /verif|test|check|验证|测试|检查|核对/i.test(t.content));
  return !hasVerify;
}

export function summaryOf(todos) {
  const done = todos.filter((t) => t.status === "completed").length;
  const doing = todos.filter((t) => t.status === "in_progress").length;
  return { total: todos.length, done, doing, pending: todos.length - done - doing };
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  pi.registerTool({
    name: "todo_write",
    label: "Todo",
    description:
      "Record and update the task list for the current work. Send the COMPLETE list every time — "
      + "items you omit are treated as removed. Keep exactly one item in_progress while you work. "
      + "Use it for any job with 3+ distinct steps so the user can see progress.",
    promptSnippet: "Track multi-step work in a visible task list",
    promptGuidelines: [
      "Use todo_write for any task with three or more distinct steps, and keep the list current as you go.",
      "Send the whole list each call: an item you leave out is removed. Never send only the changed item.",
      "Keep exactly one item in_progress at a time; mark it completed before starting the next.",
      "Write content in the user's language; activeForm should read like '正在跑测试'.",
      "Before you report success on a 3+ item list, make sure at least one item is an actual verification step (run the tests, check the output).",
    ],
    parameters: Type.Object({
      todos: Type.Array(TodoItem, {
        maxItems: MAX_TODOS,
        description: "完整清单。每次都要发全量，不是增量",
      }),
    }),
    executionMode: "sequential",

    async execute(_toolCallId, params) {
      const todos = normalizeTodos(params && params.todos);
      const file = storePath();
      const old = readTodos(file);
      const allDone = todos.length > 0 && todos.every((t) => t.status === "completed");
      // 全完成就清盘：留一份全绿清单只会让下次会话以为还有活没干。
      if (allDone) clearTodos(file);
      else writeTodos(file, todos);

      const sum = summaryOf(todos);
      const nudge = needsVerificationNudge(todos);

      const lines = [];
      if (!todos.length) {
        lines.push("清单已清空。");
      } else {
        lines.push("清单（" + sum.done + "/" + sum.total + " 完成）:");
        for (const t of todos) {
          const mark = t.status === "completed" ? "[x]" : t.status === "in_progress" ? "[>]" : "[ ]";
          lines.push("  " + mark + " " + t.content);
        }
      }
      if (nudge) {
        lines.push("");
        lines.push("注意：全部标记完成了，但清单里没有一条是验证步骤。"
          + "在宣布完成之前，至少跑一次测试或检查一次输出。");
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { todos, summary: sum, cleared: allDone, previous: old.length },
      };
    },
  });

  // 会话重启时把磁盘上的清单读回来，别让「今天干到哪了」随进程丢掉。
  pi.on("session_start", async (_event, ctx) => {
    const todos = readTodos(storePath());
    if (!todos.length) return;
    try {
      ctx.ui.setStatus("todos", "待办 " + summaryOf(todos).done + "/" + todos.length);
    } catch {
      // 状态栏不可用不影响主流程。
    }
  });
}
