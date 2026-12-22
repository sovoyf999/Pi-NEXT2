// Deterministic governance & OpenSSF supply-chain hygiene gate.
//
// 设计原则：
//   - 只用 Node 内置模块，零新增依赖（不污染 package-lock.json）。
//   - 失败必须给出可执行的中文/英文提示，禁止抛未捕获异常。
//   - 只校验“可静态确定”的性质；凡是需要网络的检查（Action pin ↔ tag 映射）
//     降级为 warning，可用 SKIP_PIN_CHECK=1 关闭。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const warnings = [];

function must(cond, msg) {
  if (!cond) failures.push(msg);
}
function warn(msg) {
  warnings.push(msg);
}
function read(rel) {
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch {
    return "";
  }
}

// Java → Kotlin 迁移期间，同一个类可能变成 .kt。门禁不能被文件后缀绑死：
// 先读 .kt，再退 .java，两个都没有才返回空串（由调用方报缺文件）。
function readJavaOrKt(className) {
  const dir = "pi-app/src/main/java/dev/pidesktop/";
  return read(`${dir}${className}.kt`) || read(`${dir}${className}.java`);
}

// 1. 必需的治理 / 安全文件
for (const rel of [
  "LICENSE",
  "CHANGELOG.md",
  "THIRD-PARTY.md",
  "SECURITY.md",
  "AGENTS.md",
  "permission-extension.js",
  "pi-app/build.gradle.kts",
  "pi-app/src/main/AndroidManifest.xml",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/scorecard.yml",
]) {
  must(fs.existsSync(path.join(root, rel)), `缺少必需的治理文件: ${rel}`);
}

// 版本号必须与 README / AGENTS 的发布说明处于同一量级，避免又出现
// “仓库 1.1.1、Release 1.1.3”这种二进制无法复现的漂移。
const gradleApp = read("pi-app/build.gradle.kts");
const vc = gradleApp.match(/versionCode\s*=\s*(\d+)/);
const vn = gradleApp.match(/versionName\s*=\s*"([^"]+)"/);
must(!!vc && !!vn, "pi-app/build.gradle.kts: 缺少 versionCode / versionName");
if (vc && vn) {
  must(Number(vc[1]) >= 79, `versionCode 必须单调递增（当前 ${vc[1]}，基线 78）`);
  // Derive the semver floor from the highest local tag when available; a
  // shallow CI clone falls back to the checked-in baseline.
  let base = [1, 1, 7];
  try {
    const tags = execFileSync("git", ["tag", "--list", "v*"], {
      cwd: root, encoding: "utf8", env: gitEnv(),
    }).split("\n");
    for (const t of tags) {
      const m = t.trim().match(/^v(\d+)\.(\d+)\.(\d+)$/);
      if (!m) continue;
      const v = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (v[0] > base[0]
        || (v[0] === base[0] && (v[1] > base[1]
          || (v[1] === base[1] && v[2] > base[2])))) base = v;
    }
  } catch (e) {
    warn(`无法从 git tag 推导版本基线，使用 ${base.join(".")}`);
  }
  // 改名/重开版本序列：ssot 里声明了 versionSeries 时，tag 基线不再适用
  // （Pi Desktop 1.7.2 → Pi-NEXT 0.1β 就是这种情况）。这时改用 versionCode
  // 保证单调递增，避免「改个名字就能把版本倒退」变成漏洞。
  let series = "";
  try { series = (JSON.parse(read("ssot/manifest.json")).app || {}).versionSeries || ""; } catch { /* 下面按老规则校验 */ }
  if (series) {
    must(/^[a-z0-9-]+$/.test(series), `ssot.app.versionSeries 必须是 kebab-case（当前 ${series}）`);
  } else {
    const sem = vn[1].split(".").map((n) => Number(n) || 0);
    const newer = sem[0] > base[0]
      || (sem[0] === base[0] && (sem[1] > base[1]
        || (sem[1] === base[1] && sem[2] >= base[2])));
    must(newer, `versionName 落后于基线 ${base.join(".")}（当前 ${vn[1]}）`);
  }

  // 文档里的发布基线必须和构建脚本一致，避免文档写 1.1.5、APK 却是另一个版本。
  const sec = read("SECURITY.md");
  const ag = read("AGENTS.md");
  const baseNote = `versionCode ${vc[1]} / versionName ${vn[1]}`;
  must(sec.includes(baseNote), `SECURITY.md 的版本基线必须是 ${baseNote}`);
  must(ag.includes(baseNote), `AGENTS.md 的版本基线必须是 ${baseNote}`);

  // 每个发布版本在 CHANGELOG.md 里都要有自己的段落，且写的是同一个 versionCode。
  const log = read("CHANGELOG.md");
  const head = `## ${vn[1]} — versionCode ${vc[1]}`;
  must(log.includes(head), `CHANGELOG.md 缺少当前版本的段落「${head}」`);
}

