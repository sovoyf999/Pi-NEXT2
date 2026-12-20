// Pi 运行时独立更新的契约门禁。
//
// 这条功能横跨四处：页面按钮（index.html）、前端逻辑（app.js）、桥（WebBridge）、
// 原生实现（PiUpdater.kt）。任何一处漏掉，用户看到的就是「点了没反应」或
// 「按钮永远转圈」—— 不崩溃、不报错，最难查。所以逐环机械点名：
//
//   1. 页面必须有四颗按钮和一个进度行
//   2. app.js 必须为每颗按钮挂 click，并且调用到对应的 bridge 方法
//   3. WebBridge 必须把这些方法挂成 @JavascriptInterface（否则页面上是 undefined）
//   4. PiUpdater 必须真的用运行时自带的 npm，且带 --install-strategy=nested /
//      --ignore-scripts（hoist 会让目录不可整体替换；install 脚本是任意代码执行）
//   5. 换目录必须是「先校验再 rename」，并且失败要能恢复旧版本
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}
function need(cond, msg) { if (!cond) problems.push(msg); }

const HTML = "pi-app/src/main/assets/index.html";
const APP = "pi-app/src/main/assets/app.js";
const BRIDGE = "pi-app/src/main/java/dev/pidesktop/WebBridge.java";
const UPDATER = "pi-app/src/main/java/dev/pidesktop/PiUpdater.kt";

const html = read(HTML);
const app = read(APP);
const bridge = read(BRIDGE);
const updater = read(UPDATER);

need(html !== "", `缺少 ${HTML}`);
need(app !== "", `缺少 ${APP}`);
need(bridge !== "", `缺少 ${BRIDGE}`);
need(updater !== "", `缺少 ${UPDATER}（Pi 运行时独立更新的原生实现）`);

// 1. 页面元素
for (const id of ["updRuntimeVer", "updRuntimeState", "updPiCheck", "updPiUpdate",
  "updPiRollback", "updPiMsg", "updPiMsgRow"]) {
  need(new RegExp(`id="${id}"`).test(html), `${HTML}: 缺少 #${id}`);
}
// 「随应用打包」不能再写死在 HTML 里 —— 那正是这次要改掉的那句话。
need(!/>随应用打包</.test(html),
  `${HTML}: 「随应用打包」是写死的状态文案，应由 refreshPiRuntime() 按实际版本渲染`);

// 2. 按钮接线
// 注意别让 [\s\S] 跨行：三颗按钮的接线是相邻行，跨行匹配会让「拆掉一颗」仍然命中
// 下一颗的 addEventListener，于是门禁永远绿。
for (const [btn, fn] of [["updPiCheck", "checkPiRuntime"],
  ["updPiUpdate", "startPiRuntimeUpdate"], ["updPiRollback", "rollbackPiRuntime"]]) {
  need(new RegExp(`\\$\\('${btn}'\\)[^\\n]{0,60}addEventListener\\('click'`).test(app),
    `${APP}: #${btn} 没有挂 click（点了没反应）`);
  need(new RegExp(`function ${fn}\\s*\\(`).test(app), `${APP}: 缺少 ${fn}()`);
}

// 3. bridge 方法：页面调用的每一个都必须是 @JavascriptInterface
const CALLED = ["piRuntimeInfo", "piRuntimeCheckAsync", "piRuntimeUpdateAsync", "piRuntimeRollbackAsync"];
for (const m of CALLED) {
  need(new RegExp(`bridge\\.${m}\\s*\\(`).test(app), `${APP}: 没有调用 bridge.${m}()`);
  need(new RegExp(`@JavascriptInterface\\s*\\n\\s*public\\s+[\\w<>\\[\\]]+\\s+${m}\\s*\\(`).test(bridge),
    `${BRIDGE}: ${m}() 没有挂 @JavascriptInterface（页面上会是 undefined）`);
}
// 回调必须由原生侧推到 window 上，否则按钮永远停在「更新中…」
for (const cb of ["piRuntimeCheckResult", "piRuntimeProgress", "piRuntimeUpdateResult"]) {
  need(new RegExp(`window\\.${cb}\\s*=`).test(app), `${APP}: 缺少 window.${cb} 回调`);
  need(new RegExp(`"window\\.${cb} && window\\.${cb}\\(`).test(bridge),
    `${BRIDGE}: 没有把结果推回 window.${cb}`);
}

