// pi-todo.js / pi-plan.js 的函数级门禁。
//
// 两个扩展都是从 Claude Code 的工作流搬过来的，语义一旦走样就会变成
// 「模型以为自己在跟踪进度，其实什么都没记」。这里逐条钉住关键行为：
//   todo：全量提交、全完成清盘、验证提醒、状态归一
//   plan：只读工具集、记住原工具集、恢复不越权
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");

/** 把 typebox 换成一个最小的 schema 桩，再把模块拷到临时目录加载。 */
async function loadModule(name, extraStub) {
  const src = fs.readFileSync(path.join(ASSETS, name), "utf8");
  const importLine = 'import { Type } from "typebox";';
  assert.ok(src.includes(importLine), `${name} must import typebox`);
  const stub = `const Type = new Proxy({}, { get: () => (v) => v || {} });`;
  const patched = src.replace(importLine, stub + (extraStub || ""));
  const tmp = path.join(os.tmpdir(), name.replace(/\W/g, "_") + "-" + process.pid + ".mjs");
  fs.writeFileSync(tmp, patched, "utf8");
  const mod = await import(pathToFileURL(tmp).href + "?v=" + Date.now());
  fs.unlinkSync(tmp);
  return mod;
}

let passed = 0;

// ---------------- todo ----------------
{
  const todo = await loadModule("pi-todo.js");
  const {
    normalizeTodos, summaryOf, needsVerificationNudge,
    readTodos, writeTodos, clearTodos, storePath,
  } = todo;

  // 1. 状态归一：乱写的状态落到 pending，不认识的字段丢掉
  {
    const out = normalizeTodos([
      { content: "  跑测试  ", activeForm: "正在跑测试", status: "completed" },
      { content: "改代码", status: "DONE" },
      { content: "   " },
      null,
    ]);
    assert.equal(out.length, 2);
    assert.equal(out[0].content, "跑测试");
    assert.equal(out[0].status, "completed");
    assert.equal(out[1].status, "pending", "不认识的状态要落到 pending");
    assert.equal(out[1].activeForm, "改代码", "没给 activeForm 就用 content");
    passed++;
  }

  // 2. 摘要数得对
  {
    const s = summaryOf([
      { status: "completed" }, { status: "in_progress" }, { status: "pending" },
    ]);
    assert.deepEqual(s, { total: 3, done: 1, doing: 1, pending: 1 });
    passed++;
  }

  // 3. 验证提醒：全完成 + ≥3 项 + 没有验证项 → 提醒
  {
    const nudge = needsVerificationNudge([
      { content: "改 A", status: "completed" },
      { content: "改 B", status: "completed" },
      { content: "改 C", status: "completed" },
    ]);
    assert.equal(nudge, true, "3 项全完成却没有验证步骤，必须提醒");
    passed++;
  }

  // 4. 有验证项就不提醒
  {
    const nudge = needsVerificationNudge([
      { content: "改 A", status: "completed" },
      { content: "改 B", status: "completed" },
      { content: "跑测试验证", status: "completed" },
    ]);
    assert.equal(nudge, false);
    passed++;
  }

  // 5. 没全完成不提醒；少于 3 项也不提醒
  {
    assert.equal(needsVerificationNudge([
      { content: "A", status: "completed" },
      { content: "B", status: "completed" },
      { content: "C", status: "in_progress" },
    ]), false);
    assert.equal(needsVerificationNudge([
      { content: "A", status: "completed" },
      { content: "B", status: "completed" },
    ]), false);
    passed++;
  }

  // 6. 落盘 → 读回，路径跟着 PI_AGENT_DIR 走
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "todo-test-"));
    const env = { PI_AGENT_DIR: dir };
    const file = storePath(env);
    assert.equal(file, path.join(dir, "todos.json"));
    const todos = normalizeTodos([{ content: "写文档", status: "pending" }]);
    assert.equal(writeTodos(file, todos), true);
    assert.deepEqual(readTodos(file), todos);
    assert.equal(clearTodos(file), true);
    assert.deepEqual(readTodos(file), [], "清掉之后读回来必须是空");
    fs.rmSync(dir, { recursive: true, force: true });
    passed++;
  }

  // 7. 工具注册：名字、参数形状、描述里必须提到「发全量」
  {
    delete process.env.PI_SUBAGENT_CHILD;
    const tools = [];
    todo.default({ on() {}, registerTool(d) { tools.push(d); } });
    const t = tools.find((x) => x.name === "todo_write");
    assert.ok(t, "必须注册 todo_write");
    assert.match(t.description, /COMPLETE list/i, "描述里要写清是发全量");
    assert.ok(t.promptGuidelines.some((g) => /whole list|complete/i.test(g)));
    passed++;
  }

  // 8. 子代理里不注册
  {
    process.env.PI_SUBAGENT_CHILD = "1";
    const tools = [];
    todo.default({ on() {}, registerTool(d) { tools.push(d); } });
    assert.equal(tools.length, 0);
    delete process.env.PI_SUBAGENT_CHILD;
    passed++;
  }
}

