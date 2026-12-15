/**
 * Pi Desktop — ask_user tool.
 *
 * 让 AI 能把问题抛回给用户：手机上渲染成对话流里的一张提问卡片（单选圆点、
 * 多选方框、每项一行说明、还可以直接写自己的回答），而不是底部弹窗。
 *
 * 怎么把结构化问题送到页面：RPC 的 `select` 只回传一个字符串，装不下「多选」
 * 和「说明」。所以这里走 `ctx.ui.input`，把整份问题 JSON 放在 title 里、
 * 前面带 ASK_TAG 前缀；前端看到这个前缀就渲染富卡片，提交时把答案写成 JSON
 * 回填成 value。没有这个前端（比如终端里跑）就退化成一行纯文本，用户照常能答。
 *
 * 子代理里不注册（PI_SUBAGENT_CHILD=1）：子代理没有和用户对话的通道，
 * 给它这个工具只会挂到超时。
 */
import { Type } from "typebox";

export const ASK_TAG = "PI_ASK_V1:";
const MAX_OPTIONS = 8;
const MAX_CHARS = 600;
// 面板不会自己消失，但会话可能被停止；超时后返回「用户没回答」，
// 让模型继续往下走而不是永远挂着。
const TIMEOUT_MS = 10 * 60 * 1000;

const OptionSchema = Type.Object({
  label: Type.String({ description: "选项文字，用户看到并点击的内容" }),
  description: Type.Optional(Type.String({ description: "选项下面那行补充说明（可选）" })),
});

const QuestionSchema = Type.Object({
  question: Type.String({ description: "要问用户的问题，写完整一句话" }),
  options: Type.Optional(Type.Array(OptionSchema, {
    maxItems: MAX_OPTIONS,
    description: "候选项。不给（或给空数组）则只让用户自由输入文字",
  })),
  multiple: Type.Optional(Type.Boolean({
    description: "true 表示可以多选（方框），默认单选（圆点）",
  })),
});

const AskParams = Type.Object({
  question: Type.Optional(Type.String({
    description: "要问用户的问题（单个问题时用这个，等价于 questions 里只放一项）",
  })),
  options: Type.Optional(Type.Array(OptionSchema, {
    maxItems: MAX_OPTIONS,
    description: "单个问题的候选项",
  })),
  multiple: Type.Optional(Type.Boolean({ description: "单个问题是否可多选" })),
  questions: Type.Optional(Type.Array(QuestionSchema, {
    maxItems: 4,
    description: "一次问多个问题（每个问题各有自己的选项）。与 question 二选一",
  })),
});

/** 把模型的入参整理成前端要的统一形状；没有有效问题就返回空数组。 */
export function normalizeQuestions(params) {
  const raw = [];
  if (Array.isArray(params && params.questions)) {
    for (const q of params.questions) if (q && typeof q === "object") raw.push(q);
  }
  if (typeof (params && params.question) === "string" && params.question.trim()) {
    raw.unshift({
      question: params.question,
      options: params.options,
      multiple: params.multiple,
    });
  }
  const out = [];
  for (const q of raw.slice(0, 4)) {
    const text = String(q.question || "").trim().slice(0, MAX_CHARS);
    if (!text) continue;
    const options = [];
    const list = Array.isArray(q.options) ? q.options : [];
    for (const o of list.slice(0, MAX_OPTIONS)) {
      if (!o || typeof o.label !== "string" || !o.label.trim()) continue;
      options.push({
        label: String(o.label).trim().slice(0, 120),
        description: typeof o.description === "string"
          ? o.description.trim().slice(0, 200) : "",
      });
    }
    // 模型有时会写成 multiSelect / multi 之类的别名；这里一并认，避免它
    // 明明想多选、结果被当成单选（用户看到的就是「不能多选」）。
    const multi = q.multiple === true || q.multiSelect === true || q.multi === true;
    out.push({ question: text, options, multiple: multi });
  }
  return out;
}

/**
 * 答案 → 回给模型的文字。
 * 单选一项就直接给那项文字，多选用「、」连起来，自由输入原样返回。
 * 这样模型读到的是自然的答案，而不是一段 JSON。
 */
