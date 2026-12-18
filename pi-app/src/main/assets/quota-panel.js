/* quota-panel.js — 套餐预设入口 + 用量页厂商额度/消费卡片。
   依赖 quota-core.js（纯逻辑）与 AndroidBridge；所有文本走 textContent。 */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function core() { return window.PiQuotaCore || null; }
  function toast(m) { try { if (window.piToast) window.piToast(m); } catch (e) {} }

  function call(fn, payload) {
    var ab = window.AndroidBridge;
    if (!ab || typeof ab[fn] !== 'function') return { ok: false, error: '接口未连接' };
    try { return JSON.parse(ab[fn](payload) || '{}'); } catch (e) { return { ok: false, error: e.message }; }
  }

  // 异步额度查询回来时按厂商 id 找回那一行；重绘后旧行自然作废。
  var quotaRows = Object.create(null);
  var quotaCache = Object.create(null);
  window.piQuotaResult = function (e) {
    // 原生回来的是 { provider, result }：按厂商 id 找回那一行，并发查询也不会串。
    if (!e || typeof e !== 'object') return;
    var id = String(e.provider || '');
    var r = e.result;
    var slot = quotaRows[id];
    if (!slot) return;
    delete quotaRows[id];
    if (typeof slot.show === 'function') {
      try { slot.show(r && typeof r === 'object' ? r : null); } catch (err) {}
    }
  };

  /** 登录页：给 KEY_PROVIDERS 里的套餐项加「用专属端点新建」按钮。 */
  function wirePlanPresets() {
    var host = $('pvPlanPresets');
    var c = core();
    if (!host || !c || host._piPlanBound) return;
    host._piPlanBound = true;
    c.PLAN_PRESETS.forEach(function (p) {
      var b = document.createElement('button');
      b.className = 'plan-preset';
      b.type = 'button';
      b.textContent = p.name + ' · 用专属端点新建';
      b.addEventListener('click', function () {
        // 复用自定义接口表单：填好端点/协议/模型清单，用户只需粘 Key 后保存。
        if (!window.piOpenProviderEditor) { toast('请打开接口面板后再试'); return; }
        window.piOpenProviderEditor({
          name: p.name,
          url: p.baseUrl,
          api: p.api,
          models: p.models.join('\n'),
        });
        toast('已填入 ' + p.name + ' 的专属端点与模型，粘上套餐 Key 保存即可');
      });
      host.appendChild(b);
    });
  }

  /** 用量页：厂商余额卡（能查的厂商查公开接口）+ 本地按厂商消费卡。 */
  function renderQuotaCards() {
    var host = $('quotaCards');
    var c = core();
    if (!host || !c) return;
    host.innerHTML = '';
    var ab = window.AndroidBridge;
    var using = '';
    try { using = JSON.parse(ab && ab.getAgentSettings ? ab.getAgentSettings() : '{}').defaultProvider || ''; } catch (e) {}

    var titles = document.createElement('div');
    titles.className = 'quota-card-title';
    titles.textContent = '厂商额度';
    host.appendChild(titles);

    // 可查余额的内置预设（只对当前正在使用的厂商发请求，不遍历全部 Key）。
    var preset = c.planPreset(using);
    if (preset && preset.quota && ab && typeof ab.queryProviderQuota === 'function') {
      var req = c.quotaRequest(preset.id, '');
      var row = document.createElement('div');
      row.className = 'quota-balance-row';
      row.textContent = preset.name + ' · 查询中…';
      host.appendChild(row);
      // 额度查询要发 HTTPS 请求（最长 8 秒），必须走异步，否则进入用量页就卡死。
      var showQuota = function (r) {
        if (!r || !r.ok) {
          row.textContent = preset.name + ' · ' + ((r && r.error) || '查询失败');
          return;
        }
        var q = c.parseQuota(req.kind, r.body);
        row.textContent = preset.name + ' · ' + (q
          ? (q.currency + ' ' + Number(q.remaining).toFixed(2) + ' 可用'
            + (q.total != null ? ' / ' + Number(q.total).toFixed(2) : ''))
          : '余额格式无法识别（接口可用，字段未知）');
      };
      var payload = JSON.stringify({ provider: preset.id, url: req.url, bearer: req.bearer });
      // 用量页重绘很频繁；同一厂商 60 秒内只真发一次请求，其余用上次的结果。
      var now = Date.now();
      var cached = quotaCache[preset.id];
      if (cached && now - cached.at < 60000) {
        showQuota(cached.result);
      } else if (ab.queryProviderQuotaAsync) {
        quotaRows[preset.id] = { row: row, show: function (r) { quotaCache[preset.id] = { at: Date.now(), result: r }; showQuota(r); } };
        try { ab.queryProviderQuotaAsync(payload); } catch (e) {
          delete quotaRows[preset.id];
          showQuota({ ok: false, error: e && e.message ? e.message : '查询失败' });
        }
      } else {
        showQuota(call('queryProviderQuota', payload));
      }
    } else {
      var hint = document.createElement('div');
      hint.className = 'quota-balance-row';
      hint.textContent = using && !preset
        ? '当前厂商 ' + using + ' 没有公开额度接口，下面显示本地统计'
        : '未选择支持额度查询的厂商，下面显示本地统计';
      host.appendChild(hint);
    }

    // 本地按厂商消费：usageHistory 已有 byModel，零网络。
    var spendHost = document.createElement('div');
    spendHost.className = 'quota-spend';
    host.appendChild(spendHost);
    // 用量历史统计要扫会话文件，绝不能在 JS 线程同步等它；这里只从共享缓存读，
    // app.js 的 usageHistoryAsync 回调会更新缓存并重画消费卡。
    var h = window.piUsageHistoryShared && window.piUsageHistoryShared(14);
    var byModel = h && h.byModel;
    var hist = {};
    if (Array.isArray(byModel)) {
      // usageHistory 返回的是 [{key,input,output,cacheRead,cacheWrite,tokens}]，
      // providerSpendCards 收的是 {key:[in,out,cacheRead,cacheWrite]}。
      byModel.forEach(function (x) {
        if (x && typeof x.key === 'string') hist[x.key] = [x.input, x.output, x.cacheRead, x.cacheWrite];
      });
    } else if (byModel && typeof byModel === 'object') {
      hist = byModel;
    }
    var cards = c.providerSpendCards(hist);
    if (!cards.length) {
      var empty = document.createElement('div');
      empty.className = 'quota-balance-row';
      empty.textContent = '本地还没有用量记录';
      spendHost.appendChild(empty);
      return;
    }
    cards.forEach(function (it) {
      var card = document.createElement('div');
      card.className = 'quota-spend-card';
      var n = document.createElement('b'); n.textContent = it.provider;
      var t = document.createElement('span');
      t.textContent = it.models + ' 个模型 · ' + it.tokens.toLocaleString() + ' tokens';
      card.appendChild(n); card.appendChild(t);
      spendHost.appendChild(card);
    });
  }

  function wire() {
    if (!window.piSetQuotaCards) {
      // usage 页每次重绘后由 app.js 调一次；这里也做一次 DOM 监听兜底。
      window.piSetQuotaCards = renderQuotaCards;
    }
    wirePlanPresets();
    // 只盯 usageBody 自己的子树。#quotaCards 是 usageBody 的兄弟节点，
    // 而 renderQuotaCards() 会重写 #quotaCards —— 如果这里观察 body 的 subtree，
    // 每次重绘都会再触发一次渲染，变成永远不结束的自激循环（页面不再空闲）。
    var usageBody = $('usageBody');
    if (usageBody) {
      var refreshTimer = 0;
      var observer = new MutationObserver(function () {
        wirePlanPresets();
        if (usageBody.classList.contains('hidden')) return;
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(function () {
          if (!usageBody.classList.contains('hidden')) renderQuotaCards();
        }, 120);
      });
      observer.observe(usageBody, { childList: true, subtree: true });
    }
  }

  window.piRefreshQuota = renderQuotaCards;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();