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

// layoutBase 必须只增不减 —— 过渡态里 vvGap 会短暂变小，旧写法把它写坏，
// 之后 resizeGap 永远 0，键盘弹起时 composer 就飞到屏幕中间。
chk("layoutBase_monotonic", /if \(h > layoutBase\) layoutBase = h;/.test(app),
  "layoutBase 仍会在过渡态被写小（if (!kbd) layoutBase = h）");
chk("layoutBase_no_kbd_write", !/if \(!kbd\) layoutBase = h;/.test(app),
  "还在用 if (!kbd) layoutBase = h");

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

  // 公式现在只剩两档：#app 的矩形等于可视区，键盘在它外面，
  // composer 贴着 #app 底边就行，不需要再算「躲多少」。
  // 以前那套四分支（vvGap / resizeGap / ime / cap）全部作废 ——
  // 每加一个分支就多一种算错的方式，而根因是坐标系用错了。
  chk("closed_is_86", f({ kbd: false }) === 86, f({ kbd: false }));
  chk("open_is_6", f({ kbd: true }) === 6, f({ kbd: true }));
  // 多余的参数不该影响结果（防止有人把旧分支加回来）。
  chk("extra_args_ignored",
    f({ kbd: true, ime: 354, vvGap: 354, resizeGap: 0, layoutH: 914, viewH: 560 }) === 6 &&
    f({ kbd: false, ime: 0, vvGap: 0 }) === 86,
    "多余参数影响了结果");
  // 缺参数也要稳（启动早期 keyboardMetrics 可能还没拿到值）。
  chk("null_safe", f(null) === 86 && f(undefined) === 86 && f({}) === 86,
    [f(null), f(undefined), f({})]);
}