// ---------------- plan ----------------
{
  const plan = await loadModule("pi-plan.js");
  const { planTools, readState, writeState, clearState, statePath, READ_ONLY } = plan;

  // 9. 只读集合里不能出现能改文件/跑命令的工具
  {
    for (const bad of ["bash", "write", "edit", "powershell"]) {
      assert.ok(!READ_ONLY.includes(bad), `${bad} 不能出现在只读集合里`);
    }
    for (const ok of ["read", "grep", "find", "ls"]) {
      assert.ok(READ_ONLY.includes(ok), `${ok} 应该在只读集合里`);
    }
    passed++;
  }

  // 10. 计划模式下工具集被收窄，且两个模式开关始终在
  {
    const all = ["bash", "read", "write", "grep", "edit", "ls"];
    const tools = planTools(all, all);
    assert.deepEqual(tools.sort(), ["enter_plan_mode", "exit_plan_mode", "grep", "ls", "read"].sort());
    assert.ok(!tools.includes("bash"));
    assert.ok(!tools.includes("write"));
    passed++;
  }

  // 11. 用户本来关掉的只读工具不该被偷偷打开
  {
    // 用户在进入计划模式前就把 grep 关了
    const prev = ["bash", "read", "write", "ls"];
    const all = ["bash", "read", "write", "grep", "ls"];
    const tools = planTools(prev, all);
    assert.ok(!tools.includes("grep"), "原工具集里没有 grep，计划模式也不该给");
    assert.ok(tools.includes("read"));
    passed++;
  }

  // 12. 状态落盘/读回/清除
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-test-"));
    const env = { PI_AGENT_DIR: dir };
    const file = statePath(env);
    assert.equal(writeState(file, { active: true, previousTools: ["bash", "read"], since: 1 }), true);
    const back = readState(file);
    assert.equal(back.active, true);
    assert.deepEqual(back.previousTools, ["bash", "read"]);
    assert.equal(clearState(file), true);
    assert.equal(readState(file), null);
    fs.rmSync(dir, { recursive: true, force: true });
    passed++;
  }

  // 13. 进入计划模式真的会调 setActiveTools；退出时按记录恢复，不是恢复成全部
  {
    delete process.env.PI_SUBAGENT_CHILD;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-live-"));
    process.env.PI_AGENT_DIR = dir;
    const all = ["bash", "read", "write", "grep", "ls", "enter_plan_mode", "exit_plan_mode"];
    const calls = [];
    let active = all.slice();
    const tools = [];
    plan.default({
      on() {},
      registerTool(d) { tools.push(d); },
      getAllTools() { return all.slice(); },
      setActiveTools(list) { active = list.slice(); calls.push(list.slice()); },
    });
    const enter = tools.find((t) => t.name === "enter_plan_mode");
    const exit = tools.find((t) => t.name === "exit_plan_mode");
    assert.ok(enter && exit, "两个工具都要注册");

    await enter.execute("e1", {}, undefined, undefined, { ui: {} });
    assert.ok(!active.includes("bash"), "进入后 bash 应被收走");
    assert.ok(active.includes("read"), "进入后 read 保留");

    // 退出时用户不批准 → 工具集不变
    const ctxNo = { ui: { async select() { return "不批准，继续改方案"; } } };
    const r1 = await exit.execute("e2", { plan: "先改 A 再改 B" }, undefined, undefined, ctxNo);
    assert.equal(r1.details.approved, false);
    assert.ok(!active.includes("bash"), "不批准就不该恢复工具");

    // 批准 → 恢复成进入前的集合
    const ctxYes = { ui: { async select() { return "批准，开始执行"; } } };
    const r2 = await exit.execute("e3", { plan: "先改 A 再改 B" }, undefined, undefined, ctxYes);
    assert.equal(r2.details.approved, true);
    assert.deepEqual(active.sort(), all.slice().sort(), "批准后应恢复原工具集");
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.PI_AGENT_DIR;
    passed++;
  }

  // 14. 空方案直接报错，不弹确认
  {
    delete process.env.PI_SUBAGENT_CHILD;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-empty-"));
    process.env.PI_AGENT_DIR = dir;
    const tools = [];
    let asked = false;
    plan.default({
      on() {}, registerTool(d) { tools.push(d); },
      getAllTools() { return ["read"]; }, setActiveTools() {},
    });
    const exit = tools.find((t) => t.name === "exit_plan_mode");
    const r = await exit.execute("e4", { plan: "   " }, undefined, undefined,
      { ui: { async select() { asked = true; return "批准，开始执行"; } } });
    assert.equal(r.isError, true);
    assert.equal(asked, false, "空方案不该弹确认");
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.PI_AGENT_DIR;
    passed++;
  }
}

