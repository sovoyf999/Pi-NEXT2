/* sched-core.js — 定时任务与聊天队列的纯逻辑层。
   不碰 DOM/桥；Node 契约测试（tools/verify-schedule-unit.mjs）用 vm 执行。
   ScheduleReceiver.kt 的去重/停用判断与本文件语义一致。 */
(function (root, factory) {
  root.PiSchedCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** HH:MM 合法性。 */
  function validTime(t) {
    var m = String(t || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return false;
    var h = parseInt(m[1], 10), mm = parseInt(m[2], 10);
    return h >= 0 && h <= 23 && mm >= 0 && mm <= 59;
  }

  /** 归一化任务项：enabled 缺省 true；time 非法返回 null。 */
  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = String(raw.id || '').trim();
    var time = String(raw.time || '').trim();
    var prompt = String(raw.prompt || '').trim();
    if (!id || !validTime(time) || !prompt) return null;
    return {
      id: id, time: time, prompt: prompt,
      enabled: raw.enabled !== false,
      last: String(raw.last || ''),
    };
  }

  /** 到点触发去重键：同一 id 同一分钟只跑一次（闹钟重投/开机重放不双发）。 */
  function runKey(id, date) {
    var d = date || new Date();
    return String(id) + '@' + d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()
      + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /** 是否应当触发：启用 + 时间匹配 + 本分钟未跑过。 */
  function shouldFire(item, now, busy) {
    var it = normalizeItem(item);
    if (!it || !it.enabled) return false;
    var d = now || new Date();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    if (it.time !== hh + ':' + mm) return false;
    if (it.last === runKey(it.id, d)) return false;
    if (busy) return false; // 上一轮没跑完：跳过本次，不叠加
    return true;
  }

  /** 下一次每日触发的毫秒时间戳（今天已过则明天）。非法时间返回 0。 */
  function nextTrigger(time, nowMs) {
    if (!validTime(time)) return 0;
    var parts = time.split(':');
    var d = new Date(nowMs || Date.now());
    d.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
    if (d.getTime() <= (nowMs || Date.now())) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  // ---- 聊天队列持久化 ----
  // 每个槽位一份 localStorage 记录：{ items: [{text, images, state}], v: 1 }
  // state: 'queued'（未发送）| 'inFlight'（已交给 RPC，结果未知）。
  // 崩溃恢复时 inFlight 项不自动补投——标成 'maybe'，让用户决定。

  var QUEUE_VERSION = 1;

  function serializeQueue(items) {
    var out = [];
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var text = String(it.text || '');
      if (!text && !(it.images && it.images.length)) return;
      out.push({
        text: text,
        images: Array.isArray(it.images) ? it.images.slice(0, 9) : [],
        state: it.state === 'inFlight' ? 'inFlight' : 'queued',
      });
    });
    return JSON.stringify({ v: QUEUE_VERSION, items: out.slice(0, 50) });
  }

  /** 反序列化 + 崩溃恢复：inFlight → maybe（可能已发送，不自动补投）。 */
  function deserializeQueue(json) {
    var parsed;
    try { parsed = JSON.parse(String(json || '')); } catch (e) { return []; }
    if (!parsed || parsed.v !== QUEUE_VERSION || !Array.isArray(parsed.items)) return [];
    var out = [];
    parsed.items.slice(0, 50).forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var text = String(it.text || '');
      var images = Array.isArray(it.images) ? it.images : [];
      if (!text && !images.length) return;
      out.push({
        text: text, images: images,
        state: it.state === 'inFlight' ? 'maybe' : 'queued',
      });
    });
    return out;
  }

  return {
    validTime: validTime,
    normalizeItem: normalizeItem,
    runKey: runKey,
    shouldFire: shouldFire,
    nextTrigger: nextTrigger,
    serializeQueue: serializeQueue,
    deserializeQueue: deserializeQueue,
    QUEUE_VERSION: QUEUE_VERSION,
  };
});