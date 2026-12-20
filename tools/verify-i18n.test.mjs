// verify-i18n.mjs 的自测。
//
// 这条门禁存在的原因：用户两次反馈「只补了英文，其他语言没补」，而当时
// 没有任何检查会红。它的自测要证明两件事：
//   1. 少一个键必须红（这正是用户遇到的情形）
//   2. 语言胶囊里没有国旗、或者国旗用了 emoji 必须红
// 第一版门禁还误报过 118 条（拿简繁同形字当特征），所以也加了一条
// 「正确译文不能被判错」的用例，防止它退化成噪声。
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
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra).slice(0, 300) : "")); }
}

const FILES = [
  "pi-app/src/main/assets/i18n-data.js",
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/ui-style.css",
];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-i18n.mjs"), path.join(dir, "tools/verify-i18n.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-i18n.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 120000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function readDict(dir) {
  const s = fs.readFileSync(path.join(dir, "pi-app/src/main/assets/i18n-data.js"), "utf8");
  return JSON.parse(s.match(/window\.PI_I18N\s*=\s*(\{[\s\S]*\})\s*;?\s*$/)[1]);
}
function writeDict(dir, d) {
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/i18n-data.js"),
    "window.PI_I18N = " + JSON.stringify(d) + ";\n");
}

// ---- 1. 真实仓库里跑通 ----
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /I18N GATE PASS/.test(r.out), r.out.slice(0, 300));
}

const cases = [];
function scenario(name, mutate, expectIn) {
  const dir = makeRepo();
  try {
    const ok = mutate(dir);
    const r = runIn(dir);
    cases.push({ name, ok, red: r.code !== 0, msg: !expectIn || r.out.includes(expectIn), out: r.out });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 2. 少键必须红（用户遇到的就是这个） ----
scenario("missing_keys_zh_tw",
  (d) => {
    const dict = readDict(d);
    for (const k of Object.keys(dict.en).slice(0, 5)) delete dict["zh-TW"][k];
    writeDict(d, dict);
    return true;
  },
  "keys_match:zh-TW");

// ---- 3. 多出一个 en 里没有的键也要红 ----
scenario("extra_key_ja",
  (d) => {
    const dict = readDict(d);
    dict.ja["这个键英文里没有"] = "余計なキー";
    writeDict(d, dict);
    return true;
  },
  "keys_match:ja");

// ---- 4. 漏译（值等于键）必须红 ----
scenario("untranslated_ko",
  (d) => {
    const dict = readDict(d);
    dict.ko["停止"] = "停止";
    writeDict(d, dict);
    return true;
  },
  "no_untranslated:ko");

// ---- 5. zh-TW 里混进简体字必须红 ----
scenario("simplified_in_zh_tw",
  (d) => {
    const dict = readDict(d);
    dict["zh-TW"]["停止"] = "这个还没有翻译";
    writeDict(d, dict);
    return true;
  },
  "zh_tw_is_traditional");

// ---- 6. 语言胶囊里没有国旗必须红 ----
scenario("flag_missing_in_pill",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const s = fs.readFileSync(p, "utf8");
    const next = s.replace("className = 'lang-flag'", "className = 'lang-nothing'");
    fs.writeFileSync(p, next);
    return next !== s;
  },
  "flag_rendered_in_pill");

// ---- 7. 国旗退回内联 SVG 必须红 ----
// 用户明确要求用 emoji；上一版做的是 SVG，这一条防止它被改回去。
scenario("flag_back_to_svg",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const s = fs.readFileSync(p, "utf8");
    const next = s.replace(
      "'zh-CN': '\\u{1F1E8}\\u{1F1F3}',",
      "'zh-CN': '<svg viewBox=\"0 0 30 20\"></svg>',",
    );
    fs.writeFileSync(p, next);
    return next !== s;
  },
  "flag_not_svg");

// ---- 8. 国旗配错国家必须红 ----
// 复制粘贴时最容易犯的错：两个标签拿了同一面旗。
scenario("flag_wrong_country",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const s = fs.readFileSync(p, "utf8");
    const next = s.replace(
      "'ja-JP': '\\u{1F1EF}\\u{1F1F5}',",
      "'ja-JP': '\\u{1F1E8}\\u{1F1F3}',",
    );
    fs.writeFileSync(p, next);
    return next !== s;
  },
  "flag_present:ja-JP");

// ---- 8. 正确译文不能被判错（第一版误报 118 条的回归） ----
// 上、下、取消、完成、全部 这些词简繁同形，繁体译文与键逐字相同是对的。
scenario("same_form_chars_are_fine",
  (d) => {
    const dict = readDict(d);
    // 确认这些键在 zh-TW 里本来就与键相同，且门禁不报错。
    const sameForm = ["上", "下", "取消", "完成", "全部", "停止"];
    let touched = 0;
    for (const k of sameForm) {
      if (k in dict["zh-TW"]) { dict["zh-TW"][k] = k; touched++; }
    }
    writeDict(d, dict);
    return touched > 0;
  },
  "");

for (const c of cases) {
  if (c.name === "same_form_chars_are_fine") {
    // 这一条期望「不红」：同形字不该被判成漏译。
    chk("anchor_intact:" + c.name, c.ok, "用例没改到东西");
    chk("passes:" + c.name, !c.red, c.out.slice(0, 300));
    continue;
  }
  chk("anchor_intact:" + c.name, c.ok, "门禁锚点漂了 —— 这条用例其实什么都没改，是假绿");
  chk("fails:" + c.name, c.red, c.out.slice(0, 300));
  if (c.msg !== true) chk("message:" + c.name, c.msg, c.out.slice(0, 300));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("I18N SELFTEST FAILED"); process.exit(1); }
console.log("I18N SELFTEST PASS");
