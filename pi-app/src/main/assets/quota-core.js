/* quota-core.js — 套餐预设与余额卡片的纯逻辑层。
   不碰 DOM/桥；Node 契约测试（tools/verify-quota-unit.mjs）用 vm 执行。
   只做公开 HTTP 接口的 URL 拼装/响应解析；不记任何 Key。 */
(function (root, factory) {
  root.PiQuotaCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * 套餐预设：专属端点 + 默认模型清单 + 余额查询端点。
   * 预设只负责填表单，保存仍走用户可见的自定义接口流程。
   * quota.kind:
   *   'moonshot' → GET {base}/v1/users/me/balance，Authorization: Bearer
   *   'minimax'  → GET {base}/v1/payin/get_balance?api_key=...（Minimax 公开余额接口）
   *   'openrouter' → GET https://openrouter.ai/api/v1/credits，Bearer
   * 查不到 / Key 无效一律如实返回「不支持 / 查询失败」，不编数字。
   */
  var PLAN_PRESETS = [
    {
      id: 'kimi-code-plan', name: 'Kimi Code Plan',
      baseUrl: 'https://api.moonshot.cn/v1', api: 'openai-completions', authHeader: true,
      models: ['kimi-k2-turbo-preview', 'kimi-k2-thinking', 'kimi-for-coding'],
      quota: { kind: 'moonshot', url: 'https://api.moonshot.cn/v1/users/me/balance' },
    },
    {
      id: 'minimax-coding-plan', name: 'MiniMax Coding Plan',
      baseUrl: 'https://api.minimaxi.com/v1', api: 'openai-completions', authHeader: true,
      models: ['MiniMax-M2.1', 'MiniMax-M2.1-Lightning', 'MiniMax-M2'],
      quota: { kind: 'minimax', url: 'https://api.minimaxi.com/v1/payin/get_balance' },
    },
    {
      id: 'openrouter-credits', name: 'OpenRouter（额度查询）',
      baseUrl: 'https://openrouter.ai/api/v1', api: 'openai-completions', authHeader: true,
      models: [],
      quota: { kind: 'openrouter', url: 'https://openrouter.ai/api/v1/credits' },
    },
  ];

  function planPreset(id) {
    return PLAN_PRESETS.filter(function (p) { return p.id === id; })[0] || null;
  }

  /** 余额请求 URL：只有 minimax 需要把 key 放 query；其余走 Bearer。 */
  function quotaRequest(provider, key) {
    var p = planPreset(provider);
    if (!p || !p.quota || !key) return null;
    var q = p.quota;
    var url = q.url;
    if (q.kind === 'minimax') url += (url.indexOf('?') >= 0 ? '&' : '?')
      + 'api_key=' + encodeURIComponent(key);
    return { kind: q.kind, url: url, bearer: q.kind !== 'minimax', key: key };
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  /** 解析余额响应，统一成 { currency, total, used, remaining }；解析不了返回 null。 */
  function parseQuota(kind, body) {
    var d;
    try { d = typeof body === 'string' ? JSON.parse(body) : body; } catch (e) { return null; }
    if (!d || typeof d !== 'object') return null;
    // 不同厂商的字段名都不一样；按公开文档逐个试，取到数字就返回。
    var inner = d.data && typeof d.data === 'object' ? d.data : d;
    var total = num(d.total_balance != null ? d.total_balance : (inner.total != null ? inner.total : d.total));
    var used = num(d.used_balance != null ? d.used_balance : (inner.used != null ? inner.used : d.used));
    var remain = num(d.remaining_balance != null ? d.remaining_balance
      : inner.balance != null ? inner.balance
      : inner.credits != null ? inner.credits
      : inner.remaining != null ? inner.remaining
      : d.balance != null ? d.balance
      : d.credits != null ? d.credits : d.remaining);
    var currency = d.currency || inner.currency || 'USD';
    if (remain == null && total != null && used != null) remain = total - used;
    if (remain == null) return null;
    return { currency: String(currency).toUpperCase(), total: total, used: used, remaining: remain };
  }

  /** 把 usageHistory.byModel（provider/model → [in,out,cacheRead,cacheWrite]）聚合为厂商花费卡。 */
  function providerSpendCards(byModel) {
    var out = [];
    if (!byModel || typeof byModel !== 'object') return out;
    Object.keys(byModel).forEach(function (key) {
      var v = byModel[key] || [];
      var tokens = (Number(v[0]) || 0) + (Number(v[1]) || 0)
        + (Number(v[2]) || 0) + (Number(v[3]) || 0);
      if (tokens <= 0) return;
      var slash = key.indexOf('/');
      var provider = slash > 0 ? key.slice(0, slash) : '本地模型';
      var found = null;
      for (var i = 0; i < out.length; i++) if (out[i].provider === provider) found = out[i];
      if (!found) out.push(found = { provider: provider, models: 0, tokens: 0 });
      found.models++;
      found.tokens += tokens;
    });
    out.sort(function (a, b) { return b.tokens - a.tokens; });
    return out.slice(0, 8);
  }

  return {
    PLAN_PRESETS: PLAN_PRESETS,
    planPreset: planPreset,
    quotaRequest: quotaRequest,
    parseQuota: parseQuota,
    providerSpendCards: providerSpendCards,
  };
});