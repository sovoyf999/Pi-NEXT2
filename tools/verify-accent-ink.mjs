// 强调色上的文字颜色门禁。
//
// 为什么要有这条：用户切强调色时，右上角加号、发送键、选中胶囊上的文字
// 会毫无预兆地从白变黑。根因是旧实现用一个亮度阈值（0.179）一刀切，
// 而系统蓝 #3482ff 的亮度 0.239 与默认蓝 #0071e3 的 0.174 正好跨在两侧
// ——两者肉眼都是「中等深度的蓝」，却得到相反的文字色。
//
// 这里做两件事：
//   1. 把 app.js 里的 accentInk() 抽出来真跑，断言预设色全部得到同一个结果。
//   2. 在真实页面里把 --on-accent 读出来，确认 CSS 侧没有别的规则把它覆盖掉
//      （miuix 那套曾把选中胶囊写死成 #ffffff）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const APP = path.join(ASSETS, "app.js");
const CSS_FILES = ["app.css", "ui-style.css"];

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

// 文件缺失时要给一条清楚的 FAIL，而不是让 readFileSync 抛 ENOENT
// —— 门禁崩掉和门禁报红在 CI 里看起来一样，但前者没人能看出缺的是什么。
function readOrEmpty(p) {
  try { return fs.readFileSync(p, "utf8"); } catch (e) { return ""; }
}
const app = readOrEmpty(APP);
chk("app_js_readable", app.length > 0, "读不到 " + path.relative(root, APP));
const fnSrc = (app.match(/function accentInk\(color\) \{[\s\S]*?\n  \}/) || [""])[0];
chk("ink_fn_exists", fnSrc !== "", "缺少 accentInk()");

if (fnSrc) {
  const tmp = path.join(os.tmpdir(), "ink-" + process.pid + ".mjs");
  const body = fnSrc.split("\n").map((l) => l.replace(/^  /, "")).join("\n")
    .replace(/^function accentInk/, "export function accentInk");
  fs.writeFileSync(tmp, body, "utf8");
  const mod = await import("file://" + tmp + "?v=" + Date.now());
  fs.unlinkSync(tmp);
  const ink = mod.accentInk;

  // 预设的六个强调色（index.html 里的 data-accent）必须同色。
  // 用户就是在这些色之间切换的，任何一个翻转都会立刻被看见。
  const PRESETS = ["#3482ff", "#c25f3f", "#2e8b57", "#7c5cff", "#e0508d", "#0fa3a3"];
  const presetInks = PRESETS.map((c) => ink(c));
  chk("presets_same_ink", new Set(presetInks).size === 1,
    Object.fromEntries(PRESETS.map((c, i) => [c, presetInks[i]])));
  chk("presets_use_white", presetInks.every((v) => v === "#ffffff"), presetInks);

  // 默认强调色（无 localStorage 时的回落值）也必须是白字。
  chk("default_accent_white", ink("#0071e3") === "#ffffff", ink("#0071e3"));

  // 浅色必须翻成深色字，否则白字在淡黄上看不见。
  chk("pale_flips_dark", ink("#ffe066") === "#101215", ink("#ffe066"));
  chk("white_flips_dark", ink("#ffffff") === "#101215", ink("#ffffff"));

  // 极深色保持白字。
  chk("black_stays_white", ink("#000000") === "#ffffff", ink("#000000"));

  // 带 alpha 的写法也要能处理（--accent 允许 #RRGGBBAA）。
  chk("alpha_handled", ink("#3482ffcc") === ink("#3482ff"), ink("#3482ffcc"));

  // 白字对比度不得低于 WCAG 图形要求的 3:1。
  function lumOf(h) {
    const v = parseInt(h.replace("#", ""), 16);
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
    const chan = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
  }
  for (const c of [...PRESETS, "#0071e3"]) {
    const wc = 1.05 / (lumOf(c) + 0.05);
    chk(`contrast_ok:${c}`, wc >= 3.0, Math.round(wc * 100) / 100);
  }
}

// ---- CSS 侧：不许有规则把强调色上的文字写死成白色 ----
for (const f of CSS_FILES) {
  const css = readOrEmpty(path.join(ASSETS, f));
  // 找「背景是 var(--accent)」的规则块，块里若出现硬编码白字就是回归。
  const blocks = css.match(/\{[^{}]*background[^{}]*var\(--accent\)[^{}]*\}/g) || [];
  const bad = blocks.filter((b) => /color:\s*#fff(?:fff)?\b/i.test(b) && !/var\(--on-accent/.test(b));
  chk(`no_hardcoded_white_on_accent:${f}`, bad.length === 0, bad.slice(0, 3));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("ACCENT INK GATE FAILED"); process.exit(1); }
console.log("ACCENT INK GATE PASS");
