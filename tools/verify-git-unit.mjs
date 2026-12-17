// Git 面板契约门禁。
//
// 解析层 assets/git-core.js 是纯函数，这里直接 import 断言；执行层
// GitPanel.java 用真实临时 git 仓库跑同款命令序列，把输出喂给同一个解析器，
// 保证「git 实际输出 ↔ 解析器」不漂移。最后机械点名桥/页面/前端接线。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 仓库 package.json 是 type:module，.js 的 UMD 会被当 ESM 加载而拿不到导出；
// 用 vm 以经典脚本方式执行，模拟 WebView 里的 <script> 环境。
const sandbox = { globalThis: {}, console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/git-core.js"), "utf8"), sandbox);
const core = sandbox.PiGitCore;
assert.ok(core && typeof core.parseStatusZ === "function", "git-core.js 必须挂 PiGitCore");
const { parseStatusZ, parseLog, parseBranches, commitMessageProblem, branchNameProblem, truncateDiff } = core;

let passed = 0;
function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}

// 1. porcelain -z 解析：分支跟踪、修改/新增/未跟踪/重命名（含空格文件名）
{
  const raw = "## main...origin/main [ahead 2, behind 1]\0"
    + " M src/a.js\0"
    + "A  new file.txt\0"
    + "?? untracked.md\0"
    + "R  renamed.js\0old name.js\0"
    + "UU conflict.txt\0";
  const st = parseStatusZ(raw);
  assert.equal(st.branch, "main");
  assert.equal(st.upstream, "origin/main");
  assert.equal(st.ahead, 2);
  assert.equal(st.behind, 1);
  assert.equal(st.files.length, 5);
  assert.equal(st.files[0].path, "src/a.js");
  assert.ok(st.files[0].unstaged && !st.files[0].staged);
  assert.equal(st.files[1].path, "new file.txt");
  assert.ok(st.files[1].staged);
  assert.ok(st.files[2].untracked);
  assert.equal(st.files[3].path, "renamed.js");
  assert.equal(st.files[3].orig, "old name.js");
  assert.ok(st.files[4].conflict);
  passed++;
}

// 2. 无上游 / 空仓库 / detached 的分支行
{
  assert.equal(parseStatusZ("## No commits yet on main\0").branch, "No commits yet on main");
  assert.equal(parseStatusZ("## HEAD (no branch)\0").branch, "HEAD (no branch)");
  assert.equal(parseStatusZ("").files.length, 0);
  passed++;
}

// 3. log 解析（\x1e 记录 / \x1f 字段），subject 里带分隔符也不裂
{
  const raw = "\x1eabc123\x1fAlice\x1f2026-12-17T10:00:00+08:00\x1ffeat: x\x1f"
    + "\x1edef456\x1fBob\x1f2026-12-16T09:00:00+08:00\x1ffix: y";
  const log = parseLog(raw);
  assert.equal(log.length, 2);
  assert.equal(log[0].hash, "abc123");
  assert.equal(log[0].author, "Alice");
  assert.equal(log[0].subject, "feat: x");
  assert.equal(log[1].subject, "fix: y");
  passed++;
}

// 4. 分支列表与 detached 说明行
{
  const b = parseBranches("* main\n  dev\n  feat/x\n* (HEAD detached at abc123)\n");
  assert.equal(b.length, 3);
  assert.ok(b[0].current && b[0].name === "main");
  assert.ok(!b[1].current);
  passed++;
}

