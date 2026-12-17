// verify-governance.mjs 的自测。
//
// 治理门禁最容易出的问题是“静默失效”：正则写错了、文件读不到、异常被吞掉，
// 于是永远输出 OK。这里在临时仓库里逐条制造违规，确认每一条都会真的变红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const realScript = path.join(here, "verify-governance.mjs");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

const GITENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
};

/** 建一个“合法”的假仓库；每个用例在此基础上改一处。 */
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gov-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop"), { recursive: true });
  fs.mkdirSync(path.join(dir, "gradle/wrapper"), { recursive: true });
  fs.copyFileSync(realScript, path.join(dir, "tools/verify-governance.mjs"));

  const VC = 95, VN = "1.4.2";
  const files = {
    "LICENSE": "MIT\n",
    "THIRD-PARTY.md": "# third party\n",
    "AGENTS.md": `当前基线：versionCode ${VC} / versionName ${VN}\n`,
    "SECURITY.md": `当前源码基线为 \`versionCode ${VC} / versionName ${VN}\`。\n`,
    "CHANGELOG.md": `## ${VN} — versionCode ${VC}\n\n- x\n`,
    "permission-extension.js": "// perm\n",
    "pi-app/src/main/assets/pi-permission.js": "// perm\n",
    "pi-app/src/main/AndroidManifest.xml": "<manifest/>\n",
    "pi-app/build.gradle.kts": `android {\n  namespace = "dev.pidesktop"\n  defaultConfig {\n    applicationId = "dev.pidesktop"\n    minSdk = 26\n    targetSdk = 28\n    versionCode = ${VC}\n    versionName = "${VN}"\n  }\n}\n`,
    "ssot/manifest.json": JSON.stringify({
      schema: 1,
      app: { applicationId: "dev.pidesktop", versionCode: VC, versionName: VN, minSdk: 26, targetSdk: 28 },
      piRuntime: {
        package: "@earendil-works/pi-coding-agent",
        bundledVersion: "1.9.1",
        distTagsUrl: "https://registry.npmjs.org/-/package/@earendil-works%2fpi-coding-agent/dist-tags",
      },
      fermix: {
        repo: "https://github.com/fermix-lang/fermix",
        commit: "1197baaa0d3bd5ddca563224784abd36a0c4bcd3",
        compilerVersion: "1.0.0-beta.1",
        abiVersion: "1.0.0-beta.1",
        abiProtocol: "FMX1",
      },
    }, null, 2),
    "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt":
      "object PiUpdater {\n"
      + "  private const val PKG = \"@earendil-works/pi-coding-agent\"\n"
      + "  private const val DIST_TAGS = \"https://registry.npmjs.org/-/package/@earendil-works%2fpi-coding-agent/dist-tags\"\n"
      + "}\n",
    ".github/CODEOWNERS": "* @o\n",
    ".github/dependabot.yml": "version: 2\n",
    "tools/verify-permission-unit.mjs": "// p\n",
    "tools/verify-subagent-unit.mjs": "// s\n",
    "tools/verify-webview-ui.mjs": "// wu\n",
    "tools/verify-css-vars.mjs": "// cv\n",
    "tools/verify-protocol.mjs": "// vp\n",
    "tools/verify-lint.mjs": "// vl\n",
    "tools/verify-ui-style.mjs": "// vus\n",
    "tools/verify-governance-unit.mjs": "// vgu\n",
    "tools/verify-fermix.mjs": "// fmx\n",
    "tools/verify-fmx-abi.mjs": "// fmxabi\n",
    "tools/verify-doc-tavern.mjs": "// dt\n",
    "tools/verify-webfetch-unit.mjs": "// wf\n",
    "tools/verify-ask-unit.mjs": "// au\n",
    "tools/verify-pi-runtime.mjs": "// pr\n",
    "tools/verify-keyboard-pos.mjs": "// kp\n",
    // 每个治理脚本都要有配套自测，主门禁会机械校验这一点。
    "tools/check-anti-tamper.mjs": "// at\n",
    "tools/verify-pr-governance.mjs": "// prg\n",
    "tools/verify-governance.test.mjs": "// gt\n",
    "tools/check-anti-tamper.test.mjs": "// att\n",
    "tools/verify-pr-governance.test.mjs": "// prgt\n",
    "tools/verify-permission-unit.test.mjs": "// pt\n",
    "tools/verify-subagent-unit.test.mjs": "// st\n",
    "tools/verify-webview-ui.test.mjs": "// wut\n",
    "tools/verify-css-vars.test.mjs": "// cvt\n",
    "tools/verify-protocol.test.mjs": "// vpt\n",
    "tools/verify-lint.test.mjs": "// vlt\n",
    "tools/verify-ui-style.test.mjs": "// vust\n",
    "tools/verify-governance-unit.test.mjs": "// vgut\n",
    "tools/verify-fermix.test.mjs": "// fmxt\n",
    "tools/verify-fmx-abi.test.mjs": "// fmxabit\n",
    "tools/verify-doc-tavern.test.mjs": "// dtt\n",
    "tools/verify-webfetch-unit.test.mjs": "// wft\n",
    "tools/verify-ask-unit.test.mjs": "// aut\n",
    "tools/verify-pi-runtime.test.mjs": "// prt\n",
    "tools/verify-keyboard-pos.test.mjs": "// kpt\n",
    ".github/workflows/ci.yml":
      "permissions:\n  contents: read\njobs:\n  v:\n    timeout-minutes: 5\n    steps:\n"
      + "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n"
      + "        with:\n          persist-credentials: false\n"
      + "      - run: node tools/verify-permission-unit.mjs\n"
      + "      - run: node tools/verify-subagent-unit.mjs\n"
      + "      - run: node tools/verify-ask-unit.mjs\n"
      + "      - run: node tools/verify-governance.test.mjs\n"
      + "      - run: node tools/check-anti-tamper.test.mjs\n"
      + "      - run: node tools/verify-pr-governance.test.mjs\n"
      + "      - run: node tools/verify-permission-unit.test.mjs\n"
      + "      - run: node tools/verify-subagent-unit.test.mjs\n"
      + "      - run: node tools/verify-webview-ui.test.mjs\n"
      + "      - run: node tools/verify-css-vars.test.mjs\n"
      + "      - run: node tools/verify-protocol.test.mjs\n"
      + "      - run: node tools/verify-lint.test.mjs\n"
      + "      - run: node tools/verify-ui-style.test.mjs\n"
      + "      - run: node tools/verify-governance-unit.test.mjs\n"
      + "      - run: node tools/verify-fermix.mjs\n"
      + "      - run: node tools/verify-fermix.test.mjs\n"
      + "      - run: node tools/verify-fmx-abi.mjs\n"
      + "      - run: node tools/verify-fmx-abi.test.mjs\n"
      + "      - run: node tools/verify-doc-tavern.mjs\n"
      + "      - run: node tools/verify-doc-tavern.test.mjs\n"
      + "      - run: node tools/verify-webfetch-unit.mjs\n"
      + "      - run: node tools/verify-webfetch-unit.test.mjs\n"
      + "      - run: node tools/verify-ask-unit.test.mjs\n"
      + "      - run: node tools/verify-pi-runtime.test.mjs\n"
      + "      - run: node tools/verify-keyboard-pos.test.mjs\n"
      // 新增脚本必须进语法清单，否则没人检查；主门禁机械比对这两处。
      + "      - run: node --check pi-app/src/main/assets/app.js\n"
      + "      - run: node --check pi-app/src/main/assets/pi-permission.js\n"
      + "      - run: node --check pi-app/src/main/assets/pi-governance.js\n",
    // 两份 README 都在主门禁的漂移检查范围内：漏一份等于那份没人管。
    // CI 表必须覆盖 workflows 目录下的每一条。
    "README.md": "架构：约 0.0k 行 JS（1 个 @JavascriptInterface 方法）\n"
      + "门禁：`tools/verify-permission-unit.mjs` `tools/verify-subagent-unit.mjs`\n"
      + "`tools/check-anti-tamper.mjs` `tools/verify-pr-governance.mjs` `tools/verify-governance.mjs`\n"
      + "`tools/verify-webview-ui.mjs` `tools/verify-css-vars.mjs` `tools/verify-protocol.mjs` `tools/verify-lint.mjs` `tools/verify-ui-style.mjs` `tools/verify-governance-unit.mjs` `tools/verify-fermix.mjs` `tools/verify-fmx-abi.mjs` `tools/verify-doc-tavern.mjs` `tools/verify-webfetch-unit.mjs`\n"
      + "`tools/verify-ask-unit.mjs` `tools/verify-pi-runtime.mjs` `tools/verify-keyboard-pos.mjs`\n"
      + "工作流：`ci.yml` `codeql.yml` `scorecard.yml`\n",
    "README.en.md": "Architecture: ~0.0k lines JS (1 @JavascriptInterface methods)\n"
      + "Gates: `tools/verify-permission-unit.mjs` `tools/verify-subagent-unit.mjs`\n"
      + "`tools/check-anti-tamper.mjs` `tools/verify-pr-governance.mjs` `tools/verify-governance.mjs`\n"
      + "`tools/verify-webview-ui.mjs` `tools/verify-css-vars.mjs` `tools/verify-protocol.mjs` `tools/verify-lint.mjs` `tools/verify-ui-style.mjs` `tools/verify-governance-unit.mjs` `tools/verify-fermix.mjs` `tools/verify-fmx-abi.mjs` `tools/verify-doc-tavern.mjs` `tools/verify-webfetch-unit.mjs`\n"
      + "`tools/verify-ask-unit.mjs` `tools/verify-pi-runtime.mjs` `tools/verify-keyboard-pos.mjs`\n"
      + "Workflows: `ci.yml` `codeql.yml` `scorecard.yml`\n",
    ".github/workflows/codeql.yml": "permissions:\n  contents: read\njobs:\n  a:\n    timeout-minutes: 5\n    steps:\n      - run: echo hi\n",
    ".github/workflows/scorecard.yml": "permissions:\n  contents: read\njobs:\n  a:\n    timeout-minutes: 5\n    steps:\n      - run: echo hi\n",
    "pi-app/src/main/assets/app.js": "var x = bridge.doSomething();\n",
    "pi-app/src/main/java/dev/pidesktop/MainActivity.java":
      "class MainActivity {\n  @JavascriptInterface\n  public String doSomething() { return \"\"; }\n}\n",
    "pi-app/src/main/java/dev/pidesktop/PiService.java":
      "class PiService {\n  String a = \"--extension\";\n  String b = \"--extension\";\n"
      + "  File permissionExtensionFile() { return null; }\n}\n",
    "gradle/wrapper/gradle-wrapper.properties":
      "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.5.0-bin.zip\n",
  };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  // 真的 wrapper jar 太大，这里放一个占位并把它从白名单校验里绕开：
  // 不提交 jar，门禁的 wrapper 检查会跳过（只在 tracked 里有时才校验）。
  fs.rmSync(path.join(dir, "gradle/wrapper/gradle-wrapper.jar"), { force: true });

  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: GITENV });
  execFileSync("git", ["config", "user.email", "t@t"], { cwd: dir, env: GITENV });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir, env: GITENV });
  execFileSync("git", ["add", "-A"], { cwd: dir, env: GITENV });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir, env: GITENV });
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-governance.mjs")], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, SKIP_PIN_CHECK: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function edit(dir, rel, body) {
  fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
}

