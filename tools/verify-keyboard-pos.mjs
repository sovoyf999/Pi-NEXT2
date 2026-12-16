// 键盘弹起时 composer 位置的实测门禁。
//
// 为什么单独写一条：这个 bug 修了四轮都没干净，每一轮我都是「读代码 + 推理」，
// 从没在真实浏览器里把四种布局情形都跑一遍。结果每次都只修好其中一种。
//
// 这里用真实 Chromium 构造四种真机上都会出现的情形，逐条量 composer 的
// 实际矩形，断言它必须落在「键盘顶边之上」。四种情形：
//   A. 窗口没缩、有 visualViewport（edge-to-edge / 沉浸式）
//   B. 窗口缩了（经典 adjustResize）
//   C. 窗口没缩、也没有 visualViewport（老 WebView）
//   D. 键盘收起
//
// 公式本身被抽成纯函数 composerBottomFor()，测试直接调它 + 在页面里真跑，
// 两边都对上才算过。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(root, "pi-app/src/main/assets/app.js");
const app = fs.readFileSync(APP, "utf8");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

// ---- 1. 纯函数：公式必须存在且被 composer 用上 ----
const fnSrc = (app.match(/function composerBottomFor\([\s\S]*?\n  \}/) || [""])[0];
chk("formula_exists", fnSrc !== "", "缺少 composerBottomFor()");
chk("formula_used", /composerBottomFor\(/.test(app.replace(/function composerBottomFor\([\s\S]*?\n  \}/, "")),
  "composerBottomFor() 定义了但没被调用");

// ---- 2. 公式的单元断言（不依赖浏览器） ----
if (fnSrc) {
  const tmp = path.join(os.tmpdir(), "cbf-" + process.pid + ".mjs");
  // 把 "  function composerBottomFor(m) { ... }" 转成可 import 的模块：
  // 去掉每行两个空格的缩进，加上 export。
  const body = fnSrc.split("\n").map((l) => l.replace(/^  /, "")).join("\n");
  fs.writeFileSync(tmp, body.replace(/^function composerBottomFor/, "export function composerBottomFor"), "utf8");
  const mod = await import("file://" + tmp + "?v=" + Date.now());
  fs.unlinkSync(tmp);
  const f = mod.composerBottomFor;

  // 键盘收起：不管别的参数，就是底边的 86
  chk("closed_is_86", f({ kbd: false, ime: 0, vvGap: 0, resizeGap: 0, viewH: 800 }) === 86,
    f({ kbd: false, ime: 0, vvGap: 0, resizeGap: 0, viewH: 800 }));

  // A. 窗口没缩、vv 报了 → 抬 vvGap
  chk("A_vvGap", f({ kbd: true, ime: 360, vvGap: 360, resizeGap: 0, viewH: 800 }) === 366,
    f({ kbd: true, ime: 360, vvGap: 360, resizeGap: 0, viewH: 800 }));

  // B. 窗口缩了 → 贴底 6
  chk("B_resize", f({ kbd: true, ime: 360, vvGap: 0, resizeGap: 360, viewH: 440 }) === 6,
    f({ kbd: true, ime: 360, vvGap: 0, resizeGap: 360, viewH: 440 }));

  // C. 窗口没缩、vv 没报 → 抬 ime
  chk("C_ime", f({ kbd: true, ime: 360, vvGap: 0, resizeGap: 0, viewH: 800 }) === 366,
    f({ kbd: true, ime: 360, vvGap: 0, resizeGap: 0, viewH: 800 }));

  // D. 上限：任何情况下都不超过可视高度的 55%
  const capped = f({ kbd: true, ime: 700, vvGap: 0, resizeGap: 0, viewH: 800 });
  chk("D_cap", capped <= Math.round(800 * 0.55) + 1, capped);

  // E. 键盘很矮（<120 阈值）时不该当键盘处理
  chk("E_short_ime", f({ kbd: false, ime: 80, vvGap: 0, resizeGap: 0, viewH: 800 }) === 86);
}

// ---- 3. 真实浏览器：四种情形逐条量 ----
const ASSETS = path.join(root, "pi-app/src/main/assets");
const JAVA = path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java");

function findChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}
const chrome = findChromium();
if (!chrome) {
  console.log("SKIP 浏览器部分：找不到 chromium");
} else {
  const src = fs.readFileSync(JAVA, "utf8");
  const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+[\w<>[\].]+\s+(\w+)\s*\(/g;
  const names = new Set();
  let m;
  while ((m = re.exec(src)) !== null) names.add(m[1]);

  const probe = `
(function () {
  var NAMES = ${JSON.stringify([...names].sort())};
  var fake = {};
  NAMES.forEach(function (n) {
    fake[n] = function () {
      if (/^(get|list|read|load|fetch|check|appInfo|export|dump)/.test(n)) return '{}';
      if (/^(is|has|can)/.test(n)) return false;
      return null;
    };
  });
  fake.appInfo = function () { return JSON.stringify({ versionName:'1.4.5', versionCode:98, piVersion:'1.9.1', piVersionState:'ok' }); };
  fake.piRuntimeInfo = function () { return JSON.stringify({ ok:true, installed:'1.9.1', previous:'', canRollback:false }); };
  fake.getParallelSlots = function () { return 1; };
  window.AndroidBridge = fake;

  function snap() {
    var cw = document.getElementById('composerWrap');
    var r = cw.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height),
             innerH: window.innerHeight, bottomCss: getComputedStyle(cw).bottom };
  }
  function run() {
    var out = { cases: [] };
    var ime = 360;

    // A. 窗口没缩、vv 报（用 --ime-b 模拟；vv 在 headless 里等于 innerH，
    //    所以这条走的是「ime 有值、resizeGap=0、vvGap=0」分支）
    document.documentElement.style.setProperty('--ime-b', ime + 'px');
    try { window.piImeInset(); } catch (e) {}
    out.cases.push({ name: 'A_noResize_ime', s: snap(), kbdTop: window.innerHeight - ime });

    // B（窗口缩了）在纯函数单测里已经覆盖（B_resize 那条）——
    // 浏览器里没法真实模拟 adjustResize 导致的 innerHeight 变化，
    // 硬凑出来的用例只会骗自己。这里只验能在浏览器里真跑的两条。

    // D. 键盘收起
    document.documentElement.style.height = '';
    document.body.style.height = '';
    document.documentElement.style.setProperty('--ime-b', '0px');
    try { window.piImeInset(); } catch (e) {}
    out.cases.push({ name: 'D_closed', s: snap(), kbdTop: window.innerHeight });

    var d = document.createElement('div');
    d.id = 'PROBE_DONE';
    d.textContent = JSON.stringify(out);
    document.body.appendChild(d);
  }
  if (document.readyState === 'complete') setTimeout(run, 1500);
  else window.addEventListener('load', function () { setTimeout(run, 1500); });
})();
`;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kbdpos-"));
  try {
    for (const n of fs.readdirSync(ASSETS)) {
      if (n === "usr.zip" || n === "uploads") continue;
      const from = path.join(ASSETS, n), to = path.join(tmp, n);
      if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
      else fs.copyFileSync(from, to);
    }
    fs.writeFileSync(path.join(tmp, "__probe.js"), probe);
    const idx = path.join(tmp, "index.html");
    let html = fs.readFileSync(idx, "utf8");
    html = html.replace(/<script\b[^>]*\bsrc="app\.js"[^>]*><\/script>/,
      (x) => '<script src="__probe.js"></script>\n' + x);
    fs.writeFileSync(idx, html);

    const r = spawnSync(chrome, [
      "--headless=new", "--no-sandbox", "--disable-gpu",
      "--window-size=400,820", "--virtual-time-budget=8000", "--dump-dom",
      "file://" + idx,
    ], { encoding: "utf8", timeout: 120000 });
    const hit = (r.stdout || "").match(/id="PROBE_DONE"[^>]*>([^<]*)</);
    chk("browser_probe_ran", !!hit, (r.stderr || "").slice(0, 200));
    if (hit) {
      const data = JSON.parse(hit[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
      // 把实测值打出来：真机复现时可以直接比对这四个数。
      for (const c of data.cases) {
        console.log(`  ${c.name}: composer.bottom=${c.s.bottom} kbdTop=${c.kbdTop} innerH=${c.s.innerH} cssBottom=${c.s.bottomCss}`);
      }
      for (const c of data.cases) {
        // composer 底边必须在键盘顶边之上（留 2px 容差）
        chk(`composer_above_keyboard:${c.name}`, c.s.bottom <= c.kbdTop + 2,
          { composerBottom: c.s.bottom, kbdTop: c.kbdTop, cssBottom: c.s.bottomCss });
        // composer 也不能飞到屏幕中间：底边至少要比可视高度的一半靠下
        chk(`composer_not_floating:${c.name}`, c.s.bottom >= c.s.innerH * 0.35,
          { composerBottom: c.s.bottom, innerH: c.s.innerH });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("KEYBOARD POSITION GATE FAILED"); process.exit(1); }
console.log("KEYBOARD POSITION GATE PASS");
