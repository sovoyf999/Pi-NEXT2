// Pure-Node tests for the platform-neutral governance engine.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  resolveMode, parseBoard, unfinishedItems, nextTodo, selectClaimedTask,
  claimTask, toggleBoardItem, loadGateConfig, runGateCommands, gitInfo,
  evaluateStop, shouldAutoStash, inWindow, acquireLaneLock, releaseLaneLock,
  acquireLane, releaseLane, pathsOverlap, archiveReview, renderDiscussionArchive,
  renderBoardStatus, laneLockPath,
} from "./governance-engine.mjs";

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log("PASS " + name); }
  catch (e) { console.error("FAIL " + name); throw e; }
}

await t("mode defaults to local and supports explicit github", () => {
  assert.equal(resolveMode({}), "local");
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "bogus" }), "local");
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "github" }), "github");
});

await t("auto mode requires github origin AND gh or token", () => {
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "auto" }, {}), "local");
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "auto" }, { originUrl: "git@gitlab.com:a/b.git", hasGh: true }), "local");
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "auto" }, { originUrl: "https://github.com/a/b.git", hasGh: false, hasToken: false }), "local");
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "auto" }, { originUrl: "https://github.com/a/b.git", hasGh: false, hasToken: true }), "github");
  assert.equal(resolveMode({ PI_GOVERNANCE_MODE: "auto" }, { originUrl: "git@github.com:a/b.git", hasGh: true }), "github");
});

const BOARD = `# Board

- [ ] [human:arch] [lane:2] 重构权限模型
  - [ ] 设计接口
- [ ] [agent:ready] [lane:1] [track:docs-tests] 补治理文档
  - [ ] 写标签说明
  - [x] 写模板
- [x] [agent:ready] [lane:3] 已完成任务
`;

await t("parseBoard extracts tags, lanes, track and subtasks", () => {
  const tasks = parseBoard(BOARD);
  assert.equal(tasks.length, 3);
  assert.equal(tasks[0].tags.humanArch, true);
  assert.deepEqual(tasks[0].tags.lanes, [2]);
  assert.equal(tasks[1].tags.agentReady, true);
  assert.equal(tasks[1].tags.track, "docs-tests");
  assert.equal(tasks[1].title, "补治理文档");
  assert.equal(tasks[1].items.length, 2);
  assert.equal(tasks[1].items[0].done, false);
  assert.equal(tasks[1].items[1].done, true);
});

await t("unfinishedItems / nextTodo / renderBoardStatus", () => {
  const tasks = parseBoard(BOARD);
  assert.equal(unfinishedItems(tasks[0])[0].text, "设计接口");
  assert.equal(nextTodo(tasks[1]), "写标签说明");
  assert.equal(unfinishedItems(tasks[2]).length, 0);
  assert.match(renderBoardStatus(tasks), /未认领/);
});

await t("claimTask refuses human:arch and non-agent:ready, accepts agent:ready", () => {
  const bad = claimTask(BOARD, "重构权限模型");
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /human:arch/);
  const forced = claimTask(BOARD, "重构权限模型", { force: true });
  assert.equal(forced.ok, true);
  assert.match(forced.markdown, /\[claimed\] \[human:arch\]|\[human:arch\].*\[claimed\]/);
  assert.equal(claimTask(BOARD, "不存在").ok, false);
  const ok = claimTask(BOARD, "task-2");
  assert.equal(ok.ok, true);
  assert.match(ok.markdown, /\[claimed\] \[agent:ready\]/);
  const tasks = parseBoard(ok.markdown);
  assert.equal(selectClaimedTask(tasks, {}).title, "补治理文档");
  assert.match(renderBoardStatus(tasks), /剩余 1 条待办/);
});

await t("toggleBoardItem checks the next untouched checklist item", () => {
  const claimed = claimTask(BOARD, "task-2").markdown;
  const r1 = toggleBoardItem(claimed, { task: "task-2", done: true });
  assert.equal(r1.ok, true);
  assert.match(r1.markdown, /- \[x\] 写标签说明/);
  const tasks = parseBoard(r1.markdown);
  assert.equal(unfinishedItems(selectClaimedTask(tasks, {})).length, 0);
  const r2 = toggleBoardItem(r1.markdown, { task: "task-2", text: "模板", done: false });
  assert.match(r2.markdown, /- \[ \] 写模板/);
});

