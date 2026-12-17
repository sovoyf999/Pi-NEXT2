// Function-level gate for the local governance extension and the new hard
// guards in permission-extension.js. Pure Node: no Pi, no gh, no Android.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;

async function loadPiGovernance() {
  const src = fs.readFileSync(path.join(root, "pi-app/src/main/assets/pi-governance.js"), "utf8");
  const tmp = path.join(os.tmpdir(), `pi-governance-unit-${process.pid}-${Date.now()}.mjs`);
  fs.writeFileSync(tmp, src, "utf8");
  try {
    return await import(pathToFileURL(tmp).href);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* keep working */ }
  }
}

const mod = await loadPiGovernance();
const { dangerOf, protectedPathHit, evaluateSettle } = mod;

function assertDanger(cmd, expected) {
  assert.equal(dangerOf("bash", { command: cmd }), expected, `dangerOf failed for: ${cmd}`);
}

// 1. destructive shell guard
assertDanger("rm -rf /", "禁止 rm -rf 根目录或主目录");
assertDanger("sudo rm -rf $HOME", "禁止 rm -rf 根目录或主目录");
assertDanger("git reset --hard", "禁止 git reset --hard（用 git restore 指定文件）");
assertDanger("git push origin main", "禁止直接推送 main/master，请先走 PR");
assertDanger("git push origin HEAD:refs/heads/master", "禁止直接推送 main/master，请先走 PR");
assertDanger("git push --force-with-lease origin feature", "禁止 git push --force");
assert.equal(dangerOf("bash", { command: "echo rm -rf / && git status" }), "");
passed++;

// 2. gh pr merge is blocked only in github mode
{
  const saved = process.env.PI_GOVERNANCE_MODE;
  delete process.env.PI_GOVERNANCE_MODE;
  assert.equal(dangerOf("bash", { command: "gh pr merge 123 --squash" }), "");
  process.env.PI_GOVERNANCE_MODE = "github";
  assert.equal(dangerOf("bash", { command: "gh pr merge 123 --squash" }),
    "github 模式下禁止 Agent 无人值守 gh pr merge");
  if (saved == null) delete process.env.PI_GOVERNANCE_MODE;
  else process.env.PI_GOVERNANCE_MODE = saved;
  passed++;
}

// 3. protected governance files require explicit authorization
async function assertProtected(tool, input) {
  // 护栏只在治理仓库里生效（别的项目有自己的 tools/ 目录），
  // 所以这里显式传仓库根目录作为 cwd。
  const hit = protectedPathHit(tool, input, root);
  assert.ok(hit, `protectedPathHit failed for: ${JSON.stringify(input)}`);
  const hooks = {};
  mod.default({ on(name, fn) { hooks[name] = fn; } });
  const res = await hooks.tool_call({ toolName: tool, input }, {});
  assert.equal(res && res.block, true, `tool_call did not block protected path: ${hit}`);
}
await assertProtected("edit", { path: "AGENTS.md" });
await assertProtected("write", { path: "tools/frozen-manifest.json" });
await assertProtected("edit", { path: ".github/workflows/ci.yml" });
await assertProtected("bash", { command: "tee .claude/settings.json < x" });
assert.equal(protectedPathHit("edit", { path: "pi-app/src/main/assets/app.js" }), "");
passed++;

// 4. Stop hook feedback loop is bounded
{
  const first = evaluateSettle({ loop_limit: 2, count: 0, boardFeedback: "待办 A" });
  assert.equal(first.continue, true);
  assert.match(first.feedback, /第 1\/2 轮/);
  const second = evaluateSettle({ loop_limit: 2, count: 1, gateFailures: [{ message: "gate failed" }] });
  assert.equal(second.continue, true);
  const exhausted = evaluateSettle({ loop_limit: 2, count: 2, boardFeedback: "待办 A" });
  assert.equal(exhausted.continue, false);
  assert.equal(exhausted.exhausted, true);
  assert.match(exhausted.feedback, /loop_limit=2/);
  assert.equal(evaluateSettle({ count: 0, boardFeedback: "", gateFailures: [], gitFeedback: "" }).continue, false);
  passed++;
}