const cleanup = [];
function repo() { const d = makeRepo(); cleanup.push(d); return d; }

// ---- 1. 合法仓库通过 ----
let d = repo();
let r = run(d);
chk("clean_passes", r.code === 0 && /governance gate OK/.test(r.out), r.out.slice(0, 400));

// ---- 2. 缺治理文件 ----
d = repo(); fs.unlinkSync(path.join(d, "SECURITY.md"));
r = run(d);
chk("missing_doc_fails", r.code !== 0 && /缺少必需的治理文件: SECURITY\.md/.test(r.out), r.out.slice(0, 200));

// ---- 3. 文档版本基线与构建脚本不一致 ----
d = repo(); edit(d, "SECURITY.md", "versionCode 1 / versionName 0.0.1\n");
r = run(d);
chk("version_drift_fails", r.code !== 0 && /SECURITY\.md 的版本基线/.test(r.out), r.out.slice(0, 300));

// ---- 4. CHANGELOG 缺当前版本段落 ----
d = repo(); edit(d, "CHANGELOG.md", "## 0.0.1 — versionCode 1\n");
r = run(d);
chk("changelog_missing_fails", r.code !== 0 && /CHANGELOG\.md 缺少当前版本的段落/.test(r.out), r.out.slice(0, 300));

// ---- 5. 权限扩展两份副本不一致 ----
d = repo(); edit(d, "pi-app/src/main/assets/pi-permission.js", "// perm TAMPERED\n");
r = run(d);
chk("permission_copy_drift_fails", r.code !== 0 && /不一致/.test(r.out), r.out.slice(0, 300));

