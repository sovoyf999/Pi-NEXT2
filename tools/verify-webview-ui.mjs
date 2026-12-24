// WebView 前端的行为回归网。
//
// 为什么要有这个：仓库原有 5 个门禁全是静态文本检查（行数对不对、bridge 名对得上、
// 不写死版本号……），没有一条会真正跑 app.js。11954 行的前端改一行，CI 只验
// `node --check` 的语法，跑不通也照样绿。
//
// 做法：把 assets 复制到临时目录 → 从 WebBridge.java 的 @JavascriptInterface
// 自动生成假 bridge（不手写，Java 加了新方法这里自动跟上）→ 注入探针 → 用
// headless chromium 跑页面 → 断言「没有未捕获错误」且「关键 UI 真的渲染出来」。
//
// 两个刻意的选择：
//  1. 不开 --allow-file-access-from-files。Android WebView 里
//     setAllowFileAccessFromFileURLs 默认 false，开了这个 flag 会让 ES module
//     在 harness 里跑通、在真机上炸——正好骗过我们最关心的迁移方向。
//  2. 断言「渲染出 N 个元素」而不只是「没报错」。只断言没报错的话，脚本静默
//     提前 return 也能过。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const JAVA_DIR = path.join(root, "pi-app/src/main/java/dev/pidesktop");
function javaSource() {
  // Bridge 契约的权威来源是顶层 WebBridge；没有它时回退到 MainActivity.Bridge。
  for (const name of ["WebBridge", "MainActivity"]) {
    for (const ext of ["kt", "java"]) {
      const file = path.join(JAVA_DIR, name + "." + ext);
      if (fs.existsSync(file)) return file;
    }
  }
  return path.join(JAVA_DIR, "MainActivity.kt");
}
const JAVA = javaSource();

// 页面加载后必须存在的东西。少一个就是「打开是白屏 / 点了没反应」。
// 用 id 而不是 class：id 是 index.html 里的契约，改名的成本高于 class。
const REQUIRED_IDS = [
  "chat",            // 消息区
  "input",           // 输入框
  "sendBtn",         // 发送键
  "settingsSheet",   // 设置页
  "miuixSettingsRoot", // Vue 设置页挂载点
  "filesPage",       // 文件页
];

// 全局回调：Java 侧 evaluateJavascript 会直接调这些名字，缺一个就是桥断一半。
// 只断言「存在」不断言「是函数」—— piSettingsBridge 是对象（app.js:7828），
// 要求 typeof === 'function' 会把它误报成缺失。
const REQUIRED_GLOBALS = [
  "piBack", "piFocus", "piNativeTab", "piOnResume",
  "piSystemThemeChanged", "piDockMetrics", "piSettingsBridge",
];

// 已知且可接受的错误。加一条必须写清楚为什么不算回归。
const ALLOWED_ERRORS = [
  {
    match: /Uncaught EvalError:.*unsafe-eval/i,
    why: "miuix-settings.js 里的 Vue 运行时编译器走 new Function，被 index.html 的 CSP"
      + "（script-src 无 unsafe-eval）挡掉。这是既存事实，且该 bundle 没有源码、改不了；"
      + "要修得先把设置页从 Vue bundle 换掉。单独由 knownIssues 报告，不算回归。",
  },
];

function fail(msg) {
  console.error("WEBVIEW UI: FAIL");
  console.error("  x " + msg);
  process.exit(1);
}

function read(p) {
  try { return fs.readFileSync(p, "utf8"); } catch (e) { return ""; }
}