// 4. 安装策略
// 断言带引号的字面量：KDoc 注释里也写着这几个参数名，只匹配裸字符串会被注释骗过。
need(/"--install-strategy=nested"/.test(updater),
  `${UPDATER}: 必须用 --install-strategy=nested —— 默认 hoist 会把依赖摊到顶层，目录无法整体替换`);
need(/"--ignore-scripts"/.test(updater),
  `${UPDATER}: 必须带 --ignore-scripts —— npm 安装脚本是任意代码执行，而我们只需要 dist`);
need(/"--prefix"/.test(updater), `${UPDATER}: 安装必须落在暂存目录（--prefix），不能直接写进 usr`);
need(/npm-cli\.js/.test(updater), `${UPDATER}: 应使用运行时自带的 npm（usr/lib/node_modules/npm）`);

// 5. 换目录的顺序：先校验版本与 cli.js，再 rename；rename 失败要恢复
const installBody = (updater.match(/fun install\([\s\S]*?\n        \}/) || [""])[0];
need(installBody !== "", `${UPDATER}: 找不到 install()`);
if (installBody) {
  const iVersion = installBody.indexOf("versionOf(staged)");
  const iCli = installBody.indexOf("dist/bundle/cli.js");
  // 任何一次把 staged 换进正式目录的动作都算：target 只是变量名，改名就绕过了。
  const iRename = installBody.indexOf("staged.renameTo(");
  need(iVersion > 0 && iCli > 0, `${UPDATER}: 安装后必须校验版本号与 cli.js 存在`);
  need(iRename > iVersion && iRename > iCli,
    `${UPDATER}: 必须先校验再 rename 换目录（现在的顺序会在坏包上直接换掉可用的版本）`);
  need(/prev\.renameTo\(target\)/.test(installBody),
    `${UPDATER}: rename 失败时必须把备份 rename 回去`);
  need(/usr-update/.test(updater), `${UPDATER}: 暂存目录应放在 usr 之外（usr-update），不要污染运行时`);
}
need(/rollback/.test(updater), `${UPDATER}: 缺少回退实现`);
need(/pi-coding-agent\.prev/.test(updater), `${UPDATER}: 回退依赖 pi-coding-agent.prev 备份位`);

// 6. 版本号必须先过白名单再拼进命令：它是从网络来的字符串，直接拼就是命令注入。
need(/VERSION_RE/.test(updater) && /matches\(version\)/.test(updater),
  `${UPDATER}: 版本号必须先用白名单正则校验（会被拼进 npm 参数）`);

// 7. ask_user 的富卡片：扩展侧写前缀、页面侧认前缀，两边必须逐字一致。
//    任何一边改了常量而另一边没改，表现就是「提问变成一行 JSON 文本」——
//    不报错、不崩溃，只是很难看。所以这里把两个字面量钉在一起。
const ASK = "pi-app/src/main/assets/pi-ask.js";
const ask = read(ASK);
need(ask !== "", `缺少 ${ASK}`);
const tagInExt = (ask.match(/export const ASK_TAG = "([^"]+)"/) || [])[1] || "";
const tagInApp = (app.match(/var ASK_TAG = '([^']+)'/) || [])[1] || "";
need(tagInExt !== "", `${ASK}: 缺少 ASK_TAG 常量（前端靠它识别富卡片）`);
need(tagInApp !== "", `${APP}: 缺少 ASK_TAG 常量`);
need(tagInExt === tagInApp,
  `ASK_TAG 两边不一致：${ASK} 是 "${tagInExt}"，${APP} 是 "${tagInApp}"（提问会退化成一行 JSON）`);

