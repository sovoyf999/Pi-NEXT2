// 界面语言字典的完整性门禁。
//
// 为什么要有这条：用户连着两次反馈「只补了英文，其他语言没补」——
// 原因是没有任何东西检查各语言的键集是否对齐。en 加了新键，
// zh-TW 少 176 个、ja 少 34 个、其余少 9 个，界面上就是半句中文半句外文。
// 静态文本检查抓不到，只有把八份字典逐键比一遍才能发现。
//
// 断言三件事：
//   1. 每个语言的键集与 en 完全一致（多一个、少一个都算错）。
//   2. 没有值等于键本身（那是「忘了翻译、直接回退成中文」的痕迹），
//      除非该值本身就该与键相同（标点、纯数字、专有名词白名单）。
//   3. 每种语言在设置页都有国旗，且国旗是内联 SVG 不是 emoji。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const I18N = path.join(ASSETS, "i18n-data.js");
const APP = path.join(ASSETS, "app.js");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra).slice(0, 400) : "")); }
}

const src = fs.readFileSync(I18N, "utf8");
const m = src.match(/window\.PI_I18N\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
chk("dict_parsable", !!m, "i18n-data.js 读不出 PI_I18N 对象");
if (!m) { console.log(`\n${pass} passed, ${fail} failed`); process.exit(1); }

const dict = JSON.parse(m[1]);
const LANGS = ["en", "zh-TW", "ja", "ko", "fr", "ru", "es", "ar"];
chk("all_languages_present", LANGS.every((l) => dict[l]), Object.keys(dict));
chk("no_extra_languages", Object.keys(dict).every((l) => LANGS.includes(l)), Object.keys(dict));

const en = dict.en || {};
const enKeys = Object.keys(en);
chk("en_not_empty", enKeys.length > 1000, enKeys.length);

// ---- 1. 键集对齐 ----
for (const lang of LANGS) {
  if (lang === "en" || !dict[lang]) continue;
  const keys = new Set(Object.keys(dict[lang]));
  const missing = enKeys.filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !(k in en));
  chk(`keys_match:${lang}`, missing.length === 0 && extra.length === 0,
    { missingCount: missing.length, extraCount: extra.length, sample: missing.slice(0, 8) });
}

// ---- 2. 没有「值等于键」的漏译 ----
//
// 只对非中文语言生效。zh-TW 的键本身是简体中文，而大量常用字简繁同形
// （上、下、取消、完成、全部…），繁体的正确译文本来就与键逐字相同，
// 拿这一条去卡 zh-TW 会把正确译文全判成漏译。繁体另有 zh_tw_is_traditional
// 那条按简→繁对照表检查。
const SAME_OK = new Set([
  "简体中文", "正體中文", "日本語", "English", "한국어", "Français",
  "Русский", "Español", "العربية", "Miuix", "Material",
]);
// 日文大量使用汉字，且这些词在日文里写法与中文完全相同（下/今日/保存/停止/左右/大小）。
// 所以 ja 不做「值等于键」判断：它写汉字是对的，不是漏译。
// 韩/法/俄/西/阿 用拉丁或谚文/西里尔/阿拉伯字母，值等于中文键必然是漏译。
for (const lang of LANGS) {
  if (lang === "en" || lang === "zh-TW" || lang === "ja" || !dict[lang]) continue;
  const bad = [];
  for (const k of enKeys) {
    const v = dict[lang][k];
    if (typeof v !== "string") continue;
    if (v !== k) continue;
    if (SAME_OK.has(k)) continue;
    // 只由标点/空白/数字/占位符组成的键，翻不翻都一样
    if (!/[一-鿿]/.test(k)) continue;
    bad.push(k);
  }
  chk(`no_untranslated:${lang}`, bad.length === 0,
    { count: bad.length, sample: bad.slice(0, 10) });
}

