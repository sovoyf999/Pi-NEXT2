// Pure-Node unit gate for permission-extension.js.
//
// The host shell may export PI_APPROVE_* / PI_DENY_*; every case strips the
// whole prefix first and injects only what it intends to test.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modUrl = pathToFileURL(path.join(root, "permission-extension.js")).href;
const { default: register } = await import(modUrl);

let passed = 0;

function stripEnv() {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("PI_APPROVE_") || k.startsWith("PI_DENY_")) delete process.env[k];
  }
}

async function invoke(envOverrides, event, answer = true) {
  stripEnv();
  Object.assign(process.env, envOverrides);
  let handler = null;
  register({
    on(name, fn) {
      if (name === "tool_call") handler = fn;
    },
  });
  assert.equal(typeof handler, "function", "permission extension must register tool_call");

  const prompts = [];
  const ui = {
    async confirm(title, message, opts) {
      prompts.push({ title, message, opts });
      if (answer === "throw") throw new Error("ui channel closed");
      return answer;
    },
  };
  try {
    const res = await handler(event, { ui });
    return { res, prompts, threw: false };
  } catch (e) {
    return { res: undefined, prompts, threw: true, err: e };
  } finally {
    stripEnv();
  }
}

// 1. deny-all blocks before any UI is shown
{
  const r = await invoke({ PI_APPROVE_DENY: "1" }, { toolName: "bash", input: { command: "rm -rf x" } }, true);
  assert.equal(r.prompts.length, 0);
  assert.equal(r.res?.block, true);
  passed++;
}

// 2. per-tool deny blocks even with approvals on
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1", PI_DENY_EDIT: "1" },
    { toolName: "edit", input: { path: "a.js", oldText: "a", newText: "b" } }, true);
  assert.equal(r.prompts.length, 0);
  assert.equal(r.res?.block, true);
  passed++;
}

// 3. unknown tool name is fail-closed
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { input: { command: "x" } }, true);
  assert.equal(r.prompts.length, 0);
  assert.equal(r.res?.block, true);
  passed++;
}

// 4. bash confirmation shows the command and allowing does not block
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "echo hi" } }, true);
  assert.equal(r.prompts.length, 1);
  assert.match(r.prompts[0].title, /bash/);
  assert.equal(r.prompts[0].message, "echo hi");
  assert.equal(r.prompts[0].opts?.timeout, 120000);
  assert.equal(r.res, undefined);
  passed++;
}

// 5. denying a tool returns block with a readable reason
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "curl x" } }, false);
  assert.equal(r.prompts.length, 1);
  assert.equal(r.res?.block, true);
  assert.ok(r.res?.reason);
  passed++;
}

// 6. read is exempt when approvals are on
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "read", input: { path: "README.md" } }, false);
  assert.equal(r.prompts.length, 0);
  assert.equal(r.res, undefined);
  passed++;
}

// 7. PI_APPROVE_<TOOL>=0 exempts only that tool
{
  const a = await invoke({ PI_APPROVE_TOOLS: "1", PI_APPROVE_BASH: "0" },
    { toolName: "bash", input: { command: "ls" } }, false);
  assert.equal(a.prompts.length, 0);
  const b = await invoke({ PI_APPROVE_TOOLS: "1", PI_APPROVE_BASH: "0" },
    { toolName: "edit", input: { path: "a", oldText: "x", newText: "y" } }, false);
  assert.equal(b.prompts.length, 1);
  assert.equal(b.res?.block, true);
  passed++;
}

// 8. approvals off: no prompt (the high-risk "allow everything" switch)
{
  const r = await invoke({ PI_APPROVE_TOOLS: "0" }, { toolName: "write", input: { path: "a" } }, false);
  assert.equal(r.prompts.length, 0);
  assert.equal(r.res, undefined);
  passed++;
}

// 9. a closed UI channel must reject, never turn into silent allow
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "x" } }, "throw");
  assert.equal(r.prompts.length, 1);
  assert.equal(r.res, undefined);
  assert.equal(r.threw, true);
  passed++;
}

// 10. edit shows old/new text, not just the path
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" },
    { toolName: "edit", input: { path: "/w/a.js", oldText: "const a = 1;", newText: "const a = 2;" } }, false);
  assert.equal(r.prompts.length, 1);
  assert.match(r.prompts[0].message, /\/w\/a\.js/);
  assert.match(r.prompts[0].message, /-const a = 1;/);
  assert.match(r.prompts[0].message, /\+const a = 2;/);
  passed++;
}

// 11. write shows a content preview
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" },
    { toolName: "write", input: { path: "/w/b.txt", content: "hello world" } }, false);
  assert.equal(r.prompts.length, 1);
  assert.match(r.prompts[0].message, /hello world/);
  passed++;
}

// 12. a bash call without a command still prompts (no empty-command bypass)
{
  const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: {} }, false);
  assert.equal(r.prompts.length, 1);
  passed++;
}

console.log(`permission unit gate OK: ${passed}/${passed} cases passed`);
