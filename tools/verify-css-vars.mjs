// CSS 变量与计算样式快照门禁。
//
// 背景：app.css 有 5997 行、767 个 !important，且同一变量会在文件后段被
// body.light / body.dark / #dock 等规则反复覆盖。把 5 个 :root 合并到文件头
// 很容易改变层叠顺序——语法检查、行数检查都发现不了，只有真浏览器能算出生效值。
//
// 做法：用 headless chromium 真跑 index.html，在 light/dark 两个主题下读取
// 关键元素的 getComputedStyle（含自定义属性），与 tools/css-vars-baseline.json
// 逐项比对。改 CSS 结构必须先让这个门禁绿。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const BASELINE = path.join(root, "tools/css-vars-baseline.json");

// 采样点：能覆盖主题色、布局、玻璃、底栏、动画时长的关键元素。
// 每项 = [选择器, [要读的属性...]]
const SAMPLES = [
  // html 上读 :root 的初始值：body 的 theme 覆盖看不到它，改坏根变量必须能抓到。
  ["html", ["--bg", "--accent", "--sans", "--glass-light", "--ease-ios"]],
  // body 上读 body.light / body.dark 覆盖后的生效值。
  ["body", ["--bg", "--fg", "--accent", "--sans", "--chat-font", "--dur-2", "background-color", "color"]],
  // 组件变量由 #dock 等规则定义，必须在对应元素上读。
  ["#dock", ["--dock-w", "--dock-h", "--dock-ico", "--slot-w", "width", "height"]],
  ["#topbar", ["background-color", "border-radius"]],
  ["#composer", ["background-color", "border-radius"]],
  ["#sendBtn", ["background-color", "color", "border-radius"]],
  [".mi-card", ["background-color", "border-radius"]],
];

function fail(msg) {
  console.error("CSS VARS: FAIL");
  console.error("  x " + msg);
  process.exit(1);
}

function findChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

function probeSource() {
  const samples = JSON.stringify(SAMPLES);
  return `(function(){
    var out = {themes:{}, ready:false};
    function snapshot(theme) {
      document.body.classList.remove('light','dark');
      document.body.classList.add(theme);
      var res = {};
      ${samples}.forEach(function(pair){
        var el = document.querySelector(pair[0]);
        if (!el) { res[pair[0]] = null; return; }
        var cs = getComputedStyle(el);
        var vals = {};
        pair[1].forEach(function(prop){ vals[prop] = cs.getPropertyValue(prop).trim(); });
        res[pair[0]] = vals;
      });
      out.themes[theme] = res;
    }
    function run() {
      snapshot('dark'); snapshot('light'); out.ready = true;
      var d = document.createElement('div');
      d.id = 'CSS_SNAPSHOT';
      d.textContent = '__CSS_SNAPSHOT__' + JSON.stringify(out);
      document.body.appendChild(d);
    }
    if (document.readyState === 'complete') setTimeout(run, 200);
    else window.addEventListener('load', function(){ setTimeout(run, 200); });
    window.__cssProbe = out;
  })();`;
}

function stage(tmp) {
  const skip = new Set(["usr.zip", "uploads"]);
  for (const name of fs.readdirSync(ASSETS)) {
    if (skip.has(name)) continue;
    const from = path.join(ASSETS, name), to = path.join(tmp, name);
    const st = fs.statSync(from);
    if (st.isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  const index = path.join(tmp, "index.html");
  let html = fs.readFileSync(index, "utf8");
  // 探针必须在 app.js 之前注入，且要在 CSS 加载完成后才采样（load 事件）。
  const anchorRe = /<script\b[^>]*\bsrc="app\.js"[^>]*><\/script>/;
  if (!anchorRe.test(html)) fail('index.html 里找不到 <script src="app.js"></script>');
  html = html.replace(anchorRe, (m) => '<script src="__css_probe.js"></script>\n' + m);
  fs.writeFileSync(index, html);
  fs.writeFileSync(path.join(tmp, "__css_probe.js"), probeSource());
}

function runPage(bin, fileUrl) {
  const r = spawnSync(bin, [
    "--headless", "--disable-gpu", "--no-sandbox",
    "--virtual-time-budget=4000", "--dump-dom", fileUrl,
  ], { encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail(`chromium 启动失败: ${r.error.message}`);
  return (r.stdout || "") + "\n" + (r.stderr || "");
}

function extract(dom) {
  // 探针把 JSON 塞进 div 的 textContent；--dump-dom 能稳定拿到。
  const m = dom.match(/id="CSS_SNAPSHOT">__CSS_SNAPSHOT__([^<]*)</);
  if (!m) fail("页面没有写出 CSS 快照（脚本在 boot 阶段就挂了）");
  try { return JSON.parse(m[1]); }
  catch (e) { fail(`CSS 快照不是合法 JSON: ${m[1].slice(0, 200)}`); }
}

function main() {
  const bin = findChromium();
  if (!bin) {
    console.log("CSS VARS: SKIP —— 找不到 chromium");
    process.exit(0);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-css-vars-"));
  try {
    stage(tmp);
    const dom = runPage(bin, "file://" + path.join(tmp, "index.html"));
    const actual = extract(dom);
    if (process.argv.includes("--write")) {
      fs.writeFileSync(BASELINE, JSON.stringify(actual, null, 2) + "\n");
      console.log(`CSS VARS: BASELINE WRITTEN (${Object.keys(actual.themes).length} themes)`);
      return;
    }
    if (!fs.existsSync(BASELINE)) fail("缺少基线，请先 node tools/verify-css-vars.mjs --write");
    const expected = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
    const diffs = [];
    for (const theme of Object.keys(expected.themes)) {
      for (const sel of Object.keys(expected.themes[theme])) {
        for (const prop of Object.keys(expected.themes[theme][sel] || {})) {
          const a = expected.themes[theme][sel][prop];
          const b = actual.themes?.[theme]?.[sel]?.[prop];
          if (a !== b) diffs.push(`${theme} ${sel} ${prop}: ${a} -> ${b}`);
        }
      }
    }
    if (diffs.length) {
      fail(`${diffs.length} 项计算样式变了：\n      ` + diffs.slice(0, 40).join("\n      "));
    }
    console.log(`CSS VARS: PASS (${Object.keys(expected.themes).length} themes, ${SAMPLES.length} selectors)`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