// SSOT：ssot/manifest.json 是跨文件复用常量的单一事实来源（versionCode /
// versionName / 应用身份 / 内置 Pi 运行时范围 / Fermix pin SHA）。消费方
// （build.gradle.kts、SECURITY.md、AGENTS.md、CHANGELOG.md、PiUpdater.kt）
// 只读它——任何一处漂移都必须变红。
{
  const raw = read("ssot/manifest.json");
  let ssot = null;
  if (!raw) failures.push("缺少 SSOT 单一事实来源: ssot/manifest.json");
  else {
    try { ssot = JSON.parse(raw); } catch (e) { failures.push(`ssot/manifest.json 不是合法 JSON: ${e.message}`); }
  }
  if (ssot) {
    const app = ssot.app || {};
    const pi = ssot.piRuntime || {};
    const fmx = ssot.fermix || {};
    must(/^[0-9]+$/.test(String(app.versionCode)), "ssot: app.versionCode 必须是数字");
    // 允许 x.y[.z] 后面跟版本标签（0.1β、1.0.0-beta.1）。要求以数字开头且至少
    // 两段数字 —— WebBridge.compareVersions 的版本解析器也是这个假设，写成
    // 别的形状会让「检查更新」永远判不出新旧。
    must(typeof app.versionName === "string" && /^\d+(\.\d+){1,2}([^\s\d.][^\s]*)?$/.test(app.versionName),
      "ssot: app.versionName 必须以两段以上数字开头（0.1β / 1.0.0-beta.1 都可以）");
    must(typeof app.applicationId === "string" && app.applicationId.length > 0, "ssot: app.applicationId 缺失");
    must(Number.isInteger(app.minSdk), "ssot: app.minSdk 必须是整数");
    must(Number.isInteger(app.targetSdk), "ssot: app.targetSdk 必须是整数");
    must(typeof pi.package === "string" && pi.package.length > 0, "ssot: piRuntime.package 缺失");
    must(typeof pi.bundledVersion === "string" && pi.bundledVersion.length > 0, "ssot: piRuntime.bundledVersion 缺失");
    must(typeof pi.distTagsUrl === "string" && /^https:\/\//.test(pi.distTagsUrl || ""),
      "ssot: piRuntime.distTagsUrl 必须是 https URL");
    must(typeof fmx.repo === "string" && /^https:\/\/github\.com\//.test(fmx.repo || ""),
      "ssot: fermix.repo 必须是 GitHub 仓库地址");
    must(/^[0-9a-f]{40}$/.test(fmx.commit || ""), "ssot: fermix.commit 必须是 40 位小写 hex 的提交 SHA");
    must(typeof fmx.compilerVersion === "string" && fmx.compilerVersion.length > 0, "ssot: fermix.compilerVersion 缺失");
    must(typeof fmx.abiVersion === "string" && fmx.abiVersion.length > 0, "ssot: fermix.abiVersion 缺失");

    // 构建脚本（Gradle）必须与 manifest 一致
    const grab = (re) => { const m = gradleApp.match(re); return m ? m[1] : ""; };
    const gNamespace = grab(/namespace\s*=\s*"([^"]+)"/);
    const gAppId = grab(/applicationId\s*=\s*"([^"]+)"/);
    const expectedNs = app.namespace || app.applicationId;
    must(typeof expectedNs === "string" && expectedNs.length > 0, "ssot: app.namespace 必须是非空字符串");
    must(gNamespace === expectedNs, `ssot/gradle: namespace 与 ssot.app.namespace 不一致（${gNamespace} vs ${expectedNs}）`);
    must(gAppId === app.applicationId, `ssot/gradle: applicationId 与 ssot.app.applicationId 不一致（${gAppId} vs ${app.applicationId}）`);
    const gMin = grab(/minSdk\s*=\s*(\d+)/);
    const gTarget = grab(/targetSdk\s*=\s*(\d+)/);
    must(Number(gMin) === app.minSdk, `ssot/gradle: minSdk 与 ssot.app.minSdk 不一致（${gMin} vs ${app.minSdk}）`);
    must(Number(gTarget) === app.targetSdk, `ssot/gradle: targetSdk 与 ssot.app.targetSdk 不一致（${gTarget} vs ${app.targetSdk}）`);
    const gVc = grab(/versionCode\s*=\s*(\d+)/);
    const gVn = grab(/versionName\s*=\s*"([^"]+)"/);
    must(Number(gVc) === Number(app.versionCode), `ssot/gradle: versionCode 与 ssot.app.versionCode 不一致（${gVc} vs ${app.versionCode}）`);
    must(gVn === app.versionName, `ssot/gradle: versionName 与 ssot.app.versionName 不一致（${gVn} vs ${app.versionName}）`);

    // 文档基线 + CHANGELOG 段落
    const note = `versionCode ${app.versionCode} / versionName ${app.versionName}`;
    must(read("SECURITY.md").includes(note), `ssot: SECURITY.md 的版本基线必须是 ${note}`);
    must(read("AGENTS.md").includes(note), `ssot: AGENTS.md 的版本基线必须是 ${note}`);
    must(read("CHANGELOG.md").includes(`## ${app.versionName} — versionCode ${app.versionCode}`),
      `ssot: CHANGELOG.md 缺少「## ${app.versionName} — versionCode ${app.versionCode}」段落`);

    // 原生侧的 Pi 运行时包名/dist-tags 地址也是消费方
    const updater = readJavaOrKt("PiUpdater");
    must(updater.includes(`"${pi.package}"`), "ssot: PiUpdater 的包名与 ssot.piRuntime.package 不一致");
    must(updater.includes(pi.distTagsUrl), "ssot: PiUpdater 的 dist-tags 地址与 ssot.piRuntime.distTagsUrl 不一致");
  }
}

