// verify-ui-style.mjs 的自测。
//
// 风格门禁最容易变成假绿：两套 CSS 都在、变量都写了，但被 app.css 后段的
// !important 盖掉，界面上其实一模一样。这里逐个注入「风格没生效」的典型写法，
// 断言门禁必须变红。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const REAL_ASSETS = path.join(root, "pi-app/src/main/assets");

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

function hasChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    if (spawnSync("sh", ["-c", `command -v ${c}`]).status === 0) return true;
  }
  return false;
}
if (!hasChromium()) {
  console.log("SKIP: 本机没有 chromium，跳过 ui-style 门禁自测");
  process.exit(0);
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ui-style-selftest-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main"), { recursive: true });
  fs.copyFileSync(
    path.join(root, "tools/verify-ui-style.mjs"),
    path.join(dir, "tools/verify-ui-style.mjs"),
  );
  fs.cpSync(REAL_ASSETS, path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  // usr.zip 130 MB，门禁用不到
  fs.rmSync(path.join(dir, "pi-app/src/main/assets/usr.zip"), { force: true });
  fs.rmSync(path.join(dir, "pi-app/src/main/assets/uploads"), { recursive: true, force: true });
  // Java 契约文件：只抽 @JavascriptInterface 名字
  fs.mkdirSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop"), { recursive: true });
  fs.copyFileSync(
    path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"),
    path.join(dir, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"),
  );
  return dir;
}

function run(dir) {
  const r = spawnSync("node", ["tools/verify-ui-style.mjs"], {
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
  // 1. 基线必须绿。
  {
    const d = makeRepo(); dirs.push(d);
    const r = run(d);
    ok(r.code === 0, `基线应当通过，实际退出码 ${r.code}：\n${r.out.slice(0, 800)}`);
    ok(/UI STYLE: PASS/.test(r.out), "基线输出里应当有 PASS");
  }

  // 2. 两套风格的卡片圆角写成一样 —— 「换风格等于没换」最典型的写法。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/ui-style.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(/(body\.ui-material \{[\s\S]*?)--ui-radius-card: 16px;/,
      "$1--ui-radius-card: 22px;");
    assert.ok(next !== c, "负例准备失败：找不到 Material 的 --ui-radius-card");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "两套风格圆角相同时门禁必须变红");
    ok(/--ui-radius-card 相同|相同/.test(r.out), "应当报出变量相同");
  }

  // 3. 深色下表面还是白底 —— 变量没跟着主题走。
  {
    const d = makeRepo(); dirs.push(d);
    // PR4 玻璃顶栏/composer 走 --glass-band 与 82% --bg2，不再直接读 --ui-surface；
    // 所以负例要把"深色变白"打在真正有效的入口上：tokens.css 的深色 --bg/--bg2
    // 与 PR4 玻璃回退层，才复现得出"深色下顶面是白底"。
    edit(d, "pi-app/src/main/assets/tokens.css",
      "--bg: #141414;", "--bg: #ffffff;", true);
    edit(d, "pi-app/src/main/assets/ui-style.css",
      "html body.native-shell:not([data-glass=\"off\"]):not(.no-blur) #topbar {",
      "html body.native-shell:not([data-glass=\"off\"]):not(.no-blur) #topbar { background: #ffffff !important;", true);
    const r = run(d);
    ok(r.code !== 0, "深色下白底时门禁必须变红");
    ok(/深色下.*白底/.test(r.out), "应当报出深色白底");
  }

  // 4. ui-style.css 没被最后加载 —— 会被 app.css 后段规则盖掉。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/index.html",
      '<link rel="stylesheet" href="glass-editor.css">\n<!-- ui-style.css 必须最后加载：它只做覆盖，选择器都带 body.ui-* 前缀。 -->\n<link rel="stylesheet" href="ui-style.css">',
      '<link rel="stylesheet" href="ui-style.css">\n<link rel="stylesheet" href="glass-editor.css">');
    const r = run(d);
    ok(r.code !== 0, "ui-style.css 不是最后加载时门禁必须变红");
    ok(/必须是最后一个/.test(r.out), "应当报出加载顺序问题");
  }

  // 5. 首帧没读 tau.uiStyle —— 刷新会先闪一下默认风格。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/index.html",
      "var us=localStorage.getItem('tau.uiStyle')==='material'?'material':'miuix';",
      "var us='miuix';");
    const r = run(d);
    ok(r.code !== 0, "首帧不读 tau.uiStyle 时门禁必须变红");
    ok(/tau\.uiStyle/.test(r.out), "应当报出首帧没有读 tau.uiStyle");
  }

  // 6. 没持久化 —— 重启就丢。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/ui-style.js",
      "try { localStorage.setItem(KEY, s); } catch (e) {}",
      "try { void KEY; } catch (e) {}");
    const r = run(d);
    ok(r.code !== 0, "不持久化时门禁必须变红");
    ok(/持久化/.test(r.out), "应当报出没有持久化");
  }

  // 7. 没通知原生侧 —— 原生底栏不会跟着变。
  {
    const d = makeRepo(); dirs.push(d);
    // 整行删掉，不能只改后缀：门禁查的是子串，setUiStyleX 里仍有 setUiStyle。
    edit(d, "pi-app/src/main/assets/ui-style.js",
      "    try { if (window.AndroidBridge && window.AndroidBridge.setUiStyle) window.AndroidBridge.setUiStyle(s); } catch (e) {}\n",
      "");
    const r = run(d);
    ok(r.code !== 0, "不通知原生侧时门禁必须变红");
    ok(/setUiStyle/.test(r.out), "应当报出 setUiStyle");
  }

  // 8. 设置页少一个入口。
  {
    const d = makeRepo(); dirs.push(d);
    edit(d, "pi-app/src/main/assets/index.html", 'id="uiStyleRow"', 'id="uiStyleRowGONE"');
    const r = run(d);
    ok(r.code !== 0, "缺少旧版设置入口时门禁必须变红");
    ok(/界面风格/.test(r.out), "应当报出缺少设置行");
  }
  // 9. 设置页退回「只换圆角不换结构」——第一版就是这么糊弄的，必须变红。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/ui-style.css");
    const c = fs.readFileSync(p, "utf8");
    // 真实生效值由 :not(.subpage) 规则决定；文件里可能有多条（基础版 + miuix 参数移植版），
    // 必须全部改掉，否则后一条会把字号顶回去，负例就假绿了。
    const re = /body\.ui-miuix #settingsSheet:not\(\.subpage\) \.mi-title \{[\s\S]*?\n\}/g;
    const hits = c.match(re) || [];
    const next = c.replace(re,
      "body.ui-miuix #settingsSheet:not(.subpage) .mi-title { font-size: 20px !important; }\n"
    );
    assert.ok(next !== c && hits.length >= 1, "负例准备失败：找不到 Miuix 的大标题规则");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "设置页标题字号差异太小时门禁必须变红");
    ok(/设置页标题字号差异太小/.test(r.out), "应当报出标题字号差异太小");
  }

  // 10. 底栏只剩三枚标签 —— 底栏常驻「对话 / 用量 / 收藏 / 设置」四个 tab。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/ui-style.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      "body.ui-miuix #dock .dock-item,\nbody.ui-material #dock .dock-item {",
      "body.ui-miuix #dock .dock-item[data-dock=\"usage\"],\n" +
      "body.ui-material #dock .dock-item[data-dock=\"usage\"] { display: none !important; }\n" +
      "body.ui-miuix #dock .dock-item,\nbody.ui-material #dock .dock-item {");
    assert.ok(next !== c, "负例准备失败：找不到底栏 dock-item 规则");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "底栏不是四枚标签时门禁必须变红");
    ok(/底栏不是四枚标签/.test(r.out), "应当报出底栏标签数量不对");
  }

  // 11. 把未选中的切换按钮藏起来 —— 这正是用户报的「切换不了」。
  //     按钮 display:none 时宽度为 0，界面看着有「当前值」，实际永远点不到。
  {
    const d = makeRepo(); dirs.push(d);
    const p = path.join(d, "pi-app/src/main/assets/ui-style.css");
    const c = fs.readFileSync(p, "utf8");
    const next = c.replace(
      "body.ui-miuix #settingsSheet #uiStyleRow .mi-pill.on {",
      "body.ui-miuix #settingsSheet #uiStyleRow .mi-pill:not(.on) { display: none !important; }\n" +
      "body.ui-miuix #settingsSheet #uiStyleRow .mi-pill.on {");
    assert.ok(next !== c, "负例准备失败：找不到 Miuix 的 pill.on 规则");
    fs.writeFileSync(p, next);
    const r = run(d);
    ok(r.code !== 0, "切换按钮被藏起来时门禁必须变红");
    ok(/点不到/.test(r.out), "应当报出按钮点不到");
  }

} finally {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}

console.log(`UI STYLE 门禁自测: PASS（${passed} 项）`);
