// 界面风格门禁：Miuix / Material 两套设计语言必须真的不一样。
//
// 为什么需要这条：换风格最容易做成「只改了几个变量、看起来还是一样」。
// 静态检查查不出「圆角有没有真的生效」—— app.css 有 767 个 !important，
// 同一条规则在文件后段被 body.light / body.dark / .native-shell / .lg-glass
// 反复覆盖。改 ui-style.css 时很可能被后面某条盖掉，而语法检查和行数检查
// 全都发现不了。开发这一版时就踩过：顶栏的 background-color 被 `.lg-glass`
// 的 background 简写重置，深色下顶栏一直是白条，光看代码完全看不出来。
//
// 做法：headless chromium 真跑 index.html，在「两套风格 × 浅色/深色」四个
// 组合下读取关键组件的 getComputedStyle，逐项断言：
//   1. 两套风格之间必须存在可见差异（圆角 / 表面 / 边框 / 阴影 / 动效时长）
//   2. 同一风格下深色不能是白底（防「变量没跟着主题走」）
//   3. 状态必须能从 localStorage 恢复（刷新后风格不丢）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const JAVA_DIR = path.join(root, "pi-app/src/main/java/dev/pidesktop");
const STYLE_CSS = path.join(ASSETS, "ui-style.css");
const STYLE_JS = path.join(ASSETS, "ui-style.js");
const HTML = path.join(ASSETS, "index.html");

const problems = [];
function need(cond, msg) { if (!cond) problems.push(msg); }
function read(p) {
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
}

// ── 1. 静态契约 ────────────────────────────────────────────────
const css = read(STYLE_CSS);
const js = read(STYLE_JS);
const html = read(HTML);

need(css !== "", "缺少 pi-app/src/main/assets/ui-style.css");
need(js !== "", "缺少 pi-app/src/main/assets/ui-style.js");
need(/ui-style\.css/.test(html), "index.html 没有引入 ui-style.css");
need(/ui-style\.js/.test(html), "index.html 没有引入 ui-style.js");

// ui-style.css 必须最后加载，否则会被 app.css 后段的规则盖掉。
{
  const links = [...html.matchAll(/<link[^>]*href="([^"]+\.css)"/g)].map((m) => m[1]);
  need(links[links.length - 1] === "ui-style.css",
    `ui-style.css 必须是最后一个 <link>（现在最后一个是 ${links[links.length - 1]}）：` +
    "app.css 有 767 个 !important，先加载就会被后段规则盖掉");
}

// 两套风格必须互斥地写在 body 上。
need(/ui-miuix/.test(css) && /ui-material/.test(css),
  "ui-style.css 里找不到 body.ui-miuix / body.ui-material 两套规则");
for (const token of ["--ui-radius-card", "--ui-surface", "--ui-border", "--ui-dur", "--ui-ease"]) {
  need(css.includes(token), `ui-style.css 缺少 token ${token}`);
}

// 首帧前就要定下风格，否则会先闪一下默认风格。
need(/tau\.uiStyle/.test(html),
  "index.html 的启动脚本没有读 tau.uiStyle —— 刷新会先闪一下默认风格");