export function formatAnswer(payload, questions) {
  if (!payload || typeof payload !== "object") return "";
  const answers = Array.isArray(payload.answers) ? payload.answers : [];
  if (!answers.length) {
    const free = String(payload.free || "").trim();
    return free ? free.slice(0, 4000) : "";
  }
  const parts = [];
  answers.forEach((a, i) => {
    const q = questions[i] || questions[0];
    const picked = Array.isArray(a && a.selected) ? a.selected.filter((x) => typeof x === "string") : [];
    const free = String((a && a.free) || "").trim();
    const bits = picked.slice();
    if (free) bits.push(free);
    if (!bits.length) return;
    const label = questions.length > 1 && q ? q.question : "";
    parts.push(label ? label + "\n→ " + bits.join("、") : bits.join("、"));
  });
  if (!parts.length) {
    const free = String(payload.free || "").trim();
    return free ? free.slice(0, 4000) : "";
  }
  return parts.join("\n\n").slice(0, 4000);
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  pi.registerTool({
    name: "ask_user",
    label: "Ask user",
    description:
      "Ask the user one or more questions and wait for their answer. Renders as a card in the chat "
      + "with tappable options (radio for single choice, checkbox for multi-select), a per-option "
      + "description line, and a free-text field. Supports single-select AND multi-select: set "
      + "`multiple: true` to let the user pick several options at once. Use it when requirements are "
      + "ambiguous, a choice changes what you build, or a parameter cannot be guessed safely.",
    promptSnippet: "Ask the user a question (supports single and multi-select)",
    promptGuidelines: [
      "Use ask_user when a requirement is ambiguous or a choice would change what gets built; do not guess silently.",
      "Give 2-8 concrete options with a short description each when the answer set is known; omit options to ask for free text.",
      "MULTI-SELECT IS SUPPORTED: pass multiple: true when the user may pick more than one option — the card renders checkboxes instead of radio buttons and returns every selected label. Do not tell the user multi-select is unavailable.",
      "Use questions: [...] to ask up to four related questions in one card instead of calling ask_user several times.",
      "ask_user blocks until the user answers or it times out; do not call it more than once per turn.",
      "Write the question, options and descriptions in the user's language; default to Chinese.",
    ],
    parameters: AskParams,
    executionMode: "sequential",

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const questions = normalizeQuestions(params);
      if (!questions.length) {
        return { content: [{ type: "text", text: "ask_user: 没有写问题" }], isError: true };
      }
      // 整份问题塞进 title，前端凭前缀识别。JSON 里不含换行，标题行不会被截断。
      const title = ASK_TAG + JSON.stringify({ questions });
      const asked = Date.now();
      try {
        const raw = await ctx.ui.input(title, "", { timeout: TIMEOUT_MS });
        const noAnswer = raw === undefined || raw === null || String(raw).trim() === "";
        if (noAnswer) {
          // 取消和超时在 RPC 层都变成 undefined，但等待时长能区分：
          // 撑满超时的多半是超时，很快返回的多半是用户按了「不回答」。
          const waited = Date.now() - asked;
          const timedOut = waited >= TIMEOUT_MS - 5000;
          return {
            content: [{
              type: "text",
              text: timedOut
                ? "用户没有回答：等待超时（" + Math.round(waited / 1000) + " 秒无操作）。按你的判断继续，但要把这个假设写明。"
                : "用户点了「不回答」，主动跳过了这个问题。按你的判断继续，但要把这个假设写明。",
            }],
            details: { noAnswer: true, timedOut, waitedMs: waited },
          };
        }
        const text = String(raw);
        let answer = "";
        // 富卡片提交的是 JSON；终端里用户手敲的是纯文字，两种都要收。
        if (text.trim().startsWith("{")) {
          try { answer = formatAnswer(JSON.parse(text), questions); } catch { answer = text.trim(); }
        } else {
          answer = text.trim();
        }
        if (!answer) {
          return {
            content: [{
              type: "text",
              text: "用户提交了空答案（没有选任何选项，也没写字）。按你的判断继续，但要把这个假设写明。",
            }],
            details: { noAnswer: true, empty: true },
          };
        }
        return { content: [{ type: "text", text: answer.slice(0, 4000) }] };
      } catch (err) {
        return {
          content: [{ type: "text", text: "ask_user: " + String((err && err.message) || err) }],
          isError: true,
        };
      }
    },
  });
}
