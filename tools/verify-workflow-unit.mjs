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

console.log(`pi-workflow unit gate OK: ${passed}/${passed} cases passed`);
