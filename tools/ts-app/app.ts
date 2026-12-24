(function () {
  'use strict';

  /**
   * 按 id 取元素。这里刻意标成 any：页面里同一个 id 可能是 input、canvas、
   * button 或 div，逐个断言类型只会把代码写满噪音，而 类型检查想抓的是
   * 真正的逻辑错误（未定义变量、参数对不上），不是 DOM 元素的窄类型。
   */
  var $ = function (id: string): any { return document.getElementById(id); };
  var bridge: any = (window as any).AndroidBridge || null;
  try {
    window.addEventListener('error', function (e?) {
      try {
        localStorage.setItem('tau.lastError', JSON.stringify({
          m: e.message || '', s: e.filename || '', l: e.lineno || 0,
          c: e.colno || 0, stack: String((e.error && e.error.stack) || '').slice(0, 800)
        }));
      } catch (_) {}
    });
    window.addEventListener('unhandledrejection', function (e?) {
      try {
        localStorage.setItem('tau.lastError', JSON.stringify({
          m: 'unhandledrejection: ' + ((e.reason && e.reason.message) || e.reason || ''),
          stack: String((e.reason && e.reason.stack) || '').slice(0, 800)
        }));
      } catch (_) {}
    });
  } catch (_) {}

  var S: any = {
    models: [],
    model: null,
    sessionFile: null,
    rpcRunning: false,
    ttyRunning: false,
    streaming: false,
    mode: 'chat',
    seq: 1,
    pending: Object.create(null),
    messages: [],
    current: null,
    toolCards: Object.create(null),
    bootNotice: null,
    stderr: [],
    term: null,
    fitAddon: null,
    termReady: false,
    renderQueued: false,
    authActive: false,
    authBuffer: '',
    authUrl: '',
    authProvider: '',
    authEnterpriseSent: false,
    filesPath: '',
    previewPath: '',
    stats: null,
    pendingProvider: null,
    images: [],
    tools: [],
    thinkingLevel: null,
    thinkingLevels: []
  };

  var OAUTH_PROVIDERS = [
    { id: 'anthropic', name: 'Anthropic', note: 'Anthropic 账号 / 订阅' },
    { id: 'openai', name: 'OpenAI', note: 'ChatGPT 账号' },
    { id: 'openai-codex', name: 'OpenAI Codex', note: '设备码登录' },
    { id: 'google-ai-ultra', name: 'Google AI Ultra', note: 'Google 账号' },
    { id: 'github-copilot', name: 'GitHub Copilot', note: 'GitHub 账号' }
  ];

  var KEY_PROVIDERS = [
    ['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['google', 'Google Gemini'],
    ['deepseek', 'DeepSeek'], ['openrouter', 'OpenRouter'], ['xai', 'xAI'],
    ['groq', 'Groq'], ['mistral', 'Mistral'], ['cerebras', 'Cerebras'],
    ['nvidia', 'NVIDIA'], ['together', 'Together'], ['fireworks', 'Fireworks'],
    ['minimax', 'MiniMax'], ['minimax-cn', 'MiniMax 中国'], ['zai', 'Z.AI'],
    ['moonshotai', 'Moonshot / Kimi'], ['moonshotai-cn', 'Moonshot 中国'],
    ['kimi-coding', 'Kimi For Coding'], ['qwen-token-plan', 'Qwen Token Plan'],
    ['qwen-token-plan-individual', 'Qwen Token Plan 个人'],
    ['xiaomi', 'Xiaomi MiMo'], ['opencode', 'OpenCode'], ['opencode-go', 'OpenCode Go'],
    ['huggingface', 'Hugging Face'], ['ant-ling', 'Ant Ling'], ['baseten', 'Baseten'],
    ['meta', 'Meta'], ['radius', 'Radius'], ['vercel-ai-gateway', 'Vercel AI Gateway'],
    ['cloudflare-workers-ai', 'Cloudflare Workers AI'],
    ['cloudflare-ai-gateway', 'Cloudflare AI Gateway'],
    ['typesafe', 'TypeSafe']
  ];

  var chat = $('chat');
  var chatScroll = $('chatScroll');
  var empty = $('empty');
  var input = $('input');
  var sendBtn = $('sendBtn');
  var stopBtn = $('stopBtn');
  var sendKeys = $('sendKeys');
  var statusDot = $('statusDot');
  var statusText = $('statusText');
  // 秒数单独一个 span：状态文字限死一行，秒数和标签挤在一起会超宽。
  var statusTimer = $('statusTimer');
  var statusLine = $('statusLine');
  var curveCanvas = $('curveLoader');
  var curveCtx = (curveCanvas && curveCanvas.getContext) ? curveCanvas.getContext('2d') : null;
  var curveRaf = 0, curveOn = false, curvePhase = 0, curveLast = 0, curveColor = '#3482ff';

  // ---------------- parallel chat slots ----------------
  // Every slot is an independent Pi RPC process on the Java side. Only the
  // active slot is visible; background slots keep streaming into their own
  // DOM container, and switching swaps the view state + which container shows.
  var SLOT_MAX = 5;
  var SLOT_COUNT_KEY = 'tau.slots.count';
  var slots: any[] = [];
  var activeSlot = 0;
  var renderSlot = 0;
  var parallelLimit = 1;
  var slotCount = 1;

  function newSlotState(i?) {
    return {
      id: i,
      container: null,
      current: null,
      toolCards: Object.create(null),
      streaming: false,
      turnOpen: false,
      turnHadAssistant: false,
      sessionFile: null,
      stats: null,
      bootNotice: null,
      rpcRunning: false,
      model: null,
      thinkingLevel: null,
      promptWasStreaming: false,
      statusKind: '',
      statusText: '',
      turnState: 'idle',
      turnStartedAt: 0,
      subagentRunId: null,
      backgroundTasks: null,
      queuedPrompts: null,
      pendingSend: null,
      started: false,
      pendingUi: [],
      sawActivity: false,
      fresh: false,
      title: '',
      lastActive: 0
    };
  }
  for (var slotI = 0; slotI < SLOT_MAX; slotI++) slots.push(newSlotState(slotI));

  function clampSlot(i?) {
    i = parseInt(i, 10);
    if (!(i >= 0)) i = 0;
    if (i >= SLOT_MAX) i = SLOT_MAX - 1;
    return i;
  }
  function isVisibleSlot() { return renderSlot === activeSlot; }

  // Copy the shared S view state into a slot record (or back out of it).
  function captureSlot(sl?) {
    if (!sl) return;
    sl.current = S.current;
    sl.toolCards = S.toolCards;
    sl.streaming = S.streaming;
    sl.turnOpen = S.turnOpen;
    sl.turnHadAssistant = S.turnHadAssistant;
    sl.sessionFile = S.sessionFile;
    sl.stats = S.stats;
    sl.bootNotice = S.bootNotice;
    sl.rpcRunning = S.rpcRunning;
    sl.model = S.model;
    sl.thinkingLevel = S.thinkingLevel;
    sl.thinkManual = S.thinkManual;
    sl.promptWasStreaming = S.promptWasStreaming;
  }
  function loadSlot(sl?) {
    if (!sl) return;
    S.current = sl.current;
    S.toolCards = sl.toolCards;
    S.streaming = sl.streaming;
    S.turnOpen = sl.turnOpen;
    S.turnHadAssistant = sl.turnHadAssistant;
    S.sessionFile = sl.sessionFile;
    S.stats = sl.stats;
    S.bootNotice = sl.bootNotice;
    S.rpcRunning = sl.rpcRunning;
    S.model = sl.model;
    S.thinkingLevel = sl.thinkingLevel;
    S.thinkManual = sl.thinkManual;
    S.promptWasStreaming = sl.promptWasStreaming;
    if (sl.container) chat = sl.container;
  }

  // Run fn with slot i's view state loaded. Background slots render into their
  // own container and never touch the visible slot's state.
  function withSlotContext(i?,  fn?) {
    i = clampSlot(i);
    var switched = renderSlot !== i;
    if (switched) {
      captureSlot(slots[renderSlot]);
      loadSlot(slots[i]);
      renderSlot = i;
    }
    try {
      fn();
    } finally {
      captureSlot(slots[i]);
      if (i !== activeSlot) {
        loadSlot(slots[activeSlot]);
        renderSlot = activeSlot;
      }
    }
  }

  var SLOT_CSS = [
    '.pi-slot-bar{display:flex;flex:0 0 auto;min-height:34px;align-items:center;gap:6px;width:100%;max-width:820px;margin:0 auto;padding:4px 12px;box-sizing:border-box;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
    '.pi-slot-bar::-webkit-scrollbar{display:none}',
    '.pi-slot-chips{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0}',
    '.pi-slot-chip{-webkit-appearance:none;appearance:none;flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:999px;border:.5px solid rgba(127,127,127,.28);background:transparent;color:var(--fg2,#8a8f98);font-family:var(--sans,sans-serif);font-size:11.5px;line-height:1;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:color .16s ease,border-color .16s ease,background .16s ease}',
    '.pi-slot-chip .st{position:relative;width:6px;height:6px;border-radius:50%;background:#8a8f98;opacity:.7;flex:0 0 auto}',
    '.pi-slot-chip .stt{opacity:.72;font-size:10.5px}',
    '.pi-slot-chip.on{border-color:rgba(127,127,127,.42);color:var(--fg,#e8e8ea);background:rgba(127,127,127,.08)}',
    '.pi-slot-chip.on .st{opacity:1}',
    '.pi-slot-chip.busy{border-color:color-mix(in srgb,var(--accent,#0071e3) 58%,transparent);color:var(--accent,#0071e3);background:color-mix(in srgb,var(--accent,#0071e3) 13%,transparent)}',
    '.pi-slot-chip.busy .st{background:var(--accent,#0071e3);opacity:1;box-shadow:0 0 8px color-mix(in srgb,var(--accent,#0071e3) 65%,transparent)}',
    '.pi-slot-chip.busy .st::after{content:"";position:absolute;left:-3px;top:-3px;width:10px;height:10px;border-radius:50%;border:1.3px solid color-mix(in srgb,var(--accent,#0071e3) 24%,transparent);border-top-color:var(--accent,#0071e3);border-right-color:color-mix(in srgb,var(--accent,#0071e3) 70%,transparent);animation:piSlotSpin .78s linear infinite}',
    '.pi-slot-chip.busy .stt{opacity:.9}',
    '.pi-slot-chip.done .st{background:var(--fg3,#8a8f98)}',
    '.pi-slot-chip.off{opacity:.55}',
    '.pi-slot-add{-webkit-appearance:none;appearance:none;flex:0 0 auto;width:26px;height:26px;border-radius:50%;border:.5px dashed rgba(127,127,127,.42);background:transparent;color:var(--fg2,#8a8f98);font-size:16px;line-height:1;display:inline-flex;align-items:center;justify-content:center;-webkit-tap-highlight-color:transparent}',
    '.slot-chat{display:flex;flex-direction:column;gap:18px;width:100%}',
    'body.compact .slot-chat{gap:11px}',
    '@keyframes piSlotPulse{0%,100%{opacity:1}50%{opacity:.3}}',
    '@keyframes piSlotSpin{to{transform:rotate(360deg)}}'
  ].join('\n');

  function buildSlotBar() {
    if ($('piSlotBar')) return;
    var style = document.createElement('style');
    style.id = 'piSlotStyle';
    style.textContent = SLOT_CSS;
    (document.head || document.documentElement).appendChild(style);
    var bar = document.createElement('div');
    bar.id = 'piSlotBar';
    bar.className = 'pi-slot-bar hidden';
    var chips = document.createElement('div');
    chips.id = 'piSlotChips';
    chips.className = 'pi-slot-chips';
    bar.appendChild(chips);
    var top = $('topbar');
    if (top && top.parentNode) top.parentNode.insertBefore(bar, top.nextSibling);
    else (document.body || document.documentElement).appendChild(bar);
  }

  function slotStateText(sl?) {
    if (sl.streaming || sl.turnState === 'busy') return '思考中';
    if (sl.turnState === 'done') return '刚完成';
    if (sl.rpcRunning) return '空闲';
    if (sl.started) return '连接中';
    return '未启动';
  }
  function slotBusy(sl?) { return !!(sl && (sl.streaming || sl.turnState === 'busy')); }
  function visibleSlotCount() { return Math.min(slotCount, parallelLimit); }
  // 实际在用的槽位：前台槽 + 任何还开着进程、正在跑或打开了会话的后台槽。
  // 切换会话时原会话会留在后台槽继续跑，所以按“在用”统计，而不是只看并行开关。
  function usedSlotCount() {
    var n = activeSlot + 1;
    for (var i = 0; i < SLOT_MAX; i++) {
      var sl = slots[i];
      if (sl && (sl.started || sl.rpcRunning || slotBusy(sl) || sl.sessionFile)) n = Math.max(n, i + 1);
    }
    return Math.min(n, SLOT_MAX);
  }

  // The top chips are shortcuts for the same conversations the drawer lists.
  // Their names come from listSessions() — the drawer's own source — so a
  // renamed session, or a brand-new one, never shows a stale title.
  var slotSyncAt = 0;
  var sessionByPath = Object.create(null);
  function sessionDisplayName(it?) {
    return String((it && it.name) || '').replace(/^\[并行 \d+\]\s*/, '');
  }
  function syncSlotTitlesFromSessions(force?) {
    if (!bridge || !bridge.listSessions) return;
    var now = Date.now();
    if (!force && now - slotSyncAt < 700) return;
    slotSyncAt = now;
    var arr: any[] = [];
    try { arr = JSON.parse(listSessionsCached(!!force)); } catch (e) { return; }
    var byPath = Object.create(null);
    for (var j = 0; j < arr.length; j++) byPath[arr[j].path] = arr[j];
    sessionByPath = byPath;
    var changed = false;
    for (var i = 0; i < usedSlotCount(); i++) {
      var sl = slots[i];
      var it = sl.sessionFile ? byPath[sl.sessionFile] : null;
      if (!it && !sl.sessionFile && !sl.fresh && !sl.rpcRunning && !slotBusy(sl)) {
        // Cold start: Pi will resume the newest session in this slot's own
        // directory, so the chip can show its name before the process boots.
        // (Arr is newest-first.)
        for (var fi = 0; fi < arr.length; fi++) {
          if ((arr[fi].slot || 0) === i) { it = arr[fi]; sl.sessionFile = it.path; break; }
        }
      }
      if (!it) continue;
      var nm = sessionDisplayName(it);
      if (nm && sl.title !== nm) { sl.title = nm; changed = true; }
      if (it.time && sl.lastActive !== it.time) { sl.lastActive = it.time; changed = true; }
    }
    if (changed) renderSlotChips();
    syncDrawerRunningMarks();
  }
  // listSessions() 要扫几百个会话文件，每次开抽屉都会同步调两遍（标题同步 +
  // 列表渲染），JS 就卡在那里等原生返回。这里做一个 1.2 秒的短期缓存：
  // 同一帧里多次调用只扫一次，抽屉开合的体感立刻不一样。
  var listSessionsCache = { at: 0, json: '[]' };
  function listSessionsCached(force?) {
    var now = Date.now();
    if (!force && now - listSessionsCache.at < 1200) return listSessionsCache.json;
    var json = '[]';
    try { if (bridge && bridge.listSessions) json = bridge.listSessions() || '[]'; } catch (e) { json = '[]'; }
    listSessionsCache = { at: now, json: json };
    return json;
  }
  function invalidateSessionsCache() { listSessionsCache.at = 0; }

  // A slot just learned its session file (get_state). Reuse the cached list
  // so three slots starting together don't each re-read every session file.
  /**
   * 首轮结束后自动给会话起标题。
   *
   * 用设置里的默认模型，通过 Pi 的 `set_session_name` 落名 —— 不另开进程、
   * 不额外计费一次完整对话，只是让模型看一眼首轮内容给个短标题。
   * 已经有像样标题（不是占位名）就不再覆盖，避免用户手动改过又被改回去。
   */
  var autoTitleDone = {};
  function maybeAutoTitle(slot?) {
    var i = slot == null ? activeSlot : slot;
    var sl = slots[i];
    if (!sl || !sl.sessionFile) return;
    if (autoTitleDone[sl.sessionFile]) return;
    autoTitleDone[sl.sessionFile] = true;
    var cur = String(sl.title || '').trim();
    // 占位标题（时间戳 / task-xxx / 未命名）才自动起
    var placeholder = !cur || /^task-\d/.test(cur) || cur === '未命名会话' || /^slot-\d+$/.test(cur);
    if (!placeholder) return;
    var firstUser = '';
    try {
      var u = chat.querySelector('.msg.user .bubble-text');
      firstUser = u ? String(u.textContent || '').slice(0, 200) : '';
    } catch (e) {}
    if (!firstUser) return;
    // 一个名字三处用：会话标题、任务目录、侧边栏路径。
    // 以前只发 set_session_name，目录永远是 task-时间戳 —— 用户看到侧栏卡死。
    syncTaskName(i, autoTitleFrom(firstUser));
  }
  /** 统一改名：原生 renameTaskDir + 会话名 + 槽标题 + 侧栏路径一起更新。 */
  function syncTaskName(slot?, name?) {
    var i = slot == null ? activeSlot : slot;
    var nm = String(name || '').trim().replace(/[\\/]/g, '-').slice(0, 40);
    if (!nm || !bridge || !bridge.syncTaskName) return;
    var r: any = {};
    try { r = JSON.parse(bridge.syncTaskName(i, nm) || '{}'); } catch (e) { return; }
    if (!r.ok) return;
    try { if (bridge.renameSession && S.sessionFile) bridge.renameSession(S.sessionFile, nm); } catch (e) {}
    var sl = slots[i];
    if (sl) {
      sl.title = nm;
      try { sessionByPath[sl.sessionFile] = sessionByPath[sl.sessionFile] || {}; sessionByPath[sl.sessionFile].name = nm; } catch (e) {}
    }
    renderSlotChips();
    try { invalidateSessionsCache(); } catch (e) {}
    refreshWorkspacePath(i);
    try { if (!$('drawer').classList.contains('hidden')) renderDrawerRecent(); } catch (e) {}
  }
  /** 侧栏路径跟随当前会话的目录名，不再每次显示同一个 task- 占位名。 */
  function refreshWorkspacePath(slot?) {
    var p = '';
    try { p = (bridge && bridge.taskDir ? bridge.taskDir(slot == null ? activeSlot : slot) : bridge.workspacePath()) || ''; } catch (e) {}
    if (!p) return;
    var el = $('workspacePath');
    if (el) { el.textContent = shortPath(p); el.title = p; }
  }
  /** 不调模型也能给出像样标题：取首条消息里最有信息量的那一句，压到 14 字内。 */
  function autoTitleFrom(text?) {
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    t = t.replace(/^(帮我|请|麻烦|能不能|可以)?\s*(写|做|改|修|查|看|整理|生成|分析)/, '$2');
    if (t.length > 14) {
      var cut = t.slice(0, 14);
      var sp = cut.search(/[，。；、,.;\s]/);
      if (sp > 3) cut = cut.slice(0, sp);
      t = cut;
    }
    return t || '新会话';
  }

  /**
   * 用默认模型定期整理长期记忆（MEMORY.md）。
   *
   * 走 Pi 自己的一次性 prompt：让模型读最近几轮对话，把值得长期记住的
   * 约定/偏好追加到 MEMORY.md。默认关闭，用户在设置里打开才跑，
   * 且同一份记忆 24 小时内只整理一次。
   */
  var MEMORY_KEY = 'tau.memoryAuto';
  function memoryAutoOn() {
    try { return localStorage.getItem(MEMORY_KEY) === '1'; } catch (e) { return false; }
  }
  function setMemoryAuto(on?) {
    try { localStorage.setItem(MEMORY_KEY, on ? '1' : '0'); } catch (e) {}
  }
  function maybeRefreshMemory() {
    if (!memoryAutoOn()) return;
    var last = 0;
    try { last = Number(localStorage.getItem('tau.memoryAt') || '0'); } catch (e) {}
    if (Date.now() - last < 24 * 3600 * 1000) return;
    try { localStorage.setItem('tau.memoryAt', String(Date.now())); } catch (e) {}
    var cur = '';
    try { cur = String(bridge.readPiConfig && bridge.readPiConfig('MEMORY.md') || '').slice(0, 4000); } catch (e) {}
    var prompt = '把这次对话里值得长期记住的约定、偏好、项目背景，追加到 MEMORY.md。'
      + '只写能跨会话复用的内容（不要写一次性的任务细节），每条一行，以「- 」开头。'
      + '如果这次没有值得记的，直接回复「无」。'
      + (cur ? '\n\n现有 MEMORY.md：\n' + cur : '');
    try { sendCmd('prompt', { message: prompt }); } catch (e) {}
  }

  function adoptSessionTitle(i?,  path?) {
    var sl = slots[i];
    if (!sl) return;
    var it = path ? sessionByPath[path] : null;
    if (!it) { syncSlotTitlesFromSessions(true); return; }
    var nm = sessionDisplayName(it);
    var changed = false;
    if (nm && sl.title !== nm) { sl.title = nm; changed = true; }
    if (it.time && sl.lastActive !== it.time) { sl.lastActive = it.time; changed = true; }
    if (changed) renderSlotChips();
    syncDrawerRunningMarks();
  }

  var slotChipSig = '';
  function slotChipSignature() {
    var parts: any[] = [];
    var vis = visibleSlotCount();
    for (var i = 0; i < vis; i++) {
      var sl = slots[i];
      if (!sl) continue;
      parts.push([sl.title || '', slotBusy(sl) ? 1 : 0, sl.turnState || '', sl.rpcRunning ? 1 : 0,
        sl.started ? 1 : 0, i === activeSlot ? 1 : 0].join('|'));
    }
    return parallelLimit + '#' + slotCount + '#' + parts.join(';');
  }
  // RPC streams emit dozens of records per second; rebuilding five <button>
  // nodes for each one was pure waste. Only repaint when the visible state
  // actually differs.
  function renderSlotChipsIfChanged() {
    var sig = slotChipSignature();
    if (sig === slotChipSig) return;
    renderSlotChips();
  }

  function renderSlotChips() {
    slotChipSig = slotChipSignature();
    var bar = $('piSlotBar');
    var box = $('piSlotChips');
    if (!bar || !box) return;
    var visible = visibleSlotCount();
    if (parallelLimit <= 1 || visible <= 1) bar.classList.add('hidden');
    else bar.classList.remove('hidden');
    box.innerHTML = '';
    // Stable order by slot: adding a conversation appends on the right and
    // becomes active, instead of the bar reshuffling under the user's finger.
    var order: any[] = [];
    for (var oi = 0; oi < visible; oi++) order.push(oi);
    order.forEach(function (i?) {
      var sl = slots[i];
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-current', i === activeSlot ? 'true' : 'false');
      b.className = 'pi-slot-chip' + (i === activeSlot ? ' on' : '') +
        (slotBusy(sl) ? ' busy' : '') +
        (sl.turnState === 'done' ? ' done' : '') +
        (!sl.rpcRunning && !sl.started ? ' off' : '');
      var dot = document.createElement('span');
      dot.className = 'st';
      var name = document.createElement('span');
      name.className = 'nm';
      name.textContent = sl.title || (sl.sessionFile ? ('对话 ' + (i + 1)) : '新对话');
      var st = document.createElement('span');
      st.className = 'stt';
      st.textContent = slotStateText(sl);
      b.appendChild(dot);
      b.appendChild(name);
      b.appendChild(st);
      b.title = name.textContent +
        (sl.sessionFile ? ' · ' + String(sl.sessionFile).split('/').pop() : '');
      b.addEventListener('click', (function (idx?) { return function () { switchSlot(idx); }; })(i));
      box.appendChild(b);
      if (i === activeSlot) {
        // Keep the current tab visible when the bar overflows five slots.
        try {
          var left = b.offsetLeft, right = left + b.offsetWidth;
          if (left < box.scrollLeft || right > box.scrollLeft + box.clientWidth) {
            box.scrollLeft = Math.max(0, left - (box.clientWidth - b.offsetWidth) / 2);
          }
        } catch (e) {}
      }
    });
    var add = $('piSlotAdd');
    if (add) add.classList.toggle('hidden', slotCount >= parallelLimit);
    try { updateTaskBadge(); renderTaskStrip(); } catch (e) {}
  }

  function initSlots() {
    var root = $('chat');
    if (!root) return;
    for (var i = 0; i < SLOT_MAX; i++) {
      if (slots[i].container) continue;
      var d = document.createElement('div');
      d.className = 'slot-chat' + (i === 0 ? '' : ' hidden');
      d.setAttribute('data-slot', String(i));
      root.appendChild(d);
      slots[i].container = d;
    }
    chat = slots[0].container;
    renderSlot = 0;
    activeSlot = 0;
    try {
      if (bridge && bridge.getParallelSlots) parallelLimit = parseInt(String(bridge.getParallelSlots()), 10) || 1;
      else if (window.piSettingsBridge && window.piSettingsBridge.getSettings) {
        parallelLimit = parseInt((window.piSettingsBridge.getSettings() || {}).parallel_slots || 1, 10) || 1;
      }
    } catch (e) { parallelLimit = 1; }
    if (parallelLimit < 1) parallelLimit = 1;
    if (parallelLimit > SLOT_MAX) parallelLimit = SLOT_MAX;
    try { slotCount = parseInt(localStorage.getItem(SLOT_COUNT_KEY) || '1', 10) || 1; } catch (e) { slotCount = 1; }
    if (slotCount < 1) slotCount = 1;
    if (slotCount > SLOT_MAX) slotCount = SLOT_MAX;
    if (slotCount > parallelLimit) slotCount = parallelLimit;
    // The top conversation tabs were removed: one visible conversation, while
    // multi-agent work still runs through sub-agents inside it.
    parallelLimit = 1;
    slotCount = 1;
    try { localStorage.setItem(SLOT_COUNT_KEY, '1'); } catch (e) {}
    buildSlotBar();
    renderSlotChips();
  }

  function ensureSlotStarted(i?) {
    i = clampSlot(i);
    var sl = slots[i];
    if (sl.rpcRunning || sl.started) return;
    sl.started = true;
    sl.turnState = 'starting';
    renderSlotChips();
    if (!bridge) return;
    if (bridge.startRpcSlot) bridge.startRpcSlot(i);
    else if (i === 0 && bridge.startRpc) bridge.startRpc();
  }

  function switchSlot(i?) {
    i = clampSlot(i);
    if (i < 0 || i >= SLOT_MAX) return;
    try { if (bridge && bridge.stopSpeak) bridge.stopSpeak(); } catch (e) {}
    if (i === activeSlot) {
      if (!slots[i].rpcRunning) ensureSlotStarted(i);
      return;
    }
    if (S.extUi) {
      // Switching away leaves the confirmation pending for its own slot
      // instead of cancelling the background tool call.
      var oldExt = S.extUi;
      S.extUi = null;
      try { closeExtUi(); } catch (e) {}
      if (oldExt.ev && oldExt.slot != null) {
        var oldQ = slots[oldExt.slot].pendingUi;
        if (oldQ) oldQ.unshift(oldExt.ev);
      }
    }
    hideSlashMenu();
    try { if (input && input.value) saveDraft(); } catch (e) {}
    try { clearTimeout(draftTimer); } catch (e) {}
    captureSlot(slots[activeSlot]);
    activeSlot = i;
    loadSlot(slots[i]);
    renderSlot = i;
    if (input) { input.value = ''; autoGrow(); }
    for (var k = 0; k < SLOT_MAX; k++) {
      if (slots[k].container) slots[k].container.classList.toggle('hidden', k !== i);
    }
    if (slots[i].turnState === 'done') slots[i].turnState = 'idle';
    setSendStop(!!slots[i].streaming);
    if (slots[i].statusText || slots[i].statusKind) setStatus(slots[i].statusKind, slots[i].statusText, slots[i].statusSecs);
    else setStatus(slots[i].rpcRunning ? 'live' : 'busy', slots[i].rpcRunning ? '就绪' : '启动中');
    renderStats();
    renderThinking();
    if (slots[i].model) setModel(slots[i].model);
    else updateModelUI();
    renderExtStatus();
    try { refreshChatImages(slots[i].container); } catch (e) {}
    try { renderQueuedPrompts(); } catch (e) {}
    if (!input.value) loadDraft();
    var hasMsg = !!(slots[i].container && slots[i].container.querySelector('.msg, .login-card, .notice'));
    setEmptyVisible(!hasMsg);
    resetScrollAnchor();
    scrollBottom(true);
    renderSlotChips();
    try { syncDrawerRunningMarks(); } catch (e) {}
    // A slot that has never been opened has no Pi process yet. Start it on
    // switch, otherwise its composer cannot send and the tab looks dead.
    if (!slots[i].rpcRunning) ensureSlotStarted(i);
    else {
      sendCmdTo(i, 'get_state', {}, null);
      sendCmdTo(i, 'get_session_stats', {}, null);
    }
    drainExtQueue(i);
    // 离开的槽如果是不在跑的空闲后台槽，把它的进程和状态放掉（0 号槽始终留着）
    for (var rj = 1; rj < SLOT_MAX; rj++) {
      if (rj !== activeSlot && !slotBusy(slots[rj])) releaseSlot(rj);
    }
  }

  // 放掉一个不在前台、也没在跑的后台槽：停进程、清状态，还给槽位池
  function releaseSlot(i?) {
    if (i <= 0 || i === activeSlot) return;
    var sl = slots[i];
    if (!sl || slotBusy(sl) || sl.streaming) return;
    var used = sl.started || sl.rpcRunning || sl.sessionFile || sl.title || (sl.container && sl.container.firstChild);
    if (!used) return;
    try { if (bridge && bridge.stopRpcSlot) bridge.stopRpcSlot(i); } catch (e) {}
    sl.started = false;
    sl.rpcRunning = false;
    sl.streaming = false;
    sl.turnState = 'idle';
    sl.turnStartedAt = 0;
    sl.current = null;
    sl.toolCards = Object.create(null);
    sl.sessionFile = null;
    sl.fresh = false;
    sl.title = '';
    sl.lastActive = 0;
    sl.stats = null;
    sl.statusKind = '';
    sl.statusText = '';
    sl.statusSecs = 0;
    sl.queuedPrompts = null;
    sl.pendingSend = null;
    sl.pendingNew = false;
    sl.pendingUi = [];
    sl.currentTool = '';
    sl.subagentTasks = null;
    sl.subagentRunId = null;
    sl.backgroundTasks = null;
    sl.sawActivity = false;
    sl.sawAssistant = false;
    if (sl.pendingTimer) { clearTimeout(sl.pendingTimer); sl.pendingTimer = 0; }
    if (sl.container) sl.container.innerHTML = '';
  }

  function markSlotFresh(i?) {
    var sl = slots[i];
    if (!sl) return;
    sl.title = '';
    sl.sessionFile = null;
    sl.fresh = true;
    sl.lastActive = Date.now();
    sl.turnState = 'idle';
    sl.currentTool = '';
    sl.subagentTasks = null;
    sl.subagentRunId = null;
    sl.backgroundTasks = null;
    sl.queuedPrompts = null;
    sl.pendingSend = null;
    if (sl.pendingTimer) { clearTimeout(sl.pendingTimer); sl.pendingTimer = 0; }
    sl.turnStartedAt = 0;
    if (i === renderSlot) S.sessionFile = null;
    renderSlotChips();
    try { renderTaskStrip(true); } catch (e) {}
  }

  function applyParallelLimit(n?) {
    n = parseInt(n, 10) || 1;
    if (n < 1) n = 1;
    if (n > SLOT_MAX) n = SLOT_MAX;
    for (var bi2 = n; bi2 < SLOT_MAX; bi2++) {
      if (slots[bi2].streaming) {
        toast('还有会话在跑，先停止再减少并行数');
        return parallelLimit;
      }
    }
    try {
      if (bridge && bridge.setParallelSlots) n = parseInt(String(bridge.setParallelSlots(n)), 10) || n;
      else if (bridge && bridge.setPiPref) bridge.setPiPref('parallel_slots', String(n));
    } catch (e) {}
    parallelLimit = n;
    if (activeSlot >= n) switchSlot(0);
    for (var i = n; i < SLOT_MAX; i++) {
      if (slots[i].started || slots[i].rpcRunning) {
        try { if (bridge && bridge.stopRpcSlot) bridge.stopRpcSlot(i); } catch (e) {}
        slots[i].started = false;
        slots[i].rpcRunning = false;
        slots[i].streaming = false;
        slots[i].turnState = 'idle';
      }
    }
    renderSlotChips();
    return n;
  }
  function getParallelLimit() { return parallelLimit; }

  function curveReduced() {
    try { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function curveDraw(phase?) {
    if (!curveCtx || !curveCanvas) return;
    var w = curveCanvas.width || 36, h = curveCanvas.height || 36, c = w / 2;
    curveCtx.clearRect(0, 0, w, h);
    curveCtx.lineCap = 'round';
    curveCtx.lineJoin = 'round';
    curveCtx.fillStyle = curveColor;
    for (var i = 0; i < 58; i++) {
      var t = phase - i * 0.034;
      var r = 8.2 * (0.72 + 0.28 * Math.sin(t * 0.9)) * Math.cos(5 * t);
      var x = c + Math.cos(t) * r * 1.55;
      var y = c + Math.sin(t) * r * 1.55;
      var a = Math.pow(1 - i / 58, 1.65) * 0.88;
      curveCtx.globalAlpha = a;
      curveCtx.beginPath();
      curveCtx.arc(x, y, i < 3 ? 1.9 : 1.15, 0, Math.PI * 2);
      curveCtx.fill();
    }
    curveCtx.globalAlpha = 1;
    var headT = phase;
    var headR = 8.2 * (0.72 + 0.28 * Math.sin(headT * 0.9)) * Math.cos(5 * headT);
    var hx = c + Math.cos(headT) * headR * 1.55;
    var hy = c + Math.sin(headT) * headR * 1.55;
    curveCtx.shadowColor = curveColor;
    curveCtx.shadowBlur = 5;
    curveCtx.beginPath();
    curveCtx.arc(hx, hy, 2.1, 0, Math.PI * 2);
    curveCtx.fill();
    curveCtx.shadowBlur = 0;
  }
  function curveStart() {
    if (!curveCanvas || !curveCtx) return;
    curveCanvas.classList.add('on');
    if (curveOn) return;
    try { curveColor = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#3482ff'; } catch (e) {}
    if (curveReduced()) { curveDraw(1.2); return; }
    curveOn = true;
    curveLast = (window.performance && performance.now) ? performance.now() : Date.now();
    var lastDraw = 0;
    function frame(now?) {
      if (!curveOn) return;
      if (document.hidden) { curveRaf = requestAnimationFrame(frame); return; }
      // 36px 的小装饰不需要跟着屏幕刷新率跑：20fps 足够顺滑，
      // 主线程每帧省下的时间留给流式正文。
      if (now - lastDraw >= 50) {
        var dt = Math.min(96, now - curveLast);
        curveLast = now;
        lastDraw = now;
        curvePhase += dt / 1200 * Math.PI * 2;
        curveDraw(curvePhase);
      }
      curveRaf = requestAnimationFrame(frame);
    }
    curveRaf = requestAnimationFrame(frame);
  }
  function curveStop() {
    curveOn = false;
    if (curveRaf) { try { cancelAnimationFrame(curveRaf); } catch (e) {} curveRaf = 0; }
    if (curveCanvas) curveCanvas.classList.remove('on');
  }
  var modelName = $('modelName');
  var modelBtn = $('modelBtn');
  var termPage = $('termPage');
  var toastEl = $('toast');

  // ---------------- basics ----------------
  function esc(s?) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function b64decodeUtf8(b64?) {
    var bin = atob(b64);
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(u);
  }

  function b64encodeUtf8(str?) {
    var u = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
    return btoa(bin);
  }

  function md(text?) {
    try {
      return DOMPurify.sanitize(marked.parse(String(text || '')));
    } catch (e) {
      return esc(text).replace(/\n/g, '<br>');
    }
  }

  function decorateCodeBlocks(root?) {
    if (!root || !root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll('pre'), function (pre?) {
      if (pre.closest && pre.closest('.code-shell')) return;
      if (pre.querySelector('.code-copy')) return;
      var codeEl = pre.querySelector('code');
      var langName = 'code';
      try {
        var cm = (codeEl && codeEl.className ? String(codeEl.className) : '').match(/language-([\w+-]+)/);
        if (cm) langName = cm[1];
      } catch (e) {}
      var shell = document.createElement('div');
      shell.className = 'code-shell';
      var head = document.createElement('div');
      head.className = 'code-head';
      var lang = document.createElement('span');
      lang.className = 'code-lang';
      var codeText = codeEl ? String(codeEl.textContent || '') : '';
      var lineCount = codeText ? codeText.split('\n').length : 0;
      lang.textContent = langName + (lineCount ? ' · ' + lineCount + ' 行' : '');
      var wrapBtn = document.createElement('button');
      wrapBtn.type = 'button';
      wrapBtn.className = 'code-wrap';
      wrapBtn.textContent = '换行';
      wrapBtn.addEventListener('click', function (ev?) {
        ev.preventDefault();
        ev.stopPropagation();
        var on = pre.classList.toggle('wrapped');
        wrapBtn.textContent = on ? '不换行' : '换行';
      });
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', function (ev?) {
        ev.preventDefault();
        ev.stopPropagation();
        var clone = pre.cloneNode(true);
        var b = clone.querySelector('.code-copy');
        if (b) b.parentNode.removeChild(b);
        var code = clone.querySelector('code');
        var text = code ? code.textContent : clone.textContent;
        try {
          if (bridge && bridge.copyText) bridge.copyText(text || '');
          btn.classList.add('copied');
          btn.textContent = '已复制';
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () { btn.classList.remove('copied'); btn.textContent = '复制'; }, 1200);
          toast('代码已复制');
        } catch (e) { toast('复制失败'); }
      });
      head.appendChild(lang);
      head.appendChild(wrapBtn);
      head.appendChild(btn);
      var parent = pre.parentNode;
      if (!parent) return;
      parent.insertBefore(shell, pre);
      shell.appendChild(head);
      shell.appendChild(pre);
    });
    // 表格：包一层 .table-shell 并加“复制”按钮（输出 TSV）
    // 历史消息是先在离屏节点上渲染再插入 #chat 的，所以 .text 根也算聊天内容
    var chatRoot = !!(root.closest && root.closest('#chat')) ||
      !!(root.classList && root.classList.contains('text'));
    if (!chatRoot) return;
    Array.prototype.forEach.call(root.querySelectorAll('table'), function (table?) {
      if (table.closest && table.closest('.table-shell')) return;
      if (table.querySelector('.table-copy')) return;
      var shell = document.createElement('div');
      shell.className = 'table-shell';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'table-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', function (ev?) {
        ev.preventDefault();
        ev.stopPropagation();
        var rows: any[] = [];
        Array.prototype.forEach.call(table.querySelectorAll('tr'), function (tr?) {
          var cells: any[] = [];
          Array.prototype.forEach.call(tr.children, function (cell?) {
            if (!cell || (cell.tagName !== 'TD' && cell.tagName !== 'TH')) return;
            cells.push(String(cell.textContent || '').replace(/\s+/g, ' ').trim());
          });
          if (cells.length) rows.push(cells.join('\t'));
        });
        var tsv = rows.join('\n');
        try {
          if (bridge && bridge.copyText) bridge.copyText(tsv);
          btn.classList.add('copied');
          btn.textContent = '已复制';
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () { btn.classList.remove('copied'); btn.textContent = '复制'; }, 1200);
          toast('表格已复制');
        } catch (e) { toast('复制失败'); }
      });
      var parent = table.parentNode;
      if (!parent) return;
      parent.insertBefore(shell, table);
      shell.appendChild(btn);
      shell.appendChild(table);
    });
  }

  // PR4 触感：全应用只走这一个入口，复用现有 navigator.vibrate(8)，
  // 不新增权限、不做逐 token 震动；60ms 节流避免连点叠成持续震。
  var hapticAt = 0;
  function haptic(kind?) {
    try {
      if (typeof navigator === 'undefined' || !navigator.vibrate) return;
      var now = Date.now();
      if (now - hapticAt < 60) return;
      hapticAt = now;
      // 菜单展开 8ms、选中/复制成功 8ms、长按 12ms、二元切换 6ms。
      navigator.vibrate(kind === 'long' ? 12 : (kind === 'toggle' ? 6 : 8));
    } catch (e) {}
  }
  window.piHaptic = haptic;

  var toastTimer = 0, toastOutTimer = 0;
  function toast(msg?) {
    // 复制成功等反馈由 toast 承载，统一给一次短震；不逐 token 震。
    if (/已复制|复制成功|CSV 已复制/.test(String(msg || ''))) haptic('confirm');
    var t = String(msg == null ? '' : msg).trim();
    // Runtime/plugin noise must never cover the composer with a wall of text.
    if (!t || /^motus:|pi-config failed|Session switch cancelled/i.test(t)) return;
    try { t = trText(t); } catch (e) {}
    if (t.length > 160) t = t.slice(0, 157) + '…';
    toastEl.textContent = t;
    toastEl.classList.remove('hidden', 'out');
    clearTimeout(toastTimer);
    clearTimeout(toastOutTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('out');
      toastOutTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, 170);
    }, 2200);
  }

  // 状态行只有一行（#statusText 是 nowrap + ellipsis），文案一律压到 5 个字以内：
  // 多一个字就要么被省略号吃掉，要么把 chip 挤到下一行 —— 两种情况都难看。
  // 原生 boot 阶段的长句子在这里统一收敛，完整句子仍会经 addBootNotice 进聊天区。
  /**
   * 原生 boot 文案 → 短标签。写成对象数组而不是 [正则, 文案] 二元组：
   * 二元组会被 TS 推断成 (string | RegExp)[]，`.test()` 直接报 TS2339。
   */
  var STATUS_SHORT: {re: RegExp, short: string}[] = [
    { re: /准备本地运行时/, short: '准备运行时' },
    { re: /仍在启动/, short: '仍在启动' },
    { re: /已就绪.*Shell/i, short: '启动 Shell' },
    { re: /已就绪/, short: '启动 Pi' },
    { re: /进程已启动/, short: '等待输出' },
    { re: /正在登录/, short: '登录中' },
    { re: /正在安装/, short: '安装中' },
    { re: /正在校验/, short: '校验中' },
    { re: /正在下载/, short: '下载中' },
    { re: /正在解压/, short: '解压中' }
  ];
  /**
   * 把任意状态文案收敛成一行放得下的短标签（≤5 字）。
   * 原生 boot 的长句子（「本地运行时已就绪，正在启动 Pi…」）会在这里换掉；
   * 完整句子仍照原样进聊天区的 boot 通知，所以信息没丢。
   */
  function shortStatus(text: string): string {
    var s = String(text || '').replace(/[\s…\.]+$/, '').trim();
    for (var i = 0; i < STATUS_SHORT.length; i++) {
      if (STATUS_SHORT[i].re.test(s)) return STATUS_SHORT[i].short;
    }
    return s;
  }

  /**
   * 写状态行。statusLine 只允许一行：
   *   #statusText  状态标签，≤5 字
   *   #statusTimer 秒数（可选，例如「12s」），跟标签分开放
   * 两者合起来在窄屏上仍然会超宽，所以秒数单独一个元素、单独省略。
   */
  function setStatus(kind?,  text?,  secs?) {
    if (!isVisibleSlot()) {
      var sl = slots[renderSlot];
      sl.statusKind = kind || '';
      sl.statusText = text || '';
      sl.statusSecs = secs || 0;
      return;
    }
    statusDot.className = kind || '';
    statusText.textContent = shortStatus(text);
    if (uiLangCode() !== 'zh-CN') { try { statusText.textContent = trText(statusText.textContent); } catch (e) {} }
    statusText.title = text || '';
    if (statusTimer) {
      var hasSecs = secs != null && secs > 0;
      statusTimer.textContent = hasSecs ? fmtElapsed(secs * 1000) : '';
      statusTimer.classList.toggle('hidden', !hasSecs);
    }
    if (statusLine) statusLine.classList.toggle('busy', kind === 'busy');
    if (kind === 'busy') curveStart(); else curveStop();
  }

  var GREETINGS = [
    { t: '有什么要做的？', s: '文件、命令和会话都留在这台设备。' },
    { t: '今天想让我做什么？', s: '本地工作区随时可用，改文件、跑脚本都行。' },
    { t: '说个想法，我来动手', s: '读代码、写脚本、查资料，都能直接开工。' },
    { t: '交给我吧', s: '先看再改，改完验证，进度都在聊天里。' },
    { t: '从哪儿开始？', s: '丢个文件、贴段报错，或者描述你想做的事。' },
    { t: '我在，随时可以开始', s: '不确定怎么描述也没关系，说个大概就行。' }
  ];
  var HINT_POOL = [
    '看看这个项目里有什么', '解释一下当前的目录结构', '帮我写一个 Python 脚本',
    '把这段报错的原因讲清楚', '给这个文件补上注释', '写个小工具处理这批文件',
    '搜一下最新的资料并总结', '把这个脚本改成更好读的版本', '检查这份代码有没有坑',
    '帮我整理一份说明文档', '统计这个目录里的文件情况', '把这个表格转成别的格式'
  ];
  function pickRandom(arr?,  n?,  avoid?) {
    var pool = arr.filter(function (x?) { return avoid == null || x !== avoid; });
    var out: any[] = [];
    while (out.length < n && pool.length) {
      var i = Math.floor(Math.random() * pool.length);
      out.push(pool.splice(i, 1)[0]);
    }
    return out;
  }
  var lastGreeting = null;
  function randomizeEmpty() {
    var g = pickRandom(GREETINGS, 1, lastGreeting)[0] || GREETINGS[0];
    lastGreeting = g;
    var title = empty.querySelector('.empty-title');
    var sub = empty.querySelector('.empty-sub');
    if (title) title.textContent = g.t;
    if (sub) sub.textContent = g.s;
    var hints = empty.querySelector('.hints');
    if (hints) {
      hints.innerHTML = '';
      pickRandom(HINT_POOL, 3).forEach(function (h?) {
        var b = document.createElement('button');
        b.className = 'hint';
        b.setAttribute('data-hint', h);
        b.textContent = h;
        hints.appendChild(b);
      });
    }
  }
  function setEmptyVisible(show?) {
    if (!isVisibleSlot()) return;
    if (show) {
      var wasHidden = empty.classList.contains('hidden');
      empty.classList.remove('hidden');
      if (wasHidden) { try { randomizeEmpty(); } catch (e) {} }
    } else empty.classList.add('hidden');
    if (show) { try { renderHome(); } catch (e) {} }
  }

  var homeCache = { at: 0, sessions: [], files: [] };
  function invalidateHome() { homeCache.at = 0; }
  function renderHome(force?) {
    var resume = $('homeResume');
    if (!resume) return;
    if (force || Date.now() - homeCache.at > 10000) {
      try { homeCache.sessions = JSON.parse(listSessionsCached(false)); } catch (e) { homeCache.sessions = []; }
      try { homeCache.files = JSON.parse((bridge && bridge.listRecentFiles && bridge.listRecentFiles()) || '[]'); } catch (e) { homeCache.files = []; }
      homeCache.at = Date.now();
    }
    var sessions = homeCache.sessions;
    if (sessions.length) {
      var s = sessions[0];
      resume.querySelector('b').textContent = sessionDisplayName(s) || '未命名会话';
      resume.querySelector('small').textContent = drawerWhen(s.time);
      resume._session = s.path;
    } else {
      resume.querySelector('b').textContent = '新建对话';
      resume.querySelector('small').textContent = '还没有历史会话';
      resume._session = '';
    }
    var n = 0;
    try {
      var rec = JSON.parse(localStorage.getItem('tau.today.v2') || '{}');
      n = rec && rec.day === localDayKey() ? (Number(rec.n) || 0) : 0;
    } catch (e) { n = 0; }
    var usage = $('homeUsage');
    if (usage) {
      usage.querySelector('b').textContent = n ? fmtTokensCN(n) : '0';
      usage.querySelector('small').textContent = n ? '今日 tokens' : '今天还没有用量';
    }
    var files = homeCache.files;
    var hf = $('homeFiles');
    if (hf) {
      if (files.length) {
        hf.querySelector('b').textContent = files.length + ' 个';
        hf.querySelector('small').textContent = (files[0].name || files[0].path || '').split('/').pop();
      } else {
        hf.querySelector('b').textContent = '工作区';
        hf.querySelector('small').textContent = '浏览项目文件';
      }
    }
    var busy = 0, firstBusy = -1;
    for (var i = 0; i < SLOT_MAX; i++) {
      if (slotBusy(slots[i])) { busy++; if (firstBusy < 0) firstBusy = i; }
    }
    var ht = $('homeTasks');
    if (ht) {
      ht.querySelector('b').textContent = String(busy);
      ht.querySelector('small').textContent = busy ? '点一下切过去' : '全部空闲';
      ht._slot = firstBusy;
    }
  }

  function updateSendBtn() {
    if (!sendBtn || !isVisibleSlot()) return;
    var hasText = !!String((input && input.value) || '').trim();
    var hasImgs = !!(S.images && S.images.length);
    sendBtn.disabled = !hasText && !hasImgs;
  }
  var workNotifyAt = 0;
  function notifyWork(text?,  force?) {
    var now = Date.now();
    if (!force && now - workNotifyAt < 1500) return;
    workNotifyAt = now;
    try { if (bridge && bridge.workStatus) bridge.workStatus(text); } catch (e) {}
  }

  // ---- Live Updates（Android 16 状态栏进度胶囊） ----
  // 只给「真的会跑很久」的事情开：工具调用、编译、下载。普通聊天不发，
  // 否则每次回复都弹一条胶囊，反而比没有更烦。
  // percent < 0 = 不确定进度（还在跑、不知道总量）。
  var progressAt = 0;
  var progressText = '';
  function workProgress(text?,  percent?) {
    var now = Date.now();
    var t = String(text || '').trim();
    // 文案没变就限流到 4 秒一次：工具执行期间 update 事件很密，每秒推一条
    // 通知会让状态栏一直闪，而且没有新信息。
    if (t === progressText && now - progressAt < 4000) return;
    progressAt = now;
    progressText = t;
    try {
      if (bridge && bridge.workProgress) bridge.workProgress(t, typeof percent === 'number' ? percent : -1);
    } catch (e) {}
  }
  function workProgressDone() {
    progressText = '';
    try { if (bridge && bridge.workProgressDone) bridge.workProgressDone(); } catch (e) {}
  }
  var LONG_TOOLS = {
    bash: '正在运行命令', build: '正在编译', edit: '正在改文件', write: '正在写文件',
    read: '正在读文件', grep: '正在搜索代码', find: '正在查找文件',
  };
  function toolProgressText(name?) {
    var n = String(name || '');
    var label = LONG_TOOLS[n];
    if (label) return label + '：' + n;
    return '正在运行 ' + (n || '工具');
  }
  function anySlotStreaming(except?) {
    for (var i = 0; i < SLOT_MAX; i++) {
      if (i === except) continue;
      if (slots[i] && slots[i].streaming) return true;
    }
    return false;
  }
  function setSendStop(stop?,  slot?) {
    var visible = slot === undefined || slot === activeSlot;
    var was = S.streaming;
    S.streaming = !!stop;
    // Slots feed the queue hint and wake-lock scan; update this one now so a
    // settled turn does not leave "插入当前轮" on screen until the next repaint.
    var liveSlot = slot === undefined ? activeSlot : slot;
    if (slots[liveSlot]) slots[liveSlot].streaming = !!stop;
    // Wake lock is global: keep it while any slot is still generating, not
    // only while the visible one is. A background slot ending must not let
    // the foreground turn lose its keep-awake.
    try {
      if (bridge && bridge.setAwake) {
        bridge.setAwake(!!stop || anySlotStreaming(slot === undefined ? -1 : slot));
      }
    } catch (e) {}
    try { updateQueueHint(); } catch (e) {}
    if (!visible || !isVisibleSlot()) return;
    // Send and stop are separate controls: sending during a turn inserts or
    // queues, while the red square is the only way to abort.
    if (stopBtn) stopBtn.classList.toggle('hidden', !stop);
    if (sendKeys) sendKeys.classList.toggle('has-stop', !!stop);
    updateSendBtn();
    if (!stop && was) {
      sendBtn.classList.remove('pop');
      void sendBtn.offsetWidth;
      sendBtn.classList.add('pop');
    }
  }

  var scrollRafId = 0;
  var scrollHeightSeen = 0;
  // Once the reader scrolls away from the bottom, streaming must stop
  // following until they come back or send a new message. This is what makes
  // "scroll up to read, get yanked down, scroll up again" stop for good.
  var followBottom = true;
  var lastScrollTop = 0;
  function resetScrollAnchor() {
    scrollHeightSeen = 0;
    followBottom = true;
    lastScrollTop = 0;
  }
  var userScrollAt = 0;
  var chatTouchActive = false;
  function watchChatFollow() {
    if (!chatScroll) return;
    function markUserScroll() { userScrollAt = Date.now(); }
    chatScroll.addEventListener('touchstart', function () { chatTouchActive = true; userScrollAt = Date.now(); }, { passive: true });
    chatScroll.addEventListener('touchmove', function () { chatTouchActive = true; userScrollAt = Date.now(); }, { passive: true });
    ['touchend', 'touchcancel'].forEach(function (ev?) {
      chatScroll.addEventListener(ev, function () { chatTouchActive = false; userScrollAt = Date.now(); }, { passive: true });
    });
    chatScroll.addEventListener('wheel', markUserScroll, { passive: true });
    // 几何量（scrollHeight/clientHeight）会强制同步布局。滚动事件一秒几十次，
    // 每次都读三个量 = 每秒几十次 ForcedStyleAndLayout，正是掉帧的主因。
    // 改成：事件只记时间戳并排一个 rAF，几何量在那一帧里读一次。
    var scrollRafPending = 0;
    chatScroll.addEventListener('scroll', function () {
      userScrollAt = Date.now();
      if (scrollRafPending) return;
      scrollRafPending = requestAnimationFrame(function () {
        scrollRafPending = 0;
        onChatScrollFrame();
      });
    }, { passive: true });
    function onChatScrollFrame() {
      var st = chatScroll.scrollTop;
      var dist = chatScroll.scrollHeight - st - chatScroll.clientHeight;
      // 用户自己在拖：只要往上滑了哪怕一点就立刻停止自动跟随。以前要滑出 80px
      // 才算“离开底部”，而流式输出每帧都会把 scrollTop 写回底部，手指根本拖不出
      // 那 80px，于是表现为“一往下拉就被硬拽回去”。
      var touching = chatTouchActive || Date.now() - userScrollAt < 600;
      if (touching && st < lastScrollTop - 1) {
        followBottom = false;
      } else if (dist < (touching ? 24 : 80)) {
        // 没在拖时（键盘/布局调整）保持原来的 80px 宽容；拖到底了才自动恢复跟随
        followBottom = true;
      }
      lastScrollTop = st;
      updateJumpButton();
      // The native dock's glass refracts a bitmap of the page. It used to be
      // recaptured only when a turn ended, so the material sat frozen over
      // minutes of streaming. Recapture once the list settles; NativeDock
      // already throttles to one capture per 240 ms and reuses the bitmap.
      // 底栏玻璃的底图是 web.draw() 整页软件渲染 —— 滚动中每 260ms 抓一次
      // 等于在主线程反复重绘整个页面，这就是「底栏滑动卡」的直接原因。
      // 滚动过程中不抓（玻璃下的内容在快速滚动时本来就模糊得看不出差别），
      // 停手 400ms 后再抓一帧，让玻璃跟上最终画面。
      if (Date.now() - dockRefreshAt > 400) {
        dockRefreshAt = Date.now();
        if (dockRefreshTimer) clearTimeout(dockRefreshTimer);
        dockRefreshTimer = setTimeout(function () {
          dockRefreshTimer = 0;
          try { if (bridge && bridge.dockRefresh) bridge.dockRefresh(); } catch (e) {}
        }, 400);
      }
    }
  }
  var dockRefreshAt = 0;
  var dockRefreshTimer = 0;

  // Inner scroll areas (the thinking window, expanded tool groups) follow new
  // output independently. Scrolling one up stops it until the user returns or
  // presses the jump button.
  function installScrollFollow(el?) {
    if (!el || el._followInstalled) return;
    el._followInstalled = true;
    el._follow = true;
    el._followLastTop = el.scrollTop || 0;
    var rafPending = 0;
    el.addEventListener('scroll', function () {
      if (rafPending) return;
      rafPending = requestAnimationFrame(function () { rafPending = 0; innerFrame(); });
    }, { passive: true });
    function innerFrame() {
      var dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 24) el._follow = true;
      else if (dist > 80 && el.scrollTop < el._followLastTop - 2) el._follow = false;
      el._followLastTop = el.scrollTop;
      var card = el.closest ? el.closest('.thinking') : null;
      var jb = card && card.querySelector('.think-jump');
      if (jb) jb.classList.toggle('hidden', el._follow !== false);
      // 展开的工具详情（参数/输出代码）自己的 260px 滚动体：不在底部时显示小 ↓
      var tool = el.closest ? el.closest('.tool') : null;
      var tjb = tool && tool.querySelector('.tool-jump');
      if (tjb) tjb.classList.toggle('hidden', el._follow !== false);
      if (!tool) {
        var tg = el.closest ? el.closest('.tool-group') : null;
        var tj = tg && tg.querySelector('.tg-jump');
        if (tj) tj.classList.toggle('hidden', el._follow !== false);
      }
    }
  }
  function followScrollEl(el?) {
    if (!el || el._follow === false) return;
    el.scrollTop = el.scrollHeight;
  }
  function updateJumpButton() {
    var b = $('jumpBottom');
    if (!b) return;
    b.classList.toggle('hidden', followBottom);
  }
  function jumpToBottom() {
    // Chat-level only; the thinking window has its own arrow so the two never
    // fight over what "回到底部" means.
    followBottom = true;
    scrollHeightSeen = 0;
    lastScrollTop = chatScroll ? chatScroll.scrollTop : 0;
    scrollBottom(true);
    updateJumpButton();
  }

  function scrollBottom(force?) {
    // 后台会话的流式输出不能把当前可见会话滚走
    if (!isVisibleSlot()) return;
    if (force) followBottom = true;
    if (!followBottom) { updateJumpButton(); return; }
    // 手指还按在聊天区上时不抢滚动：等用户松手/滑回底部再说
    if (chatTouchActive && !force) return;
    // 每帧最多排一次滚动，流式输出时 delta 再多也只滚一帧
    if (scrollRafId) return;
    scrollRafId = requestAnimationFrame(function () {
      scrollRafId = 0;
      if (!followBottom) { updateJumpButton(); return; }
      if (chatTouchActive && !force) return;
      // 读一次高度就够：写完不要再读 scrollTop（那会再触发一次强制布局）。
      // 直接用它推算落地位置——内容比容器高时必然停在 h - clientHeight。
      var h = chatScroll.scrollHeight;
      if (!force && h < scrollHeightSeen - 40) scrollHeightSeen = h;
      else if (!force && h < scrollHeightSeen - 1) return;
      scrollHeightSeen = h;
      chatScroll.scrollTop = h;
      lastScrollTop = Math.max(0, h - chatScroll.clientHeight);
    });
  }

  function contentText(c?) {
    if (typeof c === 'string') return c;
    if (!Array.isArray(c)) return '';
    return c.filter(function (b?) { return b && b.type === 'text'; })
      .map(function (b?) { return b.text || ''; }).join('\n');
  }
  function contentImages(c?) {
    if (!Array.isArray(c)) return [];
    return c.filter(function (b?) { return b && b.type === 'image' && b.data; })
      .map(function (b?) { return { data: b.data, mimeType: b.mimeType || b.mime || 'image/jpeg', name: '' }; });
  }

  function pretty(v?) {
    try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); }
  }

  /**
   * 把内部绝对路径缩成能一眼看懂的短路径，避免在窄屏上被省略号吃掉关键信息。
   *
   *   /data/user/0/dev.tau/files/home/workspace/task-1221-130607
   *     → workspace/task-1221-130607
   *   /data/user/0/dev.tau/files/home/workspace
   *     → workspace
   *
   * 只缩前缀，保留最后两级（任务名是关键信息，不能截）。
   * 完整路径放进 title，长按/悬停仍能看到。
   */
  function shortPath(p?, keep?: number) {
    var s0 = String(p || '').trim();
    if (!s0) return '';
    var n = keep == null ? 2 : keep;
    // 去掉应用私有目录前缀
    var m = s0.match(/\/files\/home\/(.*)$/);
    var rest = m ? m[1] : s0.replace(/^\/+/, '');
    var parts = rest.split('/').filter(Boolean);
    if (parts.length > n) parts = parts.slice(-n);
    return parts.join('/');
  }
  window.piShortPath = shortPath;

  // ---------------- artifacts (files this task produced) ----------------
  function artifactKey() { return 'tau.artifacts.' + (S.sessionFile || 'current'); }
  function artifactAbsPath(p?) {
    p = String(p || '').trim();
    if (!p) return '';
    if (p.indexOf('file://') === 0) p = p.slice(7);
    // The model often writes ~/workspace/test.pdf. Map that onto the real
    // workspace root instead of creating a literal "~" directory.
    if (p.indexOf('~/') === 0) {
      p = p.slice(2);
      if (p.indexOf('workspace/') === 0) p = p.slice('workspace/'.length);
    }
    if (p.indexOf('workspace/') === 0) p = p.slice('workspace/'.length);
    if (p.charAt(0) !== '/') {
      try {
        var ws = bridge && bridge.workspacePath ? bridge.workspacePath() : '';
        if (ws) p = ws.replace(/\/+$/, '') + '/' + p.replace(/^\.\//, '');
      } catch (e) {}
    }
    return p;
  }
  var ARTIFACT_TOOL_RE = /write|edit|patch|create|apply|move|copy|save|export|screenshot|snapshot|image|render|draw|bash|shell|exec|command/i;
  var ARTIFACT_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|pdf|docx?|xlsx?|pptx?|zip|apk|md|html?|txt|csv|json|ya?ml|py|js|mjs|ts|tsx|java|kt|c|cc|cpp|h|hpp|go|rs|sh|sql|log)$/i;
  function isArtifactPath(p?) { return ARTIFACT_EXT_RE.test(String(p || '')); }
  var CODE_ARTIFACT_RE = /\.(py|pyw|sh|bash|zsh|js|mjs|cjs|ts|tsx|jsx|c|cc|cpp|cxx|h|hpp|go|rs|java|kt|kts|rb|php|lua|sql)$/i;
  function isCodeArtifact(p?) { return CODE_ARTIFACT_RE.test(String(p || '')); }
  function artifactExists(p?) {
    if (!bridge || !bridge.fileExists) return true;
    try { return !!bridge.fileExists(artifactAbsPath(p)); } catch (e) { return false; }
  }
  function deliverableArtifacts(arr?) {
    var list = Array.isArray(arr) ? arr : [];
    // "产出文件" is for deliverables. Scripts/source stay in the tool details;
    // a PDF job must never surface md2pdf.py as its product.
    return list.filter(function (p?) { return !isCodeArtifact(p); }).slice(0, 12);
  }
  function toolArtifactPath(name?,  args?) {
    if (!args) return '';
    var nm = String(name || '');
    var p = args.path || args.file || args.filePath || args.file_path || args.target || args.output || args.filename || '';
    var abs = artifactAbsPath(p);
    if (!abs && /bash|shell|exec|command/i.test(nm) && args.command) {
      // 从命令里找产物：覆盖 `> "1点TXT"`（无扩展名、带引号、中文名）、
      // `>> file.md`、`tee x.pdf`、`cp src out.zip`、python/node 写文件。
      var cmd = String(args.command);
      var re = /(?:>>?|tee\s+|cp\s+\S+\s+|mv\s+\S+\s+|touch\s+|python3?\s+(?:-\w+\s+)?|node\s+)(["'`]?)([^\s"'`|;&]+)\1/gi;
      var all = [], m;
      while ((m = re.exec(cmd)) !== null) {
        var cand = m[2];
        if (!cand || cand === '>' || /^[-/]/.test(cand)) continue;
        if (all.indexOf(cand) < 0) all.push(cand);
      }
      // 兜底：任何看起来像文件名的 token（含中文名 + 大写扩展名）
      var bare = /(?:^|[\s"'`=])([\w一-鿿.-]+\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|pptx?|zip|apk|md|html?|txt|csv|json|ya?ml|py|js|ts|java|kt|c|cc|cpp|go|rs|sh|log))/gi;
      while ((m = bare.exec(cmd)) !== null) if (all.indexOf(m[1]) < 0) all.push(m[1]);
      var deliver = all.filter(function (x?) { return !isCodeArtifact(x); });
      var pick = deliver.length ? deliver[0] : (all.length ? all[0] : '');
      if (pick) abs = artifactAbsPath(pick);
    }
    if (!abs) return '';
    if (ARTIFACT_TOOL_RE.test(nm) || isArtifactPath(abs)) return abs;
    return '';
  }
  function artifactsForMessage(msg?) {
    var out: any[] = [];
    (msg && msg.content || []).forEach(function (b?) {
      if (!b) return;
      if (b.type === 'toolCall') {
        var p = toolArtifactPath(b.name, b.arguments);
        if (p && out.indexOf(p) < 0) out.push(p);
      } else if (b.type === 'text' && b.text) {
        // The final answer often names the file even when the tool call only
        // ran a generator script. Pick those paths up as artifacts too.
        var re = /(?:~\/|\/)[^\s"'`|;&<>]+\.(?:png|jpe?g|gif|webp|bmp|svg|pdf|docx?|xlsx?|pptx?|zip|apk|md|html?|txt|csv|json|ya?ml|py|js|ts|java|kt|c|cc|cpp|h|go|rs|sh|log)/gi;
        var m;
        while ((m = re.exec(String(b.text))) !== null) {
          var abs = artifactAbsPath(m[0]);
          if (abs && out.indexOf(abs) < 0) out.push(abs);
        }
        var bare = /\b[\w.-]+\.(?:pdf|docx?|xlsx?|pptx?|zip|apk|png|jpe?g|gif|webp)\b/gi;
        while ((m = bare.exec(String(b.text))) !== null) {
          var abs2 = artifactAbsPath(m[0]);
          if (abs2 && out.indexOf(abs2) < 0) out.push(abs2);
        }
      }
    });
    return deliverableArtifacts(out.filter(artifactExists));
  }
  // The action row is built before later tool loops run; add the entry later
  // without tearing down the existing buttons.
  /**
   * 在回复操作行末尾写「本轮用时」。位置放在产出文件同一排的最右侧，
   * 弱化成 10.5px 的等宽小字 —— 用户要求「哪里美观哪里来」，
   * 这里既不占按钮位，也不打断阅读。
   *
   * 只在一轮真的跑过（≥1s）时出现；回放历史时从消息时间戳推算，
   * 拿不到就干脆不显示，而不是写个假的 0s。
   */
  function markElapsed(el?,  ms?) {
    if (!el) return;
    var row = el.querySelector('.msg-actions');
    if (!row) return;
    var secs = Math.round((Number(ms) || 0) / 1000);
    if (!(secs > 0)) return;
    var tag = row.querySelector('.msg-elapsed');
    if (!tag) {
      tag = document.createElement('span');
      tag.className = 'msg-elapsed';
      row.appendChild(tag);
    }
    tag.textContent = fmtElapsed(ms);
    tag.title = trText('本轮用时') + ' ' + fmtElapsed(ms);
  }

  function ensureArtifactAction(el?) {
    if (!el || !el._artifacts || !el._artifacts.length) return;
    var row = el.querySelector('.msg-actions');
    if (!row) return;
    if (row.querySelector('[data-artifacts]')) return;
    // Older rows were built before the marker existed; detect by label too.
    var kids = row.querySelectorAll('.msg-act.has-label');
    for (var i = 0; i < kids.length; i++) {
      if ((kids[i].textContent || '').indexOf('产出文件') >= 0) {
        kids[i].setAttribute('data-artifacts', '1');
        return;
      }
    }
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'msg-act has-label';
    b.setAttribute('data-artifacts', '1');
    b.innerHTML = icon('file') + '<span>产出文件</span>';
    // 「产出文件」列出整个对话生成的文件（不是只这条消息的）
    b.addEventListener('click', function () { openArtifacts(); });
    row.appendChild(b);
  }
  function recordArtifact(p?) {
    try {
      if (!p || isCodeArtifact(p) || !artifactExists(p)) return;
      var k = artifactKey();
      if (S.sessionFile) {
        var arr = JSON.parse(localStorage.getItem(k) || '[]');
        if (!Array.isArray(arr)) arr = [];
        if (arr.indexOf(p) < 0) {
          arr.push(p);
          if (arr.length > 200) arr.shift();
          localStorage.setItem(k, JSON.stringify(arr));
        }
      } else {
        // The session file is created by the first prompt; keep this turn's
        // list in memory and flush it once get_state reports the path.
        if (!S.pendingArtifacts) S.pendingArtifacts = [];
        if (S.pendingArtifacts.indexOf(p) < 0) S.pendingArtifacts.push(p);
      }
      // Attach the file list to the assistant card that produced it, so the
      // reply's action row can offer "产出文件" right where the user expects.
      // Tool events can arrive before the assistant bubble exists; create it.
      if (!S.current && S.streaming) { try { startAssistant(); } catch (e) {} }
      if (S.current && S.current.el) {
        if (!S.current.artifacts) S.current.artifacts = [];
        if (S.current.artifacts.indexOf(p) < 0) S.current.artifacts.push(p);
        S.current.el._artifacts = S.current.artifacts;
        ensureArtifactAction(S.current.el);
        addChatImage(p, S.current.body);
      }
      if (!document.getElementById('artifactSheet').classList.contains('hidden')) renderArtifacts();
    } catch (e) {}
  }
  /** 历史回放时把消息里的产出并进会话级清单（时间正序，去重）。 */
  function noteSessionArtifact(p?) {
    try {
      if (!p || isCodeArtifact(p) || !S.sessionFile) return;
      var k = artifactKey();
      var arr = JSON.parse(localStorage.getItem(k) || '[]');
      if (!Array.isArray(arr)) arr = [];
      if (arr.indexOf(p) < 0) {
        arr.push(p);
        if (arr.length > 200) arr.shift();
        localStorage.setItem(k, JSON.stringify(arr));
      }
    } catch (e) {}
  }
  function flushPendingArtifacts() {
    try {
      var pend = S.pendingArtifacts;
      if (!S.sessionFile || !pend || !pend.length) return;
      var k = artifactKey();
      var arr = JSON.parse(localStorage.getItem(k) || '[]');
      if (!Array.isArray(arr)) arr = [];
      pend.forEach(function (p?) { if (arr.indexOf(p) < 0) arr.push(p); });
      if (arr.length > 200) arr = arr.slice(0, 200);
      localStorage.setItem(k, JSON.stringify(arr));
      S.pendingArtifacts = [];
    } catch (e) {}
  }
  /**
   * 从工作目录直接扫本轮新写的文件。这是产出文件的权威来源 ——
   * 不猜工具命令、不猜文件名。`1点TXT` 这种没有扩展名的中文名也能识别。
   */
  var turnArtifactSince = 0;
  function scanTurnArtifacts(slot?) {
    if (!bridge || !bridge.recentTaskFiles) return [];
    var since = turnArtifactSince || (Date.now() - 24 * 3600 * 1000);
    var arr: any[] = [];
    try { arr = JSON.parse(bridge.recentTaskFiles(slot == null ? activeSlot : slot, since) || '[]'); } catch (e) { return []; }
    var out: any[] = [];
    for (var i = 0; i < arr.length; i++) {
      var p = arr[i] && arr[i].path;
      if (p && !isCodeArtifact(p) && out.indexOf(p) < 0) out.push(p);
    }
    // 扫到就把时间戳推到最后一个文件，下一轮不会把旧文件再算一次。
    if (arr.length && arr[arr.length - 1].time) turnArtifactSince = Number(arr[arr.length - 1].time) + 1;
    return out;
  }
  function renderArtifacts(list?) {
    var box = $('artifactList');
    if (!box) return;
    var arr = Array.isArray(list) ? list.slice() : null;
    if (!arr) {
      arr = [];
      try { arr = JSON.parse(localStorage.getItem(artifactKey()) || '[]'); } catch (e) {}
    }
    var allArr = arr;
    arr = arr.filter(function (p?) { return !isCodeArtifact(p); }).filter(artifactExists);
    if (arr.length !== allArr.length && !Array.isArray(list)) {
      try { localStorage.setItem(artifactKey(), JSON.stringify(arr)); } catch (e) {}
    }
    box.innerHTML = '';
    var title = document.querySelector('#artifactSheet .sheet-title');
    if (title) title.textContent = arr.length ? ('产出文件 · ' + arr.length) : '产出文件';
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'artifact-empty';
      d.innerHTML = '<b>还没有产出文件</b><span>让 Pi 写文件、改代码后，文件会出现在这里。</span>';
      box.appendChild(d);
      return;
    }
    arr.forEach(function (p?) {
      var path = String(p || '');
      var name = path.split('/').pop() || path;
      var ext = (name.indexOf('.') > 0 ? name.split('.').pop() : '').toUpperCase().slice(0, 5);
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'artifact-card';
      var ico = document.createElement('span');
      ico.className = 'artifact-card-ico';
      ico.setAttribute('data-ext', ext || 'FILE');
      ico.innerHTML = '<svg class="icon"><use href="#i-file"></use></svg>';
      var main = document.createElement('span');
      main.className = 'artifact-card-main';
      var nm = document.createElement('b');
      nm.textContent = name;
      var sub = document.createElement('small');
      sub.textContent = path;
      main.appendChild(nm); main.appendChild(sub);
      var kind = document.createElement('span');
      kind.className = 'artifact-card-kind';
      kind.textContent = ext || 'FILE';
      var ch = document.createElement('span');
      ch.className = 'artifact-card-chev';
      ch.textContent = String.fromCharCode(8250);
      b.appendChild(ico); b.appendChild(main); b.appendChild(kind); b.appendChild(ch);
      b.addEventListener('click', function () {
        closeArtifacts();
        // Preview straight over the chat; do not reload the file browser root,
        // or Back would dump the user there.
        closeDrawer();
        closeSheet();
        S.mode = 'files';
        $('filesPage').classList.remove('hidden');
        $('filePreview').classList.add('hidden');
        openPreview(path, 'chat');
      });
      box.appendChild(b);
    });
  }
  function openArtifacts(list?) {
    closeDrawer();
    renderArtifacts(Array.isArray(list) ? list : null);
    showSheetLayer($('artifactSheet'), $('artifactScrim'));
  }
  function closeArtifacts() {
    hideSheetLayer($('artifactSheet'), $('artifactScrim'));
  }

  function isImagePath(p?) {
    return /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(String(p || ''));
  }
  function isVideoPath(p?) {
    return /\.(mp4|m4v|webm|mkv|mov|3gp|ts|avi)$/i.test(String(p || ''));
  }
  function isAudioPath(p?) {
    return /\.(mp3|m4a|wav|ogg|opus|flac|aac|amr)$/i.test(String(p || ''));
  }
  // A workspace file served over the loopback media server: the browser streams
  // it with Range requests, so a 1 GB video plays and seeks without ever being
  // copied into a JS string.
  var mediaUrlCache = Object.create(null);
  function mediaUrl(path?) {
    if (!path) return '';
    if (mediaUrlCache[path] !== undefined) return mediaUrlCache[path];
    var url = '';
    try {
      if (bridge && bridge.mediaUrl) url = String(bridge.mediaUrl(path) || '');
    } catch (e) { url = ''; }
    if (!url && /^https?:/i.test(path)) url = path;
    mediaUrlCache[path] = url;
    return url;
  }
  function mediaInfo(path?) {
    try {
      if (bridge && bridge.mediaInfo) return JSON.parse(bridge.mediaInfo(path) || '{}');
    } catch (e) {}
    return {};
  }
  function fmtDuration(ms?) {
    var s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    var m = Math.floor(s / 60), r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function resolveFilePath(p?) {
    try {
      if (window.AndroidBridge && window.AndroidBridge.resolveFile) {
        var r = window.AndroidBridge.resolveFile(p);
        if (r) return r;
      }
    } catch (e) {}
    return p;
  }
  var thumbCache = Object.create(null);
  var thumbCacheN = 0;
  function loadThumb(path?,  cb?,  force?) {
    if (!bridge) return;
    path = resolveFilePath(path);
    if (!path) return;
    if (force && thumbCache[path]) { delete thumbCache[path]; thumbCacheN = Math.max(0, thumbCacheN - 1); }
    if (thumbCache[path]) { cb(thumbCache[path]); return; }
    try {
      if (bridge.imageThumb) {
        var d = JSON.parse(bridge.imageThumb(path, 360) || '{}');
        if (d.ok && d.data) {
          var src = 'data:' + (d.mime || 'image/jpeg') + ';base64,' + d.data;
          if (thumbCacheN > 80) { thumbCache = Object.create(null); thumbCacheN = 0; }
          thumbCache[path] = src; thumbCacheN++;
          cb(src); return;
        }
      }
      if (bridge.readFile) {
        var r = JSON.parse(bridge.readFile(path) || '{}');
        if (r.ok && r.type === 'image' && r.data) cb('data:' + r.mime + ';base64,' + r.data);
      }
    } catch (e) {}
  }
  // Inline previews for media this turn produced (or read). They stay in the
  // conversation, so a screenshot is visible without opening the browser.
  // Video and audio stream from the loopback server: the file is never read
  // into JS, so a 1 GB clip plays and seeks like any other <video>.
  function mediaStrip(body?) {
    var strip = body.querySelector('.chat-artifact-imgs');
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'chat-artifact-imgs';
      body.appendChild(strip);
    }
    return strip;
  }
  // Paths go into an attribute selector, so they must be escaped for CSS, not
  // just for JS strings. Rather than reimplement that escaping, compare the
  // attribute values directly: no selector, nothing to inject into.
  function hasArtifactPath(strip?,  path?) {
    for (var i = 0; i < strip.children.length; i++) {
      if (strip.children[i].getAttribute('data-path') === path) return true;
    }
    return false;
  }
  function addChatVideo(path?,  bodyEl?) {
    var body = bodyEl || (S.current && S.current.body);
    if (!body) return;
    var strip = mediaStrip(body);
    var url = mediaUrl(path);
    if (!url) { addChatFileChip(path, strip); return; }
    if (hasArtifactPath(strip, path)) return;
    var info = mediaInfo(path);
    var wrap = document.createElement('div');
    wrap.className = 'chat-artifact-video';
    wrap.setAttribute('data-path', path);
    var v = document.createElement('video');
    v.controls = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.src = url;
    if (info && info.width > 0 && info.height > 0) {
      v.style.aspectRatio = info.width + ' / ' + info.height;
    }
    wrap.appendChild(v);
    var cap = document.createElement('div');
    cap.className = 'chat-video-cap';
    var nm = path.split('/').pop() || '视频';
    cap.textContent = nm + (info && info.durationMs ? ' · ' + fmtDuration(info.durationMs) : '');
    wrap.appendChild(cap);
    strip.appendChild(wrap);
  }
  function addChatAudio(path?,  bodyEl?) {
    var body = bodyEl || (S.current && S.current.body);
    if (!body) return;
    var strip = mediaStrip(body);
    var url = mediaUrl(path);
    if (!url) { addChatFileChip(path, strip); return; }
    if (hasArtifactPath(strip, path)) return;
    var wrap = document.createElement('div');
    wrap.className = 'chat-artifact-audio';
    wrap.setAttribute('data-path', path);
    var a = document.createElement('audio');
    a.controls = true;
    a.preload = 'metadata';
    a.src = url;
    wrap.appendChild(a);
    var cap = document.createElement('div');
    cap.className = 'chat-video-cap';
    cap.textContent = path.split('/').pop() || '音频';
    wrap.appendChild(cap);
    strip.appendChild(wrap);
  }
  function addChatFileChip(path?,  strip?) {
    if (hasArtifactPath(strip, path)) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chat-artifact-file';
    b.setAttribute('data-path', path);
    b.textContent = '📄 ' + (path.split('/').pop() || path);
    b.addEventListener('click', function () { openPreview(path, 'chat'); });
    strip.appendChild(b);
  }
  function addChatImage(path?,  bodyEl?) {
    if (!isImagePath(path)) {
      if (isVideoPath(path)) addChatVideo(path, bodyEl);
      else if (isAudioPath(path)) addChatAudio(path, bodyEl);
      return;
    }
    var body = bodyEl || (S.current && S.current.body);
    if (!body) return;
    var strip = mediaStrip(body);
    var existingBtn: any = null;
    Array.prototype.forEach.call(strip.children, function (c?) {
      if (c.getAttribute('data-path') === path) existingBtn = c;
    });
    if (existingBtn) {
      // Same path can be rewritten by a later tool loop; the old data URL
      // would otherwise keep showing the previous revision.
      var ex = existingBtn.querySelector('img');
      if (ex) loadThumb(path, function (src?) { if (src) ex.src = src; }, true);
      return;
    }
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chat-artifact-img';
    b.setAttribute('data-path', path);
    b.title = path;
    var img = document.createElement('img');
    img.alt = path.split('/').pop() || '图片';
    img.loading = 'lazy';
    b.appendChild(img);
    b.addEventListener('click', function () {
      closeArtifacts();
      closeDrawer();
      closeSheet();
      S.mode = 'files';
      $('filesPage').classList.remove('hidden');
      $('filePreview').classList.add('hidden');
      openPreview(path, 'chat');
    });
    strip.appendChild(b);
    loadThumb(path, function (src?) { img.src = src; });
  }
  // A tool may overwrite the same path several times in one turn; re-read the
  // thumbnail once the turn settles so the inline preview matches the file.
  function refreshChatImages(root?) {
    var scope = root || document;
    Array.prototype.forEach.call(scope.querySelectorAll('.chat-artifact-img'), function (b?) {
      var p = b.getAttribute('data-path');
      var img = b.querySelector('img');
      if (!p || !img) return;
      loadThumb(p, function (src?) { if (src) img.src = src; }, true);
    });
  }
  function showArtifactsAsImages(el?,  list?) {
    if (!el || !list || !list.length) return;
    var body = el.querySelector('.body');
    if (!body) return;
    list.forEach(function (p?) { if (isImagePath(p) || isVideoPath(p) || isAudioPath(p)) addChatImage(p, body); });
  }

  // ---------------- rpc commands ----------------
  function rpcSendTo(slot?,  obj?) {
    try {
      var line = window.piProtocol.encodeCommand(obj);
      if (bridge && bridge.rpcSendTo) bridge.rpcSendTo(slot, line);
      else if (slot === 0 && bridge && bridge.rpcSend) bridge.rpcSend(line);
    } catch (e) {}
  }

  function sendCmdTo(slot?,  type?,  extra?,  cb?) {
    slot = clampSlot(slot);
    var sl = slots[slot];
    var ready = sl && (slot === renderSlot ? S.rpcRunning : sl.rpcRunning);
    if (!bridge || !sl || !ready) {
      if (cb) cb({ success: false, error: 'not connected' });
      return null;
    }
    var id = 'r' + (S.seq++);
    var obj = { id: id, type: type };
    if (extra) for (var k in extra) obj[k] = extra[k];
    if (cb) {
      cb._slot = slot;
      S.pending[id] = cb;
      // A slot that dies never answers; without a TTL its closure (and the
      // message it captured) stays in memory for the rest of the session.
      var ttl = setTimeout(function () {
        if (S.pending[id] !== cb) return;
        delete S.pending[id];
        try { cb({ success: false, error: 'timeout' }); } catch (e) {}
      }, 120000);
      cb._ttl = ttl;
    }
    rpcSendTo(slot, obj);
    return id;
  }

  // When a Pi process exits, everything still waiting on it will never answer.
  // Fail those callbacks now instead of leaving the UI on "正在切换会话…" for
  // the full two-minute timeout.
  function failPendingForSlot(slot?,  reason?) {
    var ids = Object.keys(S.pending || {});
    ids.forEach(function (id?) {
      var cb = S.pending[id];
      if (!cb || cb._slot !== slot) return;
      delete S.pending[id];
      if (cb._ttl) clearTimeout(cb._ttl);
      try { cb({ success: false, error: reason || '连接已断开' }); } catch (e) {}
    });
  }

  // Commands default to the slot currently being rendered, which is the
  // visible slot unless we are replaying a background slot's event.
  function fmtCtxNum(n?) {
    n = Number(n) || 0;
    if (!n) return '';
    if (n >= 1000000 && n % 100000 === 0) return (n / 1000000) + 'm';
    if (n >= 1000 && n % 100 === 0) return Math.round(n / 1000) + 'k';
    return String(n);
  }
  function parseTokenNum(v?) {
    if (typeof v === 'number') return v | 0;
    var s2 = String(v == null ? '' : v).trim().toLowerCase().replace(/,/g, '');
    var m2 = /^([0-9]*\.?[0-9]+)\s*([kmw]?)$/.exec(s2);
    if (!m2) return parseInt(s2, 10) || 0;
    var n = parseFloat(m2[1]);
    if (m2[2] === 'k') n *= 1000;
    else if (m2[2] === 'm') n *= 1000000;
    else if (m2[2] === 'w') n *= 10000;
    return Math.round(n);
  }

  function sendCmd(type?,  extra?,  cb?) {
    return sendCmdTo(renderSlot, type, extra, cb);
  }

  function startRpc() {
    if (!bridge) {
      setStatus('err', '未连接');
      return;
    }
    ensureSlotStarted(activeSlot);
    setStatus('busy', '启动中');
  }

  function restartRpc() {
    if (!bridge) {
      setStatus('err', '未连接');
      return;
    }
    for (var ri = 0; ri < SLOT_MAX; ri++) {
      if (slots[ri].streaming) {
        toast('还有会话在跑（可能在后台），先停止再重启');
        return;
      }
    }
    S.rpcRunning = false;
    slots[activeSlot].started = false;
    slots[activeSlot].rpcRunning = false;
    setStatus('busy', '启动中');
    var target = activeSlot;
    if (bridge.restartRpc) bridge.restartRpc();
    else bridge.startRpc();
    setTimeout(function () {
      if (!slots[target].rpcRunning && !slots[target].started) ensureSlotStarted(target);
    }, 1500);
  }

  function reload() {
    sendCmd('get_state');
    sendCmd('get_available_models');
    sendCmd('get_messages');
    sendCmd('get_session_stats');
  }

  // ---------------- rendering: messages ----------------
  function noticeNoise(text?) {
    var t = String(text || '');
    // Matches with surrounding prefixes too, not only at string start.
    if (/motus:|pi-config failed|session switch cancelled/i.test(t)) return true;
    if (/0 secrets from env \(0\)/i.test(t)) return true;
    return false;
  }
  function addNotice(text?) {
    text = String(text || '');
    if (noticeNoise(text)) return null;
    var el = document.createElement('div');
    el.className = 'notice';
    el.textContent = text;
    chat.appendChild(el);
    scrollBottom();
    return el;
  }

  function interruptKey() {
    return 'tau.interrupt.dismissed.' + String(S.sessionFile || 'current');
  }
  function addInterruptCard(info?) {
    info = info || {};
    try { if (localStorage.getItem(interruptKey())) return null; } catch (e) {}
    var old = $('interruptCard');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var card = document.createElement('div');
    card.className = 'interrupt-card';
    card.id = 'interruptCard';
    var head = document.createElement('div');
    head.className = 'ic-head';
    head.innerHTML = '<span class="ic-dot" aria-hidden="true"></span>';
    var ht = document.createElement('b');
    ht.textContent = info.title || '上一轮被中断';
    head.appendChild(ht);
    card.appendChild(head);
    var body = document.createElement('div');
    body.className = 'ic-body';
    var msg = document.createElement('p');
    msg.textContent = info.message
      || '这一轮没跑完，已完成进度已保留。可以点「继续」让 Pi 从中断处接着执行。';
    body.appendChild(msg);
    var prompt = String(info.prompt || S.lastUserText || '').trim();
    if (prompt) {
      var quote = document.createElement('blockquote');
      quote.className = 'ic-quote';
      quote.textContent = prompt.length > 320 ? prompt.slice(0, 317) + '…' : prompt;
      body.appendChild(quote);
    }
    var missing = info.missing || [];
    if (missing.length) {
      var warn = document.createElement('div');
      warn.className = 'ic-warn';
      warn.textContent = '中断时有 ' + missing.length + ' 项操作状态未知（' +
        missing.slice(0, 4).join('、') + (missing.length > 4 ? ' 等' : '') +
        '），继续前请先核对结果。';
      body.appendChild(warn);
    }
    card.appendChild(body);
    var acts = document.createElement('div');
    acts.className = 'ic-acts';
    var go = document.createElement('button');
    go.type = 'button';
    go.className = 'ic-btn primary';
    go.textContent = trText('继续');
    go.addEventListener('click', function () {
      card.remove();
      try { localStorage.removeItem(interruptKey()); } catch (e) {}
      var text = '上一轮被中断了。请先核对已经完成的结果，再从中断处继续刚才的任务，不要重复已完成的步骤。';
      if (input) {
        input.value = text;
        try { autoGrow(); updateSendBtn(); } catch (e) {}
        try { submit(); } catch (e) { sendWith(text, [], { images: [], notes: [] }); }
      } else {
        sendWith(text, [], { images: [], notes: [] });
      }
    });
    var skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'ic-btn';
    skip.textContent = trText('忽略');
    skip.addEventListener('click', function () {
      try { localStorage.setItem(interruptKey(), '1'); } catch (e) {}
      card.remove();
    });
    acts.appendChild(go);
    acts.appendChild(skip);
    card.appendChild(acts);
    // 中断提醒必须放在消息区最前面。任务清单卡片展开时内容很长，
    // 插在末尾会被它顶出屏幕，用户只看到「卡在任务清单」却不知道能继续。
    chat.insertBefore(card, chat.firstChild);
    try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {
      try { card.scrollIntoView(); } catch (e2) { }
    }
    return card;
  }

  function addBootNotice(text?) {
    if (!S.bootNotice) {
      S.bootNotice = document.createElement('div');
      S.bootNotice.className = 'notice';
      chat.appendChild(S.bootNotice);
    }
    S.bootNotice.textContent = text;
    setEmptyVisible(false);
    scrollBottom();
  }

  function clearBootNotice() {
    if (S.bootNotice) {
      S.bootNotice.remove();
      S.bootNotice = null;
    }
  }

  var bookmarkCache = null;
  function invalidateBookmarks() { bookmarkCache = null; }
  function getBookmarks() {
    if (bookmarkCache) return bookmarkCache;
    try { bookmarkCache = JSON.parse(bridge.listBookmarks() || '[]') || []; } catch (e) { bookmarkCache = []; }
    return bookmarkCache;
  }
  function findBookmark(role?,  text?,  session?) {
    var arr = getBookmarks();
    for (var i = 0; i < arr.length; i++) {
      var b = arr[i] || {};
      if (b.role === role && b.text === text && (b.session || '') === (session || '')) return b;
    }
    return null;
  }

  function addMsgActions(el?,  role?,  getText?) {
    if (!el || el.querySelector('.msg-actions')) return;
    // 被打断的回合会留下一个空的 assistant 卡片：没有文字、没有工具卡、没有图。
    // 给它挂一排复制/朗读/收藏按钮毫无意义，只会让聊天区多一块空白操作栏。
    if (role === 'assistant') {
      var body = el.querySelector('.body');
      var hasText = !!(body && String(body.textContent || '').trim());
      var hasCard = !!(body && body.querySelector('.tool-card, .thinking, img, video, audio, .text'));
      if (!hasText && !hasCard) return;
    }
    var bar = document.createElement('div');
    bar.className = 'msg-actions';

    function act(name?,  label?,  handler?) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'msg-act';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.innerHTML = icon(name);
      b.addEventListener('click', handler);
      return b;
    }

    var copy = act('copy', '复制', function () {
      var t = getText();
      try {
        if (bridge && bridge.copyText) bridge.copyText(t);
        copy.classList.add('copied');
        clearTimeout(copy._copyTimer);
        copy._copyTimer = setTimeout(function () { copy.classList.remove('copied'); }, 900);
        toast('已复制');
      } catch (e) { toast('复制失败'); }
    });

    var bm = act('bookmark', '收藏', function () {
      var t = getText();
      if (!t) return;
      var session = S.sessionFile || '';
      var existing = findBookmark(role, t, session);
      if (existing) {
        var d: any = {};
        try { d = JSON.parse(bridge.deleteBookmark(existing.id) || '{}'); } catch (e) {}
        if (d.ok) { bm.classList.remove('saved'); invalidateBookmarks(); toast('已移出收藏'); }
        else toast(d.error || '移出收藏失败');
        return;
      }
      var r: any = {};
      try { r = JSON.parse(bridge.addBookmark(role, t, session) || '{}'); } catch (e) {}
      if (r.ok) {
        bm.classList.add('saved');
        invalidateBookmarks();
        toast(r.duplicate ? '已经加过收藏了' : '已加入收藏');
      } else toast(r.error || '保存收藏失败');
    });
    var initialText = '';
    try { initialText = getText() || ''; } catch (e) {}
    if (initialText && findBookmark(role, initialText, S.sessionFile || '')) bm.classList.add('saved');

    var regen = null, opinion = null, arts = null, spk = null;
    if (role === 'assistant') {
      if (bridge && bridge.speak) {
        spk = act('speaker', '朗读', function () {
          var t = getText();
          if (!t) return;
          if (spk.classList.contains('speaking')) {
            try { bridge.stopSpeak(); } catch (e) {}
            spk.classList.remove('speaking');
            if (S.speakingBtn === spk) S.speakingBtn = null;
            return;
          }
          if (S.speakingBtn) S.speakingBtn.classList.remove('speaking');
          S.speakingBtn = spk;
          spk.classList.add('speaking');
          clearTimeout(spk._ttsTimer);
          spk._ttsTimer = setTimeout(function () {
            spk.classList.remove('speaking');
            if (S.speakingBtn === spk) S.speakingBtn = null;
          }, 30000);
          try { bridge.speak(t); } catch (e) {
            spk.classList.remove('speaking');
            S.speakingBtn = null;
            toast('朗读接口未连接');
          }
        });
      }
      if (el._artifacts && el._artifacts.length) {
        arts = act('file', '产出文件', function () { openArtifacts(el._artifacts); });
        arts.classList.add('has-label');
        arts.setAttribute('data-artifacts', '1');
        arts.innerHTML = icon('file') + '<span>产出文件</span>';
      }
      regen = act('refresh', '重新生成', function () {
        if (S.streaming) return;
        var node = el.previousElementSibling;
        while (node && !(node.classList && node.classList.contains('user'))) node = node.previousElementSibling;
        var bubble = node ? node.querySelector('.bubble-text') : null;
        var text = bubble ? String(bubble.textContent || '').trim() : '';
        if (!text) { toast('找不到上一条提问'); return; }
        input.value = text;
        autoGrow();
        updateSendBtn();
        submit();
      });
      opinion = act('plus', '引用回答', function () {
        setQuote(getText());
        try { input.focus(); } catch (e) {}
      });
      // 引用做成带文字的胶囊，和「产出文件」同一套苹果式按钮，不再是孤零零的加号
      opinion.classList.add('has-label');
      opinion.innerHTML = icon('plus') + '<span>引用</span>';
    }

    // 操作行分三组，组间留白：圆按钮 + 胶囊混排看着乱。
    //   ① 图标组：复制 / 朗读 / 重新生成
    //   ② 收藏：单独一个图标，不再夹在引用与产出文件中间
    //   ③ 胶囊组：引用 / 产出文件（同为胶囊，圆角一致）
    bar.appendChild(copy);
    if (spk) bar.appendChild(spk);
    if (regen) bar.appendChild(regen);
    bar.appendChild(bm);
    if (opinion || arts) {
      var sep = document.createElement('span');
      sep.className = 'msg-act-sep';
      bar.appendChild(sep);
    }
    if (opinion) bar.appendChild(opinion);
    if (arts) bar.appendChild(arts);
    el.appendChild(bar);
  }

  function icon(name?,  cls?) {
    return '<svg class="icon' + (cls ? ' ' + cls : '') + '"><use href="#i-' + name + '"></use></svg>';
  }

  function trimChatDom() {
    try {
      var msgs: any[] = [];
      for (var i = 0; i < chat.children.length; i++) {
        var c = chat.children[i];
        if (c.classList && c.classList.contains('msg')) msgs.push(c);
      }
      // While reading history keep a much larger window, but still bound the
      // DOM; removing from the top is compensated so the view does not jump.
      var limit = followBottom ? 300 : 500;
      if (msgs.length <= limit) return;
      var keep = followBottom ? 260 : 460;
      var drop = msgs.length - keep;
      var beforeH = chatScroll ? chatScroll.scrollHeight : 0;
      for (var j = 0; j < drop; j++) {
        if (msgs[j] && msgs[j].parentNode === chat) msgs[j].remove();
      }
      if (!followBottom && chatScroll) chatScroll.scrollTop += chatScroll.scrollHeight - beforeH;
      if (!chat.querySelector('.trimmed-notice')) {
        var n = document.createElement('div');
        n.className = 'notice trimmed-notice';
        n.textContent = '更早的消息已折叠 · 切换会话可重新加载';
        chat.insertBefore(n, chat.firstChild);
      }
      // Release card references whose DOM is gone; otherwise a long session
      // keeps the old tool outputs alive through S.toolCards.
      Object.keys(S.toolCards || {}).forEach(function (id?) {
        var c = S.toolCards[id];
        if (c && c.el && !c.el.isConnected) delete S.toolCards[id];
      });
    } catch (e) {}
  }
  /** 引用一条回答：输入卡顶部出现引用条，发送后气泡里渲染成引用块。 */
  function setQuote(t?) {
    var s = String(t || '').replace(/\s+/g, ' ').trim();
    if (!s) { toast('这条回答没有可引用的文字'); return; }
    if (s.length > 160) s = s.slice(0, 160) + '…';
    S.quote = s;
    var qtx = $('quoteText');
    if (qtx) qtx.textContent = s;
    var bar = $('quoteBar');
    if (bar) bar.classList.remove('hidden');
    try { input.focus(); } catch (e) {}
  }
  function clearQuote() {
    S.quote = '';
    var bar = $('quoteBar');
    if (bar) bar.classList.add('hidden');
  }
  function addUser(text?,  images?) {
    S.lastUserText = String(text || '');
    try { localStorage.removeItem(interruptKey()); } catch (e) {}
    var el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = '<div class="bubble"><div class="bubble-text"></div><div class="bubble-imgs"></div></div>';
    // 引用回答：消息以「> 摘录\n\n正文」开头时，把摘录渲染成气泡里的引用块。
    var bubbleText = String(text == null ? '' : text);
    var qm = /^> ([^\n]*)\n\n([\s\S]*)$/.exec(bubbleText);
    if (qm) {
      bubbleText = qm[2];
      var bq = document.createElement('div');
      bq.className = 'bubble-quote';
      var bqm = document.createElement('span');
      bqm.className = 'bubble-quote-mark';
      var bqt = document.createElement('span');
      bqt.className = 'bubble-quote-text';
      bqt.textContent = qm[1];
      bq.appendChild(bqm); bq.appendChild(bqt);
      var bub0 = el.querySelector('.bubble');
      bub0.insertBefore(bq, bub0.firstChild);
    }
    el.querySelector('.bubble-text').textContent = bubbleText;
    var imgs = el.querySelector('.bubble-imgs');
    (images || []).forEach(function (im?) {
      var kind = attachKind(im);
      if (kind === 'image') {
        var img = document.createElement('img');
        img.className = 'bubble-img';
        img.alt = im.name || '图片';
        if (im.data) img.src = 'data:' + (im.mimeType || 'image/jpeg') + ';base64,' + im.data;
        else if (im.path) loadThumb(im.path, function (src?) { if (src) img.src = src; });
        else return;
        imgs.appendChild(img);
        return;
      }
      if (kind === 'video' && im.path) {
        var url = mediaUrl(im.path);
        if (url) {
          var v = document.createElement('video');
          v.className = 'bubble-video';
          v.controls = true;
          v.playsInline = true;
          v.preload = 'metadata';
          v.src = url;
          imgs.appendChild(v);
          return;
        }
      }
      if (kind === 'audio' && im.path) {
        var url2 = mediaUrl(im.path);
        if (url2) {
          var a = document.createElement('audio');
          a.className = 'bubble-audio';
          a.controls = true;
          a.preload = 'metadata';
          a.src = url2;
          imgs.appendChild(a);
          return;
        }
      }
      var chip = document.createElement('span');
      chip.className = 'bubble-file';
      chip.textContent = '📄 ' + attachLabel(im);
      imgs.appendChild(chip);
    });
    if (!images || !images.length) imgs.remove();
    addMsgActions(el, 'user', function () { return text; });
    chat.appendChild(el);
    trimChatDom();
    setEmptyVisible(false);
    scrollBottom(true);
    return el;
  }

  function addLoginCard(mode?) {
    if (chat.querySelector('.login-card')) return;
    var auth = mode === 'auth';
    var el = document.createElement('div');
    el.className = 'login-card';
    el.innerHTML =
      '<div class="lc-title">' + (auth ? '接口认证失效了' : '还没有可用模型') + '</div>' +
      '<div class="lc-sub">' + (auth
        ? '当前的 Key 或登录状态被拒绝（401/403）。重新登录，或粘贴一个新的 API Key 即可继续。'
        : '可以直接用账号登录，或粘贴一个 API Key。整个过程都在应用内，不需要输入命令。') + '</div>' +
      '<div class="card-cta"><button id="loginGo">账号登录</button><button id="loginRefresh">用 API Key</button><button id="loginCustom">自定义接口</button></div>';
    chat.appendChild(el);
    setEmptyVisible(false);
    el.querySelector('#loginGo').addEventListener('click', function () { openLogin('oauth'); });
    el.querySelector('#loginRefresh').addEventListener('click', function () { openLogin('key'); });
    el.querySelector('#loginCustom').addEventListener('click', function () { openLogin('custom'); });
    scrollBottom(true);
  }

  function removeLoginCard() {
    var el = chat.querySelector('.login-card');
    if (el) el.remove();
    if (!chat.querySelector('.msg')) setEmptyVisible(true);
  }

  function cleanToolSummary(raw?,  max?) {
    var s = String(raw || '').replace(/\s+/g, ' ').trim();
    // Commands launched by the async subagent plugin are prefixed with
    // NAME="…json…" assignments. Never show that wall of JSON in a chip.
    for (var i = 0; i < 8; i++) {
      var m = s.match(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+/);
      if (!m) break;
      s = s.slice(m[0].length);
    }
    s = s.replace(/PI_[A-Z0-9_]+:\s*/g, '');
    var j = s.indexOf('{"');
    if (j > 0) s = s.slice(0, j);
    var k = s.indexOf('PI_SUBAGENT_ASYNC_JSON');
    if (k > 0) s = s.slice(0, k);
    s = s.trim();
    var lim = max || 88;
    if (s.length > lim && /[\\/]/.test(s) && !/\s/.test(s)) {
      var parts = s.split(/[\\/]/).filter(Boolean);
      if (parts.length > 2) s = '…/' + parts.slice(-2).join('/');
    }
    return s.length > lim ? s.slice(0, lim - 1) + '…' : s;
  }
  function isSubagentTool(name?) {
    return String(name || '').toLowerCase().indexOf('subagent') === 0;
  }
  function isBackgroundTool(name?,  args?) {
    var n = String(name || '').toLowerCase();
    if (isSubagentTool(n)) return false;
    if (/background|async|silent|detached|cron|schedule|task/.test(n)) return true;
    // A shell command explicitly sent to the background is a silent task even
    // though the tool is still called "bash".
    if (/bash|shell|exec|command/.test(n) && args && args.command) {
      return /(^|[;&|]\s*)(nohup|setsid|disown)\b|&\s*$/.test(String(args.command));
    }
    return false;
  }
  // ── 工具调用按类型合并（用户要求）：读取 / 写入修改 / 联网 / 命令 / 其他各占一行，
  // 点击展开该类的每一次调用 —— 一次任务几十步也只占几行，不再一条条平铺。
  var TOOL_GROUP_META = {
    subagent: { label: '子代理', unit: '批' },
    background: { label: '后台任务', unit: '步' },
    read: { label: '读取', unit: '步' },
    edit: { label: '写入修改', unit: '步' },
    web: { label: '联网', unit: '步' },
    cmd: { label: '命令', unit: '步' },
    other: { label: '其他工具', unit: '步' }
  };
  function groupKindFor(name?,  args?) {
    if (isSubagentTool(name)) return 'subagent';
    if (isBackgroundTool(name, args)) return 'background';
    var n = String(name || '').toLowerCase();
    // todo_write 的产物是独立的「任务清单」卡片，不进任何工作记录分组。
    if (n === 'todo_write' || n === 'todowrite') return 'other';
    if (/web_search|websearch|search_web|web_fetch|webfetch|browse|fetch_url|open_url/.test(n)) return 'web';
    if (/read|grep|glob|find|^ls$|list_dir/.test(n)) return 'read';
    if (/write|edit|patch|replace|apply/.test(n)) return 'edit';
    if (/bash|shell|exec|command/.test(n)) {
      // 命令按指令意图归类：查看/搜索文件 → 读取；写入 → 写入修改；其余 → 命令。
      var intent = commandIntent((args && (args.command || args.cmd)) || '');
      if (intent === '查看文件' || intent === '搜索内容') return 'read';
      if (intent === '写入文件') return 'edit';
      return 'cmd';
    }
    return 'other';
  }

  function toolLabel(name?) {
    var n = String(name || '').toLowerCase();
    if (/todo/.test(n)) return '任务清单';
    if (/ask_user|askuser/.test(n)) return '向你提问';
    if (/web_search|websearch|search_web/.test(n)) return '搜索网页';
    if (/bash|shell|exec|command/.test(n)) return '运行命令';
    if (/read/.test(n)) return '读取文件';
    if (/write/.test(n)) return '写入文件';
    if (/edit|patch|replace/.test(n)) return '修改文件';
    if (/grep|search/.test(n)) return '搜索内容';
    if (/glob|find|fd|ls/.test(n)) return '查找文件';
    if (/subagent/.test(n)) return '子代理';
    if (/web|fetch|browse|url/.test(n)) return '网页访问';
    if (/image|draw|render/.test(n)) return '生成图片';
    if (/task|todo/.test(n)) return '任务清单';
    if (/mcp/.test(n)) return '外部工具';
    return '调用工具';
  }
  function commandIntent(cmd?) {
    var s = String(cmd || '').replace(/^\s*cd\s+[^;&|]+(\s*(&&|;)\s*)/, '');
    var first = (s.trim().split(/\s+/)[0] || '').toLowerCase();
    if (/^(cat|less|more|head|tail|wc|file)$/.test(first) && !/>/.test(s)) return '查看文件';
    if (/^(grep|rg|ag)$/.test(first)) return '搜索内容';
    if (/^(find|fd|ls|tree|stat)$/.test(first)) return '查看文件';
    if (first === 'git') return 'Git 操作';
    if (/pdf|weasyprint|reportlab|md2pdf/i.test(s) && /(python|node|pandoc|weasy|reportlab|md2pdf)/i.test(s)) return '生成 PDF';
    if (/npm (install|i)\b|pip3? install|pkg install|npm ci/.test(s)) return '安装依赖';
    if (/\bpython3?\b/.test(s)) return '运行 Python 脚本';
    if (/\bnode\b/.test(s)) return '运行 Node 脚本';
    if (/\bffmpeg\b|\bffprobe\b/.test(s)) return '处理音视频';
    if (/\bgit\b/.test(s)) return 'Git 操作';
    if (/\bmkdir\b/.test(s)) return '创建目录';
    if (/\bcat\s*>|\btee\b/.test(s)) return '写入文件';
    if (/\bls\b|\bfind\b|\bfd\b/.test(s)) return '查看文件';
    if (/\bgrep\b|\brg\b/.test(s)) return '搜索内容';
    if (/\bcurl\b|\bwget\b/.test(s)) return '下载内容';
    return '执行 shell';
  }
  function toolDisplayName(name?) {
    var n = String(name || '').toLowerCase();
    // todo 要排在 write 前面：todo_write 含 write，以前被显示成「Write 全部完成」。
    if (/todo/.test(n)) return 'Todo';
    if (/ask_user|askuser/.test(n)) return 'Ask';
    if (/web_search|websearch|search_web/.test(n)) return 'WebSearch';
    if (/web|fetch|browse|url/.test(n)) return 'WebFetch';
    if (/privileged|shizuku/.test(n)) return 'Shizuku';
    if (/bash|shell|exec|command/.test(n)) return 'Bash';
    if (/read/.test(n)) return 'Read';
    if (/write/.test(n)) return 'Write';
    if (/edit|patch|replace/.test(n)) return 'Edit';
    if (/grep/.test(n)) return 'Grep';
    if (/glob|find|fd/.test(n)) return 'Glob';
    if (/^ls$|list_dir/.test(n)) return 'LS';
    if (/subagent/.test(n)) return 'Subagent';
    if (/todo/.test(n)) return 'Todo';
    if (/task/.test(n)) return 'Task';
    if (/mcp/.test(n)) return 'MCP';
    var raw = String(name || 'Tool').replace(/[_-]+/g, ' ').trim();
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Tool';
  }
  function toolSummaryArg(name?,  args?) {
    if (!args) return '';
    var raw = '';
    if (Array.isArray(args.todos) && args.todos.length) {
      // todo_write：摘要写清「还有几条没做完」，比裸的「待办 2/3」有用。
      var left = args.todos.filter(function (t?) { return t && t.status !== 'completed'; });
      var doing = args.todos.find(function (t?) { return t && t.status === 'in_progress'; });
      raw = left.length
        ? left.length + ' 条待办' + (doing && doing.activeForm ? ' · ' + doing.activeForm : '')
        : '全部完成';
    }
    else if (Array.isArray(args.tasks) && args.tasks.length) raw = '共 ' + args.tasks.length + ' 个子任务';
    // ask_user：优先显示问句本身，比「调用工具」有用得多。
    else if (typeof args.question === 'string' && args.question.trim()) raw = args.question;
    else if (Array.isArray(args.questions) && args.questions.length) raw = args.questions[0].question || '';
    else if (args.command) raw = String(args.command);
    else if (args.path) raw = String(args.path);
    else if (args.file_path) raw = String(args.file_path);
    else if (args.query) raw = String(args.query);
    else if (args.pattern) raw = String(args.pattern);
    else if (args.url) raw = String(args.url);
    else if (args.title) raw = String(args.title);
    else if (args.prompt) raw = String(args.prompt);
    return cleanToolSummary(raw, 88);
  }

  // 折叠组在「模型又调了一次工具」时必须续用同一个框，
  // 否则一轮 20 步的任务会碎成十几个「1 步 / 2 步」的小卡片，
  // 真正想看的一整段过程反而被淹没（参考 Claude Code 的「24 个步骤」单框）。
  //
  // 什么时候才另起一框？只有模型说了话（正文）之后：
  // 那时读者已经进入「新的回答」，工具框应该排在它后面。
  function closeToolGroups(host?) {
    if (!host) return;
    if (host._piGroups) {
      Object.keys(host._piGroups).forEach(function (k?) {
        var g = host._piGroups[k];
        if (g) g._piClosed = true;
      });
    }
    ['_piToolGroup', '_piSubagentGroup', '_piBgGroup'].forEach(function (k?) {
      var g = host[k];
      if (g) g._piClosed = true;
    });
  }

  // One assistant message can run dozens of tools. Every tool type gets ONE
  // row per answer segment (读取 / 写入修改 / 联网 / 命令 / 其他工具 / 子代理 /
  // 后台任务) — tap to expand that type's individual calls. Keeps long runs
  // short: three reads and two edits fold into two rows, not five cards.
  function toolGroupFor(host?,  kind?) {
    if (!host) return null;
    var meta = TOOL_GROUP_META[kind] || TOOL_GROUP_META.other;
    if (!host._piGroups) host._piGroups = Object.create(null);
    var g = host._piGroups[kind];
    // 同一段回答里同类工具共用一个框，交错出现也并进来；只有被正文
    // （closeToolGroups）隔开之后才另起一组。
    if (g && g.parentNode === host && !g._piClosed) {
      // 不要在这里 appendChild(g)。旧实现每来一次同类工具就把整组挪到
      // 宿主末尾，结果「思考卡」全被顶到上面、工具组永远沉底 —— 用户截图
      // 里 8 张思考卡连成一排就是这个。工具组应停在它第一次出现的位置，
      // 保持 思考 → 工具组 → 陈述 → 思考 的真实顺序。
      return g;
    }
    g = document.createElement('div');
    g.className = 'tool-group cat-group' + (kind === 'subagent' ? ' subagent-group' : kind === 'background' ? ' bg-group' : '');
    g.dataset.kind = kind;
    g.innerHTML =
      '<button type="button" class="tg-head" aria-expanded="false">' +
        '<span class="tg-ico" aria-hidden="true"></span>' +
        '<span class="tg-main"><b class="tg-title">' + meta.label + '</b><small class="tg-now">准备中…</small></span>' +
        '<span class="tg-flag hidden">有失败</span>' +
        '<span class="tg-count">0 ' + meta.unit + '</span>' +
        '<span class="tg-chev" aria-hidden="true">›</span>' +
      '</button>' +
      '<div class="tool-group-body"></div>' +
      '<button type="button" class="tg-jump hidden" aria-label="回到工具底部">↓</button>';
    host.appendChild(g);
    host._piGroups[kind] = g;
    var tgBody = g.querySelector('.tool-group-body');
    if (tgBody) installScrollFollow(tgBody);
    var tgJump = g.querySelector('.tg-jump');
    if (tgJump) tgJump.addEventListener('click', function (e?) {
      e.preventDefault(); e.stopPropagation();
      if (tgBody) { tgBody._follow = true; tgBody.scrollTop = tgBody.scrollHeight; tgJump.classList.add('hidden'); }
    });
    var head = g.querySelector('.tg-head');
    head.addEventListener('click', function () {
      var open = g.classList.toggle('open');
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open) { try { resetScrollAnchor(); scrollBottom(true); } catch (e) {} }
    });
    return g;
  }

  function refreshToolGroup(card?) {
    var g = card && card.el ? card.el.closest('.tool-group') : null;
    if (!g) return;
    // 任务清单卡片有自己的 tg-now/tg-count（全部完成 / 2/3），不是工具分组，
    // 不能被这里的「N 步」和参数摘要逻辑覆盖。
    if (g.dataset.kind === 'todo' || g.classList.contains('todo-card')) return;
    var isSub = g.classList.contains('subagent-group');
    var unit = g.dataset.kind === 'subagent' ? '批' : '步';
    var tools = g.querySelectorAll('.tool');
    var count = g.querySelector('.tg-count');
    if (count) count.textContent = tools.length + ' ' + unit;
    var running = false, error = false;
    Array.prototype.forEach.call(tools, function (t?) {
      var st = t.querySelector('.tool-state');
      if (!st) return;
      if (st.textContent === '运行中') running = true;
      if (String(st.className).indexOf('err') >= 0) error = true;
    });
    g.classList.toggle('running', running);
    g.classList.toggle('err', error);
    // 折叠时也要看得见「有失败」，不用展开逐条找（参考 cccodroid 的红字标记）。
    var flag = g.querySelector('.tg-flag');
    if (flag) flag.classList.toggle('hidden', !error);
    // 折叠摘要：同类已合并，这里列前三条参数摘要，一眼看到这一类在干什么。
    var summary = g.querySelector('.tg-now');
    if (summary && !isSub) {
      var parts: any[] = [];
      Array.prototype.forEach.call(tools, function (t?) {
        var argEl = t.querySelector('.tool-arg');
        var a = argEl ? String(argEl.textContent || '').trim() : '';
        if (a && parts.indexOf(a) < 0) parts.push(a);
      });
      if (parts.length) {
        summary.textContent = parts.slice(0, 3).join(' · ').slice(0, 64) + (parts.length > 3 ? ' …' : '');
      } else {
        summary.textContent = tools.length ? (tools.length + ' 次调用') : '';
      }
    }
    if (isSub) {
      var sl = slots[renderSlot];
      var act = sl && (sl.subagentTasks || []).filter(taskActive);
      var now = g.querySelector('.tg-now');
      if (now) {
        if (act && act.length) {
          var t0 = act.filter(function (x?) { return x.state === 'running'; })[0] || act[0];
          now.textContent = '运行中 · ' + String(t0.detail || t0.title || '').slice(0, 60);
        } else {
          now.textContent = running ? '子代理运行中…' : '已完成';
        }
      }
      return;
    }
    // Never force the group open when a new tool starts or fails: the user
    // folds it deliberately and it must stay folded until they tap it.
  }

  /**
   * 本轮结束时把所有还标着「运行中」的工具收尾：正常结束记为完成，
   * 被中止记为已停止。否则漏掉 tool_execution_end 的工具会让分组一直转圈。
   */
  function settleToolCards(sl?,  aborted?) {
    if (!sl || !sl.container) return;
    var groups = sl.container.querySelectorAll('.tool-group');
    Array.prototype.forEach.call(groups, function (g?) {
      var tools = g.querySelectorAll('.tool');
      Array.prototype.forEach.call(tools, function (t?) {
        var st = t.querySelector('.tool-state');
        if (st && (st.textContent === '运行中' || st.textContent === trText('运行中'))) {
          st.textContent = trText(aborted ? '已停止' : '完成');
          st.className = 'tool-state ' + (aborted ? 'err' : 'ok');
        }
      });
      refreshToolGroup({ el: g });
    });
  }

  function ensureToolCard(id?,  name?,  args?,  parent?) {
    var card = S.toolCards[id];
    if (card) return card;
    var el = document.createElement('details');
    el.className = 'tool';
    el.innerHTML =
      '<summary><span class="tool-name"></span><span class="tool-arg"></span><span class="tool-state">运行中</span><button type="button" class="tool-copy">复制</button></summary>' +
      '<div class="tool-body"><div class="label">参数</div><pre class="tool-args"></pre><div class="label">输出</div><pre class="tool-out"></pre></div>' +
      '<button type="button" class="tool-jump hidden" aria-label="回到输出底部">↓</button>';
    el.querySelector('.tool-name').textContent = toolDisplayName(name);
    el.querySelector('.tool-name').title = name || 'tool';
    el.querySelector('.tool-arg').textContent = toolSummaryArg(name, args);
    el.querySelector('.tool-args').textContent = pretty(args || {});
    var host = parent || (S.current && S.current.body) || chat;
    // todo_write 不渲染成普通工具卡：它的产物是清单卡片本身。
    // 以前流式 toolcall_start 的参数还是空的，renderTodoCard 返回 false 后
    // 继续往下建了一张「Write · 运行中」的普通工具卡；之后 updateToolCard 对
    // todo_write 直接 return，这张卡的「运行中」永远不被清掉 —— 任务全部完成
    // 了分组还在转圈（用户截图里的「Write 全部完成」蓝圈）。这里无条件返回 null。
    var lname = String(name || '').toLowerCase();
    if (lname === 'todo_write' || lname === 'todowrite') {
      try { renderTodoCard(args, null, host !== chat ? host : null); } catch (e) {}
      return null;
    }
    // Without an assistant bubble there is no natural turn to fold into; a
    // group hung directly on the scroll container would swallow later turns.
    var group = host === chat ? null : toolGroupFor(host, groupKindFor(name, args));
    if (group) group.querySelector('.tool-group-body').appendChild(el);
    else host.appendChild(el);
    card = {
      el: el,
      argsEl: el.querySelector('.tool-args'),
      outEl: el.querySelector('.tool-out'),
      stateEl: el.querySelector('.tool-state'),
      argEl: el.querySelector('.tool-arg'),
      nameEl: el.querySelector('.tool-name'),
      fullText: ''
    };
    el.querySelector('.tool-copy').addEventListener('click', function (ev?) {
      ev.preventDefault();
      ev.stopPropagation();
      var text = card.fullText || card.outEl.textContent || '';
      try { if (bridge && bridge.copyText) bridge.copyText(text); toast('完整输出已复制'); }
      catch (e) { toast('复制失败'); }
    });
    var tbody = el.querySelector('.tool-body');
    if (tbody) installScrollFollow(tbody);
    var tjump = el.querySelector('.tool-jump');
    if (tjump) tjump.addEventListener('click', function (ev?) {
      ev.preventDefault();
      ev.stopPropagation();
      var b = el.querySelector('.tool-body');
      if (!b) return;
      b._follow = true;
      b.scrollTop = b.scrollHeight;
      tjump.classList.add('hidden');
    });
    el.addEventListener('toggle', function () {
      // 展开长输出时人是从开头读起的：先别自动跟底，给个 ↓ 回到底部/最新输出
      var b = el.querySelector('.tool-body');
      if (!b || !el.open) return;
      if (b.scrollHeight - b.clientHeight > 24 && b.scrollTop < 24) {
        b._follow = false;
        b._followLastTop = b.scrollTop;
        if (tjump) tjump.classList.remove('hidden');
      }
    });
    S.toolCards[id] = card;
    refreshToolGroup(card);
    return card;
  }

  function toolResultText(result?) {
    if (!result) return '';
    if (typeof result === 'string') return result;
    if (Array.isArray(result)) return result.map(toolResultText).join('\n');
    if (result.content) return toolResultText(result.content);
    if (result.type === 'text') return result.text || '';
    // 工具返回的图片（read 读截图）：历史里不显示图片本身，只留个占位；
    // 千万别 fall through 到 pretty() —— 那会把整段 base64 当文字塞进卡片。
    if (result.type === 'image') return '[图片]';
    if (result.text) return result.text;
    return pretty(result);
  }

  function updateToolCard(id?,  name?,  args?,  result?,  isError?,  stateText?) {
    // Only successful tools produce files; recording at start left entries
    // for failed writes and for relative paths that did not match.
    if (isError === false) {
      try {
        var p2 = toolArtifactPath(name, args);
        if (p2) recordArtifact(p2);
      } catch (e) {}
    }
    // todo_write：清单卡片独立于工具卡，随每次调用实时更新。
    if (String(name || '').toLowerCase() === 'todo_write') {
      try { renderTodoCard(args, result); } catch (e) {}
      return null; // 没有普通工具卡，后续的参数/输出回填都不适用
    }
    try {
      var tsl = slots[renderSlot];
      if (tsl) {
        var isSub = String(name || '').toLowerCase() === 'subagent';
        if (stateText === '运行中') {
          var sm = toolSummaryArg(name, args);
          // 状态行只放短标签：它还要和三个 chip 挤在一行里。
          // 以前把参数摘要也拼进来（「向用户提问 · 超时测试：这一轮我不给任何选项…」），
          // 结果连「提问」两个字都显示不完。摘要去工具卡片里看。
          var human = toolLabel(name);
          tsl.currentTool = human;
          tsl.currentToolDetail = sm || '';
          if (isBackgroundTool(name, args)) {
            var bl = tsl.backgroundTasks;
            if (!bl) bl = tsl.backgroundTasks = [];
            var bHit: any = null;
            bl.forEach(function (x?) { if (x.id === id) bHit = x; });
            if (!bHit) {
              bl.push({ id: id, name: String(name || 'task'), title: sm || String(name || '后台任务'), detail: '运行中', startedAt: Date.now() });
            } else {
              if (sm) bHit.title = sm;
              bHit.detail = '运行中';
            }
          }
          if (isSub && args && Array.isArray(args.tasks)) {
            if (!tsl.subagentTasks || !tsl.subagentTasks.length) {
              tsl.subagentTasks = args.tasks.map(function (t?,  i?) {
                return {
                  index: i,
                  title: String((t && t.title) || ('子任务 ' + (i + 1))),
                  prompt: String((t && t.prompt) || ''),
                  state: 'queued',
                  detail: '等待启动',
                  startedAt: Date.now(),
                  chars: 0
                };
              });
            }
          }
        } else {
          tsl.currentTool = '';
          if (isBackgroundTool(name, args) && tsl.backgroundTasks) {
            tsl.backgroundTasks = tsl.backgroundTasks.filter(function (x?) { return x.id !== id; });
          }
        }
        // Partial tool updates carry the extension's structured details:
        // runId plus per-child state/pid/progress. Merge them by index so the
        // background panel can show each sub-agent separately and stop it.
        var det = result && result.details;
        if (isSub && det) {
          if (det.runId) tsl.subagentRunId = String(det.runId);
          if (Array.isArray(det.tasks)) {
            var prev: any = {};
            (tsl.subagentTasks || []).forEach(function (t?) { prev[t.index] = t; });
            tsl.subagentTasks = det.tasks.map(function (d?,  i?) {
              var idx = typeof d.index === 'number' ? d.index : i;
              var old = prev[idx] || {};
              var stamp = d.startedAt || old.startedAt || 0;
              var dstate = String(d.state || old.state || 'queued');
              // Do not let a stale "running" update flip a row the user just
              // stopped back to running before the extension confirms.
              if (old.state === 'stopping' && (dstate === 'running' || dstate === 'queued')) dstate = 'stopping';
              return {
                index: idx,
                title: String(d.title || old.title || ('子任务 ' + (idx + 1))),
                prompt: old.prompt || '',
                state: dstate,
                detail: old.state === 'stopping' && dstate === 'stopping' ? '停止中' : String(d.detail || old.detail || '等待启动'),
                startedAt: stamp || Date.now(),
                chars: d.chars || old.chars || 0,
                pid: d.pid || old.pid || 0
              };
            });
          }
        }
        if (isSub && stateText !== '运行中' && tsl.subagentTasks) {
          tsl.subagentTasks.forEach(function (t?) {
            if (t.state === 'running' || t.state === 'queued') {
              t.state = isError ? 'error' : 'done';
              t.detail = isError ? '失败' : '已完成';
            }
          });
        }
      }
    } catch (e) {}
    // The task panel only changes for sub-agent / background tools; rebuilding
    // it on every ordinary tool tick was wasted work.
    if (String(name || '').toLowerCase() === 'subagent' || isBackgroundTool(name, args)) {
      try { renderTaskStrip(); } catch (e) {}
    }
    var card = ensureToolCard(id, name, args, null);
    // A write/edit tool carries the whole file in its args and a bash tool's
    // output grows without bound; re-serializing and rewriting both on every
    // streaming tick was the main source of heat during long tool loops.
    // Serialize args once, and only touch the DOM when the text really changed.
    if (args) {
      if (card.argsKey !== args) {
        card.argsKey = args;
        card.argsText = pretty(args);
        card.argText = toolSummaryArg(name, args);
        card.argsEl.textContent = card.argsText;
        card.argEl.textContent = card.argText;
      }
    }
    if (result !== undefined && result !== null) {
      card.fullText = toolResultText(result);
      if (isError === true || isError === false) flushToolOutput(card);
      else scheduleToolOutput(card);
    }
    if (stateText) {
      card.stateEl.textContent = trText(stateText);
    }
    if (isError === true) {
      card.stateEl.textContent = trText('出错');
      card.stateEl.className = 'tool-state err';
    } else if (isError === false) {
      card.stateEl.textContent = trText('完成');
      card.stateEl.className = 'tool-state ok';
    }
    refreshToolGroup(card);
    try {
      var tgBody2 = card.el && card.el.closest ? card.el.closest('.tool-group') : null;
      if (tgBody2) followScrollEl(tgBody2.querySelector('.tool-group-body'));
    } catch (e) {}
    scrollBottom();
    return card;
  }

  // Coalesce tool output writes to ~8 fps: a streaming bash command used to
  // push a full re-layout on every token.
  function flushToolOutput(card?) {
    if (!card || !card.outEl) return;
    if (card.outTimer) { clearTimeout(card.outTimer); card.outTimer = 0; }
    var text = String(card.fullText || '').slice(0, 20000);
    if (card.outText === text) return;
    card.outText = text;
    // 展开的工具详情：跟着新输出停在底部；用户往上翻看时就保持他的位置
    var box = card.el ? card.el.querySelector('.tool-body') : null;
    var keep = box && box._follow === false ? box.scrollTop : -1;
    card.outEl.textContent = text;
    if (box) {
      if (keep >= 0) box.scrollTop = keep;
      else followScrollEl(box);
    }
  }
  function scheduleToolOutput(card?) {
    if (!card || !card.outEl) return;
    if (card.outTimer) return;
    card.outTimer = setTimeout(function () {
      card.outTimer = 0;
      flushToolOutput(card);
    }, 120);
  }

  // ---- 待办清单卡片 ----------------------------------------------------
  //
  // 原来左上角只有一句「待办 2/3」：没有内容、点不动、还占一整行。
  // 现在 todo_write 一更新就把清单画成一张卡片（默认折叠、可点开看明细），
  // 状态行那句裸数字直接省掉；卡片才是待办的唯一展示位。
  function todoCardFor(host?) {
    if (!host) return null;
    var g = host._piTodoCard;
    if (g && g.parentNode === host) return g;
    g = document.createElement('div');
    g.className = 'tool-group todo-card open';
    g.dataset.kind = 'todo';
    g.innerHTML =
      '<button type="button" class="tg-head" aria-expanded="true">' +
        '<span class="tg-ico" aria-hidden="true"></span>' +
        '<span class="tg-main"><b class="tg-title">任务清单</b>' +
        '<small class="tg-now"></small></span>' +
        '<span class="tg-count"></span>' +
        '<span class="tg-chev" aria-hidden="true">›</span>' +
      '</button>' +
      '<div class="tool-group-body"><div class="todo-list"></div></div>';
    var bodyEl = g.querySelector('.tool-group-body');
    if (bodyEl) installScrollFollow(bodyEl);
    g.querySelector('.tg-head').addEventListener('click', function () {
      var open = g.classList.toggle('open');
      g.querySelector('.tg-head').setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open) { try { resetScrollAnchor(); scrollBottom(true); } catch (e) {} }
    });
    host._piTodoCard = g;
    return g;
  }

  /** 把 todo_write 的参数画成清单卡片。返回 true 表示已渲染。 */
  function renderTodoCard(args?,  result?,  hostHint?) {
    var list = (args && Array.isArray(args.todos) && args.todos)
      || (result && result.details && Array.isArray(result.details.todos) ? result.details.todos : []);
    if (!list.length) return false;
    var host = hostHint || (S.current && S.current.body) || null;
    if (!host) return false;
    var g = todoCardFor(host);
    if (!g) return false;
    var bodyEl = g.querySelector('.todo-list');
    bodyEl.innerHTML = '';
    var done: number = 0;
    var doing: any = null;
    list.forEach(function (t?) {
      if (!t || typeof t !== 'object') return;
      var row = document.createElement('div');
      row.className = 'todo-item';
      var mark = document.createElement('span');
      var text = document.createElement('span');
      if (t.status === 'completed') { mark.textContent = '✓'; row.classList.add('done'); done++; }
      else if (t.status === 'in_progress') { mark.textContent = '●'; row.classList.add('doing'); doing = t; }
      else { mark.textContent = '○'; }
      text.textContent = String(t.content || t.activeForm || '').slice(0, 120);
      row.appendChild(mark); row.appendChild(text);
      bodyEl.appendChild(row);
    });
    var total = bodyEl.children.length;
    if (!total) return false;
    var countEl = g.querySelector('.tg-count');
    if (countEl) countEl.textContent = done + '/' + total;
    var nowEl = g.querySelector('.tg-now');
    if (nowEl) {
      nowEl.textContent = doing ? String(doing.activeForm || doing.content || '').slice(0, 40)
        : (done === total ? '全部完成' : '剩余 ' + (total - done) + ' 条');
    }
    g.classList.toggle('running', !!doing);
    // 新清单出现/更新时才挪到末尾；不要每次刷新都抢滚动。
    if (g.parentNode !== host || g.nextElementSibling) host.appendChild(g);
    return true;
  }

  function isJsonBlob(text?) {
    var s = String(text || '').trim();
    if (s.length < 120 || !/^[\[{]/.test(s)) return false;
    // Accept multi-line or slightly malformed JSON snapshots too: the async
    // sub-agent plugin dumps several objects in one text block.
    var keys = (s.match(/"[^"]+"\s*:/g) || []).length;
    return keys >= 2;
  }
  function paintTextElement(el?,  text?) {
    if (!el) return;
    if (isJsonBlob(text)) {
      el.innerHTML = '<details class="raw-json"><summary>结构化输出</summary><pre></pre></details>';
      var pre = el.querySelector('pre');
      if (pre) pre.textContent = String(text);
      return true;
    }
    el.innerHTML = md(text || '');
    decorateCodeBlocks(el);
    return false;
  }

  function renderContentBlocks(blocks?,  parent?,  toolResults?,  thinkCtx?) {
    var textEls: any = {};
    // 历史回放和实时流式一样：同一轮里连续的工具调用共用一个折叠框，
    // 不按 assistant 消息切片；只有正文（text 块）才会 closeToolGroups() 另起一框。
    // 否则一次 69 步的任务恢复出来就是 69 张「1 步」小卡片。
    (blocks || []).forEach(function (block?,  idx?) {
      if (!block) return;
      if (block.type === 'text') {
        closeToolGroups(parent);
        var t = document.createElement('div');
        t.className = 'text';
        paintTextElement(t, block.text || '');
        parent.appendChild(t);
        textEls[idx] = t;
      } else if (block.type === 'thinking') {
        if (!block.thinking || !String(block.thinking).trim()) return;
        if (thinkCtx) {
          // 历史回放与实时流式同构：每段思考一张独立卡，按块顺序排进消息流。
          var round = beginThinkRound(thinkCtx);
          round.textContent = block.thinking || '';
          stopThinkCard(round);
          thinkCtx.thinkRoundActive = false;
        } else {
          var det = document.createElement('details');
          det.className = 'thinking';
          var th = document.createElement('summary');
          th.textContent = thinkSummaryText(false, fmtThinkChars(String(block.thinking || '').length));
          det.appendChild(th);
          var tbd = document.createElement('div'); tbd.className = 'think-body';
          det.appendChild(tbd);
          det.querySelector('.think-body').textContent = block.thinking || '';
          det.open = false;
          parent.appendChild(det);
        }
      } else if (block.type === 'toolCall') {
        // 历史回放：todo_write 只画清单卡片，不生成一条「1 步」工具记录。
        if (String(block.name || '').toLowerCase() === 'todo_write') {
          try { if (renderTodoCard(block.arguments, null, parent)) return; } catch (e) {}
        }
        var res = toolResults && toolResults[block.id];
        var card = ensureToolCard(block.id, block.name, block.arguments, parent);
        if (!card) return; // todo_write 等由专用卡片呈现，没有普通工具卡
        if (res) {
          card.fullText = toolResultText(res.content);
          card.outEl.textContent = card.fullText.slice(0, 20000);
          card.stateEl.textContent = trText(res.isError ? '出错' : '完成');
          card.stateEl.className = 'tool-state ' + (res.isError ? 'err' : 'ok');
        }
        refreshToolGroup(card);
      }
    });
    return textEls;
  }

  function renderAssistantMessage(msg?,  toolResults?,  reuse?) {
    var el, body, think;
    if (reuse) {
      el = reuse.el;
      body = reuse.body;
      think = reuse.think;
    } else {
      el = document.createElement('div');
      el.className = 'msg bot';
      el.innerHTML = '<div class="who"><span class="dot"></span>Pi</div><div class="body"></div>';
      body = el.querySelector('.body');
      think = {
        body: body, thinkCard: null, thinkBody: null,
        thinkRoundEl: null, thinkRoundBody: null,
        thinkRoundActive: false, thinkRounds: 0
      };
      chat.appendChild(el);
      setEmptyVisible(false);
    }
    renderContentBlocks(msg.content, body, toolResults, think);
    if (msg.stopReason === 'error' && msg.errorMessage && !noticeNoise(msg.errorMessage)) {
      var er = document.createElement('div');
      er.className = 'card-error';
      er.textContent = msg.errorMessage;
      body.appendChild(er);
    }
    endThinkSpinner(think);
    return { el: el, body: body, think: think };
  }

  function collapseTurnDetails(sl?) {
    try {
      var host = (sl && sl.container) || chat;
      Array.prototype.forEach.call(host.querySelectorAll('.tool-group.open'), function (g?) {
        g.classList.remove('open');
        var h = g.querySelector('.tg-head');
        if (h) h.setAttribute('aria-expanded', 'false');
      });
      Array.prototype.forEach.call(host.querySelectorAll('details.thinking[open]'), function (d?) {
        d.open = false;
      });
      Array.prototype.forEach.call(host.querySelectorAll('details.tool[open]'), function (d?) {
        d.open = false;
      });
    } catch (e) {}
  }

  function missingToolCalls(messages?) {
    var calls = Object.create(null), done = Object.create(null);
    (messages || []).forEach(function (m?) {
      if (!m) return;
      if (m.role === 'assistant' && Array.isArray(m.content)) {
        m.content.forEach(function (b?) {
          if (b && b.type === 'toolCall' && b.id) calls[b.id] = b.name || 'tool';
        });
      } else if (m.role === 'toolResult' && m.toolCallId) {
        done[m.toolCallId] = 1;
      }
    });
    return Object.keys(calls).filter(function (id?) { return !done[id]; }).map(function (id?) { return calls[id]; });
  }

  function renderHistory(messages?) {
    chat.classList.add('bulk-render');
    chat.innerHTML = '';
    S.toolCards = Object.create(null);
    S.current = null;
    S.bootNotice = null;
    var all = messages || [];
    var folded = 0;
    if (all.length > 260) {
      folded = all.length - 240;
      all = all.slice(-240);
    }
    var toolResults = Object.create(null);
    all.forEach(function (m?) {
      if (m && m.role === 'toolResult' && m.toolCallId) toolResults[m.toolCallId] = m;
    });
    var shown = 0;
    var lastBot = null;
    function botText(bot?) {
      var out: any[] = [];
      var nodes = bot.el.querySelectorAll('.body .text');
      for (var i = 0; i < nodes.length; i++) out.push(nodes[i].textContent || '');
      return out.join('\n');
    }
    function closeTurn() {
      if (!lastBot) return;
      if (!lastBot.el.querySelector('.msg-actions')) {
        (function (bot?) {
          addMsgActions(bot.el, 'assistant', function () { return botText(bot); });
        })(lastBot);
      }
      ensureArtifactAction(lastBot.el);
      showArtifactsAsImages(lastBot.el, lastBot.el._artifacts);
      lastBot = null;
    }
    all.forEach(function (m?) {
      if (!m || !m.role) return;
      if (m.role === 'system') return;
      if (m.role === 'toolResult') return;
      if (m.role === 'user') {
        closeTurn();
        var txt = contentText(m.content);
        var cimgs = contentImages(m.content);
        if (txt || cimgs.length) { addUser(txt, cimgs); shown++; }
      } else if (m.role === 'assistant') {
        // 每条 assistant 消息 = 模型的一次回答 = 新的一段。先给上一段的
        // 工具组封口，让这一段的工具另起新组，顺序才跟实时流式一致
        // （思考 → 工具组 → 陈述 → 思考 → 工具组）。
        if (lastBot && lastBot.body) closeToolGroups(lastBot.body);
        lastBot = renderAssistantMessage(m, toolResults, lastBot);
        var ma = artifactsForMessage(m);
        if (ma.length) {
          if (!lastBot.el._artifacts) lastBot.el._artifacts = [];
          ma.forEach(function (p?) {
            if (lastBot.el._artifacts.indexOf(p) < 0) lastBot.el._artifacts.push(p);
            noteSessionArtifact(p);
          });
          showArtifactsAsImages(lastBot.el, lastBot.el._artifacts);
        }
        shown++;
      } else if (m.role === 'bashExecution') {
        closeTurn();
        updateToolCard('bash-' + (m.timestamp || shown), 'bash', { command: m.command }, m.output, m.exitCode !== 0, m.exitCode === 0 ? '完成' : ('退出 ' + m.exitCode));
        shown++;
      } else if (m.role === 'compactionSummary') {
        closeTurn();
        var chBefore = Number(m.tokensBefore) || 0;
        addNotice(chBefore > 0 ? ('上下文已压缩 · 之前 ' + fmtTokensCN(chBefore)) : '上下文已压缩');
      } else if (m.role === 'branchSummary') {
        closeTurn();
        addNotice('分支摘要：' + (m.summary || '').slice(0, 200));
      } else if (m.role === 'custom' && m.display) {
        closeTurn();
        var txt2 = contentText(m.content);
        if (txt2) { addNotice(txt2); shown++; }
      }
    });
    closeTurn();
    if (shown > 0) {
      setEmptyVisible(false);
    } else if (!chat.querySelector('.login-card')) {
      setEmptyVisible(true);
    }
    var missing = missingToolCalls(messages || []);
    var interrupted = missing.length > 0;
    var lastUserPrompt = '';
    var lastRealRole = '';
    var lastAssistant: any = null;
    (messages || []).forEach(function (m?) {
      if (!m || !m.role || m.role === 'system' || m.role === 'toolResult') return;
      lastRealRole = m.role;
      if (m.role === 'user') lastUserPrompt = contentText(m.content);
      if (m.role === 'assistant') lastAssistant = m;
    });
    if (!interrupted) {
      if (lastRealRole === 'user') interrupted = true;
      else if (lastAssistant && /aborted|interrupted/i.test(String(lastAssistant.stopReason || ''))) interrupted = true;
    }
    if (interrupted) {
      S.lastUserText = lastUserPrompt || S.lastUserText || '';
      addInterruptCard({ prompt: lastUserPrompt, missing: missing });
    }
    if (folded > 0) {
      var fn = document.createElement('div');
      fn.className = 'notice';
      fn.textContent = '更早的 ' + folded + ' 条消息已折叠';
      chat.insertBefore(fn, chat.firstChild);
    }
    if (S.models.length === 0) addLoginCard();
    resetScrollAnchor();
    trimChatDom();
    scrollBottom(true);
    requestAnimationFrame(function () { chat.classList.remove('bulk-render'); });
  }

  // ---------------- streaming assistant ----------------
  // 每段思考一个独立折叠卡，按 思考 → 工具 → 思考 的真实顺序排进消息流。
  // 旧实现把整轮所有思考堆进同一个 details（用户截图里 144k 字全在一个窗），
  // 工具和正文夹在中间也看不见顺序。现在 beginThinkRound 每次新建一张卡，
  // 摘要只计本段字数；上一段在工具/正文开始前就被 endThinkSpinner 停表。
  function endThinkSpinner(view?) {
    if (!view) return;
    view.thinkRoundActive = false;
    // 停的是「当前这张卡」。旧实现整轮共用一张卡所以无所谓；现在每段一张，
    // 必须把上一段的转圈也停掉，否则它会一直转到回合结束。
    if (view.thinkBody) stopThinkCard(view.thinkBody);
  }
  function fmtThinkChars(n?) {
    n = Number(n) || 0;
    if (n >= 1000) return (Math.round(n / 100) / 10).toFixed(1) + 'k';
    return String(n);
  }
  function refreshThinkSummary(view?) {
    if (!view || !view.thinkCard) return;
    refreshThinkCard(view.thinkBody, view.thinkRoundActive);
  }
  /** 刷某一张思考卡的摘要与转圈。active 缺省按「是不是当前活动卡」判。 */
  function refreshThinkCard(bodyEl?,  active?) {
    var det = bodyEl && bodyEl.parentNode;
    if (!det || !det.classList || !det.classList.contains('thinking')) return;
    var s = det.querySelector('summary');
    if (!s) return;
    var isActive = active === undefined ? !!(S.current && S.current.thinkBody === bodyEl && S.current.thinkRoundActive) : !!active;
    var chars = String(bodyEl.textContent || '').length;
    var label = thinkSummaryText(isActive, fmtThinkChars(chars));
    // 旋转指示器必须常驻同一个节点、只切显隐：以前每次刷新都重写 innerHTML，
    // 新 span 的 CSS 动画从 0° 重新开始，看起来就是「一直闪、不转」。
    var spin = s._piSpin, txt = s._piText;
    if (!spin || !txt || spin.parentNode !== s) {
      s.textContent = '';
      spin = document.createElement('span');
      spin.className = 'think-spin';
      txt = document.createTextNode('');
      s.appendChild(spin);
      s.appendChild(txt);
      s._piSpin = spin;
      s._piText = txt;
    }
    var want = isActive ? '' : 'none';
    if (spin.style.display !== want) spin.style.display = want;
    if (txt.nodeValue !== label) txt.nodeValue = label;
  }
  /** 某段思考结束：把它那张卡的转圈停掉、摘要换成「思考过程」。 */
  function stopThinkCard(bodyEl?) {
    refreshThinkCard(bodyEl, false);
  }
  /** 让折叠标题跟上当前动作（工具名 / 生成回答）。调用点见 toolcall 与文本增量。 */
  function setThinkActivity(view?,  activity?) {
    if (!view) return;
    var next = String(activity || '').trim();
    if (view.thinkActivity === next) return;
    view.thinkActivity = next;
    if (view.thinkRoundActive) refreshThinkSummary(view);
  }
  function beginThinkRound(view?) {
    // 新的一段思考 = 新的一张折叠卡，追加到消息流末尾（工具组之后）。
    var det = document.createElement('details');
    det.className = 'thinking';
    det.innerHTML = '<summary></summary><div class="think-body"></div>' +
      '<button type="button" class="think-jump hidden" aria-label="回到思考底部">↓</button>';
    det.querySelector('summary').textContent = thinkSummaryText(true, '0');
    det.open = false;
    view.body.appendChild(det);
    view.thinkCard = det;
    view.thinkBody = det.querySelector('.think-body');
    view.thinkRoundEl = det;
    view.thinkRoundBody = view.thinkBody;
    view.thinkRoundActive = true;
    view.thinkRounds = (view.thinkRounds || 0) + 1;
    installScrollFollow(view.thinkBody);
    var tj = det.querySelector('.think-jump');
    if (tj) tj.addEventListener('click', function (e?) {
      e.preventDefault();
      e.stopPropagation();
      var box = view.thinkBody;
      if (!box) return;
      box._follow = true;
      box.scrollTop = box.scrollHeight;
      tj.classList.add('hidden');
    });
    followScrollEl(view.thinkBody);
    refreshThinkSummary(view);
    return view.thinkBody;
  }
  // Keep the inner thinking scroll pinned unless the reader scrolled it up.
  function paintThinkText(view?,  el?,  text?) {
    var box = el && el.parentNode && el.parentNode.classList &&
      el.parentNode.classList.contains('think-body') ? el.parentNode : (view && view.thinkBody);
    var keep = box && box._follow === false ? box.scrollTop : -1;
    el.textContent = text;
    if (box) {
      if (keep >= 0) box.scrollTop = keep;
      else followScrollEl(box);
    }
  }
  function dropThinkRound(view?,  el?) {
    // 删掉指定那段思考的整张卡（空思考不留占位）。不传 el 时删当前卡。
    var target = el && el.parentNode ? el.parentNode : view.thinkRoundEl;
    if (target && target.parentNode) target.parentNode.removeChild(target);
    if (target === view.thinkCard) {
      view.thinkCard = null;
      view.thinkBody = null;
      view.thinkRoundEl = null;
      view.thinkRoundBody = null;
      view.thinkRoundActive = false;
    }
    view.thinkRounds = Math.max(0, (view.thinkRounds || 0) - 1);
  }

  function startAssistant() {
    var prev = chat.lastElementChild;
    // A status notice between tool loops must not split the assistant turn
    // into two cards (and restart the thinking window).
    while (prev && prev.classList && prev.classList.contains('notice')) {
      prev = prev.previousElementSibling;
    }
    if (prev && prev.classList && prev.classList.contains('bot') && prev._view) {
      // one task = one card: reuse the previous assistant card across tool loops
      var v = prev._view;
      var acts = prev.querySelector('.msg-actions');
      if (acts && acts.parentNode) acts.parentNode.removeChild(acts);
      v.blocks = {};
      v.textEls = {};
      v.thinkEls = {};
      v.toolEls = {};
      // 每一次模型回答都是新的「一段」：上一段已经用过的工具组要封口，
      // 这一段的工具另起新组。否则整轮所有工具都并进同一个框，用户看到的
      // 就是「8 张思考卡连成一排 + 底下 9 步挤一堆」。
      // 正文（text_start）本来就会 closeToolGroups，这里补的是「模型没说话
      // 就直接又调工具」的情形。
      closeToolGroups(v.body);
      v.thinkRoundActive = false;
      v.el.classList.add('streaming');
      S.current = v;
      scrollBottom();
      return v;
    }
    var el = document.createElement('div');
    el.className = 'msg bot streaming';
    el.innerHTML = '<div class="who"><span class="dot"></span>Pi</div><div class="body"></div>';
    chat.appendChild(el);
    trimChatDom();
    setEmptyVisible(false);
    var view = {
      el: el,
      body: el.querySelector('.body'),
      blocks: {},
      textEls: {},
      thinkEls: {},
      toolEls: {},
      thinkCard: null,
      thinkBody: null,
      thinkRoundEl: null,
      thinkRoundBody: null,
      thinkRoundActive: false,
      thinkRounds: 0,
      artifacts: []
    };
    el._view = view;
    S.current = view;
    scrollBottom();
    return view;
  }

  function ensureCurrent() {
    return S.current || startAssistant();
  }

  function queueTextRender(view?,  idx?,  text?) {
    var block = view.blocks[idx];
    if (!block) {
      block = view.blocks[idx] = { type: 'text', text: '' };
      var textEl = document.createElement('div');
      textEl.className = 'text';
      view.body.appendChild(textEl);
      view.textEls[idx] = textEl;
    }
    block.text = text;
    var el = view.textEls[idx];
    if (!el) return;
    // 只重绘本帧真正变化过的文本块，避免每个 delta 重刷整条消息
    el._pendingText = text;
    if (!view._renderQueued) {
      view._renderQueued = true;
      clearTimeout(view._renderTimer);
      // 流式重绘的节奏跟屏幕刷新率走：一帧最多重绘一次，且不跟布局抢同一帧。
      // 用 rAF 而不是固定 120ms —— 120Hz 屏上 120ms 会攒 14 帧的字一次刷出来，
      // 视觉上就是「一顿一顿」。rAF + 最小间隔 40ms 兼顾顺滑与开销。
      var minGap = isVisibleSlot() ? 40 : 400;
      view._renderTimer = setTimeout(function () {
        view._renderTimer = 0;
        view._renderRaf = requestAnimationFrame(function () {
          view._renderRaf = 0;
          view._renderQueued = false;
          Object.keys(view.textEls).forEach(function (k?) {
            var te = view.textEls[k];
            if (!te || te._pendingText == null) return;
            var pending = te._pendingText;
            te._pendingText = null;
            if (!te.isConnected) return;
            var prev = te._renderedText || '';
            var appended = pending.length > prev.length && pending.indexOf(prev) === 0;
            // 流式的常态是纯追加。整块 innerHTML 会销毁重建已有节点（长回复一次
            // 30ms+），所以追加时只动尾部：
            //   - 已经排版过的部分保持不动（存在 _typedLen 之前的内容）
            //   - 尾巴用一个独立 span 承接，只对它做 Markdown
            // 这样每次重绘的成本只跟「新增的那几十个字」有关，与全文长度无关。
            if (appended && te._tailEl) {
              var typed = te._typedLen || 0;
              var tail = pending.slice(typed);
              // 段落边界（空行）到了：把尾巴排版成正式段落「冻结」下来，
              // 再开一个新尾巴。已冻结的部分永不再动 —— 单次重排成本只跟这一段
              // 有关，跟整篇长度无关（不会随回复变长而越来越卡）。
              var br = tail.lastIndexOf('\n\n');
              if (br >= 0) {
                var done = tail.slice(0, br);
                var rest = tail.slice(br + 2);
                var frag = document.createElement('div');
                frag.innerHTML = md(done);
                while (frag.firstChild) te.insertBefore(frag.firstChild, te._tailEl);
                te._typedLen = typed + br + 2;
                te._tailEl.textContent = rest;
              } else {
                te._tailEl.textContent = tail;
              }
              te._renderedText = pending;
              te._plain = false;
              return;
            }
            if (pending.length > 4000) {
              // 超长回复：纯文本 + 增量追加，收尾时再整体排版一次
              if (!te._plain) { te.textContent = pending; te._plain = true; te._tailEl = null; }
              else if (appended) te.appendChild(document.createTextNode(pending.slice(prev.length)));
              else te.textContent = pending;
              te._renderedText = pending;
              return;
            }
            // 首次 / 非追加：整体排版一次，并挂上尾节点准备后续增量
            te.innerHTML = md(pending);
            te._plain = false;
            te._typedLen = pending.length;
            te._tailEl = document.createElement('span');
            te._tailEl.className = 'stream-tail';
            te.appendChild(te._tailEl);
            te._renderedText = pending;
          });
          if (slots[activeSlot] && slots[activeSlot].current === view) scrollBottom();
        });
      }, minGap);
    }
  }

  function handleMessageUpdate(ev?) {
    var up = ev.assistantMessageEvent;
    if (!up) return;
    var view = ensureCurrent();
    var idx = up.contentIndex;
    if (up.type === 'text_start') {
      endThinkSpinner(view);
      closeToolGroups(view.body);
      view.blocks[idx] = { type: 'text', text: '' };
      var el = document.createElement('div');
      el.className = 'text';
      view.body.appendChild(el);
      view.textEls[idx] = el;
    } else if (up.type === 'text_delta') {
      var block = view.blocks[idx];
      if (!block || block.type !== 'text') {
        block = view.blocks[idx] = { type: 'text', text: '' };
        var e2 = document.createElement('div');
        e2.className = 'text';
        view.body.appendChild(e2);
        view.textEls[idx] = e2;
      }
      block.text += up.delta || '';
      queueTextRender(view, idx, block.text);
    } else if (up.type === 'text_end') {
      var b3 = view.blocks[idx] || (view.blocks[idx] = { type: 'text', text: '' });
      if (up.content != null) b3.text = up.content;
      if (view.textEls[idx]) {
        view.textEls[idx]._pendingText = null;
        view.textEls[idx]._renderedText = null;
        view.textEls[idx]._tailEl = null;
        view.textEls[idx]._typedLen = 0;
        view.textEls[idx].innerHTML = md(b3.text);
        view.textEls[idx]._plain = false;
        decorateCodeBlocks(view.textEls[idx]);
      }
      scrollBottom();
    } else if (up.type === 'thinking_start') {
      view.blocks[idx] = { type: 'thinking', text: '' };
      view.thinkEls[idx] = beginThinkRound(view);
      refreshThinkSummary(view);
    } else if (up.type === 'thinking_delta') {
      if (!view.blocks[idx] || view.blocks[idx].type !== 'thinking') {
        view.blocks[idx] = { type: 'thinking', text: '' };
        view.thinkEls[idx] = beginThinkRound(view);
      }
      if (!view.thinkEls[idx]) view.thinkEls[idx] = beginThinkRound(view);
      view.blocks[idx].text += up.delta || '';
      var thEl = view.thinkEls[idx];
      var thNow = Date.now();
      if (!thEl._paintAt || thNow - thEl._paintAt >= (isVisibleSlot() ? 140 : 500)) {
        paintThinkText(view, thEl, view.blocks[idx].text);
        thEl._paintAt = thNow;
        // 摘要要刷「这张卡」，不是 view 上可能已指向下一段的当前卡。
        refreshThinkCard(thEl);
        scrollBottom();
      }
    } else if (up.type === 'thinking_end') {
      if (!view.blocks[idx]) view.blocks[idx] = { type: 'thinking', text: '' };
      if (up.content != null) view.blocks[idx].text = up.content;
      var roundBody = view.thinkEls[idx];
      if (roundBody) {
        paintThinkText(view, roundBody, view.blocks[idx].text);
        if (!String(view.blocks[idx].text || '').trim()) {
          dropThinkRound(view, roundBody);
          view.thinkEls[idx] = null;
        } else {
          stopThinkCard(roundBody);
        }
      }
      // Thinking is over the moment the model starts answering or calling a
      // tool; the spinner must not keep turning through the rest of the turn.
      endThinkSpinner(view);
    } else if (up.type === 'toolcall_start') {
      endThinkSpinner(view);
      setThinkActivity(view, '');
      // Pi's toolcall_start carries only contentIndex/partial; the id and name
      // live in partial.content[contentIndex]. Creating a card with undefined
      // left a duplicate "运行中" card that never settled.
      var pb = up.partial && up.partial.content && up.partial.content[idx];
      var tid = up.id || (pb && (pb.id || pb.toolCallId)) || '';
      var tname = up.toolName || (pb && (pb.name || pb.toolName)) || 'tool';
      var targs = (pb && (pb.arguments || pb.args)) || {};
      view.blocks[idx] = { type: 'toolCall', id: tid || null, name: tname, argsText: '', args: targs };
      view.toolEls[idx] = tid ? ensureToolCard(tid, tname, targs, view.body) : null;
    } else if (up.type === 'toolcall_delta') {
      var tb = view.blocks[idx];
      if (!tb) {
        tb = view.blocks[idx] = { type: 'toolCall', id: null, name: 'tool', argsText: '' };
      }
      tb.argsText = (tb.argsText || '') + (up.delta || '');
      var c2 = tb.id ? S.toolCards[tb.id] : null;
      var argNow = Date.now();
      if (c2 && (!c2._argPaintAt || argNow - c2._argPaintAt >= (isVisibleSlot() ? 140 : 500))) {
        c2.argsEl.textContent = tb.argsText;
        c2._argPaintAt = argNow;
      }
    } else if (up.type === 'toolcall_end') {
      var tc = up.toolCall || {};
      var tb2 = view.blocks[idx];
      if (!tb2) tb2 = view.blocks[idx] = { type: 'toolCall', id: tc.id, name: tc.name, argsText: '' };
      tb2.id = tc.id || tb2.id;
      tb2.name = tc.name || tb2.name;
      tb2.args = tc.arguments || {};
      if (S.toolCards[tb2.id]) {
        S.toolCards[tb2.id].argsEl.textContent = pretty(tb2.args);
        S.toolCards[tb2.id].argEl.textContent = toolSummaryArg(tb2.name, tb2.args);
        S.toolCards[tb2.id].nameEl.textContent = toolDisplayName(tb2.name);
      } else {
        var endCard = ensureToolCard(tb2.id, tb2.name, tb2.args, view.body);
        view.toolEls[idx] = endCard;
      }
    }
  }

  function finishAssistant(msg?) {
    var view = S.current;
    var msgArts = artifactsForMessage(msg);
    if (!view) {
      var r = renderAssistantMessage(msg, null);
      if (msgArts.length) r.el._artifacts = msgArts;
      addMsgActions(r.el, 'assistant', function () {
        return (msg.content || []).filter(function (b?) { return b && b.type === 'text'; })
          .map(function (b?) { return b.text || ''; }).join('\n');
      });
      ensureArtifactAction(r.el);
      showArtifactsAsImages(r.el, msgArts);
      scrollBottom();
      return;
    }
    // Tool loops run after message_end, so the authoritative content is the
    // only reliable place to learn which files this turn produced.
    msgArts.forEach(function (p?) {
      if (!view.artifacts) view.artifacts = [];
      if (view.artifacts.indexOf(p) < 0) view.artifacts.unshift(p);
    });
    // 用权威内容更新已有块
    (msg.content || []).forEach(function (block?,  idx?) {
      if (!block) return;
      if (block.type === 'text') {
        var b = view.blocks[idx];
        if (!b || b.type !== 'text') {
          b = view.blocks[idx] = { type: 'text', text: '' };
          var el = document.createElement('div');
          el.className = 'text';
          // 插到对应位置不严格，追加即可
          view.body.appendChild(el);
          view.textEls[idx] = el;
        }
        b.text = block.text || '';
        view.textEls[idx]._pendingText = null;
        paintTextElement(view.textEls[idx], b.text);
      } else if (block.type === 'thinking') {
        var txt = String(block.thinking || '').trim();
        var rb = view.thinkEls[idx];
        if (!rb) {
          if (!txt) return;
          rb = beginThinkRound(view);
          view.thinkEls[idx] = rb;
        }
        if (!txt) {
          dropThinkRound(view, rb);
          view.thinkEls[idx] = null;
          return;
        }
        paintThinkText(view, rb, block.thinking || '');
        stopThinkCard(rb);
        view.blocks[idx] = view.blocks[idx] || { type: 'thinking', text: '' };
        view.blocks[idx].text = block.thinking || '';
        return;
      } else if (block.type === 'toolCall') {
        // todo_write 只有清单卡片，没有工具卡，card 可能为 null。
        if (String(block.name || '').toLowerCase() === 'todo_write') {
          try { if (renderTodoCard(block.arguments, null, view.body)) return; } catch (e) {}
        }
        var card = ensureToolCard(block.id, block.name, block.arguments, view.body);
        if (card) {
          card.argsEl.textContent = pretty(block.arguments || {});
          card.argEl.textContent = toolSummaryArg(block.name, block.arguments);
        }
      }
    });
    endThinkSpinner(view);
    if (msg.stopReason === 'error' && msg.errorMessage && !noticeNoise(msg.errorMessage)) {
      var er = document.createElement('div');
      er.className = 'card-error';
      er.textContent = msg.errorMessage;
      view.body.appendChild(er);
    }
    view.el.classList.remove('streaming');
    // 本轮真正写出来的文件（含无扩展名的中文文件）直接扫工作目录，
    // 不再依赖命令文本解析。推断失败也不影响历史里已记的产出。
    try {
      var fs2 = scanTurnArtifacts(renderSlot);
      fs2.forEach(function (p?) { recordArtifact(p); });
    } catch (e) {}
    // 被 abort 的回合可能一个字都没吐就结束了：这种空卡片留着只是一块空白 + 一排
    // 没意义的按钮。没有正文、没有工具卡、没有产物时直接移除。
    if (view.el.parentNode && !String(view.body.textContent || '').trim() &&
        !view.body.querySelector('.tool-card, .thinking, img, video, audio') &&
        !(view.artifacts && view.artifacts.length)) {
      if (S.current === view) S.current = null;
      view.el.parentNode.removeChild(view.el);
      return;
    }
    if (view.artifacts && view.artifacts.length) view.el._artifacts = view.artifacts;
    addMsgActions(view.el, 'assistant', function () {
      var out: any[] = [];
      Object.keys(view.blocks).forEach(function (k?) {
        var b = view.blocks[k];
        if (b && b.type === 'text' && b.text) out.push(b.text);
      });
      return out.join('\n');
    });
    ensureArtifactAction(view.el);
    // 本轮用时：起点在 agent_start 记到 slot 上，这里收尾时算差值。
    // 取不到起点（例如中途切过槽）就不写，别显示一个假数字。
    try {
      var elSl = slots[renderSlot];
      if (elSl && elSl.turnStartedAt) markElapsed(view.el, Date.now() - elSl.turnStartedAt);
    } catch (e) {}
    showArtifactsAsImages(view.el, view.artifacts);
    try { refreshChatImages(view.el); } catch (e) {}
    S.current = null;
    scrollBottom();
  }

  // ---------------- events ----------------
  function closeExtUi() {
    hideSheetLayer($('extuiSheet'), $('extuiScrim'));
  }
  function respondExt(extra?) {
    var cur = S.extUi;
    if (!cur) return;
    S.extUi = null;
    closeExtUi();
    var o = { type: 'extension_ui_response', id: cur.id };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    var slot = cur.slot == null ? renderSlot : cur.slot;
    rpcSendTo(slot, o);
    setTimeout(function () { drainExtQueue(slot); }, 160);
  }

  function drainExtQueue(slot?) {
    slot = clampSlot(slot);
    if (S.extUi) return;
    var q = slots[slot].pendingUi;
    if (!q || !q.length) return;
    var ev = q.shift();
    if (ev && ev._queuedAt && Date.now() - ev._queuedAt > 110000) {
      // Pi's confirm timeout is 120s; showing an expired sheet would only
      // confuse the user because the tool call has already been blocked.
      drainExtQueue(slot);
      return;
    }
    handleExtensionUi(ev, slot);
  }
  var lastNotifyMsg = '', lastNotifyAt = 0;

  // ---------------- ask_user：对话流里的提问卡片 ----------------
  // 为什么要自己解析标题：RPC 的 select 只能回传一个字符串，装不下「多选」和
  // 「说明」。pi-ask.js 把整份问题 JSON 放进 input 的 title，前缀是 PI_ASK_V1:；
  // 这里认出来就渲染成卡片，提交时把答案写成 JSON 回填。没有前缀（普通
  // ctx.ui.input，或者终端里跑的 Pi）就走原来的输入框，行为不变。
  var ASK_TAG = 'PI_ASK_V1:';
  // 当前挂在对话流里的提问卡片：{ id, slot, el, questions, answer }
  var askCards: any = {};

  function parseAskTitle(title?) {
    var s = String(title || '');
    if (s.indexOf(ASK_TAG) !== 0) return null;
    var data = null;
    try { data = JSON.parse(s.slice(ASK_TAG.length)); } catch (e) { return null; }
    if (!data || !Array.isArray(data.questions) || !data.questions.length) return null;
    var out: any[] = [];
    for (var i = 0; i < data.questions.length; i++) {
      var q = data.questions[i];
      if (!q || typeof q.question !== 'string' || !q.question.trim()) continue;
      var opts: any[] = [];
      if (Array.isArray(q.options)) {
        for (var j = 0; j < q.options.length; j++) {
          var o = q.options[j];
          if (!o || typeof o.label !== 'string' || !o.label.trim()) continue;
          opts.push({
            label: String(o.label).trim(),
            description: typeof o.description === 'string' ? o.description.trim() : ''
          });
        }
      }
      out.push({ question: q.question.trim(), options: opts, multiple: q.multiple === true });
    }
    return out.length ? out : null;
  }

  function askCardSubmit(card?) {
    if (!card || card.done) return;
    var answers: any[] = [];
    var any = false;
    card.questions.forEach(function (q?,  i?) {
      var st = card.answer[i] || { selected: [], free: '' };
      var free = String(st.free || '').trim();
      var sel = (st.selected || []).slice();
      if (sel.length || free) any = true;
      answers.push({ selected: sel, free: free });
    });
    if (!any) { toast('先选一项，或者写点东西'); return; }
    card.done = true;
    settleAskCard(card, answers);
  }

  function askCardCancel(card?) {
    if (!card || card.done) return;
    card.done = true;
    settleAskCard(card, null);
  }

  /** 把卡片收尾：回填答案给 Pi，并把卡片变成只读的「已回答」样子。 */
  function settleAskCard(card?,  answers?) {
    var payload = answers
      ? { type: 'extension_ui_response', id: card.id, value: JSON.stringify({ answers: answers }) }
      : { type: 'extension_ui_response', id: card.id, cancelled: true };
    try { rpcSendTo(card.slot, payload); } catch (e) {}
    delete askCards[card.id];
    try {
      var box = card.el;
      if (box) {
        box.classList.add('done');
        var acts = box.querySelector('.ask-acts');
        if (acts) acts.parentNode.removeChild(acts);
        var summary = document.createElement('div');
        summary.className = 'ask-summary';
        if (!answers) {
          summary.textContent = '已跳过，没有回答';
        } else {
          var bits: any[] = [];
          answers.forEach(function (a?,  i?) {
            var picked = (a.selected || []).slice();
            if (a.free) picked.push(a.free);
            if (!picked.length) return;
            bits.push(card.questions.length > 1
              ? '第 ' + (i + 1) + ' 题：' + picked.join('、')
              : picked.join('、'));
          });
          summary.textContent = bits.length ? '已回答：' + bits.join('；') : '已跳过，没有回答';
        }
        box.appendChild(summary);
        // 选项和输入框都不该再能点。
        Array.prototype.forEach.call(box.querySelectorAll('button, input'), function (el?) {
          el.disabled = true;
        });
      }
    } catch (e) {}
    // 回答完就往下跳：卡片收尾时按钮行没了、多出「已回答」一行，高度会变；
    // 用户此刻刚点完，视线本来就该跟着回答继续往下走。
    followBottom = true;
    scrollHeightSeen = 0;
    setTimeout(function () { scrollBottom(true); }, 30);
    setTimeout(function () { scrollBottom(true); }, 260);
    setTimeout(function () { drainExtQueue(card.slot); }, 160);
  }

  function renderAskCard(questions?,  ev?,  slot?) {
    var wrap = document.createElement('div');
    wrap.className = 'msg bot ask-card';
    var head = document.createElement('div');
    head.className = 'ask-head';
    head.innerHTML = '<span class="ask-ico">◍</span><span class="ask-who">Pi 想问你</span>';
    wrap.appendChild(head);

    var card: any = {
      id: ev.id,
      slot: slot == null ? renderSlot : slot,
      el: wrap,
      questions: questions,
      answer: questions.map(function () { return { selected: [], free: '' }; }),
      done: false
    };
    askCards[ev.id] = card;

    questions.forEach(function (q?,  qi?) {
      var block = document.createElement('div');
      block.className = 'ask-q';

      var title = document.createElement('div');
      title.className = 'ask-title';
      title.textContent = q.question;
      if (q.multiple) {
        var tag = document.createElement('span');
        tag.className = 'ask-multi';
        tag.textContent = '可多选';
        title.appendChild(tag);
        // 已选几项写在这里，多选时点了几下一目了然。
        var cnt = document.createElement('span');
        cnt.className = 'ask-count';
        title.appendChild(cnt);
        card.counts = card.counts || [];
        card.counts[qi] = cnt;
      }
      block.appendChild(title);

      q.options.forEach(function (o?,  oi?) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'ask-opt' + (q.multiple ? ' multi' : '');
        var mark = document.createElement('span');
        mark.className = 'ask-mark';
        var body = document.createElement('span');
        body.className = 'ask-opt-body';
        var label = document.createElement('span');
        label.className = 'ask-opt-label';
        label.textContent = o.label;
        body.appendChild(label);
        if (o.description) {
          var desc = document.createElement('span');
          desc.className = 'ask-opt-desc';
          desc.textContent = o.description;
          body.appendChild(desc);
        }
        row.appendChild(mark);
        row.appendChild(body);
        row.addEventListener('click', function () {
          if (card.done) return;
          var st = card.answer[qi];
          if (q.multiple) {
            var at = st.selected.indexOf(o.label);
            if (at >= 0) st.selected.splice(at, 1); else st.selected.push(o.label);
          } else {
            st.selected = st.selected[0] === o.label ? [] : [o.label];
          }
          // 单选也走「提交回答」，不自动提交：点一下就能看见选中态，
          // 反悔还能改，跟设计稿里的按钮一致。
          syncAskCard(card);
        });
        block.appendChild(row);
      });

      // 自由输入：有选项时它是「或者直接写你的回答」，没选项时它就是主要输入。
      var input = document.createElement('input');
      input.className = 'ask-free';
      input.type = 'text';
      input.placeholder = q.options.length ? '或者直接写你的回答…' : '在这里写你的回答…';
      input.addEventListener('input', function () {
        card.answer[qi].free = input.value;
      });
      // 键盘弹起来会把卡片顶上去，输入框常常跑到屏幕外。聚焦后等一帧
      // （布局要等 IME inset 落定），把它滚到可见区中间偏上，留出键盘高度。
      input.addEventListener('focus', function () {
        scrollAskInputIntoView(input);
      });
      input.addEventListener('keydown', function (e?) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (q.multiple || !q.options.length) askCardSubmit(card);
      });
      block.appendChild(input);
      wrap.appendChild(block);
    });

    var acts = document.createElement('div');
    acts.className = 'ask-acts';
    var submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'ask-submit';
    submit.textContent = '提交回答';
    submit.addEventListener('click', function () { askCardSubmit(card); });
    var skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'ask-skip';
    skip.textContent = '不回答';
    skip.addEventListener('click', function () { askCardCancel(card); });
    acts.appendChild(submit);
    acts.appendChild(skip);
    wrap.appendChild(acts);

    card.sync = function () { syncAskCard(card); };
    syncAskCard(card);
    return wrap;
  }

  /**
   * 键盘弹起来时把提问卡片的输入框滚进可见区。
   *
   * 为什么不能只靠 scrollIntoView：WebView 在 IME 弹出后要过一两帧才把
   * 可视高度改好，第一帧算出来的位置是错的，滚了等于没滚。所以等两帧再滚，
   * 并且按「可视高度减去键盘高度」来留白，让输入框落在可见区下三分之一处。
   */
  /**
   * 键盘弹起来时把提问卡片摆到可见区里。
   *
   * 目标不是「让输入框露出来」，而是「让整张卡片尽量完整地露出来」：
   * 卡片通常比键盘之上那块空间高，只盯着输入框滚就会把题干和选项顶飞，
   * 用户看到的是半截卡片，不知道该选什么。
   *
   * 所以优先把卡片顶边对齐到可见区顶；只有卡片比可见区还矮时才退回
   * 「滚到输入框可见」。可见区取 chatScroll 的矩形再被 composer 截一刀。
   */
  function scrollAskInputIntoView(input?) {
    var tries = 0;
    function place() {
      tries++;
      if (!input || !input.isConnected) return;
      var card = input.closest ? input.closest('.ask-card') : null;
      if (!card) return;

      // 只滚卡片内部，绝不滚聊天区。
      //
      // 卡片有 max-height + overflow-y:auto，能自己滚。之前还留了一条
      // 「卡片放得下就滚聊天区」的分支，结果它把聊天区滚了 36px，
      // 卡片顶部被裁掉 12px —— 实机上就是「起飞」。整张卡片的位置交给
      // 聊天区自己的滚动（用户滚的），我们只负责让输入框在卡片里可见。
      if (card.scrollHeight > card.clientHeight + 2) {
        var cRect = card.getBoundingClientRect();
        var iRect = input.getBoundingClientRect();
        if (iRect.top >= cRect.top + 4 && iRect.bottom <= cRect.bottom - 4) return;
        var target = card.scrollTop + (iRect.top - cRect.top) - (cRect.height * 0.55);
        card.scrollTop = Math.max(0, target);
      }
      // 键盘还在动就再等一帧重算；最多三次，避免和用户的滚动打架。
      if (tries < 3) setTimeout(place, 100);
    }
    requestAnimationFrame(function () { requestAnimationFrame(place); });
  }

  /** 把选中状态画到卡片上（圆点/方框）。 */
  function syncAskCard(card?) {
    if (!card || !card.el) return;
    var blocks = card.el.querySelectorAll('.ask-q');
    for (var i = 0; i < blocks.length; i++) {
      var st = card.answer[i] || { selected: [] };
      var opts = blocks[i].querySelectorAll('.ask-opt');
      for (var j = 0; j < opts.length; j++) {
        var label = opts[j].querySelector('.ask-opt-label');
        var on = label && st.selected.indexOf(label.textContent) >= 0;
        opts[j].classList.toggle('on', !!on);
      }
      // 多选计数：没选时不显示，选了才写「已选 N 项」。
      var cnt = card.counts && card.counts[i];
      if (cnt) {
        var n = (st.selected || []).length;
        cnt.textContent = n ? '已选 ' + n + ' 项' : '';
        cnt.classList.toggle('hidden', !n);
      }
    }
  }

  function handleExtensionUi(ev?,  slot?) {
    if (!ev || !ev.method) return;
    if (ev.method === 'notify') {
      var nm = String(ev.message || '');
      addNotification(nm, ev.notifyType || 'info');
      var nowN = Date.now();
      if (nm && (nm !== lastNotifyMsg || nowN - lastNotifyAt > 8000)) {
        lastNotifyMsg = nm; lastNotifyAt = nowN; toast(nm);
      }
      return;
    }
    if (ev.method === 'setStatus') {
      var sslot = slot == null ? renderSlot : clampSlot(slot);
      var sm = slotExtStatus[sslot] || (slotExtStatus[sslot] = {});
      var sk = ev.statusKey || 'ext';
      if (ev.statusText) sm[sk] = String(ev.statusText); else delete sm[sk];
      renderExtStatus();
      return;
    }
    if (ev.method === 'setWidget') {
      var wslot = slot == null ? renderSlot : clampSlot(slot);
      var wm = slotExtWidget[wslot] || (slotExtWidget[wslot] = {});
      var wk = ev.widgetKey || 'ext';
      if (Array.isArray(ev.widgetLines)) wm[wk] = ev.widgetLines.map(String).slice(0, 8); else delete wm[wk];
      renderExtStatus();
      return;
    }
    if (ev.method === 'setTitle' || ev.method === 'set_editor_text') return;
    if (S.extUi) {
      // One sheet at a time, but do not cancel the newcomer: another extension
      // (motus + permission) can ask in the same turn. Queue it and let
      // respondExt drain it.
      var qs = slot == null ? renderSlot : clampSlot(slot);
      var pq = slots[qs].pendingUi;
      if (!pq) pq = slots[qs].pendingUi = [];
      try { ev._queuedAt = Date.now(); } catch (e) {}
      pq.push(ev);
      toast('还有一个确认，处理完当前会继续');
      return;
    }
    if (ev.method === 'input' || ev.method === 'editor') {
      var target = slot == null ? renderSlot : slot;
      // ask_user 的富卡片：问题 JSON 藏在 title 里，认出来就挂进对话流。
      var asked = ev.method === 'input' ? parseAskTitle(ev.title) : null;
      if (asked) {
        var cardEl = renderAskCard(asked, ev, target);
        chat.appendChild(cardEl);
        trimChatDom();
        setEmptyVisible(false);
        scrollBottom(true);
        return;
      }
      piPrompt(ev.title || '', ev.prefill || ev.placeholder || '').then(function (v?) {
        rpcSendTo(target, Object.assign({ type: 'extension_ui_response', id: ev.id }, v == null ? { cancelled: true } : { value: v }));
      });
      return;
    }
    S.extUi = { id: ev.id, method: ev.method, slot: slot == null ? renderSlot : slot, ev: ev };
    $('extuiTitle').textContent = ev.title || (ev.method === 'select' ? '请选择' : '确认');
    $('extuiMessage').textContent = ev.message || '';
    var opts = $('extuiOptions');
    opts.innerHTML = '';
    if (ev.method === 'select' && Array.isArray(ev.options)) {
      ev.options.forEach(function (o?) {
        var b = document.createElement('button');
        b.className = 'set-btn';
        b.textContent = String(o);
        b.addEventListener('click', function () { respondExt({ value: o }); });
        opts.appendChild(b);
      });
      $('extuiAllow').classList.add('hidden');
      $('extuiDeny').textContent = '取消';
    } else {
      $('extuiAllow').classList.remove('hidden');
      $('extuiDeny').textContent = '拒绝';
    }
    showSheetLayer($('extuiSheet'), $('extuiScrim'));
  }

  // "等待连接" / "插入中" tags are one-shot state, not decoration: drop them as
  // soon as the turn they were waiting for starts or ends.
  function clearPendingTags(slot?) {
    try {
      var sl = slots[slot];
      if (!sl) return;
      if (sl.pendingTag && sl.pendingTag.parentNode) sl.pendingTag.remove();
      sl.pendingTag = null;
      sl.pendingBubble = null;
      if (sl.steerTag && sl.steerTag.parentNode) sl.steerTag.remove();
      sl.steerTag = null;
      // Every .queue-tag is a transient state ("等待连接" / "插入中" / "已发送").
      // None of them should survive the turn they belong to.
      var stray = document.querySelectorAll('.queue-tag');
      Array.prototype.forEach.call(stray, function (t?) { if (t.parentNode) t.remove(); });
    } catch (e) {}
  }

  // A held message that finally went out: say so on the bubble for a moment,
  // then drop the tag instead of leaving "等待连接" up for the rest of the chat.
  function markPendingTagSent(slot?) {
    try {
      var sl = slots[slot];
      if (!sl) return;
      var tag = sl.pendingTag;
      sl.pendingTag = null;
      sl.pendingBubble = null;
      if (!tag) return;
      tag.textContent = '已发送';
      setTimeout(function () { if (tag.parentNode) tag.remove(); }, 1400);
    } catch (e) {}
  }

  function handleEvent(ev?,  slot?) {
    slot = slot == null ? renderSlot : clampSlot(slot);
    try { slots[slot].sawActivity = true; } catch (e) {}
    switch (ev.type) {
      case 'extension_ui_request':
        // A hidden slot cannot show the confirmation sheet right now, but
        // cancelling would silently fail every tool call in parallel/sub-agent
        // mode. Queue it and show the sheet when that slot becomes active.
        if (slot !== activeSlot) {
          var m = ev.method || '';
          if (m === 'setStatus' || m === 'setWidget' || m === 'setTitle' || m === 'set_editor_text') break;
          if (m === 'notify') {
            addNotification('后台会话：' + (ev.message || ''), ev.notifyType || 'info');
            addNotice('后台会话：' + (ev.message || ''));
            break;
          }
          var pq = slots[slot].pendingUi;
          if (!pq) pq = slots[slot].pendingUi = [];
          try { ev._queuedAt = Date.now(); } catch (e) {}
          pq.push(ev);
          var bgTitle = slots[slot].title || ('会话 ' + (slot + 1));
          addNotice('后台会话「' + bgTitle + '」需要确认：' + (ev.title || ev.method || '工具调用'));
          toast('后台会话「' + bgTitle + '」等待你确认，点开它可以处理');
          break;
        }
        handleExtensionUi(ev, slot);
        break;
      case 'agent_start': {
        var asl = slots[slot];
        S.turnOpen = true;
        S.turnHadAssistant = false;
        asl.turnState = 'busy';
        asl.turnStartedAt = Date.now();
        asl.currentTool = '';
        asl.subagentTasks = null;
        asl.subagentRunId = null;
        asl.backgroundTasks = null;
        // The turn is running, so anything that was waiting for it has landed.
        clearPendingTags(slot);
        renderSlotChips();
        try { syncDrawerRunningMarks(); } catch (e) {}
        try { updateQueueHint(); } catch (e) {}
        var qn0 = (asl.queuedPrompts || []).length;
        setStatus('busy', qn0 ? ('排队 ' + qn0) : '干活中');
        if (slot === activeSlot) notifyWork(qn0 ? ('正在执行任务，已排队 ' + qn0 + ' 条') : '干活中', true);
        setSendStop(true, slot);
        try { renderTaskStrip(); } catch (e) {}
        // The first prompt creates the session file; fetch its path so this
        // slot's chip can adopt the exact name the drawer shows.
        setTimeout(function () { try { sendCmdTo(slot, 'get_state'); } catch (e) {} }, 500);
        setTimeout(function () { syncSlotTitlesFromSessions(); }, 1100);
        break;
      }
      case 'agent_end':
        if (ev.willRetry) setStatus('busy', '重试中');
        // 模型这一轮已经结束，但 Pi 在发 agent_settled 之前还会跑扩展的
        // 收工钩子（治理门禁可能跑几十秒）。这期间显示「收尾中」，别让用户
        // 看到模型已经答完还挂着「干活中」以为卡死。
        else if (slot === activeSlot && S.streaming) setStatus('busy', '收尾中');
        break;
      case 'agent_settled': {
        var fsl = slots[slot];
        var settledOk = false;
        try {
        S.turnOpen = false;
        fsl.turnStartedAt = 0;
        fsl.currentTool = '';
        fsl.subagentTasks = null;
        fsl.subagentRunId = null;
        fsl.backgroundTasks = null;
        clearPendingTags(slot);
        // Reply-done notifications are emitted natively in PiService so they
        // still arrive when the WebView is frozen in the background.
        if (slot === activeSlot) {
          fsl.turnState = 'idle';
          if (!ev.aborted && !fsl.sawAssistant) {
            addNotice('Pi 本轮没有返回内容。可能是接口报错、模型不可用或上下文过长，请检查接口与日志。');
            setStatus('err', '无回复');
          }
          try { document.dispatchEvent(new CustomEvent('pi:assistant-done')); } catch (e) {}
          // 首轮结束后用默认模型给会话起个标题（只做一次，不打断用户）
          try { maybeAutoTitle(slot); } catch (e) {}
          try { maybeRefreshMemory(); } catch (e) {}
        } else {
          fsl.turnState = 'done';
          // 后台继续跑的会话结束时提醒一声（用户此时在看别的会话）
          try {
            var bgName = fsl.title || ('后台会话 ' + (slot + 1));
            toast('「' + bgName + '」' + (ev.aborted ? '已停止' : '已完成'));
            addNotification('后台会话' + (ev.aborted ? '已停止' : '已完成') + '：' + bgName, 'info');
          } catch (e) {}
        }
        renderSlotChips();
        try { syncDrawerRunningMarks(); } catch (e) {}
        setSendStop(false, slot);
        collapseTurnDetails(fsl);
        try { settleToolCards(fsl, !!ev.aborted); } catch (e) {}
        try { updateQueueHint(); } catch (e) {}
        try { renderTaskStrip(); } catch (e) {}
        if (!ev.aborted && fsl.queuedPrompts && fsl.queuedPrompts.length) {
          setTimeout(function () {
            var q = fsl.queuedPrompts;
            if (!q || !q.length) return;
            var item = q.shift();
            // 先标 inFlight 落盘再发送：进程若在这中间被杀，重启后这条会
            // 变成「可能已发送」，不会盲目补投造成重复。
            try {
              var sc = window.PiSchedCore;
              if (sc) localStorage.setItem(queueStoreKey(slot),
                sc.serializeQueue([{ text: item.text, images: item.images, state: 'inFlight' }].concat(q)));
            } catch (e) {}
            try { renderQueuedPrompts(); } catch (e) {}
            // The bubble appearing at the bottom is the feedback; a "已发送"
            // tag here would be wiped by the agent_start that follows anyway.
            addUser(item.text || '请看这些图片', item.images || []);
            setSendStop(true, slot);
            if (slot === activeSlot) {
              setStatus('busy', '发排队');
              addNotice('上一轮完成，正在发送排队消息：' + String(item.text || '图片').slice(0, 60));
            }
            sendCmdTo(slot, 'prompt', { message: item.text, images: item.images }, function (r?) {
              if (r && !r.success) {
                addNotice('排队消息发送失败：' + (r.error || '未连接'));
                q.unshift(item);
                try { renderQueuedPrompts(); } catch (e) {}
                if (q.length) setTimeout(function () { /* next settle retries */ }, 0);
              }
            });
            try { updateQueueHint(); } catch (e) {}
          }, 260);
        }
        try { if (slot === activeSlot) refreshChatImages(fsl.container); } catch (e) {}
        try { sendCmdTo(slot, 'get_state'); } catch (e) {}
        setTimeout(function () { syncSlotTitlesFromSessions(true); }, 350);
        try {
          if (bridge && bridge.dockRefresh) setTimeout(function () { bridge.dockRefresh(); }, 350);
        } catch (e) {}
        setStatus('live', ev.aborted ? '已停止' : '就绪');
        if (slot === activeSlot && ev.aborted) {
          try { addInterruptCard({ title: '本轮已停止', message: '这一轮没有跑完。已完成的内容已保留，可以点「继续」让 Pi 从中断处接着执行。' }); } catch (e) {}
        }
        if (slot === activeSlot) notifyWork(ev.aborted ? '已停止' : '已就绪', true);
        if (slot === activeSlot) workProgressDone();
        sendCmd('get_state');
        sendCmd('get_session_stats');
        if (slot === activeSlot) setTimeout(enforceThink, 260);
        if (slot === activeSlot && S.permRestartPending) { S.permRestartPending = false; try { restartRpc(); } catch (e) {} }
        settledOk = true;
        } finally {
          // 无论收尾流程里哪一步抛错，都不能把界面留在「干活中」+ 停止按钮。
          if (!settledOk) {
            try {
              fsl.turnState = 'idle';
              fsl.turnStartedAt = 0;
              fsl.currentTool = '';
              setSendStop(false, slot);
              if (slot === activeSlot) setStatus('live', '就绪');
            } catch (e) {}
          }
        }
        break;
      }
      case 'message_start':
        if (ev.message && ev.message.role === 'assistant') {
          try { slots[slot].sawAssistant = true; } catch (e) {}
          startAssistant();
        }
        break;
      case 'message_update':
        handleMessageUpdate(ev);
        break;
      case 'message_end':
        if (ev.message && ev.message.role === 'assistant') {
          finishAssistant(ev.message);
          // 每条回复落地就刷一次统计：token 用量随消息落账，等整轮结束（agent_settled）
          // 才刷的话，多步任务跑几分钟右上角「今日 / 本次」都纹丝不动。
          try { sendCmdTo(slot, 'get_session_stats', {}, null); } catch (e) {}
          // 兜底对账：模型已经以 stop/aborted 收尾但 agent_settled 没送到时
          // （例如收尾钩子或事件丢失），主动查一次 get_state；服务端说没在跑
          // 就把「干活中」和停止按钮清掉，不能让会话结束后界面一直转。
          var stopR = String(ev.message.stopReason || '');
          if (stopR && stopR !== 'toolUse') {
            setTimeout(function () { try { sendCmdTo(slot, 'get_state'); } catch (e) {} }, 350);
          }
        }
        break;
      case 'tool_execution_start':
        if (slot === activeSlot) {
          notifyWork('正在运行 ' + (ev.toolName || '工具'));
          workProgress(toolProgressText(ev.toolName), -1);
        }
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, null, null, '运行中');
        break;
      case 'tool_execution_update':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, ev.partialResult, null, '运行中');
        break;
      case 'tool_execution_end':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, ev.result, ev.isError, ev.isError ? '出错' : '完成');
        // name_task_dir 是扩展在 Pi 进程里直接 renameSync 的；这里把原生的目录指针
        // （pi_task_dir/dir<slot>）同步到新名字，否则 workDirFor 会把旧占位目录重建出来。
        if (ev.toolName === 'name_task_dir' && !ev.isError && ev.args && ev.args.name) {
          try {
            if (bridge && bridge.renameTaskDir) bridge.renameTaskDir(slot == null ? activeSlot : slot, String(ev.args.name));
            // 目录名同时也是会话名和侧栏路径 —— 一处改，三处一起跟上
            syncTaskName(slot, String(ev.args.name));
          } catch (e) {}
        }
        break;
      case 'queue_update': {
        var n = (ev.steering ? ev.steering.length : 0) + (ev.followUp ? ev.followUp.length : 0);
        if (n > 0) setStatus('busy', '排队 ' + n);
        break;
      }
      case 'compaction_start': {
        var cstart = document.getElementById('piCompactionNotice');
        if (!cstart || !cstart.isConnected) {
          cstart = addNotice('正在压缩上下文…');
          if (cstart) cstart.id = 'piCompactionNotice';
        } else {
          cstart.textContent = '正在压缩上下文…';
        }
        setStatus('busy', '压缩中');
        break;
      }
      case 'compaction_end': {
        var cend = document.getElementById('piCompactionNotice');
        var cmsg;
        if (ev.aborted) cmsg = '压缩已取消';
        else if (ev.errorMessage) cmsg = '压缩失败：' + ev.errorMessage;
        else {
          var cBefore = Number(ev.tokensBefore != null ? ev.tokensBefore : ev.tokensBeforeCompaction);
          var cAfter = Number(ev.tokensAfter != null ? ev.tokensAfter : ev.tokensAfterCompaction);
          cmsg = '上下文已压缩';
          if (isFinite(cBefore) && cBefore > 0) cmsg += ' · 之前 ' + fmtTokensCN(cBefore);
          if (isFinite(cAfter) && cAfter > 0) cmsg += ' → 现在 ' + fmtTokensCN(cAfter);
        }
        if (cend && cend.isConnected) {
          cend.textContent = cmsg;
          cend.removeAttribute('id');
        } else {
          addNotice(cmsg);
        }
        setStatus('live', '就绪');
        try { sendCmd('get_session_stats'); } catch (e) {}
        break;
      }
      case 'auto_retry_start':
        setStatus('busy', '重试 ' + ev.attempt + '/' + ev.maxAttempts);
        break;
      case 'auto_retry_end':
        if (!ev.success) addNotice('自动重试失败：' + (ev.finalError || ''));
        break;
      case 'session_info_changed':
        if (ev.name && slot === activeSlot) $('subtitle').textContent = ev.name;
        break;
      case 'extension_error':
        addNotice('扩展出错：' + (ev.error || ''));
        break;
      default:
        break;
    }
  }

  function handleResponse(rec?,  slot?) {
    var cb = rec.id && S.pending[rec.id];
    if (cb) {
      delete S.pending[rec.id];
      if (cb._ttl) clearTimeout(cb._ttl);
      cb(rec);
    }
    if (!rec.success) {
      if (noticeNoise(rec.error)) {
        if (rec.command === 'switch_session' || rec.command === 'new_session') setStatus('live', '就绪');
        return;
      }
      if (rec.command !== 'abort') {
        setStatus('err', '失败');
        if (rec.error) addNotice(rec.error.split('\n')[0]);
        if (rec.command === 'prompt') {
          if (!S.promptWasStreaming) setSendStop(false, slot == null ? renderSlot : slot);
          var em = String(rec.error || '').toLowerCase();
          // 401/403 means the stored key is bad even when the model list was
          // fetched successfully earlier; that check used to hide the only way
          // to re-enter a key. Clear the cache so the card can appear.
          var authFail = /\b401\b|\b403\b|unauthor|invalid api key|incorrect api key|authentication|api[_ ]?key|登录|凭据/.test(em);
          var quotaFail = /\b429\b|rate.?limit|quota|insufficient|余额|额度|too many requests/.test(em);
          if (authFail) {
            S.models = [];
            addLoginCard('auth');
          } else if (quotaFail) {
            addNotice('接口限流或额度不足，稍后重试，或在设置里换一个模型。');
          }
          var er = document.createElement('div');
          er.className = 'card-error';
          er.textContent = rec.error || '发送失败';
          chat.appendChild(er);
          scrollBottom();
        }
      }
      return;
    }
    var d = rec.data || {};
    switch (rec.command) {
      case 'get_state':
        S.sessionFile = d.sessionFile || null;
        if (slot != null && slots[slot]) {
          slots[slot].sessionFile = S.sessionFile;
          if (S.sessionFile) slots[slot].fresh = false;
        }
        if (S.sessionFile) flushPendingArtifacts();
        S.tools = d.tools || [];
        if (d.thinkingLevel !== undefined && d.thinkingLevel !== null) {
          // 状态行显示「设置里的默认思考强度」。默认 Auto（''）时别拿 Pi 自报的
          // medium 来显示；本会话手动选过档位才跟 Pi 的实际值走。
          if (S.thinkManual) {
            S.thinkingLevel = d.thinkingLevel;
          } else {
            var tdef = '';
            try {
              tdef = String((window.piSettingsBridge && window.piSettingsBridge.getSettings
                ? window.piSettingsBridge.getSettings() : {}).think_default || '');
            } catch (e) { tdef = ''; }
            S.thinkingLevel = tdef;
          }
        }
        renderThinking();
        if (isVisibleSlot() && !input.value) loadDraft();
        if (d.model && d.model.id && d.model.id !== 'unknown') setModel(d.model);
        renderSlotChips();
        adoptSessionTitle(slot == null ? renderSlot : slot, S.sessionFile);
        refreshWorkspacePath(slot);
        if (d.isStreaming) {
          setSendStop(true, slot == null ? renderSlot : slot);
          setStatus('busy', '干活中');
        } else if (S.streaming || (slot != null && slots[slot] && slots[slot].streaming)) {
          // 服务端明确报 isStreaming=false：本地残留的「干活中」/停止按钮是
          // 丢了 agent_settled 的陈旧状态（用户实测「会话结束了还在运行中」）。
          var stslot = slot == null ? renderSlot : slot;
          setSendStop(false, stslot);
          S.streaming = false;
          if (slots[stslot]) {
            slots[stslot].streaming = false;
            slots[stslot].turnState = 'idle';
            slots[stslot].currentTool = '';
            slots[stslot].currentToolDetail = '';
            slots[stslot].turnStartedAt = 0;
            try { settleToolCards(slots[stslot], false); } catch (e) {}
          }
          if (stslot === activeSlot) setStatus('live', '就绪');
          try { renderSlotChips(); } catch (e) {}
        }
        break;
      case 'get_available_models':
        S.models = (d.models || []);
        updateModelUI();
        if (S.models.length === 0) {
          addLoginCard();
        } else {
          removeLoginCard();
          if (!S.model || !S.model.id || S.model.id === 'unknown') {
            var pref = null;
            if (S.pendingProvider) {
              pref = S.models.filter(function (m?) { return m.provider === S.pendingProvider; })[0] || null;
            }
            if (!pref) {
              var def = '', defP = '';
              try {
                def = localStorage.getItem('tau.defaultModel') || '';
                defP = localStorage.getItem('tau.defaultProvider') || '';
              } catch (e) { }
              if (def) {
                var hit = S.models.filter(function (m?) {
                  return m.id === def && (!defP || (m.provider || '') === defP);
                })[0];
                if (hit) pref = hit;
              }
            }
            if (!pref) {
              var last = '', lastP = '';
              try { last = localStorage.getItem('tau.lastModel') || ''; lastP = localStorage.getItem('tau.lastProvider') || ''; } catch (e) { }
              if (last) pref = S.models.filter(function (m?) {
                return m.id === last && (!lastP || (m.provider || '') === lastP);
              })[0] || null;
            }
            if (!pref) pref = S.models[0];
            S.pendingProvider = null;
            if (pref) {
              sendCmd('set_model', { provider: pref.provider, modelId: pref.id }, function (r?) {
                if (r.success) setModel(pref);
              });
            }
          }
        }
        break;
      case 'get_session_stats':
        S.stats = d || null;
        renderStats();
        break;
      case 'get_messages':
        // 初始历史可能比用户的第一条消息晚到；这时别把刚画出来的对话清掉
        if (S.streaming || S.current || chat.querySelector('.msg.user')) break;
        renderHistory(d.messages || []);
        break;
      case 'new_session':
        if (d && d.cancelled) {
          setStatus('live', '就绪');
          toast('新建会话被取消');
          break;
        }
        // 新对话 = 新任务目录。旧目录留着（用户可能还要回去看），
        // 这里只把当前槽的目录指针清掉，下次启动 Pi 时自动建新的占位目录，
        // 模型第一轮会把它改成贴合任务的名字。
        try { if (bridge && bridge.rotateTaskDir) bridge.rotateTaskDir(slot == null ? activeSlot : slot); } catch (e) {}
        chat.innerHTML = '';
        S.current = null;
        S.toolCards = Object.create(null);
        S.stats = null;
        S.sessionFile = null;
        S.thinkManual = false;
        S.turnEpoch = (S.turnEpoch || 0) + 1;
        if (slot != null && slots[slot]) {
          slots[slot].sessionFile = null;
          slots[slot].fresh = true;
          slots[slot].title = '';
          slots[slot].lastActive = Date.now();
          renderSlotChips();
        }
        renderStats();
        setEmptyVisible(true);
        setStatus('live', '新会话');
        sendCmd('get_state');
        sendCmd('get_session_stats');
        break;
      case 'set_model':
        if (d && d.id) setModel(d);
        toast('已切换模型');
        break;
      case 'set_thinking_level':
        if (d && d.level !== undefined && d.level !== null) S.thinkingLevel = d.level;
        break;
      case 'prompt':
        if (d && d.disposition === 'handled') {
          if (!S.promptWasStreaming) {
            setSendStop(false);
            setStatus('live', '就绪');
          }
        }
        break;
      case 'abort':
        // 状态行已经会显示「已停止」，再弹一个 toast 只会盖住消息操作按钮。
        break;
    }
  }

  function handleRecord(rec?,  slot?) {
    if (!rec || !rec.type) return;
    if (rec.type === 'response') handleResponse(rec, slot);
    else handleEvent(rec, slot);
  }

  function setModel(m?) {
    S.model = m;
    try {
      if (m && m.id) {
        localStorage.setItem('tau.lastModel', m.id);
        localStorage.setItem('tau.lastProvider', m.provider || '');
      }
    } catch (e) { }
    if (!isVisibleSlot()) return;
    var name = (m && (m.name || m.id)) || '未配置模型';
    modelName.textContent = (m && m.provider ? m.provider + ' · ' : '') + name;
    modelBtn.textContent = name;
  }

  var statsLastPaint = 0;
  var statsPaintTimer = 0;
  var usageKeyBySlot: any = {};
  var todaySaveAt = 0;
  function localDayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  // Daily tokens must be the provider's cumulative usage (input + output +
  // cache read/write), not the context size: ctx usage resets on compaction
  // and misses cached input, which made "今日" look 20x too small.
  function accumulateDailyUsage(slot?,  key?,  total?) {
    total = Math.max(0, Number(total) || 0);
    var day = localDayKey();
    var rec = null;
    try { rec = JSON.parse(localStorage.getItem('tau.today.v2') || '{}'); } catch (e) { rec = null; }
    if (!rec || rec.day !== day) {
      // v2 counts provider cumulative usage; seeding from the old context-size
      // counter would double-count the same tokens once the session reports.
      rec = { day: day, n: 0, sessions: {} };
    }
    if (!rec.sessions) rec.sessions = {};
    var prevKey = usageKeyBySlot[slot] || key;
    if (prevKey !== key && prevKey.indexOf('slot-') === 0) {
      rec.sessions[key] = Math.max(Number(rec.sessions[key] || 0), Number(rec.sessions[prevKey] || 0));
      delete rec.sessions[prevKey];
    }
    usageKeyBySlot[slot] = key;
    var prev = Number(rec.sessions[key] || 0);
    if (total > prev) {
      rec.n += total - prev;
      rec.sessions[key] = total;
    }
    var now = Date.now();
    if (!todaySaveAt || now - todaySaveAt > 5000) {
      todaySaveAt = now;
      try { localStorage.setItem('tau.today.v2', JSON.stringify(rec)); } catch (e) {}
    }
    return rec.n;
  }

  function renderStats() {
    // Token events arrive per delta; repainting the full-width context bar on
    // every one of them is wasted work. While streaming, cap it at ~2 fps.
    var nowMs = Date.now();
    if (S.streaming && nowMs - statsLastPaint < 500) {
      if (!statsPaintTimer) {
        statsPaintTimer = setTimeout(function () {
          statsPaintTimer = 0;
          renderStats();
        }, 500 - (nowMs - statsLastPaint));
      }
      return;
    }
    statsLastPaint = nowMs;
    var cu = S.stats && S.stats.contextUsage;
    var tk = (S.stats && S.stats.tokens) || {};
    var sessionCum = (Number(tk.input) || 0) + (Number(tk.output) || 0) +
      (Number(tk.cacheRead) || 0) + (Number(tk.cacheWrite) || 0);
    var dayTotal = accumulateDailyUsage(renderSlot,
      S.sessionFile || ('slot-' + renderSlot), sessionCum);
    if (!isVisibleSlot()) return;
    var bar = $('ctxText');
    var right = $('ctxRight');
    var fmt = fmtTokensCN;
    // 复合文案用模板整句翻译（{a}/{b} 占位），别只翻词头 leaving 半句中文。
    var text = trText('上下文 —');
    if (cu && cu.contextWindow) {
      text = trTpl('上下文 {a} / {b} · {p}%', { a: fmt(cu.tokens), b: fmt(cu.contextWindow), p: Math.round(Number(cu.percent) || 0) });
    }
    if (bar) bar.textContent = text;
    if (right) {
      right.textContent = trTpl('今日 {a} · 本次 {b}', { a: fmt(dayTotal), b: fmt(sessionCum) });
    }
    // 同步原生灵动的上下文进度（0~100），函数由原生侧注入
    var pct = 0;
    if (cu && cu.contextWindow) {
      var used = Number(cu.tokens) || 0;
      var limit = Number(cu.contextWindow) || 0;
      if (limit > 0) pct = Math.max(0, Math.min(100, used / limit * 100));
    }
    try { if (typeof window.piSetContext === 'function') window.piSetContext(pct); } catch (e) {}
  }

  function updateModelUI() {
    if (!isVisibleSlot()) return;
    if (S.model && S.model.id) setModel(S.model);
    else if (S.models.length) {
      // 不自动切换；只显示 chip
      modelBtn.textContent = '选择模型';
      modelName.textContent = '';
    } else {
      modelBtn.textContent = '未配置模型';
      modelName.textContent = '';
    }
    renderModelList();
  }

  // ---------------- terminal ----------------
  function initTerm() {
    if (S.term || typeof Terminal === 'undefined') return;
    var term = new Terminal({
      fontFamily: "'Pi Mono', 'Droid Sans Mono', 'Noto Sans Mono CJK SC', monospace",
      fontSize: (function () { try { return parseInt(localStorage.getItem('tau.fontSize') || '13', 10); } catch (e) { return 13; } })(),
      lineHeight: 1.0,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: 'block',
      scrollback: 6000,
      allowProposedApi: true,
      convertEol: false,
      theme: {
        background: '#0b0b0c', foreground: '#d6d6d8', cursor: '#e8e8ec',
        cursorAccent: '#0b0b0c', selectionBackground: '#2c3a55',
        black: '#1b1b1e', red: '#ff5f56', green: '#5fd75f', yellow: '#e5c07b',
        blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d6d6d8',
        brightBlack: '#5c6370', brightRed: '#ff7a72', brightGreen: '#7ee787',
        brightYellow: '#f0d39a', brightBlue: '#8cc4f7', brightMagenta: '#d99ae5',
        brightCyan: '#7fd6df', brightWhite: '#ffffff'
      }
    });
    S.fitAddon = new FitAddon.FitAddon();
    term.loadAddon(S.fitAddon);
    term.open($('term'));
    term.onData(function (data?) {
      if (bridge) bridge.send(b64encodeUtf8(data));
    });
    term.attachCustomKeyEventHandler(function (ev?) {
      if (ev.type === 'keydown' && ev.key === 'Enter' && ev.shiftKey) {
        if (bridge) bridge.send(b64encodeUtf8('\x1b\r'));
        return false;
      }
      return true;
    });
    S.term = term;
    S.termReady = true;
  }

  function fitTerm() {
    if (!S.fitAddon) return;
    try {
      S.fitAddon.fit();
      if (S.term && bridge) bridge.resize(Math.max(20, S.term.cols), Math.max(5, S.term.rows));
    } catch (e) { }
  }

  function startTerminal(mode?) {
    S.termMode = mode === 'shell' ? 'shell' : 'pi';
    var title = $('termTitle');
    if (title) title.textContent = S.termMode === 'shell' ? '终端 · Shell' : '终端 · Pi';
    var mb = $('termMode');
    if (mb) mb.textContent = S.termMode === 'shell' ? 'Pi' : 'Shell';
    var cols = S.term ? Math.max(20, S.term.cols) : 80;
    var rows = S.term ? Math.max(5, S.term.rows) : 24;
    if (!bridge) return;
    if (S.termMode === 'shell') {
      if (bridge.startShell) bridge.startShell(cols, rows);
      else bridge.startTty(cols, rows);
    } else {
      bridge.startTty(cols, rows);
    }
  }
  function showTerminal(mode?) {
    var busySlot = -1;
    for (var bi = 0; bi < SLOT_MAX; bi++) { if (slots[bi].streaming) { busySlot = bi; break; } }
    if (busySlot >= 0) {
      toast('还有会话在跑（可能在后台），先停止再切到终端');
      return;
    }
    // Switching to the terminal kills every RPC process on the service side.
    for (var di = 0; di < SLOT_MAX; di++) {
      slots[di].rpcRunning = false;
      slots[di].started = false;
      slots[di].turnState = 'idle';
      slots[di].currentTool = '';
      slots[di].subagentTasks = null;
      slots[di].subagentRunId = null;
      slots[di].backgroundTasks = null;
      slots[di].turnStartedAt = 0;
    }
    S.rpcRunning = false;
    try { renderTaskStrip(true); } catch (e) {}
    closeDrawer();
    closeSheet();
    closeFiles();
    closeUsage(true);
    closeProjectSheet(true);
    closeBookmarks(true);
    closeSettings(true);
    S.mode = 'terminal';
    termPage.classList.remove('hidden');
    initTerm();
    if (S.term) { try { S.term.reset(); } catch (e) { } }
    requestAnimationFrame(function () {
      fitTerm();
      if (S.term) {
        try { S.term.focus(); } catch (e) { }
      }
      startTerminal(mode || S.termMode || 'pi');
    });
  }

  function showChat() {
    S.mode = 'chat';
    termPage.classList.add('hidden');
    closeFiles();
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    // The terminal replaced all RPC processes; restart the visible slot.
    S.rpcRunning = false;
    slots[activeSlot].rpcRunning = false;
    slots[activeSlot].started = false;
    startRpc();
    setStatus('busy', '连接中');
  }

  // ---------------- model sheet / drawer ----------------
  function isDefaultModel(m?) {
    if (!m || !m.id) return false;
    try {
      if (m.id !== (localStorage.getItem('tau.defaultModel') || '')) return false;
      var p = localStorage.getItem('tau.defaultProvider') || '';
      return !p || p === (m.provider || '');
    } catch (e) { return false; }
  }
  /**
   * 记下默认模型。opts.apply 为真时同时把当前会话切过去（模型面板里的星标就是这种），
   * 接口面板里设默认接口时传 false —— 那边只是记下下次启动用哪个，不该顺手切走当前会话。
   */
  function saveDefaultModel(m?,  opts?) {
    if (!m) return;
    var apply = !(opts && opts.apply === false);
    try {
      localStorage.setItem('tau.defaultModel', m.id || '');
      localStorage.setItem('tau.defaultProvider', m.provider || '');
    } catch (e) {}
    // 同时写进原生偏好：PiService 启动 RPC 时用 --provider / --model 传下去，
    // 只写 localStorage 的话，重启应用后默认模型又会丢。
    try { if (bridge && bridge.setDefaultModel) bridge.setDefaultModel(m.provider || '', m.id || ''); } catch (e) {}
    if (!apply) {
      toast('已设为默认：' + (m.name || m.id) + '，下次启动用它');
      renderModelList();
      return;
    }
    // Apply it to the running session too, so the star is not a no-op today.
    try {
      sendCmd('set_model', { provider: m.provider, modelId: m.id }, function (r?) {
        if (r && r.success) { try { setModel(m); } catch (e) {} toast('已设为默认模型，并切到当前会话'); }
        else toast('默认已保存，但当前会话切换失败：' + ((r && r.error) || '未连接'));
        renderModelList();
      });
    } catch (e) {
      try { setModel(m); } catch (e2) {}
      toast('已设为默认模型');
      renderModelList();
    }
  }
  /** 取消默认：清掉两处记录，下次启动交给 Pi 自己的默认。 */
  function clearDefaultModel(what?) {
    try {
      localStorage.removeItem('tau.defaultModel');
      localStorage.removeItem('tau.defaultProvider');
    } catch (e) {}
    try { if (bridge && bridge.setDefaultModel) bridge.setDefaultModel('', ''); } catch (e) {}
    toast('已取消默认' + (what || '模型'));
    renderModelList();
  }
  var modelQuery = '';

  function modelMatches(m?,  q?) {
    if (!q) return true;
    var hay = ((m.name || '') + ' ' + (m.id || '') + ' ' + (m.provider || '')).toLowerCase();
    return hay.indexOf(q) >= 0;
  }

  function modelMetaText(m?) {
    var parts: any[] = [];
    if (m.contextWindow) parts.push(fmtCtxNum(m.contextWindow) + ' ' + trText('上下文'));
    if (m.reasoning) parts.push(trText('可思考'));
    if (m.cost && (m.cost.input || m.cost.output)) {
      parts.push('$' + (m.cost.input || 0) + '/' + (m.cost.output || 0) + ' ' + trText('每百万'));
    }
    return parts.join(' · ');
  }

  function pickModel(m?) {
    if (!m) return;
    // 表层已可快速切换；这里再写一次 localStorage，原生重启恢复模型时也走
    // 同一个值，不会因为 RPC 会话尚未保存就回退到旧模型。
    try {
      localStorage.setItem('tau.lastModel', m.id);
      localStorage.setItem('tau.lastProvider', m.provider || '');
    } catch (e) {}
    sendCmd('set_model', { provider: m.provider, modelId: m.id }, function (r?) {
      if (r && r.success) {
        setModel(m);
        try { loadThinkingLevels(); } catch (e) {}
        closeSheet();
        toast('已切换到 ' + (m.name || m.id));
      } else toast('切换失败：' + ((r && r.error) || ''));
    });
  }

  function renderModelList() {
    var list = $('modelList');
    if (!list) return;
    list.innerHTML = '';
    var q = String(modelQuery || '').trim().toLowerCase();

    if (!S.models.length) {
      var empty = document.createElement('div');
      empty.className = 'ms-empty';
      empty.innerHTML = '<div class="ms-empty-title">还没有可用模型</div>' +
        '<div class="ms-empty-sub">先在“接口与型号”里配一个接口，模型会自动出现在这里。</div>';
      list.appendChild(empty);
      var b = document.createElement('button');
      b.className = 'primary-btn ms-empty-btn';
      b.textContent = '去配置接口';
      b.addEventListener('click', function () {
        closeSheet();
        try { openSettings('model'); } catch (e) { openLogin('key'); }
        setTimeout(function () { try { openLogin('key'); } catch (e) {} }, 80);
      });
      list.appendChild(b);
      if ($('modelCount')) $('modelCount').textContent = '';
      return;
    }

    var shown = S.models.filter(function (m?) { return modelMatches(m, q); });
    var groups: any[] = [];
    var byKey = Object.create(null);
    shown.forEach(function (m?) {
      var key = m.provider || '其他';
      if (!byKey[key]) { byKey[key] = { name: key, items: [] }; groups.push(byKey[key]); }
      byKey[key].items.push(m);
    });

    if ($('modelCount')) {
      $('modelCount').textContent = q
        ? trTpl('匹配 {n} / {t} 个模型', { n: shown.length, t: S.models.length })
        : trTpl('{n} 个模型 · {m} 个接口', { n: S.models.length, m: groups.length });
    }

    if (!shown.length) {
      var none = document.createElement('div');
      none.className = 'ms-empty';
      none.innerHTML = '<div class="ms-empty-title">没有匹配的模型</div><div class="ms-empty-sub">换个关键词试试。</div>';
      list.appendChild(none);
      return;
    }

    var frag = document.createDocumentFragment();
    groups.forEach(function (g?) {
      var head = document.createElement('div');
      head.className = 'ms-group-head';
      head.innerHTML = '<span class="ms-group-name"></span><span class="ms-group-num"></span>';
      head.querySelector('.ms-group-name').textContent = g.name;
      head.querySelector('.ms-group-num').textContent = String(g.items.length);
      frag.appendChild(head);

      g.items.forEach(function (m?) {
        var active = !!(S.model && S.model.id === m.id &&
          (!S.model.provider || !m.provider || S.model.provider === m.provider));
        // 行本身是 div 而不是 button：里面还要放一个星标按钮，button 不能嵌套 button。
        var row = document.createElement('div');
        row.className = 'ms-row' + (active ? ' on' : '');
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        var meta = modelMetaText(m);
        row.innerHTML = '<span class="ms-radio"></span>' +
          '<span class="ms-main">' +
            '<span class="ms-name"></span>' +
            '<span class="ms-meta"></span>' +
          '</span>';
        row.querySelector('.ms-name').textContent = m.name || m.id;
        var metaEl = row.querySelector('.ms-meta');
        if (meta) metaEl.textContent = meta; else metaEl.remove();
        var isDef = isDefaultModel(m);
        if (isDef) {
          var tag = document.createElement('span');
          tag.className = 'ms-def';
          tag.textContent = '默认';
          row.querySelector('.ms-main').appendChild(tag);
        }
        // 默认模型用文字按钮，不用星星：星标在列表里既不像按钮，也不像状态。
        var defBtn = document.createElement('button');
        defBtn.type = 'button';
        defBtn.className = 'ms-defbtn' + (isDef ? ' on' : '');
        defBtn.textContent = isDef ? '已设为默认' : '设为默认';
        defBtn.setAttribute('aria-pressed', isDef ? 'true' : 'false');
        defBtn.addEventListener('click', function (ev?) {
          ev.stopPropagation();
          ev.preventDefault();
          if (isDefaultModel(m)) clearDefaultModel(); else saveDefaultModel(m);
        });
        row.appendChild(defBtn);
        row.addEventListener('click', function () { pickModel(m); });
        row.addEventListener('keydown', function (ev?) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickModel(m); }
        });
        frag.appendChild(row);
      });
    });
    list.appendChild(frag);
  }

  function wireModelSearch() {
    var quickClose = $('modelQuickClose');
    if (quickClose) quickClose.addEventListener('click', function () { closeSheet(); });
    var inp = $('modelSearch');
    var clear = $('modelSearchClear');
    if (!inp) return;
    inp.addEventListener('input', function () {
      modelQuery = inp.value || '';
      if (clear) clear.classList.toggle('hidden', !modelQuery);
      renderModelList();
    });
    if (clear) clear.addEventListener('click', function () {
      inp.value = '';
      modelQuery = '';
      clear.classList.add('hidden');
      renderModelList();
      try { inp.focus(); } catch (e) {}
    });
  }

  // Pi may only advertise ['off']; the picker always offers the same five levels.
  var THINK_CHOICES = ['', 'low', 'high', 'max', 'off'];
  var THINK_LABEL = { '': 'Auto', low: 'Low', high: 'High', max: 'Max', off: 'Off' };
  function thinkingCandidates() {
    return THINK_CHOICES;
  }
  function setThinkingLevel(lv?) {
    S.thinkManual = true;
    sendCmd('set_thinking_level', { level: lv }, function (r?) {
      if (!r.success) {
        // models often under-report thinking support; keep the user's pick
        S.thinkingLevel = lv;
        renderThinking();
        toast('已强制设为 ' + (THINK_LABEL[lv] || lv));
        return;
      }
      sendCmd('get_state', {}, function (st?) {
        var actual = st && st.success && st.data ? st.data.thinkingLevel : undefined;
        if (actual !== undefined && actual !== null) {
          // keep the requested level in the UI even if Pi reports a fallback;
          // enforceThink() re-applies it on every turn
          S.thinkingLevel = lv;
          renderThinking();
        } else {
          S.thinkingLevel = lv;
          renderThinking();
          toast('思考强度: ' + (THINK_LABEL[lv] || lv));
        }
      });
    });
  }
  var thinkForceLast = 0;
  function enforceThink() {
    var forced = '';
    try {
      var st = window.piSettingsBridge && window.piSettingsBridge.getSettings
        ? window.piSettingsBridge.getSettings() : {};
      forced = (st && st.think_default) || '';
    } catch (e) { forced = ''; }
    if (!forced || forced === 'off') return;
    var now = Date.now();
    if (now - thinkForceLast < 1200) return;
    thinkForceLast = now;
    if (S.thinkingLevel === forced) return;
    sendCmd('set_thinking_level', { level: forced }, function (r?) {
      if (r && r.success) { S.thinkingLevel = forced; renderThinking(); }
    });
  }
  function renderThinking() {
    if (!isVisibleSlot()) return;
    var levels = thinkingCandidates();
    var reportedLevels = S.thinkingLevels || [];
    var note = $('plusThinkNote');
    if (note) note.textContent = (reportedLevels.length === 1 && reportedLevels[0] === 'off') ? '当前模型只报告了 off' : '';
    [ ['thinkWrap', 'thinkLevels'], ['plusThinkWrap', 'plusThinkLevels'] ].forEach(function (pair?) {
      var wrap = $(pair[0]), box = $(pair[1]);
      if (!box) return;
      if (wrap) wrap.classList.remove('hidden');
      box.innerHTML = '';
      levels.forEach(function (lv?) {
        var on = lv === '' ? !S.thinkingLevel : S.thinkingLevel === lv;
        var b = document.createElement('button');
        b.className = 'think-btn' + (on ? ' on' : '');
        b.textContent = THINK_LABEL[lv];
        b.title = lv || 'auto';
        b.addEventListener('click', function () { setThinkingLevel(lv); });
        box.appendChild(b);
      });
    });
    updateThinkChip();
    var tl = $('thinkSheet');
    if (tl && !tl.classList.contains('hidden') && !thinkOpening) renderThinkOptions();
  }
  function updateThinkChip() {
    var b = $('thinkChip');
    if (!b) return;
    var lv = S.thinkingLevel || '';
    var label = THINK_LABEL[lv] || lv;
    // 状态行要同时放下状态文字和三个 chip，长文案（「思考强度: 最大」）
    // 会把状态文字挤成「等待模型响…」。chip 上只留值，完整说明进 title。
    b.textContent = '思考 ' + label;
    if (uiLangCode() !== 'zh-CN') b.textContent = trText('思考') + ' ' + trText(label);
    b.title = '思考强度: ' + label;
    b.classList.toggle('off', lv === 'off');
  }
  function loadThinkingLevels() {
    sendCmd('get_available_thinking_levels', {}, function (r?) {
      if (r.success) { S.thinkingLevels = (r.data && r.data.levels) || []; renderThinking(); }
    });
  }
  var THINK_DESC = {
    '': '由模型决定，不强制档位',
    low: '少量思考，响应更快',
    high: '更深入的思考',
    max: '最深入，通常最慢',
    off: '不思考，响应最快'
  };
  var perfStat = { frames: 0, slow: 0, maxGap: 0, last: 0, since: Date.now(), on: false };
  function perfTick(t?) {
    if (!perfStat.on) return;
    if (perfStat.last) {
      var gap = t - perfStat.last;
      if (gap > 34) perfStat.slow++;
      if (gap > perfStat.maxGap) perfStat.maxGap = gap;
    }
    perfStat.last = t;
    perfStat.frames++;
    requestAnimationFrame(perfTick);
  }
  function startPerf() {
    perfStat.on = true;
    perfStat.last = 0;
    perfStat.since = Date.now();
    try { requestAnimationFrame(perfTick); } catch (e) {}
  }
  function stopPerf() { perfStat.on = false; }
  window.piPerf = function () {
    var sec = Math.max(1, (Date.now() - perfStat.since) / 1000);
    return perfStat.on ? { fps: perfStat.frames / sec, slow: perfStat.slow, maxGap: perfStat.maxGap } : null;
  };
  function resetPerf() {
    perfStat.frames = 0; perfStat.slow = 0; perfStat.maxGap = 0;
    perfStat.last = 0; perfStat.since = Date.now();
  }

  function openDiagnostics() {
    closeSettings();
    var box = $('diagBody');
    if (!box) return;
    try { resetPerf(); startPerf(); } catch (e) {}
    box.innerHTML = '';
    var ver = '';
    try { ver = bridge.versionName ? bridge.versionName() : ''; } catch (e) {}
    var ws = '';
    try { ws = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) {}
    var wsShort = ws ? ws.split('/').filter(Boolean).slice(-2).join('/') : '—';
    var bat = welcomeBattery();
    var rows = [
      ['应用版本', ver || '1.1.2'],
      ['Pi 进程', S.rpcRunning ? (S.streaming ? '运行中（生成中）' : '运行中') : '未连接'],
      ['模型', S.model ? (S.model.name || S.model.id) : '未选择'],
      ['接口', S.model && S.model.provider ? S.model.provider : '—'],
      ['工作区', wsShort],
      ['电池优化', bat ? '已加入白名单' : '未加入'],
      ['最近错误', S.stderr.length ? (S.stderr.length + ' 条') : '无'],
      ['渲染', (function () { try { var p = window.piPerf(); return p.fps.toFixed(1) + ' fps · 卡顿 ' + p.slow + ' 次 · 最长 ' + Math.round(p.maxGap) + 'ms'; } catch (e) { return '—'; } })()]
    ];
    rows.forEach(function (r?) {
      var d = document.createElement('div');
      d.className = 'diag-row';
      var k = document.createElement('span'); k.textContent = r[0];
      var v = document.createElement('b'); v.textContent = r[1];
      d.appendChild(k); d.appendChild(v);
      box.appendChild(d);
    });
    if (S.stderr.length) {
      var pre = document.createElement('pre');
      pre.className = 'diag-log';
      pre.textContent = S.stderr.slice(-12).join('\n');
      box.appendChild(pre);
    }
    $('diagScrim').classList.remove('hidden');
    $('diagSheet').classList.remove('hidden');
  }
  function closeDiagnostics() {
    try { stopPerf(); } catch (e) {}
    $('diagScrim').classList.add('hidden');
    $('diagSheet').classList.add('hidden');
  }
  function diagnosticsText() {
    var lines: any[] = [];
    Array.prototype.forEach.call(document.querySelectorAll('#diagBody .diag-row'), function (r?) {
      lines.push((r.children[0].textContent || '') + ': ' + (r.children[1].textContent || ''));
    });
    if (S.stderr.length) {
      lines.push('--- 最近日志 ---');
      lines.push(S.stderr.slice(-20).join('\n'));
    }
    return lines.join('\n');
  }
  function copyDiagnostics() {
    try { bridge.copyText(diagnosticsText()); toast('诊断信息已复制'); } catch (e) { toast('复制失败'); }
  }
  function safeModeRestart() {
    try {
      bridge.setPiPref('skills', '0');
      bridge.setPiPref('mcp', '0');
    } catch (e) {}
    closeDiagnostics();
    toast('已进入安全模式：扩展、技能、MCP 已关闭');
    restartRpc();
  }

  // ---------------- sheet open/close motion ----------------
  var SHEET_CLOSE_MS = 230;
  function resetSheetEl(el?) {
    if (!el) return;
    clearTimeout(el._closeTimer);
    el._closeTimer = 0;
    el.classList.remove('closing');
    var wasHidden = el.classList.contains('hidden');
    el.classList.remove('hidden');
    // 之前一直是「去掉 hidden 就算打开」：动画只在第一次播，后面重开是硬切；
    // 先藏一帧再显，让 sheetUp 每次都从头放（同时避免圆角在切换瞬间缺失）。
    if (!wasHidden) {
      el.style.animation = 'none';
      void el.offsetWidth;
      el.style.animation = '';
    }
  }
  function showSheetLayer(sheet?,  scrim?) {
    haptic('open');
    // The native dock floats above the WebView. Hide it in the same frame the
    // sheet opens, otherwise its 180ms retract animation covers the sheet.
    // 收藏/项目 are dock tabs, not modals: the dock must stay visible there.
    var tabPage = sheet && (sheet.id === 'bookmarkSheet' || sheet.id === 'projectSheet');
    if (!tabPage) {
      try { if (bridge && bridge.dockVisibleNow) bridge.dockVisibleNow(false); } catch (e) {}
    }
    resetSheetEl(scrim);
    resetSheetEl(sheet);
  }
  function hideSheetLayer(sheet?,  scrim?) {
    if (sheet) clearTimeout(sheet._closeTimer);
    if (scrim) clearTimeout(scrim._closeTimer);
    // Already hidden: just clear any stale closing state.
    if (!sheet || sheet.classList.contains('hidden')) {
      if (sheet) { sheet._closeTimer = 0; sheet.classList.remove('closing'); }
      if (scrim) { scrim._closeTimer = 0; scrim.classList.remove('closing'); scrim.classList.add('hidden'); }
      return;
    }
    sheet.classList.add('closing');
    if (scrim && !scrim.classList.contains('hidden')) scrim.classList.add('closing');
    var done = function () {
      sheet.classList.add('hidden');
      sheet.classList.remove('closing');
      sheet._closeTimer = 0;
      if (scrim) {
        scrim.classList.add('hidden');
        scrim.classList.remove('closing');
        scrim._closeTimer = 0;
      }
    };
    sheet._closeTimer = setTimeout(function () {
      done();
      // Bring the dock back immediately when the last modal is gone, instead
      // of waiting for the body observer + its 60ms debounce.
      if (!nativeModalOpen()) {
        dockSig = '';
        try { syncNativeDock(); } catch (e) {}
      }
    }, SHEET_CLOSE_MS);
    if (scrim) scrim._closeTimer = sheet._closeTimer;
  }

  var thinkOpening = false;
  var thinkOpenRaf = 0;
  var thinkRefreshTimer = 0;
  function openThinkSheet() {
    if (!S.rpcRunning) { toast('还没连上 Pi'); return; }
    closeDrawer();
    thinkOpening = true;
    // Build every row before the sheet gets a layout box: no DOM work while
    // the glass box is animating in, so no backdrop-filter recompute flash.
    renderThinkOptions();
    var sheet = $('thinkSheet'), scrim = $('thinkScrim');
    if (thinkOpenRaf) cancelAnimationFrame(thinkOpenRaf);
    // Scrim and sheet become visible in the same frame.
    thinkOpenRaf = requestAnimationFrame(function () {
      thinkOpenRaf = 0;
      showSheetLayer(sheet, scrim);
      // Level discovery re-renders the list; keep it out of the entry animation.
      clearTimeout(thinkRefreshTimer);
      thinkRefreshTimer = setTimeout(function () {
        thinkOpening = false;
        loadThinkingLevels();
      }, 320);
    });
  }
  function closeThinkSheet() {
    thinkOpening = false;
    clearTimeout(thinkRefreshTimer);
    if (thinkOpenRaf) { cancelAnimationFrame(thinkOpenRaf); thinkOpenRaf = 0; }
    $('thinkScrim').classList.add('hidden');
    $('thinkSheet').classList.add('hidden');
  }
  function renderThinkOptions() {
    var box = $('thinkList');
    if (!box) return;
    box.innerHTML = '';
    var frag = document.createDocumentFragment();
    var supported = S.thinkingLevels || [];
    if (supported.length === 1 && supported[0] === 'off') {
      var onlyOff = document.createElement('div');
      onlyOff.className = 'think-auto';
      onlyOff.innerHTML = '<b>当前模型只报告 Off</b><span>模型未声明其他档位；选低/高/最大时，Pi 会按自己的支持情况处理。</span>';
      frag.appendChild(onlyOff);
    }
    thinkingCandidates().forEach(function (lv?) {
      var on = lv === '' ? !S.thinkingLevel : S.thinkingLevel === lv;
      var b = document.createElement('button');
      b.className = 'think-item' + (on ? ' on' : '');
      var main = document.createElement('span');
      main.className = 'think-item-main';
      var name = document.createElement('b');
      name.textContent = THINK_LABEL[lv];
      var desc = document.createElement('small');
      desc.textContent = THINK_DESC[lv] || '';
      main.appendChild(name); main.appendChild(desc);
      var check = document.createElement('span');
      check.className = 'think-check';
      check.textContent = '✓';
      b.appendChild(main); b.appendChild(check);
      b.addEventListener('click', function () {
        setThinkingLevel(lv);
        closeThinkSheet();
      });
      frag.appendChild(b);
    });
    box.appendChild(frag);
  }

  function openSheet() {
    // Hide the dock before the (synchronous) model list build, otherwise the
    // dock stays visible for the whole render and only then retracts.
    S.dockHold = true;
    try { if (bridge && bridge.dockVisibleNow) bridge.dockVisibleNow(false); } catch (e) {}
    closeDrawer();
    setTimeout(function () { S.dockHold = false; }, 0);
    var si = $('modelSearch');
    if (si) si.value = '';
    modelQuery = '';
    var sc = $('modelSearchClear');
    if (sc) sc.classList.add('hidden');
    renderModelList();
    loadThinkingLevels();
    showSheetLayer($('modelSheet'), $('sheetScrim'));
  }

  function closeSheet() {
    hideSheetLayer($('modelSheet'), $('sheetScrim'));
  }

  var drawerQuery = '';
  var drawerLimit = 120;
  function drawerWhen(t?) {
    var d = new Date(t);
    var now = new Date();
    var pad = function (n?) { return n < 10 ? '0' + n : '' + n; };
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 86400000;
    var hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (t >= startToday) return trTpl('今天 {t}', { t: hm });
    if (t >= startToday - day) return trTpl('昨天 {t}', { t: hm });
    if (t >= startToday - 6 * day) return trTpl('{m}月{d}日', { m: d.getMonth() + 1, d: d.getDate() });
    return trTpl('{y}年{m}月{d}日', { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
  }
  function renderDrawerRecent() {
    var box = $('drawerRecent');
    if (!box) return;
    box.innerHTML = '';
    var arr: any[] = [];
    try { arr = JSON.parse(listSessionsCached(false)); } catch (e) { arr = []; }
    var q = (drawerQuery || '').trim().toLowerCase();
    if (q) {
      arr = arr.filter(function (it?) {
        return String(it.name || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    var totalMatches = arr.length;
    var count = $('drawerCount');
    if (count) {
      var rc = 0;
      for (var ri = 0; ri < SLOT_MAX; ri++) if (slotBusy(slots[ri])) rc++;
      count.textContent = totalMatches ? (rc ? trTpl('{n} 在跑 · {t}', { n: rc, t: totalMatches }) : String(totalMatches)) : '';
    }
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'dw-empty';
      empty.textContent = trText(q ? '没有匹配的对话' : '还没有对话');
      box.appendChild(empty);
      return;
    }
    var now = new Date();
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 86400000;
    var groups = [
      { label: '今天', test: function (t?) { return t >= startToday; } },
      { label: '昨天', test: function (t?) { return t >= startToday - day && t < startToday; } },
      { label: '本周', test: function (t?) { return t >= startToday - 7 * day && t < startToday - day; } },
      { label: '更早', test: function () { return true; } },
    ];
    // A session is "running" when a visible slot is working on it. When a
    // fresh slot has no session file yet, its newest row in that slot dir is
    // the one being written.
    var runningPaths = Object.create(null), fallbackSlot = Object.create(null);
    for (var si = 0; si < SLOT_MAX; si++) {
      var ssl = slots[si];
      if (!slotBusy(ssl)) continue;
      if (ssl.sessionFile) runningPaths[ssl.sessionFile] = 1;
      else fallbackSlot[si] = 1;
    }
    var usedFallback = Object.create(null);
    var placed: any = {};
    var pinned = pinnedSessions();
    // Keep pinned sessions visible even when the list is paginated.
    arr.sort(function (a?,  b?) {
      var pa = pinned.indexOf(a.path) >= 0 ? 1 : 0, pb = pinned.indexOf(b.path) >= 0 ? 1 : 0;
      return pb - pa;
    });
    if (arr.length > drawerLimit) arr = arr.slice(0, drawerLimit);
    function makeRow(it?) {
      var running = !!runningPaths[it.path];
      if (!running && fallbackSlot[it.slot] && !usedFallback[it.slot]) {
        running = true;
        usedFallback[it.slot] = 1;
      }
      var b = document.createElement('button');
      b.className = 'dw-item' + (it.path === S.sessionFile ? ' on' : '') + (running ? ' running' : '');
      if (it.path === S.sessionFile) b.setAttribute('aria-current', 'true');
      b.type = 'button';
      b.setAttribute('data-path', it.path);
      b.setAttribute('data-slot', String(it.slot || 0));
      var txt = document.createElement('span');
      txt.className = 'dw-item-txt';
      var nm = document.createElement('b');
      nm.textContent = sessionDisplayName(it) || trText('未命名对话');
      var meta = document.createElement('small');
      var kb = Math.max(1, Math.round((it.size || 0) / 1024));
      meta.textContent = drawerWhen(it.time) + ' · ' + kb + ' KB';
      txt.appendChild(nm); txt.appendChild(meta);
      // 选中：整行淡强调色底 + 左侧 3px 强调色竖条 + 标题变强调色，一眼看得出。
      // 运行中：行尾一个「运行中」小胶囊，不用转圈。
      var check = document.createElement('span');
      check.className = 'dw-item-state';
      check.setAttribute('aria-hidden', 'true');
      if (running) check.textContent = trText('运行中');
      var chev = document.createElement('span');
      chev.className = 'dw-item-chev';
      chev.textContent = '⋯';
      chev.setAttribute('role', 'button');
      chev.setAttribute('aria-label', '会话操作');
      b.appendChild(txt); b.appendChild(check); b.appendChild(chev);
      var pressTimer = 0, longFired = false, sx = 0, sy = 0;
      function menu() { if (longFired) return; longFired = true; haptic('long'); openSessionMenu(it); }
      function startPress(ev?) {
        var p = (ev.touches && ev.touches[0]) || ev;
        sx = p.clientX || 0; sy = p.clientY || 0;
        longFired = false;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(menu, 460);
      }
      function movePress(ev?) {
        var p = (ev.touches && ev.touches[0]) || ev;
        if (Math.abs((p.clientX || 0) - sx) > 12 || Math.abs((p.clientY || 0) - sy) > 12) clearTimeout(pressTimer);
      }
      function endPress() { clearTimeout(pressTimer); }
      b.addEventListener('pointerdown', startPress);
      b.addEventListener('touchstart', startPress, { passive: true });
      b.addEventListener('pointermove', movePress);
      b.addEventListener('touchmove', movePress, { passive: true });
      ['pointerup', 'pointercancel', 'pointerleave', 'touchend', 'touchcancel'].forEach(function (ev?) {
        b.addEventListener(ev, endPress);
      });
      b.addEventListener('contextmenu', function (e?) { e.preventDefault(); menu(); });
      chev.addEventListener('click', function (e?) { e.preventDefault(); e.stopPropagation(); if (longFired) { longFired = false; return; } longFired = true; openSessionMenu(it); });
      b.addEventListener('click', function (e?) {
        if (longFired) { e.preventDefault(); longFired = false; return; }
        closeDrawer();
        switchSession(it.path);
      });
      return b;
    }
    if (pinned.length) {
      var pinnedRows = arr.filter(function (it?) { return pinned.indexOf(it.path) >= 0; });
      if (pinnedRows.length) {
        var ph = document.createElement('div');
        ph.className = 'dw-group';
        ph.textContent = trText('置顶');
        box.appendChild(ph);
        pinnedRows.forEach(function (it?) { placed[it.path] = 1; box.appendChild(makeRow(it)); });
      }
    }
    groups.forEach(function (g?) {
      var rows = arr.filter(function (it?) {
        if (placed[it.path]) return false;
        try { if (!g.test(it.time)) return false; } catch (e) { return false; }
        placed[it.path] = true;
        return true;
      });
      if (!rows.length) return;
      var head = document.createElement('div');
      head.className = 'dw-group';
      head.textContent = trText(g.label);
      box.appendChild(head);
      rows.forEach(function (it?) { box.appendChild(makeRow(it)); });
    });
    if (totalMatches > arr.length) {
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'dw-more';
      more.textContent = trTpl('显示更多（还有 {n} 条）', { n: totalMatches - arr.length });
      more.addEventListener('click', function () {
        drawerLimit += 120;
        renderDrawerRecent();
      });
      box.appendChild(more);
    }
  }

  function sessionInUse(path?) {
    for (var i = 0; i < SLOT_MAX; i++) {
      if (slots[i] && slotBusy(slots[i]) && slots[i].sessionFile === path) return i;
    }
    return -1;
  }
  function forgetPinned(path?) {
    try {
      var arr = pinnedSessions().filter(function (p?) { return p !== path; });
      localStorage.setItem('tau.pinnedSessions', JSON.stringify(arr));
    } catch (e) {}
  }

  function pinnedSessions() {
    var arr: any[] = [];
    try { arr = JSON.parse(localStorage.getItem('tau.pinnedSessions') || '[]'); } catch (e) { arr = []; }
    return Array.isArray(arr) ? arr : [];
  }
  function togglePinned(path?) {
    var arr = pinnedSessions();
    var i = arr.indexOf(path);
    if (i >= 0) arr.splice(i, 1); else arr.push(path);
    try { localStorage.setItem('tau.pinnedSessions', JSON.stringify(arr)); } catch (e) {}
    return i < 0;
  }
  function openSessionMenu(it?) {
    var scrim = document.createElement('div');
    scrim.className = 'sheet-scrim session-menu-scrim';
    var sheet = document.createElement('div');
    sheet.className = 'session-menu';
    sheet.innerHTML =
      '<div class="session-menu-title"></div>' +
      '<button data-a="pin"></button>' +
      '<button data-a="rename">重命名</button>' +
      '<button data-a="export">导出 / 分享</button>' +
      '<button data-a="delete" class="danger">删除</button>' +
      '<button data-a="cancel">取消</button>';
    sheet.querySelector('.session-menu-title').textContent = sessionDisplayName(it) || '会话';
    sheet.querySelector('[data-a="pin"]').textContent = pinnedSessions().indexOf(it.path) >= 0 ? '取消置顶' : '置顶';
    document.body.appendChild(scrim);
    document.body.appendChild(sheet);
    function close() {
      try { hideSheetLayer(sheet, scrim); } catch (e) { scrim.remove(); sheet.remove(); }
      setTimeout(function () {
        try { if (!nativeModalOpen()) { dockSig = ''; syncNativeDock(); } } catch (e) {}
      }, SHEET_CLOSE_MS + 20);
    }
    scrim.addEventListener('click', close);
    sheet.querySelector('[data-a="pin"]').addEventListener('click', function () {
      var on = togglePinned(it.path);
      close();
      renderDrawerRecent();
      toast(on ? '已置顶' : '已取消置顶');
    });
    sheet.querySelector('[data-a="rename"]').addEventListener('click', function () {
      close();
      piPrompt('会话名称', sessionDisplayName(it) || '').then(function (v?) {
        if (v == null) return;
        var r: any = {};
        try { r = JSON.parse(bridge.renameSession(it.path, v) || '{}'); } catch (e) {}
        try { invalidateSessionsCache(); } catch (e) {}
        if (!r.ok) { toast(r.error || '重命名失败'); return; }
        try { syncSlotTitlesFromSessions(true); } catch (e) {}
        renderDrawerRecent();
      });
    });
    sheet.querySelector('[data-a="export"]').addEventListener('click', function () {
      close();
      window.exportSessionFile(it.path);
    });
    sheet.querySelector('[data-a="delete"]').addEventListener('click', function () {
      close();
      piConfirm('删除这个会话？删了就找不回来了。', '删除', true).then(function (ok?) {
        if (!ok) return;
        var busySlot = sessionInUse(it.path);
        if (busySlot >= 0) { toast('这条会话还在运行，先停止再删除'); return; }
        var r: any = {};
        try { r = JSON.parse(bridge.deleteSession(it.path) || '{}'); } catch (e) {}
        try { invalidateSessionsCache(); } catch (e) {}
        if (!r.ok) { toast(r.error || '删除失败'); return; }
        forgetPinned(it.path);
        if (it.path === S.sessionFile) { S.sessionFile = ''; newSession(); }
        try { syncSlotTitlesFromSessions(true); } catch (e) {}
        renderDrawerRecent();
      });
    });
    sheet.querySelector('[data-a="cancel"]').addEventListener('click', close);
    showSheetLayer(sheet, scrim);
  }

  // Update only the running marks on an already-built drawer list, so a
  // streaming turn never rebuilds the list under the user's finger.
  function syncDrawerRunningMarks() {
    var box = $('drawerRecent');
    if (!box) return;
    var rows = box.querySelectorAll('.dw-item');
    if (!rows.length) return;
    Array.prototype.forEach.call(rows, function (row?) {
      var p = row.getAttribute('data-path') || '';
      var isOn = !!p && p === S.sessionFile;
      row.classList.toggle('on', isOn);
      if (isOn) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
      // 状态点完全由行上的 .on / .running 类驱动（CSS 负责长相），
      // 这里不增删元素、不改文字，所以位置永远不会跳。
    });
    var runningPaths = Object.create(null), fallbackSlot = Object.create(null);
    for (var si = 0; si < SLOT_MAX; si++) {
      var ssl = slots[si];
      if (!slotBusy(ssl)) continue;
      if (ssl.sessionFile) runningPaths[ssl.sessionFile] = 1;
      else fallbackSlot[si] = 1;
    }
    var usedFallback = Object.create(null);
    var rc = 0;
    Array.prototype.forEach.call(rows, function (row?) {
      var p = row.getAttribute('data-path') || '';
      var s = parseInt(row.getAttribute('data-slot'), 10) || 0;
      var running = !!runningPaths[p];
      if (!running && fallbackSlot[s] && !usedFallback[s]) {
        running = true;
        usedFallback[s] = 1;
      }
      if (running) rc++;
      row.classList.toggle('running', running);
      var stEl = row.querySelector('.dw-item-state');
      if (stEl) stEl.textContent = running ? trText('运行中') : '';
    });
    var count = $('drawerCount');
    if (count && rows.length) count.textContent = rc ? trTpl('{n} 在跑 · {t}', { n: rc, t: rows.length }) : String(rows.length);
  }
  // 会话列表里把「等连接后要切过去的那个会话」标一下，用户能看到点在哪儿。
  function markDrawerPending(path?) {
    var box = $('drawerRecent');
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll('.dw-item'), function (row?) {
      row.classList.toggle('pending', !!path && row.getAttribute('data-path') === path);
    });
  }

  function openDrawer() {
    haptic('open');
    drawerLimit = 120;
    // The native dock floats above the WebView; retract it in the same frame
    // the drawer starts sliding in (waiting for the observer added ~240ms).
    try { if (bridge && bridge.dockVisibleNow) bridge.dockVisibleNow(false); } catch (e) {}
    var dw = $('drawer'), sc = $('scrim');
    if (dw) {
      clearTimeout(dw._closeTimer);
      dw._closeTimer = 0;
      dw.classList.remove('closing');
      // Let the dwIn keyframes own the transform again on the way in.
      dw.style.animation = '';
      dw.style.transition = '';
      dw.style.transform = '';
      dw.style.opacity = '';
    }
    if (sc) {
      clearTimeout(sc._closeTimer);
      sc._closeTimer = 0;
      sc.classList.remove('closing');
      sc.classList.remove('hidden');
    }
    if (dw) dw.classList.remove('hidden');
    // 会话列表在抽屉**滑入之后**再填：以前这里同步跑 syncSlotTitlesFromSessions
    // + renderDrawerRecent（重建整列 DOM），把动画第一帧卡了 100ms。
    // 先让动画跑起来，下一帧再填内容 —— 用户看不到任何延迟。
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        try { syncSlotTitlesFromSessions(true); } catch (e) {}
        try { renderDrawerRecent(); } catch (e) {}
      });
    });
  }

  function closeDrawer() {
    var dw = $('drawer'), sc = $('scrim');
    // Restore the dock as the drawer starts leaving, not 500ms later.
    if (!S.dockHold) {
      try { if (bridge && bridge.dockVisible) bridge.dockVisible(true); } catch (e) {}
    }
    if (dw && !dw.classList.contains('hidden')) {
      clearTimeout(dw._closeTimer);
      try {
        var anim = dw.animate(
          [{ transform: 'translateX(0)', opacity: 1 },
           { transform: 'translateX(-100%)', opacity: 0 }],
          { duration: 240, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }
        );
        dw._closeAnim = anim;
        anim.onfinish = function () {
          dw.classList.add('hidden');
          try { anim.cancel(); } catch (e) {}
        };
      } catch (e) {
        dw.classList.add('hidden');
      }
    }
    if (sc) {
      clearTimeout(sc._closeTimer);
      try {
        var sa = sc.animate([{ opacity: 1 }, { opacity: 0 }],
          { duration: 200, easing: 'ease', fill: 'forwards' });
        sa.onfinish = function () { sc.classList.add('hidden'); try { sa.cancel(); } catch (e) {} };
      } catch (e) { sc.classList.add('hidden'); }
    }
  }


  function setDock(name?,  animate?) {
    var items = document.querySelectorAll('#dock .dock-item');
    var target: any = null;
    var prevOn = document.querySelector('#dock .dock-item.on');
    var prevName = prevOn ? prevOn.getAttribute('data-dock') : '';
    if (name === 'chat' && prevName && prevName !== 'chat') {
      var chatEl = document.getElementById('chat');
      if (chatEl) {
        // 切 tab 时**完全不碰布局**：旧实现 `void offsetWidth` 会强制同步重排，
        // 长会话下一次 100ms+（实测切 tab 掉到 166ms 就是这个）。
        // 连 `style.animation` 的读改写也会触发 style recalc，所以只用 class 切换，
        // 动画本身只动 transform/opacity（合成层，不重排不重绘）。
        chatEl.classList.remove('enter');
        chatEl.classList.add('enter');
        setTimeout(function () { chatEl.classList.remove('enter'); }, 300);
      }
    }
    var order = { chat: 0, usage: 1, bookmarks: 2, settings: 3 };
    if (prevName && prevName !== name && order[prevName] != null && order[name] != null) {
      document.body.style.setProperty('--tab-from', (order[name] > order[prevName] ? 1 : -1) * 22 + 'px');
    }
    Array.prototype.forEach.call(items, function (b?) {
      var on = b.getAttribute('data-dock') === name;
      b.classList.toggle('on', on);
      if (on) target = b;
    });
    try { if (bridge && bridge.dockSelected) bridge.dockSelected(order[name] == null ? 0 : order[name]); } catch (e) {}
    var blob = $('dockBlob');
    if (!blob || !target) return;
    // 底栏胶囊位置用缓存的等分宽度，不在切 tab 时读任何布局属性。
    // offsetWidth / offsetParent / clientWidth 都是强制同步重排 —— 长会话里
    // 一次就是几十毫秒，正是切 tab 掉帧的来源。
    var visibleCount = 0;
    for (var vi = 0; vi < items.length; vi++) {
      if (!items[vi].classList.contains('hidden') && items[vi].getAttribute('data-hidden') !== '1') visibleCount++;
    }
    if (!visibleCount) visibleCount = 4;
    var idx = Number(target.getAttribute('data-index') || 0);
    var slotW = (window.innerWidth || 400) / visibleCount;
    var to = Math.round(idx * slotW + (slotW - 87) / 2);
    var prev = parseFloat(blob.getAttribute('data-x'));
    if (animate === false || !isFinite(prev)) {
      blob.style.transition = 'none';
      blob.style.setProperty('--dock-x', to + 'px');
      blob.setAttribute('data-x', String(to));
      // 不用 void offsetWidth 强刷：transition:none 在同帧写两个属性时
      // 浏览器会直接用最终值，下一帧恢复 transition 即可。
      requestAnimationFrame(function () { blob.style.transition = ''; });
      return;
    }
    blob.style.setProperty('--dock-x', to + 'px');
    blob.setAttribute('data-x', String(to));
  }

  var lastDockDragEnd = 0;
  function dockRestX(item?) {
    // 拖拽回弹也用缓存的等分位置，不在 pointerup 时读布局。
    var idx = Number(item && item.getAttribute('data-index') || 0);
    var slotW = (window.innerWidth || 400) / 4;
    return Math.round(idx * slotW + (slotW - 87) / 2);
  }
  function activateDockTab(k?) {
    // 关闭所有浮层（包括 miuixSettingsRoot Vue 设置页与 old 设置页），
    // 把原生底栏选中态与页面同步，回到对应的 Tab 页面。
    if (k === 'usage') { openUsageFullScreen(); return; }
    if (k === 'bookmarks') { openBookmarks(); return; }
    if (k === 'settings') { openSettings(); return; }
    // chat / 其它：关闭一切浮层，回到对话
    closeProjectSheet(true);
    closeBookmarks(true);
    closeSettings(true);
    closeUsage(true);
    closeDrawer();
    setDock('chat', true);
  }
  function installDockDrag() {
    var inner = document.querySelector('#dock .dock-inner');
    if (!inner || !window.PointerEvent) return;
    var drag = null;
    inner.addEventListener('pointerdown', function (e?) {
      if (e.isPrimary === false) return;
      var item = e.target && e.target.closest ? e.target.closest('.dock-item') : null;
      if (!item || !item.classList.contains('on')) return;
      var blob = $('dockBlob');
      if (!blob) return;
      var base = parseFloat(blob.getAttribute('data-x'));
      drag = { id: e.pointerId, startX: e.clientX, baseX: isFinite(base) ? base : 0, moved: false };
      blob.classList.remove('flying');
      blob.classList.add('dragging');
      try { inner.setPointerCapture(e.pointerId); } catch (err) {}
    });
    inner.addEventListener('pointermove', function (e?) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) < 5) return;
      drag.moved = true;
      if (e.cancelable) e.preventDefault();
      var blob = $('dockBlob');
      var items = document.querySelectorAll('#dock .dock-item');
      if (!blob || !items.length) return;
      var min = dockRestX(items[0]);
      var max = dockRestX(items[items.length - 1]);
      var x = Math.max(min, Math.min(max, drag.baseX + dx));
      blob.style.setProperty('--dock-x', Math.round(x) + 'px');
      blob.setAttribute('data-x', String(Math.round(x)));
    });
    function end(e?) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag;
      drag = null;
      var blob = $('dockBlob');
      if (!blob) return;
      blob.classList.remove('dragging');
      try { inner.releasePointerCapture(e.pointerId); } catch (err) {}
      if (!d.moved) return;
      lastDockDragEnd = Date.now();
      // 拖拽落点同样用缓存几何，不在 pointerup 时读 offsetWidth/offsetLeft。
      var x = d.baseX + (e.clientX - d.startX);
      var slotW = (window.innerWidth || 400) / 4;
      var idx = Math.max(0, Math.min(3, Math.round((x + 87 / 2 - slotW / 2) / slotW)));
      var names = ['chat', 'usage', 'bookmarks', 'settings'];
      activateDockTab(names[idx]);
    }
    inner.addEventListener('pointerup', end);
    inner.addEventListener('pointercancel', end);
  }

  // ---------------- sessions ----------------
  var THEME_KEY = 'tau.theme';
  function permLevelMeta(id?) {
    try { if (window.piPermissionMeta) return window.piPermissionMeta(id); } catch (e) {}
    var table = {
      deny: { label: '全部拒绝', short: '拒绝' },
      safe: { label: '只读规划', short: '只读' },
      ask: { label: '逐项确认', short: '逐项' },
      auto: { label: '自动接受编辑', short: '自动' },
      allow: { label: '全部放行', short: '放行' }
    };
    return table[id] || table.ask;
  }
  function applyAccessChip() {
    var b = $('accessChip');
    if (!b) return;
    var on = true, deny = false;
    try { if (bridge && bridge.getApproveTools) on = !!bridge.getApproveTools(); } catch (e) {}
    try { if (bridge && bridge.getPermissionDeny) deny = !!bridge.getPermissionDeny(); } catch (e) {}
    // 同 thinkChip：状态行只有一行，chip 上留短值，完整含义进 title。
    var generic = deny ? '确认 拒绝' : ('确认 ' + (on ? '开' : '关'));
    var lv = null;
    try { if (window.piCurrentPermissionLevel) lv = window.piCurrentPermissionLevel(); } catch (e) {}
    var meta = lv ? permLevelMeta(lv) : null;
    b.textContent = meta ? (trText('确认') + '·' + trText(meta.short)) : generic;
    b.title = meta ? ('权限确认: ' + meta.label) : (deny ? '工具确认: 全部拒绝' : ('工具确认: ' + (on ? '开' : '关')));
    b.classList.toggle('off', (meta ? (lv === 'allow' || lv === 'deny') : (!on && !deny)));
    var at = $('approveTools');
    if (at) { at.classList.toggle('on', on && !deny); at.textContent = trText(deny ? '拒绝' : (on ? '开' : '关')); }
    var lab = $('permLevelLabel');
    if (lab && meta) lab.textContent = trText(meta.label);
  }
  function closePermSheet() {
    hideSheetLayer($('permSheet'), $('permScrim'));
  }
  function renderPermSheet() {
    var list = $('permList');
    if (!list) return;
    var lv = 'ask';
    try { if (window.piCurrentPermissionLevel) lv = window.piCurrentPermissionLevel(); } catch (e) {}
    Array.prototype.forEach.call(list.querySelectorAll('.perm-opt'), function (b?) {
      var on = b.getAttribute('data-perm') === lv;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  function openPermSheet() {
    renderPermSheet();
    showSheetLayer($('permSheet'), $('permScrim'));
  }
  /** 改权限档位并让 Pi 重新加载 env：空闲就地重启；在跑就等本轮结束再重启。 */
  function permLevelSet(level?) {
    try { if (window.piSetPermissionLevel) window.piSetPermissionLevel(level); } catch (e) {}
    if (S.streaming) { S.permRestartPending = true; return; }
    try { restartRpc(); } catch (e) {}
  }
  /** 两个「极端档位」都要确认：全部放行（危险）、全部拒绝（会让 Pi 什么都干不了）。 */
  function confirmPermLevel(id?) {
    var cur = 'ask';
    try { if (window.piCurrentPermissionLevel) cur = window.piCurrentPermissionLevel(); } catch (e) {}
    if (cur === id) return false;
    var title = $('permConfirmTitle'), msg = $('permConfirmMsg'),
        hint = $('permConfirmHint'), ok = $('permConfirmOk');
    if (id === 'allow') {
      if (title) title.textContent = '全部放行？';
      if (msg) msg.innerHTML = '开启后，Pi 执行<strong>任何命令、修改或删除文件、联网请求</strong>都不会再弹确认，也不再给你反悔的机会。';
      if (hint) hint.textContent = '只有在你完全信任当前模型和任务内容时才开启；建议任务结束后切回「逐项确认」。';
      if (ok) ok.textContent = '我了解风险，确认放行';
    } else {
      if (title) title.textContent = '全部拒绝？';
      if (msg) msg.innerHTML = '开启后，Pi <strong>不能读文件、不能执行命令、不能修改任何内容</strong>，只能陪你聊天。';
      if (hint) hint.textContent = '如果你只是想让它别乱改文件，用「只读规划」更合适。';
      if (ok) ok.textContent = '我确定全部拒绝';
    }
    $('permConfirm').setAttribute('data-level', id || '');
    showSheetLayer($('permConfirm'), $('permConfirmScrim'));
    return true;
  }
  function applyPermLevel(id?) {
    if ((id === 'allow' || id === 'deny') && confirmPermLevel(id)) return;
    permLevelSet(id);
    applyAccessChip();
    renderPermSheet();
    var meta = permLevelMeta(id);
    closePermSheet();
    toast('权限已切换为「' + meta.label + '」');
  }

  function resolveThemeLight(mode?) {
    if (mode === 'system') {
      try { return !window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return true; }
    }
    return mode !== false && mode !== 'dark';
  }
  function applyTheme(mode?) {
    var stored = mode === true ? 'light' : (mode === false ? 'dark' : (mode || 'system'));
    if (stored !== 'system' && stored !== 'light' && stored !== 'dark') stored = 'system';
    var light = resolveThemeLight(stored);
    document.body.classList.toggle('light', light);
    document.body.classList.toggle('dark', !light);
    try { localStorage.setItem(THEME_KEY, stored); } catch (e) {}
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(light); } catch (e) {}
    try { if (bridge && bridge.dockTheme) bridge.dockTheme(!light); } catch (e) {}
    // 主题一变，body 上的 --bg 立刻换色；把新底色同步给原生层，玻璃底下
    // 垫的快照才不会停留在上一主题（背景色是 capture() 里的清屏色）。
    try { syncPageBg(); } catch (e) {}
    try { document.documentElement.classList.toggle('m-theme-dark', !light); } catch (e) {}
    // The Miuix settings bundle also toggles html classes; paint the canvas
    // with an inline colour so no watcher can leave it on the wrong theme.
    try { document.documentElement.style.backgroundColor = light ? '#f7f7f7' : '#141414'; } catch (e) {}
    try { applyAccent(currentAccent()); } catch (e) {}
    scheduleComposerRect();
    try {
      if (window.miuixSettings && window.miuixSettings.isOpen && window.miuixSettings.isOpen()) {
        // let the Vue settings page reflect system theme changes
        if (window.miuixSettings.refreshTheme) window.miuixSettings.refreshTheme();
      }
    } catch (e) {}
    try { refreshThemePills(); } catch (e) {}
    // --accent-text depends on the background, so it must be recomputed when
    // the theme flips, not only when the user picks a new accent.
    try { applyAccent(localStorage.getItem(ACCENT_KEY) || ''); } catch (e) {}
  }
  function syncPageBg() {
    try {
      var bg = getComputedStyle(document.body).getPropertyValue('--bg').trim();
      if (bg && bridge && bridge.pageBg) bridge.pageBg(bg);
    } catch (e) {}
  }
  var composerRectRaf = 0;
  // The HTML composer paints its own live glass; the native layer is retired.
  // Reporting the rect on every keystroke only forced Compose recompositions.
  var NATIVE_COMPOSER_GLASS = false;
  function reportComposerRect() {
    composerRectRaf = 0;
    if (!NATIVE_COMPOSER_GLASS) return;
    try {
      var el = $('composer');
      if (!el || !bridge || !bridge.composerRect) return;
      var r = el.getBoundingClientRect();
      var cs = getComputedStyle(el);
      var radius = parseFloat(cs.borderTopLeftRadius) || 18;
      bridge.composerRect(r.left, r.top, r.width, r.height, radius, true);
    } catch (e) {}
  }
  function scheduleComposerRect() {
    if (composerRectRaf) return;
    composerRectRaf = requestAnimationFrame(reportComposerRect);
  }
  function watchSystemTheme() {
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var handler = function () {
        if (currentThemeMode() !== 'system') return;
        applyTheme('system');
      };
      if (mq.addEventListener) mq.addEventListener('change', handler);
      else if (mq.addListener) mq.addListener(handler);
    } catch (e) {}
  }
  var ACCENT_KEY = 'tau.accent';
  function defaultAccent() { return document.body.classList.contains('dark') ? '#277af7' : '#3482ff'; }
  function currentAccent() {
    try { return localStorage.getItem(ACCENT_KEY) || defaultAccent(); } catch (e) { return defaultAccent(); }
  }
  /**
   * 强调色做背景时，上面的文字该用白还是黑。
   *
   * 旧写法用一个亮度阈值（0.179）一刀切。问题是系统蓝 #3482ff 的亮度是
   * 0.239、默认蓝 #0071e3 是 0.174 —— 两者肉眼看起来都是「中等深度的蓝」，
   * 却正好跨在阈值两侧。用户切强调色时，右上角加号、发送键、选中胶囊上的
   * 文字会毫无预兆地从白变黑（或反过来），看起来像「切个颜色就坏了」。
   *
   * 判据用「白字够不够清楚」，而不是「白黑哪个更清楚」：
   * 白字对比度达到 3:1（WCAG 对图标/图形的要求）就继续用白字，只有更浅
   * 的颜色（淡黄、浅粉）才翻成深色。预设的六个强调色——系统蓝 #3482ff
   * (3.63)、默认蓝 #0071e3 (4.70)、暖橙 (4.20)、青绿 (4.25)、紫 (4.35)、
   * 粉 (3.68)——因此全部落在同一侧，切换颜色时按钮上的图标和文字不再闪。
   */
  function accentInk(color?) {
    var hex = String(color || '').replace(/^#/, '');
    if (/^[0-9a-f]{8}$/i.test(hex)) hex = hex.slice(0, 6);
    var m = /^([0-9a-f]{6})$/i.exec(hex);
    if (!m) return '#ffffff';
    function lumOf(h?) {
      var v = parseInt(h, 16);
      var r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
      function chan(x?) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
      return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
    }
    var bg = lumOf(m[1]);
    var whiteContrast = 1.05 / (bg + 0.05);
    return whiteContrast >= 3.0 ? '#ffffff' : '#101215';
  }
  // The accent as a fill and the accent as text need different colors: #0071e3
  // on a dark card is ~3:1, which is unreadable at 15px. Push the hue toward
  // white (dark theme) or black (light theme) until it clears 4.5:1.
  function relLum(hex?) {
    var m = /^([0-9a-f]{6})$/i.exec(String(hex).replace(/^#/, ''));
    if (!m) return 0;
    var n = parseInt(m[1], 16);
    function chan(v?) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * chan((n >> 16) & 255) + 0.7152 * chan((n >> 8) & 255) + 0.0722 * chan(n & 255);
  }
  function contrastRatio(a?,  b?) {
    var la = relLum(a), lb = relLum(b);
    var hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }
  function accentTextColor(color?,  dark?) {
    var base = String(color || '').replace(/^#/, '').slice(0, 6);
    if (!/^[0-9a-f]{6}$/i.test(base)) return dark ? '#8ab4ff' : '#1f5fbf';
    var bg = dark ? '#141414' : '#f7f7f7';
    var target = dark ? 255 : 0;
    var r = parseInt(base.slice(0, 2), 16), g = parseInt(base.slice(2, 4), 16), b = parseInt(base.slice(4, 6), 16);
    var best = '#' + base;
    for (var i = 0; i <= 20; i++) {
      var t = i / 20;
      var rr = Math.round(r + (target - r) * t);
      var gg = Math.round(g + (target - g) * t);
      var bb = Math.round(b + (target - b) * t);
      var hex = '#' + [rr, gg, bb].map(function (v?) { return ('0' + v.toString(16)).slice(-2); }).join('');
      best = hex;
      if (contrastRatio(hex, bg) >= 4.5) return hex;
    }
    return best;
  }
  function applyAccent(color?) {
    color = String(color || '').trim() || defaultAccent();
    // 支持 #RRGGBBAA：ink 只看前 6 位，--accent 保留完整 8 位
    var am = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
    if (am) color = '#' + am[1] + (am[2] || '');
    var ink = accentInk(color);
    var darkTheme = document.body.classList.contains('dark');
    var accentText = accentTextColor(color, darkTheme);
    document.body.style.setProperty('--accent', color);
    document.body.style.setProperty('--accent-fill', color);
    document.body.style.setProperty('--on-accent', ink);
    document.body.style.setProperty('--accent-on-fill', ink);
    document.body.style.setProperty('--accent-text', accentText);
    document.body.style.setProperty('--accent-soft', 'color-mix(in srgb, ' + color + ' 14%, transparent)');
    try { document.documentElement.style.setProperty('--accent-text', accentText); } catch (e) {}
    try { document.documentElement.style.setProperty('--on-accent', ink); } catch (e) {}
    try {
      var root = document.getElementById('miuixSettingsRoot');
      if (root) {
        root.style.setProperty('--m-color-on-primary', ink);
        root.style.setProperty('--m-color-primary', color);
      }
    } catch (e) {}
    try { document.documentElement.style.setProperty('--m-color-primary', color); } catch (e) {}
    try { localStorage.setItem(ACCENT_KEY, color); } catch (e) {}
    // The native bottom dock draws its selected tab itself; keep it in step.
    try { if (bridge && bridge.setDockAccent) bridge.setDockAccent(color); } catch (e) {}
  }
  // ---------------- Apple liquid glass: real SVG refraction ----------------
  var LG_SEQ = 0;
  // 参考 xiaojiaenen/liquid-glass：bezel 20~30、thickness 150、scale=2*bezel 效果最明显。
  // 这里按 411dp 屏的底栏尺寸缩了一档，同时保留足够大的位移。
  var LG_TARGETS = [
    { sel: '#composer', radius: 24, bezel: 16, thickness: 110, scale: 0.85, profile: 'convex_squircle', cssBlur: 4, filterBlur: 0.5, saturate: 1.3 },
    { sel: '#topbar', radius: 0, bezel: 14, thickness: 100, scale: 0.85, profile: 'convex_squircle', cssBlur: 5, filterBlur: 0.5, saturate: 1.3 },
    { sel: '#drawer', radius: 28, bezel: 14, thickness: 120, scale: 0.85, profile: 'convex_squircle', cssBlur: 7, filterBlur: 0.5, saturate: 1.35 },
    { sel: '#dock .dock-bg', radius: 30, bezel: 11, thickness: 140, scale: 1.0, profile: 'convex_squircle', cssBlur: 5, filterBlur: 0.5, saturate: 1.45, dock: true },
    { sel: '#dock .dock-blob', radius: 26, bezel: 10, thickness: 150, scale: 1.35, profile: 'convex_squircle', cssBlur: 1, filterBlur: 0.4, saturate: 1.6, dock: true },
  ];
  function drawAmbientArt() {
    var svg = $('ambientArt');
    if (!svg) return;
    if (!document.body.classList.contains('ambient-art')) { svg.innerHTML = ''; return; }
    var w = Math.max(320, window.innerWidth || 430);
    var h = Math.max(560, window.innerHeight || 932);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    var out: any[] = [];
    function path(fn?,  n?) {
      var d = '';
      for (var i = 0; i <= n; i++) {
        var p = fn(i / n);
        d += (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2);
      }
      return d + 'Z';
    }
    // 大玫瑰线：右上角，玻璃边缘会把它弯出弧
    var cx = w * 0.82, cy = h * 0.26, R = Math.min(w, h) * 0.38;
    out.push('<path class="art-a" d="' + path(function (u?) {
      var t = u * Math.PI * 2;
      var r = R * (0.34 + 0.10 * Math.sin(7 * t));
      return [cx + Math.cos(t) * r, cy + Math.sin(t) * r];
    }, 420) + '"/>');
    // 同心细线，增加可被折射的细节
    for (var k = 1; k <= 3; k++) {
      out.push('<path class="art-b" d="' + path(function (u?) {
        var t = u * Math.PI * 2;
        var rr = R * (0.24 + k * 0.09 + 0.05 * Math.sin(5 * t + k));
        return [cx + Math.cos(t) * rr, cy + Math.sin(t) * rr];
      }, 320) + '"/>');
    }
    // 左下的 Lissajous 曲线
    var lx = w * 0.08, ly = h * 0.78, LR = Math.min(w, h) * 0.30;
    out.push('<path class="art-a" d="' + path(function (u?) {
      var t = u * Math.PI * 2;
      return [lx + Math.sin(3 * t + 0.6) * LR, ly + Math.sin(4 * t) * LR * 0.72];
    }, 420) + '"/>');
    svg.innerHTML = out.join('');
  }

  function lgSupported() {
    try {
      return !!(window.CSS && CSS.supports && (CSS.supports('backdrop-filter', 'url(#x)') || CSS.supports('-webkit-backdrop-filter', 'url(#x)')));
    } catch (e) { return false; }
  }
  function lgSurface(profile?,  x?) {
    if (profile === 'flat') return x;
    if (profile === 'concave') return 1 - Math.pow(1 - Math.pow(1 - x, 4), 1 / 4);
    if (profile === 'pill') return Math.sin(x * Math.PI / 2);
    return Math.pow(1 - Math.pow(1 - x, 4), 1 / 4);
  }
  function lgDisplacement1D(gt?,  bw?,  profile?,  ri?,  samples?) {
    var e = 1 / ri, out = [], s = samples || 128;
    for (var i = 0; i < s; i++) {
      var x = i / s, y = lgSurface(profile, x);
      var dx = x < 1 ? 0.0001 : -0.0001;
      var d = (lgSurface(profile, Math.max(0, Math.min(1, x + dx))) - y) / dx;
      var m = Math.sqrt(d * d + 1);
      var n0 = -d / m, n1 = -1 / m;
      var dt = n1;
      var k = 1 - e * e * (1 - dt * dt);
      if (k < 0) { out.push(0); continue; }
      var rf0 = -(e * dt + Math.sqrt(k)) * n0;
      var rf1 = e - (e * dt + Math.sqrt(k)) * n1;
      out.push(rf0 * ((y * bw + gt) / rf1));
    }
    return out;
  }
  function lgMaps(w?,  h?,  radius?,  bezel?,  thickness?,  ri?,  angle?,  rim?,  profile?) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    var rad = Math.min(radius, Math.min(w, h) / 2);
    var pMap = lgDisplacement1D(thickness, bezel, profile, ri);
    var md = 1;
    for (var i = 0; i < pMap.length; i++) md = Math.max(md, Math.abs(pMap[i]));
    var disp = document.createElement('canvas'); disp.width = w; disp.height = h;
    var ctx = disp.getContext('2d');
    if (!ctx || !ctx.createImageData) return null;
    var img = ctx.createImageData(w, h);
    for (var j = 0; j < img.data.length; j += 4) { img.data[j] = 128; img.data[j + 1] = 128; img.data[j + 3] = 255; }
    var rp1Sq = (rad + 1) * (rad + 1);
    var rmBwSq = Math.max(0, rad - bezel) * Math.max(0, rad - bezel);
    var wB = w - rad * 2, hB = h - rad * 2;
    for (var yy = 0; yy < h; yy++) {
      for (var xx = 0; xx < w; xx++) {
        var x = xx < rad ? xx - rad : xx >= w - rad ? xx - rad - wB : 0;
        var y = yy < rad ? yy - rad : yy >= h - rad ? yy - rad - hB : 0;
        var dSq = x * x + y * y;
        if (dSq <= rp1Sq && dSq >= rmBwSq) {
          var dist = Math.sqrt(dSq);
          var op = dSq < rad * rad ? 1 : 1 - (dist - rad) / (Math.sqrt(rp1Sq) - rad);
          var bIdx = Math.floor(Math.max(0, Math.min(1, (rad - dist) / bezel)) * pMap.length);
          var dVal = pMap[Math.max(0, Math.min(bIdx, pMap.length - 1))] || 0;
          var dX = md > 0 ? (-(dist > 0 ? x / dist : 0) * dVal) / md : 0;
          var dY = md > 0 ? (-(dist > 0 ? y / dist : 0) * dVal) / md : 0;
          var idx = (yy * w + xx) * 4;
          img.data[idx] = Math.max(0, Math.min(255, 128 + dX * 127 * op));
          img.data[idx + 1] = Math.max(0, Math.min(255, 128 + dY * 127 * op));
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    var spec = document.createElement('canvas'); spec.width = w; spec.height = h;
    var sctx = spec.getContext('2d');
    if (!sctx || !sctx.createImageData) return null;
    var simg = sctx.createImageData(w, h);
    var a = angle * Math.PI / 180, sv0 = Math.cos(a), sv1 = Math.sin(a);
    var rmSSq = Math.max(0, rad - rim) * Math.max(0, rad - rim);
    for (var sy = 0; sy < h; sy++) {
      for (var sx = 0; sx < w; sx++) {
        var x2 = sx < rad ? sx - rad : sx >= w - rad ? sx - rad - (w - rad * 2) : 0;
        var y2 = sy < rad ? sy - rad : sy >= h - rad ? sy - rad - (h - rad * 2) : 0;
        var d2 = x2 * x2 + y2 * y2;
        if (d2 <= rp1Sq && d2 >= rmSSq) {
          var dist2 = Math.sqrt(d2);
          var op2 = d2 < rad * rad ? 1 : 1 - (dist2 - rad) / (Math.sqrt(rp1Sq) - rad);
          var dp = Math.abs((dist2 > 0 ? x2 / dist2 : 0) * sv0 + (dist2 > 0 ? -y2 / dist2 : 0) * sv1);
          var cf = dp * Math.sqrt(1 - Math.pow(1 - Math.max(0, Math.min(1, (rad - dist2) / rim)), 2));
          var c = Math.min(255, 255 * cf);
          var si = (sy * w + sx) * 4;
          simg.data[si] = simg.data[si + 1] = simg.data[si + 2] = c;
          simg.data[si + 3] = Math.min(255, c * cf * op2);
        }
      }
    }
    sctx.putImageData(simg, 0, 0);
    return { disp: disp.toDataURL(), spec: spec.toDataURL(), w: w, h: h };
  }
  function lgDefs() {
    var d = document.getElementById('lgDefs');
    if (!d) {
      d = document.createElement('div');
      d.id = 'lgDefs';
      d.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
      document.body.appendChild(d);
    }
    return d;
  }
  function lgClear(el?) {
    if (!el) return;
    try { el.style.removeProperty('backdrop-filter'); el.style.removeProperty('-webkit-backdrop-filter'); } catch (e) {}
    el.classList.remove('lg-refract');
    if (el.__lgId) {
      try { var old = document.getElementById(el.__lgId); if (old && old.parentNode) old.parentNode.removeChild(old); } catch (e) {}
    }
    el.__lgId = null;
    el.__lgSize = null;
    el.__lgChain = null;
  }
  function lgApply(el?,  opts?) {
    if (!el || !lgSupported()) return;
    // #composer is drawn by the native backdrop layer in the app shell
    if (el.id === 'composer' && document.body.classList.contains('native-shell')) { lgClear(el); return; }
    if (!liquidGlassEnabled()) { lgClear(el); return; }
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var blurOn = !document.body.classList.contains('no-blur');
    var cssBlur = blurOn ? (opts.cssBlur == null ? 0 : opts.cssBlur) : 0;
    var key = Math.round(r.width) + 'x' + Math.round(r.height) + '|' + (blurOn ? 1 : 0) + '|' + (opts.scale || 1);
    if (el.__lgSize === key && el.__lgId) return;
    var maps = lgMaps(r.width, r.height, opts.radius, opts.bezel, opts.thickness, 1.5, 60, 1.5, opts.profile);
    if (!maps) return;
    if (el.__lgId) { try { var old = document.getElementById(el.__lgId); if (old && old.parentNode) old.parentNode.removeChild(old); } catch (e) {} }
    var id = 'lgf' + (++LG_SEQ);
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(maps.w)); svg.setAttribute('height', String(maps.h));
    svg.setAttribute('style', 'position:absolute;width:0;height:0;pointer-events:none');
    svg.innerHTML = '<defs><filter id="' + id + '" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceGraphic" stdDeviation="' + (opts.filterBlur == null ? 0.5 : opts.filterBlur) + '" result="blurred"/>' +
      '<feImage href="' + maps.disp + '" x="0" y="0" width="' + maps.w + '" height="' + maps.h + '" preserveAspectRatio="none" result="dm"/>' +
      '<feDisplacementMap in="blurred" in2="dm" scale="' + (2 * opts.bezel * opts.scale).toFixed(2) + '" xChannelSelector="R" yChannelSelector="G" result="displaced"/>' +
      '<feColorMatrix in="displaced" type="saturate" values="' + (opts.saturate || 1.35) + '" result="sat"/>' +
      '<feImage href="' + maps.spec + '" x="0" y="0" width="' + maps.w + '" height="' + maps.h + '" preserveAspectRatio="none" result="spec"/>' +
      '<feComponentTransfer in="spec" result="specFaded"><feFuncA type="linear" slope="1"/></feComponentTransfer>' +
      '<feBlend in="specFaded" in2="sat" mode="screen"/></filter></defs>';
    lgDefs().appendChild(svg);
    el.__lgId = id;
    el.__lgSize = key;
    var chain = (cssBlur ? 'blur(' + cssBlur + 'px) ' : '') + 'url(#' + id + ')';
    el.__lgChain = chain;
    el.style.setProperty('backdrop-filter', chain, 'important');
    el.style.setProperty('-webkit-backdrop-filter', chain, 'important');
    el.classList.add('lg-refract');
  }
  function lgRefreshAll() {
    if (!lgSupported()) return;
    var nativeShell = document.body.classList.contains('native-shell');
    LG_TARGETS.forEach(function (t?) {
      var el = document.querySelector(t.sel);
      if (!el) return;
      // In the native shell the page background is a native solid surface and the
      // composer/dock glass is drawn by the native backdrop layer; the SVG engine
      // has nothing to refract, so keep it off to avoid artifacts.
      if (nativeShell) { lgClear(el); return; }
      lgApply(el, t);
    });
  }
  var lgTimer = 0;
  function lgSchedule() {
    clearTimeout(lgTimer);
    lgTimer = setTimeout(lgRefreshAll, 140);
  }

  var GLASS_KEY = 'tau.glass';
  var GLASS_PCT_KEY = 'tau.glassPct';
  function currentGlass() {
    var v = null;
    try { v = localStorage.getItem(GLASS_KEY); } catch (e) {}
    return (v === 'soft' || v === 'clear' || v === 'vivid' || v === 'off') ? v : 'soft';
  }
  function currentGlassPct() {
    var n = 100;
    try { n = parseInt(localStorage.getItem(GLASS_PCT_KEY) || '100', 10); } catch (e) { n = 100; }
    if (!(n >= 0 && n <= 200)) n = 100;
    return n;
  }
  function glassBase(preset?) {
    if (preset === 'clear') return 14;
    if (preset === 'vivid') return 46;
    if (preset === 'off') return 0;
    return 28;
  }
  function glassSat(preset?) {
    if (preset === 'clear') return 1.45;
    if (preset === 'vivid') return 2.2;
    if (preset === 'off') return 1;
    return 1.85;
  }
  function applyGlass(preset?,  pct?) {
    preset = (preset === 'soft' || preset === 'clear' || preset === 'vivid' || preset === 'off') ? preset : 'soft';
    pct = parseInt(pct, 10);
    if (!(pct >= 0 && pct <= 200)) pct = 100;
    document.body.setAttribute('data-glass', preset);
    document.body.style.setProperty('--g-blur', Math.round(glassBase(preset) * pct / 100) + 'px');
    document.body.style.setProperty('--g-sat', String(glassSat(preset)));
    try { localStorage.setItem(GLASS_KEY, preset); localStorage.setItem(GLASS_PCT_KEY, String(pct)); } catch (e) {}
  }
  var BLUR_KEY = 'tau.blur';
  var FLOAT_DOCK_KEY = 'tau.floatDock';
  var LIQUID_KEY = 'tau.liquid';
  var PREDICTIVE_KEY = 'tau.predictiveBack';
  var EDGE_SWIPE_KEY = 'tau.edgeSwipe';
  var UI_SCALE_KEY = 'tau.uiScale';
  function prefBool(key?,  def?) {
    try { var v = localStorage.getItem(key); return v == null ? def : v === '1'; } catch (e) { return def; }
  }
  function setPrefBool(key?,  on?) { try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) {} }
  function blurEnabled() { return prefBool(BLUR_KEY, true); }
  function floatDockEnabled() { return prefBool(FLOAT_DOCK_KEY, true); }
  function liquidGlassEnabled() { return prefBool(LIQUID_KEY, true); }
  function predictiveBackEnabled() { return prefBool(PREDICTIVE_KEY, true); }
  function swipeGestureEnabled() { return false; } // edge swipe is off by design now
  function currentUiScale() {
    var n = 100;
    try { n = parseInt(localStorage.getItem(UI_SCALE_KEY) || '100', 10); } catch (e) { n = 100; }
    if (!(n >= 80 && n <= 120)) n = 100;
    return n;
  }
  function dockReposition() {
    var a = document.querySelector('#dock .dock-item.on');
    if (a) setDock(a.getAttribute('data-dock'), false);
  }
  function applyBlur(on?) {
    on = on !== false;
    document.body.classList.toggle('no-blur', !on);
    setPrefBool(BLUR_KEY, on);
    try { if (bridge && bridge.dockBlur) bridge.dockBlur(on); } catch (e) {}
    lgSchedule();
  }
  function applyFloatDock(on?) {
    on = on !== false;
    document.body.classList.toggle('dock-flat', !on);
    setPrefBool(FLOAT_DOCK_KEY, on);
    try { if (bridge && bridge.dockFloat) bridge.dockFloat(on); } catch (e) {}
    requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyLiquidGlass(on?) {
    on = on !== false;
    document.body.classList.toggle('no-liquid', !on);
    setPrefBool(LIQUID_KEY, on);
    try { if (bridge && bridge.dockGlass) bridge.dockGlass(on); } catch (e) {}
    requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyPredictiveBack(on?) {
    on = on !== false;
    setPrefBool(PREDICTIVE_KEY, on);
    try { if (bridge && bridge.setPredictiveBack) bridge.setPredictiveBack(on); } catch (e) {}
  }
  function applySwipeGesture(on?) { setPrefBool(EDGE_SWIPE_KEY, on !== false); }
  function applyUiScale(n?,  silent?) {
    n = parseInt(n, 10);
    if (!(n >= 80 && n <= 120)) n = 100;
    try { localStorage.setItem(UI_SCALE_KEY, String(n)); } catch (e) {}
    document.documentElement.style.zoom = n === 100 ? '' : String(n / 100);
    document.body.setAttribute('data-ui-scale', String(n));
    if (!silent) requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyLookAll() {
    // these three are fixed on now that their switches are gone
    applyBlur(true);
    applyFloatDock(true);
    applyLiquidGlass(true);
    applyUiScale(currentUiScale(), true);
    applySwipeGesture(false);
  }

  var BACK_SCRIMS = {
    dlgBox: 'dlgScrim', extuiSheet: 'extuiScrim', configSheet: 'configScrim',
    loginSheet: 'loginScrim', settingsSheet: 'settingsScrim', plusSheet: 'plusScrim',
    searchSheet: 'searchScrim', librarySheet: 'libraryScrim', extSheet: 'extScrim',
    diagSheet: 'diagScrim', thinkSheet: 'thinkScrim', lineageSheet: 'lineageScrim',
    forkSheet: 'forkScrim', schedSheet: 'schedScrim', bookmarkSheet: 'bookmarkScrim',
    projectSheet: 'projectScrim', sessionSheet: 'sheetScrim',
    modelSheet: 'sheetScrim', drawer: 'scrim', mcpSheet: 'mcpScrim',
    mcpEditSheet: 'mcpEditScrim', mcpLogSheet: 'mcpLogScrim',
    skillSheet: 'skillScrim', skillEditSheet: 'skillEditScrim',
    updateSheet: 'updateScrim'
  };
  var BACK_LAYERS = ['dlgBox', 'extuiSheet', 'configSheet', 'loginSheet', 'miuixSettingsRoot',
    'settingsSheet', 'plusSheet', 'searchSheet', 'librarySheet', 'extSheet', 'diagSheet',
    'thinkSheet', 'lineageSheet', 'forkSheet', 'schedSheet', 'bookmarkSheet',
    'skillEditSheet', 'skillSheet', 'mcpLogSheet', 'mcpEditSheet', 'mcpSheet',
    'updateSheet', 'storageSheet', 'helpSheet',
    'projectSheet', 'sessionSheet', 'modelSheet', 'filesPage', 'drawer', 'welcome'];
  function edgeBackLayer() {
    if (!swipeGestureEnabled()) return null;
    for (var i = 0; i < BACK_LAYERS.length; i++) {
      var el = $(BACK_LAYERS[i]);
      if (el && !el.classList.contains('hidden')) return el;
    }
    return null;
  }
  function installEdgeBack() {
    var startX = 0, startY = 0, dx = 0, t0 = 0;
    var layer = null, scrim = null, active = false, decided = false, pendingDrawer = false;
    var drawerEl = null, drawerScrim = null;
    function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
    function reset(el?,  sc?) {
      if (!el) return;
      el.style.transform = '';
      el.style.transition = '';
      if (sc) { sc.style.opacity = ''; sc.style.transition = ''; }
    }
    document.addEventListener('touchstart', function (e?) {
      if (!swipeGestureEnabled() || e.touches.length !== 1) return;
      // never hijack a tap on a control (menu button, session row, composer...)
      try {
        var tg = e.target;
        if (tg && tg.closest && tg.closest('button, a, input, textarea, select, label, [role="button"], .msg-act')) return;
      } catch (err) {}
      var t = e.touches[0];
      var w = window.innerWidth || document.documentElement.clientWidth;
      if (t.clientX > 56 && t.clientX < w - 56) return;
      var el = edgeBackLayer();
      if (!el) {
        // no overlay is open: a right swipe from the left edge pulls the drawer out
        var dw = $('drawer');
        if (dw && dw.classList.contains('hidden') && t.clientX <= 56) {
          pendingDrawer = true; layer = null; active = true; decided = false; dx = 0;
          startX = t.clientX; startY = t.clientY; t0 = now(); scrim = null;
          drawerEl = dw; drawerScrim = $('scrim');
          if (predictiveBackEnabled()) {
            // follow the finger: the drawer slides out with the gesture
            dw.classList.remove('hidden');
            dw.classList.add('dragging');
            dw.style.transform = 'translateX(-100%)';
            if (drawerScrim) {
              drawerScrim.classList.remove('hidden');
              drawerScrim.style.opacity = '0';
              drawerScrim.style.transition = 'none';
            }
          }
        }
        return;
      }
      layer = el; active = true; decided = false; dx = 0; pendingDrawer = false;
      startX = t.clientX; startY = t.clientY; t0 = now();
      var sid = BACK_SCRIMS[el.id];
      scrim = sid ? $(sid) : null;
    }, { passive: true });

    document.addEventListener('touchmove', function (e?) {
      if (!active) return;
      if (pendingDrawer) {
        var pt = e.touches[0];
        var pdx = pt.clientX - startX, pdy = pt.clientY - startY;
        if (!decided) {
          if (Math.abs(pdx) < 8 && Math.abs(pdy) < 8) return;
          if (Math.abs(pdy) >= Math.abs(pdx) || pdx <= 0) { active = false; pendingDrawer = false; return; }
          decided = true;
        }
        dx = pdx;
        if (drawerEl && predictiveBackEnabled() && decided) {
          var dwW = drawerEl.offsetWidth || 1;
          var shift = Math.max(-dwW, Math.min(0, pdx - dwW));
          drawerEl.style.transform = 'translateX(' + shift + 'px)';
          if (drawerScrim) drawerScrim.style.opacity = String(Math.min(0.55, 0.55 * pdx / dwW));
        }
        return;
      }
      if (!layer) return;
      var t = e.touches[0];
      var mx = t.clientX - startX, my = t.clientY - startY;
      if (!decided) {
        if (Math.abs(mx) < 6 && Math.abs(my) < 6) return;
        if (Math.abs(my) >= Math.abs(mx)) { active = false; layer = null; scrim = null; return; }
        decided = true;
      }
      var w = window.innerWidth || document.documentElement.clientWidth;
      if ((startX <= 56 && mx < 0) || (startX >= w - 56 && mx > 0)) { active = false; return; }
      if (e.cancelable) e.preventDefault();
      dx = mx;
      if (predictiveBackEnabled()) {
        var full = isFullScreenLayer(layer);
        layer.style.transition = 'none';
        layer.style.transform = 'translateX(' + Math.round(dx * (full ? 1 : 0.45)) + 'px)';
        if (scrim) scrim.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / Math.max(240, w * 0.9)));
      }
    }, { passive: false });

    document.addEventListener('touchend', function () {
      if (pendingDrawer) {
        var pull = active && decided && (dx > 64 || (dx > 34 && Math.abs(dx) / Math.max(1, now() - t0) > 0.4));
        var dEl = drawerEl, dSc = drawerScrim;
        active = false; pendingDrawer = false; drawerEl = null; drawerScrim = null;
        if (dEl && predictiveBackEnabled()) {
          dEl.classList.remove('dragging');
          if (pull) {
            dEl.style.transition = 'transform .2s cubic-bezier(.22,1.1,.36,1)';
            dEl.style.transform = 'translateX(0)';
            if (dSc) { dSc.style.transition = 'opacity .2s ease'; dSc.style.opacity = ''; }
            setTimeout(function () {
              dEl.style.transform = ''; dEl.style.transition = ''; dEl.style.opacity = '';
              if (dSc) dSc.style.transition = '';
              try { openDrawer(); } catch (e) {}
            }, 170);
          } else {
            dEl.style.transition = 'transform .18s ease';
            dEl.style.transform = 'translateX(-100%)';
            if (dSc) { dSc.style.transition = 'opacity .18s ease'; dSc.style.opacity = '0'; }
            setTimeout(function () {
              dEl.classList.add('hidden');
              dEl.style.transform = ''; dEl.style.transition = '';
              if (dSc) { dSc.style.transition = ''; dSc.style.opacity = ''; dSc.classList.add('hidden'); }
            }, 190);
          }
        } else if (pull) {
          try { openDrawer(); } catch (e) {}
        }
        return;
      }
      if (!active || !layer) { active = false; return; }
      active = false;
      var el = layer, sc = scrim;
      layer = null; scrim = null;
      var w = window.innerWidth || document.documentElement.clientWidth;
      var dt = Math.max(1, now() - t0);
      var speed = Math.abs(dx) / dt;
      var passed = Math.abs(dx) > Math.min(140, w * 0.3) || (speed > 0.45 && Math.abs(dx) > 36);
      var animate = predictiveBackEnabled();
      var factor = isFullScreenLayer(el) ? 1 : 0.45;
      if (passed) {
        if (animate) {
          el.style.transition = 'transform .17s cubic-bezier(.4,0,.7,.2)';
          el.style.transform = 'translateX(' + (dx > 0 ? w : -w) * factor + 'px)';
          if (sc) { sc.style.transition = 'opacity .17s linear'; sc.style.opacity = '0'; }
        }
        setTimeout(function () {
          try { if (window.piBack) window.piBack(); } catch (e) {}
          setTimeout(function () { reset(el, sc); }, 30);
        }, animate ? 150 : 0);
      } else {
        if (animate) {
          el.style.transition = 'transform .3s cubic-bezier(.22,1.1,.36,1)';
          el.style.transform = '';
          if (sc) { sc.style.transition = 'opacity .25s ease'; sc.style.opacity = ''; }
        }
        setTimeout(function () { reset(el, sc); }, animate ? 330 : 0);
      }
    }, { passive: true });
  }
  function isFullScreenLayer(el?) {
    if (!el) return false;
    var id = el.id;
    return id === 'miuixSettingsRoot' || id === 'settingsSheet' || id === 'filesPage' || id === 'welcome';
  }

  var SEND_MODE_KEY = 'tau.sendMode';
  function currentSendMode() {
    var v = null;
    try { v = localStorage.getItem(SEND_MODE_KEY); } catch (e) {}
    return v === 'followUp' ? 'followUp' : 'steer';
  }
  function applySendMode(mode?) {
    mode = mode === 'followUp' ? 'followUp' : 'steer';
    try { localStorage.setItem(SEND_MODE_KEY, mode); } catch (e) {}
  }
  var COMPACT_KEY = 'tau.compact';
  function applyCompact(on?) {
    document.body.classList.toggle('compact', !!on);
    try { localStorage.setItem(COMPACT_KEY, on ? '1' : '0'); } catch (e) {}
    setSwitch($('compactMode'), !!on);
  }
  var ENTER_NEWLINE_KEY = 'tau.enterNewline';
  function enterSends() {
    try { return localStorage.getItem(ENTER_NEWLINE_KEY) !== '1'; } catch (e) { return true; }
  }
  function applyEnterMode(newline?) {
    try { localStorage.setItem(ENTER_NEWLINE_KEY, newline ? '1' : '0'); } catch (e) {}
    var h = $('composerHint');
    if (h) h.textContent = newline ? 'Enter 换行 · Ctrl+Enter 发送' : 'Enter 发送 · Shift+Enter 换行';
    var eh = $('enterHint');
    if (eh) eh.textContent = newline ? 'Enter 换行 · Ctrl+Enter 发送' : 'Enter 发送 · Shift+Enter 换行';
    var es = $('enterSend'), en = $('enterNewline');
    if (es) es.classList.toggle('on', !newline);
    if (en) en.classList.toggle('on', !!newline);
  }
  function refreshUiScalePills() {
    var n = 100;
    try { n = parseInt(localStorage.getItem(UI_SCALE_KEY) || '100', 10) || 100; } catch (e) {}
    var map = { uiScaleSmall: 90, uiScaleNormal: 100, uiScaleBig: 110 };
    Object.keys(map).forEach(function (id?) {
      var b = $(id);
      if (b) b.classList.toggle('on', Math.abs(n - map[id]) < 6);
    });
  }
  function setSwitch(btn?,  on?) {
    if (!btn) return;
    btn.classList.toggle('on', !!on);
    btn.textContent = on ? '开' : '关';
  }
  function switchOn(btn?) { return !!(btn && btn.classList.contains('on')); }
  function currentThemeMode() {
    var v = null;
    try { v = localStorage.getItem(THEME_KEY); } catch (e) {}
    if (v === 'system' || v === 'light' || v === 'dark') return v;
    return 'system';
  }
  function currentThemeLight() {
    return resolveThemeLight(currentThemeMode());
  }
  function refreshThemePills() {
    var mode = currentThemeMode();
    [['themeLight', 'light'], ['themeDark', 'dark'], ['themeAuto', 'system']].forEach(function (p?) {
      var b = $(p[0]);
      if (b) b.classList.toggle('on', mode === p[1]);
    });
  }

  var CHAT_FONT_KEY = 'tau.chatFont';
  function currentChatFont() {
    var n = 15;
    try { n = parseInt(localStorage.getItem(CHAT_FONT_KEY) || '15', 10); } catch (e) { n = 15; }
    if (!(n >= 12 && n <= 22)) n = 15;
    return n;
  }
  function applyChatFont(n?) {
    n = Math.max(12, Math.min(22, n));
    document.body.style.setProperty('--chat-font', n + 'px');
    try { localStorage.setItem(CHAT_FONT_KEY, String(n)); } catch (e) {}
    var el = $('setFont'); if (el) el.textContent = String(n);
  }
  function statsNotice() {
    var s = S.stats || {};
    var cu = s.contextUsage || {};
    var lines: any[] = [];
    if (cu.contextWindow) lines.push('上下文 ' + Math.round(Number(cu.tokens) || 0) + ' / ' + cu.contextWindow + '（' + Math.round(Number(cu.percent) || 0) + '%）');
    if (s.tokens) lines.push('本会话 tokens：输入 ' + (s.tokens.input || 0) + ' · 输出 ' + (s.tokens.output || 0));
    if (s.cost != null) lines.push('花费：$' + Number(s.cost || 0).toFixed(4));
    addNotice(lines.length ? lines.join('\n') : '暂时还没有统计数据，先发一条消息。');
  }
  var SCHED_KEY = 'tau.schedules';
  function getSchedules() {
    try { return JSON.parse(localStorage.getItem(SCHED_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function saveSchedules(a?) {
    try { localStorage.setItem(SCHED_KEY, JSON.stringify(a)); } catch (e) {}
    try { if (bridge && bridge.setSchedules) bridge.setSchedules(JSON.stringify(a)); } catch (e) {}
  }
  function renderSchedules() {
    var box = $('schedList');
    if (!box) return;
    box.innerHTML = '';
    var arr = getSchedules();
    if (!arr.length) {
      var e = document.createElement('div');
      e.className = 'sched-empty';
      e.textContent = '还没有定时任务';
      box.appendChild(e);
      return;
    }
    arr.forEach(function (s?) {
      var row = document.createElement('div');
      row.className = 'sched-row' + (s.enabled === false ? ' sched-off' : '');
      var time = document.createElement('span'); time.className = 'sched-row-time'; time.textContent = s.time || '--:--';
      var text = document.createElement('span'); text.className = 'sched-row-text'; text.textContent = s.prompt || '';
      var toggle = document.createElement('button'); toggle.className = 'set-btn';
      toggle.textContent = s.enabled === false ? '启用' : '停用';
      toggle.addEventListener('click', function () {
        var next = getSchedules().map(function (x?) {
          if (x.id !== s.id) return x;
          x.enabled = x.enabled === false;
          return x;
        });
        saveSchedules(next);
        renderSchedules();
      });
      var run = document.createElement('button'); run.className = 'set-btn'; run.textContent = '运行';
      run.addEventListener('click', function () { runScheduleNow(s); });
      var del = document.createElement('button'); del.className = 'set-btn'; del.textContent = '删除';
      del.addEventListener('click', function () {
        saveSchedules(getSchedules().filter(function (x?) { return x.id !== s.id; }));
        renderSchedules();
      });
      row.appendChild(time); row.appendChild(text); row.appendChild(toggle); row.appendChild(run); row.appendChild(del);
      box.appendChild(row);
    });
  }
  // 手动「立即运行」：不改闹钟计划，只发一次。Android 走桥（后台也能跑），
  // 浏览器降级直接发 prompt。
  function runScheduleNow(s?) {
    if (!s || !s.prompt) return;
    if (bridge && bridge.runScheduleNow) {
      try { bridge.runScheduleNow(s.prompt); toast('已触发一次运行（不影响定时计划）'); return; } catch (e) {}
    }
    if (S.rpcRunning && !S.streaming) {
      sendCmd('prompt', { message: s.prompt });
      addNotice('手动运行定时任务：' + s.prompt);
    } else {
      toast('Pi 正忙或未连接，稍后再试');
    }
  }
  function openSchedules() {
    closeDrawer();
    renderSchedules();
    showSheetLayer($('schedSheet'), $('schedScrim'));
  }
  function closeSchedules() {
    hideSheetLayer($('schedSheet'), $('schedScrim'));
  }
  function addSchedule() {
    var time = ($('schedTime').value || '').trim();
    var prompt = ($('schedPrompt').value || '').trim();
    if (!/^\d{2}:\d{2}$/.test(time)) { toast('先选时间'); return; }
    if (!prompt) { toast('写一句到点要发的话'); return; }
    var arr = getSchedules();
    arr.push({ id: String(Date.now()), time: time, prompt: prompt, last: '', enabled: true });
    saveSchedules(arr);
    $('schedPrompt').value = '';
    renderSchedules();
    toast('已添加 ' + time);
  }
  function checkSchedules() {
    if (bridge && bridge.setSchedules) return;   // Android AlarmManager handles it
    var arr = getSchedules();
    if (!arr.length) return;
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, '0'), mm = String(now.getMinutes()).padStart(2, '0');
    var key = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate() + ' ' + hh + ':' + mm;
    var changed = false;
    arr.forEach(function (s?) {
      if (s.enabled === false) return;
      if (s.time !== (hh + ':' + mm) || s.last === key) return;
      s.last = key; changed = true;
      if (S.rpcRunning && !S.streaming) {
        sendCmd('prompt', { message: s.prompt });
        addNotice('定时任务 ' + s.time + '：' + s.prompt);
      } else {
        addNotice('定时任务 ' + s.time + ' 到点，但 Pi 正忙或未连接，已跳过这一次。');
      }
    });
    if (changed) saveSchedules(arr);
  }
  // AlarmManager owns the actual scheduling; the UI only refreshes on resume
  // (a permanent interval kept the WebView awake for no benefit).

  var SEARCH_RECENT_KEY = 'tau.searchRecent';
  var searchTimer = null;
  var searchSessionsCache: any[] = [];
  var searchFilesCache: any[] = [];

  function getSearchRecent() {
    try {
      var arr = JSON.parse(localStorage.getItem(SEARCH_RECENT_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (s?) { return typeof s === 'string' && s; }).slice(0, 5);
    } catch (e) { return []; }
  }
  function rememberSearch(q?) {
    q = String(q || '').trim();
    if (!q) return;
    var arr = getSearchRecent().filter(function (s?) { return s.toLowerCase() !== q.toLowerCase(); });
    arr.unshift(q);
    try { localStorage.setItem(SEARCH_RECENT_KEY, JSON.stringify(arr.slice(0, 5))); } catch (e) {}
  }
  function clearSearchRecent() {
    try { localStorage.removeItem(SEARCH_RECENT_KEY); } catch (e) {}
  }
  function syncSearchClear() {
    var input = $('searchInput'), btn = $('searchClear');
    if (input && btn) btn.classList.toggle('hidden', !String(input.value || '').length);
  }
  function primeSearchCaches() {
    searchSessionsCache = [];
    searchFilesCache = [];
    try {
      if (bridge && bridge.listSessions) {
        var s = JSON.parse(listSessionsCached(false));
        if (Array.isArray(s)) searchSessionsCache = s;
      }
    } catch (e) {}
    try {
      if (bridge && bridge.listRecentFiles) {
        var f = JSON.parse(bridge.listRecentFiles() || '[]');
        if (Array.isArray(f)) searchFilesCache = f;
      }
    } catch (e) {}
  }
  function cleanSearchSnippet(raw?,  q?) {
    var s = String(raw || '');
    s = s.replace(/\\n/g, ' ').replace(/\\r/g, ' ').replace(/\\t/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    var ql = String(q || '').toLowerCase();
    var at = ql ? s.toLowerCase().indexOf(ql) : -1;
    var key = '"text":"';
    var from = at >= 0 ? s.lastIndexOf(key, at) : s.lastIndexOf(key);
    if (from >= 0) {
      s = s.slice(from + key.length);
      var m = s.match(/"[\]\},]/);
      if (m && m.index >= 0) s = s.slice(0, m.index);
    } else {
      s = s.replace(/^[\[{,:"]+/, '').replace(/[\]}",:]+$/, '');
    }
    return s.replace(/\s+/g, ' ').trim();
  }
  function makeSearchRow(item?) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'search-row';
    var ic = document.createElement('span'); ic.className = 'search-row-ico'; ic.innerHTML = icon(item.icon || 'search');
    var main = document.createElement('span'); main.className = 'search-row-main';
    var title = document.createElement('span'); title.className = 'search-row-title'; title.textContent = item.title || '';
    var sub = document.createElement('span'); sub.className = 'search-row-sub'; sub.textContent = item.sub || '';
    main.appendChild(title); main.appendChild(sub);
    var chev = document.createElement('span'); chev.className = 'search-row-chev'; chev.innerHTML = icon('chevron-right');
    b.appendChild(ic); b.appendChild(main); b.appendChild(chev);
    b.addEventListener('click', item.run);
    return b;
  }
  function appendSearchGroup(box?,  label?,  items?,  limit?) {
    if (!items || !items.length || limit <= 0) return 0;
    var group = document.createElement('div'); group.className = 'search-group';
    var head = document.createElement('div'); head.className = 'search-group-head'; head.textContent = label;
    group.appendChild(head);
    var n = Math.min(items.length, limit);
    for (var i = 0; i < n; i++) group.appendChild(makeSearchRow(items[i]));
    box.appendChild(group);
    return n;
  }
  function renderSearchHomeState(box?) {
    var empty = document.createElement('div'); empty.className = 'search-empty';
    var ico = document.createElement('span'); ico.className = 'search-empty-ico'; ico.innerHTML = icon('search');
    var title = document.createElement('div'); title.className = 'search-empty-title'; title.textContent = '输入关键词开始搜索';
    var sub = document.createElement('div'); sub.className = 'search-empty-sub'; sub.textContent = '可以搜索会话标题、消息正文和最近文件';
    empty.appendChild(ico); empty.appendChild(title); empty.appendChild(sub);
    box.appendChild(empty);
    var recent = getSearchRecent();
    if (!recent.length) return;
    var wrap = document.createElement('div'); wrap.className = 'search-recent';
    var head = document.createElement('div'); head.className = 'search-recent-head';
    var label = document.createElement('span'); label.textContent = '最近搜索';
    var clear = document.createElement('button'); clear.type = 'button'; clear.className = 'search-recent-clear'; clear.textContent = '清除全部';
    clear.addEventListener('click', function () { clearSearchRecent(); renderSearchResults(''); });
    head.appendChild(label); head.appendChild(clear);
    var chips = document.createElement('div'); chips.className = 'search-chips';
    recent.forEach(function (r?) {
      var chip = document.createElement('button'); chip.type = 'button'; chip.className = 'search-chip'; chip.textContent = r;
      chip.addEventListener('click', function () {
        var input = $('searchInput');
        input.value = r;
        syncSearchClear();
        renderSearchResults(r);
        input.focus();
      });
      chips.appendChild(chip);
    });
    wrap.appendChild(head); wrap.appendChild(chips);
    box.appendChild(wrap);
  }
  function renderSearchNoResults(box?,  q?) {
    var empty = document.createElement('div'); empty.className = 'search-empty';
    var ico = document.createElement('span'); ico.className = 'search-empty-ico'; ico.innerHTML = icon('search');
    var title = document.createElement('div'); title.className = 'search-empty-title'; title.textContent = '没有找到“' + q + '”';
    var sub = document.createElement('div'); sub.className = 'search-empty-sub';
    sub.textContent = q.length < 2 ? '消息全文搜索至少需要两个字，换个关键词试试' : '换个关键词试试，支持会话、消息和文件';
    empty.appendChild(ico); empty.appendChild(title); empty.appendChild(sub);
    box.appendChild(empty);
  }
  function renderSearchResults(q?) {
    q = String(q || '').trim();
    var box = $('searchResults');
    if (!box) return;
    box.innerHTML = '';
    if (!q) { renderSearchHomeState(box); return; }
    var ql = q.toLowerCase();
    var sessions = searchSessionsCache.filter(function (it?) {
      return it && String(it.name || '').toLowerCase().indexOf(ql) >= 0;
    });
    var files = searchFilesCache.filter(function (f?) {
      return f && String(f.name || '').toLowerCase().indexOf(ql) >= 0;
    });
    var nameByPath = Object.create(null);
    searchSessionsCache.forEach(function (it?) {
      if (it && it.path) nameByPath[it.path] = it.name || '';
    });
    var hits: any[] = [];
    if (q.length >= 2 && bridge && bridge.searchSessions) {
      try {
        var raw = JSON.parse(bridge.searchSessions(q) || '[]');
        if (Array.isArray(raw)) hits = raw;
      } catch (e) { hits = []; }
    }
    var sessionItems = sessions.map(function (it?) {
      var when = '';
      try { when = new Date(it.time).toLocaleString(); } catch (e) {}
      return {
        icon: 'book',
        title: it.name || it.path || '未命名会话',
        sub: when || '会话',
        run: function () {
          rememberSearch(q);
          closeSearch();
          switchSession(it.path);
        }
      };
    });
    var messageItems = hits.map(function (r?) {
      if (!r) return null;
      var snippet = cleanSearchSnippet(r.snippet || '', q);
      var sessionName = nameByPath[r.path] || '';
      var when = r.name || '';
      var sub = sessionName && when ? (sessionName + ' · ' + when) : (sessionName || when || '会话');
      return {
        icon: 'chat',
        title: snippet || '消息命中',
        sub: sub,
        run: function () {
          rememberSearch(q);
          closeSearch();
          if (r.path === S.sessionFile) { jumpToBookmark(snippet); return; }
          switchSession(r.path, function () { jumpToBookmark(snippet); });
        }
      };
    }).filter(function (x?) { return !!x; });
    var fileItems = files.map(function (f?) {
      return {
        icon: 'file',
        title: f.name || f.path || '文件',
        sub: (f.path && f.path !== f.name ? f.path + ' · ' : '') + fmtSize(f.size),
        run: function () {
          rememberSearch(q);
          closeSearch();
          openFiles();
          setTimeout(function () { openPreview(f.path, 'chat'); }, 60);
        }
      };
    });
    if (!sessionItems.length && !messageItems.length && !fileItems.length) {
      renderSearchNoResults(box, q);
      return;
    }
    appendSearchGroup(box, '会话', sessionItems, 12);
    appendSearchGroup(box, '消息', messageItems, 30);
    appendSearchGroup(box, '文件', fileItems, 18);
  }
  function openLibrary() {
    closeDrawer();
    var box = $('libraryList');
    box.innerHTML = '';
    var arr: any[] = [];
    try { arr = JSON.parse(bridge.listRecentFiles() || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var e = document.createElement('div'); e.className = 'ext-empty'; e.textContent = '工作区里还没有文件'; box.appendChild(e);
    } else arr.forEach(function (f?) {
      var b = document.createElement('button');
      b.className = 'library-item';
      var n = document.createElement('span'); n.className = 'library-name'; n.textContent = f.name;
      var m = document.createElement('span'); m.className = 'library-meta';
      var sz = Number(f.size) || 0;
      m.textContent = (sz >= 1048576 ? (sz / 1048576).toFixed(1) + ' MB' : sz >= 1024 ? Math.round(sz / 1024) + ' KB' : sz + ' B');
      b.appendChild(n); b.appendChild(m);
      b.addEventListener('click', function () { closeLibrary(); openFiles(); setTimeout(function () { openPreview(f.path, 'chat'); }, 60); });
      box.appendChild(b);
    });
    showSheetLayer($('librarySheet'), $('libraryScrim'));
  }
  function closeLibrary() {
    hideSheetLayer($('librarySheet'), $('libraryScrim'));
  }

  function openSearch() {
    closeDrawer();
    primeSearchCaches();
    $('searchInput').value = '';
    syncSearchClear();
    renderSearchResults('');
    showSheetLayer($('searchSheet'), $('searchScrim'));
    setTimeout(function () { $('searchInput').focus(); }, 50);
  }
  function closeSearch() {
    // 关闭只做廉价操作：不重渲染搜索列表，避免收起时卡顿
    clearTimeout(searchTimer);
    $('searchInput').blur();
    hideSheetLayer($('searchSheet'), $('searchScrim'));
    try { syncNativeDock(); } catch (e) {}
  }

  var SKILL_TEMPLATES = [
    { id: 'code-review', name: '代码审查', desc: '检查改动里的 bug、边界和回归风险',
      body: '# 代码审查\n\n检查当前项目的改动：优先找真实 bug、边界条件、并发/资源泄漏和回归风险。\n输出按严重程度排序，给出文件、行号和可执行的修复建议；不要为了凑数提风格问题。' },
    { id: 'data-analysis', name: '数据分析', desc: '读取 CSV/JSON，做清洗、统计和图表建议',
      body: '# 数据分析\n\n先确认数据文件、字段含义和缺失值，再做清洗与统计。\n给出可复现的命令或脚本；结论要带数字和不确定性，不要编造数据。' },
    { id: 'doc-writer', name: '文档写作', desc: '把代码/需求整理成结构清晰的中文文档',
      body: '# 文档写作\n\n先读相关代码和现有文档，再写结构清晰、可直接使用的中文文档。\n保留准确的命令、路径和版本号；不要写空泛的营销话术。' }
  ];
  /** 市场：技能 / 插件 / MCP 的在线目录。按当前栏展示对应条目。 */
  var EXT_MARKET = {
    skill: [
      { id: 'code-review', name: '代码审查', desc: '检查改动里的 bug、边界和回归风险', body: '' },
      { id: 'data-analysis', name: '数据分析', desc: '读取 CSV/JSON，做清洗、统计和图表建议', body: '' },
      { id: 'doc-writer', name: '文档写作', desc: '把代码/需求整理成结构清晰的中文文档', body: '' },
      { id: 'git-commit', name: '提交信息生成', desc: '按改动生成规范的 commit message', body: '# 提交信息生成\n\n读取 git diff，按 Conventional Commits 生成一条提交信息。\n先说明改了什么、为什么改；一行标题不超过 72 字符。' },
      { id: 'refactor', name: '重构助手', desc: '在不改行为的前提下拆函数、去重复', body: '# 重构助手\n\n只改结构不改行为。每次重构后跑一遍现有测试或手动验证路径。\n拆完给出改动清单与风险点。' }
    ],
    plugin: [
      { id: 'pi-webfetch', name: '网页抓取', desc: '抓取公开 http(s) 页面并提取正文', builtin: true },
      { id: 'pi-websearch', name: '联网搜索', desc: '免密钥搜索（DuckDuckGo + Bing 兜底）', builtin: true },
      { id: 'pi-memory', name: '长期记忆', desc: '跨会话记住项目约定与偏好', builtin: true },
      { id: 'pi-subagent', name: '子代理', desc: '把大任务拆给子代理并行跑', builtin: true }
    ],
    mcp: [
      { name: 'filesystem', desc: '官方文件系统 MCP：读写指定目录', cmd: 'npx -y @modelcontextprotocol/server-filesystem' },
      { name: 'fetch', desc: '官方抓取 MCP：把网页转成 markdown', cmd: 'npx -y @modelcontextprotocol/server-fetch' },
      { name: 'sqlite', desc: '官方 SQLite MCP：查询本地数据库', cmd: 'npx -y @modelcontextprotocol/server-sqlite' }
    ]
  };

  function openExtMarket() {
    var box = $('extBody');
    if (!box) return;
    box.innerHTML = '';
    var head = document.createElement('div');
    head.className = 'ext-sec';
    head.textContent = extTab === 'mcp' ? 'MCP 市场' : (extTab === 'plugin' ? '插件市场' : '技能市场');
    box.appendChild(head);

    var note = document.createElement('div');
    note.className = 'ext-empty';
    note.textContent = extTab === 'mcp'
      ? '点一个即可加入 MCP 配置；需要令牌的会在终端提示。'
      : (extTab === 'plugin' ? '内置插件随运行时提供，这里是它们的说明与开关。' : '点「安装」写入 ~/.pi/agent/skills，立即可用。');
    box.appendChild(note);

    var list = EXT_MARKET[extTab] || [];
    var card = document.createElement('div');
    card.className = 'ext-card';
    list.forEach(function (it?) {
      var r = document.createElement('div');
      r.className = 'ext-market-row';
      var main = document.createElement('span');
      main.className = 'em-main';
      var b = document.createElement('b'); b.textContent = it.name;
      var sm = document.createElement('small'); sm.textContent = it.desc || '';
      main.appendChild(b); main.appendChild(sm);
      r.appendChild(main);
      var btn = document.createElement('button');
      btn.className = 'set-btn primary';
      if (extTab === 'skill') {
        btn.textContent = '安装';
        btn.addEventListener('click', function () {
          var t = { id: it.id, name: it.name, desc: it.desc, body: it.body || ('# ' + it.name + '\n\n' + it.desc) };
          installSkillTemplate(t);
          btn.textContent = '已安装';
          btn.disabled = true;
        });
      } else if (extTab === 'plugin') {
        btn.textContent = it.builtin ? '内置' : '安装';
        btn.disabled = true;
      } else {
        btn.textContent = '添加';
        btn.addEventListener('click', function () {
          closeExtensions();
          openConfigEditor('mcp.json', 'MCP 配置', '把这条加到 mcpServers：\n{\n  "' + it.name + '": { "command": "' + it.cmd + '", "args": [] }\n}', 'settings');
        });
      }
      r.appendChild(btn);
      card.appendChild(r);
    });
    box.appendChild(card);
    showSheetLayer($('extSheet'), $('extScrim'));
  }
  window.piOpenExtMarket = openExtMarket;

  function installSkillTemplate(s?) {
    var content = '---\nname: ' + s.id + '\ndescription: ' + s.desc + '\n---\n\n' + s.body + '\n';
    var r: any = {};
    try { r = JSON.parse(bridge.writePiSkill(s.id, content) || '{}'); } catch (e) {}
    if (!r.ok) { toast(r.error || '安装失败'); return; }
    toast('已安装技能「' + s.name + '」，重启 Pi 后生效');
    restartRpc();
  }

  // 扩展页当前栏：skill / plugin / mcp
  var extTab = 'skill';
  function setExtTab(t?) {
    extTab = (t === 'plugin' || t === 'mcp') ? t : 'skill';
    Array.prototype.forEach.call(document.querySelectorAll('#extSheet .ext-tab'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-exttab') === extTab);
    });
    openExtensions(true);
  }
  window.piSetExtTab = setExtTab;

  function openExtensions(keepTab?) {
    closeDrawer();
    var box = $('extBody');
    box.innerHTML = '';
    var d: any = {};
    try { d = JSON.parse(bridge.listPiExtensions() || '{}'); } catch (e) { d = {}; }
    var counts = {
      mcp: (d.mcp || []).length, packages: (d.packages || []).length,
      extensions: (d.extensions || []).length, skills: (d.skills || []).length,
      prompts: (d.prompts || []).length
    };
    // 三栏各自只渲染自己那一段：技能 / 插件 / MCP。
    // 以前是一屏四段全铺开，手机上要滑很久才找得到，而且每次打开都全量重建。
    Array.prototype.forEach.call(document.querySelectorAll('#extSheet .ext-tab'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-exttab') === extTab);
    });

    var section = function (title?,  cls?) {
      var h = document.createElement('div');
      h.className = 'ext-sec ' + cls; h.textContent = title;
      box.appendChild(h);
      var card = document.createElement('div');
      card.className = 'ext-card';
      box.appendChild(card);
      return card;
    };
    var row = function (card?,  icon?,  name?,  desc?,  meta?,  onClick?) {
      var r = document.createElement(onClick ? 'button' : 'div');
      if (onClick) r.type = 'button';
      r.className = 'ext-row' + (onClick ? ' tappable' : '');
      var ic = document.createElement('span'); ic.className = 'ext-row-ico'; ic.textContent = icon;
      var main = document.createElement('span'); main.className = 'ext-row-main';
      var b = document.createElement('b'); b.textContent = name;
      main.appendChild(b);
      if (desc) { var sm = document.createElement('small'); sm.textContent = desc; main.appendChild(sm); }
      r.appendChild(ic); r.appendChild(main);
      if (meta) { var m = document.createElement('span'); m.className = 'ext-row-meta'; m.textContent = meta; r.appendChild(m); }
      if (onClick) { var ch = document.createElement('span'); ch.className = 'ext-row-chev'; ch.textContent = '›'; r.appendChild(ch); r.addEventListener('click', onClick); }
      card.appendChild(r);
      return r;
    };
    var emptyRow = function (card?,  text?) {
      var t = document.createElement('div'); t.className = 'ext-row-empty'; t.textContent = text; card.appendChild(t);
    };

    if (extTab === 'mcp') {
      var mcpCard = section('MCP 服务器', 'ext-sec-mcp');
      if (!counts.mcp) emptyRow(mcpCard, '还没有配置 MCP；点「市场」挑一个，或「自定义」加自己的');
      else (d.mcp || []).forEach(function (x?) { row(mcpCard, '⇄', String(x), '', '', function () { closeExtensions(); openMcp(); }); });
      showSheetLayer($('extSheet'), $('extScrim'));
      return;
    }

    if (extTab === 'plugin') {
      var extCard2 = section('插件与包', 'ext-sec-ext');
      if (!counts.extensions && !counts.packages) emptyRow(extCard2, '还没有安装插件；点「市场」挑一个，或「自定义」加自己的');
      (d.extensions || []).forEach(function (x?) { row(extCard2, '⌗', String(x), '', '扩展'); });
      (d.packages || []).forEach(function (x?) { row(extCard2, '▣', String(x), '', 'npm 包'); });
      showSheetLayer($('extSheet'), $('extScrim'));
      return;
    }

    var skillCard = section('技能', 'ext-sec-skills');
    SKILL_TEMPLATES.forEach(function (t?) {
      var installed = (d.skills || []).some(function (n?) { return String(n).indexOf(t.id) >= 0; });
      row(skillCard, '◈', t.name, t.desc, installed ? '已装' : '可安装', function () { installSkillTemplate(t); });
    });
    (d.skills || []).forEach(function (x?) {
      var name = String(x);
      if (SKILL_TEMPLATES.some(function (t?) { return name.indexOf(t.id) >= 0; })) return;
      row(skillCard, '◈', name, '', '已装', function () { closeExtensions(); openSkills(); });
    });
    if (!counts.skills && !SKILL_TEMPLATES.length) emptyRow(skillCard, '~/.pi/agent/skills 里没有技能');

    var pCard = section('常用指令', 'ext-sec-prompts');
    if (!counts.prompts) emptyRow(pCard, '~/.pi/agent/prompts 里没有指令');
    else (d.prompts || []).forEach(function (name?) {
      var cmd = '/' + String(name).replace(/\.md$/i, '');
      row(pCard, '›', cmd, '点一下填入输入框', '', function () {
        closeExtensions();
        input.value = cmd + ' ';
        input.focus();
        autoGrow();
        updateSendBtn();
      });
    });
    showSheetLayer($('extSheet'), $('extScrim'));
  }
  function closeExtensions() {
    hideSheetLayer($('extSheet'), $('extScrim'));
  }

  // ---------------- MCP 服务器管理 ----------------
  // 以前只有一个 mcp.json 裸编辑器。Pi 自己知道每个服务器连没连上、几个工具、
  // 报什么错（`pi mcp list` 会真去连一遍），所以状态交给原生跑命令，这里只负责
  // 展示和写配置。写配置一律走 mcpSaveServer / mcpPatchServer，只动一项。

  var MCP_EXPOSURE_HINT = {
    codemode: 'codemode：工具通过一段脚本调用，不占上下文（默认）。',
    deferred: 'deferred：模型先用 tool_search 找到工具，再调用。',
    direct: 'direct：工具直接声明给模型，最直观，但每个工具都占上下文。',
    hidden: 'hidden：不暴露给模型，只能被脚本里显式调用。'
  };
  var mcpState: any = { servers: null, loading: false, at: 0 };
  var mcpEdit = { name: '', kind: 'stdio', exposure: 'codemode' };

  function mcpStatusText(state?) {
    if (state === 'connected') return '已连接';
    if (state === 'failed') return '连接失败';
    if (state === 'needs-auth') return '需要登录';
    if (state === 'disabled') return '已停用';
    if (state === 'connecting') return '正在连接';
    return state || '未知';
  }
  function mcpStatusClass(state?) {
    if (state === 'connected') return 'ok';
    if (state === 'needs-auth') return 'warn';
    if (state === 'failed') return 'bad';
    return 'idle';
  }

  function renderMcpList() {
    var box = $('mcpBody');
    if (!box) return;
    box.innerHTML = '';
    if (mcpState.loading) {
      var ld = document.createElement('div');
      ld.className = 'mcp-loading';
      ld.textContent = '正在连接每一台服务器…（连不上的最多等 60 秒）';
      box.appendChild(ld);
      return;
    }
    var list = mcpState.servers;
    if (!list || !list.length) {
      var e = document.createElement('div');
      e.className = 'mcp-empty';
      e.innerHTML = '<b>还没有 MCP 服务器</b><span>MCP 让 Pi 用上外部工具：文件系统、数据库、GitHub、搜索、内部系统。点下面的「添加服务器」，填一条命令或一个地址就行。</span>';
      box.appendChild(e);
      return;
    }
    // 需要处理的排前面，和 Pi 的 /mcp 一致
    var rank = { 'failed': 0, 'needs-auth': 1, 'connected': 2, 'connecting': 2, 'disabled': 3 };
    list = list.slice().sort(function (a?,  b?) {
      var ra = rank[a.state] == null ? 4 : rank[a.state];
      var rb = rank[b.state] == null ? 4 : rank[b.state];
      if (ra !== rb) return ra - rb;
      return String(a.name).localeCompare(String(b.name));
    });
    list.forEach(function (s?) {
      var card = document.createElement('div');
      card.className = 'mcp-card';

      var head = document.createElement('div');
      head.className = 'mcp-card-head';
      var dot = document.createElement('span');
      dot.className = 'mcp-dot ' + mcpStatusClass(s.state);
      head.appendChild(dot);
      var name = document.createElement('b');
      name.textContent = s.name;
      head.appendChild(name);
      var st = document.createElement('span');
      st.className = 'mcp-state ' + mcpStatusClass(s.state);
      var n = Array.isArray(s.tools) ? s.tools.length : 0;
      st.textContent = mcpStatusText(s.state) + (s.state === 'connected' ? ' · ' + n + ' 个工具' : '');
      head.appendChild(st);
      var sw = document.createElement('button');
      sw.className = 'mi-switch mcp-sw';
      setSwitch(sw, s.enabled !== false);
      sw.addEventListener('click', function () { toggleMcpServer(s); });
      head.appendChild(sw);
      card.appendChild(head);

      var sub = document.createElement('div');
      sub.className = 'mcp-card-sub';
      sub.textContent = (s.exposure || 'codemode') + ' · ' + (s.transport || '');
      card.appendChild(sub);

      if (s.error) {
        var er = document.createElement('div');
        er.className = 'mcp-card-err';
        er.textContent = s.error;
        card.appendChild(er);
      }
      if (n && s.state === 'connected') {
        var chips = document.createElement('div');
        chips.className = 'mcp-tools';
        s.tools.slice(0, 24).forEach(function (t?) {
          var c = document.createElement('span');
          c.className = 'mcp-tool';
          c.textContent = t;
          chips.appendChild(c);
        });
        if (n > 24) {
          var more = document.createElement('span');
          more.className = 'mcp-tool more';
          more.textContent = '+' + (n - 24);
          chips.appendChild(more);
        }
        card.appendChild(chips);
      }

      var acts = document.createElement('div');
      acts.className = 'mcp-card-acts';
      if (s.state === 'needs-auth') {
        var lg = document.createElement('button');
        lg.className = 'set-btn primary';
        lg.textContent = '登录';
        lg.addEventListener('click', function () { openMcpLogin(s.name); });
        acts.appendChild(lg);
      }
      var ex = document.createElement('select');
      ex.className = 'mcp-exposure';
      ['codemode', 'deferred', 'direct', 'hidden'].forEach(function (k?) {
        var o = document.createElement('option');
        o.value = k;
        o.textContent = k;
        if ((s.exposure || 'codemode') === k) o.selected = true;
        ex.appendChild(o);
      });
      ex.addEventListener('change', function () { patchMcpServer(s.name, { exposure: ex.value }); });
      acts.appendChild(ex);
      var ed = document.createElement('button');
      ed.className = 'set-btn';
      ed.textContent = '编辑';
      ed.addEventListener('click', function () { openMcpEditor(s.name); });
      acts.appendChild(ed);
      var del = document.createElement('button');
      del.className = 'set-btn danger';
      del.textContent = '删除';
      del.addEventListener('click', function () { deleteMcpServer(s.name); });
      acts.appendChild(del);
      card.appendChild(acts);

      box.appendChild(card);
    });
    // 重渲染（检查连接、改配置）后把“要重启才生效”的提示补回顶部
    if (mcpState.restartNeeded) appendMcpRestartNote();
  }

  function appendMcpRestartNote() {
    if (!$('mcpBody') || $('mcpRestartNote')) return;
    var note = document.createElement('div');
    note.id = 'mcpRestartNote';
    note.className = 'mcp-note mcp-restart';
    note.innerHTML = '改动要重启 Pi 才生效。<button class="link-btn" id="mcpRestartBtn">现在重启</button>';
    $('mcpBody').insertBefore(note, $('mcpBody').firstChild);
    var b = $('mcpRestartBtn');
    if (b) b.addEventListener('click', function () { closeMcp(); restartRpc(); });
  }

  function refreshMcpList() {
    if (!bridge || !bridge.mcpList) { toast('这个版本不支持 MCP 管理'); return; }
    mcpState.loading = true;
    mcpState.servers = mcpState.servers || [];
    renderMcpList();
    var started = false;
    try { started = bridge.mcpList(); } catch (e) { started = false; }
    if (!started) {
      mcpState.loading = false;
      renderMcpList();
      toast('本地运行时还没准备好');
      return;
    }
    // 命令没有回调时别让界面永远转圈
    clearTimeout((refreshMcpList as any)._t);
    (refreshMcpList as any)._t = setTimeout(function () {
      if (!mcpState.loading) return;
      mcpState.loading = false;
      mcpState.at = Date.now();
      renderMcpList();
      toast('检查超时，可以点「检查连接」重试');
    }, 110000);
  }
  window.piMcpList = function (payload?) {
    clearTimeout((refreshMcpList as any)._t);
    var d: any = {};
    try { d = JSON.parse(payload || '{}'); } catch (e) { d = {}; }
    mcpState.loading = false;
    mcpState.at = Date.now();
    mcpState.servers = Array.isArray(d.servers) ? d.servers : [];
    if (Array.isArray(d.errors) && d.errors.length) {
      var msg = d.errors.map(function (x?) { return x && x.message ? x.message : String(x); }).join('\n');
      if (msg) toast(msg.slice(0, 160));
    }
    renderMcpList();
  };

  function patchMcpServer(name?,  patch?) {
    var r: any = {};
    try { r = JSON.parse(bridge.mcpPatchServer(name, JSON.stringify(patch)) || '{}'); } catch (e) { r = {}; }
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    refreshMcpList();
  }
  function toggleMcpServer(s?) {
    patchMcpServer(s.name, { enabled: s.enabled === false });
  }
  function deleteMcpServer(name?) {
    piConfirm('删除 MCP 服务器「' + name + '」？', '删除', true).then(function (ok?) {
      if (!ok) return;
      var r: any = {};
      try { r = JSON.parse(bridge.mcpDeleteServer(name) || '{}'); } catch (e) { r = {}; }
      if (!r.ok) { toast(r.error || '删除失败'); return; }
      toast('已删除「' + name + '」');
      refreshMcpList();
    });
  }

  function setMcpKind(kind?) {
    mcpEdit.kind = kind;
    Array.prototype.forEach.call(document.querySelectorAll('.mcp-tab[data-kind]'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-kind') === kind);
    });
    if ($('mcpStdioPane')) $('mcpStdioPane').classList.toggle('hidden', kind !== 'stdio');
    if ($('mcpHttpPane')) $('mcpHttpPane').classList.toggle('hidden', kind !== 'http');
  }
  function setMcpExposure(exp?) {
    mcpEdit.exposure = exp;
    Array.prototype.forEach.call(document.querySelectorAll('#mcpExposure .mcp-tab'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-exp') === exp);
    });
    if ($('mcpExpHint')) $('mcpExpHint').textContent = MCP_EXPOSURE_HINT[exp] || '';
  }

  function openMcpEditor(name?) {
    var s = null;
    if (name && mcpState.servers) {
      for (var i = 0; i < mcpState.servers.length; i++) {
        if (mcpState.servers[i].name === name) { s = mcpState.servers[i]; break; }
      }
    }
    mcpEdit.name = name || '';
    $('mcpEditTitle').textContent = name ? ('编辑「' + name + '」') : '添加 MCP 服务器';
    $('mcpName').value = name || '';
    $('mcpName').disabled = !!name;
    $('mcpCommand').value = '';
    $('mcpArgs').value = '';
    $('mcpUrl').value = '';
    $('mcpHeaders').value = '';
    $('mcpDesc').value = '';
    if ($('mcpEditError')) $('mcpEditError').textContent = '';
    var kind = 'stdio';
    if (s && s.transport) kind = /^https?:\/\//.test(s.transport) ? 'http' : 'stdio';
    setMcpKind(kind);
    setMcpExposure(s && s.exposure ? s.exposure : 'codemode');
    if (name) loadMcpEntry(name);
    showSheetLayer($('mcpEditSheet'), $('mcpEditScrim'));
  }

  // 从 mcp.json 里取回完整条目（列表接口只给摘要），把表单填上。
  function loadMcpEntry(name?) {
    var d: any = {};
    try { d = JSON.parse(bridge.readPiConfig('mcp.json') || '{}'); } catch (e) { d = {}; }
    if (!d.ok) return;
    var root: any = {};
    try { root = JSON.parse(d.content || '{}'); } catch (e) { root = {}; }
    var entry = root && root.mcpServers ? root.mcpServers[name] : null;
    if (!entry) return;
    if (entry.url) {
      setMcpKind('http');
      $('mcpUrl').value = entry.url || '';
      var hs = entry.headers || {};
      $('mcpHeaders').value = Object.keys(hs).map(function (k?) { return k + ': ' + hs[k]; }).join('\n');
    } else {
      setMcpKind('stdio');
      $('mcpCommand').value = entry.command || '';
      $('mcpArgs').value = Array.isArray(entry.args) ? entry.args.join('\n') : '';
    }
    $('mcpDesc').value = entry.description || '';
    if (entry.exposure) setMcpExposure(entry.exposure);
  }

  function closeMcpEditor() {
    hideSheetLayer($('mcpEditSheet'), $('mcpEditScrim'));
  }

  function saveMcpEditor() {
    var name = ($('mcpName').value || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      if ($('mcpEditError')) $('mcpEditError').textContent = '名字只能用字母、数字、_ 和 -';
      return;
    }
    var entry: any = {};
    if (mcpEdit.kind === 'http') {
      var url = ($('mcpUrl').value || '').trim();
      if (!/^https?:\/\//.test(url)) {
        if ($('mcpEditError')) $('mcpEditError').textContent = '请填一个 http(s) 地址';
        return;
      }
      entry.url = url;
      var headers: any = {};
      ($('mcpHeaders').value || '').split('\n').forEach(function (ln?) {
        var c = ln.indexOf(':');
        if (c <= 0) return;
        var k = ln.slice(0, c).trim(), v = ln.slice(c + 1).trim();
        if (k && v) headers[k] = v;
      });
      if (Object.keys(headers).length) entry.headers = headers;
    } else {
      var cmd = ($('mcpCommand').value || '').trim();
      if (!cmd) {
        if ($('mcpEditError')) $('mcpEditError').textContent = '请填要运行的命令';
        return;
      }
      if (/\s/.test(cmd)) {
        // Pi 的 command 是可执行文件本身，参数要放 args；带空格说明用户把它当成了整条命令。
        if ($('mcpEditError')) $('mcpEditError').textContent = '命令只填可执行文件（如 npx），参数写到下面一栏';
        return;
      }
      entry.command = cmd;
      var args = ($('mcpArgs').value || '').split('\n').map(function (x?) { return x.trim(); }).filter(function (x?) { return x.length > 0; });
      if (args.length) entry.args = args;
    }
    var desc = ($('mcpDesc').value || '').trim();
    if (desc) entry.description = desc;
    if (mcpEdit.exposure && mcpEdit.exposure !== 'codemode') entry.exposure = mcpEdit.exposure;

    var r: any = {};
    try { r = JSON.parse(bridge.mcpSaveServer(name, JSON.stringify(entry)) || '{}'); } catch (e) { r = {}; }
    if (!r.ok) {
      if ($('mcpEditError')) $('mcpEditError').textContent = r.error || '保存失败';
      return;
    }
    closeMcpEditor();
    toast('已保存「' + name + '」，正在检查连接');
    refreshMcpList();
    // 正在跑的会话要重启才会加载新服务器
    markPiRestartNeeded();
  }

  function markPiRestartNeeded() {
    mcpState.restartNeeded = true;
    var old = $('mcpRestartNote');
    if (old) old.remove();
    appendMcpRestartNote();
  }

  function openMcp() {
    closeDrawer();
    closePlus();
    renderMcpList();
    showSheetLayer($('mcpSheet'), $('mcpScrim'));
    refreshMcpList();
  }
  function closeMcp() {
    hideSheetLayer($('mcpSheet'), $('mcpScrim'));
  }
  // ---- OAuth 登录 ----
  var mcpLoginState = { name: '', url: '', done: false };

  function openMcpLogin(name?) {
    mcpLoginState = { name: name, url: '', done: false };
    var r = false;
    try { r = bridge.mcpLoginStart(name); } catch (e) { r = false; }
    if (!r) { toast('无法启动登录进程'); return; }
    addNotice('正在为 MCP 服务器「' + name + '」准备授权…');
    // 授权页在系统浏览器里打开，回到应用后把地址栏那一整条粘回来
    piAsk({
      message: '正在为「' + name + '」准备授权。浏览器打开授权页并同意后，把跳转后地址栏里的整条地址粘到这里。',
      input: true,
      value: '',
      ok: '提交'
    }).then(function (v?) {
      if (v == null || !String(v).trim()) {
        try { bridge.mcpLoginCancel(); } catch (e) {}
        toast('已取消登录');
        return;
      }
      try { bridge.mcpLoginInput(String(v).trim()); } catch (e) {}
    });
  }
  window.piMcpLoginLine = function (name?,  stream?,  text?) {
    if (!text) return;
    var t = String(text).trim();
    var m = /(https?:\/\/[^\s]+)/.exec(t);
    if (m && !mcpLoginState.url) {
      mcpLoginState.url = m[1];
      try { bridge.openUrl(m[1]); } catch (e) {}
      addNotice('已在浏览器打开「' + name + '」的授权页，同意后把跳转地址粘回对话框。');
    }
  };
  window.piMcpLoginDone = function (name?,  code?,  msg?) {
    mcpLoginState.done = true;
    if (code === 0) {
      addNotice('MCP 服务器「' + name + '」登录成功');
      toast('登录成功');
      refreshMcpList();
      markPiRestartNeeded();
    } else if (msg) {
      addNotice('「' + name + '」登录失败：' + msg.slice(0, 200));
      toast('失败');
    }
  };

  function openMcpLog() {
    var t = '';
    try {
      var r = JSON.parse(bridge.mcpLogTail(120) || '{}');
      t = r.ok ? (r.text || '') : (r.error || '');
    } catch (e) { t = ''; }
    $('mcpLogText').textContent = t || '还没有日志。服务器报错时会写在这里（~/.pi/agent/mcp.log）。';
    showSheetLayer($('mcpLogSheet'), $('mcpLogScrim'));
  }

  // ---------------- 技能（SKILL.md）管理 ----------------
  // Pi 启动时只把每个技能的 name/description 放进系统提示，模型觉得相关才读全文。
  // 一份技能 = ~/.pi/agent/skills/<名字>/SKILL.md，frontmatter 写 name、description、
  // disable-model-invocation，后面是正文。保存后要 /reload 才会重新发现——RPC 模式
  // 没有 reload 命令，所以这里用重启 Pi 进程实现。

  var skillState: any = { list: null, id: '', name: '', extras: [] };

  function parseSkillMd(content?) {
    var out = { name: '', description: '', hidden: false, body: '', extras: [] };
    var s = String(content || '').replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
    if (s.indexOf('---') === 0) {
      var nl = s.indexOf('\n');
      var end = s.indexOf('\n---', 3);
      if (nl > 0 && end > 0) {
        var fm = s.slice(nl + 1, end);
        out.body = s.slice(end + 4).replace(/^\n+/, '');
        fm.split('\n').forEach(function (ln?) {
          var c = ln.indexOf(':');
          if (c <= 0) { if (ln.trim()) out.extras.push(ln); return; }
          var k = ln.slice(0, c).trim().toLowerCase();
          var v = ln.slice(c + 1).trim();
          if (v.length > 1 && v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') {
            v = v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
          } else if (v.length > 1 && v.charAt(0) === "'" && v.charAt(v.length - 1) === "'") {
            v = v.slice(1, -1).replace(/''/g, "'");
          }
          if (k === 'name') out.name = v;
          else if (k === 'description') out.description = v;
          else if (k === 'disable-model-invocation') out.hidden = /^(true|yes)$/i.test(v);
          else out.extras.push(ln);
        });
        return out;
      }
    }
    out.body = s;
    return out;
  }

  function skillYamlValue(v?) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    // 统一用双引号，冒号、井号、引号都不会被 YAML 误读
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function buildSkillMd(name?,  desc?,  hidden?,  body?,  extras?) {
    var lines = ['---'];
    lines.push('name: ' + name);
    lines.push('description: ' + skillYamlValue(desc));
    if (hidden) lines.push('disable-model-invocation: true');
    (extras || []).forEach(function (ln?) { lines.push(ln); });
    lines.push('---');
    lines.push('');
    lines.push(String(body || '').replace(/\r\n/g, '\n').replace(/\s+$/, ''));
    lines.push('');
    return lines.join('\n');
  }

  function loadSkillList() {
    var arr: any[] = [];
    try { arr = JSON.parse(bridge.listPiSkills() || '[]'); } catch (e) { arr = []; }
    skillState.list = Array.isArray(arr) ? arr : [];
    slashCache.at = 0;
  }

  function renderSkillList() {
    var box = $('skillBody');
    if (!box) return;
    box.innerHTML = '';
    var arr = skillState.list || [];
    if (!arr.length) {
      var e = document.createElement('div');
      e.className = 'mcp-empty';
      e.innerHTML = '<b>还没有技能</b><span>技能是一份带说明的 SKILL.md：Pi 启动时只把名字和描述交给模型，真用到了才读全文，所以写多长都不占上下文。模型会在合适的时候自己读它，也可以随时用 /skill:名字 强制调用。</span>';
      box.appendChild(e);
      if (skillState.reloadNeeded) appendSkillReloadNote();
      return;
    }
    arr.forEach(function (s?) {
      var card = document.createElement('div');
      card.className = 'mcp-card skill-card';
      var head = document.createElement('div');
      head.className = 'mcp-card-head';
      var dot = document.createElement('span');
      dot.className = 'mcp-dot ' + (s.hidden ? 'warn' : 'ok');
      var nm = document.createElement('b');
      nm.textContent = s.name || s.id;
      head.appendChild(dot);
      head.appendChild(nm);
      var st = document.createElement('span');
      st.className = 'mcp-state' + (s.hidden ? ' warn' : '');
      st.textContent = s.hidden ? '仅手动调用' : '模型可选';
      head.appendChild(st);
      card.appendChild(head);

      var sub = document.createElement('div');
      sub.className = 'mcp-card-sub';
      sub.textContent = '~/.pi/agent/skills/' + s.id + ' · ' + (Number(s.files) || 1) + ' 个文件';
      card.appendChild(sub);

      var desc = document.createElement('div');
      desc.className = 'skill-desc';
      desc.textContent = s.description || '（没有描述：Pi 不会加载没有描述的技能）';
      card.appendChild(desc);

      var acts = document.createElement('div');
      acts.className = 'mcp-card-acts';
      var bCall = document.createElement('button');
      bCall.className = 'set-btn';
      bCall.textContent = '调用';
      bCall.addEventListener('click', function () { invokeSkill(s.name || s.id); });
      var bEdit = document.createElement('button');
      bEdit.className = 'set-btn';
      bEdit.textContent = '编辑';
      bEdit.addEventListener('click', function () { openSkillEditor(s.id); });
      var bDel = document.createElement('button');
      bDel.className = 'set-btn';
      bDel.textContent = '删除';
      bDel.addEventListener('click', function () { deleteSkill(s); });
      acts.appendChild(bCall); acts.appendChild(bEdit); acts.appendChild(bDel);
      card.appendChild(acts);
      box.appendChild(card);
    });
    if (skillState.reloadNeeded) appendSkillReloadNote();
  }

  function appendSkillReloadNote() {
    if (!$('skillBody') || $('skillReloadNote')) return;
    var note = document.createElement('div');
    note.id = 'skillReloadNote';
    note.className = 'mcp-note mcp-restart';
    note.innerHTML = '技能改动要重新加载 Pi 才生效。<button class="link-btn" id="skillReloadBtn">现在重载</button>';
    $('skillBody').insertBefore(note, $('skillBody').firstChild);
    var b = $('skillReloadBtn');
    if (b) b.addEventListener('click', function () { closeSkills(); reloadPiRuntime(); });
  }

  function markSkillReloadNeeded() {
    skillState.reloadNeeded = true;
    var old = $('skillReloadNote');
    if (old) old.remove();
    appendSkillReloadNote();
  }

  function reloadPiRuntime() {
    skillState.reloadNeeded = false;
    mcpState.restartNeeded = false;
    restartRpc();
    toast('正在重启 Pi 以重载技能、扩展和设置…');
  }

  function openSkills() {
    closeDrawer();
    closePlus();
    loadSkillList();
    renderSkillList();
    showSheetLayer($('skillSheet'), $('skillScrim'));
  }
  function closeSkills() {
    hideSheetLayer($('skillSheet'), $('skillScrim'));
  }
  function closeSkillEditor() {
    hideSheetLayer($('skillEditSheet'), $('skillEditScrim'));
  }

  function openSkillEditor(id?) {
    skillState.id = id || '';
    skillState.name = '';
    skillState.extras = [];
    var title = $('skillEditTitle');
    if (id) {
      var r: any = {};
      try { r = JSON.parse(bridge.readPiSkill(id) || '{}'); } catch (e) { r = {}; }
      if (!r.ok) { toast(r.error || '读取失败'); return; }
      var p = parseSkillMd(r.content || '');
      $('skillId').value = id;
      $('skillId').disabled = true;
      skillState.name = p.name || id;
      $('skillDesc').value = p.description || '';
      $('skillBodyText').value = p.body || '';
      setSwitch($('skillHidden'), !!p.hidden);
      skillState.extras = p.extras || [];
      if (title) title.textContent = '编辑技能';
    } else {
      $('skillId').value = '';
      $('skillId').disabled = false;
      $('skillDesc').value = '';
      $('skillBodyText').value = '# 新技能\n\n写清楚步骤、命令和注意事项。技能目录里的脚本用相对路径引用。\n';
      setSwitch($('skillHidden'), false);
      if (title) title.textContent = '新建技能';
    }
    if ($('skillEditError')) $('skillEditError').textContent = '';
    showSheetLayer($('skillEditSheet'), $('skillEditScrim'));
    setTimeout(function () {
      try { (id ? $('skillDesc') : $('skillId')).focus(); } catch (e) {}
    }, 60);
  }

  function saveSkill() {
    var id = String($('skillId').value || '').trim().toLowerCase();
    var err = $('skillEditError');
    if (!/^[a-z0-9-]{1,40}$/.test(id) || id.charAt(0) === '-' || id.charAt(id.length - 1) === '-' || id.indexOf('--') >= 0) {
      if (err) err.textContent = '名字只能用小写字母、数字和 -，不能以 - 开头/结尾，也不能连续两个 -';
      return;
    }
    var desc = String($('skillDesc').value || '').trim();
    if (!desc) {
      if (err) err.textContent = '描述不能为空：模型就是靠这句话决定要不要用这个技能';
      return;
    }
    if (desc.length > 1024) {
      if (err) err.textContent = '描述太长了（' + desc.length + ' 字），上限 1024 字';
      return;
    }
    var hidden = switchOn($('skillHidden'));
    // 编辑已有技能时保留它原本 frontmatter 里的 name（可能和目录名不同）
    var nm = (skillState.id === id && skillState.name) ? skillState.name : id;
    var content = buildSkillMd(nm, desc, hidden, $('skillBodyText').value, skillState.extras);
    var r: any = {};
    try { r = JSON.parse(bridge.writePiSkill(id, content) || '{}'); } catch (e) { r = {}; }
    if (!r.ok) {
      if (err) err.textContent = r.error || '保存失败';
      return;
    }
    closeSkillEditor();
    loadSkillList();
    renderSkillList();
    markSkillReloadNeeded();
    toast('已保存技能「' + id + '」');
  }

  function deleteSkill(s?) {
    var label = (s && (s.name || s.id)) || '';
    piConfirm('删除技能「' + label + '」？整个目录 ~/.pi/agent/skills/' + s.id + '（包括里面的脚本和参考文件）都会被删掉。', '删除', true).then(function (ok?) {
      if (!ok) return;
      var r: any = {};
      try { r = JSON.parse(bridge.deletePiSkill(s.id) || '{}'); } catch (e) { r = {}; }
      if (!r.ok) { toast(r.error || '删除失败'); return; }
      loadSkillList();
      renderSkillList();
      markSkillReloadNeeded();
      toast('已删除技能「' + label + '」');
    });
  }

  function invokeSkill(name?) {
    closeSkills();
    input.value = '/skill:' + name + ' ';
    autoGrow();
    updateSendBtn();
    try { input.focus(); } catch (e) {}
  }

  function openLineage() {
    closeDrawer();
    var box = $('lineageList');
    box.innerHTML = '';
    var arr: any[] = [];
    try { arr = JSON.parse(listSessionsCached(false)); } catch (e) { arr = []; }
    var total = arr.length;
    if (!total) {
      var e = document.createElement('div');
      e.className = 'lineage-empty';
      e.innerHTML = '<b>还没有足迹</b><span>发一条消息、完成一次对话后，这里会按天排好，点一下就能接着聊。</span>';
      box.appendChild(e);
    } else {
      var groups: any[] = [];
      var byKey: any = {};
      arr.forEach(function (it?) {
        var dt = new Date(it.time || 0);
        var key = dt.getFullYear() + '-' + dt.getMonth() + '-' + dt.getDate();
        if (!byKey[key]) { byKey[key] = { key: key, dt: dt, items: [] }; groups.push(byKey[key]); }
        byKey[key].items.push(it);
      });
      var summary = document.createElement('div');
      summary.className = 'lineage-summary';
      summary.innerHTML = '<span>' + total + ' 段对话</span><span>' + groups.length + ' 天</span><span>点一条继续</span>';
      box.appendChild(summary);
      groups.forEach(function (g?) {
        var h = document.createElement('div');
        h.className = 'lineage-day';
        var label = dayLabel(g.dt);
        var week = ['周日','周一','周二','周三','周四','周五','周六'][g.dt.getDay()];
        h.innerHTML = '<b>' + label + '</b><span>' + week + ' · ' + (g.dt.getMonth() + 1) + '月' + g.dt.getDate() + '日</span><span class="lineage-count">' + g.items.length + '</span>';
        box.appendChild(h);
        g.items.forEach(function (it?) {
          var b = document.createElement('button');
          b.className = 'lineage-item' + (it.path === S.sessionFile ? ' on' : '');
          var dot = document.createElement('span'); dot.className = 'lineage-dot';
          var main = document.createElement('span'); main.className = 'lineage-main';
          var n = document.createElement('span'); n.className = 'lineage-name'; n.textContent = it.name || '未命名会话';
          var sub = document.createElement('span'); sub.className = 'lineage-sub';
          try {
            var d2 = new Date(it.time);
            sub.textContent = d2.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (it.size ? ' · ' + fmtBytes(it.size) : '');
          } catch (e2) { sub.textContent = ''; }
          main.appendChild(n); main.appendChild(sub);
          b.appendChild(dot); b.appendChild(main);
          if (it.path === S.sessionFile) {
            var cur = document.createElement('span'); cur.className = 'lineage-cur'; cur.textContent = '当前';
            b.appendChild(cur);
          }
          b.addEventListener('click', function () { closeLineage(); switchSession(it.path); });
          box.appendChild(b);
        });
      });
    }
    showSheetLayer($('lineageSheet'), $('lineageScrim'));
  }
  function fmtBytes(n?) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  function dayLabel(dt?) {
    var today = new Date(); today.setHours(0,0,0,0);
    var t = new Date(dt); t.setHours(0,0,0,0);
    var diff = Math.round((today.getTime() - t.getTime()) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff === 2) return '前天';
    if (dt.getFullYear() === new Date().getFullYear()) return (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
    return dt.getFullYear() + ' 年 ' + (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
  }
  function closeLineage() {
    hideSheetLayer($('lineageSheet'), $('lineageScrim'));
  }

  function openFork() {
    closePlus();
    closeDrawer();
    var list = $('forkList');
    list.innerHTML = '<div class="fork-empty">读取历史消息…</div>';
    showSheetLayer($('forkSheet'), $('forkScrim'));
    sendCmd('get_fork_messages', {}, function (r?) {
      list.innerHTML = '';
      var msgs = (r.success && r.data && r.data.messages) || [];
      if (!msgs.length) {
        list.innerHTML = '<div class="fork-empty">还没有可编辑的用户消息。先发一条试试。</div>';
        return;
      }
      msgs.slice().reverse().forEach(function (m?) {
        var b = document.createElement('button');
        b.className = 'fork-item';
        var txt = document.createElement('span');
        txt.className = 'fork-text';
        txt.textContent = m.text || '（空消息）';
        var meta = document.createElement('span');
        meta.className = 'fork-meta';
        meta.textContent = '从这条之前分叉';
        b.appendChild(txt); b.appendChild(meta);
        b.addEventListener('click', function () { chooseFork(m); });
        list.appendChild(b);
      });
    });
  }
  function closeFork() {
    hideSheetLayer($('forkSheet'), $('forkScrim'));
  }
  function chooseFork(m?) {
    closeFork();
    sendCmd('fork', { entryId: m.entryId }, function (r?) {
      if (!r.success) { toast(r.error || '分叉失败'); return; }
      if (r.data && r.data.cancelled) { toast('分叉被取消'); return; }
      var text = (r.data && r.data.text) || m.text || '';
      S.streaming = false;
      S.current = null;
      S.turnEpoch = (S.turnEpoch || 0) + 1;
      setSendStop(false);
      setStatus('live', '就绪');
      chat.innerHTML = '';
      input.value = text;
      autoGrow();
      updateSendBtn();
      sendCmd('get_messages');
      sendCmd('get_state');
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 120);
      toast('已分叉到新会话，原文已填入输入框');
    });
  }

  // 用量是底栏 tab 页：关掉它时底栏选中态也要回到对话，
  // 否则页面是对话、底栏还亮着「用量」。keepDock=true 只隐藏页面不切 tab。
  function closeUsage(keepDock?) {
    var page = $('usagePage');
    if (page) page.classList.add('hidden');
    if (!keepDock) setDock('chat', true);
  }
  function renderUsage(d?) {
    var box = $('usageBody');
    if (!box) return;
    d = d || {};
    var cu = d.contextUsage || {};
    var tk = d.tokens || {};
    var ctxTokens = Math.round(Number(cu.tokens) || 0);
    var ctxWindow = Number(cu.contextWindow) || 0;
    var pct = Math.max(0, Math.min(100, Number(cu.percent) || (ctxWindow ? ctxTokens / ctxWindow * 100 : 0)));
    var input = Number(tk.input) || 0;
    var output = Number(tk.output) || 0;
    var cacheRead = Number(tk.cacheRead) || 0;
    var cacheWrite = Number(tk.cacheWrite) || 0;
    var total = input + output + cacheRead + cacheWrite;
    var model = S.model ? (S.model.name || S.model.id) : '未选择模型';
    var provider = S.model && S.model.provider ? S.model.provider : '—';

    box.innerHTML = '';
    var hero = document.createElement('div');
    hero.className = 'usage-hero';
    var ring = document.createElement('div');
    ring.className = 'usage-ring';
    ring.style.setProperty('--pct', pct.toFixed(1));
    var ringInner = document.createElement('div');
    ringInner.className = 'usage-ring-inner';
    var pctEl = document.createElement('b');
    pctEl.textContent = Math.round(pct) + '%';
    var pctLabel = document.createElement('span');
    pctLabel.textContent = '上下文';
    ringInner.appendChild(pctEl); ringInner.appendChild(pctLabel);
    ring.appendChild(ringInner);
    var heroMeta = document.createElement('div');
    heroMeta.className = 'usage-hero-meta';
    var line1 = document.createElement('b'); line1.textContent = model;
    var line2 = document.createElement('span');
    line2.textContent = provider + ' · ' + (ctxWindow ? (fmtK(ctxTokens) + ' / ' + fmtK(ctxWindow) + ' tokens') : '上下文未知');
    var line3 = document.createElement('span');
    line3.className = 'usage-cost';
    line3.textContent = '$' + Number(d.cost || 0).toFixed(4);
    heroMeta.appendChild(line1); heroMeta.appendChild(line2); heroMeta.appendChild(line3);
    hero.appendChild(ring); hero.appendChild(heroMeta);
    box.appendChild(hero);

    var grid = document.createElement('div');
    grid.className = 'usage-grid';
    var cacheHit = (input + cacheRead) > 0 ? Math.round(cacheRead / (input + cacheRead) * 100) : 0;
    [['输入', fmtK(input)], ['输出', fmtK(output)], ['缓存读', fmtK(cacheRead)], ['缓存写', fmtK(cacheWrite)], ['缓存命中', cacheHit + '%']].forEach(function (pair?) {
      var cell = document.createElement('div');
      cell.className = 'usage-cell';
      var label = document.createElement('span'); label.textContent = pair[0];
      var val = document.createElement('b'); val.textContent = pair[1];
      cell.appendChild(label); cell.appendChild(val);
      grid.appendChild(cell);
    });
    box.appendChild(grid);

    var exp = document.createElement('button');
    exp.className = 'usage-export';
    exp.textContent = '复制 CSV';
    exp.addEventListener('click', function () {
      var lines = ['field,value', 'model,' + model, 'provider,' + provider,
        'input,' + input, 'output,' + output, 'cacheRead,' + cacheRead,
        'cacheWrite,' + cacheWrite, 'cost,' + Number(d.cost || 0)];
      try { if (bridge && bridge.copyText) bridge.copyText(lines.join('\n')); toast('用量 CSV 已复制'); }
      catch (e) { toast('复制失败'); }
    });
    box.appendChild(exp);

    var hist = document.createElement('div');
    hist.id = 'usageHistoryCard';
    hist.className = 'usage-history';
    box.appendChild(hist);
    paintUsageHistory();

    var bars = document.createElement('div');
    bars.className = 'usage-bars';
    [['输入', input, 'bar-in'], ['输出', output, 'bar-out'], ['缓存读', cacheRead, 'bar-cache'], ['缓存写', cacheWrite, 'bar-write']].forEach(function (row?,  idx?) {
      var wrap = document.createElement('div');
      wrap.className = 'usage-bar-row';
      var head = document.createElement('div'); head.className = 'usage-bar-head';
      var name = document.createElement('span'); name.textContent = String(row[0]);
      var num = document.createElement('span'); num.textContent = String(fmtK(Number(row[1]) || 0));
      head.appendChild(name); head.appendChild(num);
      var track = document.createElement('div'); track.className = 'usage-bar-track';
      var fill = document.createElement('i'); fill.className = 'usage-bar-fill ' + row[2];
      var pct = total > 0 ? Math.max(2, Number(row[1]) / total * 100) / 100 : 0;
      fill.style.transform = 'scaleX(' + pct + ')';
      track.appendChild(fill);
      wrap.appendChild(head); wrap.appendChild(track);
      bars.appendChild(wrap);
      if (!curveReduced() && fill.animate) {
        fill.animate([
          { transform: 'scaleX(0)' },
          { transform: 'scaleX(' + pct + ')' }
        ], { duration: 520, delay: 60 + idx * 55, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
      }
    });
    box.appendChild(bars);

    var foot = document.createElement('div');
    foot.className = 'usage-foot';
    foot.textContent = '会话 · ' + (S.sessionFile ? S.sessionFile.split('/').pop() : '尚未保存') + ' · 合计 ' + fmtK(total) + ' tokens';
    box.appendChild(foot);
  }
  function fmtTokensCN(n?) {
    n = Number(n) || 0;
    // 非中文界面用 k/M/B：万/亿在外文里就是残留中文。
    var code = 'zh-CN';
    try { code = uiLangCode(); } catch (e) {}
    if (code !== 'zh-CN' && code !== 'zh-TW' && code !== 'ja') {
      if (n >= 1000000000) return (n / 1000000000).toFixed(n >= 10000000000 ? 0 : 1).replace(/\.0$/, '') + 'B';
      if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 0 : 1).replace(/\.0$/, '') + 'M';
      if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
      return String(Math.round(n));
    }
    var wanUnit = code === 'ja' ? '万' : (code === 'zh-TW' ? '萬' : '万');
    var yiUnit = code === 'zh-TW' ? '億' : '亿';
    if (n >= 100000000) {
      var yi = n / 100000000;
      return (yi >= 10 ? yi.toFixed(0) : yi.toFixed(2).replace(/\.?0+$/, '')) + yiUnit;
    }
    if (n >= 10000) {
      var wan = n / 10000;
      return (wan >= 100 ? wan.toFixed(0) : wan.toFixed(1).replace(/\.0$/, '')) + wanUnit;
    }
    return String(Math.round(n));
  }
  function fmtK(n?) { return fmtTokensCN(n); }

  function exportUsageCsv() {
    var h = S.usageHistory;
    if (!h || !h.ok) { toast('还没有可导出的用量数据'); return; }
    var lines = ['日期,输入,输出,缓存读,缓存写,合计'];
    (h.daily || []).forEach(function (x?) {
      lines.push([x.day, x.input || 0, x.output || 0, x.cacheRead || 0, x.cacheWrite || 0, x.tokens || 0].join(','));
    });
    lines.push('');
    lines.push('模型,输入,输出,缓存读,缓存写,合计');
    (h.byModel || []).forEach(function (x?) {
      var total = (Number(x.input) || 0) + (Number(x.output) || 0) + (Number(x.cacheRead) || 0) + (Number(x.cacheWrite) || 0);
      lines.push([String(x.key || '').replace(/,/g, ' '), x.input || 0, x.output || 0, x.cacheRead || 0, x.cacheWrite || 0, total].join(','));
    });
    var csv = '\ufeff' + lines.join('\n');
    try {
      // 这里原本兜底调 copyText()，但全仓从来没有定义过它（桥上的名字是
      // bridge.copyText）。shareText 抛异常时兜底分支会 ReferenceError，
      // 用户看到的是「导出失败：copyText is not defined」。改为走真实存在的桥。
      if (bridge && bridge.shareText) {
        bridge.shareText(csv);
        toast('用量 CSV 已交给分享面板');
      } else if (bridge && bridge.copyText) {
        bridge.copyText(csv);
        toast('用量 CSV 已复制到剪贴板');
      } else {
        toast('导出失败：分享与剪贴板接口都不可用');
      }
    } catch (e) { toast('导出失败：' + (e.message || e)); }
  }

  var usageHistoryDays = 14;
  window.piUsageHistoryShared = function () { return S.usageHistory; };
  window.piUsageHistoryResult = function (days?,  d?) {
    if (Number(days) !== usageHistoryDays) return;
    S.usageHistory = d && typeof d === 'object' ? d : null;
    paintUsageHistory();
    try { if (window.piRefreshQuota) window.piRefreshQuota(); } catch (e) {}
  };
  function loadUsageHistory() {
    if (!bridge) return;
    var host = $('usageHistoryCard');
    if (host) host.textContent = '正在统计历史用量…';
    if (typeof bridge.usageHistoryAsync === 'function') {
      usageHistoryDays = 14;
      bridge.usageHistoryAsync(14);
      return;
    }
    setTimeout(function () {
      var d = null;
      try { d = JSON.parse(bridge.usageHistory(14) || '{}'); } catch (e) { d = null; }
      S.usageHistory = d;
      paintUsageHistory();
      try { if (window.piRefreshQuota) window.piRefreshQuota(); } catch (e) {}
    }, 40);
  }
  function paintUsageHistory() {
    var host = $('usageHistoryCard');
    if (!host) return;
    var h = S.usageHistory;
    host.innerHTML = '';
    if (!h || !h.ok || !h.daily) {
      host.textContent = '暂无历史用量';
      return;
    }
    var month = h.month || {};
    var mTok = Number(month.tokens) || 0;
    var mIn = Number(month.input) || 0;
    var mCr = Number(month.cacheRead) || 0;
    var hit = (mIn + mCr) > 0 ? Math.round(mCr / (mIn + mCr) * 100) : 0;
    var head = document.createElement('div');
    head.className = 'uh-month';
    var hb = document.createElement('b');
    hb.textContent = fmtTokensCN(mTok);
    var hs = document.createElement('span');
    hs.textContent = '本月 tokens · 缓存命中 ' + hit + '%';
    head.appendChild(hb); head.appendChild(hs);
    host.appendChild(head);

    var chartTitle = document.createElement('div');
    chartTitle.className = 'uh-title';
    chartTitle.textContent = '最近 14 天';
    host.appendChild(chartTitle);
    var chart = document.createElement('div');
    chart.className = 'uh-chart';
    var max = 1;
    (h.daily || []).forEach(function (x?) { max = Math.max(max, Number(x.tokens) || 0); });
    (h.daily || []).forEach(function (x?) {
      var col = document.createElement('div');
      col.className = 'uh-col' + (!Number(x.tokens) ? ' zero' : '');
      var bar = document.createElement('i');
      bar.className = 'uh-bar';
      bar.style.height = Math.max(2, Math.round((Number(x.tokens) || 0) / max * 90)) + 'px';
      bar.title = x.day + ' · ' + fmtTokensCN(x.tokens || 0) + ' tokens';
      var lab = document.createElement('span');
      lab.className = 'uh-x';
      lab.textContent = String(x.day || '').slice(5).replace('-', '/');
      col.appendChild(bar); col.appendChild(lab);
      chart.appendChild(col);
    });
    host.appendChild(chart);

    var models = h.byModel || [];
    if (models.length) {
      var mt = document.createElement('div');
      mt.className = 'uh-title';
      mt.textContent = '按模型';
      host.appendChild(mt);
      var ml = document.createElement('div');
      ml.className = 'uh-models';
      var mmax = 1;
      models.forEach(function (m?) { mmax = Math.max(mmax, Number(m.tokens) || 0); });
      models.slice(0, 6).forEach(function (m?) {
        var row = document.createElement('div');
        row.className = 'uh-row';
        var nm = document.createElement('span');
        nm.className = 'uh-name';
        nm.textContent = m.key || 'unknown';
        var track = document.createElement('span');
        track.className = 'uh-track';
        var fill = document.createElement('i');
        fill.className = 'uh-fill';
        fill.style.width = Math.max(2, Math.round((Number(m.tokens) || 0) / mmax * 100)) + '%';
        track.appendChild(fill);
        var num = document.createElement('span');
        num.className = 'uh-num';
        num.textContent = fmtTokensCN(m.tokens || 0);
        row.appendChild(nm); row.appendChild(track); row.appendChild(num);
        ml.appendChild(row);
      });
      host.appendChild(ml);
    }
    var tops = h.topSessions || [];
    if (tops.length) {
      var tt = document.createElement('div');
      tt.className = 'uh-title';
      tt.textContent = '最费的会话';
      host.appendChild(tt);
      var tl = document.createElement('div');
      tl.className = 'uh-top';
      tops.slice(0, 5).forEach(function (s?,  i?) {
        var row = document.createElement('div');
        row.className = 'uh-top-row';
        var n = document.createElement('span');
        n.className = 'uh-rank';
        n.textContent = String(i + 1);
        var name = document.createElement('span');
        name.className = 'uh-top-name';
        name.textContent = s.name || s.path || '';
        var num = document.createElement('span');
        num.className = 'uh-num';
        num.textContent = fmtTokensCN(s.tokens || 0);
        row.appendChild(n); row.appendChild(name); row.appendChild(num);
        tl.appendChild(row);
      });
      host.appendChild(tl);
    }
    var note = document.createElement('div');
    note.className = 'uh-note';
    note.textContent = (h.truncated ? '数据较多，只统计了部分会话。' : '') +
      '扫描 ' + (h.files || 0) + ' 个会话文件';
    host.appendChild(note);
  }

  var usageReqSeq = 0;
  function loadUsage() {
    var seq = ++usageReqSeq;
    sendCmd('get_session_stats', {}, function (r?) {
      if (seq !== usageReqSeq) return;
      if (r.success) renderUsage(r.data || {});
      else toast('读取统计失败：' + (r.error || ''));
    });
  }
  function openUsage() {
    closeDrawer();
    openUsageFullScreen();
  }

  // 用量页现在是全屏 Tab 页面：打开/切换时关闭其他浮层，把底栏选中态同步到用量。
  function openUsageFullScreen() {
    closeDrawer();
    closeProjectSheet(true);
    closeBookmarks(true);
    closeSettings(true);
    // settings 页关闭后底栏会自动回 chat，这里要再切回 usage，否则底栏和页面不同步。
    setDock('usage', true);
    var page = $('usagePage');
    if (!page) return;
    var wasHidden = page.classList.contains('hidden');
    page.classList.remove('hidden');
    // 不要先 renderUsage({}) 清空再等回包：先清后填会让整个页面闪一下（特别是从设置页
    // 点进来时还会多一次底栏回弹）。保留上一次内容，回包到了再整体替换。
    if (wasHidden && !$('usageBody').children.length) {
      var load = $('usageBody');
      var ph = document.createElement('div');
      ph.className = 'usage-loading';
      ph.textContent = '正在读取用量…';
      load.appendChild(ph);
    }
    loadUsage();
    loadUsageHistory();
    try { if (window.piRefreshQuota) window.piRefreshQuota(); } catch (e) {}
  }

  function jumpToBookmark(text?) {
    var needle = String(text || '').trim().slice(0, 80);
    if (!needle) return;
    var msgs = Array.prototype.slice.call(document.querySelectorAll('.msg'));
    var hit = msgs.filter(function (el?) { return (el.textContent || '').indexOf(needle) >= 0; })[0];
    if (!hit) { toast('在当前会话里找不到这条消息'); return; }
    try { hit.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { hit.scrollIntoView(); }
    hit.classList.add('flash');
    setTimeout(function () { hit.classList.remove('flash'); }, 1600);
  }

  function closeBookmarks(keepDock?) {
    hideSheetLayer($('bookmarkSheet'), $('bookmarkScrim'));
    document.body.classList.remove('tab-bookmarks');
    if (!keepDock) setDock('chat');
  }
  function renderBookmarks() {
    var box = $('bookmarkList');
    if (!box) return;
    box.innerHTML = '';
    var arr = getBookmarks();
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'bookmark-empty';
      empty.innerHTML = icon('bookmark');
      var emptyHint = document.createElement('span');
      emptyHint.textContent = '还没有收藏。在消息下面点收藏图标，把有用的回答存起来。';
      empty.appendChild(emptyHint);
      box.appendChild(empty);
      return;
    }
    arr.slice().reverse().forEach(function (b?) {
      var el = document.createElement('div');
      el.className = 'bookmark-item';
      var text = document.createElement('div');
      text.className = 'bookmark-text';
      text.textContent = (b.text || '').slice(0, 220);
      text.title = '跳到这条消息';
      text.addEventListener('click', function () {
        if (b.session && b.session !== S.sessionFile) {
          switchSession(b.session, function () { jumpToBookmark(b.text); });
        } else {
          jumpToBookmark(b.text);
        }
      });
      var meta = document.createElement('div');
      meta.className = 'bookmark-meta ' + (b.role || '');
      try { meta.textContent = (b.role === 'user' ? '你' : 'Pi') + ' · ' + new Date(b.time || 0).toLocaleString(); } catch (e) { meta.textContent = b.role || ''; }
      var acts = document.createElement('div');
      acts.className = 'bookmark-acts';
      var cp = document.createElement('button'); cp.className = 'set-btn'; cp.textContent = '复制';
      cp.addEventListener('click', function () { try { bridge.copyText(b.text || ''); toast('已复制'); } catch (e) {} });
      var del = document.createElement('button'); del.className = 'set-btn'; del.textContent = '移出收藏';
      del.addEventListener('click', function () {
        var r: any = {};
        try { r = JSON.parse(bridge.deleteBookmark(b.id) || '{}'); } catch (e) {}
        if (r.ok) { invalidateBookmarks(); renderBookmarks(); } else toast(r.error || '删除失败');
      });
      acts.appendChild(cp); acts.appendChild(del);
      el.appendChild(text); el.appendChild(meta); el.appendChild(acts);
      box.appendChild(el);
    });
  }
  function openBookmarks() {
    closeDrawer();
    closeProjectSheet(true);
    closeSettings(true);
    closeUsage(true);
    invalidateBookmarks();
    renderBookmarks();
    document.body.classList.add('tab-bookmarks');
    // Bookmarks is a dock tab page: no scrim, but clear any pending close.
    resetSheetEl($('bookmarkScrim'));
    if ($('bookmarkScrim')) $('bookmarkScrim').classList.add('hidden');
    showSheetLayer($('bookmarkSheet'), null);
    setDock('bookmarks', true);
  }

  var CONFIG_NAME = 'mcp.json';
  // 从设置页进编辑器时记住来处：关掉编辑器要回到设置页，而不是被甩回主界面。
  var CONFIG_RETURN = null;
  function openConfigEditor(name?,  title?,  hint?,  from?) {
    CONFIG_NAME = name || 'mcp.json';
    CONFIG_RETURN = from || null;
    $('configTitle').textContent = title || 'Pi 配置';
    $('configHint').textContent = hint || '';
    var d: any = {};
    try { d = JSON.parse(bridge.readPiConfig(CONFIG_NAME) || '{}'); } catch (e) { d = { ok: false, error: e.message }; }
    // 读失败也要把编辑器打开（空内容 + 错误提示）：调用方已经关了设置页，
    // 这里直接 return 会让用户「点开就退回主界面」，正是实机报的 bug。
    $('configText').value = (d && d.content) || '';
    if (!d || !d.ok) toast((d && d.error) || '读取失败，可先编辑再保存');
    closePlus();
    showSheetLayer($('configSheet'), $('configScrim'));
  }
  function closeConfigEditor() {
    hideSheetLayer($('configSheet'), $('configScrim'));
    var back = CONFIG_RETURN;
    CONFIG_RETURN = null;
    if (back === 'settings') {
      // 回到设置页原来的子页（提示词与记忆），不是设置首页。
      setTimeout(function () { try { openSettings('prompt'); } catch (e) {} }, 60);
    }
  }
  function saveConfigEditor() {
    var body = $('configText').value;
    if (/\.json$/i.test(CONFIG_NAME)) {
      try { JSON.parse(body); } catch (e) {
        toast('JSON 格式错误：' + e.message);
        return;
      }
    }
    var r: any = {};
    try { r = JSON.parse(bridge.savePiConfig(CONFIG_NAME, body) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    closeConfigEditor();
    toast('已保存，重启 Pi 后生效');
    restartRpc();
  }

  function openProjects() {
    closeDrawer();
    var list = $('projectList');
    list.innerHTML = '';
    var arr: any[] = [];
    try { arr = JSON.parse(bridge.listProjects() || '[]'); } catch (e) { arr = []; }
    var curPath = '';
    try { curPath = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) {}
    var current = arr.filter(function (p?) { return p.current; })[0] || arr[0] || null;

    if (current) {
      var hero = document.createElement('div');
      hero.className = 'project-hero';
      hero.innerHTML = '<span class="project-hero-ico">' + icon('folder') + '</span>' +
        '<span class="project-hero-main"><b></b><small></small></span><span class="project-badge">当前</span>';
      hero.querySelector('b').textContent = current.name || '工作区根目录';
      hero.querySelector('small').textContent = curPath || '';
      list.appendChild(hero);
    }

    var sec = document.createElement('div');
    sec.className = 'project-sec';
    sec.textContent = '切换项目';
    list.appendChild(sec);

    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'project-empty';
      empty.textContent = '工作区里还没有子文件夹。新建一个项目，Pi 和终端就会切到那个目录工作。';
      list.appendChild(empty);
    } else {
      arr.forEach(function (p?) {
        var b = document.createElement('button');
        b.className = 'project-item' + (p.current ? ' on' : '');
        var ico = document.createElement('span');
        ico.className = 'project-ico';
        ico.innerHTML = icon(p.path ? 'projects' : 'folder');
        var main = document.createElement('span');
        main.className = 'project-main';
        var n = document.createElement('b'); n.textContent = p.name || p.path || '项目';
        var sub = document.createElement('small');
        sub.textContent = p.path ? ('工作区 / ' + p.path) : '工作区根目录，所有项目都在这里';
        main.appendChild(n); main.appendChild(sub);
        var mark = document.createElement('span');
        mark.className = p.current ? 'project-check on' : 'project-check';
        mark.textContent = p.current ? '✓' : '›';
        b.appendChild(ico); b.appendChild(main); b.appendChild(mark);
        b.addEventListener('click', function () {
          if (p.current) { closeProjectSheet(); return; }
          var r: any = {};
          try { r = JSON.parse(bridge.selectProject(p.path || '') || '{}'); } catch (e) {}
          if (!r.ok) { toast(r.error || '切换失败'); return; }
          closeProjectSheet();
          toast('已切换到 ' + (p.name || '工作区根目录'));
          try { var w2 = bridge.workspacePath ? bridge.workspacePath() : ''; $('workspacePath').textContent = shortPath(w2); $('workspacePath').title = w2; } catch (e2) {}
          try { $('subtitle').textContent = (p.name || 'workspace'); } catch (e2) {}
          restartRpc();
        });
        list.appendChild(b);
      });
    }

    var add = document.createElement('button');
    add.className = 'project-new';
    add.innerHTML = icon('plus') + '<span>新建项目</span><small>在工作区里建一个独立文件夹</small>';
    add.addEventListener('click', function () {
      piPrompt('项目名称', '').then(function (v?) {
        if (v == null) return;
        v = (v || '').trim();
        if (!v) { toast('名称不能为空'); return; }
        if (/[/\\]/.test(v) || v === '.' || v === '..' || v.charAt(0) === '.') { toast('名称不能包含斜杠，也不能以点开头'); return; }
        var r: any = {};
        try { r = JSON.parse(bridge.selectProject(v) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        closeProjectSheet();
        toast('已创建并切换到 ' + v);
        try { $('subtitle').textContent = v; } catch (e2) {}
        restartRpc();
      });
    });
    list.appendChild(add);
    closeBookmarks(true);
    closeSettings(true);
    closeUsage(true);
    document.body.classList.add('tab-projects');
    // Projects is a dock tab page: no scrim, but clear any pending close.
    resetSheetEl($('projectScrim'));
    if ($('projectScrim')) $('projectScrim').classList.add('hidden');
    showSheetLayer($('projectSheet'), null);
    // 项目不再是底栏标签，打开项目页时不改变底栏选中态
  }
  function closeProjectSheet(keepDock?) {
    hideSheetLayer($('projectSheet'), $('projectScrim'));
    document.body.classList.remove('tab-projects');
    if (!keepDock) { closeUsage(true); setDock('chat'); }
  }
  function openPlus() {
    closeDrawer();
    var v = $('plusModelVal');
    if (v) v.textContent = S.model ? (S.model.name || S.model.id) : '';
    var ac = $('plusArtifactCount');
    if (ac) {
      var an = 0;
      try { an = deliverableArtifacts(JSON.parse(localStorage.getItem(artifactKey()) || '[]') || []).length; } catch (e) { an = 0; }
      if (!an && S.pendingArtifacts) an = S.pendingArtifacts.length;
      ac.textContent = an ? an + ' 个' : '';
    }
    renderThinking();
    loadThinkingLevels();
    showSheetLayer($('plusSheet'), $('plusScrim'));
  }
  function closePlus() {
    hideSheetLayer($('plusSheet'), $('plusScrim'));
  }
  function richTextMarkdown(root?) {
    // Keep fenced code blocks instead of flattening them to textContent.
    var clone = root.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('pre'), function (pre?) {
      var code = pre.querySelector('code');
      var lang = '';
      try {
        var m = code && code.className ? String(code.className).match(/language-([\w+-]+)/) : null;
        if (m) lang = m[1];
      } catch (e) {}
      var txt = code ? code.textContent : pre.textContent;
      var node = document.createElement('span');
      node.textContent = '\n```' + lang + '\n' + String(txt || '').replace(/\n$/, '') + '\n```\n';
      pre.parentNode.replaceChild(node, pre);
    });
    return String(clone.textContent || '').trim();
  }
  function conversationMarkdown() {
    var host = slots[activeSlot] && slots[activeSlot].container;
    if (!host) return '';
    var out: any[] = [];
    Array.prototype.forEach.call(host.querySelectorAll('.msg'), function (m?) {
      if (m.classList.contains('user')) {
        var t = m.querySelector('.bubble-text');
        var s = t ? String(t.textContent || '').trim() : '';
        var imgs = m.querySelectorAll('.bubble-img').length;
        if (imgs) s += (s ? '\n\n' : '') + '[附件图片 × ' + imgs + ']';
        if (s) out.push('## 我\n\n' + s);
      } else if (m.classList.contains('bot')) {
        var parts: any[] = [];
        Array.prototype.forEach.call(m.querySelectorAll('.body > .text'), function (x?) {
          var s = richTextMarkdown(x);
          if (s) parts.push(s);
        });
        if (parts.length) {
          var sect = '## Pi\n\n' + parts.join('\n\n');
          if (m._artifacts && m._artifacts.length) {
            sect += '\n\n产出文件：\n' + m._artifacts.map(function (p?) { return '- `' + p + '`'; }).join('\n');
          }
          out.push(sect);
        }
      }
    });
    return out.join('\n\n');
  }
  function copyConversation() {
    var md = conversationMarkdown();
    if (!md) { toast('当前会话没有可复制的文字'); return; }
    try { bridge.copyText(md); toast('全文已复制'); } catch (e) { toast('复制失败'); }
  }
  function shareConversation() {
    var md = conversationMarkdown();
    if (!md) { toast('当前会话没有可分享的文字'); return; }
    if (bridge && bridge.shareText) {
      if (md.length > 180000) toast('内容较长，分享时会截断');
      try { bridge.shareText(md); return; } catch (e) {}
    }
    try { bridge.copyText(md); toast('已复制，可粘贴分享'); } catch (e) { toast('分享失败'); }
  }
var slashCache = { at: 0, prompts: [], skills: [] };
  function slashItems() {
    var items = [
      { cmd: '/compact', desc: '压缩上下文', run: function () { runPlusCommand('/compact'); } },
      { cmd: '/context', desc: '查看上下文占用', run: function () { runPlusCommand('/context'); } },
      { cmd: '/cost', desc: '查看花费', run: function () { runPlusCommand('/cost'); } },
      { cmd: '/usage', desc: '用量统计', run: function () { runPlusCommand('/usage'); } },
      { cmd: '/new', desc: '新建会话', run: function () { newSession(); } },
      { cmd: '/model', desc: '选择模型与思考强度', run: function () { openSheet(); } },
      { cmd: '/settings', desc: '打开设置', run: function () { openSettings(); } },
      { cmd: '/files', desc: '浏览工作区文件', run: function () { openFiles(); } },
      { cmd: '/outline', desc: '当前会话大纲', run: function () { openOutline(); } },
      { cmd: '/notices', desc: '通知中心', run: function () { openNotices(); } },
      { cmd: '/storage', desc: '存储与清理', run: function () { openStorage(); } },
      { cmd: '/skills', desc: '技能管理', run: function () { openSkills(); } },
      { cmd: '/reload', desc: '重载技能、扩展和设置', run: function () { reloadPiRuntime(); } },
      { cmd: '/help', desc: '帮助与手势', run: function () { openHelp(); } }
    ];
    if (Date.now() - slashCache.at > 30000 && bridge && bridge.listPiExtensions) {
      slashCache.at = Date.now();
      try {
        var d = JSON.parse(bridge.listPiExtensions() || '{}');
        slashCache.prompts = Array.isArray(d.prompts) ? d.prompts : [];
      } catch (e) { slashCache.prompts = []; }
      try {
        var sk = JSON.parse((bridge.listPiSkills && bridge.listPiSkills()) || '[]');
        slashCache.skills = Array.isArray(sk) ? sk : [];
      } catch (e2) { slashCache.skills = []; }
    }
    // 这些项没有 run：chooseSlash() 里 `if (item.run)` 不成立，就把 cmd 填进输入框，
    // 让用户接着补参数。类型上要显式允许 run 缺失，否则 items 会被推断成「必须有 run」。
    slashCache.prompts.forEach(function (name?) {
      var cmd = '/' + String(name).replace(/\.md$/i, '');
      items.push({ cmd: cmd, desc: '提示词模板', run: null });
    });
    // /skill:名字 是 Pi 自己的技能命令：选中后只把命令填进输入框，后面还可以跟参数
    (slashCache.skills || []).forEach(function (s?) {
      var nm = s && (s.name || s.id);
      if (!nm) return;
      items.push({ cmd: '/skill:' + nm, desc: s.description ? String(s.description).slice(0, 60) : '技能', run: null });
    });
    return items;
  }
  function hideSlashMenu() {
    var box = $('slashMenu');
    if (box) box.classList.add('hidden');
  }
  // 点输入框和菜单之外的空白处收起斜杠命令列表。
  document.addEventListener('pointerdown', function (e?) {
    var box = $('slashMenu');
    if (!box || box.classList.contains('hidden')) return;
    if (box.contains(e.target as Node) || e.target === input) return;
    hideSlashMenu();
  }, true);
  function chooseSlash(item?,  box?) {
    hideSlashMenu();
    if (!item) return;
    input.value = '';
    autoGrow();
    updateSendBtn();
    if (item.run) { item.run(); return; }
    input.value = item.cmd + ' ';
    autoGrow();
    updateSendBtn();
    try { input.focus(); } catch (e) {}
  }
  function updateSlashMenu() {
    var box = $('slashMenu');
    if (!box || !input) return;
    var v = String(input.value || '');
    if (!v || v.charAt(0) !== '/' || v.indexOf(' ') >= 0) { box.classList.add('hidden'); return; }
    var q = v.toLowerCase();
    var arr = slashItems().filter(function (x?) {
      return x.cmd.toLowerCase().indexOf(q) === 0;
    }).slice(0, 12);
    if (!arr.length) { box.classList.add('hidden'); return; }
    box.innerHTML = '';
    arr.forEach(function (it?) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'slash-item';
      var c = document.createElement('b');
      c.textContent = it.cmd;
      var d = document.createElement('span');
      d.textContent = it.desc;
      b.appendChild(c); b.appendChild(d);
      b.addEventListener('click', function () { chooseSlash(it, box); });
      box.appendChild(b);
    });
    box.classList.remove('hidden');
  }
  // ---- 队列持久化：崩溃/重启不丢排队消息，也不重复补投 ----
  // 每槽位一份 localStorage；发送前标 inFlight，重启后 inFlight → maybe，
  // 由用户决定重发还是丢弃（可能上一进程已经发出去了）。
  function queueStoreKey(slot?) { return 'tau.queue.' + slot; }
  function persistQueue(slot?) {
    try {
      var sc = window.PiSchedCore;
      var q = (slots[slot] && slots[slot].queuedPrompts) || [];
      if (!sc) return;
      if (!q.length) localStorage.removeItem(queueStoreKey(slot));
      else localStorage.setItem(queueStoreKey(slot), sc.serializeQueue(q));
    } catch (e) {}
  }
  function restoreQueues() {
    var sc = window.PiSchedCore;
    if (!sc) return;
    for (var i = 0; i < slots.length; i++) {
      try {
        var raw = localStorage.getItem(queueStoreKey(i));
        if (!raw) continue;
        var items = sc.deserializeQueue(raw);
        if (!items.length) { localStorage.removeItem(queueStoreKey(i)); continue; }
        var maybe = items.filter(function (x?) { return x.state === 'maybe'; });
        var queued = items.filter(function (x?) { return x.state !== 'maybe'; });
        slots[i].queuedPrompts = queued.length ? queued : null;
        if (maybe.length) {
          // 不自动补投：给用户一条可操作的通知，重发与否由人定。
          addNotice('上次退出时有 ' + maybe.length + ' 条排队消息可能已发送。为避免重复，没有自动补投；需要的话请重新输入。');
        }
        if (queued.length) {
          addNotice('已恢复 ' + queued.length + ' 条未发送的排队消息（会话 ' + (i + 1) + '），本轮结束后依次发送。');
        }
        persistQueue(i);
      } catch (e) {}
    }
    try { renderQueuedPrompts(); } catch (e) {}
    try { updateQueueHint(); } catch (e) {}
  }

  function renderQueuedPrompts() {
    var box = $('queuePanel');
    if (!box) return;
    var q = (slots[activeSlot] && slots[activeSlot].queuedPrompts) || [];
    try { persistQueue(activeSlot); } catch (e) {}
    if (!q.length) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.innerHTML = '';
    var head = document.createElement('div');
    head.className = 'queue-panel-head';
    var title = document.createElement('span');
    title.textContent = '待发 ' + q.length + ' 条 · 本轮结束后依次发送';
    var clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'queue-clear';
    clear.textContent = '全部清除';
    clear.addEventListener('click', function () {
      q.length = 0;
      renderQueuedPrompts();
      updateQueueHint();
      toast('已清空排队消息');
    });
    head.appendChild(title); head.appendChild(clear);
    box.appendChild(head);
    q.forEach(function (item?,  idx?) {
      var row = document.createElement('div');
      row.className = 'queue-panel-row';
      var txt = document.createElement('span');
      txt.className = 'queue-panel-text';
      txt.textContent = String(item.text || '图片').replace(/\s+/g, ' ');
      var acts = document.createElement('span');
      acts.className = 'queue-row-acts';
      var now = document.createElement('button');
      now.type = 'button'; now.className = 'queue-now'; now.textContent = '立即发送';
      now.addEventListener('click', function () { sendQueuedNow(idx); });
      var undo = document.createElement('button');
      undo.type = 'button'; undo.className = 'queue-undo'; undo.textContent = '撤销';
      undo.addEventListener('click', function () {
        q.splice(idx, 1);
        renderQueuedPrompts();
        updateQueueHint();
        toast('已撤销这条排队消息');
      });
      acts.appendChild(now); acts.appendChild(undo);
      row.appendChild(txt); row.appendChild(acts);
      box.appendChild(row);
    });
    box.classList.remove('hidden');
  }

  function sendQueuedNow(idx?) {
    var q = (slots[activeSlot] && slots[activeSlot].queuedPrompts) || [];
    if (idx < 0 || idx >= q.length) return;
    var item = q.splice(idx, 1)[0];
    renderQueuedPrompts();
    updateQueueHint();
    var uel = addUser(item.text || '请看这些图片', item.images || []);
    var qtag = document.createElement('span');
    qtag.className = 'queue-tag';
    qtag.textContent = '已立即发送';
    uel.querySelector('.bubble').appendChild(qtag);
    var extra: any = { message: item.text || '请看这些图片', images: item.images || [] };
    if (S.streaming) extra.streamingBehavior = 'steer';
    S.promptWasStreaming = !!S.streaming;
    if (S.streaming && slots[activeSlot]) slots[activeSlot].promptWasStreaming = true;
    sendCmd('prompt', extra, function (r?) {
      if (r && !r.success) {
        q.unshift(item);
        renderQueuedPrompts();
        updateQueueHint();
        setStatus('err', '失败');
        addNotice('立即发送失败：' + (r.error || '未连接'));
      }
    });
    setStatus('busy', S.streaming ? '已插入' : '发送中');
    toast(S.streaming ? '已立即插入当前轮' : '已立即发送');
  }

  function updateQueueHint() {
    var b = $('queueMode');
    if (!b) return;
    // Only the visible slot's state describes what Enter will do; a busy
    // background slot must not make the foreground composer say "insert".
    var a = slots[activeSlot] || {};
    var qn = (a.queuedPrompts || []).length;
    // Only an actually running turn makes insert/queue meaningful; a stale
    // turnOpen or 'busy' label must not leave the control visible at idle.
    var active = !!a.streaming;
    b.classList.toggle('hidden', !active && !qn);
    var mode = currentSendMode();
    Array.prototype.forEach.call(b.querySelectorAll('[data-qm]'), function (btn?) {
      var on = btn.getAttribute('data-qm') === mode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var fu = b.querySelector('[data-qm="followUp"] span');
    if (fu) fu.textContent = qn ? ('排队 ' + qn) : '排队';
  }

  function runPlusCommand(cmd?) {
    closePlus();
    if (cmd === '/config') { openSettings(); return; }
    if (cmd === '/context' || cmd === '/cost' || cmd === '/usage') {
      sendCmd('get_session_stats', {}, function (r?) {
        if (r.success) statsNotice();
        else toast('读取统计失败：' + (r.error || ''));
      });
      return;
    }
    if (cmd === '/compact') {
      addNotice('正在压缩上下文…');
      sendCmd('compact', {}, function (r?) {
        if (!r.success) toast('压缩失败：' + (r.error || ''));
      });
      return;
    }
    if (cmd === '/mcp') {
      openMcp();
      return;
    }
    if (cmd === '/skills') {
      openSkills();
      return;
    }
    if (cmd === '/reload') {
      // Pi 交互模式里的 /reload 能热重载技能/扩展/设置，RPC 模式没有这条命令，
      // 发过去只会被当成普通消息交给模型，所以这里改用重启 Pi 进程实现。
      reloadPiRuntime();
      return;
    }
    if (cmd === '/agents') {
      addNotice('子代理：直接在对话里让 Pi 把任务分派给子代理即可；详细记录在 Pi 会话目录里。');
      return;
    }
    if (cmd === '/new') { newSession(); return; }
    if (cmd === '/model') { openSheet(); return; }
    if (cmd === '/settings') { openSettings(); return; }
    if (cmd === '/files') { openFiles(); return; }
    if (cmd === '/help') { openHelp(); return; }
    if (cmd === '/outline') { openOutline(); return; }
    if (cmd === '/notices') { openNotices(); return; }
    if (cmd === '/storage') { openStorage(); return; }
    sendCmd('prompt', { message: cmd });
  }

  // ---------------- first-run welcome / setup wizard ----------------
  var welcomeStep = 0;
  function welcomeVisible() {
    var el = $('welcome');
    return !!el && !el.classList.contains('hidden');
  }
  function welcomeAuth() {
    try { return !!(bridge && bridge.authConfigured && bridge.authConfigured()); } catch (e) { return false; }
  }
  function welcomeBattery() {
    try { return !!(bridge && bridge.isIgnoringBatteryOptimizations && bridge.isIgnoringBatteryOptimizations()); } catch (e) { return false; }
  }
  function welcomePrimary() {
    if (welcomeStep === 0) { welcomeGo(1); return; }
    if (welcomeStep === 1) {
      if (welcomeAuth()) welcomeGo(2); else openLogin('key');
      return;
    }
    if (welcomeStep === 2) { welcomeGo(3); return; }
    if (welcomeStep === 3) {
      // 必装基础库是 Pi 的运行时依赖：没装齐不许进主界面。
      if (!requiredLibsReady()) {
        welcomeOpenComponents(true);
        return;
      }
      welcomeGo(4);
      return;
    }
    if (!requiredLibsReady()) { welcomeOpenComponents(true); return; }
    closeWelcome(true);
  }
  /** 必装库判据：面板脚本未就绪时轮询等它，不让早到的 undefined 放行。 */
  function requiredLibsReady() {
    try { return typeof window.piRequiredReady === 'function' ? !!window.piRequiredReady() : true; }
    catch (e) { return false; }
  }
  function welcomeOpenComponents(gate?) {
    try { if (window.piOpenComponents) window.piOpenComponents(!!gate); } catch (e) {}
    toast('先把必装基础库装完，再开始使用');
  }
  /** 组件库装完必装库后回调：刷新欢迎页状态，让「继续」按钮变可点。 */
  window.piRequiredLibsDone = function () {
    try { refreshWelcomeStatus(); } catch (e) {}
  };
  function welcomeSecondary() {
    if (welcomeStep === 1) {
      if (welcomeAuth()) openLogin('key'); else welcomeGo(2);
      return;
    }
    if (welcomeStep === 2) {
      var ok = true;
      try { ok = bridge.requestIgnoreBatteryOptimizations(); } catch (e) { ok = false; }
      if (ok === false) toast('无法打开电池设置，请到系统设置里手动允许');
      else toast('已打开电池设置，返回后会自动刷新');
      return;
    }
    if (welcomeStep === 3) { welcomeOpenComponents(true); refreshWelcomeStatus(); return; }
    if (welcomeStep === 4) { refreshWelcomeStatus(); toast('已重新检查配置'); }
  }
  function welcomeGo(step?) {
    welcomeStep = Math.max(0, Math.min(4, step));
    Array.prototype.forEach.call(document.querySelectorAll('#welcome .w-step'), function (el?) {
      el.classList.toggle('on', Number(el.getAttribute('data-step')) === welcomeStep);
    });
    var prog = $('wProgress');
    if (prog) prog.setAttribute('aria-valuenow', String(welcomeStep + 1));
    Array.prototype.forEach.call(document.querySelectorAll('#wProgress i'), function (el?,  i?) {
      el.classList.toggle('on', i <= welcomeStep);
      el.classList.toggle('cur', i === welcomeStep);
    });
    $('wBack').classList.toggle('hidden', welcomeStep === 0);
    // 欢迎页没有「跳过」：必装库没装齐就不该进主界面，一个跳过按钮
    // 等于把闸门作废（用户实测「没装库还是进去了」）。只能一步步走完。
    try { $('wScroll').scrollTop = 0; } catch (e) {}
    renderWelcomeFooter();
  }
  function renderWelcomeFooter() {
    var auth = welcomeAuth();
    var primary = $('wPrimary'), secondary = $('wSecondary');
    if (!primary || !secondary) return;
    secondary.classList.add('hidden');
    if (welcomeStep === 0) {
      primary.textContent = '开始设置';
    } else if (welcomeStep === 1) {
      primary.textContent = auth ? '继续' : '配置接口';
      if (!auth) {
        secondary.textContent = '稍后配置';
        secondary.classList.remove('hidden');
      }
    } else if (welcomeStep === 2) {
      primary.textContent = '继续';
      if (!welcomeBattery()) {
        secondary.textContent = '去设置电池';
        secondary.classList.remove('hidden');
      }
    } else if (welcomeStep === 3) {
      primary.textContent = requiredLibsReady() ? '继续' : '安装必装库';
      secondary.textContent = '重新检查';
      secondary.classList.remove('hidden');
    } else {
      primary.textContent = requiredLibsReady() ? '开始使用' : '先装必装库';
      secondary.textContent = '重新检查';
      secondary.classList.remove('hidden');
    }
  }
  function refreshWelcomeStatus() {
    if (!welcomeVisible()) return;
    var auth = welcomeAuth();
    var bat = welcomeBattery();
    var apiTitle = $('wApiTitle'), apiDesc = $('wApiDesc'), apiDot = $('wApiDot'), apiBtn = $('wApiConfig');
    if (apiTitle) apiTitle.textContent = auth ? '已配置' : '尚未配置';
    if (apiDesc) apiDesc.textContent = auth ? '模型接口已就绪，Pi 可以直接开始工作。' : '配置后 Pi 才能调用模型。支持 Anthropic / OpenAI / 自定义兼容接口。';
    if (apiDot) apiDot.classList.toggle('ok', auth);
    if (apiBtn) apiBtn.textContent = auth ? '重新配置' : '配置接口';
    var apiNote = $('wApiNote');
    if (apiNote) apiNote.textContent = auth
      ? '接口已就绪。可以在「登录模型」里更换 Provider 或 API Key。'
      : '也可以稍后在「登录模型」里配置。没有接口时，聊天会提示先登录。';
    var batDesc = $('wBatteryDesc'), batBtn = $('wBatteryBtn');
    if (batDesc) batDesc.textContent = bat ? '已加入电池白名单，锁屏后更稳。' : '未加入白名单，锁屏后可能被系统停掉。';
    if (batBtn) batBtn.textContent = bat ? '已设置' : '去设置';
    var ws = '';
    try { ws = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { ws = ''; }
    var wsShort = ws ? ws.split('/').filter(Boolean).slice(-1)[0] : '应用私有目录';
    var ww = $('wWorkspace');
    if (ww) ww.textContent = wsShort || '应用私有工作区';
    var sum = $('wSummary');
    if (sum) {
      sum.innerHTML = '';
      function row(label?,  value?,  cls?) {
        var r = document.createElement('div');
        r.className = 'w-sum-row';
        var a = document.createElement('span'); a.textContent = label;
        var b = document.createElement('span'); b.textContent = value;
        if (cls) b.className = cls;
        r.appendChild(a); r.appendChild(b);
        sum.appendChild(r);
      }
      row('模型接口', auth ? '已配置' : '稍后配置', auth ? 'ok' : 'warn');
      row('电池优化', bat ? '已加入白名单' : '未设置', bat ? 'ok' : 'warn');
      row('工作区', wsShort || '应用私有目录');
    }
    try {
      var libTitle = $('wLibTitle'), libDot = $('wLibDot');
      if (libTitle && bridge && bridge.termuxList) {
        var td: any = JSON.parse(bridge.termuxList() || '{}');
        if (td && td.ok && td.packages) {
          // 只统计必装组：可选工具不影响能不能进主界面。
          // 显示「必装 55 / 55」而不是「226 个包已装 132」，用户才知道还差什么。
          var tl = 0, th = 0;
          for (var ti = 0; ti < td.packages.length; ti++) {
            var tp = td.packages[ti];
            if (tp.group !== 'required') continue;
            tl++;
            if (td.installed && td.installed[tp.id]) th++;
          }
          var ready = tl > 0 && th >= tl;
          libTitle.textContent = ready
            ? ('必装基础库已就绪（' + th + ' / ' + tl + '）')
            : ('必装基础库 ' + th + ' / ' + tl + '，还差 ' + Math.max(0, tl - th) + ' 个');
          if (libDot) libDot.classList.toggle('ok', ready);
        }
      }
    } catch (e) {}
    renderWelcomeFooter();
  }
  // 内页头部的「更多」是锚点菜单（<details>）：外部点击 / Back / 切页都要收起，
  // 否则它会一直浮在新页面上。只关 open 状态，不动任何业务回调。
  function closePageMenus() {
    Array.prototype.forEach.call(document.querySelectorAll('details.page-more[open]'), function (d?) {
      d.removeAttribute('open');
    });
  }
  function closeTransientOverlays() {
    function safe(fn?) { try { if (fn) fn(); } catch (e) {} }
    safe(closePageMenus);
    safe(closeDrawer);
    safe(closeSheet);
    safe(closeSessions);
    safe(closeLineage);
    safe(closeFork);
    safe(closeThinkSheet);
    safe(closeBookmarks);
    safe(closeUsage);
    safe(closeSchedules);
    safe(closeProjectSheet);
    safe(closeConfigEditor);
    safe(closeExtensions);
    safe(closeDiagnostics);
    safe(closeSearch);
    safe(closeLibrary);
    safe(closeSettings);
    safe(function () { if ($('dlgBox') && !$('dlgBox').classList.contains('hidden')) closeDlg(null); });
    safe(function () { if ($('loginSheet') && !$('loginSheet').classList.contains('hidden')) { if (S.authActive) cancelAuth(); else closeLogin(); } });
    safe(closeFiles);
    safe(function () { termPage.classList.add('hidden'); });
    safe(function () { setDock('chat'); });
  }
  function openWelcome(force?) {
    try { if (bridge && bridge.requestNotifPermission) bridge.requestNotifPermission(); } catch (e) {}
    var el = $('welcome');
    if (!el) return;
    closeTransientOverlays();
    el.classList.remove('hidden');
    document.body.classList.add('welcome-open');
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(false); } catch (e) {}
    welcomeGo(0);
    // 面板脚本在 app.js 之后加载：轮询等它把 piRequiredReady 挂上，
    // 避免拿到 undefined 就当「不需要闸门」放行（用户实测的漏洞）。
    var tries = 0;
    (function waitGate() {
      if (typeof window.piRequiredReady === 'function' || ++tries > 30) { refreshWelcomeStatus(); return; }
      setTimeout(waitGate, 100);
    })();
  }
  function closeWelcome(done?) {
    var el = $('welcome');
    if (!el || el.classList.contains('hidden')) return;
    el.classList.add('hidden');
    document.body.classList.remove('welcome-open');
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(currentThemeLight()); } catch (e) {}
    if (done) {
      try { bridge.completeOnboarding && bridge.completeOnboarding(); } catch (e) {}
    }
    try {
      var _cols = Math.max(40, Math.floor((window.innerWidth || 400) / 8));
      var _rows = Math.max(12, Math.floor((window.innerHeight || 800) / 18));
      bridge.ready(_cols, _rows);
    } catch (e) {}
    if (!S.rpcRunning) startRpc();
    try { if (!input.value) input.focus(); } catch (e) {}
  }
  window.piCurve = { start: curveStart, stop: curveStop };
  window.piOpenWelcome = function (force?) { openWelcome(force); };
  window.piSetDock = function (name?,  animate?) { setDock(name, animate); };
  window.piNativeTab = function (index?) {
    var names = ['chat', 'usage', 'bookmarks', 'settings'];
    activateDockTab(names[index] || 'chat');
  };
  function nativeDockVisible(v?) {
    try { if (bridge && bridge.dockVisible) bridge.dockVisible(!!v); } catch (e) {}
  }
  function nativeModalOpen() {
    // The glass editor keeps the native dock as its live preview.
    var ge = document.getElementById('glassEditor');
    if (ge && !ge.classList.contains('hidden')) return false;
    // 项目/收藏/设置是底部 tab 页面，dock 要保持可见；这里只列真正的临时浮层。
    // 原生 dock 是压在 WebView 之上的独立视图，凡是贴底弹出、底部带按钮的 sheet
    // 都必须列进来，否则最后一行按钮会被它盖住（技能面板的「新建技能」就是这样丢的）。
    var ids = ['welcome', 'loginSheet', 'plusSheet', 'searchSheet', 'extuiSheet', 'dlgBox',
      'configSheet', 'modelSheet', 'sessionSheet', 'thinkSheet', 'forkSheet',
      'schedSheet', 'lineageSheet', 'extSheet', 'diagSheet', 'filesPage', 'termPage', 'filePreview', 'drawer',
      'librarySheet', 'artifactSheet', 'accentWheelSheet', 'outlineSheet', 'noticeSheet', 'storageSheet', 'helpSheet',
      'taskSheet', 'updateSheet', 'gitSheet', 'compSheet', 'convertSheet', 'sysSheet',
      'permSheet', 'permConfirm',
      'skillSheet', 'skillEditSheet', 'mcpSheet', 'mcpEditSheet', 'mcpLogSheet'];
    // 收藏页、项目页与用量页是 dock 的 tab 页，不是临时浮层：它们的 id 刻意不在这里，
    // 否则点进去 dock 会被 hide，回不到别的 tab。showSheetLayer 里也做了同样的放行。
    for (var i = 0; i < ids.length; i++) {
      var el = $(ids[i]);
      if (el && !el.classList.contains('hidden')) return true;
    }
    // 设置页里的选择器弹层仍是临时浮层，收起时 dock 再回来
    if (document.body.classList.contains('settings-picker-open')) return true;
    return false;
  }
  var layoutBase = (window.innerHeight || 800);
  /**
   * Works for both Android behaviours:
   *  - adjustResize: innerHeight shrinks, so resizeGap carries the keyboard.
   *  - edge-to-edge/overlay: innerHeight stays, visualViewport shrinks.
   * Returns the offset the floating composer needs from the bottom edge.
   */
  /**
   * composer 的 bottom 该是多少。
   *
   * 以前这里是四个分支（vvGap / resizeGap / ime / 收起），因为 #app 贴的是
   * 布局视口，键盘弹起后 composer 得自己往上躲。这套公式修了五轮，
   * 每轮只修好一种情形。
   *
   * 现在 #app 的矩形**等于可视区矩形**（见 syncViewportPin），键盘在
   * #app 外面 —— 所以根本不需要躲：
   *   键盘收起 → 86（让开原生底栏）
   *   键盘弹起 → 6（#app 底边就是键盘顶边，贴住即可）
   *
   * 保留这个函数是因为门禁直接测它，也留个明确的落点给以后。
   *
   */
  function composerBottomFor(m: {kbd:boolean} | null | undefined): number {
    return m && m.kbd ? 6 : 86;
  }

  function keyboardMetrics() {
    var h = window.innerHeight || layoutBase;
    var vv = window.visualViewport;
    // 键盘占了多高。三种上报方式取最大的那个：
    //   · 原生 inset（--ime-b）：边到边模式下唯一可靠的一条
    //   · vvGap：可视区底边到布局底边的距离
    //   · resizeGap：innerHeight 缩了多少（经典 adjustResize）
    // 以前这里还分「哪种情形」去算 composer 位置，现在不需要了 ——
    // #app 已经等于可视区，键盘在它外面，composer 只要贴底就行。
    var vvGap = vv ? Math.max(0, h - vv.height - (vv.offsetTop || 0)) : 0;
    var resizeGap = Math.max(0, layoutBase - h);
    var ime = 0;
    try {
      ime = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ime-b')) || 0;
    } catch (e) { ime = 0; }
    var kbd = ime > 120 || Math.max(vvGap, resizeGap) > 120;
    if (h > layoutBase) layoutBase = h;
    return { kbd: kbd, bottom: composerBottomFor({ kbd: kbd }), vvGap: vvGap, resizeGap: resizeGap, ime: ime };
  }
  function syncComposerPosition() {
    var m = keyboardMetrics();
    var cw = $('composerWrap');
    if (cw) {
      try {
        cw.style.setProperty('bottom', m.bottom + 'px', 'important');
        // CSS 里 body.kbd-open.native-shell #composerWrap 用 var(--composer-bottom)
        // 并带 !important，优先级和这里的内联样式打平；两边必须同步写，
        // 否则 CSS 那条会把计算值按回 6px（composer 就沉到键盘底下）。
        document.documentElement.style.setProperty('--composer-bottom', m.bottom + 'px');
      } catch (e) {}
    }
    return m;
  }

  var dockSig = '';
  function syncNativeDock() {
    var metrics = syncComposerPosition();
    var kbd = metrics.kbd;
    var modal = nativeModalOpen();
    var sig = (kbd ? '1' : '0') + (modal ? '1' : '0');
    if (sig === dockSig) {
      syncChatPadding(metrics.bottom);
      return;
    }
    dockSig = sig;
    try { document.body.classList.toggle('kbd-open', kbd); } catch (e) {}
    nativeDockVisible(!modal && !kbd);
    syncChatPadding(metrics.bottom);
    if (kbd) setTimeout(function () {
      // 用户正在提问卡片里打字时别抢滚动：卡片自己会摆到合适位置，
      // 这里再拉一次底会把题干和选项顶飞（实机上就是这么「飞上去」的）。
      var ae = document.activeElement;
      if (ae && ae.closest && ae.closest('.ask-card')) return;
      // 焦点可能还没落到输入框（键盘动画和 focus 时序不定），所以再加一条：
      // 页面上只要还有没回答的提问卡片，就别自动滚到底 —— 卡片会自己
      // 摆进可见区，外面再拉一次就把它顶出去了。
      if (document.querySelector('.ask-card:not(.done)')) return;
      scrollBottom(true);
    }, 140);
  }
  function installNativeDockWatch() {
    // The old observer synced on every class/style change under <body> — every
    // streaming message and keystroke woke it up and forced a layout read.
    // Keep it only for the actual sheet/drawer containers.
    try {
      var watchIds = { drawer: 1, scrim: 1, modelSheet: 1, sheetScrim: 1, plusSheet: 1,
        plusScrim: 1, loginSheet: 1, loginScrim: 1, extuiSheet: 1, extuiScrim: 1,
        diagSheet: 1, diagScrim: 1, thinkSheet: 1, thinkScrim: 1,
        sessionSheet: 1, sessionScrim: 1, artifactSheet: 1,
        artifactScrim: 1, outlineSheet: 1, noticeSheet: 1, storageSheet: 1,
        settingsSheet: 1, mcpSheet: 1, mcpScrim: 1, mcpEditSheet: 1, mcpEditScrim: 1,
        mcpLogSheet: 1, mcpLogScrim: 1, skillSheet: 1, skillScrim: 1,
        skillEditSheet: 1, skillEditScrim: 1, bookmarkSheet: 1, projectSheet: 1,
        gitSheet: 1, gitScrim: 1, compSheet: 1, compScrim: 1,
        convertSheet: 1, convertScrim: 1, sysSheet: 1, sysScrim: 1,
        schedSheet: 1, schedScrim: 1, extSheet: 1, searchSheet: 1,
        librarySheet: 1, libraryScrim: 1, taskSheet: 1, updateSheet: 1,
        configSheet: 1, helpSheet: 1, forkSheet: 1, forkScrim: 1,
        permSheet: 1, permScrim: 1, permConfirm: 1, permConfirmScrim: 1,
        // 文件页与预览也是「贴底浮层」：nativeModalOpen 把它们算进 modal，
        // 观察器却不看它们的 class 变化 —— 打开/关闭时底栏状态就停在旧签名上。
        // 用户报的「点图片预览再回来，底栏没了」正是这条漏 watch。
        filesPage: 1, filePreview: 1 };
      var dockTimer = 0;
      new MutationObserver(function (records?) {
        for (var i = 0; i < records.length; i++) {
          var t = records[i].target;
          if (t && watchIds[t.id]) {
            clearTimeout(dockTimer);
            dockTimer = setTimeout(syncNativeDock, 40);
            break;
          }
        }
      }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
    } catch (e) {}
    try {
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', function () {
          syncNativeDock();
          scheduleComposerRect();
        });

      }
      window.addEventListener('orientationchange', function () {
        setTimeout(function () {
          if (!keyboardMetrics().kbd) layoutBase = window.innerHeight || layoutBase;
        }, 320);
      });
    } catch (e) {}
    syncNativeDock();
  }
  window.piDockMetrics = function () {
    function rect(el?) {
      if (!el) return null;
      var b = el.getBoundingClientRect();
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
    }
    var inner = document.querySelector('#dock .dock-inner');
    return {
      dock: rect(inner),
      blob: rect(document.getElementById('dockBlob')),
      items: Array.prototype.map.call(document.querySelectorAll('#dock .dock-item'), function (b?) {
        var label = b.querySelector('.dock-label');
        return { name: b.getAttribute('data-dock'), on: b.classList.contains('on'), rect: rect(b), label: label ? label.textContent : '' };
      })
    };
  };
  /**
   * 把根滚动器钉回 0。
   *
   * 安卓 WebView 在输入框获得焦点、IME 弹起时，会对聚焦元素做一次
   * 「滚进可见区」——它不认 html/body 的 overflow:hidden，直接把文档往下推。
   * 文档一滚，整个界面就跟着上移：顶栏被推出屏幕、标题切在状态栏下面、
   * 输入框停在屏幕中间。CSS 侧已经把 #app 改成 position:fixed 兜住，
   * 这里再补一道：任何时候发现根滚动器不为 0 就立刻归零。
   */
  function pinRootScroll() {
    try {
      var el = document.scrollingElement || document.documentElement;
      if (el && el.scrollTop) el.scrollTop = 0;
      if (document.documentElement.scrollTop) document.documentElement.scrollTop = 0;
      if (document.body && document.body.scrollTop) document.body.scrollTop = 0;
      // 页面里可能还有别的滚动容器被连带推动，但 #app 是唯一的根布局，
      // 它自己不该滚（内容都在 #chatScroll 里滚）。
      var app = $('app');
      if (app && app.scrollTop) app.scrollTop = 0;
    } catch (e) {}
  }
  /**
   * 让 #app 正好覆盖可视区（visual viewport）。
   *
   * 这是「键盘弹起整页被顶飞」真正的根因。前两轮分别试过
   * position:fixed 和 translateY 补偿，都不对：
   *
   *   · position:fixed + inset:0 贴的是**布局视口**。安卓边到边模式下
   *     键盘弹起不缩布局视口，缩的是 visualViewport；输入框被挡住时
   *     浏览器还会把可视区往下平移（offsetTop 0 → 几百）。可视区一平移，
   *     #app 就整块跑上去：顶栏没了、标题切在状态栏下面。
   *   · translateY 补偿能抵消平移，但如果同时锁 height，两个坐标系就打架，
   *     输入框（按 bottom 定位）会跑到页面顶部、欢迎页内容跑到输入框下面
   *     —— 用户截图里就是那样。
   *
   * 正确做法只有一件事：让 #app 的矩形**等于**可视区的矩形。
   * top = offsetTop，height = visualViewport.height。
   * 这样 #app 内部的 flex / bottom 定位全都在同一个坐标系里，
   * 不需要任何补偿量，也不会和键盘抢位置。
   */
  function syncViewportPin() {
    try {
      var vv = window.visualViewport;
      var app = $('app');
      if (!app) return;
      var top = vv ? Math.round(vv.offsetTop || 0) : 0;
      var h = vv && vv.height ? Math.round(vv.height) : 0;
      if (!h) h = window.innerHeight || 0;
      var sig = top + ':' + h;
      if (app._vvSig !== sig) {
        app._vvSig = sig;
        // 用 top/height 而不是 transform：transform 不改变布局盒，
        // 里面的 bottom 定位仍然按旧高度算，这就是上一版输入框跑顶上的原因。
        app.style.top = top + 'px';
        app.style.height = h + 'px';
      }
      // #app 的矩形可能没变，但键盘状态变了（--ime-b 从 0 变成 331），
      // composer 的 bottom 必须跟着重算。所以这一步不能放在上面的
      // if 里 —— 否则「可视区没平移、只是键盘弹起」时会被跳过。
      try {
        dockSig = '';
        syncNativeDock();
      } catch (e) {}
    } catch (e) {}
  }

  // 门禁要能直接驱动它：visualViewport 在 headless 里不会真平移，
  // 只能换成替身再手动调一次。
  window.__piSyncViewportPin = syncViewportPin;

  function watchRootScroll() {
    try {
      window.addEventListener('scroll', function () {
        if (window.scrollY || (document.scrollingElement && document.scrollingElement.scrollTop)) pinRootScroll();
        syncViewportPin();
      }, { passive: true });
      // 输入框聚焦、键盘弹起、旋转、缩放都会触发这几类事件；
      // 键盘动画有延迟，所以两拍都要补。
      ['focusin', 'resize', 'orientationchange'].forEach(function (ev?) {
        window.addEventListener(ev, function () {
          pinRootScroll();
          syncViewportPin();
          setTimeout(function () { pinRootScroll(); syncViewportPin(); }, 60);
          setTimeout(function () { pinRootScroll(); syncViewportPin(); }, 260);
        }, { passive: true });
      });
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', function () {
          pinRootScroll();
          syncViewportPin();
          setTimeout(syncViewportPin, 60);
        });
        window.visualViewport.addEventListener('scroll', function () {
          // 可视区平移（IME 把可视区推上去）就发生在 scroll 事件里，
          // 这里必须跟着补偿，否则整块界面会跟着漂。
          pinRootScroll();
          syncViewportPin();
        });
      }
    } catch (e) {}
  }

  window.piImeInset = function () {
    // 顺序很重要：先按新的可视区摆好 #app，再算 composer 的 bottom。
    // 反过来会让 composer 按旧的 #app 高度定位，浮在半空。
    try { syncViewportPin(); } catch (e) {}
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    try { scheduleComposerRect(); } catch (e) {}
    try { pinRootScroll(); } catch (e) {}
  };
  window.piSystemThemeChanged = function () {
    // Re-resolve the saved mode; explicit light/dark keep their choice.
    try { applyTheme(currentThemeMode()); } catch (e) {}
  };
  // 转换/识别完成后，把结果直接打开给用户看。
  window.piOpenPreviewPath = function (path?,  origin?) {
    try { openPreview(path, origin || 'files'); } catch (e) {}
  };
  window.piTakeShare = function () {
    try {
      var t = bridge && bridge.takeSharedText ? String(bridge.takeSharedText() || '') : '';
      if (!t) return false;
      var isNew = false;
      try { isNew = bridge.takeSharedIsNew ? !!bridge.takeSharedIsNew() : false; } catch (e) {}
      // Anything shared from another app is marked, never silently merged into
      // whatever the user was already writing: text arriving this way may come
      // from an app they did not intend to hand the agent's input to.
      var block = '【来自其他应用分享的内容，请确认后再发送】\n' + t;
      if (isNew && !input.value.trim()) {
        input.value = block;
      } else {
        input.value = (input.value ? input.value + '\n\n' : '') + block;
      }
      autoGrow();
      updateSendBtn();
      try { input.focus(); } catch (e) {}
      toast('已填入分享的文字，确认后再发送');
      return true;
    } catch (e) { return false; }
  };
  window.piOnResume = function () {
    if (welcomeVisible()) refreshWelcomeStatus();
    try { checkSchedules(); } catch (e) {}
    try { syncSlotTitlesFromSessions(true); } catch (e) {}
    try { renderHome(); } catch (e) {}
    try { window.piTakeShare(); } catch (e) {}
    // 回到前台时如果这一轮还在跑而状态栏的加载动画被停掉了，把它接上
    try { if (statusLine && statusLine.classList.contains('busy')) curveStart(); } catch (e) {}
    // 后台时定时器被系统挂起，秒数会停住不动。回来立刻按 turnStartedAt 重算一次，
    // 不然用户看到的是「退出去 30 秒，回来还是 12s」。
    try {
      var rs = slots[activeSlot];
      if (rs && rs.turnStartedAt && rs.turnEpoch === (S.turnEpoch || 0)) {
        startTurnTicker(activeSlot, S.turnEpoch || 0);
        var rsSecs = Math.round((Date.now() - rs.turnStartedAt) / 1000);
        if (rsSecs >= 2) {
          var rsTool = rs.currentTool ? String(rs.currentTool).trim() : '';
          setStatus('busy', rsTool || '等模型', rsSecs);
        }
      }
    } catch (e) {}
    // The visible conversation is single-slot by design; never revive tabs.
    try { if (parallelLimit !== 1) applyParallelLimit(1); } catch (e) {}
  };

  window.piMemoryAuto = { get: memoryAutoOn, set: setMemoryAuto };

  window.piSettingsBridge = {
    getSettings: function () { try { return JSON.parse(bridge.getPiSettings() || '{}'); } catch (e) { return {}; } },
    setPref: function (k?,  v?) { savePiPref(k, v); },
    setAllApprovals: function (on?) { setAllApprovals(on); },
    modelName: function () { return S.model ? (S.model.name || S.model.id) : '未选择'; },
    workspace: function () { try { return bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { return ''; } },
    openFiles: function () { if (window.miuixSettings) window.miuixSettings.close(); openFiles(); },
    currentTheme: function () { return currentThemeLight(); },
    themeMode: function () { return currentThemeMode(); },
    currentAccent: function () { return currentAccent(); },
    currentFont: function () { return currentChatFont(); },
    isCompact: function () { return document.body.classList.contains('compact'); },
    applyTheme: function (v?) { applyTheme(v); },
    applyAccent: function (v?) { applyAccent(v); },
    applyFont: function (v?) { applyChatFont(v); },
    applyCompact: function (v?) { applyCompact(v); },
    glassMode: function () { return currentGlass(); },
    glassPercent: function () { return currentGlassPct(); },
    sendMode: function () { return currentSendMode(); },
    applySendMode: function (m?) { applySendMode(m); },
    parallelSlots: function () { return getParallelLimit(); },
    setParallelSlots: function (n?) { return applyParallelLimit(n); },
    applyGlass: function (p?,  n?) { applyGlass(p, n); },
    blurEnabled: function () { return blurEnabled(); },
    floatDock: function () { return floatDockEnabled(); },
    liquidGlass: function () { return liquidGlassEnabled(); },
    predictiveBack: function () { return predictiveBackEnabled(); },
    edgeSwipe: function () { return swipeGestureEnabled(); },
    uiScale: function () { return currentUiScale(); },
    applyBlur: function (on?) { applyBlur(on); },
    applyFloatDock: function (on?) { applyFloatDock(on); },
    applyLiquidGlass: function (on?) { applyLiquidGlass(on); },
    applyPredictiveBack: function (on?) { applyPredictiveBack(on); },
    applySwipeGesture: function (on?) { applySwipeGesture(on); },
    applyUiScale: function (n?) { applyUiScale(n); },
    toast: function (m?) { toast(m); },
    openModel: function () { closeSettings(); openSheet(); },
    openProvider: function () { closeSettings(); openLogin('key'); },
    openConfig: function (n?,  ti?,  h?) { closeSettings(); openConfigEditor(n, ti, h, 'settings'); },
    openWelcome: function () { closeSettings(); openWelcome(true); },
    closeSettingsOverlay: function () { closeSettings(); },
    openDiagnostics: function () { closeSettings(); openDiagnostics(); },
    restart: function () { closeSettings(); restartRpc(); },
    openUrl: function (u?) { try { if (bridge.openUrl) bridge.openUrl(u); } catch (e) {} },
    newSession: function () { closeSettings(); newSession(); },
  };

  function loadPiSettings() {
    var s: any = {};
    try { s = JSON.parse(bridge.getPiSettings() || '{}'); } catch (e) { s = {}; }
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref]'), function (b?) {
      var k = b.getAttribute('data-pref');
      setSwitch(b, s[k] !== false);
    });
    var td = $('thinkDefault');
    if (td) td.value = s.think_default || '';
    var cm = $('compactMode');
    if (cm) setSwitch(cm, document.body.classList.contains('compact'));
    applyAccessChip();
    // 原生偏好才是 PiService 拼 --provider / --model 时读的地方，
    // 启动时以它为准回填 localStorage，重装或清缓存后星标才不会跟实际不一致。
    // 只在原生确实有值时回填：读失败、旧版原生没有这两个键、或者用户刚在本机设过
    // 而桥接写入失败，都不该把已有记录抹掉。
    try {
      if (s.default_provider || s.default_model) {
        localStorage.setItem('tau.defaultProvider', s.default_provider || '');
        localStorage.setItem('tau.defaultModel', s.default_model || '');
      }
    } catch (e) {}
  }
  function savePiPref(key?,  value?) {
    var v = (typeof value === 'boolean') ? (value ? '1' : '0') : String(value == null ? '' : value);
    if (key === 'parallel_slots') { applyParallelLimit(v); return; }
    try { if (bridge && bridge.setPiPref) bridge.setPiPref(key, v); } catch (e) {}
    if (String(key).indexOf('approve_') === 0) { try { applyAccessChip(); } catch (e) {} }
  }
  function setAllApprovals(on?) {
    savePiPref('approve_deny', false);
    ['deny_bash', 'deny_edit', 'deny_write', 'deny_read'].forEach(function (k?) { savePiPref(k, false); });
    ['approve_tools', 'approve_bash', 'approve_edit', 'approve_write'].forEach(function (k?) { savePiPref(k, on); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref^="approve_"]'), function (b?) { setSwitch(b, on); });
    applyAccessChip();
    toast(on ? '已设为逐项确认' : '已全部放行，重启 Pi 生效');
  }

  function watchSettingsPicker() {
    var root = $('miuixSettingsRoot');
    if (!root || !window.MutationObserver) return;
    function sync() {
      document.body.classList.toggle('settings-picker-open', !!root.querySelector('.ms-picker-scrim'));
      try { dockSig = ''; syncNativeDock(); } catch (e) {}
    }
    try { new MutationObserver(sync).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] }); } catch (e) {}
    sync();
  }
  function budgetCap() {
    try { return Number(localStorage.getItem('tau.budget') || 0) || 0; } catch (e) { return 0; }
  }
  function todayTokens() {
    try {
      var r = JSON.parse(localStorage.getItem('tau.today.v2') || '{}');
      if (!r || r.day !== localDayKey()) return 0;
      return Number(r.n) || 0;
    } catch (e) { return 0; }
  }
  function checkBudget() {
    var cap = budgetCap();
    if (!cap) return true;
    var n = todayTokens();
    if (n >= cap) {
      addNotice('今日用量已达上限 ' + fmtTokensCN(cap) + '，发送已停止。可在设置中调高上限。');
      toast('今日用量已达上限');
      return false;
    }
    if (n >= cap * 0.8) {
      var day = new Date().toDateString();
      var warned = '';
      try { warned = localStorage.getItem('tau.budget.warned') || ''; } catch (e) {}
      if (warned !== day) {
        try { localStorage.setItem('tau.budget.warned', day); } catch (e) {}
        addNotice('今日用量已到 ' + Math.round(n / cap * 100) + '%，接近上限 ' + fmtTokensCN(cap) + '。');
      }
    }
    return true;
  }

  // ---------------- Pi settings.json：压缩与行为 ----------------
  // 这些键归 Pi 自己管（~/.pi/agent/settings.json），原生 getAgentSettings /
  // saveAgentSettings 负责读写并保留其它键。能热生效的（自动压缩开关、两种队列
  // 模式）顺便发一条 RPC 命令让当前会话马上用上；token 数和默认工具要重启 Pi。

  function saveAgentSettingsPatch(patch?) {
    var r: any = {};
    try { r = JSON.parse(bridge.saveAgentSettings(JSON.stringify(patch)) || '{}'); } catch (e) { r = {}; }
    if (!r.ok) { toast(r.error || '保存设置失败'); return false; }
    return true;
  }

  /**
   * 压缩触发点滑块。
   *
   * 用户不想填「预留多少 token」这种抽象数字，只想拖到「用到 60% 就压缩」。
   * 这里在 UI 层用百分比，落到设置里仍写 reserveTokens（Pi 认识的字段）：
   *   reserve = round(window × (1 − pct/100))
   * window 取当前模型的 contextWindow；拿不到就按 200k 估，并在提示里写明。
   */
  function ctxWindowNow() {
    var w = 0;
    try {
      var cu = S.stats && S.stats.contextUsage;
      if (cu && cu.contextWindow) w = Number(cu.contextWindow) || 0;
    } catch (e) {}
    if (!w && S.model && S.model.contextWindow) w = Number(S.model.contextWindow) || 0;
    return w || 200000;
  }
  var RESERVE_PCT_KEY = 'tau.compactPct';
  function reservePctNow() {
    // 百分比本身要直接存下来。以前只存换算出的 reserveTokens，读回时用
    // 「当前模型的 contextWindow」反算——窗口一变（或还没连上按 200k 估）
    // 就落回默认 60%，用户看到的就是「每次都被重置」。
    try {
      var raw = localStorage.getItem(RESERVE_PCT_KEY);
      if (raw != null && raw !== '') {
        var v = Math.round(Number(raw) / 5) * 5;
        if (isFinite(v)) return Math.max(60, Math.min(90, v));
      }
    } catch (e) {}
    // 兼容旧版：只有 reserveTokens 时按当前窗口反算一次
    var st = null;
    try { st = JSON.parse(localStorage.getItem('tau.agentSettings') || 'null'); } catch (e) {}
    var cur = st && st.reserveTokens;
    if (cur == null) return 60;
    var w = ctxWindowNow();
    var pct = Math.round((1 - Number(cur) / w) * 100);
    if (!isFinite(pct)) return 60;
    pct = Math.round(pct / 5) * 5;
    return Math.max(60, Math.min(90, pct));
  }
  function paintReserveSlider(pct?) {
    var r = $('setReserveRange'), lab = $('setReservePct'), hint = $('setReserveHint');
    if (!r) return;
    if (pct == null) pct = reservePctNow();
    r.value = String(pct);
    var p = (pct - 60) / 30 * 100;
    r.style.setProperty('--range-pct', p.toFixed(1) + '%');
    if (lab) lab.textContent = pct + '%';
    if (hint) {
      var w = ctxWindowNow();
      var reserve = Math.max(1024, Math.round(w * (1 - pct / 100)));
      hint.textContent = '上下文用到 ' + pct + '% 就开始压缩（预留约 ' + fmtCtxNum(reserve) + ' token）';
    }
  }
  function bindReserveSlider() {
    var r = $('setReserveRange');
    if (!r) return;
    paintReserveSlider();
    var apply = function (commit?) {
      var pct = Math.round(Number(r.value) / 5) * 5;
      pct = Math.max(60, Math.min(90, pct));
      paintReserveSlider(pct);
      if (!commit) return;
      var w = ctxWindowNow();
      var reserve = Math.max(1024, Math.round(w * (1 - pct / 100)));
      // 先记住百分比本身：即使 Pi 侧写失败或模型窗口变了，滑块也不会跳回默认
      try { localStorage.setItem(RESERVE_PCT_KEY, String(pct)); } catch (e) {}
      if (saveAgentSettingsPatch({ reserveTokens: reserve })) {
        toast('已设为 ' + pct + '% 触发压缩，重启 Pi 后生效');
      }
    };
    // input：拖动过程中实时更新百分比与提示；change：松手才落盘，
    // 避免拖一次写几十遍设置。
    r.addEventListener('input', function () { apply(false); });
    r.addEventListener('change', function () { apply(true); });
  }

  function paintAgentSettings(st?) {
    if (!st) {
      try { st = JSON.parse(bridge.getAgentSettings() || '{}'); } catch (e) { st = {}; }
    }
    if ($('setCompaction')) setSwitch($('setCompaction'), st.compactionEnabled !== false);
    // 压缩触发点已改成滑块：从 reserveTokens 反算百分比再画。
    try { paintReserveSlider(); } catch (e) {}
    var kt = $('setKeepRecentTokens');
    if (kt && document.activeElement !== kt) kt.value = (st.keepRecentTokens == null ? '' : String(st.keepRecentTokens));
    var steer = st.steeringMode === 'all' ? 'all' : 'one-at-a-time';
    var follow = st.followUpMode === 'all' ? 'all' : 'one-at-a-time';
    Array.prototype.forEach.call(document.querySelectorAll('#settingsSheet [data-steer]'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-steer') === steer);
    });
    Array.prototype.forEach.call(document.querySelectorAll('#settingsSheet [data-follow]'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-follow') === follow);
    });
    var dt = $('setDefaultTools');
    if (dt && document.activeElement !== dt) dt.value = (st.defaultTools || []).join(', ');
  }

  function refreshOldSettings() {
    try {
      refreshThemePills();
      var budgetBox = $('setBudgetChips');
      if (budgetBox) {
        budgetBox.innerHTML = '';
        var curCap = budgetCap();
        [[0, '关'], [20000000, '20M'], [50000000, '50M'], [100000000, '100M'], [200000000, '200M']].forEach(function (pair?) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'mi-pill' + (curCap === pair[0] ? ' on' : '');
          b.textContent = String(pair[1]);
          b.addEventListener('click', function () {
            try { localStorage.setItem('tau.budget', String(pair[0])); } catch (e) {}
            refreshOldSettings();
            toast(pair[0] ? ('每日上限 ' + pair[1] + ' tokens') : '已关闭每日上限');
          });
          budgetBox.appendChild(b);
        });
      }
      try { applyEnterMode(!enterSends()); } catch (e) {}
      try { refreshUiScalePills(); } catch (e) {}
      try {
        var bat = $('setBattery');
        if (bat) bat.textContent = bridge && bridge.isIgnoringBatteryOptimizations && bridge.isIgnoringBatteryOptimizations()
          ? '已加入白名单' : '未加入，后台可能被冻结';
      } catch (e) {}
      var curThink = '';
      try {
        var tset = bridge && bridge.getPiSettings ? JSON.parse(bridge.getPiSettings() || '{}') : {};
        curThink = tset.think_default || '';
      } catch (e) { curThink = ''; }
      var tchips = $('setThinkChips');
      var tlevels = [['', 'Auto'], ['off', 'Off'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']];
      if (tchips) {
        tchips.innerHTML = '';
        tlevels.forEach(function (lv?) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'mi-think-chip' + (lv[0] === curThink ? ' on' : '');
          b.textContent = lv[1];
          b.addEventListener('click', function () {
            savePiPref('think_default', lv[0]);
            // 同时写进 Pi 自己的 settings.json（defaultThinkingLevel），终端里直接跑 pi 也一致
            saveAgentSettingsPatch({ defaultThinkingLevel: lv[0] || null });
            refreshOldSettings();
            toast('默认思考强度：' + lv[1]);
          });
          tchips.appendChild(b);
        });
      }
      var box = $('setParallelChips');
      if (box) {
        box.innerHTML = '';
        for (var n = 1; n <= 5; n++) {
          (function (k?) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'mi-pill' + (k === parallelLimit ? ' on' : '');
            b.textContent = String(k);
            b.addEventListener('click', function () {
              try { if (bridge && bridge.setParallelSlots) bridge.setParallelSlots(k); } catch (e) {}
              applyParallelLimit(k);
              refreshOldSettings();
            });
            box.appendChild(b);
          })(n);
        }
      }
      paintAgentSettings(null);
      // 权限档位标签统一由 extras.js 的 piCurrentPermissionLevel 决定 ——
      // 它读的是 approve_deny / deny_bash / approve_* 这套真实写入的键。
      // 以前这里自己拼了一套判据去刷一个不存在的 #setPermLevels（真实元素是
      // #permList 里的 .perm-opt），标签于是永远停在「逐项确认」。
      try { if (window.piRefreshPermLevel) window.piRefreshPermLevel(); } catch (e) {}
    } catch (e) {}
  }

  // ---------------- 设置二级菜单 ----------------
  // 语言选择里的国旗用系统 emoji。本机有 /system/fonts/NotoColorEmojiFlags.ttf，
  // fontconfig 确认覆盖 1F1E6-1F1FF 区域指示符，渲染正常。
  var LANG_FLAGS = {
    'zh-CN': '\u{1F1E8}\u{1F1F3}',
    'zh-TW': '\u{1F1F9}\u{1F1FC}',
    'en-US': '\u{1F1FA}\u{1F1F8}',
    'ja-JP': '\u{1F1EF}\u{1F1F5}',
    'ko-KR': '\u{1F1F0}\u{1F1F7}',
    'fr-FR': '\u{1F1EB}\u{1F1F7}',
    'ru-RU': '\u{1F1F7}\u{1F1FA}',
    'es-ES': '\u{1F1EA}\u{1F1F8}',
    'ar-SA': '\u{1F1F8}\u{1F1E6}'
  };
  var UI_LANG_LIST = [
    { tag: 'zh-CN', name: '简体中文', sub: 'Chinese', flag: LANG_FLAGS['zh-CN'] },
    { tag: 'zh-TW', name: '正體中文', sub: 'Traditional Chinese', flag: LANG_FLAGS['zh-TW'] },
    { tag: 'en-US', name: 'English', sub: 'English', flag: LANG_FLAGS['en-US'] },
    { tag: 'ja-JP', name: '日本語', sub: 'Japanese', flag: LANG_FLAGS['ja-JP'] },
    { tag: 'ko-KR', name: '한국어', sub: 'Korean', flag: LANG_FLAGS['ko-KR'] },
    { tag: 'fr-FR', name: 'Français', sub: 'French', flag: LANG_FLAGS['fr-FR'] },
    { tag: 'ru-RU', name: 'Русский', sub: 'Russian', flag: LANG_FLAGS['ru-RU'] },
    { tag: 'es-ES', name: 'Español', sub: 'Spanish', flag: LANG_FLAGS['es-ES'] },
    { tag: 'ar-SA', name: 'العربية', sub: 'Arabic', flag: LANG_FLAGS['ar-SA'] }
  ];
  // 界面语言：切换后即时生效（不必重启）。只翻译界面文案，用户输入、聊天记录与模型输出不动。
  var UI_LANG_CODES = { 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', 'en-US': 'en', 'ja-JP': 'ja',
    'ko-KR': 'ko', 'fr-FR': 'fr', 'ru-RU': 'ru', 'es-ES': 'es', 'ar-SA': 'ar' };
  function uiLang() {
    var v = '';
    try { v = localStorage.getItem('tau.uiLang') || ''; } catch (e) {}
    return UI_LANG_CODES[v] ? v : 'zh-CN';
  }
  function uiLangCode() { return UI_LANG_CODES[uiLang()] || 'zh-CN'; }
  function trText(zh?) {
    var code = uiLangCode();
    if (code === 'zh-CN') return zh;
    var data = window.PI_I18N;
    var map = data && data[code];
    return (map && map[zh]) || zh;
  }
  // 复合文案模板：整句进字典（'今日 {a} · 本次 {b}'），占位符回填。
  // 只翻词头会留下半句中文 —— 这正是用户截图里的残留。
  function trTpl(zh?,  vars?) {
    var t = trText(zh);
    return t.replace(/\{(\w+)\}/g, function (m?,  k?) {
      return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m;
    });
  }
  var THINK_TXT = {
    'en': ['Thinking · {n} chars', 'Thinking · {n} chars'], 'zh-TW': ['思考過程 {n} 字', '思考中 · {n} 字'],
    'ja': ['思考プロセス {n} 字', '思考中 · {n} 字'], 'ko': ['생각 과정 {n}자', '생각 중 · {n}자'],
    'fr': ['Réflexion · {n} car.', 'Réflexion en cours · {n} car.'], 'ru': ['Размышление · {n} симв.', 'Размышляю · {n} симв.'],
    'es': ['Razonamiento · {n} car.', 'Razonando · {n} car.'], 'ar': ['التفكير · {n} حرف', 'جارٍ التفكير · {n} حرف']
  };
  function thinkSummaryText(active?,  chars?) {
    if (uiLangCode() === 'zh-CN') return active ? ('思考中 · ' + chars + ' 字') : ('思考过程 ' + chars + ' 字');
    var t = THINK_TXT[uiLangCode()] || THINK_TXT.en;
    return (active ? t[1] : t[0]).replace('{n}', chars);
  }
  var i18nDataWaiters = [], i18nDataLoading = false;
  function ensureI18n(cb?) {
    if (window.PI_I18N || uiLangCode() === 'zh-CN') { try { cb(); } catch (e) {} return; }
    i18nDataWaiters.push(cb);
    if (i18nDataLoading) return;
    i18nDataLoading = true;
    var tag = document.createElement('script');
    tag.src = 'i18n-data.js';
    tag.onload = tag.onerror = function () {
      i18nDataLoading = false;
      var list = i18nDataWaiters; i18nDataWaiters = [];
      list.forEach(function (fn?) { try { fn(); } catch (e) {} });
    };
    (document.head || document.documentElement).appendChild(tag);
  }
  var UI_LANG_ROOTS = ['topbar', 'ctxBar', 'extStatus', 'empty', 'composerWrap', 'dock', 'drawer', 'welcome',
    'settingsSheet', 'plusSheet', 'extSheet', 'modelSheet', 'sessionSheet', 'loginSheet', 'searchSheet',
    'librarySheet', 'permSheet', 'permConfirm', 'usagePage', 'projectSheet', 'bookmarkSheet', 'schedSheet',
    'lineageSheet', 'storageSheet', 'noticeSheet', 'outlineSheet', 'taskSheet', 'updateSheet', 'gitSheet',
    'compSheet', 'convertSheet', 'sysSheet', 'loginCodeBox', 'skillSheet', 'mcpSheet', 'toast',
    // 第二批：之前漏掉的弹层/页面 —— 切外文后它们整块留在中文。
    'filesPage', 'termPage', 'configSheet', 'diagSheet', 'thinkSheet', 'forkSheet', 'helpSheet',
    'artifactSheet', 'extuiSheet', 'dlgBox', 'accentWheelSheet', 'glassEditor', 'miuixSettingsRoot',
    'skillEditSheet', 'mcpEditSheet', 'mcpLogSheet'];
  var UI_SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1, NOSCRIPT: 1 };
  var uiTextSrc = new WeakMap();
  var uiAttrSrc = new WeakMap();
  var uiObserver = null, uiTranslateTick = 0, uiAttrNames = ['placeholder', 'title', 'aria-label', 'alt'];
  function uiDict() {
    if (uiLangCode() === 'zh-CN') return null;
    return (window.PI_I18N && window.PI_I18N[uiLangCode()]) || null;
  }
  function translateTextNode(node?,  map?,  isZh?) {
    var raw = node.nodeValue;
    if (!raw) return;
    var rec = uiTextSrc.get(node);
    if (rec && raw !== rec.out && raw !== rec.orig) rec = null; // 程序改写了内容
    if (isZh) {
      if (rec && raw === rec.out) node.nodeValue = rec.orig;
      if (rec) uiTextSrc.delete(node);
      return;
    }
    var src = rec ? rec.orig : raw;
    var key = src.trim();
    if (!key) return;
    var hit = map[key];
    if (!hit) {
      // 外文→外文：上一语言翻过、这一语言没有词条 —— 必须还原中文原文，
      // 否则旧译文就永远留在那里（用户截图里的「残留」正是这条路径）。
      if (rec && raw === rec.out) { node.nodeValue = rec.orig; uiTextSrc.delete(node); }
      return;
    }
    var lead = src.match(/^\s*/)[0], tail = src.match(/\s*$/)[0];
    var out = lead + hit + tail;
    if (raw !== out) node.nodeValue = out;
    uiTextSrc.set(node, { orig: src, out: out });
  }
  function translateElAttrs(el?,  map?,  isZh?) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    for (var a = 0; a < uiAttrNames.length; a++) {
      var name = uiAttrNames[a];
      if (!el.hasAttribute(name)) continue;
      var raw = el.getAttribute(name);
      var store = uiAttrSrc.get(el);
      if (!store) { store = {}; uiAttrSrc.set(el, store); }
      var rec = store[name];
      if (rec && raw !== rec.out && raw !== rec.orig) rec = null;
      if (isZh) {
        if (rec && raw === rec.out) el.setAttribute(name, rec.orig);
        if (rec) delete store[name];
        continue;
      }
      var src = rec ? rec.orig : raw;
      var hit = map[String(src).trim()];
      if (!hit) {
        // 外文→外文缺词条：还原中文原文，别把上一语言的译文留在属性里。
        if (rec && raw === rec.out) { el.setAttribute(name, rec.orig); delete store[name]; }
        continue;
      }
      var out = hit;
      if (raw !== out) el.setAttribute(name, out);
      store[name] = { orig: src, out: out };
    }
  }
  function translateIn(root?,  map?,  isZh?) {
    if (!root) return;
    if (root.nodeType === 3) { translateTextNode(root, map, isZh); return; }
    if (!root.querySelectorAll) return;
    translateElAttrs(root, map, isZh);
    // 5 = SHOW_ELEMENT(1) | SHOW_TEXT(4)；避免引用 NodeFilter 触发 lint no-undef。
    var walker = document.createTreeWalker(root, 5, {
      acceptNode: function (node?) {
        if (node.nodeType === 1) {
          if (UI_SKIP_TAGS[node.tagName]) return 2; // FILTER_REJECT
          return 3; // FILTER_SKIP
        }
        return 1; // FILTER_ACCEPT
      }
    });
    var n, els = [];
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) translateTextNode(n, map, isZh);
      else els.push(n);
    }
    Array.prototype.forEach.call(root.querySelectorAll('[placeholder],[title],[aria-label],[alt]'), function (el?) {
      translateElAttrs(el, map, isZh);
    });
  }
  function translateAllChrome() {
    var isZh = uiLangCode() === 'zh-CN';
    var map = uiDict();
    if (!isZh && !map) return;
    for (var i = 0; i < UI_LANG_ROOTS.length; i++) {
      var root = document.getElementById(UI_LANG_ROOTS[i]);
      if (root) translateIn(root, map, isZh);
    }
  }
  var uiPendingRoots: any[] = [];
  function nearestUiRoot(node?) {
    var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
    while (el) {
      if (el.id && UI_LANG_ROOTS.indexOf(el.id) >= 0) return el;
      el = el.parentElement;
    }
    return null;
  }
  function scheduleUiTranslate(root?) {
    if (root && uiPendingRoots.indexOf(root) < 0) uiPendingRoots.push(root);
    if (uiTranslateTick) return;
    uiTranslateTick = requestAnimationFrame(function () {
      uiTranslateTick = 0;
      var list = uiPendingRoots; uiPendingRoots = [];
      var isZh = uiLangCode() === 'zh-CN';
      var map = uiDict();
      if (!isZh && !map) return;
      for (var i = 0; i < list.length; i++) {
        try { translateIn(list[i], map, isZh); } catch (e) {}
      }
    });
  }
  function ensureUiObserver() {
    if (uiObserver || typeof MutationObserver === 'undefined') return uiObserver;
    try {
      uiObserver = new MutationObserver(function (records?) {
        for (var i = 0; i < records.length; i++) {
          var t = records[i].target;
          if (t && t.nodeType === 1 && t.closest && t.closest('#chat')) continue;
          var root = nearestUiRoot(t);
          if (root) scheduleUiTranslate(root);
        }
      });
      for (var i = 0; i < UI_LANG_ROOTS.length; i++) {
        var root = document.getElementById(UI_LANG_ROOTS[i]);
        if (root) uiObserver.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: uiAttrNames });
      }
    } catch (e) {}
    return uiObserver;
  }
  // 动态拼出来的文案（版本号、上下文统计、抽屉日期、原生底栏标签）不在
  // DOM 字典的覆盖范围里，切语言时必须各自重刷一遍，否则就是用户看到的残留。
  function refreshDynamicI18n() {
    try { if (window.piRefreshVersionLabels) window.piRefreshVersionLabels(); } catch (e) {}
    try { renderStats(); } catch (e) {}
    // 抽屉开着时重画整张列表（含日期分组、状态胶囊、行操作）；关着也要刷一遍
    // 已存在的行，否则下次打开前那批旧文案会留在 DOM 里。
    try { if (!$('drawer').classList.contains('hidden')) renderDrawerRecent(); } catch (e) {}
    try { syncDrawerRunningMarks(); } catch (e) {}
    try { if (!$('modelSheet').classList.contains('hidden')) renderModelList(); } catch (e) {}
    try { renderSlotChips(); } catch (e) {}
    try { updateThinkChip(); } catch (e) {}
    try { applyAccessChip(); } catch (e) {}
    try { if (typeof renderUpdateInfo === 'function') renderUpdateInfo(); } catch (e) {}
    try { syncDockLabels(); } catch (e) {}
  }
  // 原生底栏的四个标签由 Compose 绘制，DOM 翻译够不着：按当前语言整组下发。
  var DOCK_LABELS = {
    'zh-CN': ['对话', '用量', '收藏', '设置'],
    'zh-TW': ['對話', '用量', '收藏', '設定'],
    'en': ['Chat', 'Usage', 'Saved', 'Settings'],
    'ja': ['チャット', '使用量', '保存', '設定'],
    'ko': ['대화', '사용량', '저장', '설정'],
    'fr': ['Chat', 'Usage', 'Favoris', 'Réglages'],
    'ru': ['Чат', 'Расход', 'Избранное', 'Настройки'],
    'es': ['Chat', 'Uso', 'Guardados', 'Ajustes'],
    'ar': ['محادثة', 'الاستخدام', 'المحفوظات', 'الإعدادات']
  };
  function syncDockLabels() {
    var labels = DOCK_LABELS[uiLangCode()] || DOCK_LABELS['zh-CN'];
    try { if (bridge && bridge.dockLabels) bridge.dockLabels(labels.join('|')); } catch (e) {}
    // HTML 底栏（原生不可用时的兜底）同步更新
    try {
      var items = document.querySelectorAll('#dock .dock-item .dock-label');
      for (var i = 0; i < items.length && i < labels.length; i++) items[i].textContent = labels[i];
    } catch (e) {}
  }
  function applyUiLang() {
    var lang = uiLang();
    try { document.documentElement.setAttribute('lang', lang); } catch (e) {}
    try { document.documentElement.setAttribute('dir', lang === 'ar-SA' ? 'rtl' : 'ltr'); } catch (e) {}
    try { document.body.classList.toggle('ui-rtl', lang === 'ar-SA'); } catch (e) {}
    try { renderUiLangPills(); } catch (e) {}
    if (uiLangCode() === 'zh-CN') {
      try { translateAllChrome(); } catch (e) {}
      try { refreshDynamicI18n(); } catch (e) {}
      if (uiObserver) { try { uiObserver.disconnect(); } catch (e) {} uiObserver = null; }
      return;
    }
    ensureI18n(function () {
      try { translateAllChrome(); } catch (e) {}
      try { refreshDynamicI18n(); } catch (e) {}
      try { ensureUiObserver(); } catch (e) {}
    });
  }
  window.piApplyUiLang = applyUiLang;
  window.piTranslate = trText;
  function renderUiLangPills() {
    var cur = uiLang();
    Array.prototype.forEach.call(document.querySelectorAll('[data-ui-lang]'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-ui-lang') === cur);
    });
  }
  var SETTINGS_GROUPS = [
    { id: 'appearance', title: '外观与交互', sub: '主题、强调色、字号、动效、回车键', keys: ['外观'] },
    { id: 'model', title: '模型与对话', sub: '模型、接口、思考强度、子代理、上下文压缩与消息队列', keys: ['模型与思考', '上下文压缩', '消息队列与默认工具'] },
    { id: 'capabilities', title: '能力与扩展', sub: '工具开关、技能、MCP 服务器、第三方扩展', keys: ['能力'] },
    { id: 'permission', title: '权限与确认', sub: '确认档位、bash / 编辑 / 写入确认、全部放行风险', keys: ['权限'] },
    { id: 'prompt', title: '提示词与记忆', sub: '追加提示词、全局 AGENTS.md、长期记忆', keys: ['提示词'] },
    { id: 'usage', title: '用量与后台', sub: '电池优化白名单、每日用量上限、用量与花费', keys: ['后台与电池'] },
    { id: 'language', title: '语言', sub: '界面语言', keys: [] },
    { id: 'data', title: '数据与关于', sub: '工作区、重启、存储与清理、备份恢复、更新与帮助', keys: ['数据与关于'] }
  ];
  function setupSettingsNav() {
    var sheet = $('settingsSheet');
    if (!sheet || sheet._piNavReady) return;
    var scroll = sheet.querySelector('.mi-scroll');
    if (!scroll) return;
    sheet._piNavReady = true;
    var titleEl = sheet.querySelector('.mi-title');
    var subEl = sheet.querySelector('.mi-sub');
    var origSub = subEl ? subEl.textContent : 'Tau';
    var foot = scroll.querySelector('.mi-foot');
    var nodes = Array.prototype.slice.call(scroll.children).filter(function (n?) {
      return n !== foot && n.id !== 'settingsHome' && n.id !== 'settingsPages';
    });
    var buckets: any = {};
    SETTINGS_GROUPS.forEach(function (g?) { buckets[g.id] = []; });
    var curKey = '';
    var keyMap: any = {};
    SETTINGS_GROUPS.forEach(function (g?) { g.keys.forEach(function (k?) { keyMap[k] = g.id; }); });
    var fallback: any[] = [];
    nodes.forEach(function (n?) {
      if (n.classList && n.classList.contains('mi-sec')) curKey = String(n.textContent || '').trim();
      if (n.classList && n.classList.contains('mi-sec') && keyMap[curKey]) {
        buckets[keyMap[curKey]].push(n);
        n._piBucket = keyMap[curKey];
        return;
      }
      if (n._piBucket) { buckets[n._piBucket].push(n); return; }
      if (curKey && keyMap[curKey]) {
        n._piBucket = keyMap[curKey];
        buckets[keyMap[curKey]].push(n);
      } else {
        fallback.push(n);
      }
    });
    var home = document.createElement('div');
    home.id = 'settingsHome';
    home.className = 'settings-home';
    // 搜索按需展开：默认收起，点头部搜索按钮才出现输入框（Eta 设置页语义）。
    // 索引范围与命中跳转逻辑不变，只是不再常驻一个输入框。
    var sbox = document.createElement('label');
    sbox.className = 'settings-search search-collapsed';
    sbox.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-search"></use></svg>' +
      '<input id="settingsSearchInput" placeholder="搜索设置项" autocomplete="off" spellcheck="false">';
    home.appendChild(sbox);
    var sres = document.createElement('div');
    sres.id = 'settingsSearchResults';
    sres.className = 'settings-search-results hidden';
    home.appendChild(sres);
    var sinp = sbox.querySelector('input');
    function settingsRowText(row?) {
      var b = row.querySelector('b');
      var s = row.querySelector('small');
      return String((b ? b.textContent : '') + ' ' + (s ? s.textContent : '')).toLowerCase();
    }
    function runSettingsSearch() {
      var q = String(sinp.value || '').trim().toLowerCase();
      // 一级菜单：按分类行文字过滤卡片。
      Array.prototype.forEach.call(home.querySelectorAll('.settings-cat-card'), function (card?) {
        var any = false;
        Array.prototype.forEach.call(card.querySelectorAll('.settings-cat-row'), function (row?) {
          var hit = !q || String(row.textContent || '').toLowerCase().indexOf(q) >= 0;
          row.classList.toggle('hidden', !hit);
          if (hit) any = true;
        });
        card.classList.toggle('hidden', !any);
      });
      // 二级菜单：把每个二级页里的 .mi-row 也纳入搜索，命中项点一下直接跳过去。
      sres.innerHTML = '';
      sres.classList.toggle('hidden', !q);
      if (!q) return;
      var pagesEl = $('settingsPages');
      if (!pagesEl) return;
      var shown = 0;
      var subpages = pagesEl.querySelectorAll('.settings-subpage');
      SETTINGS_GROUPS.forEach(function (g?) {
        var page = null;
        for (var si = 0; si < subpages.length; si++) {
          if (subpages[si].getAttribute('data-page') === g.id) { page = subpages[si]; break; }
        }
        if (!page) return;
        Array.prototype.forEach.call(page.querySelectorAll('.mi-row'), function (row?) {
          if (shown >= 40) return;
          if (row.classList.contains('mi-actions-row')) return;
          var text = settingsRowText(row);
          if (!text.trim() || text.indexOf(q) < 0) return;
          var b = row.querySelector('b');
          var sm = row.querySelector('small');
          var item = document.createElement('button');
          item.type = 'button';
          item.className = 'mi-row settings-search-hit';
          var main = document.createElement('span');
          main.className = 'mi-row-main';
          var bb = document.createElement('b'); bb.textContent = b ? b.textContent : '';
          var ss = document.createElement('small');
          ss.textContent = g.title + (sm && sm.textContent ? ' · ' + sm.textContent : '');
          main.appendChild(bb); main.appendChild(ss);
          var ch = document.createElement('span'); ch.className = 'mi-chev'; ch.textContent = '›';
          item.appendChild(main); item.appendChild(ch);
          item.addEventListener('click', function () {
            sinp.value = '';
            runSettingsSearch();
            showPage(g.id);
            setTimeout(function () {
              try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { try { row.scrollIntoView(); } catch (e2) {} }
              row.classList.add('search-hit');
              setTimeout(function () { row.classList.remove('search-hit'); }, 1800);
            }, 60);
          });
          sres.appendChild(item);
          shown++;
        });
      });
      if (!shown) {
        var empty = document.createElement('div');
        empty.className = 'settings-search-empty';
        empty.textContent = trText('没有找到设置项');
        sres.appendChild(empty);
      }
    }
    sinp.addEventListener('input', runSettingsSearch);
    // 头部搜索按钮：展开输入框并聚焦；再点一次收起并清掉筛选。
    function setSearchOpen(open?) {
      sbox.classList.toggle('search-collapsed', !open);
      sheet.classList.toggle('settings-searching', !!open);
      if (open) {
        try { sinp.focus(); } catch (e) {}
      } else {
        sinp.value = '';
        runSettingsSearch();
        try { sinp.blur(); } catch (e) {}
      }
    }
    var sToggle = $('settingsSearchToggle');
    if (sToggle) {
      sToggle.addEventListener('click', function () {
        setSearchOpen(sbox.classList.contains('search-collapsed'));
      });
    }
    sheet._piSetSearchOpen = setSearchOpen;
    // Esc / 清空后收起：搜索是临时状态，不该常驻占一行。
    sinp.addEventListener('keydown', function (ev?) {
      if (ev.key === 'Escape') { ev.preventDefault(); setSearchOpen(false); }
    });
    // 分组卡片（像小米设置的多个白卡分组）：核心能力 / 外观语言 / 提示词与数据
    var CARD_GROUPS = [['appearance', 'language'], ['model', 'capabilities', 'permission', 'prompt'], ['usage', 'data']];
    var CAT_ICONS = { appearance: 'i-sun', model: 'i-cpu', capabilities: 'i-toggle', permission: 'i-shield',
      prompt: 'i-pencil', usage: 'i-chart', language: 'i-globe', data: 'i-folder' };
    var byId: any = {};
    SETTINGS_GROUPS.forEach(function (g?) { byId[g.id] = g; });
    CARD_GROUPS.forEach(function (ids?) {
      var catCard = document.createElement('div');
      catCard.className = 'mi-card settings-cat-card';
      ids.forEach(function (id?) {
        var g = byId[id];
        if (!g) return;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'mi-row settings-cat-row';
        b.setAttribute('data-settings-page', g.id);
        var ico = document.createElement('span');
        ico.className = 'mi-ico';
        ico.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#' + (CAT_ICONS[g.id] || 'i-apps') + '"></use></svg>';
        var main = document.createElement('span');
        main.className = 'mi-row-main';
        var bb = document.createElement('b'); bb.textContent = trText(g.title);
        var sm = document.createElement('small'); sm.textContent = trText(g.sub);
        main.appendChild(bb); main.appendChild(sm);
        var ch = document.createElement('span'); ch.className = 'mi-chev'; ch.textContent = '›';
        b.appendChild(ico); b.appendChild(main); b.appendChild(ch);
        catCard.appendChild(b);
      });
      home.appendChild(catCard);
    });
    if (fallback.length) {
      var fc = document.createElement('div');
      fc.className = 'mi-card';
      fallback.forEach(function (n?) { fc.appendChild(n); });
      home.appendChild(fc);
    }
    var pages = document.createElement('div');
    pages.id = 'settingsPages';
    SETTINGS_GROUPS.forEach(function (g?) {
      var p = document.createElement('div');
      p.className = 'settings-subpage hidden';
      p.setAttribute('data-page', g.id);
      (buckets[g.id] || []).forEach(function (n?) { p.appendChild(n); });
      if (g.id === 'language') {
        var isec = document.createElement('div'); isec.className = 'mi-sec'; isec.textContent = '界面语言';
        var icard = document.createElement('div'); icard.className = 'mi-card';
        var irow = document.createElement('div'); irow.className = 'mi-row';
        var imain = document.createElement('span'); imain.className = 'mi-row-main';
        var ib = document.createElement('b'); ib.textContent = '界面语言';
        var ismall = document.createElement('small'); ismall.textContent = '切换后立即生效；只翻译界面文案，聊天内容与模型输出不变';
        imain.appendChild(ib); imain.appendChild(ismall); irow.appendChild(imain);
        icard.appendChild(irow);
        var igrid = document.createElement('div'); igrid.className = 'lang-grid';
        UI_LANG_LIST.forEach(function (lg?) {
          var lb = document.createElement('button');
          lb.type = 'button'; lb.className = 'lang-pill'; lb.setAttribute('data-ui-lang', lg.tag);
          if (lg.flag) {
            var fl = document.createElement('span');
            fl.className = 'lang-flag';
            // emoji 是纯文本，用 textContent，不走 innerHTML。
            fl.textContent = lg.flag;
            lb.appendChild(fl);
          }
          var nm = document.createElement('span'); nm.textContent = lg.name;
          var sb = document.createElement('small'); sb.textContent = lg.sub;
          lb.appendChild(nm); lb.appendChild(sb);
          lb.addEventListener('click', function () {
            try { localStorage.setItem('tau.uiLang', lg.tag); } catch (e) {}
            applyUiLang();
            toast(trTpl('界面语言已切换为 {lang}', { lang: lg.name }));
          });
          igrid.appendChild(lb);
        });
        icard.appendChild(igrid);
        p.appendChild(isec); p.appendChild(icard);
      }
      pages.appendChild(p);
    });
    scroll.insertBefore(pages, scroll.firstChild);
    scroll.insertBefore(home, scroll.firstChild);
    if (foot) scroll.appendChild(foot);
    function pageById(id?) {
      for (var i = 0; i < SETTINGS_GROUPS.length; i++) if (SETTINGS_GROUPS[i].id === id) return SETTINGS_GROUPS[i];
      return null;
    }
    function showPage(id?) {
      var g = pageById(id);
      Array.prototype.forEach.call(pages.children, function (p?) {
        p.classList.toggle('hidden', !g || p.getAttribute('data-page') !== g.id);
        // 二级页顶部的大标题已经是分类名了，再留一行「模型与思考」就是重复。
        // 首个 .mi-sec 是分组标题，只在首页有意义；二级页里隐藏它。
        if (g) {
          var firstSec = p.querySelector('.mi-sec');
          if (firstSec) firstSec.classList.add('subpage-hide-sec');
        }
      });
      home.classList.toggle('hidden', !!g);
      // 进二级页时收起搜索：搜索只作用于首页分类与命中跳转。
      if (g) setSearchOpen(false);
      // 标题与副标题走字典，切外文后进入二级页不会留下中文。
      if (titleEl) titleEl.textContent = g ? trText(g.title) : trText('设置');
      if (subEl) subEl.textContent = g ? trText(g.sub) : origSub;
      scroll.scrollTop = 0;
      sheet._piSettingsPage = g ? g.id : '';
      sheet.classList.toggle('subpage', !!g);
      try { refreshOldSettings(); } catch (e) {}
      try { applyUiLang(); } catch (e) {}
    }
    home.addEventListener('click', function (ev?) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-settings-page]') : null;
      if (b) showPage(b.getAttribute('data-settings-page'));
    });
    sheet._piShowSettingsPage = showPage;
  }
  function settingsGoBack() {
    var sheet = $('settingsSheet');
    if (!sheet) return false;
    if (sheet._piSettingsPage && sheet._piShowSettingsPage) {
      sheet._piShowSettingsPage('');
      return true;
    }
    return false;
  }

  function openSettings(section?) {
    closeDrawer();
    closeProjectSheet(true);
    closeBookmarks(true);
    closeUsage(true);
    document.body.classList.add('settings-open');
    document.body.classList.remove('settings-picker-open');
    try { setupSettingsNav(); } catch (e) {}
    setDock('settings', true);
    // Show the page first so its entrance animation owns the first frame;
    // the heavy settings refresh runs a beat later instead of blocking it.
    var ss = $('settingsSheet');
    $('settingsScrim').classList.add('hidden');
    if (ss) {
      ss.classList.add('hidden');
      void ss.offsetWidth;
      ss.classList.remove('hidden');
    }
    setTimeout(function () {
      try {
        var ss2 = $('settingsSheet');
        if (ss2 && ss2._piShowSettingsPage) ss2._piShowSettingsPage(section && SETTINGS_GROUPS.some(function (g?) { return g.id === section; }) ? section : '');
      } catch (e) {}
      // The original MIUI-style settings page is the one users know; the newer
      // generated settings screen stays loaded only for its pickers.
      $('setModel').textContent = S.model ? (S.model.name || S.model.id) : '未选择';
      // 设置里「工作区」要显示工作区根目录，不是当前任务的子文件夹
      try {
        var wsFull = bridge && bridge.workspaceRootPath ? bridge.workspaceRootPath() : (bridge && bridge.workspacePath ? bridge.workspacePath() : '');
        $('setWorkspace').textContent = shortPath(wsFull);
        $('setWorkspace').title = wsFull;
      } catch (e) { $('setWorkspace').textContent = ''; }
      applyTheme(currentThemeMode());
      applyAccent(currentAccent());
      applyChatFont(currentChatFont());
      loadPiSettings();
      saveSchedules(getSchedules());
      refreshOldSettings();
    }, 60);
  }
  function closeSettings(keepDock?) {
    $('settingsScrim').classList.add('hidden');
    $('settingsSheet').classList.add('hidden');
    document.body.classList.remove('settings-open');
    document.body.classList.remove('settings-picker-open');
    try { if (window.miuixSettings) window.miuixSettings.close(); } catch (e) {}
    if (!keepDock) setDock('chat');
  }

  function closeSessions() {
    hideSheetLayer($('sessionSheet'), $('sessionScrim'));
  }

  // ---------------- notifications / outline / extension status ----------------
  var NOTICE_KEY = 'tau.notices';
  function loadNotices() {
    var arr: any[] = [];
    try { arr = JSON.parse(localStorage.getItem(NOTICE_KEY) || '[]'); } catch (e) { arr = []; }
    return Array.isArray(arr) ? arr : [];
  }
  function saveNotices(arr?) {
    try { localStorage.setItem(NOTICE_KEY, JSON.stringify(arr.slice(-60))); } catch (e) {}
  }
  function addNotification(text?,  kind?) {
    text = String(text || '').trim();
    if (!text || noticeNoise(text)) return;
    var arr = loadNotices();
    var now = Date.now();
    // Interleaved providers repeat the same line with other lines in between;
    // coalesce by text over a longer window instead of only adjacent dupes.
    for (var i = arr.length - 1; i >= 0 && i >= arr.length - 40; i--) {
      if (arr[i].text === text && now - arr[i].t < 60000) {
        arr[i].n = (Number(arr[i].n) || 1) + 1;
        arr[i].t = now;
        saveNotices(arr);
        updateNoticeBadge();
        return;
      }
    }
    arr.push({ t: now, text: text, kind: kind || 'info', n: 1 });
    saveNotices(arr);
    updateNoticeBadge();
  }
  function updateNoticeBadge() {
    var b = $('noticeBadge');
    if (!b) return;
    var seen = 0;
    try { seen = Number(localStorage.getItem('tau.notices.seen') || 0); } catch (e) { seen = 0; }
    var n = loadNotices().filter(function (x?) { return x.t > seen; }).length;
    b.textContent = n > 9 ? '9+' : (n ? String(n) : '');
    b.classList.toggle('hidden', !n);
  }
  function noticeFilter() {
    try { return localStorage.getItem('tau.notices.filter') || 'all'; } catch (e) { return 'all'; }
  }
  function noticeMatches(n?,  f?) {
    if (f === 'error') return n.kind === 'error';
    if (f === 'task') return /后台|任务|子代理|完成|排队/.test(String(n.text || ''));
    return true;
  }
  function openNotices() {
    closeDrawer();
    var box = $('noticeList');
    var f = noticeFilter();
    var fbar = $('noticeFilters');
    if (fbar) Array.prototype.forEach.call(fbar.querySelectorAll('[data-nf]'), function (b?) {
      b.classList.toggle('on', b.getAttribute('data-nf') === f);
    });
    var arr = loadNotices().slice().reverse().filter(function (n?) { return noticeMatches(n, f); });
    box.innerHTML = '';
    if (!arr.length) {
      var e = document.createElement('div');
      e.className = 'notice-empty';
      e.textContent = '还没有通知。扩展消息和后台会话提醒会出现在这里。';
      box.appendChild(e);
    } else {
      arr.forEach(function (n?) {
        var row = document.createElement('div');
        row.className = 'notice-item' + (n.kind === 'error' ? ' err' : n.kind === 'warning' ? ' warn' : '');
        var t = document.createElement('span');
        t.className = 'notice-time';
        try { t.textContent = new Date(n.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { t.textContent = ''; }
        var x = document.createElement('span');
        x.className = 'notice-text';
        x.textContent = n.text + (Number(n.n) > 1 ? '  ×' + n.n : '');
        row.appendChild(t); row.appendChild(x);
        box.appendChild(row);
      });
    }
    try { localStorage.setItem('tau.notices.seen', String(Date.now())); } catch (e) {}
    updateNoticeBadge();
    showSheetLayer($('noticeSheet'), $('noticeScrim'));
  }
  function closeNotices() { hideSheetLayer($('noticeSheet'), $('noticeScrim')); }

  function updateTaskBadge() {
    var b = $('taskBadge');
    if (!b) return;
    var n = collectTaskItems().length;
    b.textContent = n > 9 ? '9+' : (n ? String(n) : '');
    b.classList.toggle('hidden', !n);
  }
  var TASK_COLLAPSE_KEY = 'tau.tasks.collapsed.v1';
  var taskTickTimer = null;
  var taskStripSig = '';

  function fmtElapsed(ms?) {
    var s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
    return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  }
  function taskCollapsed() {
    try { return localStorage.getItem(TASK_COLLAPSE_KEY) === '1'; } catch (e) { return false; }
  }
  function setTaskCollapsed(v?) {
    try { localStorage.setItem(TASK_COLLAPSE_KEY, v ? '1' : '0'); } catch (e) {}
    taskStripSig = '';
    try { renderTaskStrip(true); } catch (e) {}
  }
  function taskActive(t?) {
    return t && t.state !== 'done' && t.state !== 'error' && t.state !== 'stopped';
  }
  // Leaf-level background work: each running sub-agent row, or the slot's own
  // turn when it is not running a sub-agent batch.
  function collectTaskItems() {
    var out: any[] = [];
    for (var i = 0; i < SLOT_MAX; i++) {
      var sl = slots[i];
      // Only real background work belongs here: sub-agent jobs and tools the
      // runtime marks as background. A chat turn that is merely streaming is
      // not a background task and must not show up as one.
      var subs = (sl.subagentTasks || []).filter(taskActive);
      subs.forEach(function (t?) {
        out.push({
          key: 's' + i + '-' + t.index,
          kind: 'sub',
          slot: i,
          index: t.index,
          runId: t.runId || sl.subagentRunId || '',
          title: cleanToolSummary(t.title, 64) || ('子任务 ' + (t.index + 1)),
          detail: t.state === 'stopping' ? '停止中' : (cleanToolSummary(t.detail, 96) || '运行中'),
          startedAt: t.startedAt || sl.turnStartedAt || Date.now(),
          stopping: t.state === 'stopping'
        });
      });
      (sl.backgroundTasks || []).forEach(function (t?) {
        out.push({
          key: 'b' + i + '-' + t.id,
          kind: 'bg',
          slot: i,
          title: cleanToolSummary(t.title, 64) || t.name || '后台任务',
          detail: cleanToolSummary(t.detail, 96) || '运行中',
          startedAt: t.startedAt || Date.now()
        });
      });
    }
    return out;
  }

  function stopTaskItem(it?) {
    if (!it) return;
    if (it.kind === 'sub') {
      var sl = slots[it.slot];
      var t: any = null;
      (sl.subagentTasks || []).forEach(function (x?) { if (x.index === it.index) t = x; });
      var sent = false;
      try {
        if (it.runId && bridge && bridge.cancelSubagent) sent = !!bridge.cancelSubagent(it.runId, it.index);
      } catch (e) {}
      if (t) { t.state = 'stopping'; t.detail = '停止中'; }
      if (!sent) {
        // Older plugin or the child has not registered yet: aborting this
        // slot's turn cancels the whole sub-agent batch (fail safe).
        try { sendCmdTo(it.slot, 'abort'); } catch (e) {}
        toast('已停止该子代理所在的一轮');
      } else {
        toast('正在停止「' + it.title + '」');
      }
      try { renderTaskStrip(true); } catch (e) {}
      return;
    }
    try { sendCmdTo(it.slot, 'abort'); } catch (e) {}
    addNotice('正在停止「' + it.title + '」…');
    try { renderTaskStrip(true); } catch (e) {}
  }

  function taskRowEl(it?,  compact?) {
    var row = document.createElement('div');
    row.className = 'tp-row' + (it.kind === 'sub' ? ' sub' : it.kind === 'bg' ? ' bg' : '') + (it.stopping ? ' stopping' : '');
    var kind = document.createElement('span');
    kind.className = 'tp-kind';
    kind.textContent = it.kind === 'sub' ? '子代理' : it.kind === 'bg' ? '后台' : '会话';
    var main = document.createElement('span');
    main.className = 'tp-main';
    var name = document.createElement('span');
    name.className = 'tp-name';
    name.textContent = it.title;
    var detail = document.createElement('span');
    detail.className = 'tp-detail';
    detail.textContent = it.detail || '';
    main.appendChild(name);
    if (!compact) main.appendChild(detail);
    var time = document.createElement('span');
    time.className = 'tp-time';
    time.textContent = fmtElapsed(Date.now() - it.startedAt);
    var stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'tp-stop';
    stop.textContent = it.stopping ? '停止中' : '停止';
    stop.setAttribute('aria-label', '停止 ' + it.title);
    stop.disabled = !!it.stopping;
    stop.addEventListener('click', function (ev?) {
      ev.preventDefault(); ev.stopPropagation();
      stopTaskItem(it);
    });
    row.appendChild(kind);
    row.appendChild(main);
    row.appendChild(time);
    row.appendChild(stop);
    row.addEventListener('click', function () {
      closeTasks();
      if (it.slot !== activeSlot) switchSlot(it.slot);
    });
    return row;
  }

  var taskHideTimer = null;
  function paintTaskTimes(strip?,  items?) {
    var rows = strip.querySelectorAll('.tp-row');
    for (var i = 0; i < rows.length && i < items.length; i++) {
      var t = rows[i].querySelector('.tp-time');
      if (t) t.textContent = fmtElapsed(Date.now() - items[i].startedAt);
    }
  }

  function renderTaskStrip(force?) {
    var strip = $('taskStrip');
    if (!strip) return;
    var items = collectTaskItems();
    var sheet = $('taskSheet');
    var sheetOpen = sheet && !sheet.classList.contains('hidden');
    if (!items.length) {
      if (taskTickTimer) { clearInterval(taskTickTimer); taskTickTimer = null; }
      updateTaskBadge();
      // Keep the card for a beat: starting the next sub-agent or tool flips
      // the item list empty for one frame, which otherwise reads as a blink.
      if (taskHideTimer) return;
      taskHideTimer = setTimeout(function () {
        taskHideTimer = null;
        if (collectTaskItems().length) return;
        strip.innerHTML = '';
        strip.classList.add('hidden');
        taskStripSig = '';
        if (sheetOpen) renderTaskList();
      }, 700);
      return;
    }
    if (taskHideTimer) { clearTimeout(taskHideTimer); taskHideTimer = null; }
    if (!taskTickTimer) {
      taskTickTimer = setInterval(function () {
        try { renderTaskStrip(false); } catch (e) {}
      }, 1000);
    }
    var collapsed = taskCollapsed();
    // Elapsed time is painted in place; only structural changes rebuild the
    // panel, so it does not repaint (and flicker) once per second.
    var sig = collapsed + '|' + items.map(function (it?) {
      return it.key + ':' + it.title + ':' + it.detail;
    }).join('|');
    if (sig === taskStripSig) {
      paintTaskTimes(strip, items);
      return;
    }
    taskStripSig = sig;
    strip.innerHTML = '';
    var panel = document.createElement('div');
    panel.className = 'tp-panel' + (collapsed ? ' collapsed' : '');
    var head = document.createElement('button');
    head.type = 'button';
    head.className = 'tp-head';
    var pulse = document.createElement('span');
    pulse.className = 'tp-pulse';
    var title = document.createElement('span');
    title.className = 'tp-title';
    title.textContent = '后台任务';
    var count = document.createElement('span');
    count.className = 'tp-count';
    count.textContent = String(items.length);
    var chev = document.createElement('span');
    chev.className = 'tp-chev';
    head.appendChild(pulse); head.appendChild(title); head.appendChild(count); head.appendChild(chev);
    head.addEventListener('click', function () { setTaskCollapsed(!collapsed); });
    panel.appendChild(head);
    var rows = document.createElement('div');
    rows.className = 'tp-rows';
    items.forEach(function (it?) { rows.appendChild(taskRowEl(it, false)); });
    panel.appendChild(rows);
    strip.appendChild(panel);
    strip.classList.remove('hidden');
    paintTaskTimes(strip, items);
    updateTaskBadge();
    if (sheetOpen) renderTaskList();
  }

  function renderTaskList() {
    var box = $('taskList');
    if (!box) return;
    var items = collectTaskItems();
    box.innerHTML = '';
    if (!items.length) {
      var e = document.createElement('div');
      e.className = 'notice-empty';
      e.textContent = '当前没有后台任务或子代理在运行。';
      box.appendChild(e);
      return;
    }
    items.forEach(function (it?) { box.appendChild(taskRowEl(it, false)); });
  }

  function openTasks() {
    closeDrawer();
    renderTaskList();
    updateTaskBadge();
    showSheetLayer($('taskSheet'), $('taskScrim'));
  }
  function closeTasks() { hideSheetLayer($('taskSheet'), $('taskScrim')); }
  function clearNotices() {
    saveNotices([]);
    updateNoticeBadge();
    openNotices();
  }
  function outlineMsgTop(el?) {
    var b = chatScroll.getBoundingClientRect();
    var a = el.getBoundingClientRect();
    return Math.max(0, chatScroll.scrollTop + (a.top - b.top) - 12);
  }
  function outlineSnippet(s?,  n?) {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function openOutline() {
    closeDrawer();
    var box = $("outlineList");
    box.innerHTML = "";
    var host = slots[activeSlot] && slots[activeSlot].container;
    var all = host ? Array.prototype.slice.call(host.children).filter(function (n?) {
      return n.classList && n.classList.contains("msg");
    }) : [];
    // 归成「一轮」= 一条用户消息 + 它之后、下一条用户消息之前的所有助手消息。
    var turns: any[] = [];
    all.forEach(function (n?) {
      if (n.classList.contains("user")) {
        var txtEl = n.querySelector(".bubble-text");
        var txt = String((txtEl && txtEl.textContent) || n.textContent || "").trim();
        turns.push({ el: n, text: txt, bots: [] });
      } else if (turns.length) {
        turns[turns.length - 1].bots.push(n);
      }
    });
    if (!turns.length) {
      var e = document.createElement("div");
      e.className = "notice-empty";
      e.textContent = "这个会话还没有你的消息。";
      box.appendChild(e);
      showSheetLayer($("outlineSheet"), $("outlineScrim"));
      return;
    }
    // 当前滚动位置落在哪一轮，打开时高亮那一条。
    var curIdx = 0;
    try {
      var st = chatScroll.scrollTop + 90;
      for (var oi = 0; oi < turns.length; oi++) {
        if (outlineMsgTop(turns[oi].el) <= st) curIdx = oi;
      }
    } catch (err) {}
    turns.forEach(function (t?,  i?) {
      var reply = "", nReply = 0, nTool = 0, nCode = 0;
      t.bots.forEach(function (bot?) {
        if (String(bot.textContent || "").trim()) nReply++;
        var txts = bot.querySelectorAll(".text");
        for (var k = 0; k < txts.length; k++) {
          if (reply) break;
          var s0 = String(txts[k].textContent || "").trim();
          if (s0) reply = s0;
        }
        nTool += bot.querySelectorAll(".tool").length;
        nCode += bot.querySelectorAll(".text pre").length;
      });
      var b = document.createElement("button");
      b.className = "outline-item" + (i === curIdx ? " on" : "");
      b.type = "button";
      if (i === curIdx) b.setAttribute("aria-current", "true");
      var n = document.createElement("span");
      n.className = "outline-num";
      n.textContent = String(i + 1);
      var main = document.createElement("span");
      main.className = "outline-main";
      var t1 = document.createElement("span");
      t1.className = "outline-text";
      t1.textContent = outlineSnippet(t.text, 140) || "（空消息）";
      main.appendChild(t1);
      if (reply) {
        var t2 = document.createElement("span");
        t2.className = "outline-reply";
        t2.textContent = "Pi：" + outlineSnippet(reply, 90);
        main.appendChild(t2);
      }
      var meta = document.createElement("span");
      meta.className = "outline-meta";
      var bits: any[] = [];
      if (!t.bots.length) {
        meta.classList.add("pending");
        bits.push("等待回复");
      } else {
        if (nReply) bits.push(nReply + " 条回复");
        if (nTool) bits.push(nTool + " 次工具调用");
        if (nCode) bits.push(nCode + " 段代码");
        if (!bits.length) bits.push("已回复");
      }
      meta.textContent = bits.join(" · ");
      main.appendChild(meta);
      var go = document.createElement("span");
      go.className = "outline-go";
      go.textContent = "›";
      b.appendChild(n); b.appendChild(main); b.appendChild(go);
      b.addEventListener("click", function () {
        closeOutline();
        followBottom = false;
        updateJumpButton();
        var top = outlineMsgTop(t.el);
        try { chatScroll.scrollTo({ top: top, behavior: "smooth" }); } catch (e2) { chatScroll.scrollTop = top; }
      });
      box.appendChild(b);
    });
    showSheetLayer($("outlineSheet"), $("outlineScrim"));
  }
  function closeOutline() { hideSheetLayer($('outlineSheet'), $('outlineScrim')); }

  // ---------------- storage ----------------
  function openStorage() {
    // Keep the settings page behind the sheet so closing it returns there.
    showSheetLayer($('storageSheet'), $('storageScrim'));
    setTimeout(loadStorage, 40);
  }
  function closeStorage() { hideSheetLayer($('storageSheet'), $('storageScrim')); }
  function openHelp() {
    showSheetLayer($('helpSheet'), $('helpScrim'));
  }
  function closeHelp() { hideSheetLayer($('helpSheet'), $('helpScrim')); }

  // ---------------- 更新 ----------------
  // 版本号全部来自 bridge.appInfo()（versionName/versionCode 与内置 usr 里的
  // Pi 运行时 package.json），页面里不写死任何版本，Pi 升级后这里自动跟着变。
  var UPDATE_AUTO_KEY = 'tau.update.autoCheck';
  var UPDATE_RELEASES = 'https://github.com/sovoyf999/Tau/releases';
  var updState: any = { info: null, result: null, checking: false, downloading: false, autoTimer: 0, checkTimer: 0, downloadTimer: 0 };
  // Pi 运行时独立更新：和 APK 完全分开，走运行时自带的 npm。
  var piUpdState = { installed: '', previous: '', canRollback: false, latest: '', busy: false, checked: false };
  // 运行时包里的 Pi 版本。单独更新之后，这个值只代表「随 APK 打包的那份」。
  var PI_BUNDLED = '';

  function updateAutoOn() {
    try { return localStorage.getItem(UPDATE_AUTO_KEY) !== '0'; } catch (e) { return true; }
  }
  function setUpdateAutoPref(on?) {
    try { localStorage.setItem(UPDATE_AUTO_KEY, on ? '1' : '0'); } catch (e) {}
  }
  function updSetMsg(text?,  kind?) {
    var el = $('updMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'upd-msg' + (kind ? ' ' + kind : '');
  }
  function updSetProgress(text?) {
    var el = $('updProgress');
    if (el) el.textContent = text || '';
  }
  function updShowActions(on?) {
    var row = $('updActionsRow');
    if (row) row.classList.toggle('hidden', !on);
    if (!on) updSetProgress('');
  }
  function updDate(iso?) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    function p(n?) { return n < 10 ? '0' + n : String(n); }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function renderUpdateInfo() {
    var info = null;
    try { info = JSON.parse(bridge.appInfo ? bridge.appInfo() : '{}'); } catch (e) { info = null; }
    if (!info || typeof info !== 'object') info = {};
    updState.info = info;
    var av = $('updAppVer');
    if (av) {
      av.textContent = info.versionName
        ? info.versionName + (info.versionCode ? '（' + info.versionCode + '）' : '')
        : '版本未知';
    }
    var as = $('updAppState');
    if (as) { as.textContent = '已安装'; as.className = 'upd-state ok'; }
    var rv = $('updRuntimeVer');
    if (rv) {
      if (info.piVersion) rv.textContent = 'Pi ' + info.piVersion;
      else if (info.piVersionState === 'unreadable') rv.textContent = '版本文件读不出来';
      else rv.textContent = '未检测到';
    }
    if (info.piVersion) PI_BUNDLED = String(info.piVersion);
    var rs = $('updRuntimeState');
    if (rs) rs.textContent = '随应用打包';
    refreshPiRuntime();
    var sw = $('updAutoCheck');
    if (sw) setSwitch(sw, updateAutoOn());
    var hint = $('setUpdateHint');
    if (hint) {
      hint.textContent = (info.versionName ? trText('版本') + ' ' + info.versionName : trText('版本与运行时'))
        + (info.piVersion ? ' · Pi ' + info.piVersion : '')
        + ' · ' + trText('更新日志与下载');
    }
    return info;
  }

  function openUpdate() {
    showSheetLayer($('updateSheet'), $('updateScrim'));
    renderUpdateInfo();
    // 重新打开时把上次残留的按钮状态理顺：没在下载就别再显示「下载中…」，
    // 没在检查就别再显示「检查中…」，否则关一次再开就点不动了。
    var cbtn = $('updCheck');
    if (cbtn && !updState.checking) { cbtn.disabled = false; cbtn.textContent = '检查更新'; }
    var dbtn = $('updDownload');
    if (dbtn && !updState.downloading) { dbtn.disabled = false; dbtn.textContent = '下载并安装'; }
    if (updState.result) applyUpdateResult(updState.result, true);
    // Pi 运行时那几颗按钮同理：装在后台跑着的时候别把「更新中…」复位掉。
    if (!piUpdState.busy) {
      var pcb = $('updPiCheck');
      if (pcb) pcb.textContent = '检查 Pi 新版本';
      piUpdBusy(false);
      renderPiRuntime();
    }
  }
  function closeUpdate() { hideSheetLayer($('updateSheet'), $('updateScrim')); }

  // ---------------- Pi 运行时独立更新 ----------------
  // Pi 本体迭代快，不该为了它整包换 APK。这里用运行时自带的 npm 直接装新版本
  // （原生侧 PiUpdater：暂存 → 校验 → 换目录 → 可回退），APK 里的 usr.zip 只是
  // 出厂那一份。装完自动重启 Pi 会话，让新版本立刻生效。
  function piUpdMsg(text?,  kind?) {
    var row = $('updPiMsgRow');
    var el = $('updPiMsg');
    if (row) row.classList.toggle('hidden', !text);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'upd-msg' + (kind ? ' ' + kind : '');
  }
  /** 进度条：pct < 0 表示不确定进度（一直转），>=0 显示百分比。 */
  function piUpdBar(pct?) {
    var row = $('updPiBarRow');
    var fill = $('updPiBarFill');
    var label = $('updPiBarPct');
    if (!row || !fill) return;
    var on = pct != null && pct >= 0;
    row.classList.toggle('hidden', pct == null);
    row.classList.toggle('indeterminate', !on);
    if (!on) {
      fill.style.width = '35%';
      if (label) label.textContent = '';
      return;
    }
    var v = Math.max(0, Math.min(100, Math.round(pct)));
    fill.style.width = v + '%';
    if (label) label.textContent = v + '%';
  }

  function piUpdBusy(on?,  label?) {
    piUpdState.busy = !!on;
    ['updPiCheck', 'updPiUpdate', 'updPiRollback'].forEach(function (id?) {
      var b = $(id);
      if (b) b.disabled = !!on;
    });
    var u = $('updPiUpdate');
    if (u && label) u.textContent = label;
    else if (u && !on) u.textContent = '更新 Pi';
  }

  /** 把原生侧的安装状态画到「Pi 运行时」那一行上。 */
  function renderPiRuntime() {
    var rv = $('updRuntimeVer');
    var rs = $('updRuntimeState');
    var rb = $('updPiRollback');
    var ub = $('updPiUpdate');
    if (rb) rb.classList.toggle('hidden', !piUpdState.canRollback);
    var cur = piUpdState.installed || '';
    if (rv) {
      if (!cur) rv.textContent = '未检测到';
      else if (PI_BUNDLED && cur !== PI_BUNDLED) rv.textContent = 'Pi ' + cur + '（已单独更新）';
      else rv.textContent = 'Pi ' + cur;
    }
    if (rs) {
      if (piUpdState.busy) { rs.textContent = '更新中'; rs.className = 'upd-state'; }
      else if (piUpdState.latest && cur && cmpVersion(piUpdState.latest, cur) > 0) {
        rs.textContent = '有新版本';
        rs.className = 'upd-state new';
      } else if (piUpdState.checked) {
        rs.textContent = '已是最新';
        rs.className = 'upd-state ok';
      } else {
        rs.textContent = PI_BUNDLED && cur !== PI_BUNDLED ? '可回退到 ' + PI_BUNDLED : '随应用打包';
        rs.className = 'upd-state';
      }
    }
    if (ub) {
      var hasNew = !!(piUpdState.latest && cur && cmpVersion(piUpdState.latest, cur) > 0);
      // 没检查过也要让按钮在：整排只剩「检查 Pi 新版本」一颗，用户看不出
      // 这里能更新。没查到新版本时置灰并说明原因，比直接藏起来清楚。
      ub.classList.remove('hidden');
      if (piUpdState.busy) {
        ub.disabled = true;
        ub.textContent = '更新中…';
      } else if (hasNew) {
        ub.disabled = false;
        ub.textContent = '更新到 ' + piUpdState.latest;
      } else {
        ub.disabled = true;
        ub.textContent = '更新 Pi';
      }
    }
  }

  function refreshPiRuntime() {
    var r: any = {};
    try { r = JSON.parse(bridge.piRuntimeInfo ? bridge.piRuntimeInfo() : '{}'); } catch (e) { r = {}; }
    if (r && r.ok) {
      piUpdState.installed = String(r.installed || '');
      piUpdState.previous = String(r.previous || '');
      piUpdState.canRollback = !!r.canRollback;
    }
    renderPiRuntime();
  }

  function checkPiRuntime() {
    if (!bridge.piRuntimeCheckAsync) { piUpdMsg('这个版本的 APK 还不支持单独更新 Pi', 'err'); return; }
    var btn = $('updPiCheck');
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    piUpdMsg('正在查 npm 上的最新版本…', '');
    bridge.piRuntimeCheckAsync();
  }

  window.piRuntimeCheckResult = function (r?) {
    var btn = $('updPiCheck');
    if (btn) { btn.disabled = false; btn.textContent = '检查 Pi 新版本'; }
    if (!r || !r.ok) {
      piUpdMsg('检查失败：' + ((r && r.error) || '连不上 npm'), 'err');
      return;
    }
    piUpdState.latest = String(r.latest || '');
    piUpdState.checked = true;
    var cur = piUpdState.installed || '';
    if (cur && piUpdState.latest && cmpVersion(piUpdState.latest, cur) <= 0) {
      piUpdMsg('Pi 已是最新版本（' + cur + '）', 'ok');
    } else {
      piUpdMsg('npm 上最新是 Pi ' + piUpdState.latest + (cur ? '，本机 ' + cur : ''), 'new');
    }
    renderPiRuntime();
  };

  function startPiRuntimeUpdate() {
    if (piUpdState.busy) return;
    var ver = piUpdState.latest;
    if (!ver) { piUpdMsg('先点「检查 Pi 新版本」', 'err'); return; }
    var running = 0;
    for (var i = 0; i < SLOT_MAX; i++) if (slots[i].streaming) running++;
    var ask = running
      ? '现在还有会话在跑，更新会先停掉 Pi。确定更新到 ' + ver + '？'
      : '更新到 Pi ' + ver + '？会先停掉 Pi 再装，装完自动重启。';
    piConfirm(ask, '更新', false).then(function (ok?) {
      if (!ok) return;
      piUpdBusy(true, '更新中…');
      piUpdMsg('正在准备更新到 Pi ' + ver + '…', '');
      piUpdBar(-1); // 先转起来，等原生报出百分比再换成定值
      bridge.piRuntimeUpdateAsync(ver);
    });
  }

  window.piRuntimeProgress = function (msg?) {
    piUpdMsg(String(msg || ''), '');
  };

  window.piRuntimePercent = function (pct?) {
    var n = Number(pct);
    piUpdBar(isFinite(n) ? n : -1);
  };

  window.piRuntimeUpdateResult = function (r?) {
    piUpdBusy(false);
    piUpdBar(null);
    if (!r || !r.ok) {
      piUpdMsg('更新失败：' + ((r && r.error) || '未知错误'), 'err');
      toast('Pi 更新失败');
      refreshPiRuntime();
      return;
    }
    var ver = String(r.installed || '');
    piUpdState.installed = ver;
    piUpdState.canRollback = !!r.canRollback;
    piUpdState.latest = '';
    piUpdState.checked = false;
    piUpdMsg('已更新到 Pi ' + ver + '，正在重启 Pi…', 'ok');
    renderPiRuntime();
    toast('Pi 已更新到 ' + ver);
    restartRpc();
    setTimeout(function () { piUpdMsg('已更新到 Pi ' + ver + '，新会话用的就是这一版。', 'ok'); }, 1600);
  };

  function rollbackPiRuntime() {
    if (piUpdState.busy) return;
    piConfirm('回退到上一版 Pi（' + (piUpdState.previous || '备份版本') + '）？', '回退', false).then(function (ok?) {
      if (!ok) return;
      piUpdBusy(true, '回退中…');
      piUpdMsg('正在回退…', '');
      bridge.piRuntimeRollbackAsync();
    });
  }

  function applyUpdateResult(r?,  quiet?) {
    var tag = String((r && r.tag) || '').replace(/^v/i, '');
    var notesBox = $('updNotesBox');
    if (notesBox) {
      notesBox.innerHTML = '';
      if (r && r.notes) {
        notesBox.innerHTML = md(r.notes);
        Array.prototype.forEach.call(notesBox.querySelectorAll('a'), function (a?) {
          a.setAttribute('rel', 'noopener');
        });
      } else {
        notesBox.textContent = '这个版本没有填写更新说明。';
      }
    }
    if (!r || !r.ok) {
      updShowActions(false);
      updSetMsg('检查失败：' + ((r && r.detail) || '网络不通，稍后再试'), 'err');
      if (!quiet) toast('检查更新失败');
      return;
    }
    var when = updDate(r.publishedAt);
    if (r.newer) {
      updSetMsg('发现新版本 v' + tag + (when ? '（' + when + ' 发布）' : ''), 'new');
      var btn = $('updDownload');
      if (btn) {
        btn.textContent = tag ? '下载 v' + tag : '下载并安装';
        btn.disabled = false;
      }
      updShowActions(!!r.apkUrl);
      if (!r.apkUrl) updSetMsg('发现新版本 v' + tag + '，但这个 Release 没有附带 APK，去 Release 页看看。', 'new');
    } else if (r.comparable === false) {
      // Release 的 tag 不是版本号（nightly / release-notes 之类），不能断言谁新
      updShowActions(false);
      updSetMsg('Release 的 tag 是「' + (r.tag || '空') + '」，不是版本号，无法比较；去 Release 页看看。', 'new');
    } else if (tag && cmpVersion(tag, r.current) < 0) {
      // Release 页落后于本机（侧载版本更高）时，说清楚，别让用户以为查错了
      updShowActions(false);
      updSetMsg('本机 ' + (r.current || '') + ' 比 Release 页的 v' + tag + ' 更新（本地侧载版本）', 'ok');
    } else {
      updShowActions(false);
      updSetMsg('已是最新版本' + (tag ? '（最新 v' + tag + (when ? '，' + when : '') + '）' : ''), 'ok');
    }
  }

  // 只比较 x.y.z 的数字段，忽略前缀 v 与 -beta 之类的后缀。
  function cmpVersion(a?,  b?) {
    function parts(v?) {
      var out = [0, 0, 0];
      String(v || '').replace(/^[vV]/, '').split(/[.\-+]/).slice(0, 3).forEach(function (seg?,  i?) {
        out[i] = parseInt(String(seg).replace(/[^0-9].*$/, ''), 10) || 0;
      });
      return out;
    }
    var x = parts(a), y = parts(b);
    for (var i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; }
    return 0;
  }

  // 原生侧优先走异步桥（网络请求在后台线程），没有异步桥时才退回同步调用。
  function checkForUpdate(silent?) {
    if (updState.checking) {
      // 已经在查了：给手动点击一个反馈，别让按钮看起来没反应
      if (!silent) updSetMsg('正在查询 GitHub Release…', 'pending');
      return;
    }
    if (!bridge || (!bridge.checkUpdateAsync && !bridge.checkUpdate)) {
      updSetMsg('更新接口未连接', 'err');
      return;
    }
    updState.checking = true;
    updState.silent = !!silent;
    var btn = $('updCheck');
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    if (!silent) updSetMsg('正在查询 GitHub Release…', 'pending');
    // 回调可能永远不来（WebView 重建、原生侧被系统杀掉），别让按钮永久卡在「检查中…」
    clearTimeout(updState.checkTimer);
    updState.checkTimer = setTimeout(function () {
      if (!updState.checking) return;
      applyUpdateResultRaw({ ok: false, detail: '超时没有响应，检查网络后重试' }, !!updState.silent);
    }, 30000);
    try {
      if (bridge.checkUpdateAsync) { bridge.checkUpdateAsync(); return; }
    } catch (e) { /* 退回同步调用 */ }
    setTimeout(function () {
      var r = null;
      try { r = JSON.parse(bridge.checkUpdate() || '{}'); } catch (e) { r = { ok: false, detail: (e && e.message) || '返回格式错误' }; }
      applyUpdateResultRaw(r, silent);
    }, 30);
  }

  function applyUpdateResultRaw(r?,  silent?) {
    var btn = $('updCheck');
    clearTimeout(updState.checkTimer);
    updState.checkTimer = 0;
    updState.checking = false;
    // 看门狗也会走到这里，顺手把 silent 复位，别让一次静默检查影响下一次手动检查
    updState.silent = false;
    if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }
    if (!r || typeof r !== 'object') r = { ok: false, detail: '返回格式错误' };
    updState.result = r;
    if (silent && (!r.ok || !r.newer)) return;
    applyUpdateResult(r, silent);
    if (silent && r.ok && r.newer) {
      addNotification('发现新版本 v' + String(r.tag || '').replace(/^v/i, '') + '，设置 → 检查更新');
    }
  }
  window.piUpdateResult = function (r?) {
    // silent 只在本次检查内有效，用完就复位，别让下一次调用继承上一次的模式
    var silent = !!updState.silent;
    updState.silent = false;
    applyUpdateResultRaw(r, silent);
  };

  function startUpdateDownload() {
    var r = updState.result;
    if (!r || !r.apkUrl) { toast('没有可下载的安装包'); return; }
    if (updState.downloading) return;
    if (!bridge || !bridge.downloadUpdate) { toast('下载接口未连接'); return; }
    updState.downloading = true;
    var btn = $('updDownload');
    if (btn) { btn.disabled = true; btn.textContent = '下载中…'; }
    updSetMsg('正在下载安装包，请保持网络连接…', 'pending');
    updSetProgress('');
    // 大包下载慢，但也不能永远没回音：10 分钟还没回调就明确报超时
    clearTimeout(updState.downloadTimer);
    updState.downloadTimer = setTimeout(function () {
      if (!updState.downloading) return;
      applyUpdateDownloadRaw({ ok: false, error: '下载超时，请检查网络后重试' });
    }, 600000);
    try {
      if (bridge.downloadUpdateAsync) { bridge.downloadUpdateAsync(r.apkUrl, r.apkName || ''); return; }
    } catch (e) { /* 退回同步调用 */ }
    setTimeout(function () {
      var d = null;
      try { d = JSON.parse(bridge.downloadUpdate(r.apkUrl, r.apkName || '') || '{}'); } catch (e) { d = { ok: false, error: (e && e.message) || '返回格式错误' }; }
      applyUpdateDownloadRaw(d);
    }, 30);
  }

  function applyUpdateDownloadRaw(d?) {
    clearTimeout(updState.downloadTimer);
    updState.downloadTimer = 0;
    updState.downloading = false;
    var btn = $('updDownload');
    if (btn) { btn.disabled = false; btn.textContent = '下载并安装'; }
    if (!d || !d.ok) {
      // 原生侧的错误串自己带「下载失败：」前缀，别叠加两遍
      var why = (d && d.error) || '未知错误';
      updSetMsg(/^下载失败/.test(why) ? why : '下载失败：' + why, 'err');
      return;
    }
    updSetProgress('已下载 ' + fmtSize(d.bytes) + ' · ' + d.path);
    updSetMsg('下载完成，正在打开系统安装器…', 'ok');
    var inst: any = {};
    // 优先用绝对路径：工作区根目录可能和当前子项目不同，相对路径会解析不到。
    var apkPath = d.abs || d.path;
    try { inst = JSON.parse(bridge.installApk ? bridge.installApk(apkPath) : '{"ok":false,"error":"安装接口未连接"}'); } catch (e) { inst = { ok: false, error: (e && e.message) || '打开安装器失败' }; }
    if (!inst || !inst.ok) updSetMsg('已下载，但打开安装器失败：' + ((inst && inst.error) || '未知错误') + '。可在文件页打开 ' + d.path, 'err');
  }
  window.piUpdateDownload = function (d?) { applyUpdateDownloadRaw(d); };

  function downloadUpdateApk() {
    var r = updState.result;
    if (!r || !r.apkUrl) { toast('没有可下载的安装包'); return; }
    var size = r.apkSize ? '，约 ' + fmtSize(r.apkSize) : '';
    piConfirm('下载并安装 v' + String(r.tag || '').replace(/^v/i, '') + size + '？安装包会保存到工作区 downloads/，系统会让你确认安装。', '下载', false)
      .then(function (ok?) { if (ok) startUpdateDownload(); });
  }

  function toggleUpdateNotes() {
    var box = $('updNotesBox');
    if (!box) return;
    var show = box.classList.contains('hidden');
    box.classList.toggle('hidden', !show);
    var b = $('updNotes');
    if (b) b.textContent = show ? '收起日志' : '更新日志';
    if (show && !box.innerHTML.trim()) {
      box.textContent = '还没检查过更新，先点「检查更新」。';
    }
  }

  function scheduleAutoUpdateCheck() {
    if (!updateAutoOn()) return;
    clearTimeout(updState.autoTimer);
    updState.autoTimer = setTimeout(function () { checkForUpdate(true); }, 2500);
  }
  window.piOpenUpdate = openUpdate;
  window.piCheckUpdate = checkForUpdate;
  window.piStartUpdateDownload = startUpdateDownload;
  window.piRenderUpdateInfo = renderUpdateInfo;
  function loadStorage() {
    var d = null;
    try { d = JSON.parse(bridge.storageStats() || '{}'); } catch (e) { d = null; }
    if (!d || !d.ok) { toast((d && d.error) || '读取存储失败'); return; }
    var items = d.items || [];
    var total = 0;
    items.forEach(function (x?) { total += Number(x.bytes) || 0; });
    var totalEl = $('storageTotal');
    if (totalEl) totalEl.textContent = fmtSize(total);
    var freeEl = $('storageFree');
    if (freeEl) freeEl.textContent = '可用 ' + fmtSize(d.free || 0);
    var box = $('storageBars');
    if (!box) return;
    box.innerHTML = '';
    var max = 1;
    items.forEach(function (x?) { max = Math.max(max, Number(x.bytes) || 0); });
    items.forEach(function (x?) {
      var row = document.createElement('div');
      row.className = 'storage-row';
      var head = document.createElement('div');
      head.className = 'storage-row-head';
      var name = document.createElement('span');
      name.textContent = x.label || x.kind;
      var num = document.createElement('b');
      num.textContent = fmtSize(x.bytes || 0) + (x.truncated ? '…' : '');
      head.appendChild(name); head.appendChild(num);
      var track = document.createElement('div');
      track.className = 'storage-track';
      var fill = document.createElement('i');
      fill.className = 'storage-fill' + (x.cleanable ? ' cleanable' : '');
      fill.style.width = Math.max(2, (Number(x.bytes) || 0) / max * 100) + '%';
      track.appendChild(fill);
      var small = document.createElement('small');
      small.textContent = (x.files ? x.files + ' 个文件 · ' : '') + (x.detail || '');
      row.appendChild(head); row.appendChild(track); row.appendChild(small);
      box.appendChild(row);
    });
  }
  function cleanStorageKind(kind?) {
    var run = function () {
      var r: any = {};
      try { r = JSON.parse(bridge.cleanStorage(kind) || '{}'); } catch (e) {}
      if (!r.ok) { toast(r.error || '清理失败'); return; }
      toast('已释放 ' + fmtSize(r.freed || 0));
      loadStorage();
    };
    if (kind === 'attachments') {
      piConfirm('清理所有工作区的 .pi-attachments 附件？历史消息里的附件链接会失效。', '清理附件', true).then(function (ok?) { if (ok) run(); });
      return;
    }
    run();
  }

  var slotExtStatus = [], slotExtWidget = [];
  function renderExtStatus() {
    var s = slotExtStatus[renderSlot] || {};
    var parts: any[] = [];
    Object.keys(s).forEach(function (k?) {
      // 「待办 2/3」没有内容也点不动，纯占一行；清单卡片已替代它。
      if (k === 'todos') return;
      // 旧版 pi-plan.js 写下的常驻状态，退出后没人清，这里兜底忽略。
      if (k === 'plan') return;
      if (s[k]) parts.push(String(s[k]));
    });
    var bar = $('extStatus');
    if (bar) {
      bar.textContent = parts.join(' · ');
      bar.classList.toggle('hidden', !parts.length);
    }
    var w = slotExtWidget[renderSlot] || {};
    var lines: any[] = [];
    Object.keys(w).forEach(function (k?) {
      if (Array.isArray(w[k])) w[k].forEach(function (ln?) { lines.push(String(ln)); });
    });
    var wb = $('extWidget');
    if (wb) {
      wb.textContent = lines.slice(0, 6).join('\n');
      wb.classList.toggle('hidden', !lines.length);
    }
  }

  function openSessions() {
    closeDrawer();
    closeSheet();
    var list = $('sessionList');
    list.innerHTML = '';
    var arr: any[] = [];
    try {
      arr = JSON.parse(listSessionsCached(false));
    } catch (e) { arr = []; }
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'session-empty';
      d.textContent = '还没有历史会话。发一条消息后会出现在这里。';
      list.appendChild(d);
    } else {
      arr.forEach(function (it?) {
        var row = document.createElement('div');
        row.className = 'session-row';
        var b = document.createElement('button');
        b.className = 'session-item' + (it.path === S.sessionFile ? ' active' : '');
        var name = document.createElement('span');
        name.className = 'si-name';
        name.textContent = it.name || it.path;
        var meta = document.createElement('span');
        meta.className = 'si-meta';
        try { meta.textContent = new Date(it.time).toLocaleString(); } catch (e) { meta.textContent = ''; }
        b.appendChild(name); b.appendChild(meta);
        b.addEventListener('click', function () { switchSession(it.path); });
        var acts = document.createElement('span');
        acts.className = 'session-acts';
        var ren = document.createElement('button');
        ren.className = 'session-act';
        ren.innerHTML = icon('pencil');
        ren.title = '重命名';
        ren.addEventListener('click', function () {
          piPrompt('会话名称', it.name || '').then(function (v?) {
            if (v == null) return;
            var r: any = {};
            try { r = JSON.parse(bridge.renameSession(it.path, v) || '{}'); } catch (e) {}
            try { invalidateSessionsCache(); } catch (e) {}
            if (!r.ok) { toast(r.error || '重命名失败'); return; }
            try { syncSlotTitlesFromSessions(true); } catch (e) {}
            openSessions();
          });
        });
        var share = document.createElement('button');
        share.className = 'session-act';
        share.innerHTML = icon('share');
        share.title = '分享';
        share.addEventListener('click', function () {
          var r: any = {};
          try { r = JSON.parse(bridge.shareSession(it.path) || '{}'); } catch (e) {}
          if (!r.ok) toast(r.error || '分享失败');
        });
        var del = document.createElement('button');
        del.className = 'session-act danger';
        del.innerHTML = icon('trash');
        del.title = '删除';
        del.addEventListener('click', function () {
          piConfirm('删除这个会话？删了就找不回来了。', '删除', true).then(function (ok?) {
            if (!ok) return;
            var busySlot = sessionInUse(it.path);
            if (busySlot >= 0) { toast('这条会话还在运行，先停止再删除'); return; }
            var r: any = {};
            try { r = JSON.parse(bridge.deleteSession(it.path) || '{}'); } catch (e) {}
            try { invalidateSessionsCache(); } catch (e) {}
            if (!r.ok) { toast(r.error || '删除失败'); return; }
            forgetPinned(it.path);
            if (it.path === S.sessionFile) { S.sessionFile = ''; newSession(); }
            try { syncSlotTitlesFromSessions(true); } catch (e) {}
            openSessions();
          });
        });
        acts.appendChild(share); acts.appendChild(ren); acts.appendChild(del);
        row.appendChild(b); row.appendChild(acts);
        list.appendChild(row);
      });
    }
    var q = $('sessionSearch');
    if (q) {
      q.value = '';
      q.oninput = function () {
        var s = q.value.trim().toLowerCase();
        Array.prototype.forEach.call(list.querySelectorAll('.session-row'), function (row?) {
          row.style.display = !s || (row.textContent || '').toLowerCase().indexOf(s) >= 0 ? '' : 'none';
        });
      };
    }
    showSheetLayer($('sessionSheet'), $('sessionScrim'));
  }

  var draftTimer = null;
  function draftKey() { return 'tau.draft.' + (S.sessionFile || (activeSlot ? 'new' + activeSlot : 'new')); }
  function saveDraft() {
    try { localStorage.setItem(draftKey(), input.value || ''); } catch (e) {}
  }
  function loadDraft() {
    try {
      var v = localStorage.getItem(draftKey()) || '';
      if (v) { input.value = v; autoGrow(); updateSendBtn(); }
    } catch (e) {}
  }
  function clearDraft() {
    try { localStorage.removeItem(draftKey()); } catch (e) {}
  }

  // 已经在某个槽里打开着的会话（可能正在后台跑，也可能刚跑完）
  function findSlotForSession(path?) {
    for (var i = 0; i < SLOT_MAX; i++) {
      if (i === activeSlot) continue;
      var sl = slots[i];
      if (sl && sl.sessionFile === path && (sl.started || sl.rpcRunning)) return i;
    }
    return -1;
  }

  function switchSession(path?,  done?) {
    if (!path) return;
    if (S.switching) {
      if (S.switching !== path) toast('正在切换会话，请稍候');
      return;
    }
    if (!S.rpcRunning) {
      // Cold start / reconnect: wait for the slot instead of sending into a
      // disconnected process and leaving "正在切换会话…" stuck.
      if (S.pendingSwitchPath) { S.pendingSwitchPath = path; return; }   // 换目标：连接好后切最新点的那个
      S.pendingSwitchPath = path;
      // 启动 Pi 要拉起 node + 十个扩展，第一次要几秒。这段时间界面必须立刻
      // 有反应：先把状态改成「启动中」，并在会话列表里把目标行标成待切换，
      // 而不是弹一句 toast 让人干等。
      setStatus('busy', '启动中');
      markDrawerPending(path);
      startRpc();
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (S.rpcRunning) {
          clearInterval(timer);
          var want = S.pendingSwitchPath || path;
          S.pendingSwitchPath = null;
          markDrawerPending(null);
          switchSession(want, done);
        } else if (tries > 120) {
          clearInterval(timer);
          S.pendingSwitchPath = null;
          markDrawerPending(null);
          setStatus('err', '超时');
          toast('连接 Pi 超时，请稍后再试');
        }
      }, 120);
      return;
    }
    // 1) 别的槽已经开着这个会话（多半是后台还在继续跑的那一条）：直接切过去看它，
    //    不打断任何东西；切回来时原来的界面和流式输出都还在。
    var openSlot = findSlotForSession(path);
    if (openSlot >= 0) {
      try { if (input && input.value) saveDraft(); clearTimeout(draftTimer); } catch (e) {}
      closeSessions();
      switchSlot(openSlot);
      if (done) setTimeout(done, 300);
      return;
    }
    // 2) 当前会话还在跑：不能在这个槽里 switch_session（Pi 的 switch_session 会先
    //    中止当前轮）。换一个空闲槽来显示要看的会话，当前槽留在后台继续跑。
    if (slotBusy(slots[activeSlot]) || S.streaming) {
      var target = -1;
      // 优先回 0 号槽（主会话目录），其次任一空闲槽
      if (activeSlot !== 0 && !slotBusy(slots[0])) target = 0;
      if (target < 0) {
        for (var ci = 1; ci < SLOT_MAX; ci++) {
          if (ci !== activeSlot && !slotBusy(slots[ci])) { target = ci; break; }
        }
      }
      if (target < 0) { toast('其他会话都在跑，先停一个再切换'); return; }
      try { if (input && input.value) saveDraft(); clearTimeout(draftTimer); } catch (e) {}
      closeSessions();
      switchSlot(target);
      toast('原会话留在后台继续跑');
      switchSession(path, done);
      return;
    }
    // 3) 前台停在别的槽而 0 号槽空闲：回 0 号槽再切，新会话仍落在主会话目录
    if (activeSlot !== 0 && !slotBusy(slots[0])) {
      try { if (input && input.value) saveDraft(); clearTimeout(draftTimer); } catch (e) {}
      closeSessions();
      switchSlot(0);
      switchSession(path, done);
      return;
    }
    try { if (input && input.value) saveDraft(); clearTimeout(draftTimer); } catch (e) {}
    closeSessions();
    S.switching = path;
    setStatus('busy', '切换中');
    sendCmd('switch_session', { sessionPath: path }, function (r?) {
      S.switching = null;
      if (r.success && !(r.data && r.data.cancelled)) {
        chat.innerHTML = '';
        S.current = null;
        S.toolCards = Object.create(null);
        S.sessionFile = path;
        S.stats = null;
        // 上一会话还在途的定时器（等待模型响应 / 无响应提示）随这个序号一起作废
        S.turnEpoch = (S.turnEpoch || 0) + 1;
        S.turnOpen = false;
        S.turnHadAssistant = false;
        var ss = slots[activeSlot];
        if (ss) {
          ss.sessionFile = path; ss.lastActive = Date.now();
          ss.turnState = 'idle'; ss.currentTool = ''; ss.subagentTasks = null;
          ss.subagentRunId = null; ss.backgroundTasks = null;
          ss.sawActivity = false; ss.sawAssistant = false; ss.turnStartedAt = 0;
        }
        setSendStop(false);
        try { renderTaskStrip(); } catch (e) {}
        try { syncDrawerRunningMarks(); } catch (e) {}
        invalidateHome();
        input.value = '';
        loadDraft();
        updateSendBtn();
        renderStats();
        renderSlotChips();
        setStatus('live', '就绪');
        sendCmd('get_state');
        sendCmd('get_messages');
        sendCmd('get_session_stats');
        syncSlotTitlesFromSessions(true);
        refreshWorkspacePath();
        if (done) setTimeout(done, 500);
      } else if (r.success && r.data && r.data.cancelled) {
        setStatus('live', '就绪');
        toast('切换被取消');
        sendCmd('get_state');
        sendCmd('get_messages');
      } else {
        setStatus('live', '就绪');
        toast('切换失败：' + (r.error || '').slice(0, 120));
        sendCmd('get_state');
        sendCmd('get_messages');
      }
    });
  }

  // ---------------- workspace files ----------------
  function closeFiles() {
    S.previewOrigin = '';
    var fp = $('filesPage');
    if (fp) fp.classList.add('hidden');
    var pv = $('filePreview');
    if (pv) pv.classList.add('hidden');
    S.previewPath = '';
    if (S.mode === 'files') S.mode = 'chat';
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
  }

  function openFiles() {
    S.previewOrigin = '';
    closeDrawer();
    closeSheet();
    closeSessions();
    closeUsage(true);
    closeProjectSheet(true);
    closeBookmarks(true);
    closeSettings(true);
    termPage.classList.add('hidden');
    S.mode = 'files';
    $('filesPage').classList.remove('hidden');
    $('filePreview').classList.add('hidden');
    loadFiles('');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
  }

  function fmtSize(n?) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function loadFiles(rel?) {
    S.filesPath = rel || '';
    var titleEl = $('filesTitle');
    if (titleEl) {
      titleEl.innerHTML = '';
      function crumb(label?,  target?) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'crumb';
        b.textContent = label;
        b.addEventListener('click', function () { loadFiles(target); });
        titleEl.appendChild(b);
      }
      crumb('工作区', '');
      var acc = '';
      String(S.filesPath || '').split('/').filter(Boolean).forEach(function (seg?) {
        acc = acc ? acc + '/' + seg : seg;
        var sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '/';
        titleEl.appendChild(sep);
        crumb(seg, acc);
      });
    }
    var list = $('filesList');
    list.innerHTML = '';
    var arr: any[] = [];
    try {
      if (bridge && bridge.listFiles) arr = JSON.parse(bridge.listFiles(S.filesPath) || '[]');
    } catch (e) { arr = []; }
    arr.sort(function (a?,  b?) {
      if (!!a.dir !== !!b.dir) return a.dir ? -1 : 1;
      return String(a.name || a.path || '').localeCompare(String(b.name || b.path || ''), 'zh-Hans-CN');
    });
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'files-empty';
      d.textContent = '这个目录是空的。让 Pi 写点东西，或者切到终端操作。';
      list.appendChild(d);
      return;
    }
    arr.forEach(function (it?) {
      var b = document.createElement('div');
      b.className = 'file-row' + (it.dir ? ' dir' : '');
      b.setAttribute('role', 'button');
      b.tabIndex = 0;
      var ico = document.createElement('span');
      ico.className = 'file-ico';
      ico.textContent = it.dir ? '▸' : (function () {
        var n = String(it.name || '').toLowerCase();
        var i = n.lastIndexOf('.');
        return i > 0 ? n.slice(i + 1, i + 4).toUpperCase() : '·';
      })();
      var main = document.createElement('span');
      main.className = 'file-main';
      var nm = document.createElement('span');
      nm.className = 'file-name';
      nm.textContent = it.name;
      var meta = document.createElement('span');
      meta.className = 'file-meta';
      meta.textContent = it.dir ? '目录' : (fmtSize(it.size) + ' · ' + new Date(it.time).toLocaleString());
      main.appendChild(nm); main.appendChild(meta);
      b.appendChild(ico); b.appendChild(main);
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'file-more';
      more.setAttribute('aria-label', '删除 ' + it.name);
      more.textContent = '⋯';
      more.addEventListener('click', function (ev?) {
        ev.preventDefault(); ev.stopPropagation();
        deleteWorkspaceEntry(it);
      });
      b.appendChild(more);
      b.addEventListener('click', function () {
        if (it.dir) loadFiles(it.path);
        else openPreview(it.path);
      });
      b.addEventListener('keydown', function (ev?) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); b.click(); }
      });
      list.appendChild(b);
    });
  }

  function deleteWorkspaceEntry(it?) {
    if (!it || !bridge || !bridge.deleteFile) { toast('删除接口未连接'); return; }
    var label = '删除「' + (it.name || it.path) + '」？' + (it.dir ? '目录里的内容会一起删除。' : '') + '删了就找不回来了。';
    piConfirm(label, '删除', true).then(function (ok?) {
      if (!ok) return;
      var r: any = {};
      try { r = JSON.parse(bridge.deleteFile(it.path) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
      if (!r.ok) { toast(r.error || '删除失败'); return; }
      toast('已删除');
      loadFiles(S.filesPath);
    });
  }

  function closePreview() {
    $('filePreview').classList.add('hidden');
    S.previewPath = '';
    var origin = S.previewOrigin || '';
    S.previewOrigin = '';
    if (origin === 'chat') {
      // Opened from 产出文件: leave the browser and show the conversation.
      $('filesPage').classList.add('hidden');
      S.mode = 'chat';
      setDock('chat');
      renderSlotChips();
    }
    // 关掉预览后必须把原生底栏找回来。openPreview 只是把 filePreview 的
    // hidden 摘掉，没有像 openFiles 那样显式 syncNativeDock；而
    // installNativeDockWatch 的 watchIds 里也没有 filesPage / filePreview，
    // 观察器根本不会为这两个容器醒过来。更糟的是 closeDrawer 会先直接
    // bridge.dockVisible(true)，但 syncNativeDock 的 dockSig 还停在「有浮层」，
    // 下一次任何 sync 都会按旧签名早退或把底栏再按回去。这里强制重算一次。
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
  }

  var EDITABLE_EXT = 'txt,md,markdown,html,htm,css,js,mjs,cjs,ts,tsx,jsx,json,jsonl,yaml,yml,xml,csv,tsv,py,sh,bash,zsh,java,kt,kts,c,cc,cpp,h,hpp,go,rs,rb,php,lua,sql,log,ini,toml,conf,cfg,gradle,properties,env,gitignore,tex'.split(',');
  function isEditableText(name?) {
    var n = String(name || '').toLowerCase();
    var at = n.lastIndexOf('.');
    if (at < 0) return false;
    var ext = n.slice(at + 1);
    return EDITABLE_EXT.indexOf(ext) >= 0;
  }

  function openImagePreview(path?,  origin?) {
    var url = mediaUrl(path);
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = null;
    S.previewEditing = false;
    $('previewTitle').textContent = String(path).split('/').pop();
    $('previewEdit').classList.add('hidden');
    var body = $('previewBody');
    body.innerHTML = '';
    var img = document.createElement('img');
    img.className = 'preview-image';
    img.alt = String(path).split('/').pop();
    body.appendChild(img);
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    body.scrollTop = 0;
    // 三级兜底：媒体服务（可流式）→ readFile 的原始 base64 → 缩略图。
    // SVG 必须走 readFile：它由 BitmapFactory 解码不了，imageThumb 一定失败，
    // 而 <img> 自己就能渲染 SVG 源码。
    var isSvg = /\.svg$/i.test(String(path));
    function rawBase64(then?) {
      var d = null;
      try { d = JSON.parse(bridge.readFile(path) || '{}'); } catch (e) { d = null; }
      if (d && d.ok && d.data) {
        img.src = 'data:' + (d.mime || (isSvg ? 'image/svg+xml' : 'image/png')) + ';base64,' + d.data;
        return;
      }
      then();
    }
    var done = false;
    if (url) { img.src = url; done = true; }
    img.addEventListener('error', function () {
      if (img.dataset.fallbackTried) {
        var note = document.createElement('div');
        note.className = 'preview-note';
        note.textContent = '这张图打不开。可能是文件已移动，或格式不受支持。';
        body.insertBefore(note, img);
        img.classList.add('hidden');
        return;
      }
      img.dataset.fallbackTried = '1';
      rawBase64(function () {
        loadThumb(path, function (src?) { if (src) img.src = src; });
      });
    });
    if (!done || isSvg) {
      rawBase64(function () {
        loadThumb(path, function (src?) { if (src) img.src = src; });
      });
    }
  }

  function openMediaPreview(path?,  origin?) {
    var url = mediaUrl(path);
    if (!url) { toast('这个文件打不开（不在工作区里）'); return; }
    var info = mediaInfo(path) || {};
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = null;
    S.previewEditing = false;
    $('previewTitle').textContent = String(path).split('/').pop();
    $('previewEdit').classList.add('hidden');
    var body = $('previewBody');
    body.innerHTML = '';
    var video = isVideoPath(path);
    var el = document.createElement(video ? 'video' : 'audio');
    el.controls = true;
    // playsInline 只在 video 上有；audio 没有这个属性，写上去也不会报错但类型上不成立。
    if (video) el.playsInline = true;
    el.preload = 'metadata';
    el.className = video ? 'preview-video' : 'preview-audio';
    el.src = url;
    body.appendChild(el);
    var meta = document.createElement('div');
    meta.className = 'preview-note';
    var bits: any[] = [];
    if (info.durationMs) bits.push('时长 ' + fmtDuration(info.durationMs));
    if (info.width) bits.push(info.width + '×' + info.height);
    if (info.size) bits.push(fmtSize(info.size));
    bits.push(String(path).split('/').pop());
    meta.textContent = bits.join(' · ');
    body.appendChild(meta);
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    body.scrollTop = 0;
  }

  var officeSeq = 0;
  function openOfficePreview(path?,  origin?) {
    if (!bridge || (!bridge.officePreview && !bridge.officePreviewAsync)) { toast('文档解析接口未连接'); return; }
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = null;
    $('previewTitle').textContent = String(path).split('/').pop();
    $('previewEdit').classList.add('hidden');
    var body = $('previewBody');
    body.innerHTML = '';
    var hint = document.createElement('div');
    hint.className = 'preview-note';
    hint.textContent = '正在解析文档…';
    body.appendChild(hint);
    // 解析要起 python 子进程，同步调用会把 JS 线程连同渲染一起冻住十几秒。
    var myToken = ++officeSeq;
    var renderDoc = function (d?) {
      if (myToken !== officeSeq || S.previewPath !== path) return; // 已经切到别的文件
      body.innerHTML = '';
      if (!d.ok) {
        hint.textContent = d.error || '无法解析文档';
        body.appendChild(hint); return;
      }
      // 渲染全部走 textContent：即使 python 端漏出标签也不会执行。
      var sections = d.kind === 'docx' ? [{ title: '段落', lines: d.lines || [] }]
        : d.kind === 'xlsx' ? (d.sheets || []).map(function (s?) {
            return { title: s.sheet, lines: (s.rows || []).map(function (r?) { return r.join('\t'); }) };
          })
        : (d.slides || []).map(function (s?) {
            return { title: '第 ' + s.slide + ' 页', lines: s.lines || [] };
          });
      if (!sections.length) {
        hint.textContent = '文档里没有可提取的文字';
        body.appendChild(hint); return;
      }
      sections.forEach(function (sec?) {
        var h = document.createElement('div'); h.className = 'office-sec'; h.textContent = sec.title;
        body.appendChild(h);
        sec.lines.forEach(function (line?) {
          var p = document.createElement('div'); p.className = 'office-line';
          p.textContent = String(line || '');
          body.appendChild(p);
        });
      });
    };
    window.__piOfficeRender = renderDoc;   // 异步回调里取用
    if (bridge.officePreviewAsync) {
      try { bridge.officePreviewAsync(path); } catch (e) {
        window.__piOfficeRender = null;
        hint.textContent = '无法解析文档：' + (e && e.message ? e.message : e);
      }
    } else {
      setTimeout(function () {
        var d: any = {};
        try { d = JSON.parse(bridge.officePreview(path) || '{}'); } catch (e) { d = { ok: false, error: e.message }; }
        renderDoc(d);
      }, 30);
    }
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    body.scrollTop = 0;
  }

  // 原生解析完的回来入口。token 不匹配（用户已切走）就直接丢掉。
  window.piOfficePreviewResult = function (d?) {
    var fn = window.__piOfficeRender;
    window.__piOfficeRender = null;
    if (typeof fn !== 'function') return;
    try { fn(d && typeof d === 'object' ? d : { ok: false, error: '解析结果格式错误' }); } catch (e) {}
  };

  function openPdfPreview(path?,  origin?) {
    if (!bridge || !bridge.pdfInfo || !bridge.pdfPage) { toast('PDF 接口未连接'); return; }
    var info: any = {};
    try { info = JSON.parse(bridge.pdfInfo(path) || '{}'); } catch (e) { info = { ok: false, error: e.message }; }
    if (!info.ok) { toast(info.error || '无法打开 PDF'); return; }
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = null;
    $('previewTitle').textContent = String(path).split('/').pop();
    $('previewEdit').classList.add('hidden');
    var body = $('previewBody');
    body.innerHTML = '';
    var bar = document.createElement('div');
    bar.className = 'preview-toolbar pdf-toolbar';
    var ops = document.createElement('div');
    ops.className = 'pdf-ops';
    var splitBtn = document.createElement('button'); splitBtn.type = 'button'; splitBtn.className = 'chip';
    splitBtn.textContent = '拆分';
    splitBtn.addEventListener('click', function () {
      var from = prompt('从第几页开始（1 起）？', '1'); if (from == null) return;
      var to = prompt('到第几页结束？', String(pages)); if (to == null) return;
      var outRel = String(path).replace(/\.pdf$/i, '') + '-split-' + from + '-' + to + '.pdf';
      if (!bridge || !bridge.pdfSplit) { toast('PDF 工具未连接'); return; }
      var r: any = {};
      try { r = JSON.parse(bridge.pdfSplit(path, parseInt(from,10), parseInt(to,10), outRel) || '{}'); }
      catch (e) { r = { ok: false, error: e.message }; }
      toast(r.ok ? ('已拆分到 ' + r.path) : (r.error || '拆分失败'));
    });
    ops.appendChild(splitBtn);
    body.appendChild(ops);
    var prev = document.createElement('button'); prev.type = 'button'; prev.className = 'chip'; prev.textContent = '‹';
    var lab = document.createElement('span'); lab.className = 'pdf-page-label';
    var next = document.createElement('button'); next.type = 'button'; next.className = 'chip'; next.textContent = '›';
    bar.appendChild(prev); bar.appendChild(lab); bar.appendChild(next);
    var img = document.createElement('img');
    img.className = 'pdf-page';
    img.alt = 'PDF 页面';
    body.appendChild(bar); body.appendChild(img);
    var page = 0, pages = Number(info.pages) || 0;
    function paint() {
      lab.textContent = (page + 1) + ' / ' + pages;
      var r: any = {};
      try { r = JSON.parse(bridge.pdfPage(path, page, 1500) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
      if (!r.ok) { img.removeAttribute('src'); toast(r.error || '页面渲染失败'); return; }
      img.src = 'data:image/png;base64,' + r.data;
      pages = Number(r.pages) || pages;
      page = Number(r.page) || 0;
      lab.textContent = (page + 1) + ' / ' + pages;
    }
    prev.addEventListener('click', function () { if (page > 0) { page--; paint(); } });
    next.addEventListener('click', function () { if (page + 1 < pages) { page++; paint(); } });
    paint();
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    body.scrollTop = 0;
  }

  function openArchivePreview(path?,  origin?) {
    if (!bridge || !bridge.listArchive) { toast('压缩包接口未连接'); return; }
    var d: any = {};
    try { d = JSON.parse(bridge.listArchive(path) || '{}'); } catch (e) { d = { ok: false, error: e.message }; }
    if (!d.ok) { toast(d.error || '无法读取压缩包'); return; }
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = null;
    S.previewEditing = false;
    var name = String(path).split('/').pop();
    $('previewTitle').textContent = name;
    $('previewEdit').classList.add('hidden');
    var body = $('previewBody');
    body.innerHTML = '';
    var bar = document.createElement('div');
    bar.className = 'preview-toolbar';
    var note = document.createElement('span');
    var entries = d.entries || [];
    note.textContent = entries.length + ' 个条目 · ZIP';
    var unzip = document.createElement('button');
    unzip.type = 'button';
    unzip.className = 'chip';
    unzip.textContent = '解压到工作区';
    unzip.addEventListener('click', function () {
      var base = name.replace(/\.[^.]+$/, '');
      piPrompt('解压到目录', 'extracted/' + base).then(function (dest?) {
        if (dest == null) return;
        var r: any = {};
        try { r = JSON.parse(bridge.extractArchive(path, dest) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
        if (!r.ok) { toast(r.error || '解压失败'); return; }
        toast('已解压 ' + (r.files || 0) + ' 个文件到 ' + (r.dir || dest));
        addNotification('压缩包已解压到 ' + (r.dir || dest));
      });
    });
    bar.appendChild(note); bar.appendChild(unzip);
    body.appendChild(bar);
    var list = document.createElement('div');
    list.className = 'archive-list';
    entries.slice(0, 600).forEach(function (e?) {
      var row = document.createElement('div');
      row.className = 'archive-row' + (e.dir ? ' dir' : '');
      var n = document.createElement('span');
      n.className = 'archive-name';
      n.textContent = e.name;
      var s = document.createElement('span');
      s.className = 'archive-size';
      s.textContent = e.dir ? '目录' : fmtSize(e.size);
      row.appendChild(n); row.appendChild(s);
      list.appendChild(row);
    });
    if (entries.length > 600) {
      var more = document.createElement('div');
      more.className = 'preview-note';
      more.textContent = '还有 ' + (entries.length - 600) + ' 个条目未显示';
      list.appendChild(more);
    }
    body.appendChild(list);
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    body.scrollTop = 0;
  }

  function openApkPreview(path?,  origin?) {
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = null;
    var name = String(path).split('/').pop();
    $('previewTitle').textContent = name;
    $('previewEdit').classList.add('hidden');
    var body = $('previewBody');
    body.innerHTML = '';
    var note = document.createElement('div');
    note.className = 'preview-note';
    note.textContent = 'Android 安装包。安装前系统会显示应用名称、包名和版本，请确认来源可信。';
    body.appendChild(note);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = '安装 APK';
    btn.addEventListener('click', function () {
      piConfirm('安装「' + name + '」？请确认这个 APK 来自可信来源。', '安装', false).then(function (ok?) {
        if (!ok) return;
        var r: any = {};
        try { r = JSON.parse(bridge.installApk ? bridge.installApk(path) : '{"ok":false,"error":"接口未连接"}'); } catch (e) { r = { ok: false, error: e.message }; }
        if (!r.ok) toast(r.error || '无法打开安装器');
      });
    });
    body.appendChild(btn);
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
  }

  function openPreview(path?,  origin?) {
    if (!bridge || !bridge.readFile) { toast('文件接口未连接'); return; }
    path = resolveFilePath(path);
    // 转换/识别入口按文件类型显隐；钩子必须在下面各分支 return 之前跑。
    try { if (window.piPreviewOps) window.piPreviewOps(path); } catch (e) {}
    var lower = String(path).toLowerCase();
    if (isVideoPath(path) || isAudioPath(path)) { openMediaPreview(path, origin); return; }
    // SVG 也是图片：浏览器能直接渲染，先按图显示。想看源码可以用「编辑」切过去。
    if (isImagePath(path)) { openImagePreview(path, origin); return; }
    if (/\.pdf$/.test(lower)) { openPdfPreview(path, origin); return; }
    if (/\.(docx|xlsx|pptx)$/.test(lower)) { openOfficePreview(path, origin); return; }
    if (/\.zip$/.test(lower)) { openArchivePreview(path, origin); return; }
    if (/\.apk$/.test(lower)) { openApkPreview(path, origin); return; }
    var d;
    try { d = JSON.parse(bridge.readFile(path)); } catch (e) { toast('读取失败'); return; }
    if (!d || !d.ok) { toast((d && d.error) || '读取失败'); return; }
    S.previewOrigin = origin || (S.mode === 'chat' ? 'chat' : 'files');
    S.previewPath = path;
    S.previewData = d;
    S.previewEditing = false;
    $('previewEdit').textContent = '编辑';
    // Never offer edit on a truncated read (saving would cut the file to the
    // 1 MB preview) or on files that are not known text types.
    var canEdit = d.type !== 'image' && !d.truncated && isEditableText(d.name || path);
    $('previewEdit').classList.toggle('hidden', !canEdit);
    $('previewTitle').textContent = d.name || path;
    var body = $('previewBody');
    body.innerHTML = '';
    if (d.truncated) {
      var note = document.createElement('div');
      note.className = 'preview-note';
      note.textContent = '文件较大，只显示前 1 MB（' + fmtSize(d.size) + '）';
      body.appendChild(note);
    }
    if (d.type === 'image') {
      var img = document.createElement('img');
      // Stream from disk when possible: a 40 MB panorama should not become a
      // 54 MB base64 string just to be shown.
      var murl = mediaUrl(path);
      img.src = murl || ('data:' + d.mime + ';base64,' + d.data);
      img.alt = d.name || '';
      body.appendChild(img);
    } else {
      var fname = (d.name || path || '').toLowerCase();
      var ext = fname.indexOf('.') >= 0 ? fname.split('.').pop() : '';
      var rich = !d.truncated && (ext === 'md' || ext === 'markdown' || ext === 'html' || ext === 'htm');
      if (rich) {
        var toolbar = document.createElement('div');
        toolbar.className = 'preview-toolbar';
        // 不能叫 note：同一个 openPreview() 里上面「文件过大」那条也用 var note
        // （div），同一作用域重复声明同名变量，类型还不同。
        var richNote = document.createElement('span');
        richNote.textContent = ext === 'html' || ext === 'htm' ? 'HTML 沙箱预览' : 'Markdown 预览';
        var toggle = document.createElement('button');
        toggle.className = 'chip';
        toggle.textContent = '源码';
        toolbar.appendChild(richNote); toolbar.appendChild(toggle);
        var view = document.createElement('div');
        view.className = 'preview-rich';
        body.appendChild(toolbar); body.appendChild(view);
        var sourceMode = false;
        var paint = function () {
          view.innerHTML = '';
          if (sourceMode) {
            view.className = 'preview-rich';
            var pre = document.createElement('pre');
            pre.className = 'preview-source';
            pre.textContent = d.content || '';
            view.appendChild(pre);
            decorateCodeBlocks(view);
            toggle.textContent = '预览';
          } else if (ext === 'html' || ext === 'htm') {
            view.className = 'preview-rich';
            var iframe = document.createElement('iframe');
            iframe.className = 'preview-html';
            // No allow-scripts: AndroidBridge is injected by addJavascriptInterface,
            // which reaches every frame of this WebView regardless of the sandbox.
            // A model-written page (possibly prompt-injected) could otherwise read
            // credentials and call file APIs from a preview the user just tapped.
            iframe.setAttribute('sandbox', 'allow-forms allow-modals allow-popups');
            iframe.srcdoc = d.content || '';
            view.appendChild(iframe);
            toggle.textContent = '源码';
          } else {
            view.className = 'preview-rich preview-md';
            view.innerHTML = md(d.content || '');
            decorateCodeBlocks(view);
            toggle.textContent = '源码';
          }
        };
        toggle.addEventListener('click', function () { sourceMode = !sourceMode; paint(); });
        paint();
      } else {
        var pre = document.createElement('pre');
        pre.textContent = d.content || '';
        body.appendChild(pre);
        decorateCodeBlocks(body);
      }
    }
    $('filePreview').classList.remove('hidden');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    body.scrollTop = 0;
  }

  function togglePreviewEdit() {
    var d = S.previewData;
    if (!d || d.type === 'image') return;
    if (d.truncated || !isEditableText(d.name || S.previewPath)) {
      toast(d.truncated ? '文件超过 1 MB，不能直接编辑保存' : '这个类型不支持编辑');
      return;
    }
    var body = $('previewBody');
    if (!S.previewEditing) {
      S.previewEditing = true;
      body.innerHTML = '';
      var ta = document.createElement('textarea');
      ta.id = 'previewEditor';
      ta.value = d.content || '';
      ta.spellcheck = false;
      body.appendChild(ta);
      $('previewEdit').textContent = '保存';
      ta.focus();
      return;
    }
    var ed = $('previewEditor');
    if (!ed) return;
    if (!bridge || !bridge.saveFile) { toast('保存接口未连接'); return; }
    var r;
    try { r = JSON.parse(bridge.saveFile(S.previewPath, ed.value)); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r || !r.ok) { toast((r && r.error) || '保存失败'); return; }
    d.content = ed.value;
    d.size = r.size || ed.value.length;
    d.truncated = false;
    S.previewEditing = false;
    $('previewEdit').textContent = '编辑';
    toast('已保存');
    openPreview(S.previewPath, S.previewOrigin);
  }

  function filesBackAction() {
    if (!$('filePreview').classList.contains('hidden')) { closePreview(); return true; }
    var fp = $('filesPage');
    if (fp && !fp.classList.contains('hidden')) {
      if (S.filesPath) {
        var i = S.filesPath.lastIndexOf('/');
        loadFiles(i >= 0 ? S.filesPath.slice(0, i) : '');
      } else {
        closeFiles();
      }
      return true;
    }
    return false;
  }

  // ---------------- graphical login ----------------
  function stripAnsiJs(s?) {
    return String(s || '')
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
      .replace(/\x1b[()][A-Za-z0-9]/g, '')
      .replace(/\r/g, '');
  }

  var pvState = { sel: '', authMap: {}, loaded: false, loadError: '' };
  var pvAuthMap: any = {};
  var customProviderCache: any = [];

  function pvLoad() {
    // 读配置失败必须显式记下来：把它当成「没有接口」会让用户以为配置丢了，
    // 然后在这上面再存一次，那一次写入才是真的把文件覆盖掉。
    var auth: any = [];
    pvState.loadError = '';
    try {
      if (bridge && bridge.listAuthProviders) auth = JSON.parse(bridge.listAuthProviders() || '[]') || [];
    } catch (e) { auth = []; }
    if (auth && !Array.isArray(auth) && auth.ok === false) {
      pvState.loadError = auth.error || '读取登录状态失败';
      auth = [];
    }
    pvAuthMap = {};
    if (Array.isArray(auth)) {
      auth.forEach(function (a?) { if (a && a.id) pvAuthMap[a.id] = a.type || 'api_key'; });
    }
    try {
      if (bridge && bridge.listCustomProviders) {
        customProviderCache = JSON.parse(bridge.listCustomProviders() || '[]') || [];
      } else customProviderCache = [];
    } catch (e) { customProviderCache = []; }
    if (customProviderCache && !Array.isArray(customProviderCache) && customProviderCache.ok === false) {
      pvState.loadError = customProviderCache.error || pvState.loadError || '读取接口配置失败';
      customProviderCache = [];
    }
    if (!Array.isArray(customProviderCache)) customProviderCache = [];
    pvState.authMap = pvAuthMap;
    pvState.loaded = true;
  }

  function pvUsingId() {
    if (S.pendingProvider) return S.pendingProvider;
    return (S.model && S.model.provider) ? String(S.model.provider) : '';
  }
  function pvIsUsing(id?) {
    return !!id && pvUsingId() === id;
  }
  function pvFindCustom(id?) {
    for (var i = 0; i < customProviderCache.length; i++) {
      if (customProviderCache[i] && customProviderCache[i].id === id) return customProviderCache[i];
    }
    return null;
  }
  function pvFindOauth(id?) {
    for (var i = 0; i < OAUTH_PROVIDERS.length; i++) {
      if (OAUTH_PROVIDERS[i].id === id) return OAUTH_PROVIDERS[i];
    }
    return null;
  }
  function pvHasOauth(id?) { return !!pvFindOauth(id); }
  function pvKeyName(id?) {
    for (var i = 0; i < KEY_PROVIDERS.length; i++) {
      if (KEY_PROVIDERS[i][0] === id) return KEY_PROVIDERS[i][1];
    }
    return id;
  }
  function pvHasKey(id?) {
    for (var i = 0; i < KEY_PROVIDERS.length; i++) {
      if (KEY_PROVIDERS[i][0] === id) return true;
    }
    return false;
  }
  function pvUsingLabel(id?) {
    if (!id) return '—';
    var c = pvFindCustom(id);
    if (c) return c.name || c.id;
    var o = pvFindOauth(id);
    if (o) return o.name;
    if (pvHasKey(id)) return pvKeyName(id);
    return id;
  }
  /** 当前记下的默认接口 id（与 tau.defaultModel 配套）。 */
  function pvDefaultProviderId() {
    try { return localStorage.getItem('tau.defaultProvider') || ''; } catch (e) { return ''; }
  }
  /** 某个接口名下的模型：优先用 Pi 报上来的真模型，其次用自定义接口里填的清单。 */
  function pvModelsOf(id?) {
    var out: any[] = [];
    (S.models || []).forEach(function (m?) {
      if (m && m.provider === id && m.id) out.push(m);
    });
    if (out.length) return out;
    var c = pvFindCustom(id);
    var ml = (c && (c.modelList && c.modelList.length ? c.modelList : (c.models || []).map(function (x?) { return { id: x }; }))) || [];
    ml.forEach(function (m?) {
      if (m && m.id) out.push({ id: m.id, provider: id, name: m.id, contextWindow: m.contextWindow || 0 });
    });
    return out;
  }
  /**
   * 把某个接口设为默认。Pi 启动时读的是 --provider 加 --model，
   * resolveCliModel() 在没有 --model 时直接返回空 —— 只钉接口不钉模型等于没设，
   * 所以这里连同该接口的模型一起记下来（当前会话正在用这个接口就沿用它现在那个）。
   */
  function pvSetDefaultProvider(id?,  name?) {
    var m = null;
    if (S.model && S.model.id && S.model.provider === id) m = S.model;
    if (!m) { var list = pvModelsOf(id); if (list.length) m = list[0]; }
    if (!m) {
      toast('这个接口还没有模型，先填好模型再设为默认');
      return false;
    }
    saveDefaultModel(m, { apply: false });
    return true;
  }
  function pvDefaultBtnText(id?) {
    return pvDefaultProviderId() === id ? '默认接口 ✓' : '设为默认接口';
  }
  /** 摘要里那行「默认接口」和编辑器里的默认徽标，设完/取消完都要跟着变。 */
  function pvRenderDefaultLine() {
    var dp = pvDefaultProviderId();
    var dm = '';
    try { dm = localStorage.getItem('tau.defaultModel') || ''; } catch (e) {}
    if ($('pvDefault')) $('pvDefault').textContent = dp ? (pvUsingLabel(dp) + (dm ? ' · ' + dm : '')) : '跟随 Pi';
    var b = $('pvDefaultBadge');
    if (b) b.classList.toggle('hidden', !(dp && pvState.sel === 'custom:' + dp));
  }
  /** 三个接口面板共用的「设为默认接口」按钮。 */
  function pvWireDefault(id?,  name?) {
    var btn = $('pvSetDefault');
    if (!btn) return;
    var isDef = pvDefaultProviderId() === id;
    btn.textContent = pvDefaultBtnText(id);
    btn.classList.toggle('is-default', isDef);
    btn.setAttribute('aria-pressed', isDef ? 'true' : 'false');
    btn.title = isDef
      ? '点一下取消默认，下次启动交给 Pi 自己的默认接口'
      : '记住这个接口，并把它的第一个模型一起设为默认';
    btn.addEventListener('click', function () {
      if (pvDefaultProviderId() === id) {
        clearDefaultModel('接口');
      } else if (!pvSetDefaultProvider(id, name)) {
        return;
      }
      var nowDef = pvDefaultProviderId() === id;
      btn.textContent = pvDefaultBtnText(id);
      btn.classList.toggle('is-default', nowDef);
      btn.setAttribute('aria-pressed', nowDef ? 'true' : 'false');
      pvRenderDefaultLine();
    });
  }

  function pvDefaultSelection(use?) {
    if (use) {
      if (pvFindCustom(use)) return 'custom:' + use;
      if (pvHasOauth(use)) return 'oauth:' + use;
      if (pvHasKey(use)) return 'key:' + use;
    }
    return 'oauth:' + OAUTH_PROVIDERS[0].id;
  }
  function pvOptionExists(sel?,  v?) {
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === v) return true;
    }
    return false;
  }

  function openLogin(tab?) {
    closeDrawer();
    closeSheet();
    pvLoad();
    var use = pvUsingId();
    var want = '';
    if (tab === 'oauth') want = (use && pvHasOauth(use)) ? 'oauth:' + use : 'oauth:' + OAUTH_PROVIDERS[0].id;
    else if (tab === 'key') want = (use && pvHasKey(use)) ? 'key:' + use : 'key:' + KEY_PROVIDERS[0][0];
    else if (tab === 'custom') want = (use && pvFindCustom(use)) ? 'custom:' + use : (customProviderCache.length ? 'custom:' + customProviderCache[0].id : 'new');
    else want = pvDefaultSelection(use);
    pvState.sel = want;
    showSheetLayer($('loginSheet'), $('loginScrim'));
    pvRenderSelect();
    pvRenderEditor();
    if (S.authActive) {
      $('oauthFlow').classList.remove('hidden');
      updateAuthView();
    }
  }

  function closeLogin() {
    hideSheetLayer($('loginSheet'), $('loginScrim'));
    if (welcomeVisible()) refreshWelcomeStatus();
  }

  function pvRenderSelect() {
    var sel = $('pvSelect');
    if (!sel) return;
    sel.innerHTML = '';
    var usingId = pvUsingId();
    function addGroup(label?,  items?) {
      if (!items.length) return;
      var g = document.createElement('optgroup');
      g.label = label;
      items.forEach(function (it?) {
        var o = document.createElement('option');
        o.value = it.value;
        o.textContent = it.text;
        g.appendChild(o);
      });
      sel.appendChild(g);
    }
    var oauthItems = OAUTH_PROVIDERS.map(function (p?) {
      var t = p.name;
      if (pvAuthMap[p.id]) t += ' · 已登录';
      if (usingId === p.id) t += ' · 正在使用';
      return { value: 'oauth:' + p.id, text: t };
    });
    var keyItems = KEY_PROVIDERS.map(function (p?) {
      var t = p[1];
      if (pvAuthMap[p[0]]) t += (pvAuthMap[p[0]] === 'api_key' ? ' · 已配 Key' : ' · 已登录');
      if (usingId === p[0]) t += ' · 正在使用';
      return { value: 'key:' + p[0], text: t };
    });
    var customItems = customProviderCache.map(function (p?) {
      if (!p || !p.id) return null;
      var t = (p.name || p.id) + ' · ' + ((p.models || []).length) + ' 个模型';
      if (usingId === p.id) t += ' · 正在使用';
      return { value: 'custom:' + p.id, text: t };
    }).filter(function (x?) { return !!x; });
    addGroup('账号登录', oauthItems);
    addGroup('第三方 API Key', keyItems);
    addGroup('自定义接口', customItems);
    addGroup('新建', [{ value: 'new', text: '＋ 新建自定义接口' }]);
    if (!pvState.sel || !pvOptionExists(sel, pvState.sel)) pvState.sel = pvDefaultSelection(usingId);
    if (!pvOptionExists(sel, pvState.sel)) pvState.sel = sel.options.length ? sel.options[0].value : 'new';
    sel.value = pvState.sel;
    if (sel._dd) sel._dd.sync();
    var cnt = Object.keys(pvAuthMap).length + customProviderCache.length;
    if ($('pvCount')) $('pvCount').textContent = String(cnt);
    if ($('pvUsing')) $('pvUsing').textContent = pvUsingLabel(usingId);
    pvRenderDefaultLine();
  }

  function pvShowMsg(text?,  kind?) {
    var el = $('pvMsg');
    if (!el) { if (text) toast(text); return; }
    el.textContent = text || '';
    el.className = 'auth-status' + (text ? '' : ' hidden') + (kind ? ' ' + kind : '');
    if (text) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }

  function pvParseModels(text?) {
    var out: any[] = [];
    var seen: any = {};
    String(text || '').split(/[\n,]+/).forEach(function (line?) {
      line = line.trim();
      if (!line) return;
      var id = line;
      var cw = 0;
      var m = /^(.*\S)\s+([0-9]+(?:\.[0-9]+)?\s*[kmw]?)$/i.exec(line);
      if (m) {
        var n = parseTokenNum(m[2]);
        if (n >= 100) { id = m[1].trim(); cw = Math.min(n, 10000000); }
      }
      if (!id || seen[id]) return;
      seen[id] = 1;
      out.push({ id: id, contextWindow: cw });
    });
    return out;
  }

  function pvRenderEditor() {
    var box = $('pvEditor');
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll('select'), function (s2?) {
      if (s2._dd && s2._dd.destroy) s2._dd.destroy();
    });
    var flow = $('oauthFlow');
    if (S.authActive) {
      box.innerHTML = '';
      if (flow) flow.classList.remove('hidden');
      return;
    }
    if (flow) flow.classList.add('hidden');
    var sel = pvState.sel || '';
    if (sel.indexOf('custom:') === 0) pvRenderCustom(pvFindCustom(sel.slice(7)), false);
    else if (sel === 'new') pvRenderCustom(null, true);
    else if (sel.indexOf('key:') === 0) pvRenderKey(sel.slice(4));
    else if (sel.indexOf('oauth:') === 0) pvRenderOauth(sel.slice(6));
    else pvRenderCustom(null, true);
    var body = $('pvBody');
    if (body) body.scrollTop = 0;
    pvShowLoadError();
  }

  /**
   * 配置读不出来时把原因摆在表单里，并禁用保存/删除：
   * 这时候按保存会把读不到的接口整份覆盖掉，等于把用户的数据删了。
   */
  function pvShowLoadError() {
    if (!pvState.loadError) return;
    if ($('pvCount')) $('pvCount').textContent = '读取失败';
    pvShowMsg(pvState.loadError + '。先备份 home/.pi/agent 下的配置再改，现在保存会覆盖读不到的内容。', 'err');
    ['pvSave', 'pvDel', 'pvClear'].forEach(function (id?) {
      var b = $(id);
      if (b) { b.disabled = true; b.title = '配置读取失败，先修好文件'; }
    });
  }

  function pvRenderCustom(p?,  isNew?) {
    var box = $('pvEditor');
    box.innerHTML =
      '<div class="pv-head-row">' +
        '<div class="pv-head-name" id="pvHeadName"></div>' +
        '<span class="pv-badge hidden" id="pvUsingBadge">正在使用</span>' +
        '<span class="pv-badge pv-badge-def hidden" id="pvDefaultBadge">默认</span>' +
      '</div>' +
      '<div class="pv-form">' +
        '<label class="field-label">标识（英文，用于配置）</label>' +
        '<input id="pvId" class="login-input" placeholder="my-endpoint" autocapitalize="off" spellcheck="false">' +
        '<label class="field-label">显示名称（可选）</label>' +
        '<input id="pvName" class="login-input" placeholder="我的接口">' +
        '<label class="field-label">接口地址</label>' +
        '<input id="pvUrl" class="login-input" placeholder="https://example.com/v1" autocapitalize="off" spellcheck="false">' +
        '<label class="field-label">协议</label>' +
        '<select id="pvApi" class="login-input">' +
          '<option value="openai-completions">OpenAI 兼容（chat/completions）</option>' +
          '<option value="openai-responses">OpenAI Responses</option>' +
          '<option value="anthropic-messages">Anthropic 兼容（messages）</option>' +
        '</select>' +
        '<label class="field-label">认证方式</label>' +
        '<select id="pvAuthMode" class="login-input">' +
          '<option value="1">Authorization: Bearer（常用）</option>' +
          '<option value="0">x-api-key（Anthropic 原生）</option>' +
        '</select>' +
        '<label class="field-label">API Key（已保存时留空不改）</label>' +
        '<input id="pvKey" class="login-input" type="password" placeholder="粘贴 API Key" autocomplete="off" spellcheck="false">' +
        '<div class="pv-label-row">' +
          '<span class="field-label">模型（每行一个，可带窗口）</span>' +
          '<button id="pvFetch" class="link-btn pv-fetch" type="button">自动获取</button>' +
        '</div>' +
        '<textarea id="pvModels" class="login-input" rows="4" placeholder="deepseek-chat 128k&#10;gpt-4o" autocapitalize="off" spellcheck="false"></textarea>' +
        '<div class="pv-model-count" id="pvModelCount"></div>' +
        '<label class="field-label">默认上下文窗口（可选，支持 128k / 1m）</label>' +
        '<input id="pvCtx" class="login-input" type="text" placeholder="128k / 1m / 1024000" autocapitalize="off" spellcheck="false">' +
        '<label class="pv-check"><input type="checkbox" id="pvImages"><span>图片随消息一起发送（兼容多模态接口）</span></label>' +
        '<details class="pv-sample"><summary>示例模板</summary>' +
          '<div class="pv-sample-body">' +
            '<div>OpenAI 兼容：地址 https://api.deepseek.com/v1，模型 deepseek-chat 128k</div>' +
            '<div>Anthropic 原生：地址 https://api.anthropic.com，协议选 Anthropic，认证选 x-api-key，模型 claude-sonnet-4-5 200k</div>' +
            '<div>本地 Ollama：地址 http://127.0.0.1:11434/v1，模型 qwen3:8b 32k，Key 可留空</div>' +
          '</div>' +
        '</details>' +
        '<div id="pvMsg" class="auth-status hidden"></div>' +
        '<div class="pv-actions">' +
          '<button id="pvSetDefault" class="ghost-btn pv-default-btn" type="button"></button>' +
          '<button id="pvTest" class="ghost-btn" type="button">测试连接</button>' +
          '<button id="pvClear" class="ghost-btn" type="button">清除 Key</button>' +
          '<button id="pvDel" class="ghost-btn danger" type="button">删除</button>' +
          '<button id="pvSave" class="primary-btn" type="button">保存并连接</button>' +
        '</div>' +
      '</div>';

    $('pvHeadName').textContent = p ? (p.name || p.id) : '新建接口';
    var badge = $('pvUsingBadge');
    if (p && pvIsUsing(p.id)) badge.classList.remove('hidden');
    else if (p && p.hasKey) { badge.textContent = '已配 Key'; badge.classList.remove('hidden'); }
    else badge.classList.add('hidden');
    var defBadge = $('pvDefaultBadge');
    if (defBadge) defBadge.classList.toggle('hidden', !(p && pvDefaultProviderId() === p.id));

    if (p) {
      $('pvId').value = p.id || '';
      $('pvId').disabled = true;
      $('pvId').title = '已保存的接口标识不可修改';
      $('pvName').value = p.name || '';
      $('pvUrl').value = p.baseUrl || '';
      $('pvApi').value = p.api || 'openai-completions';
      $('pvAuthMode').value = p.authHeader === false ? '0' : '1';
      $('pvKey').placeholder = p.hasKey ? '已保存，留空保持不变' : '可选（本地接口可留空）';
      var lines: any[] = [];
      var ml = (p.modelList && p.modelList.length) ? p.modelList : (p.models || []).map(function (id?) { return { id: id }; });
      ml.forEach(function (m?) {
        if (!m || !m.id) return;
        var mw = (m.contextWindow && m.contextWindow !== p.contextWindow) ? ' ' + fmtCtxNum(m.contextWindow) : '';
        lines.push(m.id + mw);
      });
      $('pvModels').value = lines.join('\n');
      $('pvCtx').value = p.contextWindow ? fmtCtxNum(p.contextWindow) : '';
      $('pvImages').checked = !!p.supportsImages;
    } else {
      $('pvApi').value = 'openai-completions';
      $('pvAuthMode').value = '1';
      $('pvClear').classList.add('hidden');
      $('pvDel').classList.add('hidden');
    }
    makeDropdown($('pvApi'));
    makeDropdown($('pvAuthMode'));
    $('pvSave').addEventListener('click', function () { pvSaveCustom(p); });
    $('pvTest').addEventListener('click', pvTestCustom);
    // 新接口还没有 id，等保存之后才谈得上「默认」。
    if (p) pvWireDefault(p.id, p.name || p.id);
    else $('pvSetDefault').classList.add('hidden');
    $('pvFetch').addEventListener('click', pvFetchModels);
    $('pvModels').addEventListener('input', pvUpdateModelCount);
    pvUpdateModelCount();
    $('pvClear').addEventListener('click', function () {
      if (!p) return;
      pvClearCustomKey(p.id, p.name || p.id);
    });
    $('pvDel').addEventListener('click', function () {
      if (!p) return;
      pvDeleteCustom(p.id, p.name || p.id);
    });
  }

  function pvRenderKey(id?) {
    var name = pvKeyName(id);
    var has = pvAuthMap[id] === 'api_key';
    var using = pvIsUsing(id);
    var badgeTxt = using ? '正在使用' : (has ? '已配 Key' : '');
    $('pvEditor').innerHTML =
      '<div class="pv-head-row">' +
        '<div class="pv-head-name" id="pvHeadName"></div>' +
        '<span class="pv-badge' + (badgeTxt ? '' : ' hidden') + '" id="pvUsingBadge"></span>' +
      '</div>' +
      '<div class="login-hint">API Key 只保存在本机 <span class="mono">~/.pi/agent/auth.json</span>，不会上传。</div>' +
      '<label class="field-label">API Key</label>' +
      '<input id="pvKeyInput" class="login-input" type="password" placeholder="粘贴 API Key" autocomplete="off" spellcheck="false">' +
      '<div id="pvMsg" class="auth-status hidden"></div>' +
      '<div class="pv-actions">' +
        '<button id="pvSetDefault" class="ghost-btn pv-default-btn" type="button"></button>' +
        '<button id="pvKeyClear" class="ghost-btn' + (has ? '' : ' hidden') + '" type="button">清除 Key</button>' +
        '<button id="pvKeySave" class="primary-btn" type="button">保存并连接</button>' +
      '</div>';
    $('pvHeadName').textContent = name;
    if (badgeTxt) $('pvUsingBadge').textContent = badgeTxt;
    pvWireDefault(id, name);
    $('pvKeySave').addEventListener('click', function () { pvSaveKey(id, name); });
    $('pvKeyClear').addEventListener('click', function () { pvClearAuth(id, name); });
    $('pvKeyInput').addEventListener('keydown', function (ev?) {
      if (ev.key === 'Enter') { ev.preventDefault(); pvSaveKey(id, name); }
    });
  }

  function pvRenderOauth(id?) {
    var p = pvFindOauth(id);
    var name = p ? p.name : id;
    var note = p ? p.note : '';
    var has = !!pvAuthMap[id] && pvAuthMap[id] !== 'api_key';
    var using = pvIsUsing(id);
    var badgeTxt = using ? '正在使用' : (has ? '已登录' : '');
    $('pvEditor').innerHTML =
      '<div class="pv-head-row">' +
        '<div class="pv-head-name" id="pvHeadName"></div>' +
        '<span class="pv-badge' + (badgeTxt ? '' : ' hidden') + '" id="pvUsingBadge"></span>' +
      '</div>' +
      '<div class="login-hint" id="pvOauthHint"></div>' +
      '<div id="pvMsg" class="auth-status hidden"></div>' +
      '<div class="pv-actions">' +
        '<button id="pvSetDefault" class="ghost-btn pv-default-btn" type="button"></button>' +
        '<button id="pvOauthClear" class="ghost-btn' + (has ? '' : ' hidden') + '" type="button">清除登录</button>' +
        '<button id="pvOauthStart" class="primary-btn" type="button">开始登录</button>' +
      '</div>';
    $('pvHeadName').textContent = name;
    if (badgeTxt) $('pvUsingBadge').textContent = badgeTxt;
    pvWireDefault(id, name);
    $('pvOauthHint').textContent = (note ? note + '。' : '') + (has
      ? '已保存登录凭证，可以重新登录或清除。'
      : '用订阅账号登录。整个过程在应用内完成，不用输命令，也不会切走后台。');
    $('pvOauthStart').addEventListener('click', function () { startOAuthFlow(id, name); });
    $('pvOauthClear').addEventListener('click', function () { pvClearAuth(id, name); });
  }

  function pvReload(keepSel?) {
    pvLoad();
    if (keepSel !== true) pvState.sel = '';
    pvRenderSelect();
    pvRenderEditor();
  }

  // ---- custom dropdowns (system <select> popups look alien here) ----
  function makeDropdown(sel?) {
    if (!sel || sel._dd) return sel && sel._dd;
    sel.style.display = 'none';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dd-btn';
    sel.parentNode.insertBefore(btn, sel);
    var menu = document.createElement('div');
    menu.className = 'dd-menu hidden';
    document.body.appendChild(menu);
    function label() {
      var o = sel.options[sel.selectedIndex];
      btn.textContent = o ? o.textContent : '—';
    }
    function close() { menu.classList.add('hidden'); btn.classList.remove('open'); }
    function makeItem(o?,  idx?) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'dd-item' + (idx === sel.selectedIndex ? ' on' : '');
      b.textContent = o.textContent;
      b.addEventListener('click', function () {
        sel.selectedIndex = idx;
        label();
        close();
        try { sel.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
      });
      return b;
    }
    function openMenu() {
      menu.innerHTML = '';
      var idx = -1;
      Array.prototype.forEach.call(sel.childNodes, function (node?) {
        if (node.nodeType !== 1) return;
        if (node.tagName === 'OPTGROUP') {
          var head = document.createElement('div');
          head.className = 'dd-group';
          head.textContent = node.label || '';
          menu.appendChild(head);
          Array.prototype.forEach.call(node.children, function (o?) {
            if (o.tagName !== 'OPTION') return;
            idx++;
            menu.appendChild(makeItem(o, idx));
          });
        } else if (node.tagName === 'OPTION') {
          idx++;
          menu.appendChild(makeItem(node, idx));
        }
      });
      var r = btn.getBoundingClientRect();
      var vw = window.innerWidth || document.documentElement.clientWidth || 360;
      var vh = window.innerHeight || document.documentElement.clientHeight || 640;
      var mw = Math.min(Math.round(r.width), Math.max(120, vw - 16));
      var left = Math.max(8, Math.min(Math.round(r.left), vw - mw - 8));
      menu.style.left = left + 'px';
      menu.style.width = mw + 'px';
      menu.style.maxHeight = '300px';
      menu.style.top = '0px';
      menu.classList.remove('hidden');
      var mh = Math.min(menu.scrollHeight || 300, 300);
      var top = Math.round(r.bottom + 6);
      if (top + mh > vh - 10) {
        top = Math.max(8, vh - mh - 10);
        menu.style.maxHeight = Math.max(120, Math.min(300, vh - top - 10)) + 'px';
      }
      menu.style.top = top + 'px';
      btn.classList.add('open');
    }
    function onDocClick(e?) {
      if (e.target !== btn && !menu.contains(e.target)) close();
    }
    btn.addEventListener('click', function (e?) {
      e.stopPropagation();
      if (menu.classList.contains('hidden')) openMenu(); else close();
    });
    document.addEventListener('click', onDocClick);
    label();
    var api = {
      sync: label,
      btn: btn,
      menu: menu,
      destroy: function () {
        try { document.removeEventListener('click', onDocClick); } catch (e) {}
        if (menu.parentNode) menu.parentNode.removeChild(menu);
        if (btn.parentNode) btn.parentNode.removeChild(btn);
        sel.style.display = '';
        sel._dd = null;
      }
    };
    sel._dd = api;
    return api;
  }

  function pvUpdateModelCount() {
    var el = $('pvModelCount');
    if (!el) return;
    var n = pvParseModels((($('pvModels') || {}) as any).value).length;
    el.textContent = n ? ('共 ' + n + ' 个模型') : '';
    el.classList.toggle('hidden', !n);
  }

  /** 一键拉取接口的模型清单，填进模型框（已有内容会被替换，窗口能猜到的会带上）。 */
  function pvFetchModels() {
    var urlEl = $('pvUrl'), apiEl = $('pvApi'), authEl = $('pvAuthMode');
    var url = String((urlEl && urlEl.value) || '').trim();
    if (!url) { pvShowMsg('先填接口地址，再自动获取', 'err'); return; }
    if (!/^https?:\/\//i.test(url)) { pvShowMsg('接口地址要以 http:// 或 https:// 开头', 'err'); return; }
    if (!bridge || !bridge.fetchProviderModels) { pvShowMsg('运行时未连接', 'err'); return; }
    var key = String((($('pvKey') || {}) as any).value || '').trim();
    var api = apiEl ? apiEl.value : 'openai-completions';
    var authHeader = !authEl || authEl.value !== '0';
    var existing = pvState.sel.indexOf('custom:') === 0 ? pvFindCustom(pvState.sel.slice(7)) : null;
    var btn = $('pvFetch');
    if (btn) { btn.disabled = true; btn.textContent = '获取中…'; }
    pvShowMsg('正在从 ' + url + ' 拉取模型清单…', 'pending');
    var payload = JSON.stringify({
      url: url, key: key, authHeader: authHeader, api: api, id: existing ? existing.id : ''
    });
    var finish = function (r?) {
      if (btn) { btn.disabled = false; btn.textContent = '自动获取'; }
      if (!r) { pvShowMsg('获取失败：返回格式错误', 'err'); return; }
      if (!r.ok || !(r.models || []).length) {
        pvShowMsg('没拿到模型列表' + (r.status ? '（HTTP ' + r.status + '）' : '') +
          (r.detail ? '：' + r.detail : '') + '。可以手动填写模型 ID。', 'err');
        return;
      }
      var lines = r.models.map(function (m?) {
        return m.contextWindow ? (m.id + ' ' + fmtCtxNum(m.contextWindow)) : m.id;
      });
      var box = $('pvModels');
      if (box) box.value = lines.join('\n');
      pvUpdateModelCount();
      pvShowMsg('已获取 ' + r.models.length + ' 个模型，检查一下再保存。', 'ok');
    };
    // 同 testProviderJson：网络请求不能占着 JS 线程。
    if (bridge.fetchProviderModelsAsync) {
      pvModelsDone = finish;
      try { bridge.fetchProviderModelsAsync(payload); } catch (e) { pvModelsDone = null; finish(null); }
      return;
    }
    setTimeout(function () {
      var r = null;
      try { r = JSON.parse(bridge.fetchProviderModels(payload) || '{}'); } catch (e) { r = null; }
      finish(r);
    }, 30);
  }

  var pvModelsDone = null;
  window.piProviderModelsResult = function (r?) {
    var fn = pvModelsDone;
    pvModelsDone = null;
    if (typeof fn === 'function') { try { fn(r && typeof r === 'object' ? r : null); } catch (e) {} }
  };

  function pvSaveKey(id?,  name?) {
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    var inp = $('pvKeyInput');
    var key = inp ? String(inp.value || '').trim() : '';
    if (!key) { pvShowMsg('API Key 不能为空', 'err'); return; }
    if (!bridge || !bridge.saveApiKey) { pvShowMsg('运行时未连接', 'err'); return; }
    var r;
    try { r = bridge.saveApiKey(id, key); } catch (e) { r = 'error: ' + (e && e.message ? e.message : e); }
    if (r === 'ok') {
      if (inp) inp.value = '';
      closeLogin();
      toast('已保存，正在连接…');
      S.pendingProvider = id;
      S.model = null;
      setStatus('busy', '连接中');
      restartRpc();
      setTimeout(reload, 1200);
    } else {
      pvShowMsg(String(r || '保存失败').replace(/^error:\s*/, ''), 'err');
    }
  }

  function pvSaveCustom(existing?) {
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    var idEl = $('pvId'), nameEl = $('pvName'), urlEl = $('pvUrl'), apiEl = $('pvApi'), authEl = $('pvAuthMode');
    var keyEl = $('pvKey'), modelsEl = $('pvModels'), ctxEl = $('pvCtx'), imgEl = $('pvImages');
    if (!idEl || !nameEl || !urlEl || !apiEl || !authEl) return;
    var id = existing ? existing.id : String(idEl.value || '').trim().toLowerCase();
    var name = String(nameEl.value || '').trim();
    var url = String(urlEl.value || '').trim();
    var api = apiEl.value;
    var authHeader = !authEl || authEl.value !== '0';
    var key = String((keyEl && keyEl.value) || '').trim();
    var modelsTxt = String((modelsEl && modelsEl.value) || '').trim();
    var ctxRaw = String((ctxEl && ctxEl.value) || '').trim();
    var ctx = parseTokenNum(ctxRaw);
    if (!id) { pvShowMsg('标识不能为空', 'err'); return; }
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id)) { pvShowMsg('标识只能用 a-z、0-9 和 -，且以字母或数字开头', 'err'); return; }
    if (!url) { pvShowMsg('接口地址不能为空', 'err'); return; }
    if (!/^https?:\/\//i.test(url)) { pvShowMsg('接口地址要以 http:// 或 https:// 开头', 'err'); return; }
    if (!modelsTxt) { pvShowMsg('至少填一个模型 ID', 'err'); return; }
    if (ctxRaw && !(ctx > 0)) { pvShowMsg('上下文窗口格式应为 128k / 1m / 1024000', 'err'); return; }
    if (ctx > 10000000) ctx = 10000000;
    var models = pvParseModels(modelsTxt);
    if (!models.length) { pvShowMsg('至少填一个模型 ID', 'err'); return; }
    if (!bridge || !bridge.saveCustomProviderEx) { pvShowMsg('运行时未连接', 'err'); return; }
    var payload = {
      id: id, name: name, baseUrl: url, api: api, authHeader: authHeader, key: key,
      contextWindow: ctx | 0, supportsImages: !!(imgEl && imgEl.checked), models: models
    };
    var r;
    try { r = bridge.saveCustomProviderEx(JSON.stringify(payload)); } catch (e) { r = 'error: ' + (e && e.message ? e.message : e); }
    if (r === 'ok') {
      closeLogin();
      toast('接口已保存，正在连接…');
      S.pendingProvider = id;
      S.model = null;
      setStatus('busy', '连接中');
      restartRpc();
      setTimeout(reload, 1800);
    } else {
      pvShowMsg(String(r || '保存失败').replace(/^error:\s*/, ''), 'err');
    }
  }

  function pvTestCustom() {
    var url = String((($('pvUrl') || {}) as any).value || '').trim();
    var key = String((($('pvKey') || {}) as any).value || '').trim();
    var api = $('pvApi') ? $('pvApi').value : 'openai-completions';
    var authHeader = !$('pvAuthMode') || $('pvAuthMode').value !== '0';
    var existing = pvState.sel.indexOf('custom:') === 0 ? pvFindCustom(pvState.sel.slice(7)) : null;
    if (!url) { pvShowMsg('先填接口地址', 'err'); return; }
    if (!/^https?:\/\//i.test(url)) { pvShowMsg('接口地址要以 http:// 或 https:// 开头', 'err'); return; }
    if (!bridge || !bridge.testProviderJson) { pvShowMsg('运行时未连接', 'err'); return; }
    pvShowMsg('正在测试 ' + url + ' …', 'pending');
    var payload = JSON.stringify({
      url: url, key: key, authHeader: authHeader, api: api, id: existing ? existing.id : ''
    });
    // 网络探测最长要 8 秒，同步调用会把整个界面冻住。
    var done = function (r?) {
      if (!r) { pvShowMsg('测试失败：返回格式错误', 'err'); return; }
      if (r.ok) pvShowMsg('连接成功（HTTP ' + r.status + '）' + (r.detail ? ' · ' + r.detail : ''), 'ok');
      else pvShowMsg('连接失败' + (r.status ? '（HTTP ' + r.status + '）' : '') + (r.detail ? '：' + r.detail : ''), 'err');
    };
    if (bridge.testProviderAsync) {
      pvTestDone = done;
      try { bridge.testProviderAsync(payload); } catch (e) { pvTestDone = null; done(null); }
      return;
    }
    setTimeout(function () {
      var r = null;
      try { r = JSON.parse(bridge.testProviderJson(payload) || '{}'); } catch (e) { r = null; }
      done(r);
    }, 30);
  }

  var pvTestDone = null;
  window.piTestProviderResult = function (r?) {
    var fn = pvTestDone;
    pvTestDone = null;
    if (typeof fn === 'function') { try { fn(r && typeof r === 'object' ? r : null); } catch (e) {} }
  };

  function pvClearAuth(id?,  name?) {
    piConfirm('清除「' + (name || id) + '」保存的登录 / Key？', '清除', true).then(function (ok?) {
      if (!ok) return;
      var r = 'error: 运行时未连接';
      try {
        if (bridge && bridge.clearAuthProvider) r = bridge.clearAuthProvider(id);
      } catch (e) { r = 'error: ' + (e && e.message ? e.message : e); }
      if (r === 'ok') { toast('已清除'); pvReload(true); }
      else pvShowMsg(String(r || '清除失败').replace(/^error:\s*/, ''), 'err');
    });
  }

  function pvClearCustomKey(id?,  name?) {
    piConfirm('清除「' + (name || id) + '」保存的 API Key？', '清除', true).then(function (ok?) {
      if (!ok) return;
      var r = 'error: 运行时未连接';
      try {
        if (bridge && bridge.clearCustomProviderKey) r = bridge.clearCustomProviderKey(id);
      } catch (e) { r = 'error: ' + (e && e.message ? e.message : e); }
      if (r === 'ok') { toast('已清除 Key'); pvReload(true); }
      else pvShowMsg(String(r || '清除失败').replace(/^error:\s*/, ''), 'err');
    });
  }

  function pvDeleteCustom(id?,  name?) {
    piConfirm('删除接口「' + (name || id) + '」？模型列表里它的模型也会一起消失。', '删除', true).then(function (ok?) {
      if (!ok) return;
      var r = 'error: 运行时未连接';
      try {
        if (bridge && bridge.deleteCustomProvider) r = bridge.deleteCustomProvider(id);
      } catch (e) { r = 'error: ' + (e && e.message ? e.message : e); }
      if (r === 'ok') {
        toast('接口已删除');
        pvState.sel = '';
        pvLoad();
        pvRenderSelect();
        pvRenderEditor();
      } else {
        pvShowMsg(String(r || '删除失败').replace(/^error:\s*/, ''), 'err');
      }
    });
  }

  function resetAuthFlow() {
    S.authActive = false;
    S.authBuffer = '';
    S.authUrl = '';
    S.authProvider = '';
    S.authEnterpriseSent = false;
    $('oauthStatus').textContent = '';
    $('deviceCode').classList.add('hidden');
    $('deviceCode').textContent = '';
    $('oauthUrlRow').classList.add('hidden');
    $('oauthCodeRow').classList.add('hidden');
    $('authCode').value = '';
  }

  function startOAuthFlow(id?,  name?) {
    for (var oi = 0; oi < SLOT_MAX; oi++) {
      if (slots[oi].streaming) { toast('还有会话在跑，先停止再登录'); return; }
    }
    resetAuthFlow();
    S.authActive = true;
    S.authProvider = id;
    S.rpcRunning = false;
    for (var si2 = 0; si2 < SLOT_MAX; si2++) {
      slots[si2].rpcRunning = false;
      slots[si2].started = false;
      slots[si2].turnState = 'idle';
    }
    renderSlotChips();
    setSendStop(false);
    $('oauthFlow').classList.remove('hidden');
    $('oauthStatus').textContent = '正在启动 ' + (name || id) + ' 登录…';
    setStatus('busy', '登录中');
    if (bridge) bridge.startOAuth(id);
  }

  function authViewStatus(text?) {
    $('oauthStatus').textContent = text;
  }

  function updateAuthView() {
    if (!S.authActive) return;
    var buf = S.authBuffer;
    if (!buf) return;
    var low = buf.toLowerCase();

    var m = buf.match(/https:\/\/[^\s"'<>\u001b]+/);
    if (m) {
      var url = m[0].replace(/[),.;]+$/, '');
      if (url.indexOf('authorize') >= 0 || url.indexOf('oauth') >= 0 || url.indexOf('device') >= 0 || url.indexOf('login') >= 0 || !S.authUrl) {
        S.authUrl = url;
      }
    }

    var dev = buf.match(/(?:enter code|device code)[:\s]*([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)/i);
    if (dev) {
      $('deviceCode').classList.remove('hidden');
      $('deviceCode').textContent = dev[1];
    }

    // GitHub Copilot 先问企业域名，留空就是 github.com
    if (/github enterprise url\/domain/i.test(buf) && !S.authEnterpriseSent) {
      S.authEnterpriseSent = true;
      if (bridge) bridge.authInput('');
    }

    var needsCode = /paste the code|code#state|final redirect|redirect url|paste the final|paste the authorization|authorization code|callback url/i.test(low);
    if (needsCode) {
      $('oauthCodeRow').classList.remove('hidden');
      $('authCode').placeholder = /redirect|callback url/i.test(low)
        ? '粘贴浏览器地址栏里的最终回调地址'
        : '粘贴页面上的授权码（code#state）';
    }

    if (S.authUrl) $('oauthUrlRow').classList.remove('hidden');

    if (needsCode) {
      authViewStatus('登录页已打开。请把页面上的授权码 / 回调地址粘贴到下面提交。');
    } else if (dev) {
      authViewStatus('在登录页里输入设备码 ' + dev[1] + '，完成后会自动继续。');
    } else if (S.authUrl) {
      authViewStatus('登录链接已生成，点“打开登录页”在应用内完成。');
    } else {
      var tail = buf.slice(-220).trim();
      if (tail) authViewStatus(tail);
    }
  }

  function submitAuthCode() {
    var v = $('authCode').value.trim();
    if (!v) { toast('先粘贴授权码或回调地址'); return; }
    if (bridge) bridge.authInput(v);
    authViewStatus('已提交，正在完成登录…');
  }

  function cancelAuth() {
    if (bridge) bridge.authCancel();
    resetAuthFlow();
    $('oauthFlow').classList.add('hidden');
    setTimeout(startRpc, 400);
    pvLoad();
    pvRenderSelect();
    pvRenderEditor();
  }

  function piAuthLine(text?) {
    if (!S.authActive) return;
    var clean = stripAnsiJs(text);
    if (!clean) return;
    S.authBuffer += clean;
    if (S.authBuffer.length > 8000) S.authBuffer = S.authBuffer.slice(-8000);
    updateAuthView();
  }

  function piAuthState(state?,  detail?) {
    if (state === 'running') {
      setStatus('busy', '登录中');
      authViewStatus('等待授权…');
    } else if (state === 'success') {
      resetAuthFlow();
      $('oauthFlow').classList.add('hidden');
      closeLogin();
      toast('登录成功');
      S.pendingProvider = null;
      S.model = null;
      setStatus('busy', '连接中');
      restartRpc();
      setTimeout(reload, 1200);
    } else if (state === 'cancelled') {
      authViewStatus('登录已取消');
    } else if (state === 'error') {
      S.authActive = false;
      setStatus('err', '失败');
      $('oauthFlow').classList.remove('hidden');
      $('oauthCodeRow').classList.remove('hidden');
      authViewStatus('登录失败：\n' + (detail || ''));
    }
  }

  // ---------------- send ----------------
  var wrapH = 0, chatPadSig = '';
  function syncChatPadding(bottomOverride?) {
    try {
      var cw = $('composerWrap');
      if (!cw) return;
      // Height comes from a ResizeObserver; reading getBoundingClientRect on
      // every keystroke forced a synchronous layout mid-typing.
      var h = wrapH;
      if (!h) h = cw.getBoundingClientRect().height || 100;
      var bottom = typeof bottomOverride === 'number' ? bottomOverride : keyboardMetrics().bottom;
      var sig = Math.round(h) + ':' + bottom;
      if (sig === chatPadSig) return;
      chatPadSig = sig;
      // 24px breathing room keeps the last copy/bookmark row above the pill
      // even after the textarea grows to several lines.
      document.documentElement.style.setProperty('--chat-pad', Math.round(h + bottom + 24) + 'px');
      // 聊天区真正能看见的高度。
      //
      // 提问卡片的上限要用它，不能用 100vh：安卓上 adjustResize 不缩窗口，
      // 100vh 恒等于整块布局高度，键盘弹起或底栏占位后比可见区大得多 ——
      // 卡片会同时超出屏幕上下两头，题干被裁掉、按钮在屏外。
      // 用 chatScroll 的 clientHeight 减掉 composer 的占位（--chat-pad 里的
      // 部分是 padding，不算在 clientHeight 里，所以这里只减 composer 本身）。
      try {
        var cs = $('chatScroll');
        var viewH = cs && cs.clientHeight ? cs.clientHeight : (window.innerHeight || 600);
        document.documentElement.style.setProperty('--chat-view-h', Math.round(viewH) + 'px');
      } catch (e2) {}
    } catch (e) {}
  }
  function watchComposerHeight() {
    try {
      var cw = $('composerWrap');
      if (!cw || !window.ResizeObserver) return;
      new ResizeObserver(function (entries?) {
        var e = entries && entries[0];
        if (!e) return;
        wrapH = e.contentRect ? e.contentRect.height : cw.getBoundingClientRect().height;
        chatPadSig = '';
        syncChatPadding();
      }).observe(cw);
      wrapH = cw.getBoundingClientRect().height;
    } catch (e) {}
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(168, input.scrollHeight) + 'px';
    syncChatPadding();
  }

  var voiceBase = '', voiceActive = false;
  function stopVoiceUi() {
    voiceActive = false;
    var b = $('voiceBtn');
    if (b) b.classList.remove('rec');
  }
  function toggleVoice() {
    if (voiceActive) {
      try { if (bridge && bridge.stopVoice) bridge.stopVoice(); } catch (e) {}
      stopVoiceUi();
      return;
    }
    voiceBase = input.value;
    voiceActive = true;
    var b = $('voiceBtn');
    if (b) b.classList.add('rec');
    if (bridge && bridge.startVoice) bridge.startVoice();
    else { stopVoiceUi(); toast('语音接口未连接'); }
  }

  // An attachment is either {path, ...} (copied to the workspace by the native
  // picker, streamed when needed — no size limit) or {data, mimeType} (a small
  // image read by the WebView file input, used only as a fallback).
  function attachKind(a?) {
    if (!a) return 'file';
    if (a.kind) return a.kind;
    var mime = String(a.mimeType || a.mime || '');
    var p = String(a.path || a.name || '');
    if (/^image\//.test(mime) || (!mime && isImagePath(p))) return 'image';
    if (/^video\//.test(mime) || (!mime && isVideoPath(p))) return 'video';
    if (/^audio\//.test(mime) || (!mime && isAudioPath(p))) return 'audio';
    return 'file';
  }
  function attachLabel(a?) {
    var kind = attachKind(a);
    if (a.name) return a.name;
    if (a.path) return String(a.path).split('/').pop();
    if (kind === 'image') return '图片';
    return '文件';
  }
  function renderAttachChips() {
    var box = $('attachChips');
    box.innerHTML = '';
    if (!S.images || !S.images.length) { box.classList.add('hidden'); syncChatPadding(); return; }
    box.classList.remove('hidden');
    S.images.forEach(function (a?,  i?) {
      var kind = attachKind(a);
      var c = document.createElement('span');
      c.className = 'attach-chip attach-img-chip attach-' + kind;
      var thumb = null;
      if (kind === 'image') {
        thumb = document.createElement('img');
        thumb.className = 'attach-thumb';
        thumb.alt = attachLabel(a);
        if (a.data) thumb.src = 'data:' + (a.mimeType || 'image/jpeg') + ';base64,' + a.data;
        else if (a.path) loadThumb(a.path, function (src?) { if (src) thumb.src = src; });
      } else {
        thumb = document.createElement('span');
        thumb.className = 'attach-thumb attach-glyph';
        thumb.textContent = kind === 'video' ? '▶' : (kind === 'audio' ? '♪' : '📄');
      }
      var nm = document.createElement('span');
      nm.className = 'attach-name';
      var lbl = attachLabel(a);
      if (a.size) lbl += ' · ' + fmtSize(a.size);
      nm.textContent = lbl;
      var x = document.createElement('button');
      x.textContent = '×';
      x.addEventListener('click', function () { S.images.splice(i, 1); renderAttachChips(); });
      c.appendChild(thumb);
      c.appendChild(nm);
      c.appendChild(x);
      box.appendChild(c);
    });
    try { updateSendBtn(); } catch (e) {}
    syncChatPadding();
  }
  function addAttachFiles(files?) {
    if (!S.images) S.images = [];
    Array.prototype.slice.call(files || []).forEach(function (f?) {
      // The WebView fallback has no streaming import, so only small images are
      // taken here; everything else goes through the native picker.
      if (!/^image\//.test(f.type || '') || f.size > 8 * 1024 * 1024) {
        toast('这个入口只收 8 MB 以内的图片，其他文件请用「更多 → 附件」');
        return;
      }
      var rd = new FileReader();
      rd.onload = function () {
        var s = String(rd.result || '');
        var comma = s.indexOf(',');
        if (comma > 0) S.images.push({ kind: 'image', data: s.slice(comma + 1), mimeType: f.type, name: f.name || '', size: f.size || 0 });
        renderAttachChips();
      };
      rd.onerror = function () {
        toast('读取图片失败：' + ((rd.error && rd.error.name) || '未知错误'));
      };
      rd.readAsDataURL(f);
    });
  }

  // Turn composer attachments into what the model can actually receive:
  // bounded JPEGs for images, evenly spaced stills for a video, and a text note
  // naming the workspace path so the agent can run ffprobe/ffmpeg itself.
  function packAttachments(imgs?) {
    var out = { images: [], notes: [] };
    (imgs || []).forEach(function (a?) {
      var kind = attachKind(a);
      if (kind === 'image') {
        var imgData = null, imgMime = 'image/jpeg';
        if (a.data) {
          imgData = a.data;
          imgMime = a.mimeType || 'image/jpeg';
        } else if (a.path) {
          var r: any = {};
          try { r = JSON.parse(bridge.prepareImage ? bridge.prepareImage(a.path, 1568) : '{}'); } catch (e) { r = {}; }
          if (r && r.ok && r.data) {
            imgData = r.data;
            imgMime = r.mime || 'image/jpeg';
          } else {
            // The native photo pipeline never fails for ordinary shots; if it
            // does, still tell the model a photo was attached (with its path)
            // instead of silently leaving only the bubble on our side.
            out.notes.push('[图片] ' + a.path + (r && r.error ? '（读取失败：' + r.error + '）' : ''));
            return;
          }
        }
        if (!imgData) return;
        // Pi drops image blocks for models whose config lacks input:"image".
        // We cannot change that here, but we can stop the model from seeing a
        // bare "(image omitted ...)" placeholder: describe the attachment in
        // text so it can read it with its own tools if it has any.
        out.images.push({ type: 'image', data: imgData, mimeType: imgMime });
        var imageNote = '[图片附件] 这是一张图片，请直接查看随消息发送的图片内容；';
        if (a.path) imageNote += '图片文件：' + a.path + '。如果看不到图片但可以使用工具，请先用 bash 执行 pwd 确认工作目录，再用 read 打开这个路径。';
        else imageNote += '如果看不到图片也不要说图片被省略，用户已经把图片一起发过来了。';
        out.notes.push(imageNote);
        return;
      }
      if (kind === 'video' && a.path) {
        var info = mediaInfo(a.path);
        var frames: any = {};
        try { frames = JSON.parse(bridge.videoFrames ? bridge.videoFrames(a.path, 6, 1024) : '{}'); } catch (e) { frames = {}; }
        var list = (frames && frames.frames) || [];
        var desc = '[视频] ' + a.path;
        if (info && info.durationMs) desc += ' · 时长 ' + fmtDuration(info.durationMs);
        if (info && info.width) desc += ' · ' + info.width + '×' + info.height;
        desc += '（文件在工作区，可用 ffprobe / ffmpeg 进一步处理）';
        out.notes.push(desc);
        list.forEach(function (fr?,  i?) {
          if (!fr || !fr.path) return;
          var r2: any = {};
          try { r2 = JSON.parse(bridge.prepareImage ? bridge.prepareImage(fr.path, 1024) : '{}'); } catch (e) { r2 = {}; }
          if (r2 && r2.ok && r2.data) {
            out.images.push({ type: 'image', data: r2.data, mimeType: 'image/jpeg' });
            out.notes.push('第 ' + (i + 1) + ' 帧，约 ' + fmtDuration(fr.atMs));
          }
        });
        if (list.length) out.notes.push('以上是视频的关键帧。');
        return;
      }
      if (a.path) {
        out.notes.push('[' + (kind === 'audio' ? '音频' : '附件') + '] ' + a.path);
        return;
      }
      if (a.name) out.notes.push('[附件] ' + a.name);
    });
    return out;
  }
  function withNotes(text?,  notes?) {
    if (!notes || !notes.length) return text;
    return (text ? text + '\n\n' : '') + notes.join('\n');
  }

  function submit() {
    hideSlashMenu();
    var text = input.value.trim();
    var imgs = (S.images || []).slice();
    if (!text && !imgs.length) return;
    // 手敲出来的应用命令也留在本地处理：RPC 模式不认 /reload、/compact 这类
    // 文本命令，直接发过去只会被当普通消息交给模型。/skill:名字 不在此列，照旧给 Pi 展开。
    if (!imgs.length && /^\/(reload|skills|mcp|compact|context|cost|usage|new|model|settings|files|outline|notices|storage|help|agents)$/i.test(text)) {
      input.value = '';
      autoGrow();
      updateSendBtn();
      clearDraft();
      runPlusCommand(text.toLowerCase());
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      addNotice('当前没有网络，这条消息没有发送。连上网络后再试。');
      toast('当前没有网络');
      return;
    }
    if (!checkBudget()) return;
    // 有引用时把引用块拼在最前面（markdown 引用，模型能读懂；气泡里渲染成引用块）
    if (S.quote) {
      text = '> ' + S.quote + '\n\n' + text;
      clearQuote();
    }
    if (!imgs.length) { sendWith(text, [], { images: [], notes: [] }); return; }
    // Decoding a photo or pulling video frames takes a moment; paint the status
    // first so the tap does not feel dead.
    setStatus('busy', '处理附件');
    setTimeout(function () {
      var packed = { images: [], notes: [] };
      try { packed = packAttachments(imgs); } catch (e) { packed = { images: [], notes: [] }; }
      sendWith(text, imgs, packed);
    }, 30);
  }

  function sendWith(text?,  imgs?,  packed?) {
    packed = packed || { images: [], notes: [] };
    var rawText = text;
    text = withNotes(text, packed.notes);
    var modelImages = packed.images;
    if (!S.rpcRunning) {
      var ps = slots[activeSlot];
      var pendingBubble = addUser(rawText, imgs);
      ps.pendingSend = {
        text: text || '请看这些图片',
        rawText: rawText,
        images: modelImages,
        composerImgs: imgs,
        bubble: pendingBubble
      };
      var ptag = document.createElement('span');
      ptag.className = 'queue-tag';
      ptag.textContent = '等待连接 · 启动后自动发送';
      pendingBubble.querySelector('.bubble').appendChild(ptag);
      ps.pendingBubble = pendingBubble;
      ps.pendingTag = ptag;
      input.value = '';
      autoGrow();
      S.images = [];
      renderAttachChips();
      updateSendBtn();
      clearDraft();
      setStatus('busy', '连接中');
      addBootNotice('正在连接 Pi，连接后自动发送这条消息…');
      if (ps.pendingTimer) clearTimeout(ps.pendingTimer);
      ps.pendingTimer = setTimeout(function () {
        var pend = ps.pendingSend;
        if (!pend) return;
        ps.pendingSend = null;
        ps.pendingBubble = null;
        ps.pendingTag = null;
        if (pend.bubble && pend.bubble.remove) pend.bubble.remove();
        // Never drop what the user typed: text, attachments and the draft all
        // come back so a retry costs one tap.
        input.value = pend.rawText != null ? pend.rawText : (pend.text || '');
        S.images = pend.composerImgs || [];
        renderAttachChips(); autoGrow(); updateSendBtn();
        saveDraft();
        clearBootNotice();
        setStatus('err', '超时');
        toast('Pi 启动超时，消息已放回输入框');
        addNotice('Pi 启动超时，待发消息和附件已放回输入框，可重试。');
      }, 20000);
      ensureSlotStarted(activeSlot);
      return;
    }
    var wasStreaming = !!S.streaming;
    var sendMode = currentSendMode();
    S.promptWasStreaming = wasStreaming;
    var queuedFollow = wasStreaming && sendMode === 'followUp';
    // A queued follow-up only appears in the pending strip; its bubble is
    // inserted when it is actually sent, after the current answer ends.
    if (!queuedFollow) {
      var uel = addUser(rawText, imgs);
      if (wasStreaming) {
        uel.classList.add('queued-steer');
        var tag = document.createElement('span');
        tag.className = 'queue-tag';
        tag.textContent = '插入中 · 当前工具后生效';
        uel.querySelector('.bubble').appendChild(tag);
        // Remember it: the tag used to stay on the bubble forever, still
        // claiming the message was waiting long after it had been delivered.
        slots[activeSlot].steerTag = tag;
      }
    }
    input.value = '';
    autoGrow();
    updateSendBtn();
    if (queuedFollow) {
      var qs = slots[activeSlot];
      if (!qs.queuedPrompts) qs.queuedPrompts = [];
      qs.queuedPrompts.push({
        text: text || '请看这些图片',
        images: modelImages
      });
      setStatus('busy', '排队 ' + qs.queuedPrompts.length);
      try { updateQueueHint(); } catch (e) {}
      try { renderQueuedPrompts(); } catch (e) {}
      toast('已排队，本轮结束后自动发送');
      clearDraft();
      S.images = [];
      renderAttachChips();
      setTimeout(function () { scrollBottom(true); }, 60);
      return;
    }
    setStatus('busy', '已发送');
    setSendStop(true);
    var extra: any = { message: text || '请看这些图片' };
    if (wasStreaming) extra.streamingBehavior = 'steer';
    if (modelImages.length) extra.images = modelImages;
    if (wasStreaming) toast('已插入当前轮');
    var promptSlot = renderSlot;
    var sentAt = Date.now();
    var turnEpoch = S.turnEpoch || 0;
    try {
      var sp = slots[promptSlot];
      sp.sawActivity = false;
      sp.sawAssistant = false;
      sp.fresh = false;
      // Keep the full title; the chip ellipsizes with CSS and the drawer uses
      // the same text, so the two never disagree.
      sp.title = (text || (modelImages.length ? '图片' : '')).replace(/\s+/g, ' ').trim();
      sp.lastActive = sentAt;
      renderSlotChips();
    } catch (e) {}
    // The main agent is the 主理人: it decides when to dispatch subtasks via
    // the `subagent` tool. Broadcasting the same prompt to every idle slot is
    // not a sub-agent pattern and is intentionally gone.
    sendCmd('prompt', extra, function (r?) {
      if (r && !r.success) {
        var spf = slots[promptSlot];
        if (spf) spf.promptFailedAt = Date.now();
        if (promptSlot === activeSlot) setSendStop(false);
        addNotice('发送失败：' + (r.error || '未连接') + '（会话 ' + (promptSlot + 1) + '）');
      }
    });
    setTimeout(function () {
      // The user may have switched slots while this prompt was quiet; never
      // write a timeout error into whichever slot happens to be visible now.
      if (promptSlot !== activeSlot) return;
      if ((S.turnEpoch || 0) !== turnEpoch) return;   // 已经换过会话，旧提示作废
      var sl = slots[promptSlot];
      if (sl && sl.promptFailedAt && Date.now() - sl.promptFailedAt < 15000) return;
      var quiet = !sl || (!sl.sawActivity && !sl.streaming && !sl.current);
      if (quiet) {
        addNotice('Pi 没有响应。点右上角菜单 → 刷新连接，或打开终端查看错误。');
        setStatus('err', '无响应');
        setSendStop(false);
      }
    }, 10000);
    // 等待模型响应时把已等待时长写进状态行。
    //
    // 起点存在 slot 上（slots[n].turnStartedAt），不是局部变量：切到别的会话
    // 再切回来、退到后台再回来，局部计时器早没了，秒数会从 0 重新数 ——
    // 用户看到的是「明明等了 40 秒，怎么又变成 3s」。
    var slWait = slots[promptSlot];
    if (slWait) {
      if (!slWait.turnStartedAt) slWait.turnStartedAt = Date.now();
      slWait.turnEpoch = turnEpoch;
    }
    startTurnTicker(promptSlot, turnEpoch);
    setTimeout(function () { scrollBottom(true); }, 90);
    clearDraft();
    S.images = [];
    renderAttachChips();
  }

  /**
   * 状态行的秒数计时器。
   *
   * 起点读 slots[n].turnStartedAt（跨重进/切会话都在），只在真正开始新一轮时
   * 由调用方重置。计时器本身允许重复调用：同一轮里再调一次只是重排，不会
   * 出现两个 interval 同时改状态行。
   */
  function startTurnTicker(slot?,  epoch?) {
    slot = clampSlot(slot);
    var sl = slots[slot];
    if (!sl) return;
    if (sl.turnTimer) { clearInterval(sl.turnTimer); sl.turnTimer = 0; }
    sl.turnTimer = setInterval(function () {
      // 轮次换了、或这一轮已经结束，就停。
      if ((S.turnEpoch || 0) !== epoch || sl.turnEpoch !== epoch) {
        clearInterval(sl.turnTimer); sl.turnTimer = 0; return;
      }
      var t0 = sl.turnStartedAt || 0;
      if (!t0) { clearInterval(sl.turnTimer); sl.turnTimer = 0; return; }
      if (slot !== activeSlot) return; // 后台会话不抢状态行
      var secs = Math.round((Date.now() - t0) / 1000);
      if (secs < 2) return;
      // 秒数走独立的 #statusTimer，状态标签本身必须短：
      // 拼成「12s · 正在向你提问」时，单行放不下，省略号会把语义吃掉。
      var tool = sl.currentTool ? String(sl.currentTool).trim() : '';
      setStatus('busy', tool || '等模型', secs);
    }, 1000);
  }

  function abort() {
    if (!S.rpcRunning) return;
    var sl = slots[activeSlot];
    if (sl && sl.queuedPrompts && sl.queuedPrompts.length) {
      sl.queuedPrompts.length = 0;
      renderQueuedPrompts();
      updateQueueHint();
      toast('已取消排队消息');
    }
    sendCmd('abort');
    // 如果这一轮还没吐出任何内容，立刻撤掉空卡片，别等 Pi 的响应再来收尾。
    var v = S.current;
    if (v && v.el && v.el.parentNode && !String(v.body.textContent || '').trim() &&
        !v.body.querySelector('.tool-card, .thinking, img, video, audio')) {
      S.current = null;
      v.el.parentNode.removeChild(v.el);
    }
    setStatus('busy', '停止中');
  }

  function newSession(force?) {
    closeDrawer();
    var limit = Math.min(Math.max(1, parallelLimit || 1), SLOT_MAX);
    if (S.streaming && !force) {
      // 运行中新建：原会话留在后台继续跑，换个空闲槽来开新会话
      var ns = -1;
      if (activeSlot !== 0 && !slotBusy(slots[0])) ns = 0;
      if (ns < 0) {
        for (var ni = 1; ni < SLOT_MAX; ni++) {
          if (ni !== activeSlot && !slotBusy(slots[ni])) { ns = ni; break; }
        }
      }
      if (ns >= 0) {
        switchSlot(ns);
        toast('原会话留在后台继续跑');
        newSession(false);
        return;
      }
      piConfirm('当前任务还在运行，新建对话会先停止它。继续？', '新建对话', true).then(function (ok?) {
        if (ok) newSession(true);
      });
      return;
    }
    if (S.streaming) {
      // Never kill a running task: hop to an idle parallel slot instead.
      if (limit > 1) {
        var target = -1;
        for (var i = 0; i < limit; i++) {
          if (i !== activeSlot && !slots[i].streaming) { target = i; break; }
        }
        if (target >= 0) {
          if (target >= slotCount) {
            slotCount = target + 1;
            try { localStorage.setItem(SLOT_COUNT_KEY, String(slotCount)); } catch (e) {}
          }
          switchSlot(target);
          markSlotFresh(target);
          if (!slots[target].rpcRunning) {
            slots[target].pendingNew = true;
            ensureSlotStarted(target);
          } else {
            sendCmdTo(target, 'new_session', {}, null);
          }
          toast('已切到新会话，原任务继续跑');
          return;
        }
        toast('并行槽都占满了，先停一个再开');
        return;
      }
      try { sendCmd('abort'); } catch (e) {}
      markSlotFresh(activeSlot);
      setStatus('busy', '结束中');
      toast('已停止当前轮，正在新建会话');
      var tries = 0;
      (function waitIdle() {
        if (slots[activeSlot].streaming && tries++ < 30) { setTimeout(waitIdle, 200); return; }
        try { sendCmdTo(activeSlot, 'new_session'); } catch (e) {}
      })();
      return;
    }
    if (!S.rpcRunning) {
      slots[activeSlot].pendingNew = true;
      ensureSlotStarted(activeSlot);
      setStatus('busy', '新会话');
      addBootNotice('正在启动 Pi，连接后自动新建会话…');
      toast('正在启动新会话…');
      return;
    }
    clearDraft();
    input.value = '';
    autoGrow();
    updateSendBtn();
    markSlotFresh(activeSlot);
    sendCmd('new_session');
    toast('新会话');
  }


  // ---------------- wiring ----------------
  function wire() {
    $('menuBtn').addEventListener('click', openDrawer);
    $('wPrimary').addEventListener('click', welcomePrimary);
    $('wSecondary').addEventListener('click', welcomeSecondary);
    $('wBack').addEventListener('click', function () { if (welcomeStep > 0) welcomeGo(welcomeStep - 1); });
    $('wBack').addEventListener('click', function () { if (welcomeStep > 0) welcomeGo(welcomeStep - 1); });
    if ($('quoteClear')) $('quoteClear').addEventListener('click', function () { clearQuote(); try { input.focus(); } catch (e) {} });
    if ($('wLibOpen')) $('wLibOpen').addEventListener('click', function () { welcomeOpenComponents(true); });
    $('wApiRefresh').addEventListener('click', function () { refreshWelcomeStatus(); toast('已刷新接口状态'); });
    $('wApiConfig').addEventListener('click', function () { openLogin('key'); });
    $('wBatteryBtn').addEventListener('click', function () {
      var ok = true;
      try { ok = bridge.requestIgnoreBatteryOptimizations(); } catch (e) { ok = false; }
      if (ok === false) toast('无法打开电池设置，请到系统设置里手动允许');
    });
    $('diagScrim').addEventListener('click', closeDiagnostics);
    $('diagClose').addEventListener('click', closeDiagnostics);
    $('diagCopy').addEventListener('click', copyDiagnostics);
    $('diagApp').addEventListener('click', function () { var ok = true; try { ok = bridge.openAppSettings(); } catch (e) { ok = false; } if (ok === false) toast('无法打开应用设置'); });
    $('diagSafe').addEventListener('click', safeModeRestart);
    $('wAppSettingsBtn').addEventListener('click', function () {
      var ok = true;
      try { ok = bridge.openAppSettings(); } catch (e) { ok = false; }
      if (ok === false) toast('无法打开应用设置');
    });
    Array.prototype.forEach.call(document.querySelectorAll('#dock .dock-item'), function (b?) {
      b.addEventListener('click', function () {
        if (Date.now() - lastDockDragEnd < 420) return;
        activateDockTab(b.getAttribute('data-dock'));
      });
    });
    installDockDrag();
    window.addEventListener('resize', function () {
      var active = document.querySelector('#dock .dock-item.on');
      if (active) setDock(active.getAttribute('data-dock'), false);
    });
    $('thinkChip').addEventListener('click', openThinkSheet);
    $('thinkScrim').addEventListener('click', closeThinkSheet);
    $('thinkClose').addEventListener('click', closeThinkSheet);
    $('dlgScrim').addEventListener('click', function () { closeDlg(null); });
    $('dlgCancel').addEventListener('click', function () { closeDlg(null); });
    $('dlgOk').addEventListener('click', function () {
      var inp = $('dlgInput');
      closeDlg(inp.classList.contains('hidden') ? true : inp.value);
    });
    $('dlgInput').addEventListener('keydown', function (e?) {
      if (e.key === 'Enter') { e.preventDefault(); $('dlgOk').click(); }
    });
    $('drawerClose').addEventListener('click', closeDrawer);
    $('scrim').addEventListener('click', closeDrawer);
    $('sheetScrim').addEventListener('click', closeSheet);
    $('sheetClose').addEventListener('click', closeSheet);
    wireModelSearch();
    modelBtn.addEventListener('click', openSheet);
    $('newBtn').addEventListener('click', function () { newSession(); });
    $('filesBtn').addEventListener('click', openFiles);
    $('termBtn').addEventListener('click', showTerminal);
    $('termBack').addEventListener('click', showChat);

    $('sessionScrim').addEventListener('click', closeSessions);
    $('sessionClose').addEventListener('click', closeSessions);
    $('loginScrim').addEventListener('click', closeLogin);
    $('loginClose').addEventListener('click', closeLogin);
    try { makeDropdown($('pvSelect')); } catch (e) {}
    var pvSelEl = $('pvSelect');
    if (pvSelEl) pvSelEl.addEventListener('change', function () {
      pvState.sel = pvSelEl.value;
      pvRenderEditor();
    });
    $('oauthOpen').addEventListener('click', function () {
      if (S.authUrl && bridge && bridge.openOAuth) bridge.openOAuth(S.authUrl);
      else toast('登录链接还没生成');
    });
    $('oauthBrowser').addEventListener('click', function () {
      if (S.authUrl && bridge && bridge.openUrl) bridge.openUrl(S.authUrl);
      else toast('登录链接还没生成');
    });
    $('authSubmit').addEventListener('click', submitAuthCode);
    $('authCancel').addEventListener('click', cancelAuth);

    $('voiceBtn').addEventListener('click', toggleVoice);
    var jumpBtn = $('jumpBottom');
    if (jumpBtn) jumpBtn.addEventListener('click', jumpToBottom);
    var qm = $('queueMode');
    if (qm) qm.addEventListener('click', function (ev?) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-qm]') : null;
      if (!btn) return;
      var mode = btn.getAttribute('data-qm') === 'followUp' ? 'followUp' : 'steer';
      applySendMode(mode);
      updateQueueHint();
      toast(mode === 'followUp' ? '排队下一轮：本轮结束后再发送' : '插入当前轮：立刻插入正在跑的这一轮');
    });
    var hr = $('homeResume');
    if (hr) hr.addEventListener('click', function () {
      if (hr._session) switchSession(hr._session); else newSession();
    });
    var hu = $('homeUsage');
    if (hu) hu.addEventListener('click', openUsage);
    var hf = $('homeFiles');
    if (hf) hf.addEventListener('click', openFiles);
    var ht = $('homeTasks');
    if (ht) ht.addEventListener('click', function () {
      if (ht._slot != null && ht._slot >= 0) switchSlot(ht._slot);
      else toast('现在没有正在跑的任务');
    });
    $('attachBtn').addEventListener('click', openPlus);
    $('configScrim').addEventListener('click', closeConfigEditor);
    $('configClose').addEventListener('click', closeConfigEditor);
    $('configSave').addEventListener('click', saveConfigEditor);
    $('plusScrim').addEventListener('click', closePlus);
    $('plusClose').addEventListener('click', closePlus);
    $('plusAttach').addEventListener('click', function () {
      closePlus();
      // Native picker first: the WebView chooser silently no-ops on some ROMs.
      if (bridge && bridge.pickAttachment) {
        try { bridge.pickAttachment(); return; } catch (e) {}
      }
      $('attachInput').click();
    });
    $('plusBrowse').addEventListener('click', function () { closePlus(); openFiles(); });
    $('plusCamera').addEventListener('click', function () {
      closePlus();
      if (bridge && bridge.takePhoto) bridge.takePhoto();
      else toast('相机接口未连接');
    });
    $('plusShot').addEventListener('click', function () { closePlus(); if (bridge && bridge.captureScreen) bridge.captureScreen(); else toast('当前版本不支持截屏'); });
    $('plusModel').addEventListener('click', function () { closePlus(); openSheet(); });
    $('plusNew').addEventListener('click', function () { closePlus(); newSession(); });
    var plusArtifactsBtn = $('plusArtifacts');
    if (plusArtifactsBtn) plusArtifactsBtn.addEventListener('click', function () { closePlus(); openArtifacts(); });
    var plusCopyAll = $('plusCopyAll');
    if (plusCopyAll) plusCopyAll.addEventListener('click', function () { closePlus(); copyConversation(); });
    var plusShare = $('plusShare');
    if (plusShare) plusShare.addEventListener('click', function () { closePlus(); shareConversation(); });
    Array.prototype.forEach.call(document.querySelectorAll('#plusSheet [data-cmd]'), function (b?) {
      b.addEventListener('click', function () { runPlusCommand(b.getAttribute('data-cmd')); });
    });
    $('attachInput').addEventListener('change', function (e?) {
      addAttachFiles(e.target.files);
      e.target.value = '';
    });
    sendBtn.addEventListener('click', function () { submit(); });
    if (stopBtn) stopBtn.addEventListener('click', function () { abort(); });
    input.addEventListener('input', function () {
      autoGrow();
      updateSendBtn();
      updateSlashMenu();
      if (draftTimer) clearTimeout(draftTimer);
      draftTimer = setTimeout(saveDraft, 250);
    });
    input.addEventListener('keydown', function (ev?) {
      if (ev.key !== 'Enter' || ev.isComposing) return;
      var slashBox = $('slashMenu');
      if (slashBox && !slashBox.classList.contains('hidden')) {
        var first = slashBox.querySelector('.slash-item');
        if (first) { ev.preventDefault(); first.click(); return; }
      }
      var wantsSend = enterSends() ? !ev.shiftKey : (ev.ctrlKey || ev.metaKey);
      if (!wantsSend) return; // let the textarea insert a newline
      ev.preventDefault();
      submit();
    });

    chat.addEventListener('click', function (ev?) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (/^https?:/i.test(href)) {
        ev.preventDefault();
        if (bridge && bridge.openUrl) bridge.openUrl(href);
        else toast(href);
      }
    });

    var hintBox = document.querySelector('.hints');
    if (hintBox) hintBox.addEventListener('click', function (ev?) {
      var b = ev.target && ev.target.closest ? ev.target.closest('.hint') : null;
      if (!b) return;
      input.value = b.getAttribute('data-hint') || '';
      autoGrow();
      updateSendBtn();
      input.focus();
    });

    var drawerSessionsBtn = $('drawerSessions');
    if (drawerSessionsBtn) drawerSessionsBtn.addEventListener('click', openSessions);
    var drawerNewBtn = $('drawerNew');
    if (drawerNewBtn) drawerNewBtn.addEventListener('click', function () { closeDrawer(); newSession(); });
    var drawerSearchInput = $('drawerSearch');
    if (drawerSearchInput) {
      var drawerSearchTimer = 0;
      drawerSearchInput.addEventListener('input', function () {
        drawerQuery = drawerSearchInput.value || '';
        drawerLimit = 120;
        if (drawerSearchTimer) clearTimeout(drawerSearchTimer);
        drawerSearchTimer = setTimeout(function () { drawerSearchTimer = 0; renderDrawerRecent(); }, 160);
      });
    }
    $('drawerFiles').addEventListener('click', openFiles);
    $('filesBack').addEventListener('click', filesBackAction);
    $('filesNewFile').addEventListener('click', function () {
      piPrompt('新建文件名', 'untitled.txt').then(function (name?) {
        if (!name) return;
        var p = S.filesPath ? S.filesPath + '/' + name : name;
        var r: any = {};
        try { r = JSON.parse(bridge.saveFile(p, '') || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        loadFiles(S.filesPath);
      });
    });
    $('filesMkdir').addEventListener('click', function () {
      piPrompt('新建文件夹名', 'new-folder').then(function (name?) {
        if (!name) return;
        var p = S.filesPath ? S.filesPath + '/' + name : name;
        var r: any = {};
        try { r = JSON.parse(bridge.mkdir(p) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        loadFiles(S.filesPath);
      });
    });
    $('filesRefresh').addEventListener('click', function () { loadFiles(S.filesPath); });
    // 锚点「更多」菜单：点菜单项后收起；点面板外 / 按 Esc 也收起。
    // 只操作 details 的 open 属性，菜单项自己的 click 回调照常先跑。
    Array.prototype.forEach.call(document.querySelectorAll('details.page-more'), function (d?) {
      d.addEventListener('click', function (ev?) {
        var t = ev.target;
        if (t && t.closest && t.closest('.page-menu-item')) closePageMenus();
      });
      // 同一时刻只开一个：开这个就收别的。
      d.addEventListener('toggle', function () {
        if (!d.hasAttribute('open')) return;
        haptic('open');
        Array.prototype.forEach.call(document.querySelectorAll('details.page-more[open]'), function (o?) {
          if (o !== d) o.removeAttribute('open');
        });
      });
    });
    document.addEventListener('click', function (ev?) {
      var t = ev.target;
      if (t && t.closest && t.closest('details.page-more')) return;
      closePageMenus();
    });
    document.addEventListener('keydown', function (ev?) {
      if (ev.key === 'Escape') closePageMenus();
    });
    $('previewBack').addEventListener('click', closePreview);
    if ($('previewShare')) $('previewShare').addEventListener('click', function () {
      if (!S.previewPath) { toast('没有可分享的文件'); return; }
      if (!bridge || !bridge.shareFile) { toast('分享接口未连接'); return; }
      var r: any = {};
      try { r = JSON.parse(bridge.shareFile(S.previewPath) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
      if (!r.ok) toast(r.error || '分享失败');
    });
    $('previewEdit').addEventListener('click', togglePreviewEdit);
    $('previewCopy').addEventListener('click', function () {
      var p = $('workspacePath').textContent || '';
      if (S.previewPath) p = p.replace(/\/$/, '') + '/' + S.previewPath;
      if (bridge && bridge.copyText) bridge.copyText(p);
      toast('路径已复制');
    });
    $('drawerLogin').addEventListener('click', function () { openLogin('oauth'); });
    $('drawerTerm').addEventListener('click', showTerminal);
    $('drawerModel').addEventListener('click', openSheet);
    $('drawerExt').addEventListener('click', openExtensions);
    $('extScrim').addEventListener('click', closeExtensions);
    $('extClose').addEventListener('click', closeExtensions);
    // 三栏切换
    Array.prototype.forEach.call(document.querySelectorAll('#extSheet .ext-tab'), function (b?) {
      if (b._piBound) return;
      b._piBound = true;
      b.addEventListener('click', function () { setExtTab(b.getAttribute('data-exttab')); });
    });
    if ($('extInstall')) $('extInstall').addEventListener('click', function () { closeExtensions(); showTerminal('shell'); });
    // 市场 / 自定义
    if ($('extMarket')) $('extMarket').addEventListener('click', function () { openExtMarket(); });
    if ($('extCustom')) $('extCustom').addEventListener('click', function () {
      if (extTab === 'mcp') { closeExtensions(); openMcp(); }
      else if (extTab === 'plugin') { closeExtensions(); openConfigEditor('extensions', '自定义插件', '在这里声明要加载的 Pi 扩展 / npm 包。', 'settings'); }
      else { closeExtensions(); openSkills(); }
    });
    $('mcpClose').addEventListener('click', closeMcp);
    $('mcpScrim').addEventListener('click', closeMcp);
    $('mcpRefresh').addEventListener('click', refreshMcpList);
    $('mcpAdd').addEventListener('click', function () { openMcpEditor(''); });
    $('mcpRaw').addEventListener('click', function () {
      closeMcp();
      openConfigEditor('mcp.json', 'mcp.json', '格式：{"mcpServers":{"名字":{"command":"命令","args":[],"env":{}}}}。这里改的是原始文件，保存后重启 Pi。');
    });
    $('mcpLogBtn').addEventListener('click', openMcpLog);
    $('mcpEditClose').addEventListener('click', closeMcpEditor);
    $('mcpEditScrim').addEventListener('click', closeMcpEditor);
    $('mcpEditSave').addEventListener('click', saveMcpEditor);
    Array.prototype.forEach.call(document.querySelectorAll('.mcp-tab[data-kind]'), function (b?) {
      b.addEventListener('click', function () { setMcpKind(b.getAttribute('data-kind')); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#mcpExposure .mcp-tab'), function (b?) {
      b.addEventListener('click', function () { setMcpExposure(b.getAttribute('data-exp')); });
    });
    $('mcpLogClose').addEventListener('click', function () { hideSheetLayer($('mcpLogSheet'), $('mcpLogScrim')); });
    $('mcpLogScrim').addEventListener('click', function () { hideSheetLayer($('mcpLogSheet'), $('mcpLogScrim')); });
    $('mcpLogRefresh').addEventListener('click', openMcpLog);
    $('skillClose').addEventListener('click', closeSkills);
    $('skillScrim').addEventListener('click', closeSkills);
    $('skillNew').addEventListener('click', function () { openSkillEditor(''); });
    $('skillEditClose').addEventListener('click', closeSkillEditor);
    $('skillEditScrim').addEventListener('click', closeSkillEditor);
    $('skillEditSave').addEventListener('click', saveSkill);
    $('skillHidden').addEventListener('click', function () { setSwitch($('skillHidden'), !switchOn($('skillHidden'))); });

    $('drawerLineage').addEventListener('click', openLineage);
    $('plusFork').addEventListener('click', openFork);
    $('forkScrim').addEventListener('click', closeFork);
    $('forkClose').addEventListener('click', closeFork);
    $('lineageScrim').addEventListener('click', closeLineage);
    $('lineageClose').addEventListener('click', closeLineage);
    $('drawerLibrary').addEventListener('click', openLibrary);
    $('libraryScrim').addEventListener('click', closeLibrary);
    $('libraryClose').addEventListener('click', closeLibrary);
    $('searchBtn').addEventListener('click', openSearch);
    $('searchScrim').addEventListener('click', closeSearch);
    $('searchClose').addEventListener('click', closeSearch);
    $('searchInput').addEventListener('input', function (e?) {
      syncSearchClear();
      clearTimeout(searchTimer);
      var q = e.target.value;
      searchTimer = setTimeout(function () { renderSearchResults(q); }, 180);
    });
    $('searchInput').addEventListener('keydown', function (e?) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(searchTimer);
      var q = e.target.value;
      rememberSearch(q);
      renderSearchResults(q);
      e.target.blur();
    });
    $('searchClear').addEventListener('click', function () {
      var input = $('searchInput');
      input.value = '';
      syncSearchClear();
      clearTimeout(searchTimer);
      renderSearchResults('');
      input.focus();
    });
    $('drawerSched').addEventListener('click', openSchedules);
    $('schedScrim').addEventListener('click', closeSchedules);
    $('schedClose').addEventListener('click', closeSchedules);
    $('schedAdd').addEventListener('click', addSchedule);
    $('drawerUsage').addEventListener('click', openUsage);
    $('drawerBookmarks').addEventListener('click', openBookmarks);
    $('drawerOutline').addEventListener('click', openOutline);
    $('drawerNotices').addEventListener('click', openNotices);
    $('outlineClose').addEventListener('click', closeOutline);
    $('outlineScrim').addEventListener('click', closeOutline);
    $('noticeClose').addEventListener('click', closeNotices);
    $('noticeScrim').addEventListener('click', closeNotices);
    $('noticeClear').addEventListener('click', clearNotices);
    var noticeFilterBar = $('noticeFilters');
    if (noticeFilterBar) noticeFilterBar.addEventListener('click', function (ev?) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-nf]') : null;
      if (!b) return;
      try { localStorage.setItem('tau.notices.filter', b.getAttribute('data-nf')); } catch (e) {}
      openNotices();
    });
    $('drawerTasks').addEventListener('click', openTasks);
    $('taskClose').addEventListener('click', closeTasks);
    $('taskScrim').addEventListener('click', closeTasks);
    $('storageClose').addEventListener('click', closeStorage);
    $('storageScrim').addEventListener('click', closeStorage);
    $('storageRefresh').addEventListener('click', loadStorage);
    Array.prototype.forEach.call(document.querySelectorAll('#storageSheet [data-clean]'), function (b?) {
      b.addEventListener('click', function () { cleanStorageKind(b.getAttribute('data-clean')); });
    });
    var storageRow = $('openStorageRow');
    if (storageRow) storageRow.addEventListener('click', openStorage);
    var backupRow = $('exportBackupRow');
    if (backupRow) backupRow.addEventListener('click', function () {
      if (!bridge || !bridge.exportBackup) { toast('备份接口未连接'); return; }
      piConfirm('导出备份到 /sdcard/cccodroid？不含 API Key 与 MCP 令牌。', '导出', false).then(function (ok?) {
        if (!ok) return;
        toast('正在打包…');
        var r: any = {};
        try { r = JSON.parse(bridge.exportBackup() || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
        if (!r.ok) { toast(r.error || '导出失败'); return; }
        toast('备份已导出：' + r.path);
        addNotification('备份已导出：' + r.path);
      });
    });
    var helpRow = $('openHelpRow');
    if (helpRow) helpRow.addEventListener('click', openHelp);
    $('helpClose').addEventListener('click', closeHelp);
    $('helpScrim').addEventListener('click', closeHelp);
    var updRow = $('openUpdateRow');
    if (updRow) updRow.addEventListener('click', openUpdate);
    if ($('updateClose')) $('updateClose').addEventListener('click', closeUpdate);
    if ($('updateScrim')) $('updateScrim').addEventListener('click', closeUpdate);
    if ($('updCheck')) $('updCheck').addEventListener('click', function () { checkForUpdate(false); });
    if ($('updNotes')) $('updNotes').addEventListener('click', toggleUpdateNotes);
    if ($('updOpenRelease')) $('updOpenRelease').addEventListener('click', function () {
      try { bridge.openUrl(UPDATE_RELEASES); } catch (e) { toast('无法打开浏览器'); }
    });
    if ($('updDownload')) $('updDownload').addEventListener('click', downloadUpdateApk);
    if ($('updPiCheck')) $('updPiCheck').addEventListener('click', checkPiRuntime);
    if ($('updPiUpdate')) $('updPiUpdate').addEventListener('click', startPiRuntimeUpdate);
    if ($('updPiRollback')) $('updPiRollback').addEventListener('click', rollbackPiRuntime);
    if ($('updAutoCheck')) $('updAutoCheck').addEventListener('click', function () {
      var on = !switchOn($('updAutoCheck'));
      setSwitch($('updAutoCheck'), on);
      setUpdateAutoPref(on);
      if (on) scheduleAutoUpdateCheck(); else clearTimeout(updState.autoTimer);
    });
    updateNoticeBadge();
    $('extuiAllow').addEventListener('click', function () { respondExt({ confirmed: true }); });
    $('extuiDeny').addEventListener('click', function () {
      if (S.extUi && S.extUi.method === 'select') respondExt({ cancelled: true });
      else respondExt({ confirmed: false });
    });
    $('extuiScrim').addEventListener('click', function () { respondExt({ cancelled: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref]'), function (b?) {
      b.addEventListener('click', function () {
        var pref = b.getAttribute('data-pref');
        var on = !switchOn(b);
        // 关掉总开关等于「全部放行」，必须走风险确认，不能一键静默关闭。
        if (pref === 'approve_tools' && !on) {
          showSheetLayer($('permConfirm'), $('permConfirmScrim'));
          return;
        }
        setSwitch(b, on);
        haptic('toggle');
        savePiPref(pref, on);
        applyAccessChip();
        toast((on ? '已开启：' : '已关闭：') + pref + '，重启 Pi 生效');
      });
    });
    $('accessChip').addEventListener('click', function () { openPermSheet(); });
    if ($('permClose')) $('permClose').addEventListener('click', closePermSheet);
    if ($('permScrim')) $('permScrim').addEventListener('click', closePermSheet);
    if ($('permList')) $('permList').addEventListener('click', function (ev?) {
      var b = ev.target && ev.target.closest ? ev.target.closest('.perm-opt') : null;
      if (!b) return;
      applyPermLevel(b.getAttribute('data-perm') || 'ask');
    });
    if ($('permConfirmCancel')) $('permConfirmCancel').addEventListener('click', function () {
      hideSheetLayer($('permConfirm'), $('permConfirmScrim'));
    });
    if ($('permConfirmScrim')) $('permConfirmScrim').addEventListener('click', function () {
      hideSheetLayer($('permConfirm'), $('permConfirmScrim'));
    });
    if ($('permConfirmOk')) $('permConfirmOk').addEventListener('click', function () {
      hideSheetLayer($('permConfirm'), $('permConfirmScrim'));
      var lv = $('permConfirm').getAttribute('data-level') || 'allow';
      permLevelSet(lv);
      applyAccessChip();
      renderPermSheet();
      closePermSheet();
      toast('已切换为「全部放行」：请谨慎使用，任务结束后建议切回逐项确认');
    });
    if ($('openPermSheet')) $('openPermSheet').addEventListener('click', openPermSheet);
    $('allowAll').addEventListener('click', function () {
      showSheetLayer($('permConfirm'), $('permConfirmScrim'));
    });
    $('approveAll').addEventListener('click', function () {
      permLevelSet('ask');
      applyAccessChip();
      toast('已设为逐项确认');
    });
    var thinkDefaultSel = $('thinkDefault');
    if (thinkDefaultSel) thinkDefaultSel.addEventListener('change', function (e?) { savePiPref('think_default', e.target.value || ''); toast('默认思考强度已保存'); });
    $('applyPiSettings').addEventListener('click', function () { closeSettings(); restartRpc(); toast('正在按新设置重启 Pi…'); });
    $('editAppendPrompt').addEventListener('click', function () { closeSettings(); openConfigEditor('APPEND_SYSTEM.md', '追加提示词', '写在这里的话会追加到 Pi 的系统提示词，对每轮生效。', 'settings'); });
    $('editAgents').addEventListener('click', function () { closeSettings(); openConfigEditor('AGENTS.md', '全局 AGENTS.md', 'Pi 的用户级长期说明，放在 ~/.pi/agent/AGENTS.md。', 'settings'); });
    var editMemoryBtn = $('editMemory');
    if (editMemoryBtn) editMemoryBtn.addEventListener('click', function () { closeSettings(); openConfigEditor('MEMORY.md', '长期记忆', '放在 ~/.pi/agent/MEMORY.md。每轮作为参考数据注入；留空即关闭。', 'settings'); });
    $('openGithub').addEventListener('click', function () { try { bridge.openUrl('https://github.com/sovoyf999/Tau'); } catch (e) {} });
    Array.prototype.forEach.call(document.querySelectorAll('[data-accent]'), function (b?) {
      b.addEventListener('click', function () { applyAccent(b.getAttribute('data-accent')); toast('强调色已切换'); });
    });
    $('compactMode').addEventListener('click', function () { applyCompact(!switchOn($('compactMode'))); });
    // 模型面板是从设置页离开后才打开的：设置页一关页面就回到对话，
    // 底栏选中态要一起回「对话」，否则从模型面板退出来底栏还亮着「设置」。
    $('setModelRow').addEventListener('click', function () { closeSettings(); openSheet(); });
    // 不要直接写 closeUsage：click 回调会把 Event 当成 keepDock 传进去。
    $('usageBack').addEventListener('click', function () { closeUsage(); });
    $('usageClosePage').addEventListener('click', function () { closeUsage(); });
    $('usageRefresh').addEventListener('click', function () { loadUsage(); loadUsageHistory(); });
    if ($('usageExport')) $('usageExport').addEventListener('click', exportUsageCsv);
    $('bookmarkScrim').addEventListener('click', function () { closeBookmarks(); });
    $('bookmarkClose').addEventListener('click', function () { closeBookmarks(); });
    $('drawerProjects').addEventListener('click', openProjects);
    $('projectScrim').addEventListener('click', function () { closeProjectSheet(); });
    $('projectClose').addEventListener('click', function () { closeProjectSheet(); });
    $('drawerSettings').addEventListener('click', openSettings);
    $('settingsScrim').addEventListener('click', function () { closeSettings(); });
    $('settingsClose').addEventListener('click', function () { if (!settingsGoBack()) closeSettings(); });
    window.piCloseAccentWheel = function () {
      var el = $('accentWheelSheet');
      if (!el || el.classList.contains('hidden')) return false;
      el.classList.add('hidden');
      // Opening the wheel hides the native dock directly; restore it here so
      // closing by ×, Done, scrim or Back never strands the user without it.
      try { dockSig = ''; syncNativeDock(); } catch (e) {}
      return true;
    };
    if ($('openAccentWheel')) $('openAccentWheel').addEventListener('click', function () {
      var el = $('accentWheelSheet');
      if (!el) return;
      el.classList.remove('hidden');
      try { if (bridge && bridge.dockVisibleNow) bridge.dockVisibleNow(false); } catch (e) {}
      try { if (window.piAccentWheelScan) window.piAccentWheelScan(); } catch (e) {}
    });
    if ($('accentWheelClose')) $('accentWheelClose').addEventListener('click', window.piCloseAccentWheel);
    if ($('accentWheelSheet')) $('accentWheelSheet').addEventListener('click', function (e?) {
      if (e.target === this) window.piCloseAccentWheel();
    });
    if ($('setCompaction')) $('setCompaction').addEventListener('click', function () {
      var on = !switchOn(this);
      setSwitch(this, on);
      haptic('toggle');
      if (!saveAgentSettingsPatch({ compactionEnabled: on })) return;
      // 运行中的会话可以立刻生效，不必重启
      sendCmd('set_auto_compaction', { enabled: on });
      toast(on ? '已开启自动压缩' : '已关闭自动压缩');
    });
    function bindTokenSetting(id?,  key?,  def?) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('change', function () {
        var raw = String(el.value || '').replace(/[,\s_]/g, '');
        if (!raw) {
          var clr: any = {}; clr[key] = null;
          if (saveAgentSettingsPatch(clr)) toast('已恢复默认 ' + def + '，重启 Pi 后生效');
          paintAgentSettings(null);
          return;
        }
        var n = Math.floor(Number(raw));
        if (!isFinite(n) || n < 0 || n > 1000000) {
          toast('请输入 0 到 1000000 之间的整数');
          paintAgentSettings(null);
          return;
        }
        var patch: any = {}; patch[key] = n;
        if (saveAgentSettingsPatch(patch)) toast('已保存为 ' + n + '，重启 Pi 后生效');
        paintAgentSettings(null);
      });
    }
    // 压缩触发点：60%–90%，步进 5%，拖动即保存。
    // 换算成 reserveTokens 写回（reserve = window × (1 - pct)），
    // 这样 Pi 侧拿到的仍是它认识的绝对 token 数，不用改协议。
    bindReserveSlider();
    bindTokenSetting('setKeepRecentTokens', 'keepRecentTokens', 20000);
    Array.prototype.forEach.call(document.querySelectorAll('#settingsSheet [data-steer]'), function (b?) {
      b.addEventListener('click', function () {
        var m = b.getAttribute('data-steer');
        if (!saveAgentSettingsPatch({ steeringMode: m })) return;
        sendCmd('set_steering_mode', { mode: m });
        paintAgentSettings(null);
        toast(m === 'all' ? '运行中插入的消息会一次全部投递' : '运行中插入的消息会逐条投递');
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#settingsSheet [data-follow]'), function (b?) {
      b.addEventListener('click', function () {
        var m = b.getAttribute('data-follow');
        if (!saveAgentSettingsPatch({ followUpMode: m })) return;
        sendCmd('set_follow_up_mode', { mode: m });
        paintAgentSettings(null);
        toast(m === 'all' ? '排队的消息会在收尾时一次全部投递' : '排队的消息会每轮投递一条');
      });
    });
    if ($('setDefaultTools')) $('setDefaultTools').addEventListener('change', function () {
      var raw = String(this.value || '').trim();
      var arr = raw ? raw.split(/[,\s，]+/).map(function (x?) { return x.trim(); }).filter(function (x?) { return x.length > 0; }) : [];
      if (saveAgentSettingsPatch({ defaultTools: arr })) {
        toast(arr.length ? '默认工具已保存，重启 Pi 后生效' : '已恢复默认工具，重启 Pi 后生效');
        paintAgentSettings(null);
      }
    });
    // 权限档位点选在 #permList 里（.perm-opt），不是这个不存在的 #setPermLevels。
    if ($('permList')) $('permList').addEventListener('click', function (ev?) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-perm]') : null;
      if (!b) return;
      var lv = b.getAttribute('data-perm') || 'ask';
      // 全部放行 / 全部拒绝先弹风险确认层；普通档位直接生效。
      if ((lv === 'allow' || lv === 'deny') && confirmPermLevel(lv)) return;
      permLevelSet(lv);
      applyAccessChip();
      try { if (window.piRefreshPermLevel) window.piRefreshPermLevel(); } catch (e) {}
      refreshOldSettings();
      closePermSheet();
      toast('权限已切换为「' + permLevelMeta(lv).label + '」');
    });
    $('themeLight').addEventListener('click', function () { applyTheme(true); });
    $('themeDark').addEventListener('click', function () { applyTheme(false); });
    var themeAutoBtn = $('themeAuto');
    if (themeAutoBtn) themeAutoBtn.addEventListener('click', function () { applyTheme('system'); });
    function bindScale(id?,  n?) {
      var b = $(id);
      if (b) b.addEventListener('click', function () { applyUiScale(n, true); refreshUiScalePills(); });
    }
    bindScale('uiScaleSmall', 90); bindScale('uiScaleNormal', 100); bindScale('uiScaleBig', 110);
    var esBtn = $('enterSend'), enBtn = $('enterNewline');
    if (esBtn) esBtn.addEventListener('click', function () { applyEnterMode(false); });
    if (enBtn) enBtn.addEventListener('click', function () { applyEnterMode(true); });
    var batBtn = $('setBatteryBtn');
    if (batBtn) batBtn.addEventListener('click', function () {
      try { if (bridge && bridge.requestIgnoreBatteryOptimizations) bridge.requestIgnoreBatteryOptimizations(); } catch (e) {}
      setTimeout(function () {
        var b = $('setBattery');
        try { if (b) b.textContent = bridge.isIgnoringBatteryOptimizations() ? '已加入白名单' : '未加入，后台可能被冻结'; } catch (e) {}
      }, 800);
    });
    var usageRow = $('openUsageRow');
    if (usageRow) usageRow.addEventListener('click', function () { openUsage(); });
    $('setProvider').addEventListener('click', function () { closeSettings(); openLogin('key'); });
    $('setNewSession').addEventListener('click', function () { closeSettings(); newSession(); });
    $('fontMinus').addEventListener('click', function () { applyChatFont(currentChatFont() - 1); });
    $('fontPlus').addEventListener('click', function () { applyChatFont(currentChatFont() + 1); });
    $('artifactClose').addEventListener('click', closeArtifacts);
    $('artifactScrim').addEventListener('click', closeArtifacts);
    $('drawerRefresh').addEventListener('click', function () {
      closeDrawer();
      if (S.mode === 'terminal') { bridge.action('restart'); }
      else { restartRpc(); setTimeout(reload, 900); }
    });
    $('drawerCopyPath').addEventListener('click', function () {
      var p = $('workspacePath').textContent || '';
      if (bridge && bridge.copyText) bridge.copyText(p);
      toast('路径已复制');
    });

    $('termRestart').addEventListener('click', function () {
      startTerminal(S.termMode || 'pi');
    });
    $('termMode').addEventListener('click', function () {
      if (S.streaming) { toast('先停止当前这一轮，再切模式'); return; }
      if (S.term) { try { S.term.reset(); } catch (e) { } }
      startTerminal((S.termMode || 'pi') === 'shell' ? 'pi' : 'shell');
    });
    $('keys').addEventListener('click', function (ev?) {
      var t = ev.target;
      if (!t || t.tagName !== 'BUTTON') return;
      var k = t.getAttribute('data-send');
      var a = t.getAttribute('data-act');
      var KEY = { esc: '\x1b', tab: '\t', cc: '\x03', cd: '\x04', cl: '\x0c', left: '\x1b[D', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C' };
      if (k && KEY[k] && bridge) bridge.send(b64encodeUtf8(KEY[k]));
      if (a && bridge) bridge.action(a);
      if (S.term) { try { S.term.focus(); } catch (e) { } }
    });
    $('fontinc').addEventListener('click', function () { setTermFont((S.term ? S.term.options.fontSize : 13) + 1); });
    $('fontdec').addEventListener('click', function () { setTermFont((S.term ? S.term.options.fontSize : 13) - 1); });

    window.addEventListener('resize', function () {
      if (S.mode === 'terminal') setTimeout(fitTerm, 60);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        if (S.mode === 'terminal') setTimeout(fitTerm, 60);
      });
    }
  }

  function setTermFont(n?) {
    n = Math.max(9, Math.min(22, n));
    try { localStorage.setItem('tau.fontSize', String(n)); } catch (e) {}
    if (S.term) { S.term.options.fontSize = n; fitTerm(); }
  }

  // ---------------- native callbacks ----------------
  window.piBoot = function (msg?) {
    if (!msg) return;
    setStatus('busy', msg);
    if (S.mode === 'chat') addBootNotice(msg);
  };

  window.piFit = function () {
    if (S.mode === 'terminal') fitTerm();
  };

  window.piVoice = function (text?,  final?) {
    var t = String(text || '');
    input.value = voiceBase + (voiceBase && t && !/[\s]$/.test(voiceBase) ? ' ' : '') + t;
    autoGrow();
    updateSendBtn();
    if (final) { stopVoiceUi(); input.focus(); }
  };
  window.piVoiceError = function (msg?) {
    stopVoiceUi();
    toast(msg || '语音识别失败');
  };

  window.piTtsDone = function () {
    try {
      if (S.speakingBtn) {
        clearTimeout(S.speakingBtn._ttsTimer);
        S.speakingBtn.classList.remove('speaking');
      }
      S.speakingBtn = null;
    } catch (e) {}
  };
  window.piImage = function (b64?,  mime?,  name?) {
    if (!b64) return;
    if (!S.images) S.images = [];
    S.images.push({ kind: 'image', data: b64, mimeType: mime || 'image/jpeg', name: name || 'photo.jpg' });
    renderAttachChips();
  };

  // Native picker result: [{name,mime,size,path}] — files already on disk, so
  // there is no size ceiling and nothing is copied into JS.
  window.piPickedFiles = function (b64?) {
    var arr: any[] = [];
    try { arr = JSON.parse(b64decodeUtf8(b64)); } catch (e) { arr = []; }
    if (!Array.isArray(arr) || !arr.length) return;
    if (!S.images) S.images = [];
    var added = 0;
    arr.forEach(function (f?) {
      if (!f || !f.path) return;
      var mime = String(f.mime || '');
      var kind = /^video\//.test(mime) || isVideoPath(f.name)
        ? 'video'
        : (/^audio\//.test(mime) || isAudioPath(f.name) ? 'audio' : (/^image\//.test(mime) || isImagePath(f.name) ? 'image' : 'file'));
      S.images.push({ kind: kind, path: f.path, mimeType: mime, name: f.name || '', size: f.size || 0 });
      added++;
    });
    renderAttachChips();
    updateSendBtn();
    if (added) toast('已加入 ' + added + ' 个附件');
  };

  window.piFocus = function () {
    if (S.term) { try { S.term.focus(); } catch (e) { } }
  };

  window.piWriteMany = function (arr?) {
    if (!S.term || !arr) return;
    for (var i = 0; i < arr.length; i++) {
      try { S.term.write(b64decodeUtf8(arr[i])); } catch (e) { }
    }
  };
  window.piWrite = function (b64?) {
    window.piWriteMany([b64]);
  };

  window.piState = function (state?,  detail?) {
    if (state === 'running') {
      S.ttyRunning = true;
    } else if (state === 'exited' || state === 'error') {
      S.ttyRunning = false;
      if (S.mode === 'terminal') {
        addNotice('终端进程已退出' + (detail ? '（' + detail + '）' : ''));
        setStatus('err', '已退出');
      }
    }
  };

  // ---- parallel slots: native callbacks are tagged with a slot index ----
  window.piSlotBoot = function (slot?,  msg?) {
    if (!msg) return;
    withSlotContext(slot, function () {
      if (clampSlot(slot) === activeSlot) setStatus('busy', msg);
      if (S.mode === 'chat') addBootNotice(msg);
    });
  };

  window.piSlotState = function (slot?,  state?,  detail?) {
    slot = clampSlot(slot);
    withSlotContext(slot, function () {
      if (state === 'running') {
        S.rpcRunning = true;
        slots[slot].rpcRunning = true;
        slots[slot].started = true;
        slots[slot].turnState = slots[slot].streaming ? 'busy' : 'idle';
        setSendStop(false, slot);
        setStatus('live', '就绪');
        clearBootNotice();
        reload();
        if (slots[slot].pendingSend) {
          var pend = slots[slot].pendingSend;
          slots[slot].pendingSend = null;
          if (slots[slot].pendingTimer) { clearTimeout(slots[slot].pendingTimer); slots[slot].pendingTimer = 0; }
          setTimeout(function () {
            if (slot !== activeSlot || !S.rpcRunning) return;
            setSendStop(true, slot);
            setStatus('busy', '已发送');
            markPendingTagSent(slot);
            sendCmdTo(slot, 'prompt', { message: pend.text, images: pend.images }, function (r?) {
              if (r && !r.success) {
                setSendStop(false, slot);
                addNotice('待发消息发送失败：' + (r.error || '未连接'));
                setStatus('err', '发送失败');
              }
            });
          }, 180);
        }
        if (slots[slot].pendingNew) {
          slots[slot].pendingNew = false;
          setTimeout(function () { try { sendCmdTo(slot, 'new_session', {}, null); } catch (e) {} }, 700);
        }
      } else if (state === 'exited') {
        failPendingForSlot(slot, 'Pi 进程已退出');
        S.rpcRunning = false;
        slots[slot].rpcRunning = false;
        slots[slot].started = false;
        slots[slot].turnState = 'idle';
        slots[slot].turnStartedAt = 0;
        slots[slot].currentTool = '';
        slots[slot].subagentTasks = null;
        slots[slot].subagentRunId = null;
        slots[slot].backgroundTasks = null;
        slots[slot].queuedPrompts = null;
        var hadPending = !!slots[slot].pendingSend;
        slots[slot].pendingSend = null;
        if (slots[slot].pendingTimer) { clearTimeout(slots[slot].pendingTimer); slots[slot].pendingTimer = 0; }
        clearBootNotice();
        if (hadPending) addNotice('Pi 没有启动，待发消息没有发送。');
        setSendStop(false, slot);
        setStatus('err', '已退出');
        var er = document.createElement('div');
        er.className = 'card-error';
        er.textContent = 'Pi 聊天进程已退出' + (detail ? '（' + detail + '）' : '') + '\n可以点右上角菜单 → 刷新连接，或打开终端查看。';
        chat.appendChild(er);
        scrollBottom(true);
      } else if (state === 'error') {
        failPendingForSlot(slot, 'Pi 进程启动失败');
        S.rpcRunning = false;
        slots[slot].rpcRunning = false;
        slots[slot].started = false;
        slots[slot].turnState = 'idle';
        slots[slot].turnStartedAt = 0;
        slots[slot].currentTool = '';
        slots[slot].subagentTasks = null;
        slots[slot].subagentRunId = null;
        slots[slot].backgroundTasks = null;
        slots[slot].queuedPrompts = null;
        var hadPending2 = !!slots[slot].pendingSend;
        slots[slot].pendingSend = null;
        if (slots[slot].pendingTimer) { clearTimeout(slots[slot].pendingTimer); slots[slot].pendingTimer = 0; }
        clearBootNotice();
        if (hadPending2) addNotice('Pi 启动失败，待发消息没有发送。');
        setSendStop(false, slot);
        setStatus('err', '失败');
        var er2 = document.createElement('div');
        er2.className = 'card-error';
        er2.textContent = 'Pi 聊天启动失败：\n' + (detail || '');
        chat.appendChild(er2);
        scrollBottom(true);
      }
      try { renderTaskStrip(true); } catch (e) {}
    });
    renderSlotChips();
  };

  window.piSlotLog = function (slot?,  line?) {
    if (!line) return;
    withSlotContext(clampSlot(slot), function () {
      S.stderr.push(line);
      if (S.stderr.length > 60) S.stderr.shift();
      if (/error|Error|ERR|failed|Failed/.test(line)) {
        var last = chat.lastElementChild;
        if (last && last.classList && last.classList.contains('card-error')) {
          last.textContent += '\n' + line;
        }
      }
    });
  };

  // Legacy single-slot entry points (kept for older native builds/modules).
  window.piRpcState = function (state?,  detail?) { window.piSlotState(0, state, detail); };
  window.piRpcLog = function (line?) { window.piSlotLog(0, line); };

  window.piOpenLogin = openLogin;
  // 给套餐预设填表单：打开「新建自定义接口」，按预设填端点/协议/模型。
  window.piOpenProviderEditor = function (prefill?) {
    openLogin('custom');
    pvState.sel = 'new';
    pvRenderEditor();
    var f = prefill || {};
    try {
      if ($('pvId')) $('pvId').value = String(f.id || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
      if ($('pvName')) $('pvName').value = String(f.name || '');
      if ($('pvUrl')) $('pvUrl').value = String(f.url || '');
      if ($('pvApi') && f.api) $('pvApi').value = String(f.api);
      if ($('pvAuthMode')) $('pvAuthMode').value = f.authHeader === false ? '0' : '1';
      if ($('pvModels')) $('pvModels').value = String(f.models || '');
      pvUpdateModelCount();
    } catch (e) {}
  };
  window.piAuthLine = piAuthLine;
  window.piAuthState = piAuthState;

  var dlgResolve = null;
  function closeDlg(value?) {
    $('dlgScrim').classList.add('hidden');
    $('dlgBox').classList.add('hidden');
    var r = dlgResolve;
    dlgResolve = null;
    if (r) r(value);
  }
  function piAsk(opts?) {
    opts = opts || {};
    return new Promise(function (resolve?) {
      if (dlgResolve) closeDlg(null);
      dlgResolve = resolve;
      $('dlgTitle').textContent = opts.title || '提示';
      $('dlgMsg').textContent = opts.message || '';
      $('dlgMsg').classList.toggle('hidden', !opts.message);
      var inp = $('dlgInput');
      inp.classList.toggle('hidden', !opts.input);
      inp.type = opts.password ? 'password' : 'text';
      inp.value = opts.value || '';
      $('dlgOk').textContent = opts.ok || '确定';
      $('dlgOk').classList.toggle('danger', !!opts.danger);
      $('dlgScrim').classList.remove('hidden');
      $('dlgBox').classList.remove('hidden');
      if (opts.input) setTimeout(function () { try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }, 80);
    });
  }
  function piConfirm(message?,  okText?,  danger?) {
    return piAsk({ message: message, ok: okText || '确定', danger: danger }).then(function (v?) { return v === true; });
  }
  function piPrompt(message?: string, value?: string, okText?: string): Promise<string | null> {
    return piAsk({ message: message, input: true, value: value || '', ok: okText || '确定' }).then(function (v?) { return v == null ? null : String(v); });
  }
  // 口令输入：masked input，值只进内存。给加密备份/恢复等模块用。
  window.piPromptPassword = function (message?,  okText?) {
    return piAsk({ message: message, input: true, password: true, value: '', ok: okText || '确定' })
      .then(function (v?) { return v == null ? null : String(v); });
  };
  window.piConfirmDialog = piConfirm;
  window.piPromptDialog = piPrompt;
  window.piToast = toast;
  // 给后加载模块（git-panel 等）复用的对话框 / 弹层 / 抽屉钩子。
  window.piShowSheet = showSheetLayer;
  window.piHideSheet = hideSheetLayer;
  window.piCloseDrawer = closeDrawer;

  window.piBack = function () {
    function open(id?) { var el = $(id); return el && !el.classList.contains('hidden'); }
    // 锚点「更多」菜单比页面本身更上层：先收菜单，再退页面。
    if (document.querySelector('details.page-more[open]')) { closePageMenus(); return true; }
    // 设置页搜索展开时，Back 先收搜索，不直接退出设置页。
    if (open('settingsSheet')) {
      var sboxOpen = document.querySelector('#settingsSheet .settings-search:not(.search-collapsed)');
      var ss = $('settingsSheet');
      if (sboxOpen && ss && ss._piSetSearchOpen) { ss._piSetSearchOpen(false); return true; }
    }
    try { if (window.piCloseGlassEditor && window.piCloseGlassEditor()) return true; } catch (e) {}
    try { if (window.piCloseAccentWheel && window.piCloseAccentWheel()) return true; } catch (e) {}
    try { if (window.piCloseGit && window.piCloseGit()) return true; } catch (e) {}
    if (open('dlgBox')) { closeDlg(null); return true; }
    // 弹层从上到下，一层一层退，最后才离开应用
    if (open('extuiSheet')) { respondExt({ cancelled: true }); return true; }
    if (open('permConfirm')) { hideSheetLayer($('permConfirm'), $('permConfirmScrim')); return true; }
    if (open('permSheet')) { closePermSheet(); return true; }
    if (open('compSheet')) { try { if (window.piCloseComponents) window.piCloseComponents(); } catch (e) {} return true; }
    if (open('convertSheet')) { hideSheetLayer($('convertSheet'), $('convertScrim')); return true; }
    if (open('sysSheet')) { hideSheetLayer($('sysSheet'), $('sysScrim')); return true; }
    if (open('configSheet')) { closeConfigEditor(); return true; }
    if (open('loginSheet')) { if (S.authActive) cancelAuth(); else closeLogin(); return true; }
    // Sheets opened on top of settings must close first, or Back would close
    // the settings page underneath and strand the sheet over the chat.
    if (open('updateSheet')) { closeUpdate(); return true; }
    if (open('storageSheet')) { closeStorage(); return true; }
    if (open('helpSheet')) { closeHelp(); return true; }
    if (open('miuixSettingsRoot')) { closeSettings(); return true; }
    if (open('settingsSheet')) { if (!settingsGoBack()) closeSettings(); return true; }
    if (open('plusSheet')) { closePlus(); return true; }
    if (open('searchSheet')) { closeSearch(); return true; }
    if (open('librarySheet')) { closeLibrary(); return true; }
    if (open('extSheet')) { closeExtensions(); return true; }
    if (open('skillEditSheet')) { closeSkillEditor(); return true; }
    if (open('skillSheet')) { closeSkills(); return true; }
    if (open('mcpLogSheet')) { hideSheetLayer($('mcpLogSheet'), $('mcpLogScrim')); return true; }
    if (open('mcpEditSheet')) { closeMcpEditor(); return true; }
    if (open('mcpSheet')) { closeMcp(); return true; }
    if (open('diagSheet')) { closeDiagnostics(); return true; }
    if (open('thinkSheet')) { closeThinkSheet(); return true; }
    if (open('lineageSheet')) { closeLineage(); return true; }
    if (open('forkSheet')) { closeFork(); return true; }
    if (open('schedSheet')) { closeSchedules(); return true; }
    if (open('bookmarkSheet')) { closeBookmarks(); return true; }
    if (open('usagePage')) { closeUsage(); return true; }
    if (open('outlineSheet')) { closeOutline(); return true; }
    if (open('noticeSheet')) { closeNotices(); return true; }
    if (open('taskSheet')) { closeTasks(); return true; }
    if (open('projectSheet')) { closeProjectSheet(); return true; }
    if (open('sessionSheet')) { closeSessions(); return true; }
    if (open('artifactSheet')) { closeArtifacts(); return true; }
    if (filesBackAction()) return true;
    if (open('modelSheet')) { closeSheet(); return true; }
    if (open('drawer')) { closeDrawer(); return true; }
    if (open('welcome')) { if (welcomeStep > 0) welcomeGo(welcomeStep - 1); return true; }
    if (S.mode === 'terminal') { showChat(); return true; }
    return false;
  };

  window.piSlotRpc = function (slot?,  b64?) {
    slot = clampSlot(slot);
    var text;
    try { text = b64decodeUtf8(b64); } catch (e) { return; }
    var rec = window.piProtocol.decodeRecord(text);
    if (!rec) {
      withSlotContext(slot, function () { addNotice('无法解析 Pi 输出：' + text.slice(0, 120)); });
      return;
    }
    withSlotContext(slot, function () { handleRecord(rec, slot); });
    renderSlotChipsIfChanged();
  };

  // Batched path: native flushes every ~16ms so streaming does not cross the
// WebView bridge once per token. One slot context switch per batch.
  window.piSlotRpcMany = function (slot?,  arr?) {
    slot = clampSlot(slot);
    if (!arr || !arr.length) return;
    var any = false;
    withSlotContext(slot, function () {
      for (var i = 0; i < arr.length; i++) {
        var b = arr[i];
        if (!b) continue;
        var text;
        try { text = b64decodeUtf8(b); } catch (e) { continue; }
        var rec = window.piProtocol.decodeRecord(text);
        if (!rec) {
          try { addNotice('无法解析 Pi 输出：' + String(text).slice(0, 120)); } catch (e2) {}
          continue;
        }
        try { handleRecord(rec, slot); any = true; } catch (e3) {
          // 以前这里静默吞掉异常：某个事件处理抛错后整套收尾（比如
          // agent_settled 清「干活中」）就可能半途而废。至少留下日志。
          try { console.error('handleRecord failed:', rec && rec.type, e3); } catch (e4) {}
        }
      }
    });
    if (any) renderSlotChipsIfChanged();
  };

  // Legacy entry point: native builds that do not tag the slot fall back to slot 0.
  window.piRpc = function (b64?) { window.piSlotRpc(0, b64); };

  // Safe bridge for sibling modules (for example extras.js sending `compact`).
  // It never exposes credentials; it only queues a normal RPC command.
  window.piSendCmd = sendCmd;

  // ---------------- boot ----------------
  wire();
  try { restoreQueues(); } catch (e) {}
  try { renderUpdateInfo(); } catch (e) {}
  try { scheduleAutoUpdateCheck(); } catch (e) {}
  installNativeDockWatch();
  if (bridge) {
    var ws = '';
    try { ws = bridge.workspacePath(); } catch (e) { }
    if (ws) {
      $('workspacePath').textContent = shortPath(ws);
      $('workspacePath').title = ws;
      var parts = ws.split('/');
      $('subtitle').textContent = parts[parts.length - 1] || 'workspace';
    }
    try {
      var ver = bridge.versionName ? bridge.versionName() : '';
      if (ver) {
        // 复合文案（「本地运行 · v1.7.0」）整句进字典，不能只翻词头 ——
        // 翻一半正是「切成外文还剩中文」的来源之一。切语言时重刷。
        window.piRefreshVersionLabels = function () {
          var dv = $('drawerVersion'); if (dv) dv.textContent = trText('本地运行 · v' + ver);
          var sv = $('settingsVersion'); if (sv) sv.textContent = 'Tau ' + ver;
          var av = $('aboutVersion'); if (av) av.textContent = ver + ' · ' + trText('本地执行 · 不上传文件');
        };
        window.piRefreshVersionLabels();
      }
    } catch (e) {}
    var showOnboarding = false;
    try { showOnboarding = !!(bridge.needsOnboarding && bridge.needsOnboarding()); } catch (e) {}
    setStatus('busy', showOnboarding ? '等设置' : '启动中');
    try {
      if (bridge && bridge.getApproveTools) $('approveTools').textContent = bridge.getApproveTools() ? '开' : '关';
    } catch (e) {}
    applyAccessChip();
    saveSchedules(getSchedules());
    applyTheme(currentThemeMode());
    // make the page transparent only after the native surface has the theme color
    try {
      if (bridge) {
        document.documentElement.classList.add('native-shell');
        document.body.classList.add('native-shell');
        scheduleComposerRect();
      }
    } catch (e) {}
    document.addEventListener('visibilitychange', function () {
      try { document.body.classList.toggle('app-hidden', document.hidden); } catch (e) {}
      if (document.hidden) { try { curveStop(); } catch (e) {} }
      else {
        try { syncNativeDock(); } catch (e) {}
        // 切到后台时停掉了加载动画，回来时如果还在跑就接着转
        try { if (statusLine && statusLine.classList.contains('busy')) curveStart(); } catch (e) {}
      }
    });
    watchSystemTheme();
    watchRootScroll();
    // 首帧就按可视区对齐一次：某些机型启动时 IME 状态是「已知」的，
    // 不等任何事件也该把 #app 摆到可视区上。
    try { syncViewportPin(); } catch (e) {}
    applyGlass(currentGlass(), currentGlassPct());
    applyLookAll();
    applyPredictiveBack(predictiveBackEnabled());
    applySwipeGesture(swipeGestureEnabled());
    installEdgeBack();
    watchSettingsPicker();
    // watchComposerRect(): retired with the native composer layer.
    syncPageBg();
    requestAnimationFrame(function () { setDock('chat', false); });
    setTimeout(lgRefreshAll, 300);
    setTimeout(lgRefreshAll, 1200);
    drawAmbientArt();
    window.addEventListener('resize', function () { setTimeout(drawAmbientArt, 80); lgSchedule(); syncNativeDock(); syncChatPadding(); });
    applyAccent(currentAccent());
    applyChatFont(currentChatFont());
    try { applyCompact(localStorage.getItem(COMPACT_KEY) === '1'); } catch (e) {}
    try { applyUiLang(); } catch (e) {}
    try { applyEnterMode(!enterSends()); } catch (e) {}
    try { refreshUiScalePills(); } catch (e) {}
    initSlots();
    // Show the conversations Pi will resume, before their processes boot.
    try { syncSlotTitlesFromSessions(true); } catch (e) {}
    watchChatFollow();
    watchComposerHeight();
    syncComposerPosition();
    syncChatPadding();
    setSendStop(false);
    try { updateQueueHint(); } catch (e) {}
    try { bridge.ready(80, 24); } catch (e) { }
    try { window.piTakeShare(); } catch (e) {}
    if (showOnboarding) {
      openWelcome();
    } else {
      // Let the first frame paint before booting Node/Pi and scanning storage.
      // 必装基础库闸门：没装齐就先弹组件库并锁住，装完再起 Pi。
      // Pi 运行时依赖这些库（openssl3 / ncurses / libffi 等），
      // 跳过它们会让 Pi 起来后各种缺库报错。
      //
      // 注意时序：components-panel.js 在 app.js 之后加载，这里的定时器
      // 可能早于它执行完 —— 之前直接判 `typeof piRequiredReady === 'function'`
      // 会在首帧拿到 undefined 然后当成「不需要闸门」直接放行（用户实测
      // 「没装常用库还是进去了」就是这个原因）。所以轮询等它就绪再判。
      var gateTries = 0;
      (function gateCheck() {
        // 运行时还没展开完就先别判必装库：升级后 usr/ 里刚装的包会被
        // ensureRuntime 的 deleteRec(usr) 抹掉，必须等它写 .ready 再往下走。
        try {
          if (bridge && typeof bridge.runtimeReady === 'function' && !bridge.runtimeReady()) {
            if (++gateTries < 240) { setStatus('busy', '展开运行时'); setTimeout(gateCheck, 500); return; }
          }
        } catch (e) { }
        var fn = window.piRequiredReady;
        if (typeof fn !== 'function') {
          if (++gateTries < 30) { setTimeout(gateCheck, 200); return; }
          try { startRpc(); } catch (e) {}
          return;
        }
        var needGate = false;
        try { needGate = !fn(); } catch (e) { needGate = false; }
        if (!needGate) { try { startRpc(); } catch (e) {} return; }
        // 非首次启动但库没装齐：直接回欢迎向导第 4 步，强制在那儿装完再进。
        // 不让用户从组件库「跳过」后落到主界面 —— 欢迎页是唯一入口。
        try {
          openWelcome();
          welcomeGo(3);
          welcomeOpenComponents(true);
        } catch (e) {
          try { startRpc(); } catch (e2) {}
        }
      })();
      setTimeout(enforceThink, 2700);
    }
  } else {
    setStatus('err', '未连接');
    setSendStop(false);
  }
})();