// ---------------- discipline ----------------
{
  const src = fs.readFileSync(path.join(ASSETS, "pi-discipline.js"), "utf8");
  const tmp = path.join(os.tmpdir(), "pi-discipline-" + process.pid + ".mjs");
  fs.writeFileSync(tmp, src, "utf8");
  const disc = await import(pathToFileURL(tmp).href + "?v=" + Date.now());
  fs.unlinkSync(tmp);

  // 15. 调用签名：键序无关、参数不同即不同（循环检测靠它）
  {
    const a = disc.callSig("edit", { path: "x", edits: [1] });
    const b = disc.callSig("edit", { edits: [1], path: "x" });
    assert.equal(a, b, "键序不同应算同一调用");
    assert.notEqual(a, disc.callSig("edit", { path: "y", edits: [1] }));
    assert.notEqual(a, disc.callSig("write", { path: "x", edits: [1] }));
    passed++;
  }

  // 16. 每轮注入的状态块
  {
    assert.equal(disc.stateText([], []), "", "没有待办也没有改动时不该塞废话");
    const t = disc.stateText(
      [
        { content: "改 A", status: "completed" },
        { content: "跑测试", status: "in_progress" },
      ],
      ["a.js"]
    );
    assert.ok(t.includes("待办 1/2"));
    assert.ok(t.includes("[x] 改 A"));
    assert.ok(t.includes("[>] 跑测试"));
    assert.ok(t.includes("本会话已修改文件：a.js"));
    passed++;
  }

  // 17. 没 read 过的文件禁止 edit；read 之后放行；write 新建的视为已读
  {
    delete process.env.PI_SUBAGENT_CHILD;
    const handlers = {};
    disc.default({
      on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
      registerTool() {},
    });
    assert.ok(handlers.tool_call && handlers.tool_call.length, "必须挂 tool_call");
    const tc = handlers.tool_call[0];
    const ctx = { cwd: "/work" };

    const blocked = await tc({ toolName: "edit", input: { path: "a.js", edits: [] } }, ctx);
    assert.ok(blocked && blocked.block === true, "没读过就 edit 必须拦截");
    assert.ok(/read/.test(blocked.reason || ""), "拦截理由要告诉模型先 read");

    await tc({ toolName: "read", input: { path: "a.js" } }, ctx);
    const ok = await tc({ toolName: "edit", input: { path: "a.js", edits: [] } }, ctx);
    assert.equal(ok, undefined, "read 过就放行");

    // 绝对路径和相对路径指向同一文件也要认
    await tc({ toolName: "read", input: { path: "/work/b.js" } }, ctx);
    const okAbs = await tc({ toolName: "edit", input: { path: "b.js", edits: [] } }, ctx);
    assert.equal(okAbs, undefined, "绝对路径读过，相对路径也该放行");

    // write 新建的文件可以继续 edit
    await tc({ toolName: "write", input: { path: "new.js" } }, ctx);
    const okWrite = await tc({ toolName: "edit", input: { path: "new.js", edits: [] } }, ctx);
    assert.equal(okWrite, undefined, "write 新建的文件视为已读");
    passed++;
  }

  // 18. 同一只读调用连续 4 次 → 提示；写操作不计数；新一轮重置；报错仍提示
  {
    delete process.env.PI_SUBAGENT_CHILD;
    const handlers = {};
    const src2 = fs.readFileSync(path.join(ASSETS, "pi-discipline.js"), "utf8");
    const tmp2 = path.join(os.tmpdir(), "pi-discipline2-" + process.pid + ".mjs");
    fs.writeFileSync(tmp2, src2, "utf8");
    const disc2 = await import(pathToFileURL(tmp2).href + "?v=" + Date.now());
    fs.unlinkSync(tmp2);
    disc2.default({
      on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
      registerTool() {},
    });
    const tc = handlers.tool_call[0];
    const rt = handlers.tool_result[0];
    const ctx = { cwd: "/work" };
    const same = { command: "ls" };
    for (let i = 0; i < 3; i++) await tc({ toolName: "bash", input: same }, ctx);
    const r3 = await rt({ toolName: "bash", input: same, content: [{ type: "text", text: "out" }], isError: false });
    assert.equal(r3, undefined, "第 3 次相同调用还不该提示");
    await tc({ toolName: "bash", input: same }, ctx);
    const r4 = await rt({ toolName: "bash", input: same, content: [{ type: "text", text: "out" }], isError: false });
    assert.ok(r4 && Array.isArray(r4.content) && r4.content.length === 2, "第 4 次相同调用要追加提示");
    assert.ok(/不要重复/.test(r4.content[1].text), "提示要说不要重复");

    // 新一轮（before_agent_start）清空本轮只读调用计数。
    await handlers.before_agent_start[0]({ systemPrompt: "BASE" });
    const reset = await tc({ toolName: "bash", input: same }, ctx);
    const rr = await rt({ toolName: "bash", input: same, content: [{ type: "text", text: "x" }], isError: false });
    assert.equal(rr, undefined, "新一轮只读调用应从 1 开始计数");
    assert.equal(reset, undefined);

    // 写操作/未知工具不参与重复只读提醒。
    for (let i = 0; i < 4; i++) await tc({ toolName: "write", input: { path: "x", content: "y" } }, ctx);
    const rw = await rt({ toolName: "write", input: { path: "x", content: "y" }, content: [{ type: "text", text: "ok" }], isError: false });
    assert.equal(rw, undefined, "写操作即使连续 4 次也不该触发只读重复提示");

    // 不同参数不会触发重复提示。
    const other = { command: "pwd" };
    await tc({ toolName: "bash", input: other }, ctx);
    const rOther = await rt({ toolName: "bash", input: other, content: [{ type: "text", text: "x" }], isError: false });
    assert.equal(rOther, undefined, "不同调用不该加提示");

    // 报错要给提示。
    await tc({ toolName: "bash", input: { command: "bad" } }, ctx);
    const re = await rt({ toolName: "bash", input: { command: "bad" }, content: [{ type: "text", text: "err" }], isError: true });
    assert.ok(re && re.content.length === 2 && /工具返回了错误/.test(re.content[1].text), "报错要追加提示");
    passed++;
  }

  // 19. before_agent_start 追加【工作纪律】+ 当前状态（待办从磁盘读）
  {
    delete process.env.PI_SUBAGENT_CHILD;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disc-state-"));
    process.env.PI_AGENT_DIR = dir;
    fs.writeFileSync(path.join(dir, "todos.json"), JSON.stringify([
      { content: "改 A", activeForm: "改 A", status: "completed" },
      { content: "跑测试", activeForm: "跑测试", status: "pending" },
    ]), "utf8");
    const handlers = {};
    disc.default({
      on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
      registerTool() {},
    });
    const r = await handlers.before_agent_start[0]({ systemPrompt: "BASE" });
    assert.ok(r.systemPrompt.startsWith("BASE"), "要在原系统提示词后面追加");
    assert.ok(r.systemPrompt.includes("【工作纪律】"), "必须带工作纪律");
    assert.ok(r.systemPrompt.includes("待办 1/2"), "必须带当前待办状态");
    assert.ok(r.systemPrompt.includes("[ ] 跑测试"));
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.PI_AGENT_DIR;
    passed++;
  }
}

console.log(`pi-workflow unit gate OK: ${passed}/${passed} cases passed`);