// ---- 6. workflow 缺 permissions ----
d = repo();
edit(d, ".github/workflows/ci.yml", "jobs:\n  v:\n    timeout-minutes: 5\n    steps:\n      - run: echo\n");
r = run(d);
chk("missing_permissions_fails", r.code !== 0 && /缺少顶层 permissions/.test(r.out), r.out.slice(0, 300));

// ---- 7. workflow 缺 timeout ----
d = repo();
edit(d, ".github/workflows/ci.yml", "permissions:\n  contents: read\njobs:\n  v:\n    steps:\n      - run: echo\n");
r = run(d);
chk("missing_timeout_fails", r.code !== 0 && /timeout-minutes/.test(r.out), r.out.slice(0, 300));

// ---- 8. pull_request_target ----
d = repo();
edit(d, ".github/workflows/ci.yml",
  "permissions:\n  contents: read\non:\n  pull_request_target: {}\njobs:\n  v:\n    timeout-minutes: 5\n    steps:\n      - run: echo\n");
r = run(d);
chk("pr_target_fails", r.code !== 0 && /pull_request_target/.test(r.out), r.out.slice(0, 300));

// ---- 9. Action 没锁 40 位 SHA ----
d = repo();
edit(d, ".github/workflows/ci.yml",
  "permissions:\n  contents: read\njobs:\n  v:\n    timeout-minutes: 5\n    steps:\n      - uses: actions/checkout@v4\n");