// 5. 提交信息与分支名门槛
{
  assert.ok(commitMessageProblem(""));
  assert.ok(commitMessageProblem("   "));
  assert.ok(commitMessageProblem("x".repeat(2001)));
  assert.equal(commitMessageProblem("feat: ok"), null);
  for (const bad of ["", "-x", ".hidden", "a b", "a..b", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b", "/lead", "trail/", "trail.", "a@{b"]) {
    assert.ok(branchNameProblem(bad), bad);
  }
  assert.equal(branchNameProblem("feat/git-panel"), null);
  assert.equal(branchNameProblem("main"), null);
  passed++;
}

// 6. diff 截断
{
  const small = truncateDiff("abc", 100);
  assert.equal(small.text, "abc");
  assert.ok(!small.truncated);
  const big = truncateDiff("x".repeat(300000), 262144);
  assert.ok(big.truncated);
  assert.ok(big.text.length < 300000);
  assert.match(big.text, /已截断/);
  passed++;
}

// 7. 真实 git 仓库：命令输出 ↔ 解析器闭环（本机有 git 才跑）
{
  const gitOk = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
  if (gitOk) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "git-unit-"));
    const run = (...args) => spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    });
    try {
      run("init", "-q", "-b", "main");
      run("config", "user.email", "t@example.com");
      run("config", "user.name", "T");
      fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
      run("add", "--", "a.txt");
      run("commit", "-q", "-m", "init");
      fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
      fs.writeFileSync(path.join(dir, "new file.txt"), "n\n");
      const st = run("status", "--porcelain=v1", "-z", "--branch", "--untracked-files=normal");
      const parsed = parseStatusZ(st.stdout);
      assert.equal(parsed.branch, "main");
      assert.ok(parsed.files.some((f) => f.path === "a.txt" && f.unstaged));
      assert.ok(parsed.files.some((f) => f.path === "new file.txt" && f.untracked));
      const lg = run("log", "-5", "--no-color", "--format=%x1e%H%x1f%an%x1f%aI%x1f%s");
      const log = parseLog(lg.stdout);
      assert.equal(log.length, 1);
      assert.equal(log[0].subject, "init");
      assert.equal(log[0].author, "T");
      run("branch", "dev");
      const br = parseBranches(run("branch", "--list", "--no-color").stdout);
      assert.ok(br.some((b) => b.name === "main" && b.current));
      assert.ok(br.some((b) => b.name === "dev"));
      const df = run("diff", "--no-color", "--", "a.txt");
      assert.match(df.stdout, /-one/);
      assert.match(df.stdout, /\+two/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } else {
    console.log("SKIP real-git loop (no git)");
  }
  passed++;
}

// 8. 执行层与接线机械点名
{
  const java = read("pi-app/src/main/java/dev/pidesktop/GitPanel.java");
  assert.ok(java, "缺少 GitPanel.java");
  for (const needle of [
    "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "GIT_EXEC_PATH=",
    "destroyForcibly", "MAX_OUT", "porcelain=v1", '"-z"',
  ]) {
    assert.ok(java.includes(needle), `GitPanel.java 缺少 ${needle}`);
  }
  // 无 push / reset --hard / branch -D：执行层不得有这些子命令
  assert.ok(!/"push"/.test(java), "GitPanel 不得有 push");
  assert.ok(!/"reset"/.test(java), "GitPanel 不得有 reset");
  assert.ok(!/"-D"/.test(java), "GitPanel 不得删分支");
  // commit 只 add 指定路径：add -- 后跟路径列表，且空数组拒绝
  assert.ok(/paths\.length\(\) == 0/.test(java), "commit 必须拒绝空路径列表");
  assert.ok(java.includes('"--"'), "add 必须用 -- 分隔路径");
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  for (const m of ["gitStatus", "gitDiff", "gitLog", "gitBranches", "gitCheckout", "gitCommit"]) {
    assert.ok(new RegExp(`@JavascriptInterface\\s*\\n\\s*public\\s+String\\s+${m}\\s*\\(`).test(bridge),
      `WebBridge.${m} 没有挂 @JavascriptInterface`);
  }
  const html = read("pi-app/src/main/assets/index.html");
  for (const id of ["drawerGit", "gitSheet", "gitStatusList", "gitCommitMsg", "gitCommitBtn", "gitBranchSel", "gitDiffView", "gitLogView"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少 #${id}`);
  }
  assert.ok(html.includes('src="git-core.js"') && html.includes('src="git-panel.js"'), "index.html 没有引入 git 脚本");
  const panel = read("pi-app/src/main/assets/git-panel.js");
  assert.ok(/drawerGit/.test(panel) && /addEventListener\('click', openGit\)/.test(panel), "Git 按钮没有接线");
  assert.ok(!/innerHTML\s*=\s*[^']/.test(panel.replace(/innerHTML = '';/g, "")), "git-panel 不得用 innerHTML 拼不可信文本");
  passed++;
}

console.log(`git unit gate OK: ${passed}/${passed}`);