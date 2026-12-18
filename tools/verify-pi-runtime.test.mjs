// verify-pi-runtime.mjs 的自测。
//
// 复制一份真实仓库到临时目录，然后逐个「拆掉一环」，确认门禁都会变红。
// 这条功能失败时的表现是「点了没反应」，静态检查是唯一能在 CI 里发现它的手段，
// 所以它的每条断言都必须真的有效。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

const FILES = [
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/app.css",
  "pi-app/src/main/assets/pi-ask.js",
  "pi-app/src/main/assets/accent-wheel.js",
  "pi-app/src/main/assets/pi-todo.js",
  "pi-app/src/main/assets/pi-plan.js",
  "pi-app/src/main/assets/pi-discipline.js",
  "pi-app/src/main/assets/pi-governance.js",
  "pi-app/src/main/java/dev/pidesktop/MainActivity.java",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
  "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt",
];

/** 建一份只含本门禁所需文件的假仓库。 */
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piru-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-pi-runtime.mjs"), path.join(dir, "tools/verify-pi-runtime.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-pi-runtime.mjs")], {
    cwd: dir, encoding: "utf8",
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
/** 就地改一个文件，返回是否真的改到了（改不到说明门禁的锚点已经漂了）。 */
function patch(dir, rel, from, to) {
  const p = path.join(dir, rel);
  const s = fs.readFileSync(p, "utf8");
  if (!s.includes(from)) return false;
  fs.writeFileSync(p, s.replace(from, to));
  return true;
}

