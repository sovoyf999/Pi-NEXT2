/* system-core.js — 系统面板的纯逻辑层：命令白名单、batterystats 解析、
   /proc/meminfo 解析、输出截断与定时任务文案。不碰 DOM/桥。
   Node 契约测试（tools/verify-system-unit.mjs）用 vm 加载。
   ShizukuBridge.kt 的白名单与截断语义与本文件一致。 */
(function (root, factory) {
  root.PiSystemCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_OUTPUT = 256 * 1024;

  /**
   * 特权命令白名单：只读查询类 + 用户确认后的受控输入。
   * 任何不在表里的命令一律拒绝；表里只列前缀，参数由调用方校验。
   */
  var ALLOWED_PREFIXES = [
    'pm list packages', 'pm path ', 'pm dump ',
    'dumpsys ', 'settings get ', 'logcat -d',
    'screencap -p ', 'input ',
  ];

  function commandAllowed(cmd) {
    var c = String(cmd || '').trim();
    if (!c || c.length > 512) return false;
    if (/[;&|`$<>\\]/.test(c)) return false; // 不给 shell 元字符留口
    for (var i = 0; i < ALLOWED_PREFIXES.length; i++) {
      if (c.indexOf(ALLOWED_PREFIXES[i]) === 0) return true;
    }
    return false;
  }

  function truncateOutput(text, max) {
    var s = String(text == null ? '' : text);
    var lim = max || MAX_OUTPUT;
    if (s.length <= lim) return { text: s, truncated: false };
    return { text: s.slice(0, lim) + '\n…（输出过长，已截断）', truncated: true };
  }

  /**
   * 解析 /proc/meminfo：返回 { total, available, used }（KB）。
   * 用 MemAvailable（不是 MemFree），与 cc-mem 的判读口径一致。
   */
  function parseMeminfo(text) {
    var map = {};
    String(text || '').split('\n').forEach(function (line) {
      var m = line.match(/^([A-Za-z_()]+):\s+(\d+)(?:\s+kB)?/);
      if (m) map[m[1]] = Number(m[2]);
    });
    var total = map.MemTotal || 0;
    var avail = map.MemAvailable != null ? map.MemAvailable : (map.MemFree || 0);
    return { total: total, available: avail, used: Math.max(0, total - avail), source: 'proc' };
  }

  /**
   * 无 Shizuku 时的本地耗电估算：只有电压/电量/电流瞬时采样，没有历史。
   * 如实标 estimate=true，不冒充精确统计。
   */
  function estimateBattery(sample) {
    var s = sample || {};
    var pct = isFinite(Number(s.level)) ? Math.max(0, Math.min(100, Number(s.level))) : null;
    var voltageMv = isFinite(Number(s.voltage)) ? Number(s.voltage) : 0;
    var currentUa = isFinite(Number(s.current)) ? Number(s.current) : 0;
    var tempC = isFinite(Number(s.temperature)) ? Number(s.temperature) / 10 : null;
    var watts = (voltageMv > 0 && currentUa !== 0) ? Math.abs(voltageMv * currentUa / 1e9) : null;
    return {
      estimate: true, level: pct, voltageMv: voltageMv || null,
      temperatureC: tempC, watts: watts,
      note: watts == null ? '无电流读数，只能显示电量' : '瞬时功耗估算，非历史统计',
    };
  }

  /**
   * 解析 `dumpsys batterystats` 里本应用 uid 的耗电段：
   *   汇总行形如 `Uid u0a123: 123.4 mAh` 或 `Estimated power use (mAh): ... Uid u0a123: 1.23`
   * 取不到就返回 null（如实显示不可用）。
   */
  function parseBatteryStats(text, uid) {
    var s = String(text || '');
    var u = Number(uid);
    if (!s || !isFinite(u)) return null;
    var m = s.match(new RegExp('\\bUid\\s+u0a' + (u - 10000) + '\\s*:\\s*([0-9.]+)\\s*(mAh)?'));
    if (!m) m = s.match(new RegExp('\\bUid\\s+u' + u + '\\s*:\\s*([0-9.]+)\\s*(mAh)?'));
    if (!m) return null;
    var mah = Number(m[1]);
    if (!isFinite(mah)) return null;
    return { estimate: false, mAh: mah, uid: u, source: 'shizuku' };
  }

  /** 通知栏工作文案：会话数/排队数。 */
  function workNotificationText(state) {
    var s = state || {};
    var running = Number(s.running) || 0;
    var queued = Number(s.queued) || 0;
    var parts = [];
    if (running > 0) parts.push(running + ' 个会话运行中');
    if (queued > 0) parts.push(queued + ' 条排队');
    if (!parts.length) parts.push('空闲');
    return parts.join(' · ');
  }

  return {
    MAX_OUTPUT: MAX_OUTPUT,
    ALLOWED_PREFIXES: ALLOWED_PREFIXES,
    commandAllowed: commandAllowed,
    truncateOutput: truncateOutput,
    parseMeminfo: parseMeminfo,
    estimateBattery: estimateBattery,
    parseBatteryStats: parseBatteryStats,
    workNotificationText: workNotificationText,
  };
});