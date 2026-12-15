// Pure-Node unit gate for pi-ask.js（ask_user 工具）。
//
// 这里不打桩整个 Pi，只提供 registerTool / on 的最小形状，然后直接调 execute，
// 用假 ctx.ui 记录问了什么、回答是什么。重点是四条边界：
//   1. 子代理里不注册（否则会挂到超时）
//   2. 有选项走 select，没选项走 input
//   3. 用户取消/超时要返回「没回答」，不能当成同意
//   4. 选项里的说明不能污染回给模型的答案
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

const { default: register, buildSelectOptions } = mod;
let passed = 0;

function stripEnv() {
  delete process.env.PI_SUBAGENT_CHILD;
}

/** 注册一次，拿回工具定义。 */
function load() {
  const tools = [];
  register({
    on() {},
    registerTool(def) { tools.push(def); },
  });
  return tools;
}

// 1. 子代理里不注册
{
  stripEnv();
  process.env.PI_SUBAGENT_CHILD = "1";
  const tools = load();
  assert.equal(tools.length, 0, "子代理里不该注册 ask_user");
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

// 3. 有选项 → 走 select，并把说明并进选项文字
{
  stripEnv();
  const [tool] = load();
  const seen = {};
  const ctx = {
    ui: {
      async select(title, options, opts) {
        seen.title = title;
        seen.options = options;
        seen.timeout = opts && opts.timeout;
        return options[1];
      },
    },
  };
  const r = await tool.execute("id1", {
    question: "用哪个颜色？",
    options: [{ label: "红" }, { label: "蓝", description: "更沉稳" }],
  }, undefined, undefined, ctx);
  assert.equal(seen.title, "用哪个颜色？");
  assert.deepEqual(seen.options, ["红", "蓝：更沉稳"]);
  assert.ok(seen.timeout > 0, "必须带超时，否则会永远挂着");
  // 回给模型的应当是纯选项文字，不带说明尾巴
  assert.equal(r.content[0].text, "蓝");
  passed++;
}

// 4. 没选项 → 走 input，返回用户输入
{
  stripEnv();
  const [tool] = load();
  let asked = "";
  const ctx = { ui: { async input(title) { asked = title; return "  用 macOS 风格  "; } } };
  const r = await tool.execute("id2", { question: "什么风格？" }, undefined, undefined, ctx);
  assert.match(asked, /什么风格/);
  assert.equal(r.content[0].text, "用 macOS 风格");
  passed++;
}

// 5. 用户取消 select → 明确告诉模型「没回答」，不是同意
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async select() { return undefined; } } };
  const r = await tool.execute("id3", { question: "继续吗？", options: [{ label: "是" }] },
    undefined, undefined, ctx);
  assert.match(r.content[0].text, /没有回答/);
  assert.equal(r.isError, undefined);
  passed++;
}

// 6. 用户输入空串 → 同样算没回答
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async input() { return "   "; } } };
  const r = await tool.execute("id4", { question: "名字？" }, undefined, undefined, ctx);
  assert.match(r.content[0].text, /没有回答/);
  passed++;
}

// 7. 空问题直接报错，不弹面板
{
  stripEnv();
  const [tool] = load();
  let called = false;
  const ctx = { ui: { async select() { called = true; return "x"; } } };
  const r = await tool.execute("id5", { question: "   " }, undefined, undefined, ctx);
  assert.equal(called, false);
  assert.equal(r.isError, true);
  passed++;
}

// 8. UI 抛异常要变成工具错误，不能把整轮打断成未捕获异常
{
  stripEnv();
  const [tool] = load();
  const ctx = { ui: { async select() { throw new Error("通道已关闭"); } } };
  const r = await tool.execute("id6", { question: "在吗？", options: [{ label: "在" }] },
    undefined, undefined, ctx);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /通道已关闭/);
  passed++;
}

// 9. buildSelectOptions：过滤空 label、压掉超长说明
{
  const opts = buildSelectOptions({
    options: [{ label: "  A  " }, { label: "" }, {}, { label: "B", description: "x".repeat(200) }],
  });
  assert.equal(opts.length, 2);
  assert.equal(opts[0], "A");
  assert.ok(opts[1].startsWith("B："));
  passed++;
}

console.log(`pi-ask unit gate OK: ${passed}/${passed} cases passed`);
