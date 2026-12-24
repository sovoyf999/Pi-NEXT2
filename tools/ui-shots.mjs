// 第三轮逐页截图：node tools/ui-shots.mjs [--out DIR] [--only key,key] [--theme light|dark|both]
//
// 每页出两张图（浅色 / 深色）+ 一份几何实测 JSON。JSON 才是判据：
// 截图只用来人眼复核，圆角/行高/居中度/结束槽是否重叠都从计算值读。
import fs from "node:fs";
import path from "node:path";
import { findChromium, stage, shoot, ACTIONS } from "./lib/ui-shot.mjs";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const outDir = path.resolve(opt("--out", process.env.TMPDIR + "/tau-pr3"));
const only = opt("--only", "").split(",").filter(Boolean);
const themeArg = opt("--theme", "both");
const styleArg = opt("--style", "miuix");
const glassArg = opt("--glass", "off");
const themes = themeArg === "both" ? ["light", "dark"] : [themeArg];

const bin = findChromium();
if (!bin) { console.error("找不到 chromium"); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });

const keys = only.length ? only : Object.keys(ACTIONS);
const geo = {};
let bad = 0;
for (const key of keys) {
  const action = ACTIONS[key];
  if (action == null) { console.error("未知页面 " + key); bad++; continue; }
  for (const theme of themes) {
    const tmp = stage(action, theme, styleArg, glassArg);
    const png = path.join(outDir, `${key}-${theme}.png`);
    try {
      const r = shoot(bin, tmp, png);
      const tag = `${key}/${theme}`;
      if (r.error) { console.log(`FAIL ${tag}: ${r.error}`); bad++; }
      else {
        geo[tag] = r.geo;
        const c = r.geo._centering || {};
        const ov = r.geo._overlap || {};
        const notes = [];
        for (const [pg, d] of Object.entries(c)) {
          if (typeof d === "number" && Math.abs(d) > 2) notes.push(`${pg} 标题偏心 ${d}px`);
        }
        for (const [pg, o] of Object.entries(ov)) {
          if (o.overlaps > 0) notes.push(`${pg} 结束槽 ${o.overlaps} 处重叠`);
        }
        console.log(`ok   ${tag}${notes.length ? "  ! " + notes.join("; ") : ""}`);
        if (notes.length) bad++;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}
fs.writeFileSync(path.join(outDir, "geometry.json"), JSON.stringify(geo, null, 2) + "\n");
console.log(`\n输出目录 ${outDir}`);
if (bad) { console.log(`${bad} 项有问题`); process.exit(1); }
console.log("全部页面已出图，几何实测无异常");