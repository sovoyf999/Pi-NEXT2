/**
 * Pi Desktop — ask_user tool.
 *
 * 让 AI 能把问题抛回给用户：选项题走 ctx.ui.select（RPC 模式下变成
 * extension_ui_request，手机上就是那个确认面板），自由输入走 ctx.ui.input。
 * 这样模型遇到「参数拿不准 / 需求有歧义」时可以停下来问，而不是自己猜一个。
 *
 * 子代理里不注册（PI_SUBAGENT_CHILD=1）：子代理没有和用户对话的通道，
 * 给它这个工具只会挂 15 分钟等到超时。
 */
import { Type } from "typebox";

const MAX_OPTIONS = 6;
const MAX_CHARS = 600;
// RPC 面板不会自动消失，但 Pi 的会话可能被停止；超时后返回「用户没回答」，
// 让模型继续往下走而不是永远挂着。
const TIMEOUT_MS = 10 * 60 * 1000;

const OptionSchema = Type.Object({
  label: Type.String({ description: "选项文字，用户看到并点击的内容" }),
  description: Type.Optional(Type.String({ description: "选项的补充说明（可选）" })),
});

const AskParams = Type.Object({
  question: Type.String({ description: "要问用户的问题，写完整一句话" }),
  options: Type.Optional(Type.Array(OptionSchema, {
    maxItems: MAX_OPTIONS,
    description: "候选项。不给（或给空数组）则让用户自由输入文字",
  })),
});

export function buildSelectOptions(params) {
  const opts = [];
  const list = Array.isArray(params && params.options) ? params.options : [];
  for (const o of list) {
    if (!o || typeof o.label !== "string" || !o.label.trim()) continue;
    // 面板按整串文字匹配回传，把说明并进同一行，避免两个选项看起来一样。
    const desc = typeof o.description === "string" && o.description.trim()
      ? "：" + o.description.trim() : "";
    opts.push(String(o.label).trim().slice(0, 120) + desc);
  }
  return opts;
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  pi.registerTool({
    name: "ask_user",
    label: "Ask user",
    description:
      "Ask the user a question and wait for their answer. Use it when requirements are ambiguous, " +
      "a choice changes what you build, or a parameter cannot be guessed safely.",
    promptSnippet: "Ask the user a question when you need their decision",
    promptGuidelines: [
      "Use ask_user when a requirement is ambiguous or a choice would change what gets built; do not guess silently.",
      "Provide 2-6 concrete options when the question has a known answer set; omit options to ask for free-form input.",
      "ask_user blocks until the user answers or it times out; do not call it more than once per turn.",
      "Write the question and options in the user's language; default to Chinese.",
    ],
    parameters: AskParams,
    executionMode: "sequential",

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const question = String((params && params.question) || "").trim().slice(0, MAX_CHARS);
      if (!question) {
        return { content: [{ type: "text", text: "ask_user: 没有写问题" }], isError: true };
      }
      const options = buildSelectOptions(params);

      try {
        if (options.length > 0) {
          const answer = await ctx.ui.select(question, options, { timeout: TIMEOUT_MS });
          if (answer === undefined || answer === null) {
            return { content: [{ type: "text", text: "用户没有回答（取消了或超时），按你的判断继续，但要把这个假设写明。" }] };
          }
          // 去掉并进选项里的说明尾巴，回给模型纯选项文字。
          const picked = options.find((o) => o === answer);
          return {
            content: [{ type: "text", text: picked ? picked.split("：")[0] : String(answer) }],
          };
        }
        const text = await ctx.ui.input(question + "（输入你的回答）", "", { timeout: TIMEOUT_MS });
        if (text === undefined || text === null || String(text).trim() === "") {
          return { content: [{ type: "text", text: "用户没有回答（取消了或超时），按你的判断继续，但要把这个假设写明。" }] };
        }
        return { content: [{ type: "text", text: String(text).trim().slice(0, 4000) }] };
      } catch (err) {
        return {
          content: [{ type: "text", text: "ask_user: " + String((err && err.message) || err) }],
          isError: true,
        };
      }
    },
  });
}
