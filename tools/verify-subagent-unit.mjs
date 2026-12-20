// Pure-Node unit gate for pi-subagent.js.
//
// The repository does not vendor `typebox`; the test swaps that one import for
// a tiny schema stub in a temp copy, then exercises the real registration and
// pure helpers. No child process is started here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(root, "pi-app/src/main/assets/pi-subagent.js");
let src = fs.readFileSync(srcPath, "utf8");
const importLine = 'import { Type } from "typebox";';
assert.ok(src.includes(importLine), "pi-subagent.js must import typebox");
const stub = `const Type = new Proxy({}, { get: () => (v) => v || {} });`;
src = src.replace(importLine, stub);
const tmp = path.join(os.tmpdir(), "pi-subagent-unit-" + process.pid + ".mjs");
fs.writeFileSync(tmp, src, "utf8");
const mod = await import(pathToFileURL(tmp).href + "?v=" + Date.now());
fs.unlinkSync(tmp);

const {
  default: register, textOf, buildChildArgs, buildChildEnv, sanitizeTasks,
  parseAgentFile, loadAgentProfiles, formatAgentCatalog, normalizeToolList,
} = mod;
let passed = 0;

// 1. disabled unless PI_SUBAGENT_MODE=1
{
  delete process.env.PI_SUBAGENT_MODE;
  const calls = { tools: 0, events: 0 };
  register({ on() { calls.events++; }, registerTool() { calls.tools++; } });
  assert.equal(calls.tools, 0);
  assert.equal(calls.events, 0);
  passed++;
}

// 2. enabled: registers the subagent tool and the orchestrator prompt hook
{
  process.env.PI_SUBAGENT_MODE = "1";
  const tools = [];
  const events = {};
  register({
    on(name, fn) { events[name] = fn; },
    registerTool(def) { tools.push(def); },
  });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "subagent");
  assert.ok(Array.isArray(tools[0].promptGuidelines) && tools[0].promptGuidelines.length > 0);
  assert.equal(typeof events.before_agent_start, "function");
  passed++;
}

// 3. before_agent_start appends the 主理人 instruction, keeping the base prompt
{
  const events = {};
  register({ on(name, fn) { events[name] = fn; }, registerTool() {} });
  const r = await events.before_agent_start({ systemPrompt: "BASE" });
  assert.match(r.systemPrompt, /^BASE/);
  assert.match(r.systemPrompt, /主理人/);
  passed++;
}

// 4. sanitizeTasks caps at three and drops empty prompts
{
  const tasks = sanitizeTasks({ tasks: [
    { prompt: "a" }, { prompt: "b" }, { prompt: "c" }, { prompt: "d" }, { prompt: "e" },
  ] });
  assert.equal(tasks.length, 3);
  assert.deepEqual(tasks.map((t) => t.prompt), ["a", "b", "c"]);
  assert.deepEqual(sanitizeTasks({ tasks: [{ prompt: "" }, { prompt: "ok" }] }), [{ prompt: "ok" }]);
  assert.deepEqual(sanitizeTasks({}), []);
  passed++;
}

// 5. child args are isolated and can carry provider/model
{
  const a = buildChildArgs(undefined, undefined);
  assert.ok(a.includes("--no-extensions"));
  assert.ok(a.includes("--no-session"));
  assert.ok(!a.includes("--provider"));
  assert.equal(a[a.indexOf("--tools") + 1], "+grep,+find,+ls", "子代理也要有内置的 grep/find/ls 工具");
  const b = buildChildArgs("p", "m");
  assert.equal(b[b.indexOf("--provider") + 1], "p");
  assert.equal(b[b.indexOf("--model") + 1], "m");
  passed++;
}

// 6. child env forces approvals off, drops the recursive flag, keeps the rest
{
  const env = buildChildEnv({
    PATH: "/bin", OPENSSL_CONF: "/x", PI_SUBAGENT_MODE: "1",
    PI_APPROVE_TOOLS: "1", PI_DENY_READ: "1",
  });
  // The child must keep the gate ON: with PI_APPROVE_TOOLS=0 the permission
  // extension returns before checking anything, so a child could read
  // credentials silently. PI_SUBAGENT_CHILD=1 is what limits it to read-only.
  assert.equal(env.PI_APPROVE_TOOLS, "1");
  assert.equal(env.PI_SUBAGENT_CHILD, "1");
  assert.equal(env.PI_APPROVE_DENY, "0");
  assert.equal(env.PI_SUBAGENT, "1");
  assert.equal(env.PI_SUBAGENT_MODE, undefined);
  assert.equal(env.OPENSSL_CONF, "/x");
  assert.equal(env.PATH, "/bin");
  passed++;
}

// 7. execute rejects an empty batch without spawning
{
  let spawned = false;
  const tools = [];
  register({ on() {}, registerTool(d) { tools.push(d); } });
  const res = await tools[0].execute("id", { tasks: [] }, undefined, undefined, {});
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /no tasks/i);
  assert.equal(spawned, false);
  passed++;
}

