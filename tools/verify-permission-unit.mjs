// Pure-Node unit gate for permission-extension.js.
//
// The host shell may export PI_APPROVE_* / PI_DENY_*; every case strips the
// whole prefix first and injects only what it intends to test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modUrl = pathToFileURL(path.join(root, "permission-extension.js")).href;
const {
  default: register, parsePermissionRules, loadPermissionRules,
  matchPermissionPattern, evaluatePermissionRules, permissionSubject,
  normalizeCommand,
} = await import(modUrl);

let passed = 0;

function stripEnv() {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("PI_APPROVE_") || k.startsWith("PI_DENY_")
      || k === "PI_AGENT_DIR" || k === "PI_SUBAGENT_CHILD") delete process.env[k];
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

// 13. permission rules: parse OpenCode/Claude-style config + glob matching
{
  const parsed = parsePermissionRules(JSON.stringify({
    permission: {
      bash: { "*": "ask", "git status": "allow", "rm *": "deny" },
      edit: "ask",
      read: "allow",
    },
  }));
  assert.deepEqual(parsed.bash, { "*": "ask", "git status": "allow", "rm *": "deny" });
  assert.equal(parsed.edit, "ask");
  assert.equal(parsed.read, "allow");
  assert.deepEqual(parsePermissionRules("{bad json"), {});
  assert.equal(matchPermissionPattern("git *", "git push origin"), true);
  assert.equal(matchPermissionPattern("git status", "git status --short"), false);
  assert.equal(matchPermissionPattern("src/**/*.js", "src/a/b/c.js"), true);
  assert.equal(permissionSubject("bash", { command: "git status" }), "git status");
  assert.equal(permissionSubject("edit", { path: "src/a.js" }), "src/a.js");
  passed++;
}

// 14. permission rules: exact pattern wins over wildcard, deny beats allow
{
  const rules = { bash: { "*": "ask", "git status": "allow", "git *": "deny" } };
  assert.equal(evaluatePermissionRules(rules, "bash", { command: "git status" }).action, "allow");
  assert.equal(evaluatePermissionRules(rules, "bash", { command: "git push" }).action, "deny");
  assert.equal(evaluatePermissionRules(rules, "bash", { command: "ls" }).action, "ask");
  assert.equal(evaluatePermissionRules(rules, "read", { path: "a" }).action, "none");
  passed++;
}

// 15-19 use a real temp permissions.json via PI_AGENT_DIR
{
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "perm-rules-"));
  try {
    fs.writeFileSync(path.join(cfg, "permissions.json"), JSON.stringify({
      permission: {
        bash: { "*": "ask", "git status": "allow", "rm *": "deny", "npm publish": "ask" },
        edit: { "src/**": "allow", "*.env": "deny" },
      },
    }));

// 15. deny rule blocks even when tool approvals are off, with no prompt
    const r15 = await invoke({ PI_AGENT_DIR: cfg, PI_APPROVE_TOOLS: "0" },
      { toolName: "bash", input: { command: "rm tmp.txt" } }, true);
    assert.equal(r15.prompts.length, 0);
    assert.equal(r15.res?.block, true);
    assert.match(r15.res?.reason || "", /权限规则拒绝/);

// 16. allow rule skips the confirmation even when approvals are on
    const r16 = await invoke({ PI_AGENT_DIR: cfg, PI_APPROVE_TOOLS: "1" },
      { toolName: "bash", input: { command: "git status" } }, false);
    assert.equal(r16.prompts.length, 0);
    assert.equal(r16.res, undefined);

// 17. ask rule forces a prompt even when global approvals are off
    const r17 = await invoke({ PI_AGENT_DIR: cfg, PI_APPROVE_TOOLS: "0" },
      { toolName: "bash", input: { command: "npm publish" } }, false);
    assert.equal(r17.prompts.length, 1);
    assert.equal(r17.res?.block, true);

// 18. project .pi/permissions.json overrides the user config
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "perm-proj-"));
    try {
      fs.mkdirSync(path.join(project, ".pi"), { recursive: true });
      fs.writeFileSync(path.join(project, ".pi/permissions.json"), JSON.stringify({
        permission: { edit: "allow", bash: { "rm *": "ask" } },
      }));
      const merged = loadPermissionRules({ PI_AGENT_DIR: cfg }, project);
      assert.equal(merged.edit, "allow");
      assert.equal(merged.bash["rm *"], "ask");
      assert.equal(merged.bash["git status"], "allow");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }

// 19. an allow rule can never widen the subagent child read-only set
    const r19 = await invoke({ PI_AGENT_DIR: cfg, PI_APPROVE_TOOLS: "1", PI_SUBAGENT_CHILD: "1" },
      { toolName: "bash", input: { command: "git status" } }, true);
    assert.equal(r19.prompts.length, 0);
    assert.equal(r19.res?.block, true);
    assert.match(r19.res?.reason || "", /只读/);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
  passed++;
  passed++;
  passed++;
  passed++;
  passed++;
}

// 20. normalizeCommand: quotes / $IFS / variable indirection are folded
{
  assert.equal(normalizeCommand('"r"m -rf /'), "rm -rf /");
  assert.equal(normalizeCommand("r\\'m -rf /"), "rm -rf /");
  assert.equal(normalizeCommand("rm$IFS -rf$IFS /"), "rm -rf /");
  assert.equal(normalizeCommand("rm${IFS} -rf${IFS} /"), "rm -rf /");
  assert.equal(normalizeCommand("X=rm; $X -rf /"), "rm -rf /");
  assert.equal(normalizeCommand("X=git; $X push --force"), "git push --force");
  passed++;
}

// 21. hard guard blocks the quoted / $IFS / indirection bypass forms
{
  const bad = [
    '"r"m -rf /', "r\\'m -rf /", "rm$IFS -rf$IFS /",
    "git$IFS push --force", "X=rm; $X -rf /", "X=git; $X push --force",
    '"g"it reset --hard', "g$IFS'it' reset --hard",
  ];
  for (const command of bad) {
    const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command } }, true);
    assert.equal(r.res?.block, true, `must block: ${command}`);
    assert.equal(r.prompts.length, 0, `must block before prompting: ${command}`);
  }
  passed++;
}

// 22. no false positives: echoing the dangerous text as an argument is fine
{
  const safe = [
    'echo "rm -rf /"', "echo 'git push --force'", "printf '%s' 'rm -rf /'",
    "echo rm$IFS-rf$IFS/", "grep -n 'git push --force' README.md",
  ];
  for (const command of safe) {
    // 这些命令包含引号里的 "rm"，凭据拦截不会命中，硬护栏只应看命令位。
    const r = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command } }, true);
    assert.ok(!r.res || r.res.block !== true, `must not block: ${command}`);
  }
  passed++;
}

// 23. credential interception also sees quoted / normalized paths
{
  const quoted = 'cat "/home/u/.ssh/id_ed25519"';
  const r1 = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: quoted } }, true);
  assert.equal(r1.res?.block, true);
  assert.match(r1.res?.reason || "", /凭据/);
  const r2 = await invoke({ PI_APPROVE_TOOLS: "1" },
    { toolName: "read", input: { path: "/home/u/.pi/agent/auth.json" } }, true);
  assert.equal(r2.res?.block, true);
  assert.match(r2.res?.reason || "", /凭据/);
  passed++;
}

console.log(`permission unit gate OK: ${passed}/${passed} cases passed`);