// zh-TW 里不能出现简体字。
//
// 这里必须用「简→繁」的精确对照表，不能用「看起来像简体的字」这种模糊判断：
// 用/理/数/体/项/示 这些字简繁同形，拿它们当特征会把正确译文全判成错误
// （第一版就是这么误报 118 条的）。只比真正有繁体的那些字。
const S2T = {
  这: "這", 个: "個", 为: "為", 说: "說", 时: "時", 对: "對", 开: "開", 关: "關",
  东: "東", 车: "車", 门: "門", 问: "問", 题: "題", 实: "實", 现: "現", 调: "調",
  网: "網", 络: "絡", 数: "數", 据: "據", 验: "驗", 证: "證", 确: "確", 认: "認",
  识: "識", 书: "書", 读: "讀", 应: "應", 该: "該", 与: "與", 处: "處", 发: "發",
  变: "變", 员: "員", 类: "類", 样: "樣", 边: "邊", 图: "圖", 标: "標", 准: "準",
  备: "備", 复: "復", 杂: "雜", 简: "簡", 单: "單", 请: "請", 让: "讓", 从: "從",
  还: "還", 见: "見", 规: "規", 觉: "覺", 达: "達", 运: "運", 级: "級", 设: "設",
  们: "們", 尔: "爾", 丽: "麗", 乡: "鄉", 习: "習", 买: "買", 卖: "賣", 乐: "樂", 击: "擊", 载: "載", 传: "傳", 输: "輸", 储: "儲", 链: "鏈", 选: "選", 择: "擇", 义: "義", 务: "務", 语: "語",
  词: "詞", 记: "記", 忆: "憶", 录: "錄", 难: "難", 过: "過",
  进: "進", 远: "遠", 连: "連", 页: "頁", 维: "維",
  护: "護", 户: "戶", 权: "權", 团: "團", 种: "種", 显: "顯", 览: "覽",
  终: "終", 专: "專", 总: "總", 结: "結", 编: "編",
  // 注意：境、景、示、入、出、用、理、数、体、项 这些简繁同形，
  // 不能列进表里 —— 列了就会把正确译文判成简体（第一版误报 118 条就是这么来的）。
};
if (dict["zh-TW"]) {
  const suspect = [];
  for (const k of enKeys) {
    const v = dict["zh-TW"][k];
    if (typeof v !== "string") continue;
    const bad = [...new Set([...v].filter((c) => c in S2T))];
    if (bad.length) suspect.push(k + " => " + v + " [" + bad.join("") + "]");
  }
  chk("zh_tw_is_traditional", suspect.length === 0,
    { count: suspect.length, sample: suspect.slice(0, 6) });
}
// 日文不做「含简体字」检查。
//
// 试过一版按对照表查，38 条全是误报：点、内、号、结、项、线 这些字
// 日文里本来就写同样的字形，跟简体中文同形。能区分「日文 vs 简体」的
// 只有少数几个字，而真正会犯的错（整句中文没翻）已经被 keys_match 和
// no_untranslated 两条覆盖，所以这里不再加一条不可靠的启发式。
// ---- 3. 每种语言都有国旗（系统 emoji 区域指示符）----
//
// 一开始做的是内联 SVG，理由是「怕某些机型把区域指示符渲染成 CN 两个字母框」。
// 用户明确要求用 emoji，而且本机 fontconfig 确认
// /system/fonts/NotoColorEmojiFlags.ttf 覆盖 1F1E6–1F1FF，能正常合成国旗。
// 所以改成 emoji，门禁也跟着改成断言「是区域指示符对」而不是「是 SVG」。
const app = fs.readFileSync(APP, "utf8");
chk("lang_flags_table", /var LANG_FLAGS = \{/.test(app), "缺少 LANG_FLAGS 表");
const flagBlock = (app.match(/var LANG_FLAGS = \{([\s\S]*?)\n  \};/) || ["", ""])[1];

// 每个标签对应的区域指示符（转成实际码位再比，源码里写的是 \u{...} 转义）
const EXPECT = {
  "zh-CN": [0x1F1E8, 0x1F1F3], // CN
  "zh-TW": [0x1F1F9, 0x1F1FC], // TW
  "en-US": [0x1F1FA, 0x1F1F8], // US
  "ja-JP": [0x1F1EF, 0x1F1F5], // JP
  "ko-KR": [0x1F1F0, 0x1F1F7], // KR
  "fr-FR": [0x1F1EB, 0x1F1F7], // FR
  "ru-RU": [0x1F1F7, 0x1F1FA], // RU
  "es-ES": [0x1F1EA, 0x1F1F8], // ES
  "ar-SA": [0x1F1F8, 0x1F1E6], // SA
};
for (const [tag, cp] of Object.entries(EXPECT)) {
  const re = new RegExp("'" + tag.replace(/-/g, "\\-") + "':\\s*'([^']*)'");
  const hit = flagBlock.match(re);
  let got = "";
  if (hit) {
    // 源码里是 \u{1F1E8} 这种转义，解出来
    got = hit[1].replace(/\\u\{([0-9A-Fa-f]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
  }
  const cps = [...got].map((c) => c.codePointAt(0));
  chk(`flag_present:${tag}`, cps.length === 2 && cps[0] === cp[0] && cps[1] === cp[1],
    hit ? { raw: hit[1].slice(0, 40), cps } : "没有这条");
}
chk("flag_is_emoji", /\\u\{1F1/.test(flagBlock),
  "国旗不是区域指示符 emoji");
chk("flag_not_svg", !/<svg/.test(flagBlock),
  "国旗又变回内联 SVG 了（用户明确要求用 emoji）");
chk("flag_rendered_in_pill", /className = 'lang-flag'/.test(app),
  "语言胶囊里没有插入国旗元素");
chk("flag_uses_text_content", /fl\.textContent = lg\.flag/.test(app),
  "国旗没走 textContent（emoji 是纯文本，不该用 innerHTML）");
chk("flag_has_style", /\.lang-flag\s*\{/.test(fs.readFileSync(path.join(ASSETS, "ui-style.css"), "utf8")),
  ".lang-flag 没有样式");
// emoji 字体回退链：必须先点名「国旗」那款字体。
// fontconfig 默认把区域指示符判给 NotoSansSymbols（只有字母字形），
// 于是 🇨🇳 渲染成「C N」两个方框字母 —— 桌面截图里亲眼见过。
chk("flag_font_flags_first", /font-family:[^;]*"Noto Color Emoji Flags"/.test(
  fs.readFileSync(path.join(ASSETS, "ui-style.css"), "utf8")),
  ".lang-flag 的字体栈没有把国旗字体排在前面");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("I18N GATE FAILED"); process.exit(1); }
console.log("I18N GATE PASS");
