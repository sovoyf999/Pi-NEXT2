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
 */
import { spawn } from "node:child_process";
import { Type } from "typebox";

const MAX_TASKS = 3;
const MAX_RESULT_CHARS = 14000;
const CHILD_TIMEOUT_MS = 15 * 60 * 1000;

export function textOf(message) {
  if (!message || !Array.isArray(message.content)) return "";
  return message.content
    .filter((b) => b && b.type === "text" && b.text)
    .map((b) => String(b.text))
    .join("\n");
}

export function buildChildArgs(provider, model) {
  const args = [process.argv[1], "--mode", "rpc", "--no-session", "--no-extensions"];
  if (provider) args.push("--provider", String(provider));
  if (model) args.push("--model", String(model));
  return args;
}

export function buildChildEnv(parentEnv) {
  const env = {
    ...parentEnv,
    // The main agent already received the user's approval for this batch.
    PI_APPROVE_TOOLS: "0",
    PI_APPROVE_DENY: "0",
    PI_DENY_BASH: "0",
    PI_DENY_EDIT: "0",
    PI_DENY_WRITE: "0",
    PI_SUBAGENT: "1",
  };
  delete env.PI_SUBAGENT_MODE;
  return env;
}

export function sanitizeTasks(params) {
  const tasks = Array.isArray(params && params.tasks) ? params.tasks.slice(0, MAX_TASKS) : [];
  return tasks
    .filter((t) => t && typeof t.prompt === "string" && t.prompt.length > 0);
}

function runChild(prompt, parentEnv, cwd, provider, model, signal, onText) {
  return new Promise((resolve, reject) => {
    const args = buildChildArgs(provider, model);
    const env = buildChildEnv(parentEnv);

    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: cwd || process.cwd(),
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let stderr = "";
    let buffer = "";
    let text = "";
    let sawSettled = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch (e) {}
      if (err) {
        try { child.kill("SIGTERM"); } catch (e) {}
        reject(err);
      } else {
        try { child.kill("SIGTERM"); } catch (e) {}
        resolve(value);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error("subagent timed out after " + Math.round(CHILD_TIMEOUT_MS / 1000) + "s"));
    }, CHILD_TIMEOUT_MS);

    if (signal) {
      if (signal.aborted) {
        finish(new Error("subagent aborted"));
        return;
      }
      signal.addEventListener("abort", () => finish(new Error("subagent aborted")), { once: true });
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

  pi.on("before_agent_start", async (event) => {
    return {
      systemPrompt:
        event.systemPrompt +
        "\n\n你是主理人。遇到可以拆成 2–3 个独立部分的任务时，先用 subagent 工具把每个部分派给一个子代理并行执行，再汇总结果；不要把同一句话广播给所有会话。",
    };
  });

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Run up to three independent subtasks in parallel, each in its own Pi sub-agent, and return all results.",
    promptSnippet: "Dispatch independent subtasks to parallel sub-agents",
    promptGuidelines: [
      "Use subagent when a task has two or three independent parts that can run in parallel; put one self-contained prompt per subtask.",
      "subagent returns each child's final text; review and combine the results yourself before answering the user.",
    ],
    parameters: Type.Object({
      tasks: Type.Array(
        Type.Object({
          title: Type.Optional(Type.String()),
          prompt: Type.String(),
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

      if (onUpdate) {
        onUpdate({
          content: [{ type: "text", text: "正在启动 " + tasks.length + " 个子代理…" }],
          details: { tasks: tasks.map((t, i) => ({ index: i, title: t.title || "" })) },
        });
      }

      const results = await Promise.all(
        tasks.map(async (task, index) => {
          const title = String(task.title || "子任务 " + (index + 1));
          const prompt = String(task.prompt || "");
          try {
            const text = await runChild(prompt, env, cwd, provider, model, signal, (partial) => {
              if (!onUpdate) return;
              onUpdate({
                content: [{ type: "text", text: "子代理 " + (index + 1) + " 运行中…" }],
                details: { task: index, title, chars: partial.length },
              });
            });
            return { title, ok: true, text: text.length > MAX_RESULT_CHARS
              ? text.slice(0, MAX_RESULT_CHARS) + "\n…（结果过长，已截断）"
              : text };
          } catch (err) {
            return { title, ok: false, text: String((err && err.message) || err) };
          }
        })
      );

      const out = results.map((r) => {
        return "## " + r.title + (r.ok ? "" : "（失败）") + "\n" + (r.text || "（没有输出）");
      }).join("\n\n");

      return {
        content: [{ type: "text", text: out }],
        details: { tasks: results },
        isError: results.every((r) => !r.ok),
      };
    },
  });
}