// ---- 1. 从 Java 源码抽出桥方法，生成假 bridge ----
function bridgeNames() {
  const src = read(JAVA);
  if (!src) fail(`读不到 ${path.relative(root, JAVA)}`);
  const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+[\w<>[\].]+\s+(\w+)\s*\(/g;
  const names = new Set();
  let m;
  while ((m = re.exec(src)) !== null) names.add(m[1]);
  if (names.size === 0) fail("Bridge 契约文件里一个 @JavascriptInterface 都没找到");
  return [...names].sort();
}

// 假 bridge 的返回值要能让页面继续往下跑：JSON 类给 '{}'，布尔类给 false。
// 给错类型会让页面在 boot 阶段就 throw，那不是我们要测的东西。
function probeSource(names) {
  return `/* 自动生成的假 bridge —— 由 tools/verify-webview-ui.mjs 从 WebBridge.java 抽出 */
(function () {
  var NAMES = ${JSON.stringify(names)};
  var calls = [];
  // dockVisible 的实参单独记下来：用量是底栏 tab 页，打开它时底栏不能被 hide。
  var dockVisibleArgs = [];
  window.__bridgeCalls = calls;
  var fake = {};
  NAMES.forEach(function (n) {
    fake[n] = function () {
      calls.push(n);
      if (n === 'dockVisible') dockVisibleArgs.push(arguments[0]);
      if (/^(get|list|read|load|fetch|check|appInfo|export|dump)/.test(n)) return '{}';
      if (/^(is|has|can)/.test(n)) return false;
      return null;
    };
  });
  window.AndroidBridge = fake;

  // 探针：等页面稳定后把关键状态写进 DOM，--dump-dom 才拿得到。
  // 不用 console.log 是因为 chromium 的 console 输出在 stderr 里混着浏览器自己的噪音。
  function report() {
    var out = {
      bridgeCalls: calls.length,
      globals: {},
      missingIds: [],
      layout: {},
    };
    ${JSON.stringify(REQUIRED_GLOBALS)}.forEach(function (k) {
      out.globals[k] = typeof window[k];
    });
    ${JSON.stringify(REQUIRED_IDS)}.forEach(function (id) {
      if (!document.getElementById(id)) out.missingIds.push(id);
    });
    out.layout = measureLayout();

    // 底栏 4 个 tab 的切换流程。用量是全屏 tab 页，不是临时弹出层：
    // 打开它时底栏必须保持可见，否则用户困在用量页里切不了 tab，看起来就是整个 App 卡死。
    var flow = {};
    out.flow = flow;
    function tabState() {
      var on = document.querySelector('#dock .dock-item.on');
      return {
        dock: on ? on.getAttribute('data-dock') : '',
        usage: !document.getElementById('usagePage').classList.contains('hidden'),
        settings: !document.getElementById('settingsSheet').classList.contains('hidden'),
      };
    }
    function finish() {
      var d = document.createElement('div');
      d.id = 'PROBE_RESULT';
      d.textContent = JSON.stringify(out);
      document.body.appendChild(d);
    }
    if (!window.piNativeTab || !document.getElementById('usagePage')) { finish(); return; }
    window.piNativeTab(1);
    // syncNativeDock 走 MutationObserver + 40ms 防抖，等一拍再看底栏有没有被 hide。
    setTimeout(function () {
      flow.usageOpen = tabState();
      flow.dockVisibleAfterUsage = dockVisibleArgs.length ? dockVisibleArgs[dockVisibleArgs.length - 1] : null;
      window.piNativeTab(3);
      flow.usageToSettings = tabState();
      window.piNativeTab(1);
      setTimeout(function () {
        var ub = document.getElementById('usageBack');
        if (ub) ub.click();
        setTimeout(function () {
          flow.afterBack = tabState();
          // 设置页点「当前模型」开模型面板再关掉：底栏不能还停在「设置」。
          window.piNativeTab(3);
          var mr = document.getElementById('setModelRow');
          if (mr) mr.click();
          var onNow = document.querySelector('#dock .dock-item.on');
          flow.modelOpen = {
            dock: onNow ? onNow.getAttribute('data-dock') : '',
            model: !document.getElementById('modelSheet').classList.contains('hidden'),
            settings: !document.getElementById('settingsSheet').classList.contains('hidden'),
          };
          var sc = document.getElementById('sheetClose');
          if (sc) sc.click();
          setTimeout(function () {
            flow.afterModelSheet = tabState();
            flow.afterModelSheet.model = !document.getElementById('modelSheet').classList.contains('hidden');
            // 中断卡片必须真的出现，而且不能被展开的任务清单推到屏外。
            // 这里用真实 RPC 事件路径，而不是手工往 DOM 塞卡片。
            function b64(s) {
              var u = new TextEncoder().encode(s), bin = '';
              for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
              return btoa(bin);
            }
            function ev(o) {
              try { window.piSlotRpc(0, b64(JSON.stringify(o))); } catch (e) { }
            }
            var chat = document.getElementById('chat');
            var probeTodo = document.createElement('div');
            probeTodo.className = 'tool-group todo-card open';
            probeTodo.innerHTML = '<div class="tool-group-body"><div class="todo-list">' +
              '<div class="todo-item doing">运行命令</div></div></div>';
            if (chat) chat.appendChild(probeTodo);
            ev({ type: 'agent_start' });
            ev({ type: 'agent_settled', aborted: true });
            setTimeout(function () {
              var card = document.getElementById('interruptCard');
              var host = card ? card.parentNode : (chat || document.getElementById('chat'));
              out.interrupt = {
                exists: !!card,
                first: !!(card && host && host.firstElementChild === card),
                text: card ? String(card.textContent || '') : '',
                children: host ? Array.prototype.slice.call(host.children, 0, 4).map(function (c) {
                  return c.id || c.className;
                }) : [],
              };
              if (probeTodo && probeTodo.parentNode) probeTodo.parentNode.removeChild(probeTodo);
              // todo_write 全完成后不许再有分组转圈：流式 toolcall_start 参数为空时
              // 曾误建一张「Write · 运行中」普通卡，updateToolCard 又直接跳过 todo_write，
              // 蓝圈永远停不下来（用户截图「Write 全部完成」）。
              var todoArgs = { todos: [{ content: '查看工作目录', status: 'completed' }] };
              var todoRes = { content: [{ type: 'text', text: 'ok' }], details: { todos: todoArgs.todos } };
              ev({ type: 'agent_start' });
              ev({ type: 'message_start', message: { role: 'assistant', content: [] } });
              ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, partial: { content: [{ id: 'todo-probe', name: 'todo_write', arguments: {} }] } } });
              ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'toolcall_end', contentIndex: 0, toolCall: { type: 'toolCall', id: 'todo-probe', name: 'todo_write', arguments: todoArgs } } });
              ev({ type: 'tool_execution_start', toolCallId: 'todo-probe', toolName: 'todo_write', args: todoArgs });
              ev({ type: 'tool_execution_end', toolCallId: 'todo-probe', toolName: 'todo_write', args: todoArgs, result: todoRes, isError: false });
              ev({ type: 'agent_settled', aborted: false });
              setTimeout(function () {
                var doneText = '';
                Array.prototype.forEach.call(chat.querySelectorAll('.todo-card'), function (tc) {
                  if (/全部完成/.test(String(tc.textContent || ''))) doneText = String(tc.textContent || '');
                });
                out.todoSpin = {
                  runningGroups: chat.querySelectorAll('.tool-group.running').length,
                  strayToolCards: chat.querySelectorAll('.tool').length,
                  todoText: doneText,
                };
                // 会话结束对账：agent_start 后服务端 get_state 明确说没在跑，
                // 必须撤掉停止按钮和「干活中」，不能一直显示运行中。
                ev({ type: 'agent_start' });
                var sb = document.getElementById('stopBtn');
                var hadStop = !!(sb && !sb.classList.contains('hidden'));
                ev({ type: 'response', id: null, command: 'get_state', success: true, data: { isStreaming: false } });
                // 状态文字必须立刻取：boot 的 gateCheck 每 500ms 会把状态改成
                // 「展开运行时」（假 bridge 的 runtimeReady 恒为 false）。放进延迟
                // 回调里读会跟这个定时器抢跑，偶尔读到被覆盖的值造成假失败。
                var stNow = document.getElementById('statusText');
                var recNow = {
                  hadStop: hadStop,
                  stopHiddenAfter: !!(sb && sb.classList.contains('hidden')),
                  status: stNow ? String(stNow.textContent || '') : '',
                };
                setTimeout(function () {
                  out.reconcile = recNow;
                  // 组件库安装队列：连点两次「全部安装」不能把同一个包排两遍；
                  // 进度文案不能重复；全部装完后不能残留进度条。
                  var reg = {};
                  var tcalls = [];
                  var pkgs = [
                    { id: 'ta', name: 'TA', desc: '', cat: 'cli', group: 'optional', version: '1', url: 'https://x/a', sha256: 'a'.repeat(64), size: 1000, requires: [] },
                    { id: 'tb', name: 'TB', desc: '', cat: 'cli', group: 'optional', version: '1', url: 'https://x/b', sha256: 'a'.repeat(64), size: 2000, requires: [] },
                  ];
                  try {
                    window.AndroidBridge.runtimeReady = function () { return true; };
                    window.AndroidBridge.termuxList = function () {
                      return JSON.stringify({ ok: true, aliasOk: true, packages: pkgs, installed: reg });
                    };
                    window.AndroidBridge.termuxPrefetch = function (ids) { tcalls.push('prefetch:' + ids); };
                    window.AndroidBridge.termuxInstall = function (id) { tcalls.push('install:' + id); };
                    window.AndroidBridge.termuxEndBatch = function () { tcalls.push('end'); };
                    window.piConfirmDialog = function () { return Promise.resolve(true); };
                  } catch (e) {}
                  window.piOpenComponents(false);
                  var cbtn = document.querySelector('#compSheet .cl-primary-chip');
                  if (!cbtn) { out.compPanel = { error: 'no_all_button' }; finish(); return; }
                  cbtn.click();
                  cbtn.click();
                  setTimeout(function () {
                    var pt0 = document.querySelector('#compSheet [data-progress-text]');
                    window.piTermuxProgress({ id: 'ta', phase: 'merge', done: 0, total: 0, message: '合并到运行时' });
                    setTimeout(function () {
                      var pt1 = document.querySelector('#compSheet [data-progress-text]');
                      var txt1 = pt1 ? String(pt1.textContent || '') : '';
                      reg.ta = { version: '1' };
                      window.piTermuxResult({ id: 'ta', ok: true, phase: 'done', message: 'TA 已安装' });
                      setTimeout(function () {
                        reg.tb = { version: '1' };
                        window.piTermuxResult({ id: 'tb', ok: true, phase: 'done', message: 'TB 已安装' });
                        setTimeout(function () {
                          var ov = document.querySelector('#compSheet .cl-ov');
                          out.compPanel = {
                            calls: tcalls.slice(),
                            progressText: txt1,
                            progressLeft: document.querySelectorAll('#compSheet [data-progress-for]').length,
                            allDone: !!(ov && /全部已安装/.test(String(ov.textContent || ''))),
                          };
                          try { window.piCloseComponents(); } catch (e) {}
                          finish();
                        }, 160);
                      }, 120);
                    }, 50);
                  }, 120);
                }, 120);
              }, 260);
            }, 260);
          }, 350);
        }, 80);
      }, 80);
    }, 140);
  }

  // 布局实测：有些 bug 只有真排版才暴露，静态正则查不到。
  //   statusLineH  状态行高度。多一行就说明状态文字折行了（输入框会被顶高）。
  //   tgMainH      工作记录标题栏里「标题 + 当前动作」那块的高度。column 布局是两行。
  function measureLayout() {
    var r = {};
    try {
      var cse = document.getElementById('compSheet');
      if (cse) {
        var ccs = getComputedStyle(cse);
        r.compRadius = parseFloat(ccs.borderTopLeftRadius) || 0;
        r.compWillChange = ccs.willChange || '';
      }
      // PR4：玻璃开关必须真的有区别。旧版在 ui-style.css 中段把顶栏的
      // backdrop-filter 写死成 none !important，开玻璃和关玻璃一模一样，
      // 静态正则查不出来 —— 必须在真实页面里量计算值。
      var tb = document.getElementById('topbar');
      r.topbarBlur = tb ? (getComputedStyle(tb).backdropFilter || 'none') : '';
      r.easeOut = (getComputedStyle(document.documentElement).getPropertyValue('--ease-out') || '').trim();
      r.durFast = (getComputedStyle(document.documentElement).getPropertyValue('--dur-fast') || '').trim();
      var aw = document.createElement('div');
      aw.className = 'msg-actions';
      aw.style.cssText = 'position:absolute;left:-9999px;top:0;width:260px';
      for (var ai = 0; ai < 4; ai++) {
        var ab = document.createElement('button');
        ab.className = 'msg-act';
        ab.innerHTML = '<svg class="icon"></svg>';
        aw.appendChild(ab);
      }
      var pill = document.createElement('button');
      pill.className = 'msg-act has-label';
      pill.innerHTML = '<svg class="icon"></svg><span>产出文件</span>';
      aw.appendChild(pill);
      document.body.appendChild(aw);
      var r0 = aw.querySelector('.msg-act').getBoundingClientRect();
      var r1 = pill.getBoundingClientRect();
      var ri = pill.querySelector('.icon').getBoundingClientRect();
      r.msgActSquare = Math.abs(r0.width - r0.height) < 1.5 && Math.abs(r0.width - 40) < 1.5;
      r.msgActW = Math.round(r0.width); r.msgActH = Math.round(r0.height);
      r.msgPillIcon = Math.round(ri.width);
      aw.parentNode.removeChild(aw);
    } catch (e) {}
    var line = document.getElementById('statusLine');
    var txt = document.getElementById('statusText');
    if (line && txt) {
      // 判据一：计算样式。与字体无关，CI runner 上没有中文字体也照样成立。
      var cs = window.getComputedStyle(txt);
      r.statusWhiteSpace = cs.whiteSpace;
      r.statusTextOverflow = cs.textOverflow;

      // 判据二：真排版高度。塞一句远超宽度的文案再看行高。
      // 文案用 Latin 'W' 而不是中文：runner 上没有 CJK 字体时，中文可能被渲染成
      // 零宽字形，撑不满一行，负例就永远不会红（CI 上真的踩到了这个坑）。
      var keep = txt.textContent;
      txt.textContent = '等模型';
      var one = line.getBoundingClientRect().height;
      var longText = '';
      while (longText.length < 400) longText += 'W';
      txt.textContent = longText;
      var long = line.getBoundingClientRect().height;
      txt.textContent = keep;
      r.statusLineH = Math.round(one * 100) / 100;
      r.statusLineLongH = Math.round(long * 100) / 100;
      r.statusLineWidth = Math.round(line.getBoundingClientRect().width);
    }

    // 合并的工作记录折叠组：连续同类工具必须共用一个框，不能碎成
    // 一条一条的小卡片。同时核对清单卡片把「待办 2/3」替代了。
    var wrap2 = document.getElementById('chat') || document.body;
    var probeHost = document.createElement('div');
    probeHost.className = 'msg bot';
    probeHost.id = '__probe_workgroup';
    probeHost.innerHTML =
      '<div class="body">' +
        '<div class="tool-group">' +
          '<div class="tg-main"><b class="tg-title">工作记录</b><small class="tg-now">运行命令 · pwd · 查看文件</small></span>' +
          '<span class="tg-count">2 步</span>' +
          '<span class="tg-flag hidden">有失败</span>' +
        '</div>' +
        '<div class="tool-group-body">' +
          '<details class="tool"><summary><span class="tool-name">运行命令 · pwd</span><span class="tool-state">完成</span></summary><div class="tool-body"></div></details>' +
          '<details class="tool"><summary><span class="tool-name">读取文件 · pi-todo.js</span><span class="tool-state">完成</span></summary><div class="tool-body"></div></details>' +
        '</div>' +
      '</div>' +
      '<div class="tool-group todo-card open">' +
        '<div class="tg-main"><b class="tg-title">任务清单</b><small class="tg-now">剩余 2 条</small></span>' +
        '<span class="tg-count">2/4</span>' +
        '</div>' +
        '<div class="tool-group-body"><div class="todo-list">' +
          '<div class="todo-item doing"><span>●</span><span>跑测试</span></div>' +
          '<div class="todo-item pending"><span>○</span><span>写文档</span></div>' +
        '</div></div>' +
      '</div>' +
      '<span id="extStatus" class="hidden"></div>' +
      '</div>';
    wrap2.appendChild(probeHost);
    var tg = probeHost.querySelector('.tool-group');
    r.toolGroupMerged = tg ? tg.querySelectorAll('.tool-group-body .tool').length === 2 : false;
    r.tgHasNowText = !!tg && String(tg.querySelector('.tg-now')?.textContent || '').trim().length > 0;
    var todo = probeHost.querySelector('.todo-card');
    r.todoCardItems = todo ? todo.querySelectorAll('.todo-item').length === 2 : false;
    r.noLegacyTodoLine = probeHost.textContent.indexOf('待办 2/3') < 0;
    r.extStatusHidden = document.getElementById('extStatus') ? document.getElementById('extStatus').classList.contains('hidden') : false;
    r.todoOpen = todo ? !!todo.classList.contains('open') : false;
    // tg-main 必须是 row 布局，否则标题与当前动作会折成两行（用户：想压成一行）。
    var tgMain = probeHost.querySelector('.tg-main');
    r.tgMainRow = tgMain ? window.getComputedStyle(tgMain).flexDirection === 'row' : false;
    wrap2.removeChild(probeHost);
    // 工作记录标题栏：临时插一个，量完就拆。
    var host = document.createElement('div');
    host.className = 'tool-group';
    host.innerHTML = '<div class="tg-head">' +
      '<span class="tg-ico"></span>' +
      '<span class="tg-main"><b class="tg-title">工作记录</b><small class="tg-now">向你提问 · 请选择一个选项</small></span>' +
      '<span class="tg-count">1 步</span></div>';
    var wrap = document.getElementById('chat') || document.body;
    wrap.appendChild(host);
    var main = host.querySelector('.tg-main');
    var title = host.querySelector('.tg-title');
    var now = host.querySelector('.tg-now');
    if (main && title && now) {
      r.tgMainH = Math.round(main.getBoundingClientRect().height * 100) / 100;
      // 同一行时两者顶边几乎齐平；两行时 now 会掉到 title 下面。
      r.tgOffsetY = Math.round((now.getBoundingClientRect().top - title.getBoundingClientRect().top) * 100) / 100;
    }
    wrap.removeChild(host);

    // 提问卡片：造一张比可见区还高的，量它的上限和滚动链。
    //
    // 实机上「选项一多就上下滑不动」是两个独立的错叠在一起：
    //   1. max-height 用 100vh 算 —— 安卓 adjustResize 不缩窗口，100vh 是
    //      布局高度（914），减 200 还是 714，比可见区（约 560）高得多，
    //      卡片顶出屏幕，题干被裁掉；
    //   2. overscroll-behavior: contain —— 卡片比可见区高但内容不够滚时
    //      （scrollHeight == clientHeight），这次滑动被整条吃掉：卡片滚不动，
    //      外层聊天区也收不到，手指怎么滑都没反应。
    var card = document.createElement('div');
    card.className = 'msg bot ask-card';
    card.id = '__probe_ask_card';
    var q = document.createElement('div');
    q.className = 'ask-q';
    for (var i = 0; i < 8; i++) {
      var opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'ask-opt';
      opt.innerHTML = '<span class="ask-mark"></span><span class="ask-opt-body">' +
        '<span class="ask-opt-label">选项 ' + i + '</span>' +
        '<span class="ask-opt-desc">说明文字</span></span>';
      q.appendChild(opt);
    }
    card.appendChild(q);
    wrap.appendChild(card);
    var ccs = window.getComputedStyle(card);
    var chatBox = document.getElementById('chatScroll');
    r.askCardMaxH = ccs.maxHeight;
    r.askCardOverscroll = ccs.overscrollBehaviorY;
    r.askCardOverflowY = ccs.overflowY;
    // 卡片高度不能超过聊天区的可见高度（上下都要能看见）。
    if (chatBox) {
      r.askCardH = Math.round(card.getBoundingClientRect().height);
      r.chatViewH = Math.round(chatBox.clientHeight);
    }
    wrap.removeChild(card);
    return r;
  }

  if (document.readyState === 'complete') setTimeout(report, 1200);
  else window.addEventListener('load', function () { setTimeout(report, 1200); });
})();
`;
}

// ---- 2. 静态检查：桥上有的方法，页面里不许裸调用 ----
//
// app.js 里 `bridge.copyText(csv)` 是真实存在的，但兜底分支写成了裸的
// `copyText(csv)` —— 全仓从来没有定义过它，于是那条分支一旦走到就是
// ReferenceError，用户只看到「导出失败：copyText is not defined」。
// headless 跑页面抓不到它，因为正常路径走不到那个分支。
//
// 规则收得很窄，只查「bridge 上有的名字、本地没有定义、却以裸调用出现」：
// 这类名字几乎必然是漏写 bridge. 前缀。放宽到「所有裸调用」会撞上 CSS 字符串
// 里的 `translateX(`、`rgba(` 之类，噪音大到没人会看。
function bareBridgeCalls() {
  const hits = [];
  const dir = ASSETS;
  for (const f of fs.readdirSync(dir)) {
    if (!/\.js$/.test(f) || f === "miuix-settings.js") continue; // 第三方打包产物不查
    const src = read(path.join(dir, f));
    if (!src) continue;
    const onBridge = new Set();
    for (const m of src.matchAll(/\bbridge\.([A-Za-z_]\w*)\b/g)) onBridge.add(m[1]);
    const declared = new Set();
    for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) declared.add(m[1]);
    for (const m of src.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
    for (const name of onBridge) {
      if (declared.has(name)) continue;
      const re = new RegExp(`(?<![.\\w$])${name}\\s*\\(`, "g");
      for (const m of src.matchAll(re)) {
        const line = src.slice(0, m.index).split("\n").length;
        // 注释里提到不算（例如「这里原本兜底调 copyText()」）
        const lineText = src.split("\n")[line - 1] || "";
        if (/^\s*(\/\/|\*|\/\*)/.test(lineText)) continue;
        hits.push(`${f}:${line}: 裸调用 ${name}()，但它只在 bridge 上（少了 bridge. 前缀）`);
      }
    }
  }
  return hits;
}

// ---- 3. 准备临时副本 ----
function stage(tmp) {
  // 只复制页面需要的东西。usr.zip 有 130 MB，复制它纯属浪费。
  const skip = new Set(["usr.zip", "uploads"]);
  for (const name of fs.readdirSync(ASSETS)) {
    if (skip.has(name)) continue;
    const from = path.join(ASSETS, name);
    const to = path.join(tmp, name);
    const st = fs.statSync(from);
    if (st.isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  const index = path.join(tmp, "index.html");
  let html = fs.readFileSync(index, "utf8");
  // 探针必须排在 app.js 之前：app.js 是 IIFE，一进来就读 window.AndroidBridge。
  // 锚点容忍属性（type/defer/…），否则把 app.js 改成 type="module" 时会在
  // 「找不到锚点」上报错，掩盖真正的失败原因（file:// 下 module 被 CORS 挡）。
  const anchorRe = /<script\b[^>]*\bsrc="app\.js"[^>]*><\/script>/;
  if (!anchorRe.test(html)) fail('index.html 里找不到 <script src="app.js"></script>');
  html = html.replace(anchorRe, (m) => '<script src="__probe.js"></script>\n' + m);
  fs.writeFileSync(index, html);
  fs.writeFileSync(path.join(tmp, "__probe.js"), probeSource(bridgeNames()));
}

// ---- 3. 跑 headless chromium ----
function findChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

function runPage(bin, fileUrl) {
  // --dump-dom 会把渲染完的 DOM 打到 stdout；浏览器自己的日志在 stderr。
  const r = spawnSync(bin, [
    "--headless", "--disable-gpu", "--no-sandbox",
    "--virtual-time-budget=8000",
    "--enable-logging=stderr", "--v=0",
    "--dump-dom", fileUrl,
  ], { encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail(`chromium 启动失败: ${r.error.message}`);
  const combined = (r.stdout || "") + "\n" + (r.stderr || "");
  return combined;
}

// chromium 的 CONSOLE 行格式：`[pid:tid:date:INFO:CONSOLE:行号] "消息", source: url (行)`
// 只挑两类真正的失败：
//   - `Uncaught …`：运行时抛错，脚本跑到一半死了。
//   - `… blocked by CORS policy`：脚本/样式根本没加载。ES module 在 file:// 下
//     就是这样被挡的（origin 'null'），Android WebView 默认同样不允许，所以这条
//     必须算失败，否则「改成 type=module」这个最危险的迁移方向会静默通过。
// 其余 CONSOLE 行（例如 SVG 的 `<path> attribute d: Expected number`）是浏览器对
// 无效属性的抱怨，页面照常工作，不算回归。
function consoleFailures(text) {
  const uncaught = [];
  const loadBlocked = [];
  const re = /CONSOLE:\d+\]\s+"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const msg = m[1].replace(/\\"/g, '"');
    if (/^Uncaught\s/.test(msg)) uncaught.push(msg);
    else if (/blocked by CORS policy/i.test(msg)) loadBlocked.push(msg);
  }
  return { uncaught, loadBlocked };
}

function main() {
  // 静态检查先跑：它不依赖浏览器，chromium 缺失时也应当生效。
  const bareHits = bareBridgeCalls();
  if (bareHits.length) {
    console.error("WEBVIEW UI: FAIL");
    console.error(`  x 有 ${bareHits.length} 处裸调用只在 bridge 上存在的方法：`);
    for (const h of bareHits) console.error("      " + h);
    process.exit(1);
  }

  const bin = findChromium();
  if (!bin) {
    console.error("WEBVIEW UI: SKIP —— 找不到 chromium（本机装了 chromium 包才能跑这条门禁）");
    // 跳过不算失败：CI 上没有 chromium 时不该让整条流水线红。
    process.exit(0);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-webview-ui-"));
  try {
    stage(tmp);
    const dom = runPage(bin, "file://" + path.join(tmp, "index.html"));

    // 探针结果
    const pm = dom.match(/id="PROBE_RESULT">([^<]*)</);
    if (!pm) fail("页面没有写出探针结果（脚本在 boot 阶段就挂了，或 8 秒内没跑完）");
    let probe;
    try { probe = JSON.parse(pm[1].replace(/&quot;/g, '"')); }
    catch (e) { fail(`探针结果不是合法 JSON: ${pm[1].slice(0, 200)}`); }

    const { uncaught, loadBlocked } = consoleFailures(dom);
    const known = [];
    const unknown = [];
    for (const e of uncaught) {
      const hit = ALLOWED_ERRORS.find((a) => a.match.test(e));
      if (hit) known.push(e); else unknown.push(e);
    }

    const problems = [];
    if (loadBlocked.length) {
      problems.push(`有 ${loadBlocked.length} 个脚本/样式被 CORS 挡掉（真机上同样加载不了）：\n` +
        loadBlocked.map((e) => "      " + e.slice(0, 240)).join("\n"));
    }
    if (unknown.length) {
      problems.push(`有 ${unknown.length} 个未捕获错误：\n` +
        unknown.map((e) => "      " + e.slice(0, 200)).join("\n"));
    }
    if (probe.missingIds.length) {
      problems.push(`页面缺少这些元素: ${probe.missingIds.join("、")}`);
    }
    const missingGlobals = Object.entries(probe.globals)
      .filter(([, t]) => t === "undefined").map(([k]) => k);
    if (missingGlobals.length) {
      problems.push(`缺少 Java 侧要调的全局函数: ${missingGlobals.join("、")}` +
        "（evaluateJavascript 调它们时会静默失效）");
    }
    if (probe.bridgeCalls === 0) {
      problems.push("页面一次都没有调用 bridge —— boot 路径根本没跑起来");
    }

    // 布局实测：单行/双行靠真排版判定，静态正则数不出高度。
    const L = probe.layout || {};
    if (L.statusWhiteSpace) {
      // 判据一：计算样式。折行的写法（normal / pre-wrap / break-spaces）一律不许。
      if (L.statusWhiteSpace !== "nowrap") {
        problems.push(`#statusText 的 white-space 是 ${L.statusWhiteSpace}（必须 nowrap）：` +
          "状态行折行会把输入框顶高一整行");
      }
      if (L.statusTextOverflow !== "ellipsis") {
        problems.push(`#statusText 的 text-overflow 是 ${L.statusTextOverflow}（必须 ellipsis）：` +
          "超宽时应当省略而不是硬裁");
      }
    } else {
      problems.push("探针没有读到 #statusText 的计算样式");
    }
    if (typeof L.statusLineH === "number" && typeof L.statusLineLongH === "number") {
      // 判据二：塞进远超宽度的文案后行高不能变 —— 变了就是允许折行。
      if (Math.abs(L.statusLineLongH - L.statusLineH) > 1) {
        problems.push(`状态行被长文案撑高了（${L.statusLineH} → ${L.statusLineLongH}px）：` +
          "状态文字必须 nowrap + ellipsis，折行会把输入框顶高一整行");
      }
    } else {
      problems.push("探针没有量到状态行高度（#statusLine / #statusText 缺失）");
    }
    if (typeof L.tgOffsetY === "number") {
      // 同一行时顶边基本齐平（baseline 对齐差几像素）；两行时差一整行高。
      if (L.tgOffsetY > 6) {
        problems.push(`工作记录标题栏是两行（标题与当前动作相差 ${L.tgOffsetY}px）：` +
          "应压成一行，标题固定、当前动作吃剩余宽度并省略");
      }
    } else {
      problems.push("探针没有量到工作记录标题栏（.tg-main / .tg-title / .tg-now 缺失）");
    }
    // 提问卡片：上限必须按聊天区可见高度算，不能是 100vh。
    if (typeof L.askCardMaxH === "string") {
      // 静态判据：max-height 的 calc 主体里不许出现 vh 单位。
      // `var(--chat-view-h, 100vh)` 里的 100vh 只是兜底值，先剔掉再查。
      const cssText = read(path.join(ASSETS, "app.css"));
      const cardRule = (cssText.match(/\.msg\.bot\.ask-card\s*\{[^}]*\}/) || [""])[0];
      const maxDecl = (cardRule.match(/max-height:\s*([^;]+);/) || [])[1] || "";
      const body = maxDecl.replace(/var\([^)]*\)/g, "VAR");
      if (/\d\s*vh\b/.test(body)) {
        problems.push(`提问卡片的 max-height 用了 vh 单位（${maxDecl.trim()}）：安卓上 100vh 是` +
          "布局高度，键盘/底栏占位后比可见区大得多，卡片会顶出屏幕");
      }
      // 实测判据：卡片高度不能超过聊天区的可见高度。
      if (typeof L.askCardH === "number" && typeof L.chatViewH === "number" && L.chatViewH > 0) {
        if (L.askCardH > L.chatViewH) {
          problems.push(`提问卡片比可见区还高（${L.askCardH}px > ${L.chatViewH}px）：` +
            "题干和按钮会有一头在屏幕外");
        }
      }
      // 滚动链必须能传给聊天区，否则「滑不动」。
      if (L.askCardOverscroll === "contain") {
        problems.push("提问卡片用了 overscroll-behavior: contain：" +
          "卡片自身内容不够滚时这次滑动会被整条吃掉，外层聊天区也收不到，手指怎么滑都没反应");
      }

      // 工作记录折叠组：同一轮的同类工具必须并进一个框（不碎成十几个 1-2 步卡片）。
      if (L.toolGroupMerged === false) {
        problems.push("工作记录折叠组被拆碎（可能只放了一个工具）：" +
          "连续同类工具应共用一个 tool-group，不要每个工具单独开框");
      }
      if (L.tgMainRow === false) {
        problems.push(".tg-main 不是 row 布局：" +
          "标题与当前动作会折成两行，必须保持 flex-direction: row、单行省略");
      }

      // 待办清单卡片：取代裸的「待办 2/3」状态行，是「任务清单」唯一展示位。
      if (L.todoCardItems === false) {
        problems.push("任务清单卡片缺少待办条目（.todo-item）");
      }
      if (L.noLegacyTodoLine === false) {
        problems.push("探针 DOM 里仍出现了裸的「待办 2/3」：" +
          "该文案应已被任务清单卡片替代，不应直接留在状态行/页面上");
      }
      if (L.extStatusHidden === false) {
        problems.push("#extStatus 不应隐藏：" +
          "待办状态已迁出状态行，extStatus 不应再占一行");
      }
    } else {
      problems.push("探针没有读到提问卡片的样式（.msg.bot.ask-card 缺失）");
    }

    // 底栏 4 个 tab（对话 / 用量 / 收藏 / 设置）的切换流程：
    // 用量是全屏 tab 页，不是弹出层。底栏必须留着；切走时用量页必须收起。
    const F = probe.flow;
    if (!F || !F.usageOpen) {
      problems.push("底栏流程探针没跑完：window.piNativeTab 或 #usagePage 缺失");
    } else {
      if (F.usageOpen.dock !== "usage" || F.usageOpen.usage !== true) {
        problems.push("点底栏「用量」后没有切到用量页（或底栏选中态不是 usage）");
      }
      if (F.dockVisibleAfterUsage === false) {
        problems.push("打开用量页后底栏被 hide 掉了：用量是底栏 tab 页，底栏必须留着，" +
          "否则用户困在用量页里切不了别的 tab（看起来像整个 App 卡死）");
      }
      if (!F.usageToSettings || F.usageToSettings.dock !== "settings" ||
          !F.usageToSettings.settings || F.usageToSettings.usage) {
        problems.push("从用量页切到设置时没把用量页收起（用量页还盖在设置上面）");
      }
      if (!F.afterBack || F.afterBack.dock !== "chat" || F.afterBack.usage) {
        problems.push("用量页点返回后没回到对话：底栏应选中 chat 且用量页隐藏");
      }
      if (!F.modelOpen || !F.modelOpen.model || F.modelOpen.settings) {
        problems.push("设置页点「当前模型」没有打开模型面板（或设置页没关）");
      } else if (F.modelOpen.dock !== "chat") {
        problems.push("从设置页打开模型面板后底栏还停在「设置」：离开设置页后底栏应回「对话」");
      }
      if (!F.afterModelSheet || F.afterModelSheet.dock !== "chat" ||
          F.afterModelSheet.model || F.afterModelSheet.settings) {
        problems.push("关掉模型面板后底栏没回到「对话」（或面板/设置页没关）");
      }
    }

    const I = probe.interrupt || {};
    if (!I.exists || !/本轮已停止/.test(I.text)) {
      problems.push("中止本轮后没有弹出中断提醒卡片（用户只会看到停在任务清单）");
    }
    if (!I.first) {
      problems.push("中断提醒卡片不在消息区最前面：展开的任务清单会把它顶出屏幕");
    }
    const W = probe.layout || {};
    if (!(W.compRadius >= 20) || /transform/.test(String(W.compWillChange || ""))) {
      problems.push(`组件库弹窗圆角是 ${W.compRadius}px / will-change=${W.compWillChange || "auto"}：会被 WebView 合成层吃掉变成直角`);
    }
    if (W.msgActSquare === false || W.msgPillIcon < 16) {
      problems.push(`消息操作按钮被压扁（${W.msgActW}x${W.msgActH}）或产出文件图标过小（${W.msgPillIcon}px）`);
    }
    if (!/blur\(/.test(String(W.topbarBlur || ""))) {
      problems.push(`玻璃开时顶栏 backdrop-filter=${W.topbarBlur || "none"}：data-glass 切换没有生效`);
    }
    if (!/cubic-bezier\(\.22,\s*1,\s*\.36,\s*1\)/.test(String(W.easeOut || ""))) {
      problems.push(`--ease-out=${W.easeOut || "缺失"}：动效曲线没有收敛到 design.md 的 ease-out`);
    }
    if (String(W.durFast || "") !== "120ms") {
      problems.push(`--dur-fast=${W.durFast || "缺失"}：高频动效时长应为 120ms`);
    }
    const R = probe.reconcile || {};
    if (!R.hadStop || !R.stopHiddenAfter || !/就绪/.test(String(R.status || ""))) {
      problems.push("get_state 说 isStreaming=false 后界面没清掉「干活中」/停止按钮（会话结束仍在运行中）");
    }
    const P = probe.compPanel || {};
    if (P.error || !Array.isArray(P.calls)) {
      problems.push("组件库安装流程探针没跑完：" + (P.error || "no calls"));
    } else {
      if (P.calls.filter(function (x) { return x === "install:ta"; }).length !== 1
        || P.calls.filter(function (x) { return x === "install:tb"; }).length !== 1) {
        problems.push("连点两次全部安装把同一个包排了多遍：" + P.calls.join(","));
      }
      if ((String(P.progressText || "").match(/合并到运行时/g) || []).length !== 1) {
        problems.push("进度文案重复或缺失：" + P.progressText);
      }
      if (P.progressLeft !== 0) problems.push("全部装完后还残留进度条（" + P.progressLeft + " 个）");
      if (!P.allDone) problems.push("装完全部包后总览没有显示「全部已安装」");
    }
    const T = probe.todoSpin || {};
    if (T.runningGroups !== 0) {
      problems.push(`任务全部完成后仍有 ${T.runningGroups} 个工具分组在转圈（.tool-group.running）`);
    }
    if (T.strayToolCards !== 0) {
      problems.push(`todo_write 被误画成 ${T.strayToolCards} 张普通工具卡（应只显示任务清单卡片）`);
    }
    if (!/全部完成/.test(String(T.todoText || ""))) {
      problems.push("任务清单全部完成后没有显示「全部完成」");
    }

    if (problems.length) {
      console.error("WEBVIEW UI: FAIL");
      for (const p of problems) console.error("  x " + p);
      process.exit(1);
    }

    console.log("WEBVIEW UI: PASS");
    console.log(`  bridge 方法 ${bridgeNames().length} 个，本次调用 ${probe.bridgeCalls} 次`);
    console.log(`  必需元素 ${REQUIRED_IDS.length} 个齐全，必需全局函数 ${REQUIRED_GLOBALS.length} 个齐全`);
    if (known.length) {
      console.log(`  ! 已知问题 ${known.length} 条（不算回归）：`);
      for (const k of known) console.log("  !   " + k.slice(0, 120));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