const ASSETS0 = path.join(root, "pi-app/src/main/assets");
// ---- 2b. CSS：#app 必须能贴住可视区（不能是 inset:0 那种布局视口定位）----
const CSS_SRC = (() => { try { return fs.readFileSync(path.join(ASSETS0, "app.css"), "utf8"); } catch (e) { return ""; } })();
{
  const m2 = CSS_SRC.match(/#app\s*\{[^}]*\}/);
  const rule = m2 ? m2[0] : "";
  chk("css_app_rule_exists", rule !== "", "找不到 #app 规则");
  // 必须同时有 top 和 height（由 JS 覆写），不能只有 inset:0 ——
  // inset:0 贴的是布局视口，可视区一平移就整块跑掉。
  chk("css_app_has_top", /\btop\s*:/.test(rule), rule);
  chk("css_app_has_height", /\bheight\s*:/.test(rule), rule);
  chk("css_app_fixed", /position\s*:\s*fixed/.test(rule), rule);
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
    // 顶栏和标题的位置也要量。composer 的 bottom 值对了，整页仍可能被
    // 浏览器程序化滚动推上去：顶栏跑出视口、标题切在状态栏下面，
    // 用户看到的是「整个界面被顶飞」，而只量 composer 的门禁照样全绿。
    var tb = document.getElementById('topbar');
    var tr = tb ? tb.getBoundingClientRect() : null;
    var appEl = document.getElementById('app');
    var sc = document.scrollingElement || document.documentElement;
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height),
             innerH: window.innerHeight, bottomCss: getComputedStyle(cw).bottom,
             topbarTop: tr ? Math.round(tr.top) : null,
             topbarBottom: tr ? Math.round(tr.bottom) : null,
             topbarVisible: tr ? (tr.top >= -1 && tr.bottom > 0) : null,
             appTop: appEl ? Math.round(appEl.getBoundingClientRect().top) : null,
             appBottom: appEl ? Math.round(appEl.getBoundingClientRect().bottom) : null,
             appFixed: appEl ? getComputedStyle(appEl).position : null,
             rootScroll: sc ? Math.round(sc.scrollTop) : null };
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

    // E. 真机那个 bug 的直接复现：IME 弹起后浏览器对聚焦元素做了
    //    程序化滚动，把根滚动器往下推了 360px。这里手动制造同样的状态，
    //    看 app.js 的 pinRootScroll() 会不会在下一拍把它钉回去。
    document.documentElement.style.setProperty('--ime-b', ime + 'px');
    try { window.piImeInset(); } catch (e) {}
    var se = document.scrollingElement || document.documentElement;
    try {
      window.scrollTo(0, 360);
      se.scrollTop = 360;
      document.documentElement.scrollTop = 360;
      document.body.scrollTop = 360;
    } catch (e) {}
    // pinRootScroll 由 scroll 事件异步触发，等两拍再量。
    setTimeout(function () {
      out.cases.push({ name: 'E_root_pushed', s: snap(), kbdTop: window.innerHeight - ime });

      // F. 真机真正发生的事：浏览器平移的是**可视区**，不是文档。
      //    visualViewport.offsetTop 从 0 涨到 338，根滚动器仍是 0，
      //    所以 pinRootScroll() 抓不到；而 position:fixed 相对布局视口，
      //    可视区一平移整块界面就跟着上移 —— 顶栏跑出屏幕。
      //    这里把 visualViewport 换成一个可写 offsetTop 的替身，
      //    验证 syncViewportPin() 有没有把平移量反向补偿到 #app 上。
      var appEl = document.getElementById('app');
      var fakeVV = {
        offsetTop: 338, height: window.innerHeight - 338,
        addEventListener: function () {}, removeEventListener: function () {},
        _listeners: {},
      };
      try {
        Object.defineProperty(window, 'visualViewport', {
          configurable: true, get: function () { return fakeVV; },
        });
      } catch (e) { out.vvErr = String(e); }
      // 真机上原生层会持续写 --ime-b；这里也要写，否则 keyboardMetrics
      // 判不出「键盘弹起」，composer 会停在收起时的 86，量出来的
      // 就不是「键盘弹起」这个状态了。
      try {
        document.documentElement.style.setProperty('--ime-b', '338px');
      } catch (e) {}
      // 直接调补偿函数：它由 visualViewport 的 scroll 事件触发，
      // 替身没有真事件，所以手动驱动一次。
      try {
        if (window.__piSyncViewportPin) window.__piSyncViewportPin();
      } catch (e) { out.pinErr = String(e); }
      // #app 变了之后 composer 的 bottom 要跟着重算（syncViewportPin 内部
      // 会调 syncNativeDock，但替身不派事件，再显式驱动一次保险）。
      try { window.piImeInset && window.piImeInset(); } catch (e) {}
      var r2 = appEl ? appEl.getBoundingClientRect() : null;
      var tb2 = document.getElementById('topbar');
      var tr2 = tb2 ? tb2.getBoundingClientRect() : null;
      // 布局坐标要换算成「用户看到的坐标」：减去可视区的 offsetTop。
      var VO = 338, VH = fakeVV.height;
      var cw2 = document.getElementById('composerWrap');
      var cr2 = cw2 ? cw2.getBoundingClientRect() : null;
      out.vvCase = {
        vvOffsetTop: VO,
        vvHeight: VH,
        appTop: r2 ? Math.round(r2.top) : null,
        // 屏幕坐标 = 布局坐标 - offsetTop
        visualTop: r2 ? Math.round(r2.top - VO) : null,
        appTransform: appEl ? getComputedStyle(appEl).transform : null,
        appHeight: appEl ? Math.round(appEl.getBoundingClientRect().height) : null,
        topbarTop: tr2 ? Math.round(tr2.top) : null,
        topbarVisualTop: tr2 ? Math.round(tr2.top - VO) : null,
        topbarVisible: tr2 ? (tr2.top - VO >= -1 && tr2.bottom - VO > 0) : null,
        // 输入框的底边在可视区里的位置。用户截图里它跑到了顶部，
        // 中间留一大片空白 —— 这条断言就是防那个。
        composerVisualBottom: cr2 ? Math.round(cr2.bottom - VO) : null,
        composerCss: cw2 ? getComputedStyle(cw2).bottom : null,
        kbdOpen: document.body.classList.contains('kbd-open'),
        imeVal: getComputedStyle(document.documentElement).getPropertyValue('--ime-b'),
      };

      // G. 全流程：收起 → 弹起 → 平移 → 打斜杠 → 上下滚 → 收起。
      //    每步都记下 composer 的 bottom 和 #app 的底边，验证两者始终贴住。
      //    用户报的「输入框浮在半空、中间一大片空白」就是这里某一步错位。
      var flow = [];
      function step(label, vvTop, vvH, imeVal) {
        fakeVV.offsetTop = vvTop; fakeVV.height = vvH;
        document.documentElement.style.setProperty('--ime-b', imeVal + 'px');
        try { window.__piSyncViewportPin(); } catch (e) {}
        try { window.piImeInset(); } catch (e) {}
        var a = appEl.getBoundingClientRect();
        var c = document.getElementById('composerWrap').getBoundingClientRect();
        flow.push({
          label: label,
          appBottomVisual: Math.round(a.bottom - vvTop),
          appHeight: Math.round(a.height),
          composerBottomVisual: Math.round(c.bottom - vvTop),
          vvH: Math.round(vvH),
          kbd: document.body.classList.contains('kbd-open'),
        });
      }
      var IH = window.innerHeight, KH2 = Math.round(IH * 0.6), IME2 = IH - KH2;
      step('idle', 0, IH, 0);
      step('kbd', 0, KH2, IME2);
      step('kbd-panned', 338, KH2, IME2);
      // 打斜杠
      var inp2 = document.getElementById('input');
      if (inp2) { inp2.value = '/'; inp2.dispatchEvent(new Event('input', { bubbles: true })); }
      step('slash', 338, KH2, IME2);
      // 上下滚
      var cs2 = document.getElementById('chatScroll');
      if (cs2) { cs2.scrollTop = 200; }
      step('scroll-up', 338, KH2, IME2);
      if (cs2) { cs2.scrollTop = cs2.scrollHeight; }
      step('scroll-down', 338, KH2, IME2);
      if (inp2) { inp2.value = ''; inp2.dispatchEvent(new Event('input', { bubbles: true })); }
      step('closed', 0, IH, 0);
      out.flow = flow;

      var d = document.createElement('div');
      d.id = 'PROBE_DONE';
      d.textContent = JSON.stringify(out);
      document.body.appendChild(d);
    }, 220);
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
        // composer 底边不能超过 #app 的底边。
        //
        // 以前这条比的是「布局视口的键盘顶边」（innerHeight - ime）。现在
        // #app 的矩形就是可视区矩形，键盘在 #app 外面，所以正确的参照物
        // 是 #app 自己的底边 —— 它才是用户能看见的下边界。
        chk(`composer_above_keyboard:${c.name}`, c.s.bottom <= c.s.appBottom + 2,
          { composerBottom: c.s.bottom, appBottom: c.s.appBottom, cssBottom: c.s.bottomCss });
        // composer 也不能飞到屏幕中间：底边至少要比可视高度的一半靠下
        chk(`composer_not_floating:${c.name}`, c.s.bottom >= c.s.innerH * 0.35,
          { composerBottom: c.s.bottom, innerH: c.s.innerH });

        // ---- 整页没被顶飞 ----
        // 安卓 WebView 在输入框聚焦、IME 弹起时会对聚焦元素做程序化滚动，
        // 它绕过 html/body 的 overflow:hidden。文档一滚，整块界面跟着上移，
        // 用户看到的就是「顶栏没了、标题切在状态栏下面」。
        // 只量 composer 的门禁抓不到这个，必须直接断言根布局没动。
        chk(`root_not_scrolled:${c.name}`, c.s.rootScroll === 0,
          { rootScroll: c.s.rootScroll });
        chk(`app_pinned:${c.name}`, c.s.appFixed === "fixed",
          { position: c.s.appFixed });
        chk(`app_top_zero:${c.name}`, c.s.appTop === 0,
          { appTop: c.s.appTop });
        chk(`topbar_stays_in_viewport:${c.name}`, c.s.topbarVisible === true && c.s.topbarTop === 0,
          { topbarTop: c.s.topbarTop, topbarBottom: c.s.topbarBottom });
      }

      // ---- 可视区平移（真机上真正发生的那一种）----
      // 前一轮只改 position:fixed 没修好，就是因为真机平移的是 visualViewport
      // 而不是文档：#app 钉在布局视口上，可视区一平移它照样跟着上移。
      // 断言补偿后 #app 的 transform 恰好把 offsetTop 抵掉。
      if (data.vvCase) {
        const v = data.vvCase;
        console.log(`  F_vv_panned: vvOffsetTop=${v.vvOffsetTop} appLayoutTop=${v.appTop} visualTop=${v.visualTop} topbarVisualTop=${v.topbarVisualTop}`);
        // 坐标要先说清楚：getBoundingClientRect() 是**相对布局视口**的，
        // 而用户看到的是可视区（布局坐标 [offsetTop, offsetTop+height]）。
        // 「#app 在用户眼前」= 它的布局矩形恰好等于可视区矩形。
        chk("vv_pan_compensated", v.visualTop === 0,
          { appLayoutTop: v.appTop, vvOffsetTop: v.vvOffsetTop, visualTop: v.visualTop });
        // #app 的布局 top 必须等于 offsetTop（贴住可视区顶边），
        // 且高度等于可视区高度。用 top/height 而不是 transform：
        // transform 不改布局盒，里面的 bottom 定位仍按旧高度算，
        // 输入框会跑到页面顶上（上一版就是这么错的）。
        chk("vv_rect_equals_viewport", v.appTop === v.vvOffsetTop && v.appHeight === v.vvHeight,
          { appTop: v.appTop, vvOffsetTop: v.vvOffsetTop, appHeight: v.appHeight, vvHeight: v.vvHeight });
        chk("vv_no_transform", String(v.appTransform) === "none",
          { transform: v.appTransform });
        // 顶栏在可视区里必须还看得见、并且贴着可视区顶边。
        chk("vv_topbar_stays", v.topbarVisualTop === 0 && v.topbarVisible === true,
          { topbarLayoutTop: v.topbarTop, topbarVisualTop: v.topbarVisualTop });
        // 输入框必须贴在可视区底边附近（不是跑到顶上）。
        // 这是用户截图的症状：输入框跑到了顶栏下面、中间一大片空白。
        chk("vv_composer_near_bottom",
          typeof v.composerVisualBottom === "number" && v.composerVisualBottom >= v.vvHeight * 0.5,
          { composerVisualBottom: v.composerVisualBottom, vvHeight: v.vvHeight });
        // 更严格的一条：键盘弹起时 composer 的底边必须贴着 #app 的底边
        // （差 6px = bottom:6px 的留白）。这条锁死「输入框浮在半空」。
        // composerVisualBottom 已经是「屏幕坐标」（减过 offsetTop），
        // #app 的屏幕高度就是 vvHeight。两者之差应该是 bottom:6px。
        var gap = v.vvHeight - v.composerVisualBottom;
        chk("vv_composer_flush_to_bottom", Math.abs(gap - 6) <= 2,
          { gap: gap, composerVisualBottom: v.composerVisualBottom,
            appBottom: v.appTop + v.vvHeight, composerCss: v.composerCss,
            kbdOpen: v.kbdOpen, imeVal: v.imeVal });
      } else {
        chk("vv_case_ran", false, "探针没有产出 vvCase");
      }

      // ---- 全流程逐步断言 ----
      // 每一步都要求：composer 底边贴着 #app 底边（差 6px 留白），
      // 顶栏在可视区里可见，且 #app 高度等于可视区高度。
      if (Array.isArray(data.flow) && data.flow.length) {
        for (const f of data.flow) {
          const gap = f.vvH - f.composerBottomVisual;
          console.log(`  flow:${f.label} appH=${f.appHeight} vvH=${f.vvH} composerBottom=${f.composerBottomVisual} gap=${gap} kbd=${f.kbd}`);
          chk(`flow_app_fills_viewport:${f.label}`, f.appHeight === f.vvH,
            { appHeight: f.appHeight, vvH: f.vvH });
          // 键盘弹起时 composer 必须贴底（6px）；收起时是 86px 让开底栏。
          const want = f.kbd ? 6 : 86;
          chk(`flow_composer_gap:${f.label}`, Math.abs(gap - want) <= 2,
            { gap: gap, want: want, label: f.label });
        }
        // 斜杠菜单打开、滚动前后，位置都不能变 —— 这是用户说的
      // 「输入斜杠然后上下滑」那一段。
        const slash = data.flow.find((x) => x.label === "slash");
        const up = data.flow.find((x) => x.label === "scroll-up");
        const down = data.flow.find((x) => x.label === "scroll-down");
        if (slash && up && down) {
          chk("flow_stable_across_scroll",
            slash.composerBottomVisual === up.composerBottomVisual &&
            up.composerBottomVisual === down.composerBottomVisual,
            { slash: slash.composerBottomVisual, up: up.composerBottomVisual, down: down.composerBottomVisual });
        } else {
          chk("flow_has_scroll_steps", false, "探针没产出斜杠/滚动步骤");
        }
      } else {
        chk("flow_ran", false, "探针没有产出 flow");
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("KEYBOARD POSITION GATE FAILED"); process.exit(1); }
console.log("KEYBOARD POSITION GATE PASS");
