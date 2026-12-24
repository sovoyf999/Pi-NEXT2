// verify-webview-ui.mjs 的自测。
//
// 门禁脚本自己也要有测试：一条悄悄失效的门禁比没有门禁更危险。这里在一个
// 临时假仓库里跑真实门禁，逐个注入回归，断言它必须变红。
//
// 假仓库只复制门禁真正会读的东西（assets + MainActivity.kt），usr.zip 130 MB
// 不复制。每个负例都跑一次完整的 chromium（约 2 秒），所以这里一共 6 次。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_ASSETS = path.join(root, "pi-app/src/main/assets");
const REAL_JAVA = path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java");
const REAL_MAIN = path.join(root, "pi-app/src/main/java/dev/pidesktop/MainActivity.kt");

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

function hasChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    if (spawnSync("sh", ["-c", `command -v ${c}`]).status === 0) return true;
  }
  return false;
}

if (!hasChromium()) {
  console.log("SKIP: 本机没有 chromium，跳过 webview-ui 门禁自测");
  process.exit(0);
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-webview-selftest-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop"), { recursive: true });
  fs.copyFileSync(
    path.join(root, "tools/verify-webview-ui.mjs"),
    path.join(dir, "tools/verify-webview-ui.mjs"),
  );
  for (const name of fs.readdirSync(REAL_ASSETS)) {
    if (name === "usr.zip" || name === "uploads") continue;
    const from = path.join(REAL_ASSETS, name);
    const to = path.join(dir, "pi-app/src/main/assets", name);
    if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  fs.copyFileSync(REAL_JAVA, path.join(dir, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"));
  fs.copyFileSync(REAL_MAIN, path.join(dir, "pi-app/src/main/java/dev/pidesktop/MainActivity.kt"));
  return dir;
}

function run(dir) {
  const r = spawnSync("node", ["tools/verify-webview-ui.mjs"], {
    cwd: dir, encoding: "utf8", timeout: 180000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

function edit(dir, rel, from, to, all) {
  const p = path.join(dir, rel);
  const s = fs.readFileSync(p, "utf8");
  assert.ok(s.includes(from), `负例准备失败：${rel} 里找不到锚点 ${JSON.stringify(from.slice(0, 60))}`);
  fs.writeFileSync(p, all ? s.split(from).join(to) : s.replace(from, to));
}

const dirs = [];
try {
  // 1. 基线必须绿。基线红的话后面所有负例都没意义。
  {
    const d = makeRepo(); dirs.push(d);
    const r = run(d);
    ok(r.code === 0, `基线应当通过，实际退出码 ${r.code}：\n${r.out.slice(0, 800)}`);
    ok(/bridge 方法 \d+ 个/.test(r.out), "基线输出里应当报告 bridge 方法数");
  }

  // 2. boot 阶段抛错 —— 最常见的「打开是白屏」。
  {
    const d = makeRepo(); dirs.push(d);
    const k = "// ---------------- boot ----------------";
    edit(d, "pi-app/src/main/assets/app.js", k, k + '\n  throw new Error("BOOT_BROKEN");');
    const r = run(d);
    ok(r.code !== 0, "boot 抛错时门禁必须变红");
    ok(/BOOT_BROKEN/.test(r.out), "报错里应当带出抛出的消息，否则无从定位");
  }

  // 3. 必需元素被删 —— 「点了没反应」的另一类。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/index.html", 'id="filesPage"', 'id="filesPageGONE"');
    const r = run(d);
    ok(r.code !== 0, "缺少必需元素时门禁必须变红");
    ok(/filesPage/.test(r.out), "应当点名缺的是哪个元素");
  }

  // 4. Java 侧要调的全局函数没了 —— 桥断一半，真机上静默失效。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.js",
      "window.piDockMetrics = function () {", "window.piDockMetricsGONE = function () {");
    const r = run(d);
    ok(r.code !== 0, "缺少 Java 侧回调时门禁必须变红");
    ok(/piDockMetrics/.test(r.out), "应当点名缺的是哪个全局函数");
  }

  // 5. 把 app.js 改成 ES module —— file:// 下必炸，是 TS 迁移最危险的方向。
  //    这条专门验证门禁不会因为「没开 --allow-file-access-from-files」而漏掉它。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/index.html",
      '<script src="app.js"></script>', '<script type="module" src="app.js"></script>');
    const r = run(d);
    ok(r.code !== 0, "ES module 在 file:// 下加载失败，门禁必须变红");
    ok(/CORS/.test(r.out), "应当报出 CORS 根因，而不是只报症状");
  }

  // 6. 未知事件类型不该让门禁变红：它验证的是「没报错」不是「没警告」。
  //    顺手也确认 SVG path 的抱怨不会误判。
  {
    const d = makeRepo(); dirs.push(d);
    const r = run(d);
    ok(!/SVG|attribute d/.test(r.out.split("\n").filter((l) => l.startsWith("  x ")).join("\n")),
      "SVG 属性抱怨不该被算成失败");
  }

  // 7. 裸调用只在 bridge 上存在的方法 —— 这是真发生过的 bug（copyText）。
  //    headless 跑页面抓不到它，因为正常路径走不到那个兜底分支。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.js",
      "        bridge.copyText(csv);", "        copyText(csv);");
    const r = run(d);
    ok(r.code !== 0, "裸调用 bridge 方法时门禁必须变红");
    ok(/copyText/.test(r.out), "应当点名是哪个方法少了 bridge. 前缀");
  }

  // 8. 但注释里提到同一个名字不该算（否则修完 bug 写个说明就把门禁弄红了）。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.js",
      "  function exportUsageCsv() {",
      "  // 历史注释：这里原本调 copyText()，后来改成 bridge.copyText()。\n"
        + "  function exportUsageCsv() {");
    const r = run(d);
    ok(r.code === 0, `注释里提到方法名不该让门禁变红：\n${r.out.slice(0, 400)}`);
  }

  // 9. 状态行折回两行 —— 真机上「12s · 等待模型响应」把输入框顶高一整行。
  //    这条只有真排版才量得出来，静态正则数不出高度。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/(#statusText\s*\{[^}]*?)white-space: nowrap;/,
      "$1white-space: normal;\n  display: -webkit-box;\n  -webkit-line-clamp: 2;");
    assert.ok(next !== c, "负例准备失败：app.css 里找不到 #statusText 的 nowrap");
    fs.writeFileSync(p, next);

    const sc = path.join(d, "pi-app/src/main/assets/ui-style.css");
    const scOrig = fs.readFileSync(sc, "utf8");
    // 状态行已并入输入卡（#composer > #statusLine）；旧选择器 #composerWrap > … 也兼容。
    const scNext = scOrig.replace(/(#(?:composer|composerWrap)\s*>\s*#statusLine\s*#statusText\s*\{[^}]*?)white-space: nowrap !important;/g,
      "$1white-space: normal !important;\n  display: -webkit-box !important;\n  -webkit-line-clamp: 2 !important;");
    assert.ok(scNext !== scOrig, "负例准备失败：ui-style.css 里找不到状态行 #statusText 的 nowrap");
    fs.writeFileSync(sc, scNext);

    const r = run(d);
    ok(r.code !== 0, "状态行允许折行时门禁必须变红");
    // 两条判据任一命中即可：计算样式（与字体无关，CI 上稳定）或真排版高度。
    ok(/white-space 是 normal|状态行被长文案撑高/.test(r.out),
      "应当报出状态行折行，而不是别的症状");
  }

  // 10. 工作记录标题栏退回 column —— 标题一行、当前动作一行，白占一行高度。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/(\.tg-main\s*\{[^}]*?)flex-direction: row;/,
      "$1flex-direction: column;");
    assert.ok(next !== c, "负例准备失败：app.css 里找不到 .tg-main 的 row");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "工作记录标题栏变回两行时门禁必须变红");
    ok(/工作记录标题栏是两行/.test(r.out), "应当报出标题栏两行");
  }

  // 11. 提问卡片上限退回 100vh —— 实机上卡片会顶出屏幕，题干被裁掉。
  //     安卓 adjustResize 不缩窗口，100vh 恒等于布局高度，比可见区大得多。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/max-height: calc\(var\(--chat-view-h, 100vh\) - 16px\);/,
      "max-height: calc(100vh - 200px);");
    assert.ok(next !== c, "负例准备失败：app.css 里找不到 --chat-view-h 的上限");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "提问卡片上限退回 100vh 时门禁必须变红");
    ok(/max-height 用了 vh 单位|比可见区还高/.test(r.out), "应当报出 vh 上限或卡片超出可见区");
  }

  // 12. 提问卡片退回 overscroll-behavior: contain —— 手指落在卡片上滑不动。
  //     卡片比可见区高但内容不够滚时，contain 把整条滚动链切断。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/app.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/(\.msg\.bot\.ask-card \{[^}]*?)overscroll-behavior: auto;/,
      "$1overscroll-behavior: contain;");
    assert.ok(next !== c, "负例准备失败：app.css 里找不到 ask-card 的 overscroll: auto");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "提问卡片用 contain 时门禁必须变红");
    ok(/overscroll-behavior: contain/.test(r.out), "应当报出 contain 切断滚动链");
  }
  // 13. 中断卡片退回插在末尾 —— 用户只会看到停在任务清单，不知道能继续。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.js",
      "chat.insertBefore(card, chat.firstChild)", "card.parentNode.appendChild(card);");
    const r = run(d);
    ok(r.code !== 0, "中断卡片插在末尾时门禁必须变红");
    ok(/中断提醒卡片不在消息区最前面/.test(r.out), "应当点名中断卡片被任务清单顶出屏幕");
  }
  // 14. todo_write 流式空参数时退回普通工具卡 → 分组永远转圈（用户截图）
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.js",
      "if (lname === 'todo_write' || lname === 'todowrite') {", "if (false) {");
    edit(d, "pi-app/src/main/assets/app.js",
      "try { settleToolCards(fsl, !!ev.aborted); } catch (e) {}", "");
    const r = run(d);
    ok(r.code !== 0, "todo_write 退回普通工具卡时门禁必须变红");
    ok(/在转圈|误画成/.test(r.out), "应当点名任务完成后分组仍在转圈");
  }
  // 15. 组件库弹窗圆角被吃掉 → 红
  //     圆角现在由两层给：app.css 的 #compSheet 基础值，和 ui-style.css 末尾
  //     PR3 的弹层统一层（特异性更高）。只改 app.css 会被后者盖住 —— 负例假绿，
  //     而真机上「圆角没了」这个症状仍然会发生。所以两层一起拆掉。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.css",
      "border-radius: var(--radius-sheet, 26px) var(--radius-sheet, 26px) 0 0 !important; background-clip: padding-box;",
      "border-radius: 0;");
    edit(d, "pi-app/src/main/assets/ui-style.css",
      "  border-radius: var(--r-sheet) var(--r-sheet) 0 0 !important;",
      "  border-radius: 0 !important;");
    const r = run(d);
    ok(r.code !== 0, "组件库弹窗圆角丢失时门禁必须变红");
    ok(/组件库弹窗圆角/.test(r.out), "应当点名弹窗圆角");
  }
  // 15b. 弹层被重新提升成合成层（will-change: transform）→ 红。
  //      WebView 的 overflow:auto 滚动层会丢掉 border-radius，四角变直角。
  //      这条与 15 是两种不同的成因，必须各自能被抓到。
  {
    const d = makeRepo(); dirs.push(d);
    // PR4 末尾另有一条 will-change: auto !important 把弹层压回合成层之外，
    // 所以两处都要改掉，才能真复现「被提升成合成层」的症状。
    edit(d, "pi-app/src/main/assets/ui-style.css",
      "  will-change: auto !important;",
      "  will-change: transform !important;", true);
    const r = run(d);
    ok(r.code !== 0, "弹层重新加 will-change: transform 时门禁必须变红");
    ok(/will-change=transform/.test(r.out), "应当报出 will-change 的实测值");
  }

  // 16. 操作按钮被 flex 压成椭圆 → 红
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.css",
      "flex: 0 0 auto; /* 不许被 flex 压缩：否则圆形按钮被挤成椭圆、图标跟着缩 */",
      "flex: 1;");
    const r = run(d);
    ok(r.code !== 0, "操作按钮被压扁时门禁必须变红");
    ok(/消息操作按钮被压扁/.test(r.out), "应当点名按钮被压扁");
  }

  // 17. get_state 不再清残留「干活中」→ 红
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/app.js",
      "else if (S.streaming || (slot != null && slots[slot] && slots[slot].streaming)) {",
      "else if (false && (slot != null && slots[slot] && slots[slot].streaming)) {");
    const r = run(d);
    ok(r.code !== 0, "get_state 不清理残留运行状态时门禁必须变红");
    ok(/get_state 说 isStreaming=false/.test(r.out), "应当点名会话结束仍显示运行中");
  }
  // 18. 连点两次全部安装把同一个包排两遍 → 红
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/components-panel.js",
      "if (id0 === tcurrent || tbusy.indexOf(id0) >= 0) continue;", "if (false) continue;");
    edit(d, "pi-app/src/main/assets/components-panel.js",
      "if (tqueue.indexOf(id0) >= 0 || addedIds.indexOf(id0) >= 0) continue;", "if (false) continue;");
    const r = run(d);
    ok(r.code !== 0, "重复入队时门禁必须变红");
    ok(/排了多遍/.test(r.out), "应当点名同一个包被排了多遍");
  }

  // 19. 进度文案重复拼接 → 红
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/components-panel.js",
      "if (extra === label || extra === String(p.phase || '')) extra = '';", "if (false) extra = '';");
    const r = run(d);
    ok(r.code !== 0, "进度文案重复时门禁必须变红");
    ok(/进度文案重复/.test(r.out), "应当点名进度文案重复");
  }
  // 20. 玻璃开关退化成「开=关」→ 红。
  //     真实症状来自中段那条把顶栏 backdrop-filter 写死为 none !important 的
  //     旧规则，开玻璃时计算值仍是 none，界面毫无变化。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/ui-style.css",
      "html body.native-shell:not([data-glass=\"off\"]):not(.no-blur) #topbar,",
      "html body.native-shell[data-glass=\"never\"] #topbar,");
    const r = run(d);
    ok(r.code !== 0, "玻璃开但顶栏没有采样时门禁必须变红");
    ok(/data-glass 切换没有生效/.test(r.out), "应当点名玻璃切换失效");
  }
  // 21. 动效曲线退回默认 ease / 时长失控 → 红
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/tokens.css",
      "--dur-fast: 120ms;", "--dur-fast: 500ms;", true);
    const r = run(d);
    ok(r.code !== 0, "高频动效时长回退到 500ms 时门禁必须变红");
    ok(/--dur-fast/.test(r.out), "应当点名高频动效时长");
  }
} finally {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}

console.log(`WEBVIEW UI 门禁自测: PASS（${passed} 项）`);