// 权限扩展的唯一源码与打包副本必须逐字节一致；否则设备加载的是旧门禁。
function sha(rel) {
  try {
    return createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex");
  } catch {
    return "";
  }
}
const permSrc = sha("permission-extension.js");
const permAsset = sha("pi-app/src/main/assets/pi-permission.js");
must(permSrc !== "", "缺少 permission-extension.js");
must(permAsset !== "", "缺少 pi-app/src/main/assets/pi-permission.js");
must(permSrc === permAsset, "permission-extension.js 与 pi-app/src/main/assets/pi-permission.js 不一致");

// Qedium 的几个函数级单测（permission / subagent / ask）都在下面的 GATES 里，
// 存在性与 CI 调用由那份清单统一校验——门禁清单只写一份，避免两处漂移。
const ci = read(".github/workflows/ci.yml");

// 门禁自己也要有测试。一个悄悄失效的门禁比没有门禁更危险：
// 它给人“已经检查过了”的错觉，而实际上正则写错、异常被吞，永远输出 OK。
// 所以这里强制每个治理脚本都配一份 .test.mjs，并且 CI 必须真的调用。
const GATES = [
  "verify-governance",
  "check-anti-tamper",
  "verify-pr-governance",
  "verify-permission-unit",
  "verify-subagent-unit",
  "verify-ask-unit",
  "verify-pi-runtime",
  "verify-keyboard-pos",
  "verify-i18n",
  "verify-app-ts",
  "verify-accent-ink",
  "verify-webview-ui",
  "verify-css-vars",
  "verify-protocol",
  "verify-lint",
  "verify-ui-style",
  "verify-governance-unit",
  "verify-fermix",
  "verify-fmx-abi",
  "verify-doc-tavern",
  "verify-builtin-skills",
  "verify-webfetch-unit",
  "verify-system-unit",
  "verify-component-unit",
  "verify-backup-unit",
  "verify-git-unit",
  "verify-schedule-unit",
  "verify-quota-unit",
  "verify-office-unit",
  "verify-path-unit",
  "verify-browser-unit",
];
for (const g of GATES) {
  const script = `tools/${g}.mjs`;
  const test = `tools/${g}.test.mjs`;
  must(fs.existsSync(path.join(root, script)), `缺少治理脚本: ${script}`);
  must(fs.existsSync(path.join(root, test)), `治理脚本没有自测: ${test}（门禁失效时没人会发现）`);
  must(ci.includes(`${g}.test.mjs`), `ci.yml 未运行 ${test}`);
}