await t("loadGateConfig reads .pi/gate.json and falls back to AGENTS.md commands", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-engine-"));
  try {
    fs.mkdirSync(path.join(d, ".pi"));
    fs.writeFileSync(path.join(d, "AGENTS.md"), "```bash\nnode tools/verify-a.mjs\nnode tools/verify-a.test.mjs\n```\n");
    const fromAgents = loadGateConfig(d);
    assert.equal(fromAgents.source, "AGENTS.md");
    assert.deepEqual(fromAgents.gate_commands, ["node tools/verify-a.mjs", "node tools/verify-a.test.mjs"]);
    fs.writeFileSync(path.join(d, ".pi/gate.json"), JSON.stringify({
      loop_limit: 2, gate_commands: ["node tools/verify-x.mjs"], require_clean_git: false,
    }));
    const fromJson = loadGateConfig(d);
    assert.equal(fromJson.source, ".pi/gate.json");
    assert.equal(fromJson.loop_limit, 2);
    assert.deepEqual(fromJson.gate_commands, ["node tools/verify-x.mjs"]);
    assert.equal(fromJson.require_clean_git, false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

await t("runGateCommands collects exit codes and output summaries", () => {
  const seen = [];
  const failures = runGateCommands(["ok", "bad"], {
    cwd: "/x",
    runner(cmd) {
      seen.push(cmd);
      return cmd === "ok" ? { status: 0, stdout: "fine" } : { status: 2, stdout: "", stderr: "boom\nline2" };
    },
  });
  assert.deepEqual(seen, ["ok", "bad"]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].code, 2);
  assert.match(failures[0].summary, /boom/);
});

await t("evaluateStop blocks unfinished board, gate failure, dirty and github unpushed", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-stop-"));
  try {
    fs.mkdirSync(path.join(d, ".pi"));
    fs.writeFileSync(path.join(d, ".pi/board.md"), claimTask(BOARD, "task-2").markdown);
    const cfg = { board: ".pi/board.md", gate_commands: ["gate"], require_clean_git: true, require_pushed_in_github: true };
    const blocked = evaluateStop({
      cwd: d, mode: "github", config: cfg, env: {},
      runner: () => ({ status: 1, stdout: "", stderr: "gate broke" }),
      git: { isGit: true, dirty: true, dirtyFiles: ["a.js"], unpushed: 2, hasUpstream: true, branch: "feat/x" },
    });
    assert.equal(blocked.ok, false);
    const kinds = blocked.reasons.map((r) => r.kind);
    assert.deepEqual(kinds, ["board", "gate", "git-dirty", "git-unpushed"]);
    assert.match(blocked.feedback, /写标签说明/);
    assert.match(blocked.feedback, /exit 1/);
    // local mode ignores unpushed; clean board/gates/git pass
    fs.writeFileSync(path.join(d, ".pi/board.md"), BOARD.replace("- [ ] [agent:ready]", "- [x] [agent:ready]"));
    const ok = evaluateStop({
      cwd: d, mode: "local", config: { ...cfg, require_clean_git: false }, env: {},
      runner: () => ({ status: 0, stdout: "ok" }),
      git: { isGit: true, dirty: false, dirtyFiles: [], unpushed: 3, hasUpstream: true, branch: "feat/x" },
    });
    assert.equal(ok.ok, true);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

await t("gitInfo parses real temp repo state", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-git-"));
  try {
    const git = (args) => {
      const r = spawnSync("git", args, { cwd: d, encoding: "utf8" });
      return { status: r.status == null ? 1 : r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
    };
    assert.equal(gitInfo(d, git).isGit, false);
    git(["init", "-q"]);
    git(["config", "user.email", "t@t"]);
    git(["config", "user.name", "t"]);
    fs.writeFileSync(path.join(d, "a.txt"), "1\n");
    git(["add", "a.txt"]);
    git(["commit", "-qm", "init"]);
    const clean = gitInfo(d, git);
    assert.equal(clean.isGit, true);
    assert.equal(clean.dirty, false);
    fs.writeFileSync(path.join(d, "a.txt"), "2\n");
    assert.equal(gitInfo(d, git).dirty, true);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

await t("auto-stash window handles cross-midnight and budget threshold", () => {
  assert.equal(inWindow(new Date(2026, 0, 1, 23, 0), "22:00", "07:00"), true);
  assert.equal(inWindow(new Date(2026, 0, 1, 6, 59), "22:00", "07:00"), true);
  assert.equal(inWindow(new Date(2026, 0, 1, 12, 0), "22:00", "07:00"), false);
  assert.equal(inWindow(new Date(2026, 0, 1, 10, 0), "09:00", "18:00"), true);
  assert.equal(shouldAutoStash({ config: {} }).yes, false);
  assert.equal(shouldAutoStash({ config: { auto_stash: { off_peak: ["22:00", "07:00"] } }, now: new Date(2026, 0, 1, 23, 30) }).yes, true);
  assert.equal(shouldAutoStash({ config: { auto_stash: { budget_threshold: 100 } }, usedTokens: 120 }).yes, true);
  assert.equal(shouldAutoStash({ config: { auto_stash: { budget_threshold: 100 } }, usedTokens: 20 }).yes, false);
});

await t("lane locks are exclusive, release cleanly, and non-git lanes use path whitelist", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-lane-"));
  try {
    const a = acquireLane(d, 1, { isGit: false, paths: ["src/a"] });
    assert.equal(a.ok, true);
    assert.equal(a.cwd, d);
    assert.equal(fs.existsSync(laneLockPath(d, 1)), true);
    const b = acquireLane(d, 1, { isGit: false });
    assert.equal(b.ok, true);
    assert.equal(b.lane, 2, "lane 1 被占时自动落到下一条空闲 lane");
    const c = acquireLane(d, 1, { isGit: false });
    assert.equal(c.lane, 3);
    const full = acquireLane(d, 1, { isGit: false });
    assert.equal(full.ok, false);
    assert.equal(releaseLane(d, 2).ok, true);
    const again = acquireLane(d, 1, { isGit: false });
    assert.equal(again.lane, 2);
    releaseLane(d, 1);
    releaseLane(d, 2);
    releaseLane(d, 3);
    assert.equal(pathsOverlap("src/a", "src/a/b.js"), true);
    assert.equal(pathsOverlap("src/a", "src/ab"), false);
    // stale lock takeover: dead pid
    fs.writeFileSync(laneLockPath(d, 2), JSON.stringify({ lane: 2, pid: 999999, at: 1 }));
    const takeover = acquireLaneLock(d, 2);
    assert.equal(takeover.ok, true);
    releaseLaneLock(d, 2);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

await t("git lane creates worktree directory and passes git worktree args", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-wt-"));
  try {
    let args = null;
    const fakeGit = (a) => {
      args = a;
      const wt = a[a.length - 2];
      fs.mkdirSync(wt, { recursive: true });
      return { status: 0, stdout: "", stderr: "" };
    };
    const r = acquireLane(d, 1, { isGit: true, gitRunner: fakeGit });
    assert.equal(r.ok, true);
    assert.equal(r.worktree, true);
    assert.deepEqual(args.slice(0, 3), ["worktree", "add", "--detach"]);
    assert.equal(fs.existsSync(path.join(d, ".pi/worktrees/lane-1")), true);
    assert.equal(r.cwd, path.join(d, ".pi/worktrees/lane-1"));
    const rel = releaseLane(d, 1, { isGit: true, gitRunner: fakeGit });
    assert.equal(rel.released, true);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

await t("archiveReview writes local archive, audit log and discussion-ready text", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-review-"));
  try {
    const r = archiveReview(d, {
      title: "治理文档评审", verdict: "conditional", roles: ["事实核查官", "熵减官"],
      findings: ["README 缺少新工作流"], entropy: ["合并重复模板"], factCheck: "抽查 3 处命令均实测",
    });
    assert.match(r.relative, /^\.pi\/reviews\/\d{8}-\d{6}-.*\.md$/);
    assert.equal(fs.existsSync(r.path), true);
    assert.match(r.archiveText, /read-only archive/);
    assert.match(r.archiveText, /只读归档/);
    assert.match(r.archiveText, /熵减清单/);
    assert.match(fs.readFileSync(path.join(d, ".pi/reviews/audit.jsonl"), "utf8"), /治理文档评审/);
    assert.equal(renderDiscussionArchive({}).includes("Doc Tavern 评审归档"), true);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

console.log(`\n${passed} governance-engine tests passed`);