const cases = [];
function scenario(name, mutate, expectIn) {
  const dir = makeRepo();
  try {
    const ok = mutate(dir);
    const r = runIn(dir);
    const red = r.code !== 0;
    const msg = !expectIn || r.out.includes(expectIn);
    cases.push({ name, ok, red, msg, out: r.out });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 1. 基线：原样必须通过 ----
{
  const dir = makeRepo();
  try {
    const r = runIn(dir);
    chk("clean_passes", r.code === 0 && /PI RUNTIME UPDATE: PASS/.test(r.out), r.out.slice(0, 300));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 2. 逐环拆掉 ----
scenario("missing_rollback_button",
  (d) => patch(d, "pi-app/src/main/assets/index.html", 'id="updPiRollback"', 'id="updPiRollbackX"'),
  "缺少 #updPiRollback");

scenario("missing_click_binding",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "if ($('updPiCheck')) $('updPiCheck').addEventListener('click', checkPiRuntime);",
    "if ($('updPiCheck')) void checkPiRuntime;"),
  "#updPiCheck 没有挂 click");

scenario("missing_javascript_interface",
  (d) => patch(d, "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
    "    @JavascriptInterface\n    public String piRuntimeInfo() {",
    "    public String piRuntimeInfo() {"),
  "piRuntimeInfo() 没有挂 @JavascriptInterface");

scenario("hardcoded_bundled_label",
  (d) => patch(d, "pi-app/src/main/assets/index.html",
    '<span class="upd-state" id="updRuntimeState">—</span>',
    '<span class="upd-state" id="updRuntimeState">随应用打包</span>'),
  "「随应用打包」是写死的状态文案");

scenario("hoist_strategy",
  (d) => {
    // 全量替换：代码里是带引号的字面量，注释里也有裸写的一次。只改一处会被另一处兜住，
    // 用例就变成假绿 —— 必须连注释一起改掉，才真正模拟「有人换回了 hoist」。
    const p = path.join(d, "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt");
    const s = fs.readFileSync(p, "utf8");
    const next = s.split("--install-strategy=nested").join("--install-strategy=hoisted");
    fs.writeFileSync(p, next);
    return next !== s;
  },
  "必须用 --install-strategy=nested");

scenario("install_scripts_allowed",
  (d) => patch(d, "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt",
    '"--ignore-scripts",\n', ""),
  "必须带 --ignore-scripts");

scenario("rename_before_verify",
  (d) => {
    // 把 rename 换到校验之前：坏包会直接顶掉可用版本。
    const p = path.join(d, "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt");
    const s = fs.readFileSync(p, "utf8");
    const swap = s.replace(
      'progress.onProgress("正在校验安装结果…")',
      'staged.renameTo(pkgDir(context))\n                progress.onProgress("正在校验安装结果…")',
    );
    fs.writeFileSync(p, swap);
    return swap !== s;
  },
  "必须先校验再 rename");

scenario("no_version_whitelist",
  (d) => patch(d, "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt",
    "if (!VERSION_RE.matches(version)) return err(\"版本号不合法\")",
    "if (version.isEmpty()) return err(\"版本号不合法\")"),
  "版本号必须先用白名单正则校验");

scenario("ask_tag_mismatch",
  (d) => {
    // 扩展侧改了前缀、页面侧没改：提问会退化成一行 JSON 文本，不报错。
    const p = path.join(d, "pi-app/src/main/assets/pi-ask.js");
    const t = fs.readFileSync(p, "utf8");
    const next = t.replace('export const ASK_TAG = "PI_ASK_V1:"', 'export const ASK_TAG = "PI_ASK_V2:"');
    fs.writeFileSync(p, next);
    return next !== t;
  },
  "ASK_TAG 两边不一致");

// ---- 2b. 键盘遮挡与状态行文案 ----
scenario("kbd_padding_hardcoded",
  (d) => {
    // 把键盘打开时的下留白改回写死的小数值：卡片的按钮会被 composer 压住。
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      /body\.kbd-open\.native-shell #chatScroll \{[^}]*\}/,
      "body.kbd-open.native-shell #chatScroll { padding-bottom: 130px !important; }",
    );
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "应跟着 --chat-pad 走");

scenario("jump_button_overlaps_card",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/body\.kbd-open #jumpBottom \{[^}]*\}/, "");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "#jumpBottom 没有让开");

scenario("ask_input_not_scrolled",
  (d) => {
    // 去掉 focus → scrollAskInputIntoView 的接线：键盘一弹输入框就跑到屏幕外。
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      /input\.addEventListener\('focus', function \(\) \{\s*scrollAskInputIntoView\(input\);\s*\}\);/,
      "",
    );
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "没有挂 focus");

scenario("raw_tool_name_in_status",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace("tsl.currentTool = human;", "tsl.currentTool = String(name);");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "状态行仍在显示原始工具名");

// ---- 2c. 键盘遮挡与状态行（第二轮实机回归） ----
scenario("kbd_steals_scroll",
  (d) => {
    // 键盘弹起时无条件滚到底：会把卡片自己摆好的位置拉回去，卡片顶飞。
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      /var ae = document\.activeElement;\s*\n\s*if \(ae && ae\.closest && ae\.closest\('\.ask-card'\)\) return;\s*\n\s*/,
      "",
    );
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "无条件滚到底会把提问卡片顶飞");

scenario("scroll_function_touches_chat",
  (d) => {
    // 滚动函数去改聊天区：会把卡片顶部裁掉（实测裁 12px）。
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      "        card.scrollTop = Math.max(0, target);",
      "        chatScroll.scrollTop += 36;\n        card.scrollTop = Math.max(0, target);",
    );
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "仍在改聊天区滚动位置");

scenario("status_text_wraps_again",
  (d) => {
    // 状态行退回折两行：输入框被顶高一整行，chip 被挤到第二行。
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    // 只改 #statusText 那条：app.css 里还有别的 nowrap，改错地方就是假绿。
    const next = c.replace(/(#statusText\s*\{[^}]*?)white-space: nowrap;/,
      "$1white-space: normal;\n  display: -webkit-box;\n  -webkit-line-clamp: 2;");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "不是单行");

scenario("chip_allowed_to_shrink",
  (d) => {
    // chip 允许收缩：会被压成「思…」，比省空间更糟。
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/#statusLine > #thinkChip,\s*\n#statusLine > #accessChip \{ flex: 0 0 auto; \}/,
      "#statusLine > #thinkChip,\n#statusLine > #accessChip { flex: 0 1 auto; }");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "允许收缩");

scenario("chip_long_label",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace("b.textContent = '思考 ' + label;", "b.textContent = '思考强度: ' + label;");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "仍用长文案");

scenario("access_chip_parses_text",
  (d) => {
    // 从文案反推状态：文案一改就点反。
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      "var on = true, deny = false;\n      try { if (bridge && bridge.getApproveTools) on = !!bridge.getApproveTools(); } catch (e) {}\n      try { if (bridge && bridge.getPermissionDeny) deny = !!bridge.getPermissionDeny(); } catch (e) {}\n      var next = deny ? true : !on;",
      "var txt = $('accessChip').textContent;\n      var deny = txt.indexOf('拒绝') >= 0;\n      var on = deny ? true : (txt.indexOf('开') < 0);\n      var next = on;",
    );
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "仍在从文案反推状态");

// ---- 2d. 更新面板说明文字与进度（第三轮实机回归） ----
scenario("small_hidden_globally",
  (d) => {
    // 全局藏掉 .mi-row-main small：更新面板的版本号/下载位置/关于更新全变空行。
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/\.mi-row-main small \{ color: #8e8e93; font-size: 12px; line-height: 1\.4; \}/,
      ".mi-row-main small { display: none; }");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "会把更新面板的版本号/下载位置/关于更新全部藏掉");

scenario("runtime_row_misaligned",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/#updRuntimeRow \{ flex-wrap: wrap; justify-content: flex-end;/,
      "#updRuntimeRow { flex-wrap: wrap; justify-content: flex-start;");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "对齐方式不一致");

scenario("no_download_progress",
  (d) => {
    // 去掉百分比回调：只剩一句静态文字，用户不知道下到哪了。
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/window\.piRuntimePercent = function \(pct\) \{/, "window.__removedPercent = function (pct) {");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "缺少 window.piRuntimePercent");

scenario("update_button_always_hidden",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace("ub.classList.remove('hidden');", "ub.classList.toggle('hidden', !hasNew || piUpdState.busy);");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "仍在新版本未知时隐藏");

scenario("wheel_fields_stolen",
  (d) => {
    // 不限定在弹层里找 .ms-picker：HEX/透明度会插进设置页那个轮盘。
    const p = path.join(d, "pi-app/src/main/assets/accent-wheel.js");
    const c = fs.readFileSync(p, "utf8");
    // 全部替换：文件里不止一处 getElementById('accentWheelSheet')，
    // 只替换第一处的话 ensureFields 之外那份还在，门禁照样放行。
    const next = c.replace(/document\.getElementById\('accentWheelSheet'\)/g, "null");
    fs.writeFileSync(p, next);
    return next !== c;
  },
  "没有限定在 #accentWheelSheet 内查找");

scenario("old_provider_images_omitted",
  (d) => patch(d, "pi-app/src/main/java/dev/pidesktop/MainActivity.java",
    'm.put("input", input);', 'm.put("inputDisabled", input);'),
  "旧接口模型没有补 input");

scenario("image_note_removed",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "如果看不到图片也不要说图片被省略，用户已经把图片一起发过来了。",
    "图片已省略。"),
  "图片消息没有附带文字说明");

scenario("check_mark_removed",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const s = fs.readFileSync(p, "utf8");
    const next = s.replaceAll("check.className = 'dw-item-check';", "check.className = 'dw-item-tick';");
    fs.writeFileSync(p, next);
    return next !== s;
  },
  "当前会话缺少运行中也能看到的选中标记");

scenario("selected_mark_not_synced",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "row.classList.toggle('on', isOn);", "row.classList.toggle('idle', !isOn);"),
  "切槽后抽屉的选中态没有跟着更新");

// ---- 3. 缺文件也要红 ----
scenario("missing_updater_file",
  (d) => { fs.rmSync(path.join(d, "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt")); return true; },
  "缺少 pi-app/src/main/java/dev/pidesktop/PiUpdater.kt");

// ---- 汇总 ----
for (const c of cases) {
  chk("anchor_intact:" + c.name, c.ok, "门禁锚点漂了 —— 这条用例其实什么都没改，是假绿");
  chk("fails:" + c.name, c.red, c.out.slice(0, 300));
  chk("message:" + c.name, c.msg, c.out.slice(0, 300));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("PI RUNTIME SELFTEST FAILED"); process.exit(1); }
console.log("PI RUNTIME SELFTEST PASS");
