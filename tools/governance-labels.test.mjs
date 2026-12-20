import assert from "node:assert/strict";
import { LABELS, renderShell, applyLabels } from "./governance-labels.mjs";

let n = 0;
function t(name, fn) { try { fn(); n++; console.log("PASS " + name); } catch (e) { console.error("FAIL " + name); throw e; } }

t("label set covers split, lanes, status, track and existing exemptions", () => {
  const names = new Set(LABELS.map((l) => l.name));
  for (const x of ["human:architecture", "agent:ready", "lane:agent-1", "lane:agent-2", "lane:agent-3",
    "status:in-progress", "status:blocked", "track:docs-tests", "allow-gate-edit", "allow-core-edit",
    "review:security", "review:ci", "impact:breaking"]) {
    assert.ok(names.has(x), `missing ${x}`);
  }
  for (const l of LABELS) {
    assert.match(l.color, /^[0-9a-f]{6}$/i);
    assert.ok(l.description.length > 2);
  }
});

t("dry-run shell quotes repo/labels and uses create-or-edit", () => {
  const sh = renderShell("owner/repo");
  assert.match(sh, /gh label create "human:architecture" --repo "owner\/repo"/);
  assert.match(sh, /gh label edit "human:architecture"/);
  assert.ok(!sh.includes("--apply"));
});

t("applyLabels creates then edits existing labels and reports failures", () => {
  const calls = [];
  const runner = (args) => {
    calls.push(args);
    const isCreate = args[1] === "create";
    const ok = !(isCreate && (args[2] === "agent:ready" || args[2] === "lane:agent-2"))
      && !(args[1] === "edit" && args[2] === "lane:agent-2");
    return { status: ok ? 0 : 1, stdout: "", stderr: "already exists" };
  };
  const results = applyLabels("owner/repo", runner);
  assert.equal(results.length, LABELS.length);
  assert.equal(calls.length, LABELS.length + 2);
  assert.equal(results.find((r) => r.name === "agent:ready").created, false);
  assert.equal(results.find((r) => r.name === "agent:ready").ok, true);
  assert.equal(results.find((r) => r.name === "lane:agent-2").ok, false);
});

console.log(`\n${n} governance-labels tests passed`);