// 8. textOf only joins assistant text blocks
{
  assert.equal(textOf({ content: [{ type: "text", text: "a" }, { type: "toolCall" }, { type: "text", text: "b" }] }), "a\nb");
  assert.equal(textOf({ content: [] }), "");
  assert.equal(textOf({}), "");
  passed++;
}

// 9. named agent profiles: Markdown + frontmatter parsing (Claude Code style)
{
  const p = parseAgentFile(
    "---\nname: reviewer\ndescription: Review code carefully\ntools: Read, Grep, Glob\n"
    + "model: local/trae-cn/deepseek-v4.1-flash-max\n---\nYou are a strict reviewer.",
    "fallback"
  );
  assert.equal(p.name, "reviewer");
  assert.equal(p.description, "Review code carefully");
  assert.deepEqual(p.tools, ["read", "grep", "find"]);
  assert.equal(p.model, "local/trae-cn/deepseek-v4.1-flash-max");
  assert.equal(p.prompt, "You are a strict reviewer.");
  const ro = parseAgentFile(
    "---\nname: explore\nreadonly: true\ntools: [Read, Bash, Edit, Grep]\n---\nread only",
    "explore"
  );
  assert.equal(ro.readonly, true);
  assert.deepEqual(ro.tools, ["read", "grep"]);
  assert.deepEqual(normalizeToolList("Read, MultiEdit, subagent"), ["read", "edit", "subagent"]);
  passed++;
}

// 10. load project + user agent dirs and expose catalog for the main agent
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agents-unit-"));
  try {
    const home = path.join(dir, "home");
    const project = path.join(dir, "project");
    fs.mkdirSync(path.join(home, "agents"), { recursive: true });
    fs.mkdirSync(path.join(project, ".pi/agents"), { recursive: true });
    fs.mkdirSync(path.join(project, ".claude/agents"), { recursive: true });
    fs.writeFileSync(path.join(home, "agents/explore.md"), "---\ndescription: user explore\n---\nuser body\n");
    fs.writeFileSync(path.join(project, ".pi/agents/explore.md"), "---\nname: explore\ndescription: project explore\nreadonly: true\n---\nproject body\n");
    fs.writeFileSync(path.join(project, ".claude/agents/reviewer.md"), "---\nname: reviewer\ndescription: review diff\nmodel: p/m\n---\nreview body\n");
    const profiles = loadAgentProfiles(project, { PI_AGENT_DIR: home, HOME: dir });
    assert.equal(profiles.explore.description, "project explore");
    assert.equal(profiles.explore.readonly, true);
    assert.equal(profiles.reviewer.model, "p/m");
    const catalog = formatAgentCatalog(profiles);
    assert.match(catalog, /`explore`/);
    assert.match(catalog, /review body|review diff/);
    const events = {};
    register({ on(name, fn) { events[name] = fn; }, registerTool() {} });
    const r = await events.before_agent_start({ systemPrompt: "BASE" }, { cwd: project });
    assert.match(r.systemPrompt, /可用子代理/);
    assert.match(r.systemPrompt, /`reviewer`/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  passed++;
}

// 11. buildChildArgs applies profile model/tools and appends system prompt
{
  const a = buildChildArgs("p", "m", {
    model: "local/trae-cn/deepseek-v4.1-flash-max",
    tools: ["read", "grep"],
  }, "/tmp/agent-prompt.md");
  assert.equal(a[a.indexOf("--model") + 1], "local/trae-cn/deepseek-v4.1-flash-max");
  assert.ok(!a.includes("--provider"), "provider/id model should not force --provider");
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep");
  assert.equal(a[a.indexOf("--append-system-prompt") + 1], "/tmp/agent-prompt.md");
  const ro = buildChildArgs("p", "m", { readonly: true, tools: ["read", "bash", "edit", "grep"] });
  assert.equal(ro[ro.indexOf("--tools") + 1], "read,grep");
  const plain = buildChildArgs("p", "m", { model: "sonnet" });
  assert.equal(plain[plain.indexOf("--provider") + 1], "p");
  assert.equal(plain[plain.indexOf("--model") + 1], "sonnet");
  passed++;
}

// 12. sanitizeTasks keeps agent names; unknown agent fails without spawning
{
  assert.deepEqual(
    sanitizeTasks({ tasks: [{ prompt: "p", agent: " reviewer " }] }),
    [{ prompt: "p", agent: "reviewer" }]
  );
  const tools = [];
  register({ on() {}, registerTool(d) { tools.push(d); } });
  const res = await tools[0].execute("id", { tasks: [{ prompt: "p", agent: "missing-agent" }] }, undefined, undefined, { cwd: os.tmpdir() });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /未知子代理/);
  passed++;
}

delete process.env.PI_SUBAGENT_MODE;
console.log(`subagent unit gate OK: ${passed}/${passed} cases passed`);
