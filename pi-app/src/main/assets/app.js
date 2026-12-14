(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.AndroidBridge || null;
  try {
    window.addEventListener('error', function (e) {
      try {
        localStorage.setItem('pi.lastError', JSON.stringify({
          m: e.message || '', s: e.filename || '', l: e.lineno || 0,
          c: e.colno || 0, stack: String((e.error && e.error.stack) || '').slice(0, 800)
        }));
      } catch (_) {}
    });
    window.addEventListener('unhandledrejection', function (e) {
      try {
        localStorage.setItem('pi.lastError', JSON.stringify({
          m: 'unhandledrejection: ' + ((e.reason && e.reason.message) || e.reason || ''),
          stack: String((e.reason && e.reason.stack) || '').slice(0, 800)
        }));
      } catch (_) {}
    });
  } catch (_) {}

  var S = {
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
  var statusLine = $('statusLine');
  var curveCanvas = $('curveLoader');
  var curveCtx = (curveCanvas && curveCanvas.getContext) ? curveCanvas.getContext('2d') : null;
  var curveRaf = 0, curveOn = false, curvePhase = 0, curveLast = 0, curveColor = '#0071e3';

  // ---------------- parallel chat slots ----------------
  // Every slot is an independent Pi RPC process on the Java side. Only the
  // active slot is visible; background slots keep streaming into their own
  // DOM container, and switching swaps the view state + which container shows.
  var SLOT_MAX = 5;
  var SLOT_COUNT_KEY = 'pi.slots.count';
  var slots = [];
  var activeSlot = 0;
  var renderSlot = 0;
  var parallelLimit = 1;
  var slotCount = 1;

  function newSlotState(i) {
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

  function clampSlot(i) {
    i = parseInt(i, 10);
    if (!(i >= 0)) i = 0;
    if (i >= SLOT_MAX) i = SLOT_MAX - 1;
    return i;
  }
  function isVisibleSlot() { return renderSlot === activeSlot; }

  // Copy the shared S view state into a slot record (or back out of it).
  function captureSlot(sl) {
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
    sl.promptWasStreaming = S.promptWasStreaming;
  }
  function loadSlot(sl) {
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
    S.promptWasStreaming = sl.promptWasStreaming;
    if (sl.container) chat = sl.container;
  }

  // Run fn with slot i's view state loaded. Background slots render into their
  // own container and never touch the visible slot's state.
  function withSlotContext(i, fn) {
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

  function slotStateText(sl) {
    if (sl.streaming || sl.turnState === 'busy') return '思考中';
    if (sl.turnState === 'done') return '刚完成';
    if (sl.rpcRunning) return '空闲';
    if (sl.started) return '连接中';
    return '未启动';
  }
  function slotBusy(sl) { return !!(sl && (sl.streaming || sl.turnState === 'busy')); }
  function visibleSlotCount() { return Math.min(slotCount, parallelLimit); }

  // The top chips are shortcuts for the same conversations the drawer lists.
  // Their names come from listSessions() — the drawer's own source — so a
  // renamed session, or a brand-new one, never shows a stale title.
  var slotSyncAt = 0;
  var sessionByPath = Object.create(null);
  function sessionDisplayName(it) {
    return String((it && it.name) || '').replace(/^\[并行 \d+\]\s*/, '');
  }
  function syncSlotTitlesFromSessions(force) {
    if (!bridge || !bridge.listSessions) return;
    var now = Date.now();
    if (!force && now - slotSyncAt < 700) return;
    slotSyncAt = now;
    var arr = [];
    try { arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { return; }
    var byPath = Object.create(null);
    for (var j = 0; j < arr.length; j++) byPath[arr[j].path] = arr[j];
    sessionByPath = byPath;
    var changed = false;
    for (var i = 0; i < visibleSlotCount(); i++) {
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
  // A slot just learned its session file (get_state). Reuse the cached list
  // so three slots starting together don't each re-read every session file.
  function adoptSessionTitle(i, path) {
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
    var parts = [];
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
    var order = [];
    for (var oi = 0; oi < visible; oi++) order.push(oi);
    order.forEach(function (i) {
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
      b.addEventListener('click', (function (idx) { return function () { switchSlot(idx); }; })(i));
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
      if (bridge && bridge.getParallelSlots) parallelLimit = parseInt(bridge.getParallelSlots(), 10) || 1;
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

  function ensureSlotStarted(i) {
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

  function switchSlot(i) {
    i = clampSlot(i);
    if (i >= Math.min(slotCount, parallelLimit)) return;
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
    if (slots[i].statusText || slots[i].statusKind) setStatus(slots[i].statusKind, slots[i].statusText);
    else setStatus(slots[i].rpcRunning ? 'live' : 'busy', slots[i].rpcRunning ? '就绪' : '正在启动…');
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
    // A slot that has never been opened has no Pi process yet. Start it on
    // switch, otherwise its composer cannot send and the tab looks dead.
    if (!slots[i].rpcRunning) ensureSlotStarted(i);
    if (!slots[i].rpcRunning) ensureSlotStarted(i);
    else {
      sendCmdTo(i, 'get_state', {}, null);
      sendCmdTo(i, 'get_session_stats', {}, null);
    }
    drainExtQueue(i);
  }

  function markSlotFresh(i) {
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

  function createSlot() {
    var visible = Math.min(slotCount, parallelLimit);
    if (parallelLimit <= 1) { toast('先在设置里把并行会话数调到 2 以上'); return; }
    if (visible >= parallelLimit) { toast('并行会话已满（' + parallelLimit + ' 个）'); return; }
    slotCount = visible + 1;
    invalidateHome();
    try { localStorage.setItem(SLOT_COUNT_KEY, String(slotCount)); } catch (e) {}
    markSlotFresh(slotCount - 1);
    switchSlot(slotCount - 1);
    renderSlotChips();
  }

  function applyParallelLimit(n) {
    n = parseInt(n, 10) || 1;
    if (n < 1) n = 1;
    if (n > SLOT_MAX) n = SLOT_MAX;
    for (var bi2 = n; bi2 < SLOT_MAX; bi2++) {
      if (slots[bi2].streaming) {
        toast('会话 ' + (bi2 + 1) + ' 还在跑，先停止再减少并行数');
        return parallelLimit;
      }
    }
    try {
      if (bridge && bridge.setParallelSlots) n = parseInt(bridge.setParallelSlots(n), 10) || n;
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
    try { if (document.body.classList.contains('no-motion')) return true; } catch (e) {}
    try { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function curveDraw(phase) {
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
    if (curveOn) return;
    try { curveColor = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#0071e3'; } catch (e) {}
    curveCanvas.classList.add('on');
    if (curveReduced()) { curveDraw(1.2); return; }
    curveOn = true;
    curveLast = (window.performance && performance.now) ? performance.now() : Date.now();
    var lastDraw = 0;
    function frame(now) {
      if (!curveOn) return;
      if (document.hidden) { curveRaf = requestAnimationFrame(frame); return; }
      // A 36px ornament does not need 60 fps; half the frames frees the main thread.
      if (now - lastDraw >= 33) {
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
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function b64decodeUtf8(b64) {
    var bin = atob(b64);
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(u);
  }

  function b64encodeUtf8(str) {
    var u = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
    return btoa(bin);
  }

  function md(text) {
    try {
      return DOMPurify.sanitize(marked.parse(String(text || '')));
    } catch (e) {
      return esc(text).replace(/\n/g, '<br>');
    }
  }

  function decorateCodeBlocks(root) {
    if (!root || !root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll('pre'), function (pre) {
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
      wrapBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var on = pre.classList.toggle('wrapped');
        wrapBtn.textContent = on ? '不换行' : '换行';
      });
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', function (ev) {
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
    Array.prototype.forEach.call(root.querySelectorAll('table'), function (table) {
      if (table.closest && table.closest('.table-shell')) return;
      if (table.querySelector('.table-copy')) return;
      var shell = document.createElement('div');
      shell.className = 'table-shell';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'table-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var rows = [];
        Array.prototype.forEach.call(table.querySelectorAll('tr'), function (tr) {
          var cells = [];
          Array.prototype.forEach.call(tr.children, function (cell) {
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

  var toastTimer = 0, toastOutTimer = 0;
  function toast(msg) {
    var t = String(msg == null ? '' : msg).trim();
    // Runtime/plugin noise must never cover the composer with a wall of text.
    if (!t || /^motus:|pi-config failed|Session switch cancelled/i.test(t)) return;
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

  function setStatus(kind, text) {
    if (!isVisibleSlot()) {
      var sl = slots[renderSlot];
      sl.statusKind = kind || '';
      sl.statusText = text || '';
      return;
    }
    statusDot.className = kind || '';
    statusText.textContent = text || '';
    if (statusLine) statusLine.classList.toggle('busy', kind === 'busy');
    if (kind === 'busy') curveStart(); else curveStop();
  }

  function setEmptyVisible(show) {
    if (!isVisibleSlot()) return;
    if (show) empty.classList.remove('hidden');
    else empty.classList.add('hidden');
    if (show) { try { renderHome(); } catch (e) {} }
  }

  var homeCache = { at: 0, sessions: [], files: [] };
  function invalidateHome() { homeCache.at = 0; }
  function renderHome(force) {
    var resume = $('homeResume');
    if (!resume) return;
    if (force || Date.now() - homeCache.at > 10000) {
      try { homeCache.sessions = JSON.parse((bridge && bridge.listSessions && bridge.listSessions()) || '[]'); } catch (e) { homeCache.sessions = []; }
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
      var rec = JSON.parse(localStorage.getItem('pi.today.v2') || '{}');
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
    for (var i = 0; i < visibleSlotCount(); i++) {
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
  function notifyWork(text, force) {
    var now = Date.now();
    if (!force && now - workNotifyAt < 1500) return;
    workNotifyAt = now;
    try { if (bridge && bridge.workStatus) bridge.workStatus(text); } catch (e) {}
  }
  function anySlotStreaming(except) {
    for (var i = 0; i < visibleSlotCount(); i++) {
      if (i === except) continue;
      if (slots[i] && slots[i].streaming) return true;
    }
    return false;
  }
  function setSendStop(stop, slot) {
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

  function nearBottom() {
    // Keep this small: a large threshold makes streaming output yank the chat
    // back down while the user is trying to read the last screen, which reads
    // as the view "bobbing". The composer overlay is handled by padding, not
    // by an aggressive follow window.
    return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 80;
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
  function watchChatFollow() {
    if (!chatScroll) return;
    function markUserScroll() { userScrollAt = Date.now(); }
    chatScroll.addEventListener('touchstart', markUserScroll, { passive: true });
    chatScroll.addEventListener('touchmove', markUserScroll, { passive: true });
    chatScroll.addEventListener('wheel', markUserScroll, { passive: true });
    chatScroll.addEventListener('scroll', function () {
      var st = chatScroll.scrollTop;
      var dist = chatScroll.scrollHeight - st - chatScroll.clientHeight;
      // Keyboard/layout can adjust scrollTop without the user touching the
      // list. Only a real finger scroll is allowed to disable following.
      if (dist < 80) followBottom = true;
      else if (dist > 140 && st < lastScrollTop - 2 && Date.now() - userScrollAt < 900) followBottom = false;
      lastScrollTop = st;
      updateJumpButton();
    }, { passive: true });
  }

  // Inner scroll areas (the thinking window, expanded tool groups) follow new
  // output independently. Scrolling one up stops it until the user returns or
  // presses the jump button.
  function installScrollFollow(el) {
    if (!el || el._followInstalled) return;
    el._followInstalled = true;
    el._follow = true;
    el._followLastTop = el.scrollTop || 0;
    el.addEventListener('scroll', function () {
      var dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 24) el._follow = true;
      else if (dist > 80 && el.scrollTop < el._followLastTop - 2) el._follow = false;
      el._followLastTop = el.scrollTop;
      var card = el.closest ? el.closest('.thinking') : null;
      var jb = card && card.querySelector('.think-jump');
      if (jb) jb.classList.toggle('hidden', el._follow !== false);
      var tg = el.closest ? el.closest('.tool-group') : null;
      var tj = tg && tg.querySelector('.tg-jump');
      if (tj) tj.classList.toggle('hidden', el._follow !== false);
    }, { passive: true });
  }
  function followScrollEl(el) {
    if (!el || el._follow === false) return;
    el.scrollTop = el.scrollHeight;
  }
  function anyInnerAway() {
    var els = document.querySelectorAll('.think-body');
    for (var i = 0; i < els.length; i++) {
      if (els[i]._follow === false && els[i].scrollHeight - els[i].scrollTop - els[i].clientHeight > 24) return true;
    }
    return false;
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

  function scrollBottom(force) {
    // 后台会话的流式输出不能把当前可见会话滚走
    if (!isVisibleSlot()) return;
    if (force) followBottom = true;
    if (!followBottom) { updateJumpButton(); return; }
    // 每帧最多排一次滚动，流式输出时 delta 再多也只滚一帧
    if (scrollRafId) return;
    scrollRafId = requestAnimationFrame(function () {
      scrollRafId = 0;
      var h = chatScroll.scrollHeight;
      // Small shrink = a streaming redraw; ignore it. A large collapse means
      // the user folded a tool group/thinking card, so follow the new bottom.
      if (!force && h < scrollHeightSeen - 40) scrollHeightSeen = h;
      else if (!force && h < scrollHeightSeen - 1) return;
      scrollHeightSeen = h;
      chatScroll.scrollTop = h;
      lastScrollTop = chatScroll.scrollTop;
    });
  }

  function contentText(c) {
    if (typeof c === 'string') return c;
    if (!Array.isArray(c)) return '';
    return c.filter(function (b) { return b && b.type === 'text'; })
      .map(function (b) { return b.text || ''; }).join('\n');
  }
  function contentImages(c) {
    if (!Array.isArray(c)) return [];
    return c.filter(function (b) { return b && b.type === 'image' && b.data; })
      .map(function (b) { return { data: b.data, mimeType: b.mimeType || b.mime || 'image/jpeg', name: '' }; });
  }

  function pretty(v) {
    try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); }
  }

  // ---------------- artifacts (files this task produced) ----------------
  function artifactKey() { return 'pi.artifacts.' + (S.sessionFile || 'current'); }
  function artifactAbsPath(p) {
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
  var ARTIFACT_TOOL_RE = /write|edit|patch|create|apply|move|copy|save|export|screenshot|snapshot|image|render|draw/i;
  var ARTIFACT_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|pdf|docx?|xlsx?|pptx?|zip|apk|md|html?|txt|csv|json|ya?ml|py|js|mjs|ts|tsx|java|kt|c|cc|cpp|h|hpp|go|rs|sh|sql|log)$/i;
  function isArtifactPath(p) { return ARTIFACT_EXT_RE.test(String(p || '')); }
  var CODE_ARTIFACT_RE = /\.(py|pyw|sh|bash|zsh|js|mjs|cjs|ts|tsx|jsx|c|cc|cpp|cxx|h|hpp|go|rs|java|kt|kts|rb|php|lua|sql)$/i;
  function isCodeArtifact(p) { return CODE_ARTIFACT_RE.test(String(p || '')); }
  function artifactExists(p) {
    if (!bridge || !bridge.fileExists) return true;
    try { return !!bridge.fileExists(artifactAbsPath(p)); } catch (e) { return false; }
  }
  function deliverableArtifacts(arr) {
    var list = Array.isArray(arr) ? arr : [];
    // "产出文件" is for deliverables. Scripts/source stay in the tool details;
    // a PDF job must never surface md2pdf.py as its product.
    return list.filter(function (p) { return !isCodeArtifact(p); }).slice(0, 12);
  }
  function toolArtifactPath(name, args) {
    if (!args) return '';
    var nm = String(name || '');
    var p = args.path || args.file || args.filePath || args.file_path || args.target || args.output || args.filename || '';
    var abs = artifactAbsPath(p);
    if (!abs && /bash|shell|exec|command/i.test(nm) && args.command) {
      // A PDF job often names both the script and the output. Collect every
      // candidate and pick the deliverable, not the first (md2pdf.py).
      var cmd = String(args.command);
      var writey = />/.test(cmd) || /(^|[;&|]\s*)(cat\s*>|tee\b|cp\b|mv\b|touch\b|mkdir\b|python3?\b|node\b|pandoc\b|weasyprint\b|pdflatex\b|ffmpeg\b|convert\b|magick\b|npm\b|pip3?\b)/i.test(cmd);
      if (writey) {
        var re = /[^\s"'`|;&]+\.(png|jpe?g|gif|webp|bmp|svg|pdf|docx?|xlsx?|pptx?|zip|apk|md|html?|txt|csv|json|ya?ml|py|js|ts|java|kt|c|cc|cpp|h|go|rs|sh|log)\b/gi;
        var all = [], m;
        while ((m = re.exec(cmd)) !== null) all.push(m[0]);
        var deliver = all.filter(function (x) { return !isCodeArtifact(x); });
        if (deliver.length) abs = artifactAbsPath(deliver[0]);
        else if (all.length) abs = artifactAbsPath(all[0]);
      }
    }
    if (!abs) return '';
    if (ARTIFACT_TOOL_RE.test(nm) || isArtifactPath(abs)) return abs;
    return '';
  }
  function artifactsForMessage(msg) {
    var out = [];
    (msg && msg.content || []).forEach(function (b) {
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
  function ensureArtifactAction(el) {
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
    b.addEventListener('click', function () { openArtifacts(deliverableArtifacts(el._artifacts)); });
    row.appendChild(b);
  }
  function recordArtifact(p) {
    try {
      if (!p || isCodeArtifact(p) || !artifactExists(p)) return;
      var k = artifactKey();
      if (S.sessionFile) {
        var arr = JSON.parse(localStorage.getItem(k) || '[]');
        if (!Array.isArray(arr)) arr = [];
        if (arr.indexOf(p) < 0) {
          arr.unshift(p);
          if (arr.length > 200) arr.pop();
          localStorage.setItem(k, JSON.stringify(arr));
        }
      } else {
        // The session file is created by the first prompt; keep this turn's
        // list in memory and flush it once get_state reports the path.
        if (!S.pendingArtifacts) S.pendingArtifacts = [];
        if (S.pendingArtifacts.indexOf(p) < 0) S.pendingArtifacts.unshift(p);
      }
      // Attach the file list to the assistant card that produced it, so the
      // reply's action row can offer "产出文件" right where the user expects.
      // Tool events can arrive before the assistant bubble exists; create it.
      if (!S.current && S.streaming) { try { startAssistant(); } catch (e) {} }
      if (S.current && S.current.el) {
        if (!S.current.artifacts) S.current.artifacts = [];
        if (S.current.artifacts.indexOf(p) < 0) S.current.artifacts.unshift(p);
        S.current.el._artifacts = S.current.artifacts;
        ensureArtifactAction(S.current.el);
        addChatImage(p, S.current.body);
      }
      if (!document.getElementById('artifactSheet').classList.contains('hidden')) renderArtifacts();
    } catch (e) {}
  }
  function flushPendingArtifacts() {
    try {
      var pend = S.pendingArtifacts;
      if (!S.sessionFile || !pend || !pend.length) return;
      var k = artifactKey();
      var arr = JSON.parse(localStorage.getItem(k) || '[]');
      if (!Array.isArray(arr)) arr = [];
      pend.forEach(function (p) { if (arr.indexOf(p) < 0) arr.unshift(p); });
      if (arr.length > 200) arr = arr.slice(0, 200);
      localStorage.setItem(k, JSON.stringify(arr));
      S.pendingArtifacts = [];
    } catch (e) {}
  }
  function renderArtifacts(list) {
    var box = $('artifactList');
    if (!box) return;
    var arr = Array.isArray(list) ? list.slice() : null;
    if (!arr) {
      arr = [];
      try { arr = JSON.parse(localStorage.getItem(artifactKey()) || '[]'); } catch (e) {}
    }
    var allArr = arr;
    arr = deliverableArtifacts(arr).filter(artifactExists);
    if (arr.length !== allArr.length && !Array.isArray(list)) {
      try { localStorage.setItem(artifactKey(), JSON.stringify(arr)); } catch (e) {}
    }
    box.innerHTML = '';
    var title = document.querySelector('#artifactSheet .sheet-title');
    if (title) title.textContent = arr.length ? ('产出文件 · ' + arr.length) : '产出文件';
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'artifact-empty';
      d.innerHTML = '<b>这一轮还没有产出文件</b><span>让 Pi 写文件、改代码后，文件会出现在这里。</span>';
      box.appendChild(d);
      return;
    }
    arr.forEach(function (p) {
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
  function openArtifacts(list) {
    closeDrawer();
    renderArtifacts(Array.isArray(list) ? list : null);
    showSheetLayer($('artifactSheet'), $('artifactScrim'));
  }
  function closeArtifacts() {
    hideSheetLayer($('artifactSheet'), $('artifactScrim'));
  }

  function isImagePath(p) {
    return /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(String(p || ''));
  }
  function resolveFilePath(p) {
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
  function loadThumb(path, cb) {
    if (!bridge) return;
    path = resolveFilePath(path);
    if (!path) return;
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
  // Inline thumbnails for images this turn produced (or read). They stay in
  // the conversation, so a screenshot is visible without opening the browser.
  function addChatImage(path, bodyEl) {
    if (!isImagePath(path)) return;
    var body = bodyEl || (S.current && S.current.body);
    if (!body) return;
    var strip = body.querySelector('.chat-artifact-imgs');
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'chat-artifact-imgs';
      body.appendChild(strip);
    }
    var existingBtn = null;
    Array.prototype.forEach.call(strip.children, function (c) {
      if (c.getAttribute('data-path') === path) existingBtn = c;
    });
    if (existingBtn) {
      // Same path can be rewritten by a later tool loop; the old data URL
      // would otherwise keep showing the previous revision.
      var ex = existingBtn.querySelector('img');
      if (ex) loadThumb(path, function (src) { if (src) ex.src = src; });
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
    loadThumb(path, function (src) { img.src = src; });
  }
  // A tool may overwrite the same path several times in one turn; re-read the
  // thumbnail once the turn settles so the inline preview matches the file.
  function refreshChatImages(root) {
    var scope = root || document;
    Array.prototype.forEach.call(scope.querySelectorAll('.chat-artifact-img'), function (b) {
      var p = b.getAttribute('data-path');
      var img = b.querySelector('img');
      if (!p || !img) return;
      loadThumb(p, function (src) { if (src) img.src = src; });
    });
  }
  function showArtifactsAsImages(el, list) {
    if (!el || !list || !list.length) return;
    var body = el.querySelector('.body');
    if (!body) return;
    list.forEach(function (p) { if (isImagePath(p)) addChatImage(p, body); });
  }

  // ---------------- rpc commands ----------------
  function rpcSendTo(slot, obj) {
    try {
      if (bridge && bridge.rpcSendTo) bridge.rpcSendTo(slot, JSON.stringify(obj));
      else if (slot === 0 && bridge && bridge.rpcSend) bridge.rpcSend(JSON.stringify(obj));
    } catch (e) {}
  }

  function sendCmdTo(slot, type, extra, cb) {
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
      setTimeout(function () {
        if (S.pending[id] !== cb) return;
        delete S.pending[id];
        try { cb({ success: false, error: 'timeout' }); } catch (e) {}
      }, 120000);
    }
    rpcSendTo(slot, obj);
    return id;
  }

  // Commands default to the slot currently being rendered, which is the
  // visible slot unless we are replaying a background slot's event.
  function fmtCtxNum(n) {
    n = Number(n) || 0;
    if (!n) return '';
    if (n >= 1000000 && n % 100000 === 0) return (n / 1000000) + 'm';
    if (n >= 1000 && n % 100 === 0) return Math.round(n / 1000) + 'k';
    return String(n);
  }
  function parseTokenNum(v) {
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

  function sendCmd(type, extra, cb) {
    return sendCmdTo(renderSlot, type, extra, cb);
  }

  function startRpc() {
    if (!bridge) {
      setStatus('err', '未连接 Android 运行时');
      return;
    }
    ensureSlotStarted(activeSlot);
    setStatus('busy', '正在启动 Pi…');
  }

  function restartRpc() {
    if (!bridge) {
      setStatus('err', '未连接 Android 运行时');
      return;
    }
    for (var ri = 0; ri < SLOT_MAX; ri++) {
      if (slots[ri].streaming) {
        toast('会话 ' + (ri + 1) + ' 还在跑，先停止再重启');
        return;
      }
    }
    S.rpcRunning = false;
    slots[activeSlot].started = false;
    slots[activeSlot].rpcRunning = false;
    setStatus('busy', '正在启动 Pi…');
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
  var noticeNoiseSeen = Object.create(null);
  function noticeNoise(text) {
    var t = String(text || '');
    // Matches with surrounding prefixes too, not only at string start.
    if (/motus:|pi-config failed|session switch cancelled/i.test(t)) return true;
    if (/0 secrets from env \(0\)/i.test(t)) return true;
    return false;
  }
  function addNotice(text) {
    text = String(text || '');
    if (noticeNoise(text)) return null;
    var el = document.createElement('div');
    el.className = 'notice';
    el.textContent = text;
    chat.appendChild(el);
    scrollBottom();
    return el;
  }

  function addBootNotice(text) {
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
  function findBookmark(role, text, session) {
    var arr = getBookmarks();
    for (var i = 0; i < arr.length; i++) {
      var b = arr[i] || {};
      if (b.role === role && b.text === text && (b.session || '') === (session || '')) return b;
    }
    return null;
  }

  function addMsgActions(el, role, getText) {
    if (!el || el.querySelector('.msg-actions')) return;
    var bar = document.createElement('div');
    bar.className = 'msg-actions';

    function act(name, label, handler) {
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
        var d = {};
        try { d = JSON.parse(bridge.deleteBookmark(existing.id) || '{}'); } catch (e) {}
        if (d.ok) { bm.classList.remove('saved'); invalidateBookmarks(); toast('已移出收藏'); }
        else toast(d.error || '移出收藏失败');
        return;
      }
      var r = {};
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
      opinion = act('plus', '追加意见', function () {
        input.value = '关于这条回答：';
        autoGrow();
        updateSendBtn();
        try { input.focus(); } catch (e) {}
        try {
          var n = input.value.length;
          input.setSelectionRange(n, n);
        } catch (e) {}
      });
    }

    bar.appendChild(copy);
    if (spk) bar.appendChild(spk);
    if (regen) bar.appendChild(regen);
    if (opinion) bar.appendChild(opinion);
    bar.appendChild(bm);
    if (arts) bar.appendChild(arts);
    el.appendChild(bar);
  }

  function icon(name, cls) {
    return '<svg class="icon' + (cls ? ' ' + cls : '') + '"><use href="#i-' + name + '"></use></svg>';
  }

  function trimChatDom() {
    try {
      var msgs = [];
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
      Object.keys(S.toolCards || {}).forEach(function (id) {
        var c = S.toolCards[id];
        if (c && c.el && !c.el.isConnected) delete S.toolCards[id];
      });
    } catch (e) {}
  }
  function addUser(text, images) {
    var el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = '<div class="bubble"><div class="bubble-text"></div><div class="bubble-imgs"></div></div>';
    el.querySelector('.bubble-text').textContent = text;
    var imgs = el.querySelector('.bubble-imgs');
    (images || []).forEach(function (im) {
      var img = document.createElement('img');
      img.className = 'bubble-img';
      img.src = 'data:' + (im.mimeType || 'image/jpeg') + ';base64,' + im.data;
      img.alt = im.name || '图片';
      imgs.appendChild(img);
    });
    if (!images || !images.length) imgs.remove();
    addMsgActions(el, 'user', function () { return text; });
    chat.appendChild(el);
    trimChatDom();
    setEmptyVisible(false);
    scrollBottom(true);
    return el;
  }

  function addLoginCard() {
    if (chat.querySelector('.login-card')) return;
    var el = document.createElement('div');
    el.className = 'login-card';
    el.innerHTML =
      '<div class="lc-title">还没有可用模型</div>' +
      '<div class="lc-sub">可以直接用账号登录，或粘贴一个 API Key。整个过程都在应用内，不需要输入命令。</div>' +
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

  function cleanToolSummary(raw, max) {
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
  function isSubagentTool(name) {
    return String(name || '').toLowerCase().indexOf('subagent') === 0;
  }
  function isBackgroundTool(name, args) {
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
  function groupKindFor(name, args) {
    return isSubagentTool(name) ? 'subagent' : isBackgroundTool(name, args) ? 'background' : 'work';
  }

  function toolLabel(name) {
    var n = String(name || '').toLowerCase();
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
  function commandIntent(cmd) {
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
  function toolHumanName(name, args) {
    var label = toolLabel(name);
    if (label === '运行命令') return '运行命令 · ' + commandIntent(args && args.command);
    if (label === '读取文件' || label === '写入文件' || label === '修改文件') {
      var p = (args && (args.path || args.file_path || args.file || args.target)) || '';
      var base = String(p).split('/').pop();
      if (base) return label + ' · ' + base;
    }
    return label;
  }

  function toolSummaryArg(name, args) {
    if (!args) return '';
    var raw = '';
    if (Array.isArray(args.tasks) && args.tasks.length) raw = '共 ' + args.tasks.length + ' 个子任务';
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

  // One assistant message can run dozens of tools. Keep three visually
  // separate streams the way the user reads them: ordinary work, sub-agents,
  // and background jobs. Each collapses on its own.
  function toolGroupFor(host, kind) {
    if (!host) return null;
    kind = kind === 'subagent' || kind === 'background' ? kind : 'work';
    var key = kind === 'subagent' ? '_piSubagentGroup' : kind === 'background' ? '_piBgGroup' : '_piToolGroup';
    var g = host[key];
    if (g && g.parentNode === host) return g;
    var label = kind === 'subagent' ? '子代理' : kind === 'background' ? '后台任务' : '工作记录';
    g = document.createElement('div');
    g.className = 'tool-group' + (kind === 'subagent' ? ' subagent-group' : kind === 'background' ? ' bg-group' : '');
    g.dataset.kind = kind;
    g.innerHTML =
      '<button type="button" class="tg-head" aria-expanded="false">' +
        '<span class="tg-ico" aria-hidden="true"></span>' +
        '<span class="tg-main"><b class="tg-title">' + label + '</b><small class="tg-now">准备中…</small></span>' +
        '<span class="tg-count">0 ' + (kind === 'subagent' ? '批' : '步') + '</span>' +
        '<span class="tg-chev" aria-hidden="true">›</span>' +
      '</button>' +
      '<div class="tool-group-body"></div>' +
      '<button type="button" class="tg-jump hidden" aria-label="回到工具底部">↓</button>';
    // Keep a stable reading order: work log, background jobs, sub-agents.
    var rank = { work: 0, background: 1, subagent: 2 };
    var before = null;
    Array.prototype.forEach.call(host.children, function (ch) {
      if (!ch.classList || !ch.classList.contains('tool-group')) return;
      var r = rank[ch.dataset.kind || 'work'];
      if (r !== undefined && r > rank[kind] && !before) before = ch;
    });
    host.insertBefore(g, before);
    host[key] = g;
    var tgBody = g.querySelector('.tool-group-body');
    if (tgBody) installScrollFollow(tgBody);
    var tgJump = g.querySelector('.tg-jump');
    if (tgJump) tgJump.addEventListener('click', function (e) {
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

  function refreshToolGroup(card) {
    var g = card && card.el ? card.el.closest('.tool-group') : null;
    if (!g) return;
    var isSub = g.classList.contains('subagent-group');
    var tools = g.querySelectorAll('.tool');
    var count = g.querySelector('.tg-count');
    if (count) count.textContent = tools.length + (isSub ? ' 批' : ' 步');
    var running = false, error = false;
    Array.prototype.forEach.call(tools, function (t) {
      var st = t.querySelector('.tool-state');
      if (!st) return;
      if (st.textContent === '运行中') running = true;
      if (String(st.className).indexOf('err') >= 0) error = true;
    });
    g.classList.toggle('running', running);
    g.classList.toggle('err', error);
    if (isSub) {
      var sl = slots[renderSlot];
      var act = sl && (sl.subagentTasks || []).filter(taskActive);
      var now = g.querySelector('.tg-now');
      if (now) {
        if (act && act.length) {
          var t0 = act.filter(function (x) { return x.state === 'running'; })[0] || act[0];
          now.textContent = '运行中 · ' + String(t0.detail || t0.title || '').slice(0, 60);
        } else {
          now.textContent = running ? '子代理运行中…' : '已完成';
        }
      }
      return;
    }
    if (card && card.nameEl && card.argEl) {
      var nowEl = g.querySelector('.tg-now');
      if (nowEl) {
        var arg = card.argEl.textContent || '';
        nowEl.textContent = (card.nameEl.textContent || 'tool') + (arg ? ' · ' + arg : '');
      }
    }
    // Never force the group open when a new tool starts or fails: the user
    // folds it deliberately and it must stay folded until they tap it.
  }

  function ensureToolCard(id, name, args, parent) {
    var card = S.toolCards[id];
    if (card) return card;
    var el = document.createElement('details');
    el.className = 'tool';
    el.innerHTML =
      '<summary><span class="tool-name"></span><span class="tool-arg"></span><span class="tool-state">运行中</span><button type="button" class="tool-copy">复制</button></summary>' +
      '<div class="tool-body"><div class="label">参数</div><pre class="tool-args"></pre><div class="label">输出</div><pre class="tool-out"></pre></div>';
    el.querySelector('.tool-name').textContent = toolHumanName(name, args);
    el.querySelector('.tool-name').title = name || 'tool';
    el.querySelector('.tool-arg').textContent = toolSummaryArg(name, args);
    el.querySelector('.tool-args').textContent = pretty(args || {});
    var host = parent || (S.current && S.current.body) || chat;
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
    el.querySelector('.tool-copy').addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var text = card.fullText || card.outEl.textContent || '';
      try { if (bridge && bridge.copyText) bridge.copyText(text); toast('完整输出已复制'); }
      catch (e) { toast('复制失败'); }
    });
    S.toolCards[id] = card;
    refreshToolGroup(card);
    return card;
  }

  function toolResultText(result) {
    if (!result) return '';
    if (typeof result === 'string') return result;
    if (Array.isArray(result)) return result.map(toolResultText).join('\n');
    if (result.content) return toolResultText(result.content);
    if (result.type === 'text') return result.text || '';
    if (result.text) return result.text;
    return pretty(result);
  }

  function updateToolCard(id, name, args, result, isError, stateText) {
    // Only successful tools produce files; recording at start left entries
    // for failed writes and for relative paths that did not match.
    if (isError === false) {
      try {
        var p2 = toolArtifactPath(name, args);
        if (p2) recordArtifact(p2);
      } catch (e) {}
    }
    try {
      var tsl = slots[renderSlot];
      if (tsl) {
        var isSub = String(name || '').toLowerCase() === 'subagent';
        if (stateText === '运行中') {
          var sm = toolSummaryArg(name, args);
          tsl.currentTool = cleanToolSummary(String(name || 'tool') + (sm ? ' · ' + sm : ''), 100);
          if (isBackgroundTool(name, args)) {
            var bl = tsl.backgroundTasks;
            if (!bl) bl = tsl.backgroundTasks = [];
            var bHit = null;
            bl.forEach(function (x) { if (x.id === id) bHit = x; });
            if (!bHit) {
              bl.push({ id: id, name: String(name || 'task'), title: sm || String(name || '后台任务'), detail: '运行中', startedAt: Date.now() });
            } else {
              if (sm) bHit.title = sm;
              bHit.detail = '运行中';
            }
          }
          if (isSub && args && Array.isArray(args.tasks)) {
            if (!tsl.subagentTasks || !tsl.subagentTasks.length) {
              tsl.subagentTasks = args.tasks.map(function (t, i) {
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
            tsl.backgroundTasks = tsl.backgroundTasks.filter(function (x) { return x.id !== id; });
          }
        }
        // Partial tool updates carry the extension's structured details:
        // runId plus per-child state/pid/progress. Merge them by index so the
        // background panel can show each sub-agent separately and stop it.
        var det = result && result.details;
        if (isSub && det) {
          if (det.runId) tsl.subagentRunId = String(det.runId);
          if (Array.isArray(det.tasks)) {
            var prev = {};
            (tsl.subagentTasks || []).forEach(function (t) { prev[t.index] = t; });
            tsl.subagentTasks = det.tasks.map(function (d, i) {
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
                detail: old.state === 'stopping' && dstate === 'stopping' ? '正在停止…' : String(d.detail || old.detail || '等待启动'),
                startedAt: stamp || Date.now(),
                chars: d.chars || old.chars || 0,
                pid: d.pid || old.pid || 0
              };
            });
          }
        }
        if (isSub && stateText !== '运行中' && tsl.subagentTasks) {
          tsl.subagentTasks.forEach(function (t) {
            if (t.state === 'running' || t.state === 'queued') {
              t.state = isError ? 'error' : 'done';
              t.detail = isError ? '失败' : '已完成';
            }
          });
        }
      }
    } catch (e) {}
    try { renderTaskStrip(); } catch (e) {}
    var card = ensureToolCard(id, name, args, null);
    if (args) {
      card.argsEl.textContent = pretty(args);
      card.argEl.textContent = toolSummaryArg(name, args);
    }
    if (result !== undefined && result !== null) {
      card.fullText = toolResultText(result);
      card.outEl.textContent = card.fullText.slice(0, 20000);
    }
    if (stateText) {
      card.stateEl.textContent = stateText;
    }
    if (isError === true) {
      card.stateEl.textContent = '出错';
      card.stateEl.className = 'tool-state err';
    } else if (isError === false) {
      card.stateEl.textContent = '完成';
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

  function openToolResult(id) {
    var card = S.toolCards[id];
    if (!card) return;
    var g = card.el.closest('.tool-group');
    if (g) {
      g.classList.add('open');
      var h = g.querySelector('.tg-head');
      if (h) h.setAttribute('aria-expanded', 'true');
    }
    card.el.open = true;
  }

  function isJsonBlob(text) {
    var s = String(text || '').trim();
    if (s.length < 120 || !/^[\[{]/.test(s)) return false;
    // Accept multi-line or slightly malformed JSON snapshots too: the async
    // sub-agent plugin dumps several objects in one text block.
    var keys = (s.match(/"[^"]+"\s*:/g) || []).length;
    return keys >= 2;
  }
  function paintTextElement(el, text) {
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

  function renderContentBlocks(blocks, parent, toolResults, thinkCtx) {
    var textEls = {};
    (blocks || []).forEach(function (block, idx) {
      if (!block) return;
      if (block.type === 'text') {
        var t = document.createElement('div');
        t.className = 'text';
        paintTextElement(t, block.text || '');
        parent.appendChild(t);
        textEls[idx] = t;
      } else if (block.type === 'thinking') {
        if (!block.thinking || !String(block.thinking).trim()) return;
        if (thinkCtx) {
          var round = beginThinkRound(thinkCtx);
          round.textContent = block.thinking || '';
        } else {
          var det = document.createElement('details');
          det.className = 'thinking';
          det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
          det.querySelector('.think-body').textContent = block.thinking || '';
          det.open = false;
          parent.appendChild(det);
        }
      } else if (block.type === 'toolCall') {
        var res = toolResults && toolResults[block.id];
        var card = ensureToolCard(block.id, block.name, block.arguments, parent);
        if (res) {
          card.fullText = toolResultText(res.content);
          card.outEl.textContent = card.fullText.slice(0, 20000);
          card.stateEl.textContent = res.isError ? '出错' : '完成';
          card.stateEl.className = 'tool-state ' + (res.isError ? 'err' : 'ok');
        }
        refreshToolGroup(card);
      }
    });
    return textEls;
  }

  function renderAssistantMessage(msg, toolResults, reuse) {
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

  function collapseTurnDetails(sl) {
    try {
      var host = (sl && sl.container) || chat;
      Array.prototype.forEach.call(host.querySelectorAll('.tool-group.open'), function (g) {
        g.classList.remove('open');
        var h = g.querySelector('.tg-head');
        if (h) h.setAttribute('aria-expanded', 'false');
      });
      Array.prototype.forEach.call(host.querySelectorAll('details.thinking[open]'), function (d) {
        d.open = false;
      });
    } catch (e) {}
  }

  function missingToolCalls(messages) {
    var calls = Object.create(null), done = Object.create(null);
    (messages || []).forEach(function (m) {
      if (!m) return;
      if (m.role === 'assistant' && Array.isArray(m.content)) {
        m.content.forEach(function (b) {
          if (b && b.type === 'toolCall' && b.id) calls[b.id] = b.name || 'tool';
        });
      } else if (m.role === 'toolResult' && m.toolCallId) {
        done[m.toolCallId] = 1;
      }
    });
    return Object.keys(calls).filter(function (id) { return !done[id]; }).map(function (id) { return calls[id]; });
  }

  function renderHistory(messages) {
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
    all.forEach(function (m) {
      if (m && m.role === 'toolResult' && m.toolCallId) toolResults[m.toolCallId] = m;
    });
    var shown = 0;
    var lastBot = null;
    function botText(bot) {
      var out = [];
      var nodes = bot.el.querySelectorAll('.body .text');
      for (var i = 0; i < nodes.length; i++) out.push(nodes[i].textContent || '');
      return out.join('\n');
    }
    function closeTurn() {
      if (!lastBot) return;
      if (!lastBot.el.querySelector('.msg-actions')) {
        (function (bot) {
          addMsgActions(bot.el, 'assistant', function () { return botText(bot); });
        })(lastBot);
      }
      ensureArtifactAction(lastBot.el);
      showArtifactsAsImages(lastBot.el, lastBot.el._artifacts);
      lastBot = null;
    }
    all.forEach(function (m) {
      if (!m || !m.role) return;
      if (m.role === 'system') return;
      if (m.role === 'toolResult') return;
      if (m.role === 'user') {
        closeTurn();
        var txt = contentText(m.content);
        var cimgs = contentImages(m.content);
        if (txt || cimgs.length) { addUser(txt, cimgs); shown++; }
      } else if (m.role === 'assistant') {
        lastBot = renderAssistantMessage(m, toolResults, lastBot);
        var ma = artifactsForMessage(m);
        if (ma.length) {
          if (!lastBot.el._artifacts) lastBot.el._artifacts = [];
          ma.forEach(function (p) {
            if (lastBot.el._artifacts.indexOf(p) < 0) lastBot.el._artifacts.unshift(p);
          });
          showArtifactsAsImages(lastBot.el, lastBot.el._artifacts);
        }
        shown++;
      } else if (m.role === 'bashExecution') {
        closeTurn();
        var card = updateToolCard('bash-' + (m.timestamp || shown), 'bash', { command: m.command }, m.output, m.exitCode !== 0, m.exitCode === 0 ? '完成' : ('退出 ' + m.exitCode));
        shown++;
      } else if (m.role === 'compactionSummary') {
        closeTurn();
        addNotice('上下文已压缩（' + (m.tokensBefore || 0) + ' tokens）');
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
    if (missing.length) {
      var rn = document.createElement('div');
      rn.className = 'notice recovery-note';
      var names = missing.slice(0, 4).join('、');
      rn.textContent = '上次回合有 ' + missing.length + ' 个工具没有返回结果（' + names +
        (missing.length > 4 ? ' 等' : '') + '），可能是在工具执行中进程被中断。对话内容已保留，可以直接让 Pi 继续。';
      chat.appendChild(rn);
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
  // One visible thinking window per turn; each model iteration appends a
  // "第 N 轮思考" section instead of adding another collapsible card.
  function endThinkSpinner(view) {
    if (!view) return;
    view.thinkRoundActive = false;
    refreshThinkSummary(view);
  }
  function refreshThinkSummary(view) {
    if (!view || !view.thinkCard) return;
    var s = view.thinkCard.querySelector('summary');
    if (s) s.innerHTML = (view.thinkRoundActive ? '<span class="think-spin"></span>' : '') +
      ((view.thinkRounds || 0) > 1 ? ('思考 · ' + view.thinkRounds + ' 轮') : '思考');
  }
  function ensureThinkCard(view) {
    if (view.thinkCard && view.thinkCard.isConnected) return view.thinkCard;
    var det = document.createElement('details');
    det.className = 'thinking';
    det.innerHTML = '<summary>思考</summary><div class="think-body"></div>' +
      '<button type="button" class="think-jump hidden" aria-label="回到思考底部">↓</button>';
    det.open = false;
    view.body.appendChild(det);
    view.thinkCard = det;
    view.thinkBody = det.querySelector('.think-body');
    installScrollFollow(view.thinkBody);
    var tj = det.querySelector('.think-jump');
    if (tj) tj.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var box = view.thinkBody;
      if (!box) return;
      box._follow = true;
      box.scrollTop = box.scrollHeight;
      tj.classList.add('hidden');
    });
    view.thinkRounds = 0;
    view.thinkRoundBody = null;
    view.thinkRoundEl = null;
    view.thinkRoundActive = false;
    return det;
  }
  function beginThinkRound(view) {
    ensureThinkCard(view);
    view.thinkRounds = (view.thinkRounds || 0) + 1;
    var sec = document.createElement('div');
    sec.className = 'think-round';
    var title = document.createElement('div');
    title.className = 'think-round-title';
    title.textContent = '第 ' + view.thinkRounds + ' 轮思考';
    var body = document.createElement('div');
    body.className = 'think-round-body';
    sec.appendChild(title);
    sec.appendChild(body);
    view.thinkBody.appendChild(sec);
    view.thinkRoundBody = body;
    view.thinkRoundEl = sec;
    view.thinkRoundActive = true;
    installScrollFollow(view.thinkBody);
    followScrollEl(view.thinkBody);
    refreshThinkSummary(view);
    return body;
  }
  // Keep the inner thinking scroll pinned unless the reader scrolled it up.
  function paintThinkText(view, el, text) {
    var box = view && view.thinkBody;
    var keep = box && box._follow === false ? box.scrollTop : -1;
    el.textContent = text;
    if (box) {
      if (keep >= 0) box.scrollTop = keep;
      else followScrollEl(box);
    }
  }
  function dropThinkRound(view) {
    if (view.thinkRoundEl && view.thinkRoundEl.parentNode) view.thinkRoundEl.parentNode.removeChild(view.thinkRoundEl);
    view.thinkRoundEl = null;
    view.thinkRoundBody = null;
    view.thinkRoundActive = false;
    view.thinkRounds = Math.max(0, (view.thinkRounds || 0) - 1);
    if (!view.thinkBody || !view.thinkBody.children.length) {
      if (view.thinkCard && view.thinkCard.parentNode) view.thinkCard.parentNode.removeChild(view.thinkCard);
      view.thinkCard = null;
      view.thinkBody = null;
      view.thinkRounds = 0;
    } else {
      refreshThinkSummary(view);
    }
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
      // A new model iteration starts a new round in the same thinking card.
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

  function queueTextRender(view, idx, text) {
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
      view._renderTimer = setTimeout(function () {
        view._renderQueued = false;
        Object.keys(view.textEls).forEach(function (k) {
          var te = view.textEls[k];
          if (te && te._pendingText != null) {
            var pending = te._pendingText;
            te._pendingText = null;
            if (!te.isConnected) return;
            // Long replies: parsing Markdown on every delta is O(n²). Show
            // plain text while streaming, then typeset once at the end.
            if (pending.length > 4000) {
              te.textContent = pending;
              te._plain = true;
            } else {
              te.innerHTML = md(pending);
              te._plain = false;
            }
          }
        });
        if (slots[activeSlot] && slots[activeSlot].current === view) scrollBottom();
      }, isVisibleSlot() ? 120 : 500);
    }
  }

  function handleMessageUpdate(ev) {
    var up = ev.assistantMessageEvent;
    if (!up) return;
    var view = ensureCurrent();
    var idx = up.contentIndex;
    if (up.type === 'text_start') {
      endThinkSpinner(view);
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
        view.textEls[idx].innerHTML = md(b3.text);
        decorateCodeBlocks(view.textEls[idx]);
      }
      scrollBottom();
    } else if (up.type === 'thinking_start') {
      view.blocks[idx] = { type: 'thinking', text: '' };
      view.thinkEls[idx] = beginThinkRound(view);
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
        scrollBottom();
      }
    } else if (up.type === 'thinking_end') {
      if (!view.blocks[idx]) view.blocks[idx] = { type: 'thinking', text: '' };
      if (up.content != null) view.blocks[idx].text = up.content;
      var roundBody = view.thinkEls[idx];
      if (roundBody) {
        paintThinkText(view, roundBody, view.blocks[idx].text);
        if (!String(view.blocks[idx].text || '').trim()) {
          dropThinkRound(view);
          view.thinkEls[idx] = null;
        }
      }
      // Thinking is over the moment the model starts answering or calling a
      // tool; the spinner must not keep turning through the rest of the turn.
      endThinkSpinner(view);
    } else if (up.type === 'toolcall_start') {
      endThinkSpinner(view);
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
        S.toolCards[tb2.id].nameEl.textContent = toolHumanName(tb2.name, tb2.args);
      } else {
        var endCard = ensureToolCard(tb2.id, tb2.name, tb2.args, view.body);
        view.toolEls[idx] = endCard;
      }
    }
  }

  function finishAssistant(msg) {
    var view = S.current;
    var msgArts = artifactsForMessage(msg);
    if (!view) {
      var r = renderAssistantMessage(msg, null);
      if (msgArts.length) r.el._artifacts = msgArts;
      addMsgActions(r.el, 'assistant', function () {
        return (msg.content || []).filter(function (b) { return b && b.type === 'text'; })
          .map(function (b) { return b.text || ''; }).join('\n');
      });
      ensureArtifactAction(r.el);
      showArtifactsAsImages(r.el, msgArts);
      scrollBottom();
      return;
    }
    // Tool loops run after message_end, so the authoritative content is the
    // only reliable place to learn which files this turn produced.
    msgArts.forEach(function (p) {
      if (!view.artifacts) view.artifacts = [];
      if (view.artifacts.indexOf(p) < 0) view.artifacts.unshift(p);
    });
    // 用权威内容更新已有块
    (msg.content || []).forEach(function (block, idx) {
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
          dropThinkRound(view);
          view.thinkEls[idx] = null;
          return;
        }
        paintThinkText(view, rb, block.thinking || '');
        view.blocks[idx] = view.blocks[idx] || { type: 'thinking', text: '' };
        view.blocks[idx].text = block.thinking || '';
        return;
      } else if (block.type === 'toolCall') {
        var card = ensureToolCard(block.id, block.name, block.arguments, view.body);
        card.argsEl.textContent = pretty(block.arguments || {});
        card.argEl.textContent = toolSummaryArg(block.name, block.arguments);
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
    if (view.artifacts && view.artifacts.length) view.el._artifacts = view.artifacts;
    addMsgActions(view.el, 'assistant', function () {
      var out = [];
      Object.keys(view.blocks).forEach(function (k) {
        var b = view.blocks[k];
        if (b && b.type === 'text' && b.text) out.push(b.text);
      });
      return out.join('\n');
    });
    ensureArtifactAction(view.el);
    showArtifactsAsImages(view.el, view.artifacts);
    try { refreshChatImages(view.el); } catch (e) {}
    S.current = null;
    scrollBottom();
  }

  // ---------------- events ----------------
  function rpcRaw(obj) {
    rpcSendTo(renderSlot, obj);
  }
  function closeExtUi() {
    hideSheetLayer($('extuiSheet'), $('extuiScrim'));
  }
  function respondExt(extra) {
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

  function drainExtQueue(slot) {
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
  function handleExtensionUi(ev, slot) {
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
      piPrompt(ev.title || '', ev.prefill || ev.placeholder || '').then(function (v) {
        rpcSendTo(target, { type: 'extension_ui_response', id: ev.id, ...(v == null ? { cancelled: true } : { value: v }) });
      });
      return;
    }
    S.extUi = { id: ev.id, method: ev.method, slot: slot == null ? renderSlot : slot, ev: ev };
    $('extuiTitle').textContent = ev.title || (ev.method === 'select' ? '请选择' : '确认');
    $('extuiMessage').textContent = ev.message || '';
    var opts = $('extuiOptions');
    opts.innerHTML = '';
    if (ev.method === 'select' && Array.isArray(ev.options)) {
      ev.options.forEach(function (o) {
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

  function handleEvent(ev, slot) {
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
          addNotice('会话 ' + (slot + 1) + ' 需要确认：' + (ev.title || ev.method || '工具调用'));
          toast('会话 ' + (slot + 1) + ' 等待你确认');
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
        renderSlotChips();
        try { syncDrawerRunningMarks(); } catch (e) {}
        try { updateQueueHint(); } catch (e) {}
        var qn0 = (asl.queuedPrompts || []).length;
        setStatus('busy', qn0 ? ('正在执行当前任务 · 已排队 ' + qn0 + ' 条') : '正在干活…');
        if (slot === activeSlot) notifyWork(qn0 ? ('正在执行任务，已排队 ' + qn0 + ' 条') : '正在干活…', true);
        setSendStop(true, slot);
        try { renderTaskStrip(); } catch (e) {}
        // The first prompt creates the session file; fetch its path so this
        // slot's chip can adopt the exact name the drawer shows.
        setTimeout(function () { try { sendCmdTo(slot, 'get_state'); } catch (e) {} }, 500);
        setTimeout(function () { syncSlotTitlesFromSessions(); }, 1100);
        break;
      }
      case 'agent_end':
        if (ev.willRetry) setStatus('busy', '准备重试…');
        break;
      case 'agent_settled': {
        var fsl = slots[slot];
        S.turnOpen = false;
        fsl.turnStartedAt = 0;
        fsl.currentTool = '';
        fsl.subagentTasks = null;
        fsl.subagentRunId = null;
        fsl.backgroundTasks = null;
        // Reply-done notifications are emitted natively in PiService so they
        // still arrive when the WebView is frozen in the background.
        if (slot === activeSlot) {
          fsl.turnState = 'idle';
          if (!ev.aborted && !fsl.sawAssistant) {
            addNotice('Pi 本轮没有返回内容。可能是接口报错、模型不可用或上下文过长，请检查接口与日志。');
            setStatus('err', '没有回复');
          }
          try { document.dispatchEvent(new CustomEvent('pi:assistant-done')); } catch (e) {}
        } else {
          fsl.turnState = 'done';
        }
        renderSlotChips();
        try { syncDrawerRunningMarks(); } catch (e) {}
        setSendStop(false, slot);
        collapseTurnDetails(fsl);
        try { updateQueueHint(); } catch (e) {}
        try { renderTaskStrip(); } catch (e) {}
        if (!ev.aborted && fsl.queuedPrompts && fsl.queuedPrompts.length) {
          setTimeout(function () {
            var q = fsl.queuedPrompts;
            if (!q || !q.length) return;
            var item = q.shift();
            try { renderQueuedPrompts(); } catch (e) {}
            var qb = addUser(item.text || '请看这些图片', item.images || []);
            var qtag = document.createElement('span');
            qtag.className = 'queue-tag';
            qtag.textContent = '已发送';
            qb.querySelector('.bubble').appendChild(qtag);
            setSendStop(true, slot);
            if (slot === activeSlot) {
              setStatus('busy', '正在执行排队消息');
              addNotice('上一轮完成，正在发送排队消息：' + String(item.text || '图片').slice(0, 60));
            }
            sendCmdTo(slot, 'prompt', { message: item.text, images: item.images }, function (r) {
              if (r && !r.success) {
                addNotice('排队消息发送失败：' + (r.error || '未连接'));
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
        if (slot === activeSlot) notifyWork(ev.aborted ? '已停止' : '已就绪', true);
        sendCmd('get_state');
        sendCmd('get_session_stats');
        if (slot === activeSlot) setTimeout(enforceThink, 260);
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
        if (ev.message && ev.message.role === 'assistant') finishAssistant(ev.message);
        break;
      case 'tool_execution_start':
        if (slot === activeSlot) notifyWork('正在运行 ' + (ev.toolName || '工具'));
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, null, null, '运行中');
        break;
      case 'tool_execution_update':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, ev.partialResult, null, '运行中');
        break;
      case 'tool_execution_end':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, ev.result, ev.isError, ev.isError ? '出错' : '完成');
        break;
      case 'queue_update': {
        var n = (ev.steering ? ev.steering.length : 0) + (ev.followUp ? ev.followUp.length : 0);
        if (n > 0) setStatus('busy', '排队中 ' + n);
        break;
      }
      case 'compaction_start':
        addNotice('正在压缩上下文…');
        setStatus('busy', '压缩上下文…');
        break;
      case 'compaction_end':
        if (ev.aborted) addNotice('压缩已取消');
        else if (ev.errorMessage) addNotice('压缩失败：' + ev.errorMessage);
        else addNotice('上下文已压缩');
        setStatus('live', '就绪');
        break;
      case 'auto_retry_start':
        setStatus('busy', '重试 ' + ev.attempt + '/' + ev.maxAttempts + '…');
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

  function handleResponse(rec, slot) {
    var cb = rec.id && S.pending[rec.id];
    if (cb) {
      delete S.pending[rec.id];
      cb(rec);
    }
    if (!rec.success) {
      if (noticeNoise(rec.error)) {
        if (rec.command === 'switch_session' || rec.command === 'new_session') setStatus('live', '就绪');
        return;
      }
      if (rec.command !== 'abort') {
        setStatus('err', '操作失败');
        if (rec.error) addNotice(rec.error.split('\n')[0]);
        if (rec.command === 'prompt') {
          if (!S.promptWasStreaming) setSendStop(false, slot == null ? renderSlot : slot);
          var em = String(rec.error || '').toLowerCase();
          if ((!S.models || !S.models.length) && /key|auth|login|credential|401|unauthor|登录/.test(em)) addLoginCard();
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
        if (d.thinkingLevel !== undefined && d.thinkingLevel !== null) S.thinkingLevel = d.thinkingLevel;
        renderThinking();
        if (isVisibleSlot() && !input.value) loadDraft();
        if (d.model && d.model.id && d.model.id !== 'unknown') setModel(d.model);
        renderSlotChips();
        adoptSessionTitle(slot == null ? renderSlot : slot, S.sessionFile);
        if (d.isStreaming) {
          setSendStop(true, slot == null ? renderSlot : slot);
          setStatus('busy', '正在干活…');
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
              pref = S.models.filter(function (m) { return m.provider === S.pendingProvider; })[0] || null;
            }
            if (!pref) {
              var def = '', defP = '';
              try {
                def = localStorage.getItem('pi.defaultModel') || '';
                defP = localStorage.getItem('pi.defaultProvider') || '';
              } catch (e) { }
              if (def) {
                var hit = S.models.filter(function (m) {
                  return m.id === def && (!defP || (m.provider || '') === defP);
                })[0];
                if (hit) pref = hit;
              }
            }
            if (!pref) {
              var last = '', lastP = '';
              try { last = localStorage.getItem('pi.lastModel') || ''; lastP = localStorage.getItem('pi.lastProvider') || ''; } catch (e) { }
              if (last) pref = S.models.filter(function (m) {
                return m.id === last && (!lastP || (m.provider || '') === lastP);
              })[0] || null;
            }
            if (!pref) pref = S.models[0];
            S.pendingProvider = null;
            if (pref) {
              sendCmd('set_model', { provider: pref.provider, modelId: pref.id }, function (r) {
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
        chat.innerHTML = '';
        S.current = null;
        S.toolCards = Object.create(null);
        S.stats = null;
        S.sessionFile = null;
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
        toast('已请求停止');
        break;
    }
  }

  function handleRecord(rec, slot) {
    if (!rec || !rec.type) return;
    if (rec.type === 'response') handleResponse(rec, slot);
    else handleEvent(rec, slot);
  }

  function setModel(m) {
    S.model = m;
    try {
      if (m && m.id) {
        localStorage.setItem('pi.lastModel', m.id);
        localStorage.setItem('pi.lastProvider', m.provider || '');
      }
    } catch (e) { }
    if (!isVisibleSlot()) return;
    var name = (m && (m.name || m.id)) || '未配置模型';
    modelName.textContent = (m && m.provider ? m.provider + ' · ' : '') + name;
    modelBtn.textContent = name;
  }

  var statsLastPaint = 0;
  var statsPaintTimer = 0;
  var usageKeyBySlot = {};
  var todaySaveAt = 0;
  function localDayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  // Daily tokens must be the provider's cumulative usage (input + output +
  // cache read/write), not the context size: ctx usage resets on compaction
  // and misses cached input, which made "今日" look 20x too small.
  function accumulateDailyUsage(slot, key, total) {
    total = Math.max(0, Number(total) || 0);
    var day = localDayKey();
    var rec = null;
    try { rec = JSON.parse(localStorage.getItem('pi.today.v2') || '{}'); } catch (e) { rec = null; }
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
      try { localStorage.setItem('pi.today.v2', JSON.stringify(rec)); } catch (e) {}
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
    var text = '上下文 —';
    if (cu && cu.contextWindow) {
      text = '上下文 ' + fmt(cu.tokens) + ' / ' + fmt(cu.contextWindow) + ' · ' + Math.round(Number(cu.percent) || 0) + '%';
    }
    if (bar) bar.textContent = text;
    if (right) {
      right.textContent = '今日 ' + fmt(dayTotal) + ' · 本次 ' + fmt(sessionCum);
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
      var m = S.models[0];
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
      fontSize: (function () { try { return parseInt(localStorage.getItem('pi.fontSize') || '13', 10); } catch (e) { return 13; } })(),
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
    term.onData(function (data) {
      if (bridge) bridge.send(b64encodeUtf8(data));
    });
    term.attachCustomKeyEventHandler(function (ev) {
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

  function startTerminal(mode) {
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
  function showTerminal(mode) {
    var busySlot = -1;
    for (var bi = 0; bi < SLOT_MAX; bi++) { if (slots[bi].streaming) { busySlot = bi; break; } }
    if (busySlot >= 0) {
      toast('会话 ' + (busySlot + 1) + ' 还在跑，先停止再切到终端');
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
    setStatus('busy', '正在连接 Pi…');
  }

  // ---------------- model sheet / drawer ----------------
  function defaultModelId() {
    try { return localStorage.getItem('pi.defaultModel') || ''; } catch (e) { return ''; }
  }
  function isDefaultModel(m) {
    if (!m || !m.id) return false;
    try {
      if (m.id !== (localStorage.getItem('pi.defaultModel') || '')) return false;
      var p = localStorage.getItem('pi.defaultProvider') || '';
      return !p || p === (m.provider || '');
    } catch (e) { return false; }
  }
  function saveDefaultModel(m) {
    if (!m) return;
    try {
      localStorage.setItem('pi.defaultModel', m.id || '');
      localStorage.setItem('pi.defaultProvider', m.provider || '');
    } catch (e) {}
    try { if (bridge && bridge.setDefaultModel) bridge.setDefaultModel(m.provider || '', m.id || ''); } catch (e) {}
    // Apply it to the running session too, so the star is not a no-op today.
    try {
      sendCmd('set_model', { provider: m.provider, modelId: m.id }, function (r) {
        if (r && r.success) { try { setModel(m); } catch (e) {} toast('已设为默认模型，并切到当前会话'); }
        else toast('默认已保存，但当前会话切换失败：' + ((r && r.error) || '未连接'));
      });
    } catch (e) {
      try { setModel(m); } catch (e2) {}
      toast('已设为默认模型');
    }
    renderModelList();
  }
  function renderModelList() {
    var list = $('modelList');
    list.innerHTML = '';
    if (!S.models.length) {
      var d = document.createElement('div');
      d.className = 'model-empty';
      d.textContent = '还没有可用模型。先打开终端运行 /login，或在终端里配置 API key。';
      list.appendChild(d);
      var b = document.createElement('button');
      b.className = 'drawer-item';
      b.textContent = '登录模型';
      b.addEventListener('click', function () { openLogin('oauth'); });
      list.appendChild(b);
      return;
    }
    S.models.forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'model-row';
      var b = document.createElement('button');
      b.className = 'model-item' + (S.model && S.model.id === m.id ? ' active' : '');
      var ctx = m.contextWindow ? fmtCtxNum(m.contextWindow) + ' ctx' : '';
      var cost = m.cost ? ' · $' + (m.cost.input || 0) + '/' + (m.cost.output || 0) : '';
      b.innerHTML = '<span class="mi-name">' + esc(m.name || m.id) + '</span>' +
        '<span class="mi-meta">' + esc((m.provider || '') + (ctx ? ' · ' + ctx : '') + cost) + '</span>';
      b.addEventListener('click', function () {
        sendCmd('set_model', { provider: m.provider, modelId: m.id }, function (r) {
          if (r.success) { setModel(m); loadThinkingLevels(); closeSheet(); }
          else toast('切换失败：' + (r.error || ''));
        });
      });
      var star = document.createElement('button');
      star.type = 'button';
      var isDef = isDefaultModel(m);
      star.className = 'model-star' + (isDef ? ' on' : '');
      star.textContent = isDef ? '★' : '☆';
      star.title = '设为默认模型';
      star.setAttribute('aria-label', '设为默认模型');
      star.addEventListener('click', function (ev) {
        ev.stopPropagation();
        saveDefaultModel(m);
      });
      row.appendChild(b);
      row.appendChild(star);
      list.appendChild(row);
    });
  }

  // Pi may only advertise ['off']; the picker always offers the same five levels.
  var THINK_CHOICES = ['', 'low', 'high', 'max', 'off'];
  var THINK_LABEL = { '': '默认 (Auto)', low: '低', high: '高', max: '最大', off: '关闭' };
  function thinkingCandidates() {
    return THINK_CHOICES;
  }
  function setThinkingLevel(lv) {
    sendCmd('set_thinking_level', { level: lv }, function (r) {
      if (!r.success) {
        // models often under-report thinking support; keep the user's pick
        S.thinkingLevel = lv;
        renderThinking();
        toast('已强制设为 ' + (THINK_LABEL[lv] || lv));
        return;
      }
      sendCmd('get_state', {}, function (st) {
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
    sendCmd('set_thinking_level', { level: forced }, function (r) {
      if (r && r.success) { S.thinkingLevel = forced; renderThinking(); }
    });
  }
  function renderThinking() {
    if (!isVisibleSlot()) return;
    var levels = thinkingCandidates();
    var reportedLevels = S.thinkingLevels || [];
    var note = $('plusThinkNote');
    if (note) note.textContent = (reportedLevels.length === 1 && reportedLevels[0] === 'off') ? '当前模型只报告了 off' : '';
    [ ['thinkWrap', 'thinkLevels'], ['plusThinkWrap', 'plusThinkLevels'] ].forEach(function (pair) {
      var wrap = $(pair[0]), box = $(pair[1]);
      if (!box) return;
      if (wrap) wrap.classList.remove('hidden');
      box.innerHTML = '';
      levels.forEach(function (lv) {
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
    b.textContent = '思考强度: ' + (THINK_LABEL[lv] || lv);
    b.classList.toggle('off', lv === 'off');
  }
  function loadThinkingLevels() {
    sendCmd('get_available_thinking_levels', {}, function (r) {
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
  function perfTick(t) {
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
    rows.forEach(function (r) {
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
    var lines = [];
    Array.prototype.forEach.call(document.querySelectorAll('#diagBody .diag-row'), function (r) {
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
      bridge.setPiPref('extensions', '0');
    } catch (e) {}
    closeDiagnostics();
    toast('已进入安全模式：扩展、技能、MCP 已关闭');
    restartRpc();
  }

  // ---------------- sheet open/close motion ----------------
  var SHEET_CLOSE_MS = 230;
  function resetSheetEl(el) {
    if (!el) return;
    clearTimeout(el._closeTimer);
    el._closeTimer = 0;
    el.classList.remove('closing');
    el.classList.remove('hidden');
  }
  function showSheetLayer(sheet, scrim) {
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
  function hideSheetLayer(sheet, scrim) {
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
    thinkingCandidates().forEach(function (lv) {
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
    renderModelList();
    loadThinkingLevels();
    showSheetLayer($('modelSheet'), $('sheetScrim'));
  }

  function closeSheet() {
    hideSheetLayer($('modelSheet'), $('sheetScrim'));
  }

  var drawerQuery = '';
  var drawerLimit = 120;
  function drawerWhen(t) {
    var d = new Date(t);
    var now = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 86400000;
    if (t >= startToday) return '今天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (t >= startToday - day) return '昨天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (t >= startToday - 6 * day) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function renderDrawerRecent() {
    var box = $('drawerRecent');
    if (!box) return;
    box.innerHTML = '';
    var arr = [];
    try { if (bridge && bridge.listSessions) arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { arr = []; }
    var q = (drawerQuery || '').trim().toLowerCase();
    if (q) {
      arr = arr.filter(function (it) {
        return String(it.name || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    var totalMatches = arr.length;
    var count = $('drawerCount');
    if (count) {
      var rc = 0;
      for (var ri = 0; ri < visibleSlotCount(); ri++) if (slotBusy(slots[ri])) rc++;
      count.textContent = totalMatches ? ((rc ? rc + ' 在跑 · ' : '') + totalMatches) : '';
    }
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'dw-empty';
      empty.textContent = q ? '没有匹配的对话' : '还没有对话';
      box.appendChild(empty);
      return;
    }
    var now = new Date();
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 86400000;
    var groups = [
      { label: '今天', test: function (t) { return t >= startToday; } },
      { label: '昨天', test: function (t) { return t >= startToday - day && t < startToday; } },
      { label: '本周', test: function (t) { return t >= startToday - 7 * day && t < startToday - day; } },
      { label: '更早', test: function () { return true; } },
    ];
    // A session is "running" when a visible slot is working on it. When a
    // fresh slot has no session file yet, its newest row in that slot dir is
    // the one being written.
    var runningPaths = Object.create(null), fallbackSlot = Object.create(null);
    for (var si = 0; si < visibleSlotCount(); si++) {
      var ssl = slots[si];
      if (!slotBusy(ssl)) continue;
      if (ssl.sessionFile) runningPaths[ssl.sessionFile] = 1;
      else fallbackSlot[si] = 1;
    }
    var usedFallback = Object.create(null);
    var placed = {};
    var pinned = pinnedSessions();
    // Keep pinned sessions visible even when the list is paginated.
    arr.sort(function (a, b) {
      var pa = pinned.indexOf(a.path) >= 0 ? 1 : 0, pb = pinned.indexOf(b.path) >= 0 ? 1 : 0;
      return pb - pa;
    });
    if (arr.length > drawerLimit) arr = arr.slice(0, drawerLimit);
    function makeRow(it) {
      var running = !!runningPaths[it.path];
      if (!running && fallbackSlot[it.slot] && !usedFallback[it.slot]) {
        running = true;
        usedFallback[it.slot] = 1;
      }
      var b = document.createElement('button');
      b.className = 'dw-item' + (it.path === S.sessionFile ? ' on' : '') + (running ? ' running' : '');
      b.type = 'button';
      b.setAttribute('data-path', it.path);
      b.setAttribute('data-slot', String(it.slot || 0));
      var dot = document.createElement('span');
      dot.className = 'dw-item-dot' + (running ? ' spin' : '');
      var txt = document.createElement('span');
      txt.className = 'dw-item-txt';
      var nm = document.createElement('b');
      nm.textContent = sessionDisplayName(it) || '未命名对话';
      var meta = document.createElement('small');
      var kb = Math.max(1, Math.round((it.size || 0) / 1024));
      meta.textContent = (it.slot > 0 ? '并行 ' + (it.slot + 1) + ' · ' : '') + drawerWhen(it.time) + ' · ' + kb + ' KB';
      txt.appendChild(nm); txt.appendChild(meta);
      var chev = document.createElement('span');
      chev.className = 'dw-item-chev';
      chev.textContent = '⋯';
      chev.setAttribute('role', 'button');
      chev.setAttribute('aria-label', '会话操作');
      b.appendChild(dot); b.appendChild(txt); b.appendChild(chev);
      var pressTimer = 0, longFired = false, sx = 0, sy = 0;
      function menu() { if (longFired) return; longFired = true; try { if (navigator.vibrate) navigator.vibrate(8); } catch (e) {} openSessionMenu(it); }
      function startPress(ev) {
        var p = (ev.touches && ev.touches[0]) || ev;
        sx = p.clientX || 0; sy = p.clientY || 0;
        longFired = false;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(menu, 460);
      }
      function movePress(ev) {
        var p = (ev.touches && ev.touches[0]) || ev;
        if (Math.abs((p.clientX || 0) - sx) > 12 || Math.abs((p.clientY || 0) - sy) > 12) clearTimeout(pressTimer);
      }
      function endPress() { clearTimeout(pressTimer); }
      b.addEventListener('pointerdown', startPress);
      b.addEventListener('touchstart', startPress, { passive: true });
      b.addEventListener('pointermove', movePress);
      b.addEventListener('touchmove', movePress, { passive: true });
      ['pointerup', 'pointercancel', 'pointerleave', 'touchend', 'touchcancel'].forEach(function (ev) {
        b.addEventListener(ev, endPress);
      });
      b.addEventListener('contextmenu', function (e) { e.preventDefault(); menu(); });
      chev.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); if (longFired) { longFired = false; return; } longFired = true; openSessionMenu(it); });
      b.addEventListener('click', function (e) {
        if (longFired) { e.preventDefault(); longFired = false; return; }
        closeDrawer();
        switchSession(it.path);
      });
      return b;
    }
    if (pinned.length) {
      var pinnedRows = arr.filter(function (it) { return pinned.indexOf(it.path) >= 0; });
      if (pinnedRows.length) {
        var ph = document.createElement('div');
        ph.className = 'dw-group';
        ph.textContent = '置顶';
        box.appendChild(ph);
        pinnedRows.forEach(function (it) { placed[it.path] = 1; box.appendChild(makeRow(it)); });
      }
    }
    groups.forEach(function (g) {
      var rows = arr.filter(function (it) {
        if (placed[it.path]) return false;
        try { if (!g.test(it.time)) return false; } catch (e) { return false; }
        placed[it.path] = true;
        return true;
      });
      if (!rows.length) return;
      var head = document.createElement('div');
      head.className = 'dw-group';
      head.textContent = g.label;
      box.appendChild(head);
      rows.forEach(function (it) { box.appendChild(makeRow(it)); });
    });
    if (totalMatches > arr.length) {
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'dw-more';
      more.textContent = '显示更多（还有 ' + (totalMatches - arr.length) + ' 条）';
      more.addEventListener('click', function () {
        drawerLimit += 120;
        renderDrawerRecent();
      });
      box.appendChild(more);
    }
  }

  function sessionInUse(path) {
    for (var i = 0; i < visibleSlotCount(); i++) {
      if (slots[i] && slotBusy(slots[i]) && slots[i].sessionFile === path) return i;
    }
    return -1;
  }
  function forgetPinned(path) {
    try {
      var arr = pinnedSessions().filter(function (p) { return p !== path; });
      localStorage.setItem('pi.pinnedSessions', JSON.stringify(arr));
    } catch (e) {}
  }

  function pinnedSessions() {
    var arr = [];
    try { arr = JSON.parse(localStorage.getItem('pi.pinnedSessions') || '[]'); } catch (e) { arr = []; }
    return Array.isArray(arr) ? arr : [];
  }
  function togglePinned(path) {
    var arr = pinnedSessions();
    var i = arr.indexOf(path);
    if (i >= 0) arr.splice(i, 1); else arr.push(path);
    try { localStorage.setItem('pi.pinnedSessions', JSON.stringify(arr)); } catch (e) {}
    return i < 0;
  }
  function openSessionMenu(it) {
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
      piPrompt('会话名称', sessionDisplayName(it) || '').then(function (v) {
        if (v == null) return;
        var r = {};
        try { r = JSON.parse(bridge.renameSession(it.path, v) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '重命名失败'); return; }
        try { syncSlotTitlesFromSessions(true); } catch (e) {}
        renderDrawerRecent();
      });
    });
    sheet.querySelector('[data-a="export"]').addEventListener('click', function () {
      close();
      var r = {};
      try { r = JSON.parse(bridge.shareSession(it.path) || '{}'); } catch (e) {}
      if (!r.ok) toast(r.error || '导出失败');
    });
    sheet.querySelector('[data-a="delete"]').addEventListener('click', function () {
      close();
      piConfirm('删除这个会话？删了就找不回来了。', '删除', true).then(function (ok) {
        if (!ok) return;
        var busySlot = sessionInUse(it.path);
        if (busySlot >= 0) { toast('会话 ' + (busySlot + 1) + ' 还在运行，先停止再删除'); return; }
        var r = {};
        try { r = JSON.parse(bridge.deleteSession(it.path) || '{}'); } catch (e) {}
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
    var runningPaths = Object.create(null), fallbackSlot = Object.create(null);
    for (var si = 0; si < visibleSlotCount(); si++) {
      var ssl = slots[si];
      if (!slotBusy(ssl)) continue;
      if (ssl.sessionFile) runningPaths[ssl.sessionFile] = 1;
      else fallbackSlot[si] = 1;
    }
    var usedFallback = Object.create(null);
    var rc = 0;
    Array.prototype.forEach.call(rows, function (row) {
      var p = row.getAttribute('data-path') || '';
      var s = parseInt(row.getAttribute('data-slot'), 10) || 0;
      var running = !!runningPaths[p];
      if (!running && fallbackSlot[s] && !usedFallback[s]) {
        running = true;
        usedFallback[s] = 1;
      }
      if (running) rc++;
      row.classList.toggle('running', running);
      var dot = row.querySelector('.dw-item-dot');
      if (dot) dot.classList.toggle('spin', running);
    });
    var count = $('drawerCount');
    if (count && rows.length) count.textContent = (rc ? rc + ' 在跑 · ' : '') + rows.length;
  }
  function openDrawer() {
    drawerLimit = 120;
    // The native dock floats above the WebView; retract it in the same frame
    // the drawer starts sliding in (waiting for the observer added ~240ms).
    try { if (bridge && bridge.dockVisibleNow) bridge.dockVisibleNow(false); } catch (e) {}
    // Same source as the top chips: reopen the drawer with the freshest names.
    syncSlotTitlesFromSessions(true);
    renderDrawerRecent();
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


  function setDock(name, animate) {
    var items = document.querySelectorAll('#dock .dock-item');
    var target = null;
    var prevOn = document.querySelector('#dock .dock-item.on');
    var prevName = prevOn ? prevOn.getAttribute('data-dock') : '';
    if (name === 'chat' && prevName && prevName !== 'chat') {
      var chatEl = document.getElementById('chat');
      if (chatEl) {
        chatEl.classList.remove('enter');
        void chatEl.offsetWidth;
        chatEl.classList.add('enter');
        setTimeout(function () { chatEl.classList.remove('enter'); }, 300);
      }
    }
    var order = { chat: 0, projects: 1, bookmarks: 2, settings: 3 };
    if (prevName && prevName !== name && order[prevName] != null && order[name] != null) {
      document.body.style.setProperty('--tab-from', (order[name] > order[prevName] ? 1 : -1) * 22 + 'px');
    }
    Array.prototype.forEach.call(items, function (b) {
      var on = b.getAttribute('data-dock') === name;
      b.classList.toggle('on', on);
      if (on) target = b;
    });
    try { if (bridge && bridge.dockSelected) bridge.dockSelected(order[name] == null ? 0 : order[name]); } catch (e) {}
    var blob = $('dockBlob');
    if (!blob || !target) return;
    var tw = target.offsetWidth;
    var lw = blob.offsetWidth || 87;
    var to = Math.round(target.offsetLeft + (tw - lw) / 2);
    if (!target.offsetWidth) return;
    var prev = parseFloat(blob.getAttribute('data-x'));
    if (animate === false || !isFinite(prev)) {
      blob.style.transition = 'none';
      blob.style.setProperty('--dock-x', to + 'px');
      blob.setAttribute('data-x', String(to));
      void blob.offsetWidth;
      blob.style.transition = '';
      return;
    }
    blob.style.setProperty('--dock-x', to + 'px');
    blob.setAttribute('data-x', String(to));
  }

  var lastDockDragEnd = 0;
  function dockRestX(item) {
    var blob = $('dockBlob');
    if (!blob || !item) return 0;
    return item.offsetLeft + (item.offsetWidth - blob.offsetWidth) / 2;
  }
  function activateDockTab(k) {
    if (k === 'projects') openProjects();
    else if (k === 'bookmarks') openBookmarks();
    else if (k === 'settings') openSettings();
    else {
      closeProjectSheet(true);
      closeBookmarks(true);
      closeSettings(true);
      closeDrawer();
      setDock('chat', true);
    }
  }
  function installDockDrag() {
    var inner = document.querySelector('#dock .dock-inner');
    if (!inner || !window.PointerEvent) return;
    var drag = null;
    inner.addEventListener('pointerdown', function (e) {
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
    inner.addEventListener('pointermove', function (e) {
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
    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag;
      drag = null;
      var blob = $('dockBlob');
      if (!blob) return;
      blob.classList.remove('dragging');
      try { inner.releasePointerCapture(e.pointerId); } catch (err) {}
      if (!d.moved) return;
      lastDockDragEnd = Date.now();
      var items = document.querySelectorAll('#dock .dock-item');
      var lensCenter = (parseFloat(blob.getAttribute('data-x')) || 0) + blob.offsetWidth / 2;
      var best = null, bestDist = Infinity;
      Array.prototype.forEach.call(items, function (b) {
        var dist = Math.abs(b.offsetLeft + b.offsetWidth / 2 - lensCenter);
        if (dist < bestDist) { bestDist = dist; best = b; }
      });
      if (best) activateDockTab(best.getAttribute('data-dock'));
    }
    inner.addEventListener('pointerup', end);
    inner.addEventListener('pointercancel', end);
  }

  // ---------------- sessions ----------------
  var THEME_KEY = 'pi.theme';
  function applyAccessChip() {
    var b = $('accessChip');
    if (!b) return;
    var on = true, deny = false;
    try { if (bridge && bridge.getApproveTools) on = !!bridge.getApproveTools(); } catch (e) {}
    try { if (bridge && bridge.getPermissionDeny) deny = !!bridge.getPermissionDeny(); } catch (e) {}
    b.textContent = deny ? '工具确认 拒绝' : ('工具确认 ' + (on ? '开' : '关'));
    b.classList.toggle('off', !on && !deny);
    var at = $('approveTools');
    if (at) { at.classList.toggle('on', on && !deny); at.textContent = deny ? '拒绝' : (on ? '开' : '关'); }
  }

  function resolveThemeLight(mode) {
    if (mode === 'system') {
      try { return !window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return true; }
    }
    return mode !== false && mode !== 'dark';
  }
  function applyTheme(mode) {
    var stored = mode === true ? 'light' : (mode === false ? 'dark' : (mode || 'system'));
    if (stored !== 'system' && stored !== 'light' && stored !== 'dark') stored = 'system';
    var light = resolveThemeLight(stored);
    document.body.classList.toggle('light', light);
    document.body.classList.toggle('dark', !light);
    try { localStorage.setItem(THEME_KEY, stored); } catch (e) {}
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(light); } catch (e) {}
    try { if (bridge && bridge.dockTheme) bridge.dockTheme(!light); } catch (e) {}
    try { document.documentElement.classList.toggle('m-theme-dark', !light); } catch (e) {}
    // The Miuix settings bundle also toggles html classes; paint the canvas
    // with an inline colour so no watcher can leave it on the wrong theme.
    try { document.documentElement.style.backgroundColor = light ? '#f2f3f5' : '#111214'; } catch (e) {}
    scheduleComposerRect();
    try {
      if (window.miuixSettings && window.miuixSettings.isOpen && window.miuixSettings.isOpen()) {
        // let the Vue settings page reflect system theme changes
        if (window.miuixSettings.refreshTheme) window.miuixSettings.refreshTheme();
      }
    } catch (e) {}
    try { refreshThemePills(); } catch (e) {}
  }
  function syncPageBg() {
    try {
      var bg = getComputedStyle(document.body).getPropertyValue('--bg').trim();
      if (bg && bridge && bridge.pageBg) bridge.pageBg(bg);
    } catch (e) {}
  }
  function composerCovered() {
    try {
      if (nativeModalOpen()) return true;
      var st = $('miuixSettingsRoot');
      if (st && !st.classList.contains('hidden')) return true;
      var pages = document.querySelectorAll('.page');
      for (var i = 0; i < pages.length; i++) {
        if (!pages[i].classList.contains('hidden')) return true;
      }
    } catch (e) {}
    return false;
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
  function watchComposerRect() {
    try {
      window.addEventListener('resize', scheduleComposerRect);
      window.addEventListener('orientationchange', function () { setTimeout(scheduleComposerRect, 240); });
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleComposerRect);
      }
      if (window.ResizeObserver) {
        var ro = new ResizeObserver(scheduleComposerRect);
        var c = $('composer');
        if (c) ro.observe(c);
      }
      var inp = $('input');
      if (inp) inp.addEventListener('input', scheduleComposerRect);
    } catch (e) {}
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
  var ACCENT_KEY = 'pi.accent';
  function currentAccent() {
    try { return localStorage.getItem(ACCENT_KEY) || '#0071e3'; } catch (e) { return '#0071e3'; }
  }
  function accentInk(color) {
    var hex = String(color || '').replace(/^#/, '');
    if (/^[0-9a-f]{8}$/i.test(hex)) hex = hex.slice(0, 6);
    var m = /^([0-9a-f]{6})$/i.exec(hex);
    if (!m) return '#ffffff';
    var n = parseInt(m[1], 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function chan(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    var lum = 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
    // White and black have equal contrast around luminance 0.18; switch to
    // dark ink earlier so pale/pastel accents stay readable on buttons.
    return lum > 0.179 ? '#101215' : '#ffffff';
  }
  function applyAccent(color) {
    color = String(color || '').trim() || '#0071e3';
    // 支持 #RRGGBBAA：ink 只看前 6 位，--accent 保留完整 8 位
    var am = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
    if (am) color = '#' + am[1] + (am[2] || '');
    var ink = accentInk(color);
    document.body.style.setProperty('--accent', color);
    document.body.style.setProperty('--on-accent', ink);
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
    var out = [];
    function path(fn, n) {
      var d = '';
      for (var i = 0; i <= n; i++) {
        var p = fn(i / n);
        d += (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2);
      }
      return d + 'Z';
    }
    // 大玫瑰线：右上角，玻璃边缘会把它弯出弧
    var cx = w * 0.82, cy = h * 0.26, R = Math.min(w, h) * 0.38;
    out.push('<path class="art-a" d="' + path(function (u) {
      var t = u * Math.PI * 2;
      var r = R * (0.34 + 0.10 * Math.sin(7 * t));
      return [cx + Math.cos(t) * r, cy + Math.sin(t) * r];
    }, 420) + '"/>');
    // 同心细线，增加可被折射的细节
    for (var k = 1; k <= 3; k++) {
      out.push('<path class="art-b" d="' + path(function (u) {
        var t = u * Math.PI * 2;
        var rr = R * (0.24 + k * 0.09 + 0.05 * Math.sin(5 * t + k));
        return [cx + Math.cos(t) * rr, cy + Math.sin(t) * rr];
      }, 320) + '"/>');
    }
    // 左下的 Lissajous 曲线
    var lx = w * 0.08, ly = h * 0.78, LR = Math.min(w, h) * 0.30;
    out.push('<path class="art-a" d="' + path(function (u) {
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
  function lgSurface(profile, x) {
    if (profile === 'flat') return x;
    if (profile === 'concave') return 1 - Math.pow(1 - Math.pow(1 - x, 4), 1 / 4);
    if (profile === 'pill') return Math.sin(x * Math.PI / 2);
    return Math.pow(1 - Math.pow(1 - x, 4), 1 / 4);
  }
  function lgDisplacement1D(gt, bw, profile, ri, samples) {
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
  function lgMakeCanvas(w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  function lgMaps(w, h, radius, bezel, thickness, ri, angle, rim, profile) {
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
  function lgClear(el) {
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
  function lgApply(el, opts) {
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
    LG_TARGETS.forEach(function (t) {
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

  var GLASS_KEY = 'pi.glass';
  var GLASS_PCT_KEY = 'pi.glassPct';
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
  function glassBase(preset) {
    if (preset === 'clear') return 14;
    if (preset === 'vivid') return 46;
    if (preset === 'off') return 0;
    return 28;
  }
  function glassSat(preset) {
    if (preset === 'clear') return 1.45;
    if (preset === 'vivid') return 2.2;
    if (preset === 'off') return 1;
    return 1.85;
  }
  function applyGlass(preset, pct) {
    preset = (preset === 'soft' || preset === 'clear' || preset === 'vivid' || preset === 'off') ? preset : 'soft';
    pct = parseInt(pct, 10);
    if (!(pct >= 0 && pct <= 200)) pct = 100;
    document.body.setAttribute('data-glass', preset);
    document.body.style.setProperty('--g-blur', Math.round(glassBase(preset) * pct / 100) + 'px');
    document.body.style.setProperty('--g-sat', String(glassSat(preset)));
    try { localStorage.setItem(GLASS_KEY, preset); localStorage.setItem(GLASS_PCT_KEY, String(pct)); } catch (e) {}
  }
  var BLUR_KEY = 'pi.blur';
  var FLOAT_DOCK_KEY = 'pi.floatDock';
  var LIQUID_KEY = 'pi.liquid';
  var PREDICTIVE_KEY = 'pi.predictiveBack';
  var EDGE_SWIPE_KEY = 'pi.edgeSwipe';
  var UI_SCALE_KEY = 'pi.uiScale';
  function prefBool(key, def) {
    try { var v = localStorage.getItem(key); return v == null ? def : v === '1'; } catch (e) { return def; }
  }
  function setPrefBool(key, on) { try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) {} }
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
  function applyBlur(on) {
    on = on !== false;
    document.body.classList.toggle('no-blur', !on);
    setPrefBool(BLUR_KEY, on);
    try { if (bridge && bridge.dockBlur) bridge.dockBlur(on); } catch (e) {}
    lgSchedule();
  }
  function applyFloatDock(on) {
    on = on !== false;
    document.body.classList.toggle('dock-flat', !on);
    setPrefBool(FLOAT_DOCK_KEY, on);
    try { if (bridge && bridge.dockFloat) bridge.dockFloat(on); } catch (e) {}
    requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyLiquidGlass(on) {
    on = on !== false;
    document.body.classList.toggle('no-liquid', !on);
    setPrefBool(LIQUID_KEY, on);
    try { if (bridge && bridge.dockGlass) bridge.dockGlass(on); } catch (e) {}
    requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyPredictiveBack(on) {
    on = on !== false;
    setPrefBool(PREDICTIVE_KEY, on);
    try { if (bridge && bridge.setPredictiveBack) bridge.setPredictiveBack(on); } catch (e) {}
  }
  function applySwipeGesture(on) { setPrefBool(EDGE_SWIPE_KEY, on !== false); }
  function applyUiScale(n, silent) {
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
    usageSheet: 'usageScrim', projectSheet: 'projectScrim', sessionSheet: 'sheetScrim',
    modelSheet: 'sheetScrim', drawer: 'scrim'
  };
  var BACK_LAYERS = ['dlgBox', 'extuiSheet', 'configSheet', 'loginSheet', 'miuixSettingsRoot',
    'settingsSheet', 'plusSheet', 'searchSheet', 'librarySheet', 'extSheet', 'diagSheet',
    'thinkSheet', 'lineageSheet', 'forkSheet', 'schedSheet', 'bookmarkSheet', 'usageSheet',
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
    function reset(el, sc) {
      if (!el) return;
      el.style.transform = '';
      el.style.transition = '';
      if (sc) { sc.style.opacity = ''; sc.style.transition = ''; }
    }
    document.addEventListener('touchstart', function (e) {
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

    document.addEventListener('touchmove', function (e) {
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
  function isFullScreenLayer(el) {
    if (!el) return false;
    var id = el.id;
    return id === 'miuixSettingsRoot' || id === 'settingsSheet' || id === 'filesPage' || id === 'welcome';
  }

  var SEND_MODE_KEY = 'pi.sendMode';
  function currentSendMode() {
    var v = null;
    try { v = localStorage.getItem(SEND_MODE_KEY); } catch (e) {}
    return v === 'followUp' ? 'followUp' : 'steer';
  }
  function applySendMode(mode) {
    mode = mode === 'followUp' ? 'followUp' : 'steer';
    try { localStorage.setItem(SEND_MODE_KEY, mode); } catch (e) {}
  }
  var COMPACT_KEY = 'pi.compact';
  function applyCompact(on) {
    document.body.classList.toggle('compact', !!on);
    try { localStorage.setItem(COMPACT_KEY, on ? '1' : '0'); } catch (e) {}
    setSwitch($('compactMode'), !!on);
  }
  var MOTION_KEY = 'pi.motion';
  var ENTER_NEWLINE_KEY = 'pi.enterNewline';
  function currentMotion() {
    var v = null;
    try { v = localStorage.getItem(MOTION_KEY); } catch (e) {}
    return v === 'on' || v === 'off' ? v : 'system';
  }
  function systemReduced() {
    try { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function applyMotion(mode) {
    mode = mode === 'on' || mode === 'off' ? mode : 'system';
    try { localStorage.setItem(MOTION_KEY, mode); } catch (e) {}
    var off = mode === 'off' || (mode === 'system' && systemReduced());
    document.body.classList.toggle('no-motion', off);
    [['motionAuto', 'system'], ['motionOn', 'on'], ['motionOff', 'off']].forEach(function (p) {
      var b = $(p[0]);
      if (b) b.classList.toggle('on', mode === p[1]);
    });
    if (off) { try { curveStop(); } catch (e) {} }
  }
  function enterSends() {
    try { return localStorage.getItem(ENTER_NEWLINE_KEY) !== '1'; } catch (e) { return true; }
  }
  function applyEnterMode(newline) {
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
    Object.keys(map).forEach(function (id) {
      var b = $(id);
      if (b) b.classList.toggle('on', Math.abs(n - map[id]) < 6);
    });
  }
  function setSwitch(btn, on) {
    if (!btn) return;
    btn.classList.toggle('on', !!on);
    btn.textContent = on ? '开' : '关';
  }
  function switchOn(btn) { return !!(btn && btn.classList.contains('on')); }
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
    [['themeLight', 'light'], ['themeDark', 'dark'], ['themeAuto', 'system']].forEach(function (p) {
      var b = $(p[0]);
      if (b) b.classList.toggle('on', mode === p[1]);
    });
  }

  var CHAT_FONT_KEY = 'pi.chatFont';
  function currentChatFont() {
    var n = 15;
    try { n = parseInt(localStorage.getItem(CHAT_FONT_KEY) || '15', 10); } catch (e) { n = 15; }
    if (!(n >= 12 && n <= 22)) n = 15;
    return n;
  }
  function applyChatFont(n) {
    n = Math.max(12, Math.min(22, n));
    document.body.style.setProperty('--chat-font', n + 'px');
    try { localStorage.setItem(CHAT_FONT_KEY, String(n)); } catch (e) {}
    var el = $('setFont'); if (el) el.textContent = String(n);
  }
  function statsNotice() {
    var s = S.stats || {};
    var cu = s.contextUsage || {};
    var lines = [];
    if (cu.contextWindow) lines.push('上下文 ' + Math.round(Number(cu.tokens) || 0) + ' / ' + cu.contextWindow + '（' + Math.round(Number(cu.percent) || 0) + '%）');
    if (s.tokens) lines.push('本会话 tokens：输入 ' + (s.tokens.input || 0) + ' · 输出 ' + (s.tokens.output || 0));
    if (s.cost != null) lines.push('花费：$' + Number(s.cost || 0).toFixed(4));
    addNotice(lines.length ? lines.join('\n') : '暂时还没有统计数据，先发一条消息。');
  }
  var SCHED_KEY = 'pi.schedules';
  function getSchedules() {
    try { return JSON.parse(localStorage.getItem(SCHED_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function saveSchedules(a) {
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
    arr.forEach(function (s) {
      var row = document.createElement('div');
      row.className = 'sched-row';
      var time = document.createElement('span'); time.className = 'sched-row-time'; time.textContent = s.time || '--:--';
      var text = document.createElement('span'); text.className = 'sched-row-text'; text.textContent = s.prompt || '';
      var del = document.createElement('button'); del.className = 'set-btn'; del.textContent = '删除';
      del.addEventListener('click', function () {
        saveSchedules(getSchedules().filter(function (x) { return x.id !== s.id; }));
        renderSchedules();
      });
      row.appendChild(time); row.appendChild(text); row.appendChild(del);
      box.appendChild(row);
    });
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
    arr.push({ id: String(Date.now()), time: time, prompt: prompt, last: '' });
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
    arr.forEach(function (s) {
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

  var SEARCH_MAX_ROWS = 60;
  var SEARCH_RECENT_KEY = 'pi.searchRecent';
  var searchTimer = null;
  var searchSessionsCache = [];
  var searchFilesCache = [];

  function getSearchRecent() {
    try {
      var arr = JSON.parse(localStorage.getItem(SEARCH_RECENT_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (s) { return typeof s === 'string' && s; }).slice(0, 5);
    } catch (e) { return []; }
  }
  function rememberSearch(q) {
    q = String(q || '').trim();
    if (!q) return;
    var arr = getSearchRecent().filter(function (s) { return s.toLowerCase() !== q.toLowerCase(); });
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
        var s = JSON.parse(bridge.listSessions() || '[]');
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
  function cleanSearchSnippet(raw, q) {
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
  function makeSearchRow(item) {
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
  function appendSearchGroup(box, label, items, limit) {
    if (!items || !items.length || limit <= 0) return 0;
    var group = document.createElement('div'); group.className = 'search-group';
    var head = document.createElement('div'); head.className = 'search-group-head'; head.textContent = label;
    group.appendChild(head);
    var n = Math.min(items.length, limit);
    for (var i = 0; i < n; i++) group.appendChild(makeSearchRow(items[i]));
    box.appendChild(group);
    return n;
  }
  function renderSearchHomeState(box) {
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
    recent.forEach(function (r) {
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
  function renderSearchNoResults(box, q) {
    var empty = document.createElement('div'); empty.className = 'search-empty';
    var ico = document.createElement('span'); ico.className = 'search-empty-ico'; ico.innerHTML = icon('search');
    var title = document.createElement('div'); title.className = 'search-empty-title'; title.textContent = '没有找到“' + q + '”';
    var sub = document.createElement('div'); sub.className = 'search-empty-sub';
    sub.textContent = q.length < 2 ? '消息全文搜索至少需要两个字，换个关键词试试' : '换个关键词试试，支持会话、消息和文件';
    empty.appendChild(ico); empty.appendChild(title); empty.appendChild(sub);
    box.appendChild(empty);
  }
  function renderSearchResults(q) {
    q = String(q || '').trim();
    var box = $('searchResults');
    if (!box) return;
    box.innerHTML = '';
    if (!q) { renderSearchHomeState(box); return; }
    var ql = q.toLowerCase();
    var sessions = searchSessionsCache.filter(function (it) {
      return it && String(it.name || '').toLowerCase().indexOf(ql) >= 0;
    });
    var files = searchFilesCache.filter(function (f) {
      return f && String(f.name || '').toLowerCase().indexOf(ql) >= 0;
    });
    var nameByPath = Object.create(null);
    searchSessionsCache.forEach(function (it) {
      if (it && it.path) nameByPath[it.path] = it.name || '';
    });
    var hits = [];
    if (q.length >= 2 && bridge && bridge.searchSessions) {
      try {
        var raw = JSON.parse(bridge.searchSessions(q) || '[]');
        if (Array.isArray(raw)) hits = raw;
      } catch (e) { hits = []; }
    }
    var sessionItems = sessions.map(function (it) {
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
    var messageItems = hits.map(function (r) {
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
    }).filter(function (x) { return !!x; });
    var fileItems = files.map(function (f) {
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
    var used = 0;
    used += appendSearchGroup(box, '会话', sessionItems, Math.min(12, SEARCH_MAX_ROWS - used));
    used += appendSearchGroup(box, '消息', messageItems, Math.min(30, SEARCH_MAX_ROWS - used));
    used += appendSearchGroup(box, '文件', fileItems, Math.min(18, SEARCH_MAX_ROWS - used));
  }
  function openLibrary() {
    closeDrawer();
    var box = $('libraryList');
    box.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listRecentFiles() || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var e = document.createElement('div'); e.className = 'ext-empty'; e.textContent = '工作区里还没有文件'; box.appendChild(e);
    } else arr.forEach(function (f) {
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
  function installSkillTemplate(s) {
    var content = '---\nname: ' + s.id + '\ndescription: ' + s.desc + '\n---\n\n' + s.body + '\n';
    var r = {};
    try { r = JSON.parse(bridge.writePiSkill(s.id, content) || '{}'); } catch (e) {}
    if (!r.ok) { toast(r.error || '安装失败'); return; }
    toast('已安装技能「' + s.name + '」，重启 Pi 后生效');
    restartRpc();
  }

  function openExtensions() {
    closeDrawer();
    var box = $('extBody');
    box.innerHTML = '';
    var d = {};
    try { d = JSON.parse(bridge.listPiExtensions() || '{}'); } catch (e) { d = {}; }
    var presetTitle = document.createElement('div');
    presetTitle.className = 'ext-sec'; presetTitle.textContent = '内置技能';
    box.appendChild(presetTitle);
    SKILL_TEMPLATES.forEach(function (s) {
      var b = document.createElement('button');
      b.className = 'ext-preset';
      b.textContent = s.name + ' · ' + s.desc;
      b.addEventListener('click', function () { installSkillTemplate(s); });
      box.appendChild(b);
    });
    var sec = function (title, arr, empty) {
      var h = document.createElement('div'); h.className = 'ext-sec'; h.textContent = title;
      box.appendChild(h);
      if (!arr || !arr.length) {
        var t = document.createElement('div'); t.className = 'ext-empty'; t.textContent = empty; box.appendChild(t);
      } else arr.forEach(function (x) {
        var row = document.createElement('div'); row.className = 'ext-item'; row.textContent = String(x); box.appendChild(row);
      });
    };
    sec('MCP 服务器', d.mcp, '还没有配置 MCP');
    var mcpNote = document.createElement('div');
    mcpNote.className = 'ext-empty';
    mcpNote.textContent = '单个 MCP 服务器启动失败不会阻塞其他工具；保存 mcp.json 前会校验 JSON 格式。';
    box.appendChild(mcpNote);
    sec('已安装的包', d.packages, '还没有通过 npm 安装 Pi 包');
    sec('扩展', d.extensions, '~/.pi/agent/extensions 里没有扩展');
    sec('技能', d.skills, '~/.pi/agent/skills 里没有技能');
    var ph = document.createElement('div'); ph.className = 'ext-sec'; ph.textContent = '常用指令';
    box.appendChild(ph);
    if (!d.prompts || !d.prompts.length) {
      var pe = document.createElement('div'); pe.className = 'ext-empty'; pe.textContent = '~/.pi/agent/prompts 里没有指令'; box.appendChild(pe);
    } else d.prompts.forEach(function (name) {
      var pb = document.createElement('button'); pb.className = 'ext-preset'; pb.textContent = '/' + String(name).replace(/\.md$/i, '');
      pb.addEventListener('click', function () {
        closeExtensions();
        input.value = '/' + String(name).replace(/\.md$/i, '') + ' ';
        input.focus();
        autoGrow();
        updateSendBtn();
      });
      box.appendChild(pb);
    });
    showSheetLayer($('extSheet'), $('extScrim'));
  }
  function closeExtensions() {
    hideSheetLayer($('extSheet'), $('extScrim'));
  }

  function openLineage() {
    closeDrawer();
    var box = $('lineageList');
    box.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { arr = []; }
    var total = arr.length;
    if (!total) {
      var e = document.createElement('div');
      e.className = 'lineage-empty';
      e.innerHTML = '<b>还没有足迹</b><span>发一条消息、完成一次对话后，这里会按天排好，点一下就能接着聊。</span>';
      box.appendChild(e);
    } else {
      var groups = [];
      var byKey = {};
      arr.forEach(function (it) {
        var dt = new Date(it.time || 0);
        var key = dt.getFullYear() + '-' + dt.getMonth() + '-' + dt.getDate();
        if (!byKey[key]) { byKey[key] = { key: key, dt: dt, items: [] }; groups.push(byKey[key]); }
        byKey[key].items.push(it);
      });
      var summary = document.createElement('div');
      summary.className = 'lineage-summary';
      summary.innerHTML = '<span>' + total + ' 段对话</span><span>' + groups.length + ' 天</span><span>点一条继续</span>';
      box.appendChild(summary);
      groups.forEach(function (g) {
        var h = document.createElement('div');
        h.className = 'lineage-day';
        var label = dayLabel(g.dt);
        var week = ['周日','周一','周二','周三','周四','周五','周六'][g.dt.getDay()];
        h.innerHTML = '<b>' + label + '</b><span>' + week + ' · ' + (g.dt.getMonth() + 1) + '月' + g.dt.getDate() + '日</span><span class="lineage-count">' + g.items.length + '</span>';
        box.appendChild(h);
        g.items.forEach(function (it) {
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
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  function dayLabel(dt) {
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
    sendCmd('get_fork_messages', {}, function (r) {
      list.innerHTML = '';
      var msgs = (r.success && r.data && r.data.messages) || [];
      if (!msgs.length) {
        list.innerHTML = '<div class="fork-empty">还没有可编辑的用户消息。先发一条试试。</div>';
        return;
      }
      msgs.slice().reverse().forEach(function (m) {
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
  function chooseFork(m) {
    closeFork();
    sendCmd('fork', { entryId: m.entryId }, function (r) {
      if (!r.success) { toast(r.error || '分叉失败'); return; }
      if (r.data && r.data.cancelled) { toast('分叉被取消'); return; }
      var text = (r.data && r.data.text) || m.text || '';
      S.streaming = false;
      S.current = null;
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

  function closeUsage() {
    hideSheetLayer($('usageSheet'), $('usageScrim'));
  }
  function renderUsage(d) {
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
    [['输入', fmtK(input)], ['输出', fmtK(output)], ['缓存读', fmtK(cacheRead)], ['缓存写', fmtK(cacheWrite)], ['缓存命中', cacheHit + '%']].forEach(function (pair) {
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
    [['输入', input, 'bar-in'], ['输出', output, 'bar-out'], ['缓存读', cacheRead, 'bar-cache'], ['缓存写', cacheWrite, 'bar-write']].forEach(function (row, idx) {
      var wrap = document.createElement('div');
      wrap.className = 'usage-bar-row';
      var head = document.createElement('div'); head.className = 'usage-bar-head';
      var name = document.createElement('span'); name.textContent = row[0];
      var num = document.createElement('span'); num.textContent = fmtK(row[1]);
      head.appendChild(name); head.appendChild(num);
      var track = document.createElement('div'); track.className = 'usage-bar-track';
      var fill = document.createElement('i'); fill.className = 'usage-bar-fill ' + row[2];
      var pct = total > 0 ? Math.max(2, row[1] / total * 100) / 100 : 0;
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
  function fmtTokensCN(n) {
    n = Number(n) || 0;
    if (n >= 100000000) {
      var yi = n / 100000000;
      return (yi >= 10 ? yi.toFixed(0) : yi.toFixed(2).replace(/\.?0+$/, '')) + '亿';
    }
    if (n >= 10000) {
      var wan = n / 10000;
      return (wan >= 100 ? wan.toFixed(0) : wan.toFixed(1).replace(/\.0$/, '')) + '万';
    }
    return String(Math.round(n));
  }
  function fmtK(n) { return fmtTokensCN(n); }

  function exportUsageCsv() {
    var h = S.usageHistory;
    if (!h || !h.ok) { toast('还没有可导出的用量数据'); return; }
    var lines = ['日期,输入,输出,缓存读,缓存写,合计'];
    (h.daily || []).forEach(function (x) {
      lines.push([x.day, x.input || 0, x.output || 0, x.cacheRead || 0, x.cacheWrite || 0, x.tokens || 0].join(','));
    });
    lines.push('');
    lines.push('模型,输入,输出,缓存读,缓存写,合计');
    (h.byModel || []).forEach(function (x) {
      var total = (Number(x.input) || 0) + (Number(x.output) || 0) + (Number(x.cacheRead) || 0) + (Number(x.cacheWrite) || 0);
      lines.push([String(x.key || '').replace(/,/g, ' '), x.input || 0, x.output || 0, x.cacheRead || 0, x.cacheWrite || 0, total].join(','));
    });
    var csv = '\ufeff' + lines.join('\n');
    try {
      if (bridge && bridge.shareText) bridge.shareText(csv);
      else copyText(csv);
      toast('用量 CSV 已交给分享面板');
    } catch (e) { toast('导出失败：' + (e.message || e)); }
  }

  function loadUsageHistory() {
    if (!bridge || !bridge.usageHistory) return;
    var host = $('usageHistoryCard');
    if (host) host.textContent = '正在统计历史用量…';
    setTimeout(function () {
      var d = null;
      try { d = JSON.parse(bridge.usageHistory(14) || '{}'); } catch (e) { d = null; }
      S.usageHistory = d;
      paintUsageHistory();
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
    (h.daily || []).forEach(function (x) { max = Math.max(max, Number(x.tokens) || 0); });
    (h.daily || []).forEach(function (x) {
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
      models.forEach(function (m) { mmax = Math.max(mmax, Number(m.tokens) || 0); });
      models.slice(0, 6).forEach(function (m) {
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
      tops.slice(0, 5).forEach(function (s, i) {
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

  function loadUsage() {
    sendCmd('get_session_stats', {}, function (r) {
      if (r.success) renderUsage(r.data || {});
      else toast('读取统计失败：' + (r.error || ''));
    });
  }
  function openUsage() {
    closeDrawer();
    renderUsage({});
    showSheetLayer($('usageSheet'), $('usageScrim'));
    loadUsage();
    loadUsageHistory();
  }
  function jumpToBookmark(text) {
    var needle = String(text || '').trim().slice(0, 80);
    if (!needle) return;
    var msgs = Array.prototype.slice.call(document.querySelectorAll('.msg'));
    var hit = msgs.filter(function (el) { return (el.textContent || '').indexOf(needle) >= 0; })[0];
    if (!hit) { toast('在当前会话里找不到这条消息'); return; }
    try { hit.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { hit.scrollIntoView(); }
    hit.classList.add('flash');
    setTimeout(function () { hit.classList.remove('flash'); }, 1600);
  }

  function closeBookmarks(keepDock) {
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
    arr.slice().reverse().forEach(function (b) {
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
        var r = {};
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
  function openConfigEditor(name, title, hint) {
    CONFIG_NAME = name || 'mcp.json';
    $('configTitle').textContent = title || 'Pi 配置';
    $('configHint').textContent = hint || '';
    var d = {};
    try { d = JSON.parse(bridge.readPiConfig(CONFIG_NAME) || '{}'); } catch (e) { d = {}; }
    if (!d.ok) { toast(d.error || '读取失败'); return; }
    $('configText').value = d.content || '';
    closePlus();
    showSheetLayer($('configSheet'), $('configScrim'));
  }
  function closeConfigEditor() {
    hideSheetLayer($('configSheet'), $('configScrim'));
  }
  function saveConfigEditor() {
    var body = $('configText').value;
    if (/\.json$/i.test(CONFIG_NAME)) {
      try { JSON.parse(body); } catch (e) {
        toast('JSON 格式错误：' + e.message);
        return;
      }
    }
    var r = {};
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
    var arr = [];
    try { arr = JSON.parse(bridge.listProjects() || '[]'); } catch (e) { arr = []; }
    var curPath = '';
    try { curPath = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) {}
    var current = arr.filter(function (p) { return p.current; })[0] || arr[0] || null;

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
      arr.forEach(function (p) {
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
          var r = {};
          try { r = JSON.parse(bridge.selectProject(p.path || '') || '{}'); } catch (e) {}
          if (!r.ok) { toast(r.error || '切换失败'); return; }
          closeProjectSheet();
          toast('已切换到 ' + (p.name || '工作区根目录'));
          try { $('workspacePath').textContent = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e2) {}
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
      piPrompt('项目名称', '').then(function (v) {
        if (v == null) return;
        v = (v || '').trim();
        if (!v) { toast('名称不能为空'); return; }
        if (/[/\\]/.test(v) || v === '.' || v === '..' || v.charAt(0) === '.') { toast('名称不能包含斜杠，也不能以点开头'); return; }
        var r = {};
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
    document.body.classList.add('tab-projects');
    // Projects is a dock tab page: no scrim, but clear any pending close.
    resetSheetEl($('projectScrim'));
    if ($('projectScrim')) $('projectScrim').classList.add('hidden');
    showSheetLayer($('projectSheet'), null);
    setDock('projects', true);
  }
  function closeProjectSheet(keepDock) {
    hideSheetLayer($('projectSheet'), $('projectScrim'));
    document.body.classList.remove('tab-projects');
    if (!keepDock) setDock('chat');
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
  function richTextMarkdown(root) {
    // Keep fenced code blocks instead of flattening them to textContent.
    var clone = root.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('pre'), function (pre) {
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
    var out = [];
    Array.prototype.forEach.call(host.querySelectorAll('.msg'), function (m) {
      if (m.classList.contains('user')) {
        var t = m.querySelector('.bubble-text');
        var s = t ? String(t.textContent || '').trim() : '';
        var imgs = m.querySelectorAll('.bubble-img').length;
        if (imgs) s += (s ? '\n\n' : '') + '[附件图片 × ' + imgs + ']';
        if (s) out.push('## 我\n\n' + s);
      } else if (m.classList.contains('bot')) {
        var parts = [];
        Array.prototype.forEach.call(m.querySelectorAll('.body > .text'), function (x) {
          var s = richTextMarkdown(x);
          if (s) parts.push(s);
        });
        if (parts.length) {
          var sect = '## Pi\n\n' + parts.join('\n\n');
          if (m._artifacts && m._artifacts.length) {
            sect += '\n\n产出文件：\n' + m._artifacts.map(function (p) { return '- `' + p + '`'; }).join('\n');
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
var slashCache = { at: 0, prompts: [] };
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
      { cmd: '/help', desc: '帮助与手势', run: function () { openHelp(); } }
    ];
    if (Date.now() - slashCache.at > 30000 && bridge && bridge.listPiExtensions) {
      slashCache.at = Date.now();
      try {
        var d = JSON.parse(bridge.listPiExtensions() || '{}');
        slashCache.prompts = Array.isArray(d.prompts) ? d.prompts : [];
      } catch (e) { slashCache.prompts = []; }
    }
    slashCache.prompts.forEach(function (name) {
      var cmd = '/' + String(name).replace(/\.md$/i, '');
      items.push({ cmd: cmd, desc: '提示词模板' });
    });
    return items;
  }
  function hideSlashMenu() {
    var box = $('slashMenu');
    if (box) box.classList.add('hidden');
  }
  function chooseSlash(item, box) {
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
    var arr = slashItems().filter(function (x) {
      return x.cmd.toLowerCase().indexOf(q) === 0;
    }).slice(0, 12);
    if (!arr.length) { box.classList.add('hidden'); return; }
    box.innerHTML = '';
    arr.forEach(function (it) {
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
  function renderQueuedPrompts() {
    var box = $('queuePanel');
    if (!box) return;
    var q = (slots[activeSlot] && slots[activeSlot].queuedPrompts) || [];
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
    q.forEach(function (item, idx) {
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

  function sendQueuedNow(idx) {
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
    var extra = { message: item.text || '请看这些图片', images: item.images || [] };
    if (S.streaming) extra.streamingBehavior = 'steer';
    S.promptWasStreaming = !!S.streaming;
    if (S.streaming && slots[activeSlot]) slots[activeSlot].promptWasStreaming = true;
    sendCmd('prompt', extra, function (r) {
      if (r && !r.success) {
        q.unshift(item);
        renderQueuedPrompts();
        updateQueueHint();
        setStatus('err', '立即发送失败');
        addNotice('立即发送失败：' + (r.error || '未连接'));
      }
    });
    setStatus('busy', S.streaming ? '已插入当前轮' : '正在发送…');
    toast(S.streaming ? '已立即插入当前轮' : '已立即发送');
  }

  function updateQueueHint() {
    var b = $('queueMode');
    if (!b) return;
    // Only the visible slot's state describes what Enter will do; a busy
    // background slot must not make the foreground composer say "insert".
    var a = slots[activeSlot] || {};
    var qn = (a.queuedPrompts || []).length;
    if (qn) {
      b.classList.remove('hidden');
      b.textContent = '已排队 ' + qn + ' 条';
      return;
    }
    // Only an actually running turn makes insert/queue meaningful; a stale
    // turnOpen or 'busy' label must not leave the chip visible at idle.
    var active = !!a.streaming;
    b.classList.toggle('hidden', !active);
    if (active) b.textContent = currentSendMode() === 'followUp' ? '排队下一轮' : '插入当前轮';
  }

  function runPlusCommand(cmd) {
    closePlus();
    if (cmd === '/config') { openSettings(); return; }
    if (cmd === '/context' || cmd === '/cost' || cmd === '/usage') {
      sendCmd('get_session_stats', {}, function (r) {
        if (r.success) statsNotice();
        else toast('读取统计失败：' + (r.error || ''));
      });
      return;
    }
    if (cmd === '/compact') {
      addNotice('正在压缩上下文…');
      sendCmd('compact', {}, function (r) {
        if (!r.success) toast('压缩失败：' + (r.error || ''));
      });
      return;
    }
    if (cmd === '/mcp') {
      openConfigEditor('mcp.json', 'MCP 服务器', '格式：{"mcpServers":{"名字":{"command":"命令","args":[],"env":{}}}}。保存后重启 Pi。');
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
  var welcomeCurveRaf = 0;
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
    closeWelcome(true);
  }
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
    if (welcomeStep === 3) { refreshWelcomeStatus(); toast('已重新检查配置'); }
  }
  function welcomeGo(step) {
    welcomeStep = Math.max(0, Math.min(3, step));
    Array.prototype.forEach.call(document.querySelectorAll('#welcome .w-step'), function (el) {
      el.classList.toggle('on', Number(el.getAttribute('data-step')) === welcomeStep);
    });
    var prog = $('wProgress');
    if (prog) prog.setAttribute('aria-valuenow', String(welcomeStep + 1));
    Array.prototype.forEach.call(document.querySelectorAll('#wProgress i'), function (el, i) {
      el.classList.toggle('on', i <= welcomeStep);
      el.classList.toggle('cur', i === welcomeStep);
    });
    $('wBack').classList.toggle('hidden', welcomeStep === 0);
    $('wSkip').classList.toggle('hidden', welcomeStep === 3);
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
    } else {
      primary.textContent = '开始使用';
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
      function row(label, value, cls) {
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
    renderWelcomeFooter();
  }
  function closeTransientOverlays() {
    function safe(fn) { try { if (fn) fn(); } catch (e) {} }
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
  function openWelcome(force) {
    try { if (bridge && bridge.requestNotifPermission) bridge.requestNotifPermission(); } catch (e) {}
    var el = $('welcome');
    if (!el) return;
    closeTransientOverlays();
    el.classList.remove('hidden');
    document.body.classList.add('welcome-open');
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(false); } catch (e) {}
    welcomeGo(0);
    refreshWelcomeStatus();
    startWelcomeCurve();
  }
  function closeWelcome(done) {
    var el = $('welcome');
    if (!el || el.classList.contains('hidden')) return;
    el.classList.add('hidden');
    document.body.classList.remove('welcome-open');
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(currentThemeLight()); } catch (e) {}
    stopWelcomeCurve();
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
  function startWelcomeCurve() {
    stopWelcomeCurve();
    var c = $('wCurve');
    if (!c || !c.getContext) return;
    var ctx = c.getContext('2d');
    if (!ctx) return;
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
    var start = (window.performance && performance.now) ? performance.now() : Date.now();
    function frame(now) {
      if (!welcomeVisible()) { welcomeCurveRaf = 0; return; }
      var w = c.width, h = c.height;
      ctx.clearRect(0, 0, w, h);
      var elapsed = ((now || Date.now()) - start) / 1000;
      var t = reduce ? 0 : elapsed;
      var cx = w / 2, cy = h / 2, k = w / 100 * 2.8;
      var base = 7, detail = 3, petals = 7;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * 0.12);
      var span = Math.PI * 2 * 0.52;
      var head = t * 0.5;
      var N = 54;
      for (var i = 0; i < N; i++) {
        var p = head - (i / N) * span;
        var s = 0.86 + 0.14 * Math.sin(t * 1.2);
        var x = (base * Math.cos(p) - detail * s * Math.cos(petals * p)) * k;
        var y = (base * Math.sin(p) - detail * s * Math.sin(petals * p)) * k;
        var a = (1 - i / N) * 0.55;
        ctx.fillStyle = 'rgba(228,184,99,' + (a * 1.5).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(x, y, i < 3 ? 2.2 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      for (var j = 0; j <= 180; j++) {
        var pp = j / 180 * Math.PI * 2;
        var xx = (base * Math.cos(pp) - detail * Math.cos(petals * pp)) * k;
        var yy = (base * Math.sin(pp) - detail * Math.sin(petals * pp)) * k;
        if (j === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
      }
      ctx.strokeStyle = 'rgba(228,184,99,.13)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      if (!reduce) welcomeCurveRaf = requestAnimationFrame(frame);
    }
    welcomeCurveRaf = requestAnimationFrame(frame);
  }
  function stopWelcomeCurve() {
    if (welcomeCurveRaf) {
      try { cancelAnimationFrame(welcomeCurveRaf); } catch (e) {}
      welcomeCurveRaf = 0;
    }
  }
  window.piCurve = { start: curveStart, stop: curveStop };
  window.piOpenWelcome = function (force) { openWelcome(force); };
  window.piSetDock = function (name, animate) { setDock(name, animate); };
  window.piNativeTab = function (index) {
    var names = ['chat', 'projects', 'bookmarks', 'settings'];
    activateDockTab(names[index] || 'chat');
  };
  function nativeDockVisible(v) {
    try { if (bridge && bridge.dockVisible) bridge.dockVisible(!!v); } catch (e) {}
  }
  function nativeModalOpen() {
    // The glass editor keeps the native dock as its live preview.
    var ge = document.getElementById('glassEditor');
    if (ge && !ge.classList.contains('hidden')) return false;
    // 项目/收藏/设置是底部 tab 页面，dock 要保持可见；这里只列真正的临时浮层
    var ids = ['welcome', 'loginSheet', 'plusSheet', 'searchSheet', 'extuiSheet', 'dlgBox',
      'configSheet', 'modelSheet', 'sessionSheet', 'thinkSheet', 'forkSheet', 'usageSheet',
      'schedSheet', 'lineageSheet', 'extSheet', 'diagSheet', 'filesPage', 'termPage', 'drawer',
      'librarySheet', 'artifactSheet', 'accentWheelSheet', 'outlineSheet', 'noticeSheet', 'storageSheet', 'helpSheet', 'taskSheet'];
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
  function keyboardMetrics() {
    var h = window.innerHeight || layoutBase;
    var vv = window.visualViewport;
    var vvGap = vv ? Math.max(0, h - vv.height - (vv.offsetTop || 0)) : 0;
    var resizeGap = Math.max(0, layoutBase - h);
    var ime = 0;
    try {
      // Native reports the IME inset even when the WebView does not resize
      // (adjustPan / edge-to-edge), which used to leave the status row under
      // the keyboard.
      ime = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ime-b')) || 0;
    } catch (e) { ime = 0; }
    var kbd = ime > 120 || Math.max(vvGap, resizeGap) > 120;
    if (!kbd) layoutBase = h;
    var bottom = 86;
    if (kbd) {
      if (ime > 120) bottom = Math.max(6, ime - resizeGap + 6); // lift by whatever the window did not consume
      else if (resizeGap > 120) bottom = 6;
      else bottom = vvGap + 6;
    }
    return { kbd: kbd, bottom: bottom, vvGap: vvGap, resizeGap: resizeGap, ime: ime };
  }
  function syncComposerPosition() {
    var m = keyboardMetrics();
    var cw = $('composerWrap');
    if (cw) {
      try { cw.style.setProperty('bottom', m.bottom + 'px', 'important'); } catch (e) {}
    }
    return m;
  }
  function keyboardOpen() { return keyboardMetrics().kbd; }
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
    if (kbd) setTimeout(function () { scrollBottom(true); }, 140);
  }
  function installNativeDockWatch() {
    // The old observer synced on every class/style change under <body> — every
    // streaming message and keystroke woke it up and forced a layout read.
    // Keep it only for the actual sheet/drawer containers.
    try {
      var watchIds = { drawer: 1, scrim: 1, modelSheet: 1, sheetScrim: 1, plusSheet: 1,
        plusScrim: 1, loginSheet: 1, loginScrim: 1, extuiSheet: 1, extuiScrim: 1,
        diagSheet: 1, diagScrim: 1, thinkSheet: 1, thinkScrim: 1, usageSheet: 1,
        usageScrim: 1, sessionSheet: 1, sessionScrim: 1, artifactSheet: 1,
        artifactScrim: 1, outlineSheet: 1, noticeSheet: 1, storageSheet: 1,
        settingsSheet: 1 };
      var dockTimer = 0;
      new MutationObserver(function (records) {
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
        window.visualViewport.addEventListener('scroll', function () {
          syncNativeDock();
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
    function rect(el) {
      if (!el) return null;
      var b = el.getBoundingClientRect();
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
    }
    var inner = document.querySelector('#dock .dock-inner');
    return {
      dock: rect(inner),
      blob: rect(document.getElementById('dockBlob')),
      items: Array.prototype.map.call(document.querySelectorAll('#dock .dock-item'), function (b) {
        var label = b.querySelector('.dock-label');
        return { name: b.getAttribute('data-dock'), on: b.classList.contains('on'), rect: rect(b), label: label ? label.textContent : '' };
      })
    };
  };
  window.piImeInset = function () {
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
    try { scheduleComposerRect(); } catch (e) {}
  };
  window.piSystemThemeChanged = function () {
    // Re-resolve the saved mode; explicit light/dark keep their choice.
    try { applyTheme(currentThemeMode()); } catch (e) {}
  };
  window.piTakeShare = function () {
    try {
      var t = bridge && bridge.takeSharedText ? String(bridge.takeSharedText() || '') : '';
      if (!t) return false;
      input.value = (input.value ? input.value + ' ' : '') + t;
      autoGrow();
      updateSendBtn();
      try { input.focus(); } catch (e) {}
      toast('已填入分享的文字');
      return true;
    } catch (e) { return false; }
  };
  window.piOnResume = function () {
    if (welcomeVisible()) refreshWelcomeStatus();
    try { checkSchedules(); } catch (e) {}
    try { syncSlotTitlesFromSessions(true); } catch (e) {}
    try { renderHome(); } catch (e) {}
    try { window.piTakeShare(); } catch (e) {}
    // The visible conversation is single-slot by design; never revive tabs.
    try { if (parallelLimit !== 1) applyParallelLimit(1); } catch (e) {}
  };

  window.piSettingsBridge = {
    getSettings: function () { try { return JSON.parse(bridge.getPiSettings() || '{}'); } catch (e) { return {}; } },
    setPref: function (k, v) { savePiPref(k, v); },
    setAllApprovals: function (on) { setAllApprovals(on); },
    modelName: function () { return S.model ? (S.model.name || S.model.id) : '未选择'; },
    workspace: function () { try { return bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { return ''; } },
    openFiles: function () { if (window.miuixSettings) window.miuixSettings.close(); openFiles(); },
    currentTheme: function () { return currentThemeLight(); },
    themeMode: function () { return currentThemeMode(); },
    currentAccent: function () { return currentAccent(); },
    currentFont: function () { return currentChatFont(); },
    isCompact: function () { return document.body.classList.contains('compact'); },
    applyTheme: function (v) { applyTheme(v); },
    applyAccent: function (v) { applyAccent(v); },
    applyFont: function (v) { applyChatFont(v); },
    applyCompact: function (v) { applyCompact(v); },
    glassMode: function () { return currentGlass(); },
    glassPercent: function () { return currentGlassPct(); },
    sendMode: function () { return currentSendMode(); },
    applySendMode: function (m) { applySendMode(m); },
    parallelSlots: function () { return getParallelLimit(); },
    setParallelSlots: function (n) { return applyParallelLimit(n); },
    applyGlass: function (p, n) { applyGlass(p, n); },
    blurEnabled: function () { return blurEnabled(); },
    floatDock: function () { return floatDockEnabled(); },
    liquidGlass: function () { return liquidGlassEnabled(); },
    predictiveBack: function () { return predictiveBackEnabled(); },
    edgeSwipe: function () { return swipeGestureEnabled(); },
    uiScale: function () { return currentUiScale(); },
    applyBlur: function (on) { applyBlur(on); },
    applyFloatDock: function (on) { applyFloatDock(on); },
    applyLiquidGlass: function (on) { applyLiquidGlass(on); },
    applyPredictiveBack: function (on) { applyPredictiveBack(on); },
    applySwipeGesture: function (on) { applySwipeGesture(on); },
    applyUiScale: function (n) { applyUiScale(n); },
    toast: function (m) { toast(m); },
    openModel: function () { closeSettings(true); openSheet(); },
    openProvider: function () { closeSettings(); openLogin('key'); },
    openConfig: function (n, ti, h) { closeSettings(); openConfigEditor(n, ti, h); },
    openWelcome: function () { closeSettings(); openWelcome(true); },
    closeSettingsOverlay: function () { closeSettings(); },
    openDiagnostics: function () { closeSettings(); openDiagnostics(); },
    restart: function () { closeSettings(); restartRpc(); },
    openUrl: function (u) { try { if (bridge.openUrl) bridge.openUrl(u); } catch (e) {} },
    newSession: function () { closeSettings(); newSession(); },
  };

  function loadPiSettings() {
    var s = {};
    try { s = JSON.parse(bridge.getPiSettings() || '{}'); } catch (e) { s = {}; }
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref]'), function (b) {
      var k = b.getAttribute('data-pref');
      setSwitch(b, s[k] !== false);
    });
    var td = $('thinkDefault');
    if (td) td.value = s.think_default || '';
    var cm = $('compactMode');
    if (cm) setSwitch(cm, document.body.classList.contains('compact'));
    applyAccessChip();
  }
  function savePiPref(key, value) {
    var v = (typeof value === 'boolean') ? (value ? '1' : '0') : String(value == null ? '' : value);
    if (key === 'parallel_slots') { applyParallelLimit(v); return; }
    try { if (bridge && bridge.setPiPref) bridge.setPiPref(key, v); } catch (e) {}
    if (String(key).indexOf('approve_') === 0) { try { applyAccessChip(); } catch (e) {} }
  }
  function setAllApprovals(on) {
    savePiPref('approve_deny', false);
    ['deny_bash', 'deny_edit', 'deny_write', 'deny_read'].forEach(function (k) { savePiPref(k, false); });
    ['approve_tools', 'approve_bash', 'approve_edit', 'approve_write'].forEach(function (k) { savePiPref(k, on); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref^="approve_"]'), function (b) { setSwitch(b, on); });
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
    try { return Number(localStorage.getItem('pi.budget') || 0) || 0; } catch (e) { return 0; }
  }
  function todayTokens() {
    try {
      var r = JSON.parse(localStorage.getItem('pi.today.v2') || '{}');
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
      try { warned = localStorage.getItem('pi.budget.warned') || ''; } catch (e) {}
      if (warned !== day) {
        try { localStorage.setItem('pi.budget.warned', day); } catch (e) {}
        addNotice('今日用量已到 ' + Math.round(n / cap * 100) + '%，接近上限 ' + fmtTokensCN(cap) + '。');
      }
    }
    return true;
  }
  function refreshOldSettings() {
    try {
      refreshThemePills();
      var budgetBox = $('setBudgetChips');
      if (budgetBox) {
        budgetBox.innerHTML = '';
        var curCap = budgetCap();
        [[0, '关'], [20000000, '20M'], [50000000, '50M'], [100000000, '100M'], [200000000, '200M']].forEach(function (pair) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'mi-pill' + (curCap === pair[0] ? ' on' : '');
          b.textContent = pair[1];
          b.addEventListener('click', function () {
            try { localStorage.setItem('pi.budget', String(pair[0])); } catch (e) {}
            refreshOldSettings();
            toast(pair[0] ? ('每日上限 ' + pair[1] + ' tokens') : '已关闭每日上限');
          });
          budgetBox.appendChild(b);
        });
      }
      try { applyMotion(currentMotion()); } catch (e) {}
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
      var tval = $('setThinkVal');
      var tlevels = [['', '自动'], ['off', '关闭'], ['minimal', '最小'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '极高'], ['max', '最大']];
      if (tval) tval.textContent = (tlevels.filter(function (p) { return p[0] === curThink; })[0] || tlevels[0])[1];
      if (tchips) {
        tchips.innerHTML = '';
        tlevels.forEach(function (lv) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'mi-think-chip' + (lv[0] === curThink ? ' on' : '');
          b.textContent = lv[1];
          b.addEventListener('click', function () {
            savePiPref('think_default', lv[0]);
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
          (function (k) {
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
      var mg = $('setMultiAgent');
      if (mg) {
        var ma = '1';
        try { ma = localStorage.getItem('pi.multiAgent') || '1'; } catch (e) {}
        try {
          var ms = bridge && bridge.getPiSettings ? JSON.parse(bridge.getPiSettings() || '{}') : {};
          if (ms.subagent_mode === false) ma = '0';
        } catch (e) {}
        setSwitch(mg, ma !== '0');
      }
      var ei = $('setExtIsolation');
      if (ei) {
        var eon = true;
        try {
          var es = bridge && bridge.getPiSettings ? JSON.parse(bridge.getPiSettings() || '{}') : {};
          if (es.ext_isolation === false) eon = false;
        } catch (e) {}
        setSwitch(ei, eon);
      }
      var sl = $('setCtxThreshold');
      if (sl && !ctxDragging && document.activeElement !== sl) {
        var v = 90;
        try { v = parseInt(localStorage.getItem('pi.ctxCompact') || '90', 10) || 90; } catch (e) {}
        sl.value = String(v);
        var lab = $('setCtxVal');
        if (lab) lab.textContent = v + '%';
      }
      var lvl = 'allow';
      try {
        var s = bridge && bridge.getPiSettings ? JSON.parse(bridge.getPiSettings() || '{}') : {};
        var deny = bridge && bridge.getPermissionDeny && bridge.getPermissionDeny();
        var on = !bridge || !bridge.getApproveTools || bridge.getApproveTools();
        if (deny) lvl = 'deny';
        else if (s.deny_bash || s.deny_edit || s.deny_write) lvl = 'safe';
        else if (on) lvl = 'ask';
      } catch (e) {}
      var ps = $('setPermLevels');
      if (ps) {
        Array.prototype.forEach.call(ps.querySelectorAll('[data-perm]'), function (b) {
          b.classList.toggle('on', b.getAttribute('data-perm') === lvl);
        });
      }
    } catch (e) {}
  }

  function openSettings(section) {
    closeDrawer();
    closeProjectSheet(true);
    closeBookmarks(true);
    document.body.classList.add('settings-open');
    document.body.classList.remove('settings-picker-open');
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
      // The original MIUI-style settings page is the one users know; the newer
      // generated settings screen stays loaded only for its pickers.
      $('setModel').textContent = S.model ? (S.model.name || S.model.id) : '未选择';
      try { $('setWorkspace').textContent = bridge && bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { $('setWorkspace').textContent = ''; }
      applyTheme(currentThemeMode());
      applyAccent(currentAccent());
      applyChatFont(currentChatFont());
      loadPiSettings();
      saveSchedules(getSchedules());
      refreshOldSettings();
    }, 60);
  }
  function closeSettings(keepDock) {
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
  var NOTICE_KEY = 'pi.notices';
  function loadNotices() {
    var arr = [];
    try { arr = JSON.parse(localStorage.getItem(NOTICE_KEY) || '[]'); } catch (e) { arr = []; }
    return Array.isArray(arr) ? arr : [];
  }
  function saveNotices(arr) {
    try { localStorage.setItem(NOTICE_KEY, JSON.stringify(arr.slice(-60))); } catch (e) {}
  }
  function addNotification(text, kind) {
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
    try { seen = Number(localStorage.getItem('pi.notices.seen') || 0); } catch (e) { seen = 0; }
    var n = loadNotices().filter(function (x) { return x.t > seen; }).length;
    b.textContent = n > 9 ? '9+' : (n ? String(n) : '');
    b.classList.toggle('hidden', !n);
  }
  function noticeFilter() {
    try { return localStorage.getItem('pi.notices.filter') || 'all'; } catch (e) { return 'all'; }
  }
  function noticeMatches(n, f) {
    if (f === 'error') return n.kind === 'error';
    if (f === 'task') return /后台|任务|子代理|完成|排队/.test(String(n.text || ''));
    return true;
  }
  function openNotices() {
    closeDrawer();
    var box = $('noticeList');
    var f = noticeFilter();
    var fbar = $('noticeFilters');
    if (fbar) Array.prototype.forEach.call(fbar.querySelectorAll('[data-nf]'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-nf') === f);
    });
    var arr = loadNotices().slice().reverse().filter(function (n) { return noticeMatches(n, f); });
    box.innerHTML = '';
    if (!arr.length) {
      var e = document.createElement('div');
      e.className = 'notice-empty';
      e.textContent = '还没有通知。扩展消息和后台会话提醒会出现在这里。';
      box.appendChild(e);
    } else {
      arr.forEach(function (n) {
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
    try { localStorage.setItem('pi.notices.seen', String(Date.now())); } catch (e) {}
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
  var TASK_COLLAPSE_KEY = 'pi.tasks.collapsed.v1';
  var ctxDragging = false;
  var taskTickTimer = null;
  var taskStripSig = '';

  function fmtElapsed(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
    return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  }
  function taskCollapsed() {
    try { return localStorage.getItem(TASK_COLLAPSE_KEY) === '1'; } catch (e) { return false; }
  }
  function setTaskCollapsed(v) {
    try { localStorage.setItem(TASK_COLLAPSE_KEY, v ? '1' : '0'); } catch (e) {}
    taskStripSig = '';
    try { renderTaskStrip(true); } catch (e) {}
  }
  function taskActive(t) {
    return t && t.state !== 'done' && t.state !== 'error' && t.state !== 'stopped';
  }
  // Leaf-level background work: each running sub-agent row, or the slot's own
  // turn when it is not running a sub-agent batch.
  function collectTaskItems() {
    var out = [];
    for (var i = 0; i < visibleSlotCount(); i++) {
      var sl = slots[i];
      // Only real background work belongs here: sub-agent jobs and tools the
      // runtime marks as background. A chat turn that is merely streaming is
      // not a background task and must not show up as one.
      var subs = (sl.subagentTasks || []).filter(taskActive);
      subs.forEach(function (t) {
        out.push({
          key: 's' + i + '-' + t.index,
          kind: 'sub',
          slot: i,
          index: t.index,
          runId: t.runId || sl.subagentRunId || '',
          title: cleanToolSummary(t.title, 64) || ('子任务 ' + (t.index + 1)),
          detail: t.state === 'stopping' ? '正在停止…' : (cleanToolSummary(t.detail, 96) || '运行中'),
          startedAt: t.startedAt || sl.turnStartedAt || Date.now(),
          stopping: t.state === 'stopping'
        });
      });
      (sl.backgroundTasks || []).forEach(function (t) {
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

  function stopTaskItem(it) {
    if (!it) return;
    if (it.kind === 'sub') {
      var sl = slots[it.slot];
      var t = null;
      (sl.subagentTasks || []).forEach(function (x) { if (x.index === it.index) t = x; });
      var sent = false;
      try {
        if (it.runId && bridge && bridge.cancelSubagent) sent = !!bridge.cancelSubagent(it.runId, it.index);
      } catch (e) {}
      if (t) { t.state = 'stopping'; t.detail = '正在停止…'; }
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

  function taskRowEl(it, compact) {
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
    stop.addEventListener('click', function (ev) {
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
  function paintTaskTimes(strip, items) {
    var rows = strip.querySelectorAll('.tp-row');
    for (var i = 0; i < rows.length && i < items.length; i++) {
      var t = rows[i].querySelector('.tp-time');
      if (t) t.textContent = fmtElapsed(Date.now() - items[i].startedAt);
    }
  }

  function renderTaskStrip(force) {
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
    var sig = collapsed + '|' + items.map(function (it) {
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
    items.forEach(function (it) { rows.appendChild(taskRowEl(it, false)); });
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
    items.forEach(function (it) { box.appendChild(taskRowEl(it, false)); });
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
  function openOutline() {
    closeDrawer();
    var box = $('outlineList');
    box.innerHTML = '';
    var host = slots[activeSlot] && slots[activeSlot].container;
    var rows = host ? host.querySelectorAll('.msg.user') : [];
    if (!rows.length) {
      var e = document.createElement('div');
      e.className = 'notice-empty';
      e.textContent = '这个会话还没有你的消息。';
      box.appendChild(e);
    } else {
      Array.prototype.forEach.call(rows, function (m, i) {
        var txtEl = m.querySelector('.bubble-text');
        var txt = String((txtEl && txtEl.textContent) || '').trim();
        if (!txt) return;
        var b = document.createElement('button');
        b.className = 'outline-item';
        b.type = 'button';
        var n = document.createElement('span');
        n.className = 'outline-num';
        n.textContent = String(i + 1);
        var t = document.createElement('span');
        t.className = 'outline-text';
        t.textContent = txt;
        b.appendChild(n); b.appendChild(t);
        b.addEventListener('click', function () {
          closeOutline();
          followBottom = false;
          updateJumpButton();
          try { chatScroll.scrollTo({ top: Math.max(0, m.offsetTop - 8), behavior: 'smooth' }); } catch (e) { chatScroll.scrollTop = Math.max(0, m.offsetTop - 8); }
        });
        box.appendChild(b);
      });
    }
    showSheetLayer($('outlineSheet'), $('outlineScrim'));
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
  function loadStorage() {
    var d = null;
    try { d = JSON.parse(bridge.storageStats() || '{}'); } catch (e) { d = null; }
    if (!d || !d.ok) { toast((d && d.error) || '读取存储失败'); return; }
    var items = d.items || [];
    var total = 0;
    items.forEach(function (x) { total += Number(x.bytes) || 0; });
    var totalEl = $('storageTotal');
    if (totalEl) totalEl.textContent = fmtSize(total);
    var freeEl = $('storageFree');
    if (freeEl) freeEl.textContent = '可用 ' + fmtSize(d.free || 0);
    var box = $('storageBars');
    if (!box) return;
    box.innerHTML = '';
    var max = 1;
    items.forEach(function (x) { max = Math.max(max, Number(x.bytes) || 0); });
    items.forEach(function (x) {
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
  function cleanStorageKind(kind) {
    var run = function () {
      var r = {};
      try { r = JSON.parse(bridge.cleanStorage(kind) || '{}'); } catch (e) {}
      if (!r.ok) { toast(r.error || '清理失败'); return; }
      toast('已释放 ' + fmtSize(r.freed || 0));
      loadStorage();
    };
    if (kind === 'attachments') {
      piConfirm('清理所有工作区的 .pi-attachments 附件？历史消息里的附件链接会失效。', '清理附件', true).then(function (ok) { if (ok) run(); });
      return;
    }
    run();
  }

  var slotExtStatus = [], slotExtWidget = [];
  function renderExtStatus() {
    var s = slotExtStatus[renderSlot] || {};
    var parts = [];
    Object.keys(s).forEach(function (k) { if (s[k]) parts.push(String(s[k])); });
    var bar = $('extStatus');
    if (bar) {
      bar.textContent = parts.join(' · ');
      bar.classList.toggle('hidden', !parts.length);
    }
    var w = slotExtWidget[renderSlot] || {};
    var lines = [];
    Object.keys(w).forEach(function (k) {
      if (Array.isArray(w[k])) w[k].forEach(function (ln) { lines.push(String(ln)); });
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
    var arr = [];
    try {
      if (bridge && bridge.listSessions) arr = JSON.parse(bridge.listSessions() || '[]');
    } catch (e) { arr = []; }
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'session-empty';
      d.textContent = '还没有历史会话。发一条消息后会出现在这里。';
      list.appendChild(d);
    } else {
      arr.forEach(function (it) {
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
          piPrompt('会话名称', it.name || '').then(function (v) {
            if (v == null) return;
            var r = {};
            try { r = JSON.parse(bridge.renameSession(it.path, v) || '{}'); } catch (e) {}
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
          var r = {};
          try { r = JSON.parse(bridge.shareSession(it.path) || '{}'); } catch (e) {}
          if (!r.ok) toast(r.error || '分享失败');
        });
        var del = document.createElement('button');
        del.className = 'session-act danger';
        del.innerHTML = icon('trash');
        del.title = '删除';
        del.addEventListener('click', function () {
          piConfirm('删除这个会话？删了就找不回来了。', '删除', true).then(function (ok) {
            if (!ok) return;
            var busySlot = sessionInUse(it.path);
            if (busySlot >= 0) { toast('会话 ' + (busySlot + 1) + ' 还在运行，先停止再删除'); return; }
            var r = {};
            try { r = JSON.parse(bridge.deleteSession(it.path) || '{}'); } catch (e) {}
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
        Array.prototype.forEach.call(list.querySelectorAll('.session-row'), function (row) {
          row.style.display = !s || (row.textContent || '').toLowerCase().indexOf(s) >= 0 ? '' : 'none';
        });
      };
    }
    showSheetLayer($('sessionSheet'), $('sessionScrim'));
  }

  var draftTimer = null;
  function draftKey() { return 'pi.draft.' + (S.sessionFile || (activeSlot ? 'new' + activeSlot : 'new')); }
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

  function switchSession(path, done) {
    if (!path) return;
    if (S.streaming) { toast('这一轮还在跑，先停止再切换会话'); return; }
    if (S.switching && S.switching !== path) { toast('正在切换会话，请稍候'); return; }
    if (!S.rpcRunning) {
      // Cold start / reconnect: wait for the slot instead of sending into a
      // disconnected process and leaving "正在切换会话…" stuck.
      if (S.pendingSwitchPath) return;
      S.pendingSwitchPath = path;
      toast('正在连接 Pi，连接后切换会话');
      setStatus('busy', '正在连接 Pi…');
      startRpc();
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (S.rpcRunning) {
          clearInterval(timer);
          S.pendingSwitchPath = null;
          switchSession(path, done);
        } else if (tries > 60) {
          clearInterval(timer);
          S.pendingSwitchPath = null;
          setStatus('err', '连接超时');
          toast('连接 Pi 超时，请稍后再试');
        }
      }, 250);
      return;
    }
    try { if (input && input.value) saveDraft(); clearTimeout(draftTimer); } catch (e) {}
    closeSessions();
    S.switching = path;
    setStatus('busy', '正在切换会话…');
    sendCmd('switch_session', { sessionPath: path }, function (r) {
      S.switching = null;
      if (r.success && !(r.data && r.data.cancelled)) {
        chat.innerHTML = '';
        S.current = null;
        S.toolCards = Object.create(null);
        S.sessionFile = path;
        S.stats = null;
        var ss = slots[activeSlot];
        if (ss) { ss.sessionFile = path; ss.lastActive = Date.now(); }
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
    termPage.classList.add('hidden');
    S.mode = 'files';
    $('filesPage').classList.remove('hidden');
    $('filePreview').classList.add('hidden');
    loadFiles('');
    try { dockSig = ''; syncNativeDock(); } catch (e) {}
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function loadFiles(rel) {
    S.filesPath = rel || '';
    var titleEl = $('filesTitle');
    if (titleEl) {
      titleEl.innerHTML = '';
      function crumb(label, target) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'crumb';
        b.textContent = label;
        b.addEventListener('click', function () { loadFiles(target); });
        titleEl.appendChild(b);
      }
      crumb('工作区', '');
      var acc = '';
      String(S.filesPath || '').split('/').filter(Boolean).forEach(function (seg) {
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
    var arr = [];
    try {
      if (bridge && bridge.listFiles) arr = JSON.parse(bridge.listFiles(S.filesPath) || '[]');
    } catch (e) { arr = []; }
    arr.sort(function (a, b) {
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
    arr.forEach(function (it) {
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
      more.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        deleteWorkspaceEntry(it);
      });
      b.appendChild(more);
      b.addEventListener('click', function () {
        if (it.dir) loadFiles(it.path);
        else openPreview(it.path);
      });
      b.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); b.click(); }
      });
      list.appendChild(b);
    });
  }

  function deleteWorkspaceEntry(it) {
    if (!it || !bridge || !bridge.deleteFile) { toast('删除接口未连接'); return; }
    var label = '删除「' + (it.name || it.path) + '」？' + (it.dir ? '目录里的内容会一起删除。' : '') + '删了就找不回来了。';
    piConfirm(label, '删除', true).then(function (ok) {
      if (!ok) return;
      var r = {};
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
  }

  var EDITABLE_EXT = 'txt,md,markdown,html,htm,css,js,mjs,cjs,ts,tsx,jsx,json,jsonl,yaml,yml,xml,csv,tsv,py,sh,bash,zsh,java,kt,kts,c,cc,cpp,h,hpp,go,rs,rb,php,lua,sql,log,ini,toml,conf,cfg,gradle,properties,env,gitignore,tex'.split(',');
  function isEditableText(name) {
    var n = String(name || '').toLowerCase();
    var at = n.lastIndexOf('.');
    if (at < 0) return false;
    var ext = n.slice(at + 1);
    return EDITABLE_EXT.indexOf(ext) >= 0;
  }

  function openPdfPreview(path, origin) {
    if (!bridge || !bridge.pdfInfo || !bridge.pdfPage) { toast('PDF 接口未连接'); return; }
    var info = {};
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
      var r = {};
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
    body.scrollTop = 0;
  }

  function openArchivePreview(path, origin) {
    if (!bridge || !bridge.listArchive) { toast('压缩包接口未连接'); return; }
    var d = {};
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
      piPrompt('解压到目录', 'extracted/' + base).then(function (dest) {
        if (dest == null) return;
        var r = {};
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
    entries.slice(0, 600).forEach(function (e) {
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
    body.scrollTop = 0;
  }

  function openApkPreview(path, origin) {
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
      piConfirm('安装「' + name + '」？请确认这个 APK 来自可信来源。', '安装', false).then(function (ok) {
        if (!ok) return;
        var r = {};
        try { r = JSON.parse(bridge.installApk ? bridge.installApk(path) : '{"ok":false,"error":"接口未连接"}'); } catch (e) { r = { ok: false, error: e.message }; }
        if (!r.ok) toast(r.error || '无法打开安装器');
      });
    });
    body.appendChild(btn);
    $('filePreview').classList.remove('hidden');
  }

  function openPreview(path, origin) {
    if (!bridge || !bridge.readFile) { toast('文件接口未连接'); return; }
    path = resolveFilePath(path);
    var lower = String(path).toLowerCase();
    if (/\.pdf$/.test(lower)) { openPdfPreview(path, origin); return; }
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
      img.src = 'data:' + d.mime + ';base64,' + d.data;
      img.alt = d.name || '';
      body.appendChild(img);
    } else {
      var fname = (d.name || path || '').toLowerCase();
      var ext = fname.indexOf('.') >= 0 ? fname.split('.').pop() : '';
      var rich = !d.truncated && (ext === 'md' || ext === 'markdown' || ext === 'html' || ext === 'htm');
      if (rich) {
        var toolbar = document.createElement('div');
        toolbar.className = 'preview-toolbar';
        var note = document.createElement('span');
        note.textContent = ext === 'html' || ext === 'htm' ? 'HTML 沙箱预览' : 'Markdown 预览';
        var toggle = document.createElement('button');
        toggle.className = 'chip';
        toggle.textContent = '源码';
        toolbar.appendChild(note); toolbar.appendChild(toggle);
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
            iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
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
  function stripAnsiJs(s) {
    return String(s || '')
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
      .replace(/\x1b[()][A-Za-z0-9]/g, '')
      .replace(/\r/g, '');
  }

  function openLogin(tab) {
    closeDrawer();
    closeSheet();
    renderOAuthProviders();
    renderKeyProviders();
    showSheetLayer($('loginSheet'), $('loginScrim'));
    setLoginTab(tab || 'oauth');
    if (S.authActive) {
      $('oauthFlow').classList.remove('hidden');
      updateAuthView();
    } else {
      $('oauthFlow').classList.add('hidden');
    }
  }

  function closeLogin() {
    hideSheetLayer($('loginSheet'), $('loginScrim'));
    if (welcomeVisible()) refreshWelcomeStatus();
  }

  function setLoginTab(tab) {
    var isOauth = tab === 'oauth' || !tab;
    var isKey = tab === 'key';
    var isCustom = tab === 'custom';
    $('tabOauth').classList.toggle('active', isOauth);
    $('tabKey').classList.toggle('active', isKey);
    $('tabCustom').classList.toggle('active', isCustom);
    $('oauthPane').classList.toggle('hidden', !isOauth);
    $('keyPane').classList.toggle('hidden', !isKey);
    $('customPane').classList.toggle('hidden', !isCustom);
    if (isCustom) renderCustomProviders($('customExisting').value);
  }

  function renderOAuthProviders() {
    var box = $('oauthProviders');
    if (box.childNodes.length) return;
    OAUTH_PROVIDERS.forEach(function (p) {
      var b = document.createElement('button');
      b.className = 'provider-btn';
      b.innerHTML = '<span class="p-name"></span><span class="p-note"></span>';
      b.querySelector('.p-name').textContent = p.name;
      b.querySelector('.p-note').textContent = p.note;
      b.addEventListener('click', function () { startOAuthFlow(p.id, p.name); });
      box.appendChild(b);
    });
  }

  var customProviderCache = [];
  function renderCustomProviders(selectId) {
    var sel = $('customExisting');
    if (!sel) return;
    customProviderCache = [];
    try {
      if (bridge && bridge.listCustomProviders) {
        customProviderCache = JSON.parse(bridge.listCustomProviders() || '[]') || [];
      }
    } catch (e) { customProviderCache = []; }
    sel.innerHTML = '';
    var opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = customProviderCache.length ? '＋ 新建接口' : '还没有保存的接口';
    sel.appendChild(opt0);
    customProviderCache.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      var n = (p.models || []).length;
      o.textContent = (p.name || p.id) + ' · ' + n + ' 个模型';
      sel.appendChild(o);
    });
    if (selectId) sel.value = selectId;
    if (sel._dd) sel._dd.sync();
  }

  function fillCustomProvider(id) {
    var p = null;
    for (var i = 0; i < customProviderCache.length; i++) {
      if (customProviderCache[i].id === id) { p = customProviderCache[i]; break; }
    }
    if (!p) {
      $('customId').value = ''; $('customName').value = ''; $('customUrl').value = '';
      $('customApi').value = 'openai-completions'; $('customKey').value = '';
      $('customKey').placeholder = '可选';
      $('customModels').value = ''; $('customCtx').value = '';
      $('customError').textContent = '';
      return;
    }
    $('customId').value = p.id || '';
    $('customName').value = p.name || '';
    $('customUrl').value = p.baseUrl || '';
    $('customApi').value = p.api || 'openai-completions';
    $('customKey').value = '';
    $('customKey').placeholder = p.hasKey ? '已保存，留空保持不变' : '可选';
    $('customModels').value = (p.models || []).join(', ');
    $('customCtx').value = fmtCtxNum(p.contextWindow);
    $('customError').textContent = '';
  }

  // ---- custom dropdowns (system <select> popups look alien here) ----
  function makeDropdown(sel) {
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
      btn.textContent = o ? o.textContent : '\u2014';
    }
    function close() { menu.classList.add('hidden'); btn.classList.remove('open'); }
    function openMenu() {
      menu.innerHTML = '';
      Array.prototype.forEach.call(sel.options, function (o, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'dd-item' + (i === sel.selectedIndex ? ' on' : '');
        b.textContent = o.textContent;
        b.addEventListener('click', function () {
          sel.selectedIndex = i;
          label();
          close();
          try { sel.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
        });
        menu.appendChild(b);
      });
      var r = btn.getBoundingClientRect();
      menu.style.left = Math.round(r.left) + 'px';
      menu.style.width = Math.round(r.width) + 'px';
      menu.style.top = Math.round(r.bottom + 6) + 'px';
      menu.classList.remove('hidden');
      btn.classList.add('open');
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.classList.contains('hidden')) openMenu(); else close();
    });
    document.addEventListener('click', function (e) {
      if (e.target !== btn && !menu.contains(e.target)) close();
    });
    label();
    var api = { sync: label };
    sel._dd = api;
    return api;
  }

  function renderKeyProviders() {
    var sel = $('keyProvider');
    if (sel.options.length) return;
    KEY_PROVIDERS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p[0];
      o.textContent = p[1];
      sel.appendChild(o);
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

  function startOAuthFlow(id, name) {
    for (var oi = 0; oi < SLOT_MAX; oi++) {
      if (slots[oi].streaming) { toast('会话 ' + (oi + 1) + ' 还在跑，先停止再登录'); return; }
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
    setStatus('busy', '正在登录…');
    if (bridge) bridge.startOAuth(id);
  }

  function authViewStatus(text) {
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
    closeLogin();
    setTimeout(startRpc, 400);
  }

  function saveKey() {
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    var provider = $('keyProvider').value;
    var key = $('keyInput').value.trim();
    $('keyError').textContent = '';
    if (!key) { $('keyError').textContent = 'API Key 不能为空'; return; }
    if (!bridge || !bridge.saveApiKey) { $('keyError').textContent = '运行时未连接'; return; }
    var r = bridge.saveApiKey(provider, key);
    if (r === 'ok') {
      $('keyInput').value = '';
      closeLogin();
      toast('已保存，正在连接…');
      S.pendingProvider = provider;
      S.model = null;
      setStatus('busy', '正在连接…');
      restartRpc();
      setTimeout(reload, 1200);
    } else {
      $('keyError').textContent = String(r || '保存失败');
    }
  }

  function saveCustom() {
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    var id = $('customId').value.trim().toLowerCase();
    var name = $('customName').value.trim();
    var url = $('customUrl').value.trim();
    var api = $('customApi').value;
    var key = $('customKey').value.trim();
    var modelsCsv = $('customModels').value.trim();
    var ctxRaw = ($('customCtx').value || '').trim();
    var ctx = parseTokenNum(ctxRaw);
    $('customError').textContent = '';
    if (!id) { $('customError').textContent = '标识不能为空'; return; }
    if (!url) { $('customError').textContent = '接口地址不能为空'; return; }
    if (!modelsCsv) { $('customError').textContent = '至少填一个模型 ID'; return; }
    if (ctxRaw && !(ctx > 0)) {
      $('customError').textContent = '上下文窗口格式应为 128k / 1m / 1024000';
      return;
    }
    if (ctx > 10000000) ctx = 10000000;
    if (!bridge || !bridge.saveCustomProvider) { $('customError').textContent = '运行时未连接'; return; }
    var r = bridge.saveCustomProvider(id, name, url, api, key, modelsCsv, ctx | 0);
    if (r === 'ok') {
      closeLogin();
      toast('接口已保存，正在连接…');
      S.pendingProvider = id;
      S.model = null;
      setStatus('busy', '正在连接…');
      restartRpc();
      setTimeout(reload, 1800);
    } else {
      $('customError').textContent = String(r || '保存失败');
    }
  }

  function piAuthLine(text) {
    if (!S.authActive) return;
    var clean = stripAnsiJs(text);
    if (!clean) return;
    S.authBuffer += clean;
    if (S.authBuffer.length > 8000) S.authBuffer = S.authBuffer.slice(-8000);
    updateAuthView();
  }

  function piAuthState(state, detail) {
    if (state === 'running') {
      setStatus('busy', '正在登录…');
      authViewStatus('等待授权…');
    } else if (state === 'success') {
      resetAuthFlow();
      $('oauthFlow').classList.add('hidden');
      closeLogin();
      toast('登录成功');
      S.pendingProvider = null;
      S.model = null;
      setStatus('busy', '正在连接…');
      restartRpc();
      setTimeout(reload, 1200);
    } else if (state === 'cancelled') {
      authViewStatus('登录已取消');
    } else if (state === 'error') {
      S.authActive = false;
      setStatus('err', '登录失败');
      $('oauthFlow').classList.remove('hidden');
      $('oauthCodeRow').classList.remove('hidden');
      authViewStatus('登录失败：\n' + (detail || ''));
    }
  }

  // ---------------- send ----------------
  var wrapH = 0, chatPadSig = '';
  function syncChatPadding(bottomOverride) {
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
    } catch (e) {}
  }
  function watchComposerHeight() {
    try {
      var cw = $('composerWrap');
      if (!cw || !window.ResizeObserver) return;
      new ResizeObserver(function (entries) {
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

  function renderAttachChips() {
    var box = $('attachChips');
    box.innerHTML = '';
    if (!S.images || !S.images.length) { box.classList.add('hidden'); syncChatPadding(); return; }
    box.classList.remove('hidden');
    S.images.forEach(function (img, i) {
      var c = document.createElement('span');
      c.className = 'attach-chip attach-img-chip';
      var im = document.createElement('img');
      im.className = 'attach-thumb';
      im.alt = img.name || '';
      im.src = 'data:' + (img.mimeType || 'image/jpeg') + ';base64,' + (img.data || '');
      var nm = document.createElement('span');
      nm.className = 'attach-name';
      nm.textContent = img.name || ('图片 ' + (i + 1));
      var x = document.createElement('button');
      x.textContent = '×';
      x.addEventListener('click', function () { S.images.splice(i, 1); renderAttachChips(); });
      c.appendChild(im);
      c.appendChild(nm);
      c.appendChild(x);
      box.appendChild(c);
    });
    try { updateSendBtn(); } catch (e) {}
    syncChatPadding();
  }
  function addAttachFiles(files) {
    if (!S.images) S.images = [];
    Array.prototype.slice.call(files || []).forEach(function (f) {
      if (/^image\//.test(f.type || '')) {
        if (f.size > 8 * 1024 * 1024) { toast('图片太大（超过 8 MB）'); return; }
        var rd = new FileReader();
        rd.onload = function () {
          var s = String(rd.result || '');
          var comma = s.indexOf(',');
          if (comma > 0) S.images.push({ data: s.slice(comma + 1), mimeType: f.type, name: f.name || '', size: f.size || 0 });
          renderAttachChips();
        };
        rd.onerror = function () {
          toast('读取图片失败：' + ((rd.error && rd.error.name) || '未知错误'));
        };
        rd.readAsDataURL(f);
        return;
      }
      if (f.size > 25 * 1024 * 1024) { toast('文件太大（超过 25 MB）'); return; }
      var rd2 = new FileReader();
      rd2.onerror = function () {
        toast('读取文件失败：' + ((rd2.error && rd2.error.name) || '未知错误'));
      };
      rd2.onload = function () {
        var s = String(rd2.result || '');
        var comma = s.indexOf(',');
        if (comma <= 0) { toast('读取失败'); return; }
        var r = {};
        try { r = JSON.parse(bridge.importFile(f.name || 'file', s.slice(comma + 1)) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '导入失败'); return; }
        input.value = (input.value ? input.value + ' ' : '') + '@' + r.path + ' ';
        autoGrow();
        updateSendBtn();
        input.focus();
        toast('已附加 ' + (f.name || '文件'));
      };
      rd2.readAsDataURL(f);
    });
  }

  function submit() {
    hideSlashMenu();
    var text = input.value.trim();
    var imgs = (S.images || []).slice();
    if (!text && !imgs.length) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      addNotice('当前没有网络，这条消息没有发送。连上网络后再试。');
      toast('当前没有网络');
      return;
    }
    if (!checkBudget()) return;
    if (!S.rpcRunning) {
      var ps = slots[activeSlot];
      ps.pendingSend = {
        text: text || '请看这些图片',
        images: imgs.map(function (x) { return { type: 'image', data: x.data, mimeType: x.mimeType }; }),
        composerImgs: imgs
      };
      var pendingBubble = addUser(text, imgs);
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
      setStatus('busy', '正在连接 Pi…');
      addBootNotice('正在连接 Pi，连接后自动发送这条消息…');
      if (ps.pendingTimer) clearTimeout(ps.pendingTimer);
      ps.pendingTimer = setTimeout(function () {
        var pend = ps.pendingSend;
        if (!pend) return;
        ps.pendingSend = null;
        if (ps.pendingBubble && ps.pendingBubble.remove) ps.pendingBubble.remove();
        input.value = pend.text || '';
        S.images = pend.composerImgs || [];
        renderAttachChips(); autoGrow(); updateSendBtn();
        clearBootNotice();
        setStatus('err', '连接超时');
        toast('Pi 启动超时，消息已放回输入框');
        addNotice('Pi 启动超时，待发消息已放回输入框，可重试。');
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
      var uel = addUser(text, imgs);
      if (wasStreaming) {
        uel.classList.add('queued-steer');
        var tag = document.createElement('span');
        tag.className = 'queue-tag';
        tag.textContent = '插入中 · 当前工具后生效';
        uel.querySelector('.bubble').appendChild(tag);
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
        images: imgs.map(function (x) { return { type: 'image', data: x.data, mimeType: x.mimeType }; })
      });
      setStatus('busy', '已排队 ' + qs.queuedPrompts.length + ' 条');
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
    var extra = { message: text || '请看这些图片' };
    if (wasStreaming) extra.streamingBehavior = 'steer';
    if (imgs.length) {
      extra.images = imgs.map(function (x) { return { type: 'image', data: x.data, mimeType: x.mimeType }; });
    }
    if (wasStreaming) toast('已插入当前轮');
    var promptSlot = renderSlot;
    var sentAt = Date.now();
    try {
      var sp = slots[promptSlot];
      sp.sawActivity = false;
      sp.sawAssistant = false;
      sp.fresh = false;
      // Keep the full title; the chip ellipsizes with CSS and the drawer uses
      // the same text, so the two never disagree.
      sp.title = text.replace(/\s+/g, ' ').trim();
      sp.lastActive = sentAt;
      renderSlotChips();
    } catch (e) {}
    // The main agent is the 主理人: it decides when to dispatch subtasks via
    // the `subagent` tool. Broadcasting the same prompt to every idle slot is
    // not a sub-agent pattern and is intentionally gone.
    sendCmd('prompt', extra, function (r) {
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
      var sl = slots[promptSlot];
      if (sl && sl.promptFailedAt && Date.now() - sl.promptFailedAt < 15000) return;
      var quiet = !sl || (!sl.sawActivity && !sl.streaming && !sl.current);
      if (quiet) {
        addNotice('Pi 没有响应。点右上角菜单 → 刷新连接，或打开终端查看错误。');
        setStatus('err', '无响应');
        setSendStop(false);
      }
    }, 10000);
    setTimeout(function () {
      if (promptSlot === activeSlot && S.streaming) setStatus('busy', '等待模型响应…');
    }, 1200);
    setTimeout(function () { scrollBottom(true); }, 90);
    clearDraft();
    S.images = [];
    renderAttachChips();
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
    setStatus('busy', '正在停止…');
  }

  function newSession(force) {
    closeDrawer();
    var limit = Math.min(Math.max(1, parallelLimit || 1), SLOT_MAX);
    if (S.streaming && !force) {
      piConfirm('当前任务还在运行，新建对话会先停止它。继续？', '新建对话', true).then(function (ok) {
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
      setStatus('busy', '正在结束当前任务…');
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
      setStatus('busy', '正在准备新会话…');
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
    $('wSkip').addEventListener('click', function () { closeWelcome(true); toast('可以随时在设置 → 设置向导里重新打开'); });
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
    Array.prototype.forEach.call(document.querySelectorAll('#dock .dock-item'), function (b) {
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
    $('dlgInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('dlgOk').click(); }
    });
    $('drawerClose').addEventListener('click', closeDrawer);
    $('scrim').addEventListener('click', closeDrawer);
    $('sheetScrim').addEventListener('click', closeSheet);
    $('sheetClose').addEventListener('click', closeSheet);
    modelBtn.addEventListener('click', openSheet);
    $('newBtn').addEventListener('click', function () { newSession(); });
    $('filesBtn').addEventListener('click', openFiles);
    $('termBtn').addEventListener('click', showTerminal);
    $('termBack').addEventListener('click', showChat);

    $('sessionScrim').addEventListener('click', closeSessions);
    $('sessionClose').addEventListener('click', closeSessions);
    $('loginScrim').addEventListener('click', closeLogin);
    $('loginClose').addEventListener('click', closeLogin);
    $('tabOauth').addEventListener('click', function () { setLoginTab('oauth'); });
    $('tabKey').addEventListener('click', function () { setLoginTab('key'); renderKeyProviders(); });
    $('tabCustom').addEventListener('click', function () { setLoginTab('custom'); });
    try {
      makeDropdown($('keyProvider'));
      makeDropdown($('customApi'));
      makeDropdown($('customExisting'));
    } catch (e) {}
    var customExistingSel = $('customExisting');
    if (customExistingSel) customExistingSel.addEventListener('change', function () { fillCustomProvider(customExistingSel.value); });
    var customDeleteBtn = $('customDelete');
    if (customDeleteBtn) customDeleteBtn.addEventListener('click', function () {
      var id = $('customExisting').value;
      if (!id) { $('customError').textContent = '先选一个已保存的接口'; return; }
      if (!bridge || !bridge.deleteCustomProvider) return;
      var r = bridge.deleteCustomProvider(id);
      if (r === 'ok') {
        toast('接口已删除');
        renderCustomProviders('');
        fillCustomProvider('');
      } else {
        $('customError').textContent = String(r || '删除失败');
      }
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
    $('keySave').addEventListener('click', saveKey);
    $('customSave').addEventListener('click', saveCustom);

    $('voiceBtn').addEventListener('click', toggleVoice);
    var jumpBtn = $('jumpBottom');
    if (jumpBtn) jumpBtn.addEventListener('click', jumpToBottom);
    var qm = $('queueMode');
    if (qm) qm.addEventListener('click', function () {
      applySendMode(currentSendMode() === 'followUp' ? 'steer' : 'followUp');
      updateQueueHint();
      toast(currentSendMode() === 'followUp' ? '发送后排队，本轮结束再执行' : '发送会插入当前轮');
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
    $('plusScrim').addEventListener('click', closePlus);    $('plusScrim').addEventListener('click', closePlus);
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
    $('plusCaps').addEventListener('click', function () {
      closePlus();
      openSettings('capabilities');
    });
    Array.prototype.forEach.call(document.querySelectorAll('#plusSheet [data-cmd]'), function (b) {
      b.addEventListener('click', function () { runPlusCommand(b.getAttribute('data-cmd')); });
    });
    $('attachInput').addEventListener('change', function (e) {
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
    input.addEventListener('keydown', function (ev) {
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

    chat.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (/^https?:/i.test(href)) {
        ev.preventDefault();
        if (bridge && bridge.openUrl) bridge.openUrl(href);
        else toast(href);
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll('.hint'), function (b) {
      b.addEventListener('click', function () {
        input.value = b.getAttribute('data-hint') || '';
        autoGrow();
        updateSendBtn();
        input.focus();
      });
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
      piPrompt('新建文件名', 'untitled.txt').then(function (name) {
        if (!name) return;
        var p = S.filesPath ? S.filesPath + '/' + name : name;
        var r = {};
        try { r = JSON.parse(bridge.saveFile(p, '') || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        loadFiles(S.filesPath);
      });
    });
    $('filesMkdir').addEventListener('click', function () {
      piPrompt('新建文件夹名', 'new-folder').then(function (name) {
        if (!name) return;
        var p = S.filesPath ? S.filesPath + '/' + name : name;
        var r = {};
        try { r = JSON.parse(bridge.mkdir(p) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        loadFiles(S.filesPath);
      });
    });
    $('filesRefresh').addEventListener('click', function () { loadFiles(S.filesPath); });
    $('previewBack').addEventListener('click', closePreview);
    if ($('previewShare')) $('previewShare').addEventListener('click', function () {
      if (!S.previewPath) { toast('没有可分享的文件'); return; }
      if (!bridge || !bridge.shareFile) { toast('分享接口未连接'); return; }
      var r = {};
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
    $('drawerCaps').addEventListener('click', function () { closeDrawer(); $('plusCaps').click(); });
    $('drawerExt').addEventListener('click', openExtensions);
    $('extScrim').addEventListener('click', closeExtensions);
    $('extClose').addEventListener('click', closeExtensions);
    $('extMcp').addEventListener('click', function () { closeExtensions(); openConfigEditor('mcp.json', 'MCP 服务器', '格式：{"mcpServers":{"名字":{"command":"命令","args":[],"env":{}}}}。保存后重启 Pi。'); });
    $('extInstall').addEventListener('click', function () { closeExtensions(); showTerminal('shell'); });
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
    $('searchInput').addEventListener('input', function (e) {
      syncSearchClear();
      clearTimeout(searchTimer);
      var q = e.target.value;
      searchTimer = setTimeout(function () { renderSearchResults(q); }, 180);
    });
    $('searchInput').addEventListener('keydown', function (e) {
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
    if (noticeFilterBar) noticeFilterBar.addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-nf]') : null;
      if (!b) return;
      try { localStorage.setItem('pi.notices.filter', b.getAttribute('data-nf')); } catch (e) {}
      openNotices();
    });
    $('drawerTasks').addEventListener('click', openTasks);
    $('taskClose').addEventListener('click', closeTasks);
    $('taskScrim').addEventListener('click', closeTasks);
    $('storageClose').addEventListener('click', closeStorage);
    $('storageScrim').addEventListener('click', closeStorage);
    $('storageRefresh').addEventListener('click', loadStorage);
    Array.prototype.forEach.call(document.querySelectorAll('#storageSheet [data-clean]'), function (b) {
      b.addEventListener('click', function () { cleanStorageKind(b.getAttribute('data-clean')); });
    });
    var storageRow = $('openStorageRow');
    if (storageRow) storageRow.addEventListener('click', openStorage);
    var backupRow = $('exportBackupRow');
    if (backupRow) backupRow.addEventListener('click', function () {
      if (!bridge || !bridge.exportBackup) { toast('备份接口未连接'); return; }
      piConfirm('导出备份到 /sdcard/cccodroid？不含 API Key 与 MCP 令牌。', '导出', false).then(function (ok) {
        if (!ok) return;
        toast('正在打包…');
        var r = {};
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
    updateNoticeBadge();
    $('extuiAllow').addEventListener('click', function () { respondExt({ confirmed: true }); });
    $('extuiDeny').addEventListener('click', function () {
      if (S.extUi && S.extUi.method === 'select') respondExt({ cancelled: true });
      else respondExt({ confirmed: false });
    });
    $('extuiScrim').addEventListener('click', function () { respondExt({ cancelled: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref]'), function (b) {
      b.addEventListener('click', function () {
        var on = !switchOn(b);
        setSwitch(b, on);
        savePiPref(b.getAttribute('data-pref'), on);
        applyAccessChip();
        toast((on ? '已开启：' : '已关闭：') + b.getAttribute('data-pref') + '，重启 Pi 生效');
      });
    });
    $('accessChip').addEventListener('click', function () {
      var txt = $('accessChip').textContent;
      var deny = txt.indexOf('拒绝') >= 0;
      var on = deny ? true : (txt.indexOf('开') < 0);
      savePiPref('approve_deny', false);
      savePiPref('approve_tools', on);
      var s = $('approveTools'); if (s) setSwitch(s, on);
      applyAccessChip();
      toast('工具确认已' + (on ? '打开' : '关闭') + '，重启 Pi 生效');
    });
    $('allowAll').addEventListener('click', function () { setAllApprovals(false); });
    $('approveAll').addEventListener('click', function () { setAllApprovals(true); });
    var thinkDefaultSel = $('thinkDefault');
    if (thinkDefaultSel) thinkDefaultSel.addEventListener('change', function (e) { savePiPref('think_default', e.target.value || ''); toast('默认思考强度已保存'); });
    $('applyPiSettings').addEventListener('click', function () { closeSettings(); restartRpc(); toast('正在按新设置重启 Pi…'); });
    $('editAppendPrompt').addEventListener('click', function () { closeSettings(); openConfigEditor('APPEND_SYSTEM.md', '追加提示词', '写在这里的话会追加到 Pi 的系统提示词，对每轮生效。'); });
    $('editAgents').addEventListener('click', function () { closeSettings(); openConfigEditor('AGENTS.md', '全局 AGENTS.md', 'Pi 的用户级长期说明，放在 ~/.pi/agent/AGENTS.md。'); });
    var editMemoryBtn = $('editMemory');
    if (editMemoryBtn) editMemoryBtn.addEventListener('click', function () { closeSettings(); openConfigEditor('MEMORY.md', '长期记忆', '放在 ~/.pi/agent/MEMORY.md。每轮作为参考数据注入；留空即关闭。'); });
    $('openGithub').addEventListener('click', function () { try { bridge.openUrl('https://github.com/sovoyf999/pi-desktop'); } catch (e) {} });
    Array.prototype.forEach.call(document.querySelectorAll('[data-accent]'), function (b) {
      b.addEventListener('click', function () { applyAccent(b.getAttribute('data-accent')); toast('强调色已切换'); });
    });
    $('compactMode').addEventListener('click', function () { applyCompact(!switchOn($('compactMode'))); });
    $('setModelRow').addEventListener('click', function () { closeSettings(true); openSheet(); });
    $('usageScrim').addEventListener('click', closeUsage);
    $('usageClose').addEventListener('click', closeUsage);
    $('usageRefresh').addEventListener('click', function () { loadUsage(); loadUsageHistory(); });
    if ($('usageExport')) $('usageExport').addEventListener('click', exportUsageCsv);
    $('bookmarkScrim').addEventListener('click', closeBookmarks);
    $('bookmarkClose').addEventListener('click', function () { closeBookmarks(); });
    $('drawerProjects').addEventListener('click', openProjects);
    $('projectScrim').addEventListener('click', closeProjectSheet);
    $('projectClose').addEventListener('click', function () { closeProjectSheet(); });
    $('drawerSettings').addEventListener('click', openSettings);
    $('settingsScrim').addEventListener('click', closeSettings);
    $('settingsClose').addEventListener('click', closeSettings);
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
    });
    if ($('accentWheelClose')) $('accentWheelClose').addEventListener('click', window.piCloseAccentWheel);
    if ($('accentWheelSheet')) $('accentWheelSheet').addEventListener('click', function (e) {
      if (e.target === this) window.piCloseAccentWheel();
    });
    if ($('setMultiAgent')) $('setMultiAgent').addEventListener('click', function () {
      var on = !switchOn(this);
      setSwitch(this, on);
      try { localStorage.setItem('pi.multiAgent', on ? '1' : '0'); } catch (e) {}
      try { if (bridge && bridge.setPiPref) bridge.setPiPref('subagent_mode', on ? '1' : '0'); } catch (e) {}
      toast('子代理模式已' + (on ? '开启' : '关闭') + '，重启 Pi 生效');
    });
    if ($('setExtIsolation')) $('setExtIsolation').addEventListener('click', function () {
      var on = !switchOn(this);
      setSwitch(this, on);
      try { if (bridge && bridge.setPiPref) bridge.setPiPref('ext_isolation', on ? '1' : '0'); } catch (e) {}
      toast('扩展隔离已' + (on ? '开启' : '关闭') + '，重启 Pi 生效');
    });
    var ctxSlider = $('setCtxThreshold');
    if (ctxSlider) {
      var ctxPaint = 0;
      ctxSlider.addEventListener('pointerdown', function () { ctxDragging = true; });
      ctxSlider.addEventListener('touchstart', function () { ctxDragging = true; }, { passive: true });
      ctxSlider.addEventListener('input', function () {
        ctxDragging = true;
        var v = parseInt(this.value, 10) || 90;
        // Coalesce the label paint; rebuilding it per pixel made the row jump.
        if (!ctxPaint) ctxPaint = requestAnimationFrame(function () {
          ctxPaint = 0;
          if ($('setCtxVal')) $('setCtxVal').textContent = (parseInt(ctxSlider.value, 10) || 90) + '%';
        });
      });
      var ctxEnd = function () {
        ctxDragging = false;
        var v = parseInt(ctxSlider.value, 10) || 90;
        if ($('setCtxVal')) $('setCtxVal').textContent = v + '%';
        try { localStorage.setItem('pi.ctxCompact', String(v)); } catch (e) {}
      };
      ['pointerup', 'touchend', 'touchcancel', 'change', 'blur'].forEach(function (ev) {
        ctxSlider.addEventListener(ev, ctxEnd);
      });
    }
    if ($('setPermLevels')) $('setPermLevels').addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-perm]') : null;
      if (!b) return;
      try { if (window.piSetPermissionLevel) window.piSetPermissionLevel(b.getAttribute('data-perm')); } catch (e) {}
      applyAccessChip();
      refreshOldSettings();
      toast('权限等级已切换，重启 Pi 生效');
    });
    $('themeLight').addEventListener('click', function () { applyTheme(true); });
    $('themeDark').addEventListener('click', function () { applyTheme(false); });
    var themeAutoBtn = $('themeAuto');
    if (themeAutoBtn) themeAutoBtn.addEventListener('click', function () { applyTheme('system'); });
    function bindScale(id, n) {
      var b = $(id);
      if (b) b.addEventListener('click', function () { applyUiScale(n, true); refreshUiScalePills(); });
    }
    bindScale('uiScaleSmall', 90); bindScale('uiScaleNormal', 100); bindScale('uiScaleBig', 110);
    [['motionAuto', 'system'], ['motionOn', 'on'], ['motionOff', 'off']].forEach(function (m) {
      var b = $(m[0]);
      if (b) b.addEventListener('click', function () { applyMotion(m[1]); });
    });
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
    if (usageRow) usageRow.addEventListener('click', function () { closeSettings(); openUsage(); });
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
    $('keys').addEventListener('click', function (ev) {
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

  function setTermFont(n) {
    n = Math.max(9, Math.min(22, n));
    try { localStorage.setItem('pi.fontSize', String(n)); } catch (e) {}
    if (S.term) { S.term.options.fontSize = n; fitTerm(); }
  }

  // ---------------- native callbacks ----------------
  window.piBoot = function (msg) {
    if (!msg) return;
    setStatus('busy', msg);
    if (S.mode === 'chat') addBootNotice(msg);
  };

  window.piFit = function () {
    if (S.mode === 'terminal') fitTerm();
  };

  window.piVoice = function (text, final) {
    var t = String(text || '');
    input.value = voiceBase + (voiceBase && t && !/[\s]$/.test(voiceBase) ? ' ' : '') + t;
    autoGrow();
    updateSendBtn();
    if (final) { stopVoiceUi(); input.focus(); }
  };
  window.piVoiceError = function (msg) {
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
  window.piImage = function (b64, mime, name) {    if (!b64) return;
    if (!S.images) S.images = [];
    S.images.push({ data: b64, mimeType: mime || 'image/jpeg', name: name || 'photo.jpg' });
    renderAttachChips();
  };

  // Native picker result: [{name,mime,size,data(base64)}].
  window.piPickedFiles = function (b64) {
    var arr = [];
    try { arr = JSON.parse(b64decodeUtf8(b64)); } catch (e) { arr = []; }
    if (!Array.isArray(arr) || !arr.length) return;
    if (!S.images) S.images = [];
    arr.forEach(function (f) {
      if (!f || !f.data) return;
      if (/^image\//.test(String(f.mime || ''))) {
        S.images.push({ data: f.data, mimeType: f.mime, name: f.name || '', size: f.size || 0 });
        return;
      }
      var r = {};
      try { r = JSON.parse(bridge.importFile(f.name || 'file', f.data) || '{}'); } catch (e) {}
      if (r.ok) {
        input.value = (input.value ? input.value + ' ' : '') + '@' + r.path + ' ';
        autoGrow();
        updateSendBtn();
      } else {
        toast(r.error || '导入失败');
      }
    });
    renderAttachChips();
    updateSendBtn();
    toast('已加入 ' + arr.length + ' 个附件');
  };

  window.piFocus = function () {
    if (S.term) { try { S.term.focus(); } catch (e) { } }
  };

  window.piWriteMany = function (arr) {
    if (!S.term || !arr) return;
    for (var i = 0; i < arr.length; i++) {
      try { S.term.write(b64decodeUtf8(arr[i])); } catch (e) { }
    }
  };
  window.piWrite = function (b64) {
    window.piWriteMany([b64]);
  };

  window.piState = function (state, detail) {
    if (state === 'running') {
      S.ttyRunning = true;
    } else if (state === 'exited' || state === 'error') {
      S.ttyRunning = false;
      if (S.mode === 'terminal') {
        addNotice('终端进程已退出' + (detail ? '（' + detail + '）' : ''));
        setStatus('err', '终端已退出');
      }
    }
  };

  // ---- parallel slots: native callbacks are tagged with a slot index ----
  window.piSlotBoot = function (slot, msg) {
    if (!msg) return;
    withSlotContext(slot, function () {
      if (clampSlot(slot) === activeSlot) setStatus('busy', msg);
      if (S.mode === 'chat') addBootNotice(msg);
    });
  };

  window.piSlotState = function (slot, state, detail) {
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
            sendCmdTo(slot, 'prompt', { message: pend.text, images: pend.images }, function (r) {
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
        setStatus('err', '聊天进程已退出');
        var er = document.createElement('div');
        er.className = 'card-error';
        er.textContent = 'Pi 聊天进程已退出' + (detail ? '（' + detail + '）' : '') + '\n可以点右上角菜单 → 刷新连接，或打开终端查看。';
        chat.appendChild(er);
        scrollBottom(true);
      } else if (state === 'error') {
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
        setStatus('err', '启动失败');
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

  window.piSlotLog = function (slot, line) {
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
  window.piRpcState = function (state, detail) { window.piSlotState(0, state, detail); };
  window.piRpcLog = function (line) { window.piSlotLog(0, line); };

  window.piAuthLine = piAuthLine;
  window.piAuthState = piAuthState;

  var dlgResolve = null;
  function closeDlg(value) {
    $('dlgScrim').classList.add('hidden');
    $('dlgBox').classList.add('hidden');
    var r = dlgResolve;
    dlgResolve = null;
    if (r) r(value);
  }
  function piAsk(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      if (dlgResolve) closeDlg(null);
      dlgResolve = resolve;
      $('dlgTitle').textContent = opts.title || '提示';
      $('dlgMsg').textContent = opts.message || '';
      $('dlgMsg').classList.toggle('hidden', !opts.message);
      var inp = $('dlgInput');
      inp.classList.toggle('hidden', !opts.input);
      inp.value = opts.value || '';
      $('dlgOk').textContent = opts.ok || '确定';
      $('dlgOk').classList.toggle('danger', !!opts.danger);
      $('dlgScrim').classList.remove('hidden');
      $('dlgBox').classList.remove('hidden');
      if (opts.input) setTimeout(function () { try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }, 80);
    });
  }
  function piConfirm(message, okText, danger) {
    return piAsk({ message: message, ok: okText || '确定', danger: danger }).then(function (v) { return v === true; });
  }
  function piPrompt(message, value, okText) {
    return piAsk({ message: message, input: true, value: value || '', ok: okText || '确定' }).then(function (v) { return v == null ? null : v; });
  }

  window.piBack = function () {
    function open(id) { var el = $(id); return el && !el.classList.contains('hidden'); }
    try { if (window.piCloseGlassEditor && window.piCloseGlassEditor()) return true; } catch (e) {}
    try { if (window.piCloseAccentWheel && window.piCloseAccentWheel()) return true; } catch (e) {}
    if (open('dlgBox')) { closeDlg(null); return true; }
    // 弹层从上到下，一层一层退，最后才离开应用
    if (open('extuiSheet')) { respondExt({ cancelled: true }); return true; }
    if (open('configSheet')) { closeConfigEditor(); return true; }
    if (open('loginSheet')) { if (S.authActive) cancelAuth(); else closeLogin(); return true; }
    // Sheets opened on top of settings must close first, or Back would close
    // the settings page underneath and strand the sheet over the chat.
    if (open('storageSheet')) { closeStorage(); return true; }
    if (open('helpSheet')) { closeHelp(); return true; }
    if (open('miuixSettingsRoot')) { closeSettings(); return true; }
    if (open('settingsSheet')) { closeSettings(); return true; }
    if (open('plusSheet')) { closePlus(); return true; }
    if (open('searchSheet')) { closeSearch(); return true; }
    if (open('librarySheet')) { closeLibrary(); return true; }
    if (open('extSheet')) { closeExtensions(); return true; }
    if (open('diagSheet')) { closeDiagnostics(); return true; }
    if (open('thinkSheet')) { closeThinkSheet(); return true; }
    if (open('lineageSheet')) { closeLineage(); return true; }
    if (open('forkSheet')) { closeFork(); return true; }
    if (open('schedSheet')) { closeSchedules(); return true; }
    if (open('bookmarkSheet')) { closeBookmarks(); return true; }
    if (open('usageSheet')) { closeUsage(); return true; }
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

  window.piSlotRpc = function (slot, b64) {
    slot = clampSlot(slot);
    var text;
    try { text = b64decodeUtf8(b64); } catch (e) { return; }
    var rec;
    try { rec = JSON.parse(text); } catch (e) {
      withSlotContext(slot, function () { addNotice('无法解析 Pi 输出：' + text.slice(0, 120)); });
      return;
    }
    withSlotContext(slot, function () { handleRecord(rec, slot); });
    renderSlotChipsIfChanged();
  };

  // Batched path: native flushes every ~16ms so streaming does not cross the
// WebView bridge once per token. One slot context switch per batch.
  window.piSlotRpcMany = function (slot, arr) {
    slot = clampSlot(slot);
    if (!arr || !arr.length) return;
    var any = false;
    withSlotContext(slot, function () {
      for (var i = 0; i < arr.length; i++) {
        var b = arr[i];
        if (!b) continue;
        var text;
        try { text = b64decodeUtf8(b); } catch (e) { continue; }
        var rec;
        try {
          rec = JSON.parse(text);
        } catch (e) {
          try { addNotice('无法解析 Pi 输出：' + String(text).slice(0, 120)); } catch (e2) {}
          continue;
        }
        try { handleRecord(rec, slot); any = true; } catch (e3) {}
      }
    });
    if (any) renderSlotChipsIfChanged();
  };

  // Legacy entry point: native builds that do not tag the slot fall back to slot 0.
  window.piRpc = function (b64) { window.piSlotRpc(0, b64); };

  // Safe bridge for sibling modules (for example extras.js sending `compact`).
  // It never exposes credentials; it only queues a normal RPC command.
  window.piSendCmd = sendCmd;

  // ---------------- boot ----------------
  wire();
  installNativeDockWatch();
  if (bridge) {
    var ws = '';
    try { ws = bridge.workspacePath(); } catch (e) { }
    if (ws) {
      $('workspacePath').textContent = ws;
      var parts = ws.split('/');
      $('subtitle').textContent = parts[parts.length - 1] || 'workspace';
    }
    try {
      var ver = bridge.versionName ? bridge.versionName() : '';
      if (ver) {
        var dv = $('drawerVersion'); if (dv) dv.textContent = '本地运行 · v' + ver;
        var sv = $('settingsVersion'); if (sv) sv.textContent = 'Pi Desktop ' + ver + ' · Pi 1.9.1';
        var av = $('aboutVersion'); if (av) av.textContent = ver + ' · 本地执行 · 不上传文件';
      }
    } catch (e) {}
    var showOnboarding = false;
    try { showOnboarding = !!(bridge.needsOnboarding && bridge.needsOnboarding()); } catch (e) {}
    setStatus('busy', showOnboarding ? '等待设置' : '正在启动 Pi…');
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
      else { try { syncNativeDock(); } catch (e) {} }
    });
    watchSystemTheme();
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
    try { applyMotion(currentMotion()); } catch (e) {}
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
      setTimeout(function () { try { startRpc(); } catch (e) {} }, 90);
      setTimeout(enforceThink, 2700);
    }
  } else {
    setStatus('err', '预览模式：未连接 Android 运行时');
    setSendStop(false);
  }
})();