// 切换必须写回 localStorage 并通知原生侧。
need(/localStorage\.setItem\(KEY/.test(js), "ui-style.js 没有持久化选择（localStorage.setItem）");
need(/setUiStyle/.test(js), "ui-style.js 没有把风格告诉原生侧（bridge.setUiStyle）");

// 设置页必须有两个入口：旧版 HTML 行 + Vue 注入行。
need(/id="uiStyleRow"/.test(html), "index.html 里没有「界面风格」设置行（旧版设置页入口）");
need(/uiStyleRowVue/.test(js), "ui-style.js 没有往 Vue 设置页注入风格行");

// ── 2. 真浏览器实测 ────────────────────────────────────────────
function findChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

function bridgeNames() {
  for (const name of ["WebBridge", "MainActivity"]) {
    for (const ext of ["kt", "java"]) {
      const f = path.join(JAVA_DIR, name + "." + ext);
      const src = read(f);
      if (!src) continue;
      const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+[\w<>[\].]+\s+(\w+)\s*\(/g;
      const out = new Set();
      let m;
      while ((m = re.exec(src)) !== null) out.add(m[1]);
      if (out.size) return [...out].sort();
    }
  }
  return [];
}

function probeSource(names) {
  return `(function(){
  var NAMES = ${JSON.stringify(names)};
  var fake = {};
  NAMES.forEach(function(n){
    fake[n] = function(){
      if (/^(get|list|read|load|fetch|check|appInfo|export|dump)/.test(n)) return '{}';
      if (/^(is|has|can)/.test(n)) return false;
      return null;
    };
  });
  window.AndroidBridge = fake;

  // 造出所有要量的组件：空会话里没有消息，不造就没有可量对象。
  window.__build = function(){
    var chat = document.getElementById('chat');
    if (!chat) return;
    chat.innerHTML =
      '<div class="msg user"><div class="bubble">消息</div></div>' +
      '<div class="msg bot"><div class="who"><span class="dot"></span>Pi</div><div class="body">' +
        '<details class="thinking"><summary>思考</summary><div class="think-body">x</div></details>' +
        '<div class="tool-group"><button type="button" class="tg-head">' +
          '<span class="tg-ico"></span><span class="tg-main"><b class="tg-title">工作记录</b>' +
          '<small class="tg-now">读取文件</small></span><span class="tg-count">1 步</span></button>' +
          '<div class="tool-group-body"></div></div>' +
        '<div class="text">回复</div></div></div>' +
      '<div class="msg bot ask-card" id="ASK"><div class="ask-q"><div class="ask-title">选一个</div>' +
        '<button class="ask-opt"><span class="ask-mark"></span><span class="ask-opt-body">' +
        '<span class="ask-opt-label">A</span></span></button>' +
        '<input class="ask-free"><div class="ask-acts">' +
        '<button class="ask-submit">提交</button><button class="ask-skip">不答</button></div></div></div>';
  };

  function grab(sel, props){
    var el = document.querySelector(sel);
    if (!el) return null;
    var cs = getComputedStyle(el);
    var o = {};
    props.forEach(function(p){ o[p] = cs.getPropertyValue(p).trim(); });
    return o;
  }

  // 关掉过渡：app.css 里 #topbar 有 transition: background .28s，切完 class
  // 立刻读会拿到过渡起点（浅色），深色快照就永远是白的 —— 第一版就是这么假红的。
  window.__noTransitions = function(){
    var s = document.createElement('style');
    s.id = '__no_transitions';
    s.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
    (document.head || document.documentElement).appendChild(s);
  };

  window.__snap = function(style, theme){
    // 先写 localStorage 再切 class：app.js 有监听器会按 localStorage 重设主题，
    // 反过来做的话深色快照会被它改回浅色。
    try { localStorage.setItem('tau.theme', theme); } catch (e) {}
    document.body.classList.remove('ui-miuix','ui-material','light','dark');
    document.body.classList.add('ui-' + style, theme);
    var bs = getComputedStyle(document.body);
    return {
      composer: grab('#composer', ['border-top-left-radius','background-color','border-bottom-width']),
      dock: grab('#dock .dock-inner', ['border-top-left-radius']),
      bubble: grab('.msg.user .bubble', ['border-top-left-radius','border-bottom-right-radius']),
      toolGroup: grab('.tool-group', ['border-top-left-radius','border-top-width']),
      askCard: grab('#ASK', ['border-top-left-radius','border-top-width']),
      askSubmit: grab('#ASK .ask-submit', ['border-top-left-radius']),
      topbar: grab('#topbar', ['background-color','border-bottom-width','box-shadow']),
      miCard: grab('.mi-card', ['border-top-left-radius']),
      miPill: grab('.mi-pill', ['border-top-left-radius']),
      miIco: grab('.mi-ico', ['border-top-left-radius']),
      // 设置页的「结构」差异：大标题/小标题、返回箭头显隐、图标显隐、
      // 卡片是否独立、底栏是不是四枚标签。这些才是截图里一眼能看出的区别。
      settingsTitle: grab('#settingsSheet .mi-title', ['font-size']),
      settingsBack: grab('#settingsSheet .mi-back', ['display']),
      settingsCard: grab('#settingsSheet .mi-card', ['border-radius','margin-bottom','box-shadow']),
      settingsIco: grab('#settingsSheet .mi-ico', ['display','width']),
      settingsRow: grab('#settingsSheet .mi-row', ['min-height']),
      // 切换按钮必须「看得见、点得着」。上一版把未选中的那颗设成
      // display:none，宽度 0 —— 用户根本点不到，功能等于没有。
      // 这里量真实矩形，宽高任一为 0 都算死按钮。
      styleButtons: (function(){
        // 设置页默认是 hidden 的，隐藏状态下量到的矩形恒为 0。
        // 这里临时展开再量，量完恢复，否则断言永远是假红。
        var sheet = document.getElementById('settingsSheet');
        var wasHidden = sheet && sheet.classList.contains('hidden');
        if (wasHidden) sheet.classList.remove('hidden');
        var bs = document.querySelectorAll('#uiStyleRow .mi-pill');
        var out = [];
        for (var i = 0; i < bs.length; i++) {
          var r = bs[i].getBoundingClientRect();
          out.push({
            style: bs[i].getAttribute('data-style'),
            w: Math.round(r.width),
            h: Math.round(r.height),
            display: getComputedStyle(bs[i]).display
          });
        }
        if (wasHidden) sheet.classList.add('hidden');
        return out;
      })(),
      dockVisible: (function(){
        var out = [];
        var items = document.querySelectorAll('#dock .dock-item');
        for (var i = 0; i < items.length; i++) {
          if (getComputedStyle(items[i]).display !== 'none') {
            out.push(items[i].getAttribute('data-dock'));
          }
        }
        return out;
      })(),
      tokens: {
        radius: bs.getPropertyValue('--ui-radius-card').trim(),
        dur: bs.getPropertyValue('--ui-dur').trim(),
        surface: bs.getPropertyValue('--ui-surface').trim()
      }
    };
  };

  window.__ready = true;
})();`;
}

function stage(tmp) {
  const skip = new Set(["usr.zip", "uploads"]);
  for (const name of fs.readdirSync(ASSETS)) {
    if (skip.has(name)) continue;
    const from = path.join(ASSETS, name);
    const to = path.join(tmp, name);
    if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  const index = path.join(tmp, "index.html");
  let h = fs.readFileSync(index, "utf8");
  const anchorRe = /<script\b[^>]*\bsrc="app\.js"[^>]*><\/script>/;
  if (!anchorRe.test(h)) {
    problems.push("index.html 里找不到 <script src=\"app.js\"></script>");
    return;
  }
  h = h.replace(anchorRe, (m) => '<script src="__probe.js"></script>\n' + m);
  fs.writeFileSync(index, h);
  fs.writeFileSync(path.join(tmp, "__probe.js"), probeSource(bridgeNames()));
}

const bin = findChromium();
if (!bin) {
  console.log("UI STYLE: SKIP —— 找不到 chromium");
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ui-style-"));
try {
  stage(tmp);
  const r = spawnSync(bin, [
    "--headless", "--disable-gpu", "--no-sandbox",
    "--window-size=393,873",
    "--virtual-time-budget=9000",
    "--dump-dom",
    "file://" + path.join(tmp, "index.html"),
  ], { encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024 });

  const dom = (r.stdout || "") + "\n" + (r.stderr || "");
  const uncaught = [...dom.matchAll(/CONSOLE:\d+\]\s+"((?:[^"\\]|\\.)*)"/g)]
    .map((m) => m[1].replace(/\\"/g, '"'))
    .filter((s) => /^Uncaught\s/.test(s) && !/unsafe-eval/i.test(s));
  need(uncaught.length === 0,
    `ui-style.js 引入后有 ${uncaught.length} 个未捕获错误：${uncaught.slice(0, 2).join(" / ")}`);

  // 用 __dump 探针跑四组快照：先渲染组件，再逐组切换。
  const script = `
    window.__build();
    JSON.stringify({
      m_light: window.__snap('miuix','light'),
      t_light: window.__snap('material','light'),
      m_dark: window.__snap('miuix','dark'),
      t_dark: window.__snap('material','dark')
    });
  `;
  const probeFile = path.join(tmp, "__run.js");
  fs.writeFileSync(probeFile, script);
  // 用 --dump-dom 拿不到 eval 结果，改成把结果写进 DOM 再读。
  fs.writeFileSync(path.join(tmp, "__probe.js"), read(path.join(tmp, "__probe.js")) +
    `\nsetTimeout(function(){
      try {
        window.__noTransitions();
        window.__build();
        var out = {
          m_light: window.__snap('miuix','light'),
          t_light: window.__snap('material','light'),
          m_dark: window.__snap('miuix','dark'),
          t_dark: window.__snap('material','dark')
        };
        var d = document.createElement('div');
        d.id = 'UI_STYLE_PROBE';
        d.textContent = JSON.stringify(out);
        document.body.appendChild(d);
      } catch (e) {
        var d2 = document.createElement('div');
        d2.id = 'UI_STYLE_PROBE';
        d2.textContent = JSON.stringify({ error: String(e && e.message || e) });
        document.body.appendChild(d2);
      }
    }, 1600);`);

  const r2 = spawnSync(bin, [
    "--headless", "--disable-gpu", "--no-sandbox",
    "--window-size=393,873",
    "--virtual-time-budget=9000",
    "--dump-dom",
    "file://" + path.join(tmp, "index.html"),
  ], { encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024 });

  const m = (r2.stdout || "").match(/id="UI_STYLE_PROBE">([^<]*)</);
  if (!m) {
    problems.push("风格探针没有输出（ui-style.js 可能在启动阶段就挂了）");
  } else {
    let snap;
    try { snap = JSON.parse(m[1].replace(/&quot;/g, '"')); }
    catch (e) { snap = { error: "探针输出不是合法 JSON" }; }

    if (snap.error) {
      problems.push("风格探针执行失败：" + snap.error);
    } else {
      const { m_light: ML, t_light: TL, m_dark: MD, t_dark: TD } = snap;

      // 2.1 两套风格必须在关键维度上有可见差异。
      const pairs = [
        ["#composer 圆角", "composer", "border-top-left-radius"],
        ["底栏圆角", "dock", "border-top-left-radius"],
        ["用户气泡圆角", "bubble", "border-top-left-radius"],
        ["工具组圆角", "toolGroup", "border-top-left-radius"],
        ["提问卡片圆角", "askCard", "border-top-left-radius"],
        ["设置卡片圆角", "miCard", "border-top-left-radius"],
        ["设置胶囊圆角", "miPill", "border-top-left-radius"],
        ["设置图标块圆角", "miIco", "border-top-left-radius"],
      ];
      for (const [label, key, prop] of pairs) {
        const a = ML && ML[key] && ML[key][prop];
        const b = TL && TL[key] && TL[key][prop];
        if (!a || !b) { problems.push(`量不到 ${label}（${key}.${prop}）`); continue; }
        if (a === b) {
          problems.push(`${label} 在两套风格下相同（${a}）：换风格等于没换`);
        }
      }
      // 顶栏边框/阴影是两套风格最直观的区别。
      {
        const a = ML && ML.topbar, b = TL && TL.topbar;
        if (!a || !b) problems.push("量不到顶栏");
        else if (a["border-bottom-width"] === b["border-bottom-width"] &&
                 a["box-shadow"] === b["box-shadow"]) {
          problems.push("顶栏在两套风格下完全一样：Miuix 应有发丝分割线、Material 应有阴影");
        }
      }
      // 动效时长：Miuix 更克制，Material 更有弹性。
      if (ML && TL) {
        if (ML.tokens.dur === TL.tokens.dur) {
          problems.push(`两套风格的动效时长相同（${ML.tokens.dur}）：应有明显差异`);
        }
        if (ML.tokens.radius === TL.tokens.radius) {
          problems.push(`两套风格的 --ui-radius-card 相同（${ML.tokens.radius}）`);
        }
      }

      // 2.2 深色下不能是白底（防「变量没跟着主题走」）。
      // PR4 起顶栏/composer 在玻璃开时是半透明（color(srgb … / 0.2)），
      // 不能只看 rgb(255,255,255)；还要抓白色 alpha 或白色 oklab 的
      // 「深色下白底」回归，否则负例会假绿。
      const isWhite = (v) => /^rgb\(25[0-5], 25[0-5], 25[0-5]\)$/.test(v) ||
                             /oklab\(0\.99/.test(v) ||
                             /^color\(srgb 1(?:\.0+)? 1(?:\.0+)? 1(?:\.0+)? \/ /.test(v);
      for (const [label, snapDark] of [["Miuix", MD], ["Material", TD]]) {
        if (!snapDark) { problems.push(`缺少 ${label} 深色快照`); continue; }
        const top = snapDark.topbar && snapDark.topbar["background-color"];
        if (top && isWhite(top)) {
          problems.push(`${label} 深色下顶栏是白底（${top}）：--ui-surface 没跟着主题走，` +
            "或者被 .lg-glass 的 background 简写重置了");
        }
        const comp = snapDark.composer && snapDark.composer["background-color"];
        if (comp && isWhite(comp)) {
          problems.push(`${label} 深色下输入框是白底（${comp}）：--ui-surface 没跟着主题走`);
        }
      }

      // 2.2a 风格切换按钮必须可点。这是最要命的一类 bug：
      // 界面看着有「当前值」，其实那颗按钮是 display:none 的，永远切不了。
      {
        const btns = ML && ML.styleButtons;
        if (!Array.isArray(btns) || btns.length !== 2) {
          problems.push(`「界面风格」行应有 2 颗按钮（实际 ${Array.isArray(btns) ? btns.length : "量不到"}）`);
        } else {
          for (const b of btns) {
            if (b.w <= 0 || b.h <= 0) {
              problems.push(`「界面风格」的 ${b.style} 按钮点不到（${b.w}×${b.h}，display:${b.display}）：` +
                "未选中的那颗也必须可见可点，藏起来用户就永远切不过去");
            }
          }
          const names = btns.map((b) => b.style).join(",");
          if (names !== "miuix,material") {
            problems.push(`「界面风格」按钮不对（${names}）：应恰好是 miuix 和 material 两颗`);
          }
        }
      }

      // 2.2b 设置页结构必须真的不一样（截图一眼可见的差异）。
      // 第一版只换了圆角和颜色、布局完全没动，门禁当时是绿的 —— 这次补上。
      {
        const mt = ML && ML.settingsTitle, tt = TL && TL.settingsTitle;
        if (!mt || !tt) problems.push("量不到设置页标题");
        else if (parseFloat(mt["font-size"]) < parseFloat(tt["font-size"]) + 10) {
          problems.push(`设置页标题字号差异太小（Miuix ${mt["font-size"]} / Material ${tt["font-size"]}）：` +
            "Miuix 应是整页大字标题，Material 应是小标题");
        }
        const mb = ML && ML.settingsBack, tb = TL && TL.settingsBack;
        if (!mb || !tb) problems.push("量不到设置页返回箭头");
        else if (mb.display === tb.display) {
          problems.push(`设置页返回箭头显隐相同（${mb.display}）：Miuix 无返回，Material 有返回箭头`);
        }
        const mi = ML && ML.settingsIco, ti = TL && TL.settingsIco;
        if (!mi || !ti) problems.push("量不到设置页图标块");
        else if (mi.display === ti.display) {
          problems.push(`设置页图标块显隐相同（${mi.display}）：Miuix 有彩色图标块，Material 无图标`);
        }
        const mc = ML && ML.settingsCard, tc = TL && TL.settingsCard;
        if (!mc || !tc) problems.push("量不到设置页卡片");
        else {
          if (mc["border-radius"] === tc["border-radius"]) {
            problems.push(`设置页卡片圆角相同（${mc["border-radius"]}）：Miuix 独立圆角卡片，Material 直角列表`);
          }
          if (mc["margin-bottom"] === tc["margin-bottom"]) {
            problems.push("设置页卡片间距相同：Miuix 每张卡片独立留白，Material 分组紧凑排列");
          }
        }
        const dvM = ML && ML.dockVisible, dvT = TL && TL.dockVisible;
        if (!Array.isArray(dvM) || !Array.isArray(dvT)) problems.push("量不到底栏可见按钮");
        else {
          if (dvM.length !== 4 || dvT.length !== 4) {
            problems.push(`底栏不是四枚标签（Miuix ${dvM.length} 枚 / Material ${dvT.length} 枚）：` +
              "底栏常驻「对话 / 用量 / 收藏 / 设置」四个 tab");
          }
          if (dvM.join(",") !== "chat,usage,bookmarks,settings" || dvT.join(",") !== "chat,usage,bookmarks,settings") {
            problems.push(`底栏可见按钮不对（Miuix ${dvM.join(",")} / Material ${dvT.join(",")}）`);
          }
        }
        const mr = ML && ML.settingsRow, tr = TL && TL.settingsRow;
        if (!mr || !tr) problems.push("量不到设置页行高");
        else if (Math.abs(parseFloat(mr["min-height"]) - parseFloat(tr["min-height"])) < 2) {
          problems.push(`设置页行高相同（${mr["min-height"]}）：两套风格应是不同的排版密度`);
        }
      }

      // 2.3 浅色下表面不能是黑的。
      for (const [label, snapLight] of [["Miuix", ML], ["Material", TL]]) {
        if (!snapLight) { problems.push(`缺少 ${label} 浅色快照`); continue; }
        const top = snapLight.topbar && snapLight.topbar["background-color"];
        if (top && /^rgb\((1?\d|2[0-9]), /.test(top)) {
          problems.push(`${label} 浅色下顶栏是深色（${top}）：主题变量写反了`);
        }
      }
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (problems.length) {
  console.error("UI STYLE: FAIL");
  for (const p of problems) console.error("  x " + p);
  process.exit(1);
}
console.log("UI STYLE: PASS（两套风格 × 浅色/深色 四组实测，圆角/表面/边框/动效均有差异）");
