// Pure-Node unit gate for pi-ask.js（ask_user 工具）。
//
// 不打桩整个 Pi，只提供 registerTool / on 的最小形状，然后直接调 execute，
// 用假 ctx.ui 记录问了什么、回答是什么。重点是这几条边界：
//   1. 子代理里不注册（否则会挂到超时）
//   2. 问题走 input，整份 JSON 藏在 title 里并带 ASK_TAG 前缀
//   3. 富卡片回填的 JSON 要还原成模型读得懂的自然文字
//   4. 用户取消/超时/空提交要返回「没回答」，不能当成同意
//   5. 一次问多题、多选都要能表达
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(root, "pi-app/src/main/assets/pi-ask.js");
let src = fs.readFileSync(srcPath, "utf8");
const importLine = 'import { Type } from "typebox";';
assert.ok(src.includes(importLine), "pi-ask.js must import typebox");
// 仓库里没有 typebox；用 Proxy 顶住 Type.Object / Type.Array / Type.Optional。
src = src.replace(importLine, `const Type = new Proxy({}, { get: () => (v) => v || {} });`);
const tmp = path.join(os.tmpdir(), "pi-ask-unit-" + process.pid + ".mjs");
fs.writeFileSync(tmp, src, "utf8");
const mod = await import(pathToFileURL(tmp).href + "?v=" + Date.now());
fs.unlinkSync(tmp);

const { default: register, normalizeQuestions, formatAnswer, ASK_TAG } = mod;
let passed = 0;

function stripEnv() {
  delete process.env.PI_SUBAGENT_CHILD;
}

function load() {
  const tools = [];
  register({ on() {}, registerTool(def) { tools.push(def); } });
  return tools;
}

/** 从 title 里解出前端要渲染的问题结构。 */
function askedOf(title) {
  assert.ok(String(title).startsWith(ASK_TAG), "title 必须带 ASK_TAG 前缀");
  return JSON.parse(String(title).slice(ASK_TAG.length));
}

// 1. 子代理里不注册
{
  stripEnv();
  process.env.PI_SUBAGENT_CHILD = "1";
  assert.equal(load().length, 0, "子代理里不该注册 ask_user");
  stripEnv();
  passed++;
}

// 2. 正常环境下注册，名字与参数形状正确
{
  stripEnv();
  const tools = load();
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "ask_user");
  assert.equal(tools[0].executionMode, "sequential");
  assert.ok(tools[0].promptGuidelines.length >= 1);
  passed++;
}

// 3. 单选 + 说明：问题塞进 input 的 title，前端拿得到 label 与 description
{
  stripEnv();
  const [tool] = load();
  let asked = null;
  const ctx = { ui: { async input(title, placeholder, opts) {
    asked = { title, placeholder, timeout: opts && opts.timeout };
    return JSON.stringify({ answers: [{ selected: ["蓝"], free: "" }] });
  } } };
  const r = await tool.execute("id1", {
    question: "用哪个颜色？",
    options: [{ label: "红" }, { label: "蓝", description: "更沉稳" }],
  }, undefined, undefined, ctx);

  assert.ok(asked, "必须走 ctx.ui.input");
  assert.ok(asked.timeout > 0, "必须带超时，否则会永远挂着");
  const data = askedOf(asked.title);
  assert.equal(data.questions.length, 1);
  assert.equal(data.questions[0].question, "用哪个颜色？");
  assert.deepEqual(data.questions[0].options, [
    { label: "红", description: "" },
    { label: "蓝", description: "更沉稳" },
  ]);
  assert.equal(data.questions[0].multiple, false);
  assert.equal(r.content[0].text, "蓝");
  passed++;
}

// 4. 多选：答案用「、」连起来
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() {
    return JSON.stringify({ answers: [{ selected: ["多选一", "多选三"], free: "" }] });
  } } };
  const r = await tool.execute("id2", {
    question: "多选是否可用？",
    multiple: true,
    options: [{ label: "多选一" }, { label: "多选二" }, { label: "多选三" }],
  }, undefined, undefined, ctx);
  assert.equal(r.content[0].text, "多选一、多选三");
  passed++;
}

// 5. 自由输入：没选项时直接返回写下的内容
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input(title) {
    const data = askedOf(title);
    assert.equal(data.questions[0].options.length, 0);
    return JSON.stringify({ answers: [{ selected: [], free: "用 macOS 风格" }] });
  } } };
  const r = await tool.execute("id3", { question: "什么风格？" }, undefined, undefined, ctx);
  assert.equal(r.content[0].text, "用 macOS 风格");
  passed++;
}