r = run(d);
chk("unpinned_action_fails", r.code !== 0 && /40 位完整 Commit SHA/.test(r.out), r.out.slice(0, 300));

// ---- 10. checkout 缺 persist-credentials: false ----
d = repo();
edit(d, ".github/workflows/ci.yml",
  "permissions:\n  contents: read\njobs:\n  v:\n    timeout-minutes: 5\n    steps:\n"
  + "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n");
r = run(d);
chk("persist_credentials_fails", r.code !== 0 && /persist-credentials: false/.test(r.out), r.out.slice(0, 300));

// ---- 11. 前端写死 Pi 版本号 ----
d = repo(); edit(d, "pi-app/src/main/assets/app.js", "var v = 'Pi 1.9.1';\n");
r = run(d);
chk("hardcoded_pi_version_fails", r.code !== 0 && /写死了 Pi 运行时版本/.test(r.out), r.out.slice(0, 300));

// ---- 12. 调用了不存在的 bridge 方法 ----
d = repo(); edit(d, "pi-app/src/main/assets/app.js", "bridge.notInJava();\n");
r = run(d);
chk("missing_bridge_fails", r.code !== 0 && /bridge 方法/.test(r.out), r.out.slice(0, 300));

// ---- 13. PiService 只挂一次 extension ----
d = repo();
edit(d, "pi-app/src/main/java/dev/pidesktop/PiService.java",
  "class PiService {\n  String a = \"--extension\";\n  File permissionExtensionFile() { return null; }\n}\n");
r = run(d);
chk("single_extension_mount_fails", r.code !== 0 && /TUI 与 RPC/.test(r.out), r.out.slice(0, 300));

// ---- 14. 权限扩展被 extensions 开关控制 ----
d = repo();
edit(d, "pi-app/src/main/java/dev/pidesktop/PiService.java",
  "class PiService {\n  String a = \"--extension\";\n  String b = \"--extension\";\n"
  + "  File permissionExtensionFile() { return null; }\n"
  + "  boolean x = approveExt.isFile() && pref(\"extensions\", true);\n}\n");
r = run(d);
chk("extension_toggle_fails", r.code !== 0 && /不允许再受 extensions 开关控制/.test(r.out), r.out.slice(0, 300));

// ---- 15. 跟踪了二进制 ----
d = repo();
fs.writeFileSync(path.join(d, "leak.apk"), "x");
execFileSync("git", ["add", "-A"], { cwd: d, env: GITENV });
execFileSync("git", ["commit", "-q", "-m", "leak"], { cwd: d, env: GITENV });
r = run(d);
chk("tracked_apk_fails", r.code !== 0 && /禁止的二进制/.test(r.out), r.out.slice(0, 300));