// 5. 契约级测试减熵纪律：测试文件名只描述契约域（小写 kebab-case，禁止
//    修复/PR/Issue 叙事或编号），并且每个 *.test.mjs 必须有同名实现文件——
//    一个契约域一份测试，不允许按补丁不断新增/追加。
{
  const toolsDir = path.join(root, "tools");
  let tests = [];
  try { tests = fs.readdirSync(toolsDir).filter((f) => f.endsWith(".test.mjs")); } catch { tests = []; }
  must(tests.length > 0, "tools/ 下没有任何 *.test.mjs 契约测试");
  const narrative = /(^|-)(fix|fixes|hotfix|bug|bugs|regression|edge|cases|patch|smoke|tmp|temp)(-|\d|$)|(^|-)pr\d+(-|$)|(^|-)issue\d+(-|$)/i;
  for (const f of tests) {
    const base = f.slice(0, -".test.mjs".length);
    must(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(base),
      `tools/${f}: 测试文件名必须是纯小写 kebab-case 的契约名（如 verify-fermix.test.mjs）`);
    must(!narrative.test(base),
      `tools/${f}: 测试文件名带了修复/PR/Issue 叙事词或编号——就地更新对应契约测试，不新增叙事文件`);
    must(fs.existsSync(path.join(toolsDir, base + ".mjs")),
      `tools/${f}: 没有同名契约实现 tools/${base}.mjs（一个契约域一份测试，禁止孤立/重复追加）`);
  }
}