// 6. 一次多题：每题的答案各带题干
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input(title) {
    assert.equal(askedOf(title).questions.length, 2);
    return JSON.stringify({ answers: [
      { selected: ["A"], free: "" },
      { selected: [], free: "随便" },
    ] });
  } } };
  const r = await tool.execute("id4", { questions: [
    { question: "第一题", options: [{ label: "A" }] },
    { question: "第二题" },
  ] }, undefined, undefined, ctx);
  assert.match(r.content[0].text, /第一题\n→ A/);
  assert.match(r.content[0].text, /第二题\n→ 随便/);
  passed++;
}

// 7. 用户取消 → 明确告诉模型「没回答」，不是同意
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() { return undefined; } } };
  const r = await tool.execute("id5", { question: "继续吗？", options: [{ label: "是" }] },
    undefined, undefined, ctx);
  // 取消和超时现在能区分：快速返回按「不回答」，撑满超时才说超时。
  assert.match(r.content[0].text, /不回答|超时/);
  assert.equal(r.details.noAnswer, true);
  assert.equal(r.isError, undefined);
  passed++;
}

// 8. 提交了空答案 → 也算没回答
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() { return JSON.stringify({ answers: [{ selected: [], free: "" }] }); } } };
  const r = await tool.execute("id6", { question: "名字？", options: [{ label: "A" }] },
    undefined, undefined, ctx);
  assert.match(r.content[0].text, /空答案/);
  assert.equal(r.details.empty, true);
  passed++;
}

// 9. 空问题直接报错，不弹面板
{
  stripEnv();
  const [tool] = load();
  let called = false;
  const ctx = { ui: { async input() { called = true; return "x"; } } };
  const r = await tool.execute("id7", { question: "   " }, undefined, undefined, ctx);
  assert.equal(called, false);
  assert.equal(r.isError, true);
  passed++;
}

// 10. UI 抛异常要变成工具错误，不能把整轮打断成未捕获异常
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() { throw new Error("通道已关闭"); } } };
  const r = await tool.execute("id8", { question: "在吗？", options: [{ label: "在" }] },
    undefined, undefined, ctx);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /通道已关闭/);
  passed++;
}

// 11. 终端里手敲的纯文字也要收（没有富卡片时的退化路径）
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() { return "  手动打的答案  "; } } };
  const r = await tool.execute("id9", { question: "随便问", options: [{ label: "A" }] },
    undefined, undefined, ctx);
  assert.equal(r.content[0].text, "手动打的答案");
  passed++;
}

// 12. normalizeQuestions：过滤空题干/空 label，最多四题
{
  const qs = normalizeQuestions({
    questions: [
      { question: "  A  ", options: [{ label: " x " }, { label: "" }, {}] },
      { question: "   " },
      { question: "B" },
      { question: "C" },
      { question: "D" },
    ],
  });
  assert.ok(qs.length <= 4, "最多四题");
  assert.equal(qs[0].question, "A");
  assert.deepEqual(qs[0].options, [{ label: "x", description: "" }]);
  passed++;
}

// 13. formatAnswer：没有答案就是空串（调用方据此判断「没回答」）
{
  assert.equal(formatAnswer(null, []), "");
  assert.equal(formatAnswer({ answers: [] }, []), "");
  assert.equal(formatAnswer({ answers: [{ selected: [] }] }, [{}]), "");
  passed++;
}

// 14. 多选别名：模型写 multiSelect / multi 也要认成多选
{
  const qs = normalizeQuestions({
    questions: [
      { question: "A", options: [{ label: "x" }], multiSelect: true },
      { question: "B", options: [{ label: "y" }], multi: true },
      { question: "C", options: [{ label: "z" }] },
    ],
  });
  assert.equal(qs[0].multiple, true, "multiSelect 别名要认");
  assert.equal(qs[1].multiple, true, "multi 别名要认");
  assert.equal(qs[2].multiple, false, "没写就是单选");
  passed++;
}

// 15. 多选答案：多个选项要全部回传给模型（不能只留最后一个）
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() {
    return JSON.stringify({ answers: [{ selected: ["甲", "乙", "丙"], free: "" }] });
  } } };
  const r = await tool.execute("id10", {
    question: "选几个", multiple: true,
    options: [{ label: "甲" }, { label: "乙" }, { label: "丙" }],
  }, undefined, undefined, ctx);
  assert.equal(r.content[0].text, "甲、乙、丙");
  passed++;
}

// 16. 工具描述必须明确写出支持多选（模型靠这段判断能力，写漏了它会说「不支持」）
{
  stripEnv();
  const [tool] = load();
  assert.match(tool.description, /multi-select|multiple/i, "描述里要提到多选");
  const all = tool.promptGuidelines.join("\n");
  assert.match(all, /multiple:\s*true/i, "指引里要写清 multiple: true 怎么用");
  passed++;
}

console.log(`pi-ask unit gate OK: ${passed}/${passed} cases passed`);
