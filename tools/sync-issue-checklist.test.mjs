import assert from "node:assert/strict";
import {
  parseCheckDirectives, findTaskLine, toggleTaskLine, planUpdates, applyUpdates, parseEvent,
} from "./sync-issue-checklist.mjs";

let n = 0;
function t(name, fn) { try { fn(); n++; console.log("PASS " + name); } catch (e) { console.error("FAIL " + name); throw e; } }

t("parseCheckDirectives is repeatable and case-insensitive", () => {
  const got = parseCheckDirectives("check: #12 写文档\nCheck: #33 门禁\nSee #44 nope");
  assert.deepEqual(got, [{ issue: 12, keyword: "写文档" }, { issue: 33, keyword: "门禁" }]);
});

t("findTaskLine skips metadata self-check boxes and only matches unchecked lines", () => {
  const body = [
    "<!-- pi-governance-meta",
    "- [ ] Check: #12 写文档",
    "-->",
    "- [x] 写文档（已完成）",
    "- [ ] 标签说明与脚本",
    "",
  ].join("\n");
  assert.equal(findTaskLine(body, "写文档"), -1, "模板元数据里的自查框不算任务");
  assert.equal(findTaskLine(body, "标签说明"), 4);
  assert.equal(findTaskLine(body, "不存在"), -1);
  assert.equal(findTaskLine(body, ""), -1);
});

t("toggleTaskLine only rewrites one line", () => {
  const body = "- [ ] 标签说明\n- [ ] 门禁\n";
  const r = toggleTaskLine(body, 1);
  assert.equal(r.ok, true);
  assert.equal(r.body, "- [ ] 标签说明\n- [x] 门禁\n");
  assert.equal(toggleTaskLine(body, -1).ok, false);
});

t("planUpdates matches task by keyword and skips missing issues", () => {
  const pr = "Check: #1 标签说明\nCheck: #2 没有的任务\nCheck: #3 门禁\n";
  const issues = {
    1: { body: "- [ ] 标签说明\n- [ ] 其他" },
    3: { body: "- [ ] 门禁接入 CI" },
  };
  const plan = planUpdates(pr, issues);
  assert.equal(plan.length, 3);
  assert.equal(plan[0].status, "match");
  assert.match(plan[0].body, /- \[x\] 标签说明/);
  assert.equal(plan[1].status, "issue-not-found");
  assert.equal(plan[2].status, "match");
});

t("applyUpdates sends PATCH only for matched issues and hides API errors", () => {
  const calls = [];
  const plan = [
    { issue: 1, keyword: "a", status: "match", body: "x", issueNumber: 1 },
    { issue: 2, keyword: "b", status: "no-match" },
  ];
  const results = applyUpdates(plan, (method, endpoint, payload) => {
    calls.push({ method, endpoint, payload });
    return { status: 0, stdout: "{}", stderr: "token=SECRET123456" };
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].endpoint, "issues/1");
  assert.equal(calls[0].payload.body, "x");
  assert.deepEqual(results.map((r) => r.status), ["updated", "no-match"]);
});

t("parseEvent requires a merged PR and resolves repository", () => {
  const open = { pull_request: { body: "x", merged: false } };
  assert.equal(parseEvent(open).ok, false);
  const merged = {
    repository: { name_with_owner: "a/b" },
    pull_request: { body: "Check: #1 x", merged: true },
  };
  const parsed = parseEvent(merged);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.repo, "a/b");
});

console.log(`\n${n} sync-issue-checklist tests passed`);