// ---- 16. 跟踪了 .pyc ----
d = repo();
fs.mkdirSync(path.join(d, "tools/__pycache__"), { recursive: true });
fs.writeFileSync(path.join(d, "tools/__pycache__/x.cpython-314.pyc"), "x");
execFileSync("git", ["add", "-f", "tools/__pycache__/x.cpython-314.pyc"], { cwd: d, env: GITENV });
execFileSync("git", ["commit", "-q", "-m", "pyc"], { cwd: d, env: GITENV });
r = run(d);
chk("tracked_pyc_fails", r.code !== 0 && /\.pyc/.test(r.out), r.out.slice(0, 300));

// ---- 17. README 漏写某个门禁（文档漂移的典型形态）----
d = repo();
edit(d, "README.md", "架构：约 0.0k 行 JS（1 个 @JavascriptInterface 方法）\n门禁：`tools/verify-permission-unit.mjs`\n");
r = run(d);
chk("readme_missing_gate_fails", r.code !== 0 && /README\.md: 验证章节没提到门禁/.test(r.out), r.out.slice(0, 300));

// ---- 18. README 引用了不存在的脚本 ----
d = repo();
edit(d, "README.en.md", "Architecture: ~0.0k lines JS (1 @JavascriptInterface methods)\n"
  + "Gates: `tools/verify-permission-unit.mjs` `tools/verify-subagent-unit.mjs`\n"
  + "`tools/check-anti-tamper.mjs` `tools/verify-pr-governance.mjs` `tools/verify-governance.mjs`\n"
  + "`tools/ghost.mjs`\n");
r = run(d);
chk("readme_ghost_tool_fails", r.code !== 0 && /引用了不存在的 tools\/ghost\.mjs/.test(r.out), r.out.slice(0, 300));

// ---- 19. 中文 README 的行数写错（英文正则抓不到的那份）----
d = repo();
edit(d, "README.md", "架构：约 9.9k 行 JS（1 个 @JavascriptInterface 方法）\n"
  + "`tools/verify-permission-unit.mjs` `tools/verify-subagent-unit.mjs`\n"
  + "`tools/check-anti-tamper.mjs` `tools/verify-pr-governance.mjs` `tools/verify-governance.mjs`\n");
r = run(d);
chk("readme_zh_linecount_fails", r.code !== 0 && /README\.md: 声称 9\.9k 行 JS/.test(r.out), r.out.slice(0, 300));

// ---- 20. 桥接方法数写错 ----
d = repo();
edit(d, "README.en.md", "Architecture: ~0.0k lines JS (999 @JavascriptInterface methods)\n"
  + "`tools/verify-permission-unit.mjs` `tools/verify-subagent-unit.mjs`\n"
  + "`tools/check-anti-tamper.mjs` `tools/verify-pr-governance.mjs` `tools/verify-governance.mjs`\n");
r = run(d);
chk("readme_bridge_count_fails", r.code !== 0 && /声称 999 个 @JavascriptInterface/.test(r.out), r.out.slice(0, 300));

// ---- 21. 改了标题却没同步目录 ----
d = repo();
edit(d, "README.md", "- [架构](#架构)\n\n## 架构设计\n\n约 0.0k 行 JS（1 个 @JavascriptInterface 方法）\n"
  + "`tools/verify-permission-unit.mjs` `tools/verify-subagent-unit.mjs`\n"
  + "`tools/check-anti-tamper.mjs` `tools/verify-pr-governance.mjs` `tools/verify-governance.mjs`\n"
  + "`ci.yml` `codeql.yml` `scorecard.yml`\n");
r = run(d);
chk("toc_drift_fails", r.code !== 0 && /目录与二级标题不一致/.test(r.out), r.out.slice(0, 300));

// ---- 22. 新增工作流没写进 README 的 CI 表 ----
d = repo();
edit(d, ".github/workflows/extra.yml",
  "permissions:\n  contents: read\njobs:\n  a:\n    timeout-minutes: 5\n    steps:\n      - run: echo hi\n");
r = run(d);
chk("readme_missing_workflow_fails", r.code !== 0 && /CI 表里没有 extra\.yml/.test(r.out), r.out.slice(0, 300));

// ---- 23. assets 新增脚本没加进 CI 的语法检查 ----
d = repo();
edit(d, "pi-app/src/main/assets/extra.js", "var y = 1;\n");
execFileSync("git", ["add", "-A"], { cwd: d, env: GITENV });
execFileSync("git", ["commit", "-q", "-m", "add"], { cwd: d, env: GITENV });
r = run(d);
chk("unchecked_asset_fails", r.code !== 0 && /没有对 assets\/extra\.js 做 node --check/.test(r.out), r.out.slice(0, 300));