// 卡片必须由 handleExtensionUi 的 input 分支挂进对话流，而不是走底部弹窗。
need(/parseAskTitle\(/.test(app), `${APP}: 缺少 parseAskTitle()，无法识别富卡片`);
need(/renderAskCard\(/.test(app), `${APP}: 缺少 renderAskCard()`);
need(/chat\.appendChild\(cardEl\)/.test(app),
  `${APP}: 提问卡片必须 appendChild 到 #chat（对话流里），不是弹层`);
need(/askCards\[ev\.id\] = card/.test(app), `${APP}: 卡片没有登记，回收时找不到`);

// 提交/跳过/多选/自由输入：任何一条断了都是「点了没反应」。
for (const [needle, why] of [
  ["ask-submit", "缺少提交按钮"],
  ["ask-skip", "缺少「不回答」按钮"],
  ["askCardSubmit", "缺少提交处理"],
  ["askCardCancel", "缺少跳过处理"],
  ["syncAskCard", "缺少选中状态同步"],
  ["ask-free", "缺少自由输入框"],
]) {
  need(app.includes(needle) || read("pi-app/src/main/assets/app.css").includes(needle),
    `${APP}: ${why}（${needle}）`);
}
// 提交必须真的把答案发回 Pi，否则卡片会永远停在「等待中」。
need(/type: 'extension_ui_response', id: card\.id, value: JSON\.stringify\(\{ answers: answers \}\)/.test(app),
  `${APP}: 提交时没有把 answers 回填给 Pi（卡片会永远停着）`);
need(/cancelled: true/.test(app), `${APP}: 跳过时没有回 cancelled`);

// 8. 键盘弹起时卡片不能被 composer 压住。
//    这处的失败形态很具体：卡片渲染正确、按钮也在，只是被浮在上面的输入框
//    盖住了 —— 用户看到的是「按钮点不到」，控制台一片干净。
const CSS = "pi-app/src/main/assets/app.css";
const css = read(CSS);
need(css !== "", `缺少 ${CSS}`);
// 键盘打开时聊天区的下留白必须跟着 composer 的实际高度走，不能写死小数值。
{
  const kbdRule = (css.match(/body\.kbd-open\.native-shell #chatScroll\s*\{[^}]*\}/) || [""])[0];
  need(kbdRule !== "", `${CSS}: 缺少 body.kbd-open.native-shell #chatScroll 规则`);
  if (kbdRule) {
    const pad = (kbdRule.match(/padding-bottom:\s*([^;]+);/) || [])[1] || "";
    need(/--chat-pad/.test(pad),
      `${CSS}: 键盘打开时 #chatScroll 的 padding-bottom 应跟着 --chat-pad 走（当前 "${pad.trim()}"）。`
      + "写死小数值会让卡片的按钮被浮在上面的 composer 压住");
  }
}
// 跳转按钮在键盘打开时要让开卡片按钮那一行。
need(/body\.kbd-open #jumpBottom\s*\{[^}]*--chat-pad/.test(css),
  `${CSS}: 键盘打开时 #jumpBottom 没有让开（会压住卡片的「提交回答/不回答」）`);
// 聚焦卡片输入框必须主动滚进可见区，否则键盘一弹输入框就跑到屏幕外。
need(/scrollAskInputIntoView/.test(app),
  `${APP}: 缺少 scrollAskInputIntoView()，聚焦卡片输入框时不会滚到可见区`);
need(/addEventListener\('focus', function \(\) \{\s*scrollAskInputIntoView\(input\)/.test(app),
  `${APP}: 卡片输入框没有挂 focus → scrollAskInputIntoView`);

// 9. 状态行要显示中文工具名，不是原始 ask_user。
need(/tsl\.currentTool = human;/.test(app),
  `${APP}: 状态行仍在显示原始工具名或带摘要的长文案（ask_user 会显示成「正在ask_u…」）`);

// 10. 多选：模型的工具描述必须写明支持多选，否则它会告诉用户「不支持」。
//     实机上就发生过：schema 里明明有 multiple，模型只读 options 就下了结论。
need(/multi-select/i.test(ask) && /multiple:\s*true/i.test(ask),
  `${ASK}: 工具描述/指引没有明确写出多选（multiple: true），模型会说「不支持多选」`);
// 别名兼容：模型偶尔写成 multiSelect / multi。
need(/multiSelect/.test(ask) && /q\.multi === true/.test(ask),
  `${ASK}: normalizeQuestions 没有兼容 multiSelect / multi 别名`);
// 前端必须真的按 multiple 分叉：方框 vs 圆点、可累加 vs 单选。
need(/st\.selected\.push\(o\.label\)/.test(app),
  `${APP}: 多选点击没有累加（只会留一项，等于单选）`);
need(/ask-opt' \+ \(q\.multiple \? ' multi' : ''\)/.test(app),
  `${APP}: 多选没有加 .multi 类（方框样式出不来）`);
need(/已选 ' \+ n \+ ' 项/.test(app),
  `${APP}: 多选没有「已选 N 项」计数，用户点了几项看不出来`);

// 11. 回答完之后要往下跳：卡片收尾后高度会变，不滚就会停在半截。
need(/followBottom = true;\s*\n\s*scrollHeightSeen = 0;\s*\n\s*setTimeout\(function \(\) \{ scrollBottom\(true\); \}, 30\)/.test(app),
  `${APP}: settleAskCard 没有在回答后滚到底（用户得自己往下滑）`);

// 12. 键盘弹起时不能把卡片顶飞。
//     实机上发生过两次：键盘一弹，整张卡片滚出屏幕，只剩按钮。
//     两个来源：(a) 按「可视高度 × 比例」摆输入框，算出的位置在屏幕外；
//     (b) syncNativeDock 无条件 scrollBottom，把卡片自己摆好的位置又拉回底部。
need(/ae\.closest\('\.ask-card'\)/.test(app),
  `${APP}: 键盘弹起时无条件滚到底会把提问卡片顶飞（activeElement 在卡片里时应跳过）`);
// 可见区必须按卡片整体判断，不能只盯输入框 —— 只盯输入框会把题干和选项顶出去。
need(/input\.closest\([^)]*\.ask-card/.test(app),
  `${APP}: scrollAskInputIntoView 只盯着输入框，没按整张卡片判断可见性`);
need(/card\.scrollHeight > card\.clientHeight/.test(app),
  `${APP}: 没有「卡片内部滚动」的分支（卡片一高就顶飞）`);
// 卡片只在自己内部滚，绝不滚聊天区 —— 滚聊天区会把卡片顶部裁掉。
// 实测过：滚 36px，卡片顶部就被裁 12px，看起来像「起飞」。
need(/card\.scrollTop = Math\.max\(0, target\)/.test(app),
  `${APP}: 没有滚卡片内部`);
{
  // scrollAskInputIntoView 里不允许出现 chatScroll.scrollTop += 之类的写操作。
  const fn = (app.match(/function scrollAskInputIntoView\([\s\S]*?\n  \}/) || [""])[0];
  need(fn !== "", `${APP}: 找不到 scrollAskInputIntoView()`);
  need(!/chatScroll\.scrollTop\s*[+\-]?=/.test(fn),
    `${APP}: scrollAskInputIntoView 仍在改聊天区滚动位置（会把卡片顶部裁掉）`);
}

// 13. 状态行必须是一行。
//     实机上「等待模型响应」被压成「等待模型响…」，chip 被压成「思…」；
//     后来改成允许折两行，结果输入框被顶高一整行、chip 被挤到第二行 ——
//     两头都不对。正解是：状态文字固定单行省略，文案本身压到 5 个字以内，
//     chip 一律不收缩。
{
  const st = (css.match(/#statusText\s*\{[^}]*\}/) || [""])[0];
  need(/white-space:\s*nowrap/.test(st),
    `${CSS}: #statusText 不是单行（折行会把输入框顶高一整行）`);
  need(/text-overflow:\s*ellipsis/.test(st),
    `${CSS}: #statusText 没有 ellipsis，超出部分会被硬裁`);
  need(!/-webkit-line-clamp/.test(st),
    `${CSS}: #statusText 又变回多行 clamp 了（状态行只允许一行）`);
  const chipRule = (css.match(/#statusLine > #thinkChip,[\s\S]{0,120}?\{[^}]*\}/) || [""])[0];
  need(/flex:\s*0 0 auto/.test(chipRule),
    `${CSS}: 状态行 chip 允许收缩会被压成「思…」，应固定为 flex: 0 0 auto`);
}
// 状态文案一律 ≤5 字：单行放不下时省略的是秒数，不是语义。
// 只查字面量调用；拼出来的（秒数前缀、排队条数）另有约束。
{
  const long = [];
  const re = /setStatus\('(?:busy|live|err)',\s*'([^']*)'\)/g;
  let m;
  while ((m = re.exec(app))) {
    const n = [...m[1]].length;
    if (n > 5) long.push(`${m[1]}(${n})`);
  }
  need(long.length === 0, `${APP}: 状态文案超过 5 个字：${long.join("、")}（单行放不下）`);
  // 计时器那条：秒数 + 标签，标签必须是短词而不是整句。
  // 只查字符串字面量 —— 注释里提到这个旧文案是说明历史，不算违规。
  need(!/['"][^'"\n]*等待模型响应/.test(app),
    `${APP}: 还在用「等待模型响应」这种整句当状态（应压成「等模型」这类短标签）`);
}
// 原生 boot 的长句子要收敛，否则照样顶宽。
need(/function shortStatus\(/.test(app), `${APP}: 缺少 shortStatus()，原生 boot 文案会原样进状态行`);
need(/statusText\.textContent = shortStatus\(text\)/.test(app),
  `${APP}: setStatus 没有走 shortStatus() 收敛文案`);
// chip 文案要短：长文案（「思考强度: 最大」）在窄屏上放不下。
need(/'思考 ' \+ label/.test(app),
  `${APP}: thinkChip 仍用长文案，窄屏上会把状态文字挤掉`);
need(/'确认 ' \+ \(on \? '开' : '关'\)/.test(app),
  `${APP}: accessChip 仍用长文案`);
// 从 chip 文案反推状态太脆（文案一改就错），要直接读设置值。
need(!/var txt = \$\('accessChip'\)\.textContent/.test(app),
  `${APP}: accessChip 的点击仍在从文案反推状态，文案一改就会点反`);

// 14. 更新面板的说明文字不能被全局样式藏掉。
//     实机上「版本号 / 下载位置 / 关于更新」三行全是空的，看着像没做完。
//     根因是一条 `.mi-row-main small { display: none }`，设置页靠 !important
//     单独救回来了，更新面板不在那个容器里，于是整片说明消失。
need(!/\.mi-row-main small\s*\{\s*display:\s*none/.test(css),
  `${CSS}: 存在 .mi-row-main small { display: none } —— 会把更新面板的版本号/下载位置/关于更新全部藏掉`);
for (const id of ["updAppVer", "updRuntimeVer"]) {
  need(new RegExp(`id="${id}"`).test(html), `${HTML}: 缺少 #${id}`);
}
// 这两行只有 small 有内容，small 一藏就是空行。
need(/<small id="updAppVer">/.test(html), `${HTML}: #updAppVer 必须挂在 <small> 上（渲染版本号）`);

// 15. 更新面板两排按钮必须同一种对齐方式，否则看起来一高一低。
{
  const rowA = (css.match(/#updRuntimeRow\s*\{[^}]*\}/) || [""])[0];
  need(/justify-content:\s*flex-end/.test(rowA),
    `${CSS}: #updRuntimeRow 与下面那排按钮对齐方式不一致（应同为 flex-end）`);
}

// 16. 下载必须有进度。
need(/window\.piRuntimePercent/.test(app), `${APP}: 缺少 window.piRuntimePercent 回调`);
need(/function piUpdBar\(/.test(app), `${APP}: 缺少进度条渲染 piUpdBar()`);
need(/id="updPiBarFill"/.test(html) && /id="updPiBarPct"/.test(html),
  `${HTML}: 缺少下载进度条元素（#updPiBarFill / #updPiBarPct）`);
need(/piUpdBar\(-1\)/.test(app), `${APP}: 开始更新时没有先把不确定进度条转起来`);
need(/piUpdBar\(null\)/.test(app), `${APP}: 更新结束后没有收起进度条`);
need(/onPercent/.test(read("pi-app/src/main/java/dev/pidesktop/PiUpdater.kt")),
  "PiUpdater.kt: 缺少 onPercent 进度回调（只有文字没有百分比）");

// 17. 「更新 Pi」按钮不能一直藏着。
//     之前只有查到新版本才显示，用户看到一排只剩「检查 Pi 新版本」，
//     根本不知道这里能更新。
need(!/ub\.classList\.toggle\('hidden', !hasNew/.test(app),
  `${APP}: 「更新 Pi」按钮仍在新版本未知时隐藏（用户看不出这里能更新）`);

// 18. 卡片自己滚，而不是把整张卡片推出屏幕。
//     实机上「点输入框卡片起飞」修了两轮才干净：第一轮改滚动函数、第二轮
//     才发现 syncNativeDock 也在抢。第三轮的正解是让卡片内部滚动。
{
  const card = (css.match(/\.msg\.bot\.ask-card\s*\{[^}]*\}/) || [""])[0];
  need(/overflow-y:\s*auto/.test(card),
    `${CSS}: .ask-card 没有内部滚动 —— 卡片比可见区高时只能把题干顶飞`);
  need(/max-height:/.test(card), `${CSS}: .ask-card 缺少 max-height`);
  need(/body\.kbd-open \.msg\.bot\.ask-card\s*\{[^}]*max-height/.test(css),
    `${CSS}: 键盘弹起时没有压卡片高度上限`);
  // 滚动的目标必须是卡片内部，不是聊天区。
  need(/card\.scrollTop = Math\.max\(0, target\)/.test(app),
    `${APP}: scrollAskInputIntoView 没有滚卡片内部（滚聊天区必然顶飞）`);
}

// 19. 状态行只放工具短标签，不带参数摘要。
//     实机上「正在向你提问 · 超时测试：这一轮我不给任何选项…」连「提问」都显示不完。
//     摘要要单独存进 currentToolDetail 给工具卡片用。
need(/tsl\.currentTool = human;/.test(app),
  `${APP}: 状态行仍把参数摘要拼进工具名，窄屏上必然被省略`);
need(/tsl\.currentToolDetail = sm/.test(app),
  `${APP}: 摘要没有单独存起来（应放 currentToolDetail，供工具卡片用）`);
// toolLabel 的每个返回值都必须是 ≤5 字的短标签（单行状态行才放得下）。
{
  const fn = (app.match(/function toolLabel\(name\)\s*\{[\s\S]*?\n  \}/) || [""])[0];
  need(fn !== "", `${APP}: 找不到 toolLabel()`);
  const long = [];
  const re = /return '([^']+)';/g;
  let m;
  while ((m = re.exec(fn))) {
    const n = [...m[1]].length;
    if (n > 5) long.push(`${m[1]}(${n})`);
  }
  need(long.length === 0, `${APP}: toolLabel 返回超过 5 个字的标签：${long.join("、")}`);
}

// 20. 计时器要跨重进/切会话保留。
//     实机上退后台再回来，秒数从 0 重数。起点必须存在 slot 上，不是局部变量。
need(/slWait\.turnStartedAt = Date\.now\(\)/.test(app),
  `${APP}: 计时起点没有存到 slot 上（重进就归零）`);
need(/function startTurnTicker\(/.test(app), `${APP}: 缺少 startTurnTicker()`);
need(/rs\.turnStartedAt/.test(app),
  `${APP}: piOnResume 没有按 turnStartedAt 重算秒数（后台回来会停在旧数字）`);

// 21. 待办清单、计划模式与工作纪律：照 Claude Code 搬过来的工作流。
for (const f of ["pi-todo.js", "pi-plan.js", "pi-discipline.js", "pi-governance.js"]) {
  need(read(`pi-app/src/main/assets/${f}`) !== "", `缺少 pi-app/src/main/assets/${f}`);
}
{
  // PiService.kt 在自测 fixture 里是桩文件（没有真实挂载代码），
  // 所以这组只在仓库里有完整实现时才检查 —— 否则自测会因为桩文件假红。
  const svc = read("pi-app/src/main/java/dev/pidesktop/PiService.kt");
  if (/class PiService\s*:\s*Service\(\)/.test(svc)) {
    for (const f of ["pi-todo.js", "pi-plan.js", "pi-discipline.js", "pi-governance.js"]) {
      // 用字符串包含而不是拼正则：文件名是常量，拼正则既要转义又容易被
      // CodeQL 判成 incomplete-sanitization，纯属给自己找麻烦。
      need(svc.includes(`extensionAsset("${f}"`), `PiService.kt: ${f} 没有挂载点`);
    }
    for (const cmd of ["tuiCmd", "rpcCmd"]) {
      const has = svc.split(cmd + ".add(\"--extension\")").length - 1;
      // permission + memory + ask + todo + plan + discipline + governance = 7 处挂载
      need(has >= 7, `PiService.kt: ${cmd} 只挂了 ${has} 个扩展，应为 7 个`);
    }
    // 内置 grep/find/ls 必须通过 --tools +name 追加，模型才不用在 bash 里拼命令。
    need(svc.includes("+grep,+find,+ls"),
      "PiService.kt: 没有用 --tools +grep,+find,+ls 启用内置的 grep/find/ls 工具");
  }
}

// 22. 发图不能只剩一句「图片被省略」。
//     旧接口写 models.json 时没写 input:["image"]，Pi 会把整张图降级成占位文字；
//     兼容迁移必须补上 input，发送侧还得给模型留一条能读懂的文字说明。
need(/m\["input"\] = input/.test(read("pi-app/src/main/java/dev/pidesktop/MainActivity.kt")),
  "MainActivity.kt: 旧接口模型没有补 input:[text,image]，Pi 会把图片降级成占位文字");
need(/如果看不到图片也不要说图片被省略/.test(app),
  `${APP}: 图片消息没有附带文字说明，模型只会看到「image omitted」占位`);
need(/out\.images\.push\(\{ type: 'image', data: imgData/.test(app),
  `${APP}: 图片没有作为 inline image 送进 prompt`);

// 23. 抽屉里「正在跑」和「当前选中」必须能分开看。
need(/className = 'dw-item-state'/.test(app), `${APP}: 会话行缺少运行中状态标记`);
need(/\.dw-item-state\s*\{/.test(css), `${CSS}: .dw-item-state 没有样式`);
need(/\.dw-item\.on::before/.test(css), `${CSS}: 当前会话缺少左侧强调色竖条（选中态不明显）`);
need(/row\.classList\.toggle\('on', isOn\)/.test(app),
  `${APP}: 切槽后抽屉的选中态没有跟着更新（勾会留在旧会话上）`);
need(/syncDrawerRunningMarks\(\); \}\s*catch \(e\) \{\}\s*\n\s*\/\/ A slot that has never been opened/.test(app),
  `${APP}: switchSlot() 没有更新抽屉选中态`);

// 24. 轮盘的 HEX/透明度必须插进弹层，不能被设置页里那个 .ms-picker 抢走。
{
  const wheel = read("pi-app/src/main/assets/accent-wheel.js");
  need(wheel !== "", "缺少 pi-app/src/main/assets/accent-wheel.js");
  // 只看 ensureFields 自己的函数体：别处（例如监听弹层的那段）也有同名查找，
  // 全局匹配会让这条检查形同虚设。
  const efAt = wheel.indexOf("function ensureFields");
  const efBody = efAt >= 0 ? wheel.slice(efAt, wheel.indexOf("\n  }", efAt)) : "";
  need(/getElementById\('accentWheelSheet'\)/.test(efBody),
    "accent-wheel.js: ensureFields 没有限定在 #accentWheelSheet 内查找 —— 会把 HEX/透明度插到设置页里");
}

if (problems.length) {
  console.error("PI RUNTIME UPDATE: FAIL");
  for (const p of problems) console.error("  x " + p);
  process.exit(1);
}
console.log("PI RUNTIME UPDATE: PASS（页面/前端/桥/原生四环齐全，安装策略与回退路径正确）");