// 文档漂移：README 是给外面看的那份，最容易和代码走散——加了门禁不写进去、
// 删了脚本还留在清单里、改了行数不改说明。这几条机械对齐，别再靠人记得。
{
  for (const doc of ["README.md", "README.en.md"]) {
    const body = read(doc);
    if (!body) continue;
    for (const g of GATES) {
      must(body.includes(`tools/${g}.mjs`), `${doc}: 验证章节没提到门禁 tools/${g}.mjs（文档漂移）`);
    }
    // README 里引用的每个 tools/ 路径都必须真实存在
    for (const m of body.matchAll(/tools\/[A-Za-z0-9._-]+\.(?:mjs|py)/g)) {
      must(fs.existsSync(path.join(root, m[0])), `${doc}: 引用了不存在的 ${m[0]}`);
    }
    // 架构图里的行数/方法数一旦写成具体数字就要对得上，否则干脆别写。
    // 中英文两份写法不同（"约 12.0k 行 JS" vs "~12.0k lines JS"，括号也分全角半角），
    // 每条都给两个模式，漏掉一种就等于那份文档根本没被检查。
    const claim = (...pats) => {
      for (const p of pats) {
        const m = body.match(p);
        if (m) return m[1];
      }
      return null;
    };
    const thousands = (file) => {
      const n = read(file).split("\n").length;
      return (Math.round(n / 100) / 10).toFixed(1);
    };
    const jsLines = thousands("pi-app/src/main/assets/app.js");
    const claimedJs = claim(/~([\d.]+)k lines JS/, /约\s*([\d.]+)k\s*行\s*JS/);
    must(claimedJs !== null, `${doc}: 架构图没写 JS 行数（无法机械校验，等于放弃这条漂移检查）`);
    if (claimedJs !== null) {
      must(claimedJs === jsLines, `${doc}: 声称 ${claimedJs}k 行 JS，实际 ${jsLines}k`);
    }
    const cssLines = thousands("pi-app/src/main/assets/app.css");
    const claimedCss = claim(/~([\d.]+)k lines CSS/, /([\d.]+)k\s*行\s*CSS/);
    if (claimedCss !== null) {
      must(claimedCss === cssLines, `${doc}: 声称 ${claimedCss}k 行 CSS，实际 ${cssLines}k`);
    }
    const bridged = String(((readJavaOrKt("WebBridge") || readJavaOrKt("MainActivity"))
      .match(/@JavascriptInterface/g) || []).length);
    const claimedIf = claim(/\((\d+) @JavascriptInterface methods\)/, /（(\d+) 个 @JavascriptInterface 方法）/);
    must(claimedIf !== null, `${doc}: 架构图没写 @JavascriptInterface 数量`);
    if (claimedIf !== null) {
      must(claimedIf === bridged, `${doc}: 声称 ${claimedIf} 个 @JavascriptInterface，实际 ${bridged}`);
    }
  }
  // README 的 CI 表必须覆盖目录下每一条工作流。新增一条却忘了写，读者就会以为
  // 只有表里那些在跑——漏掉的往往正是新加的那道检查。
  for (const doc of ["README.md", "README.en.md"]) {
    const body = read(doc);
    if (!body) continue;
    const listed = new Set([...body.matchAll(/`([a-z0-9-]+\.yml)`/g)].map((m) => m[1]));
    for (const wf of fs.readdirSync(path.join(root, ".github/workflows"))) {
      if (!wf.endsWith(".yml") && !wf.endsWith(".yaml")) continue;
      must(listed.has(wf), `${doc}: CI 表里没有 ${wf}（新增工作流没写进文档）`);
    }
  }
  // 手写目录最容易在改标题后走散：锚点还在，点进去却找不到那一节。
  // 目录条目（排除「目录」自身）必须与二级标题一一对应、顺序一致。
  for (const doc of ["README.md", "README.en.md"]) {
    const body = read(doc);
    if (!body) continue;
    const toc = [...body.matchAll(/^- \[([^\]]+)\]\(#[^)]+\)$/gm)].map((m) => m[1]);
    if (!toc.length) continue;
    const heads = [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1])
      .filter((h) => !/^(目录|Contents)$/.test(h));
    const drift = toc.length !== heads.length
      || toc.some((t, i) => t !== heads[i]);
    must(!drift, `${doc}: 目录与二级标题不一致（目录 ${toc.length} 项 / 标题 ${heads.length} 个；`
      + `改标题后请同步锚点）`);
  }
  // CI 的语法清单与 assets 里的脚本必须对得上：新增脚本没加进 CI 就是没人检查。
  const syntaxList = [...ci.matchAll(/node --check pi-app\/src\/main\/assets\/([A-Za-z0-9._-]+)\.js/g)].map((m) => m[1]);
  const shipped = fs.readdirSync(path.join(root, "pi-app/src/main/assets"))
    .filter((f) => f.endsWith(".js") && f !== "xterm.js" && f !== "marked.js" && f !== "purify.js" && f !== "addon-fit.js")
    .map((f) => f.slice(0, -3));
  for (const s of shipped) must(syntaxList.includes(s), `ci.yml 没有对 assets/${s}.js 做 node --check`);
}

// 2. workflow 供应链卫生
const wfDir = path.join(root, ".github/workflows");
// 一个仓库只拉一次 tag 列表，避免逐条 ls-remote 把 CI 拖慢。
const pinTasks = [];
const tagCache = new Map();

if (fs.existsSync(wfDir)) {
  for (const file of fs.readdirSync(wfDir).filter((f) => /\.(ya?ml)$/.test(f))) {
    const raw = fs.readFileSync(path.join(wfDir, file), "utf8");
    // 去掉整行注释，避免 `# permissions:` 之类的文本骗过正则
    const content = raw.replace(/^[ \t]*#.*/gm, "");

    must(/^permissions:[ \t]*\S/m.test(content) || /^permissions:[ \t]*$/m.test(content), `${file}: 缺少顶层 permissions: 声明（最小权限）`);
    must(/timeout-minutes:[ \t]*\d+/m.test(content), `${file}: 缺少 jobs.*.timeout-minutes`);
    must(
      !/(^|\n)[ \t]*(?:-[ \t]*)?pull_request_target[ \t]*(?::|$)/.test(content),
      `${file}: 禁止 pull_request_target（fork PR 携带 base 仓 secrets 的经典入口）`,
    );

    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*([^\s#]+)/);
      if (!m) continue;
      const ref = m[1];
      if (ref.startsWith("./")) continue; // 本地 composite action

      must(/@[0-9a-f]{40}(?:[ \t]|$)/.test(ref + " "), `${file}: "${ref}" 必须锁定 40 位完整 Commit SHA`);

      const stepBody = stepBlock(lines, i);

      // 只读取仓库内容的 checkout step 必须留凭据 —— 这是 AGENTS.md 的红线，
      // 之前只写在文档里、没有任何机器校验。
      if (/(^|\/)checkout@/.test(ref)) {
        must(
          /persist-credentials:[ \t]*false/.test(stepBody),
          `${file}: ${ref} 的 step 必须显式 with.persist-credentials: false`,
        );
      }

      const tagM = lines[i].match(/#[ \t]*(v[0-9][0-9A-Za-z.\-_]*)[ \t]*$/);
      if (/@[0-9a-f]{40}/.test(ref) && !tagM) {
        warn(`${file}: 第 ${i + 1} 行的 SHA 锁没有标注对应 tag（如 "# v7"），无法审计回滚点`);
      }
      if (tagM && process.env.SKIP_PIN_CHECK !== "1") {
        // `github/codeql-action/init@<sha>` 的仓库是前两段，`init` 只是子目录
        const [owner, name] = ref.split("@")[0].split("/");
        pinTasks.push({ file, repo: `${owner}/${name}`, pin: ref.split("@")[1], tag: tagM[1], line: i + 1 });
      }
    }
  }
}

function stepBlock(lines, start) {
  const keyCol = lines[start].indexOf("uses:");
  const out = [];
  for (let j = start + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) continue;
    if (l.search(/\S/) < keyCol) break;
    out.push(l);
  }
  return out.join("\n");
}

function fetchTags(repo) {
  if (tagCache.has(repo)) return tagCache.get(repo);
  let res;
  try {
    const out = execFileSync("git", ["ls-remote", "--tags", `https://github.com/${repo}`], {
      encoding: "utf8",
      timeout: 30000,
      env: gitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const byTag = new Map();
    const tagOfSha = new Map();
    for (const line of out.split("\n")) {
      const [sha, refName] = line.split("\t");
      if (!sha || !refName) continue;
      if (!/^[0-9a-f]{40}$/.test(sha)) continue;
      const m = refName.match(/^refs\/tags\/(.+?)(\^\{})?$/);
      if (!m) continue;
      const tag = m[1];
      if (m[2]) {
        // 解引用后的 commit —— 这才是 `uses: owner/repo@<sha>` 能用的东西
        byTag.set(tag, sha);
        if (!tagOfSha.has(sha)) tagOfSha.set(sha, tag);
      } else if (!byTag.has(tag)) {
        // 轻量 tag：对象 sha 就是 commit
        byTag.set(tag, sha);
        if (!tagOfSha.has(sha)) tagOfSha.set(sha, tag);
      }
    }
    res = { ok: true, byTag, tagOfSha };
  } catch (e) {
    res = { ok: false, error: String(e.message).split("\n")[0] };
  }
  tagCache.set(repo, res);
  return res;
}

// 校验 pin 确实是该仓库某个已发布 tag 指向的 commit，且与注释的 major 对得上。
function verifyPins(tasks) {
  for (const t of tasks) {
    const info = fetchTags(t.repo);
    if (!info.ok) {
      warn(`${t.file}: 无法联网校验 ${t.repo} 的 tag（${info.error}），已跳过 pin 映射校验`);
      continue;
    }
    const exact = info.byTag.get(t.tag);
    if (exact) {
      if (exact === t.pin) continue;
      // 注释的 tag 存在但 pin 不是它 —— 看看 pin 属于哪个 tag
      const actual = info.tagOfSha.get(t.pin);
      if (!actual) {
        failures.push(`${t.file}:${t.line} ${t.repo}@${t.pin.slice(0, 12)}… 不是 ${t.repo} 任何已发布 tag 的 commit（注释写 ${t.tag}）`);
        continue;
      }
      const majorOf = (v) => (v.match(/^v\d+/) || [v])[0];
      if (majorOf(actual) === majorOf(t.tag)) {
        warn(`${t.file}: pin 实际是 ${actual} 的 commit，注释只写了 ${t.tag}（建议注释写精确版本）`);
        continue;
      }
      failures.push(`${t.file}:${t.line} pin 对应 ${actual}，与注释的 ${t.tag} 不同 major`);
      continue;
    }
    // tag 不存在（例如只 bump 了 SHA 没更新注释）
    const actual = info.tagOfSha.get(t.pin);
    if (actual) {
      failures.push(`${t.file}:${t.line} ${t.repo} 上不存在 tag ${t.tag}；pin 实际对应 ${actual}`);
    } else {
      warn(`${t.file}: ${t.repo} 上找不到 tag ${t.tag}，也无法确认 pin ${t.pin.slice(0, 12)}… 的来源`);
    }
  }
}

// 3. 禁止提交编译产物 / 密钥库（zip 里含 assets/usr.zip）
verifyPins(pinTasks);
const forbiddenExt = /\.(apk|aab|ap_|dex|jar|aar|so|so\.\d+|dll|dylib|zip|tgz|gz|pyc|pyo|class|o|keystore|jks|jks\d*|pem|p12|pfx)$/i;
// 两个带源码的例外：Gradle 官方 wrapper 与由 pi-app/src/main/jni/pty.c 编译出的
// 8 KB JNI 库。其余二进制一律不入库（usr.zip 走 Release）。
const allowedBinary = new Set([
  "gradle/wrapper/gradle-wrapper.jar",
  "pi-app/src/main/jniLibs/arm64-v8a/libpty.so",
  "pi-app/src/main/jniLibs/arm64-v8a/libfmx_rules.so",
]);
let tracked = [];
try {
  tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", env: gitEnv() })
    .split("\n")
    .filter(Boolean);
} catch (e) {
  // 没有 .git（源码包 / Release tarball）或 git 配置损坏时，退回文件系统遍历，
  // 绝不让门禁抛异常中断。
  warn(`git ls-files 不可用（${String(e.message).split("\n")[0]}），改用文件系统遍历`);
  tracked = walk(root, "");
}
for (const f of tracked) {
  if (/^node_modules\//.test(f)) continue;
  must(!forbiddenExt.test(f) || allowedBinary.has(f), `仓库中跟踪了禁止的二进制/密钥文件: ${f}`);
}

// Pin the Gradle wrapper itself; a swapped wrapper.jar is a supply-chain hole
// that the existing Action SHA checks would not catch.
const wrapperJar = "gradle/wrapper/gradle-wrapper.jar";
if (tracked.includes(wrapperJar)) {
  try {
    const sha = createHash("sha256")
      .update(fs.readFileSync(path.join(root, wrapperJar)))
      .digest("hex");
    must(sha === "497c8c2a7e5031f6aa847f88104aa80a93532ec32ee17bdb8d1d2f67a194a9c7",
      `gradle-wrapper.jar 哈希不在白名单: ${sha}`);
  } catch (e) {
    must(false, `无法校验 ${wrapperJar}: ${e.message}`);
  }
  // 这里不锁死具体版本：AGP 每次小步升级都会把最低 Gradle 一起抬高
  // （9.5.3 要求 ≥ 9.6.0）。只要求「是个 Gradle 9.x 的 bin 包、且版本
  // 不低于 AGP 声明的最低值」，避免每次升级都要改门禁。
  const props = read("gradle/wrapper/gradle-wrapper.properties");
  const gm = props.match(/gradle-(\d+)\.(\d+)(?:\.(\d+))?-bin\.zip/);
  must(!!gm, "gradle-wrapper.properties: distributionUrl 不是 Gradle x.y.z-bin.zip");
  if (gm) {
    const major = Number(gm[1]), minor = Number(gm[2]);
    must(major >= 9, `gradle-wrapper.properties: Gradle 主版本至少 9（当前 ${major}.${minor}）`);
    must(major > 9 || minor >= 6,
      `gradle-wrapper.properties: AGP 9.5.x 要求 Gradle ≥ 9.6（当前 ${major}.${minor}）`);
  }
}

function walk(dir, rel) {
  const acc = [];
  for (const name of fs.readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const r = rel ? `${rel}/${name}` : name;
    const st = fs.statSync(path.join(dir, name));
    if (st.isDirectory()) acc.push(...walk(path.join(dir, name), r));
    else acc.push(r);
  }
  return acc;
}

function gitEnv() {
  return { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
}

// 4. 信任边界一致性：工具确认扩展在 Java 侧的两条拉起路径（TUI / RPC）都必须挂载
//    usr/share/pi/pi-permission.js，否则确认门禁会在设备上静默失效。
const piSvc = readJavaOrKt("PiService");
if (piSvc) {
  const mounts = (piSvc.match(/--extension/g) || []).length;
  must(mounts >= 2, "PiService.kt: TUI 与 RPC 两条路径都应显式挂载 pi-permission.js");
  must(/permissionExtensionFile\s*\(/.test(piSvc),
    "PiService.kt: 缺少 permissionExtensionFile()，权限扩展应优先使用 APK assets 的可更新副本");
  if (/approveExt\.isFile\(\)\s*&&\s*pref\("extensions",\s*true\)/.test(piSvc)) {
    must(false, "PiService.kt: pi-permission.js 不允许再受 extensions 开关控制");
  }
} else {
  must(false, "缺少 pi-app/src/main/java/dev/pidesktop/PiService.kt");
}

// 5. 版本来源唯一性（负向断言）：UI 里不允许写死 Pi 运行时版本。
//    运行时版本只能来自 bridge.appInfo() 读内置 usr 的 package.json，否则 Pi 一升级
//    界面就开始说谎（1.4.0 那次就是这么来的：设置页写死 “Pi 1.9.1”）。
const assetDir = "pi-app/src/main/assets";
for (const f of fs.readdirSync(path.join(root, assetDir))) {
  if (!/\.(js|html|css)$/.test(f)) continue;
  // miuix-settings.js 是打包好的第三方 UI 库，压缩成一行，单独按字面量检查。
  const body = read(`${assetDir}/${f}`);
  if (!body) continue;
  const hits = body.match(/Pi\s*1\.\d+\.\d+/g);
  must(!hits, `${assetDir}/${f}: 写死了 Pi 运行时版本 ${hits ? hits.join("、") : ""}，应从 bridge.appInfo() 读取`);
}

// 6. 桥接契约（从代码反向抽取）：页面 JS 里调用的每个 bridge 方法，Java 侧必须真的
//    挂着 @JavascriptInterface。少一个就是设备上静默失效（点了没反应、不报错），
//    比崩溃更难查——所以让它在 CI 里直接红。
{
  const javaSrc = readJavaOrKt("WebBridge") || readJavaOrKt("MainActivity");
  const exposed = new Set();
  const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+[\w<>\[\].]+\s+(\w+)\s*\(/g;
  let m;
  while ((m = re.exec(javaSrc)) !== null) exposed.add(m[1]);
  must(exposed.size > 0, "WebBridge/MainActivity: 没找到任何 @JavascriptInterface 方法");
  const called = new Set();
  for (const f of fs.readdirSync(path.join(root, assetDir))) {
    if (!/\.js$/.test(f) || f === "miuix-settings.js") continue;
    const body = read(`${assetDir}/${f}`);
    const cr = /bridge\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let c;
    while ((c = cr.exec(body)) !== null) called.add(c[1]);
  }
  const missing = [...called].filter((n) => !exposed.has(n)).sort();
  must(missing.length === 0,
    `页面调用了 Java 侧不存在的 bridge 方法: ${missing.join("、")}（会静默失效）`);
}

// 7. 路径不得拼进 CSS 选择器。
//    CodeQL 报过 `[data-path="' + path.replace(/"/g, '\\"') + '"]`：只转义引号、
//    不转义反斜杠，路径里带 `\` 就拼出坏选择器（要么查不到、要么抛 SyntaxError）。
//    正确的做法是遍历子节点直接比属性值，压根不构造选择器。
{
  for (const f of fs.readdirSync(path.join(root, assetDir))) {
    if (!/\.js$/.test(f) || f === "miuix-settings.js") continue;
    const body = read(`${assetDir}/${f}`);
    if (!body) continue;
    const lines = body.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // 形如 querySelector('[data-path="' + path + '"]') —— 变量从中间拼进属性选择器。
      // 字面量是单引号串，内部可以有双引号，所以用 [^']* 而不是 [^'"]*。
      if (!/querySelector(All)?\s*\(\s*'[^']*\[[\w-]+\s*=\s*['"]\s*['"]?\s*\+/.test(line)
        && !/querySelector(All)?\s*\(\s*"[^"]*\[[\w-]+\s*=\s*['"]\s*['"]?\s*\+/.test(line)) continue;
      must(false, `${assetDir}/${f}:${i + 1}: 把变量拼进了 CSS 属性选择器，需转义整条路径；`
        + "改为遍历子节点比较 getAttribute()（见 hasArtifactPath）");
    }
  }
}

if (warnings.length) {
  console.log("GOVERNANCE WARNINGS:");
  for (const w of warnings) console.log("  ~ " + w);
}
if (failures.length) {
  console.error("GOVERNANCE GATE FAILED:");
  for (const msg of failures) console.error("  - " + msg);
  process.exit(1);
}
console.log(
  `governance gate OK: docs + pinned & verified actions (${pinTasks.length} pins checked), permissions/persist-credentials enforced, ${tracked.length} tracked files with zero binary artifacts`,
);