// ---- 24. Kotlin 化 MainActivity 后门禁仍应认出 bridge ----
d = repo();
const javaPath = path.join(d, "pi-app/src/main/java/dev/pidesktop/MainActivity.java");
fs.writeFileSync(javaPath.replace(/\.java$/, ".kt"), fs.readFileSync(javaPath, "utf8"));
fs.unlinkSync(javaPath);
r = run(d);
chk("kotlin_main_activity_passes", r.code === 0, r.out.slice(0, 300));

// ---- 25. 缺 SSOT 清单 ----
d = repo(); fs.unlinkSync(path.join(d, "ssot/manifest.json"));
r = run(d);
chk("ssot_missing_fails", r.code !== 0 && /缺少 SSOT 单一事实来源/.test(r.out), r.out.slice(0, 300));

// ---- 26. ssot versionCode 与 build.gradle.kts 漂移 ----
d = repo();
{
  const p = path.join(d, "ssot/manifest.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.app.versionCode = 96;
  fs.writeFileSync(p, JSON.stringify(m, null, 2));
}
r = run(d);
chk("ssot_version_drift_fails", r.code !== 0 && /ssot\/gradle: versionCode/.test(r.out), r.out.slice(0, 300));

// ---- 27. ssot minSdk 与 build.gradle.kts 漂移 ----
d = repo();
{
  const p = path.join(d, "ssot/manifest.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.app.minSdk = 29;
  fs.writeFileSync(p, JSON.stringify(m, null, 2));
}
r = run(d);
chk("ssot_minsdk_drift_fails", r.code !== 0 && /ssot\/gradle: minSdk/.test(r.out), r.out.slice(0, 300));

// ---- 28. Fermix pin 不是 40 位小写 hex ----
d = repo();
{
  const p = path.join(d, "ssot/manifest.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.fermix.commit = "main";
  fs.writeFileSync(p, JSON.stringify(m, null, 2));
}
r = run(d);
chk("ssot_fermix_pin_fails", r.code !== 0 && /fermix\.commit 必须是 40 位小写 hex/.test(r.out), r.out.slice(0, 300));

// ---- 29. ssot Pi 运行时包名与 PiUpdater.kt 漂移 ----
d = repo();
{
  const p = path.join(d, "ssot/manifest.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.piRuntime.package = "@earendil-works/other-agent";
  fs.writeFileSync(p, JSON.stringify(m, null, 2));
}
r = run(d);
chk("ssot_pi_package_drift_fails", r.code !== 0 && /PiUpdater 的包名/.test(r.out), r.out.slice(0, 300));

// ---- 30. ssot versionName 与 CHANGELOG 段落漂移 ----
d = repo();
{
  const p = path.join(d, "ssot/manifest.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.app.versionName = "1.4.3";
  fs.writeFileSync(p, JSON.stringify(m, null, 2));
}
r = run(d);
chk("ssot_versionname_changelog_fails", r.code !== 0 && /ssot\/gradle: versionName/.test(r.out), r.out.slice(0, 300));

// ---- 31. 测试按修复叙事命名（fix-*.test.mjs） ----
d = repo();
edit(d, "tools/fix-login.mjs", "// fix\n");
edit(d, "tools/fix-login.test.mjs", "// fix test\n");
r = run(d);
chk("narrative_test_name_fails", r.code !== 0 && /叙事词/.test(r.out), r.out.slice(0, 300));

// ---- 32. 测试文件名不是 kebab-case ----
d = repo();
edit(d, "tools/BadName.mjs", "// x\n");
edit(d, "tools/BadName.test.mjs", "// x\n");
r = run(d);
chk("non_kebab_test_name_fails", r.code !== 0 && /kebab-case/.test(r.out), r.out.slice(0, 300));

// ---- 33. 孤立测试没有同名契约实现 ----
d = repo();
edit(d, "tools/orphan.test.mjs", "// orphan\n");
r = run(d);
chk("orphan_test_fails", r.code !== 0 && /没有同名契约实现/.test(r.out), r.out.slice(0, 300));

for (const x of cleanup) fs.rmSync(x, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("GOVERNANCE SELFTEST FAILED"); process.exit(1); }
console.log("GOVERNANCE SELFTEST PASS");