// 5. registration injects governance contract and registers tool_call + settle hooks
//    cwd 用临时项目目录：门禁会在项目里写 .pi/reviews 审计归档，
//    绝不能污染真实仓库（之前就踩过，真实 .pi/reviews 里多了两份测试归档）。
{
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), "gov-unit-proj-"));
  fs.mkdirSync(path.join(proj, ".pi"));
  fs.writeFileSync(path.join(proj, ".pi/board.md"), "- [ ] [agent:ready] [claimed] 测试任务\n");
  try {
    const hooks = {};
    mod.default({ on(name, fn) { hooks[name] = fn; } });
    assert.equal(typeof hooks.before_agent_start, "function");
    assert.equal(typeof hooks.tool_call, "function");
    assert.equal(typeof hooks.agent_before_settle, "function");
    globalThis.__piGovernanceReadFile = (p) => (String(p).endsWith("board.md")
      ? "- [ ] [agent:ready] [claimed] 测试任务" : "");
    globalThis.__piGovernanceRunGate = (kind) => {
      if (kind === "run-gate") return { ok: true };
      return null;
    };
    const r = await hooks.before_agent_start({ systemPrompt: "BASE" }, { cwd: proj });
    assert.match(r.systemPrompt, /BASE/);
    assert.match(r.systemPrompt, /本地治理工作流/);
    const blocked = await hooks.tool_call({ toolName: "bash", input: { command: "git push origin main" } }, { cwd: proj });
    assert.equal(blocked.block, true);
    const settled = await hooks.agent_before_settle({ entries: [] }, { cwd: proj });
    assert.equal(settled.continue, true);
    assert.match(settled.entries[0].content, /治理收工门禁未通过/);
    assert.ok(fs.readdirSync(path.join(proj, ".pi/reviews")).some((f) => f.endsWith(".md")),
      "审计归档应写在项目自己的 .pi/reviews 下");
  } finally {
    delete globalThis.__piGovernanceReadFile;
    delete globalThis.__piGovernanceRunGate;
    fs.rmSync(proj, { recursive: true, force: true });
  }
  passed++;
}

// 6. permission extension still rejects credentials and unknown tools, and
//    the copied asset is byte-identical to the source.
{
  const src = fs.readFileSync(path.join(root, "permission-extension.js"), "utf8");
  const asset = fs.readFileSync(path.join(root, "pi-app/src/main/assets/pi-permission.js"), "utf8");
  assert.equal(src, asset, "permission-extension.js and packaged copy diverged");
  const tmp = path.join(os.tmpdir(), `permission-gov-unit-${process.pid}.mjs`);
  fs.writeFileSync(tmp, src, "utf8");
  const { default: register } = await import(pathToFileURL(tmp).href);
  fs.unlinkSync(tmp);
  let handler;
  register({ on(name, fn) { if (name === "tool_call") handler = fn; } });
  assert.equal(typeof handler, "function");
  process.env.PI_APPROVE_TOOLS = "1";
  const a = await handler({ toolName: "read", input: { path: ".pi/agent/auth.json" } }, { ui: { confirm: async () => true } });
  assert.equal(a.block, true);
  const b = await handler({ input: {} }, { ui: { confirm: async () => true } });
  assert.equal(b.block, true);
  process.env.PI_SUBAGENT_CHILD = "1";
  const c = await handler({ toolName: "write", input: { path: "a" } }, { ui: { confirm: async () => true } });
  assert.equal(c.block, true);
  delete process.env.PI_APPROVE_TOOLS;
  delete process.env.PI_SUBAGENT_CHILD;
  passed++;
}

console.log(`governance unit gate OK: ${passed}/${passed} cases passed`);
