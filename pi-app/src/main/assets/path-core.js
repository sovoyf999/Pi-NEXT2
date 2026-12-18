/* path-core.js — 路径/压缩包/本地接口校验的纯逻辑层。
   不碰 DOM/桥；Node 契约测试（tools/verify-path-unit.mjs）用 vm 加载。
   WebBridge.extractArchive 与 MediaServer 的判定与本文件语义一致。 */
(function (root, factory) {
  root.PiPathCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PER_ENTRY = 64 * 1024 * 1024;
  var TOTAL_LIMIT = 300 * 1024 * 1024;
  var MAX_ENTRIES = 2000;
  var RATIO_LIMIT = 100;

  /** 压缩包条目名是否不安全（绝对路径、盘符、.. 段）。 */
  function unsafeEntryName(name) {
    var n = String(name || '');
    if (!n) return true;
    n = n.replace(/\\/g, '/');
    if (n.charAt(0) === '/' || n.indexOf(':') >= 0) return true;
    var segs = n.split('/');
    for (var i = 0; i < segs.length; i++) if (segs[i] === '..') return true;
    return false;
  }

  /** 单个条目的压缩炸弹判定：声明大小或压缩比越界都拒绝。 */
  function entryBomb(size, packed) {
    var s = Number(size) || 0;
    var p = Number(packed) || 0;
    if (s > PER_ENTRY) return true;
    if (s > 1024 * 1024 && p > 0 && s / p > RATIO_LIMIT) return true;
    return false;
  }

  /** 条目数上限。 */
  function tooManyEntries(count) {
    return (Number(count) || 0) > MAX_ENTRIES;
  }

  /** 解压累计预算：返回 'ok' | 'total' | 'entry'。 */
  function budgetState(total, written, delta) {
    var t = (Number(total) || 0) + (Number(delta) || 0);
    var w = (Number(written) || 0) + (Number(delta) || 0);
    if (t > TOTAL_LIMIT) return 'total';
    if (w > PER_ENTRY) return 'entry';
    return 'ok';
  }

  /**
   * 本地媒体服务的来源判定：只接受回环地址；带 Origin 时必须是本机回环，
   * 或者为空（WebView 从 file:// 发起的请求不带 Origin）。
   */
  function originAllowed(origin, remote) {
    var r = String(remote || '');
    if (r && r !== '127.0.0.1' && r !== '::1' && r !== 'localhost') return false;
    if (!origin) return true;
    var o = String(origin).trim().toLowerCase();
    if (o === 'null') return true; // file:// 场景
    return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(o);
  }

  /** 会话导出用的文件名清洗：只保留字母数字与 . _ -。 */
  function safeExportName(name) {
    var s = String(name || 'export').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
    return s || 'export';
  }

  return {
    PER_ENTRY: PER_ENTRY,
    TOTAL_LIMIT: TOTAL_LIMIT,
    MAX_ENTRIES: MAX_ENTRIES,
    RATIO_LIMIT: RATIO_LIMIT,
    unsafeEntryName: unsafeEntryName,
    entryBomb: entryBomb,
    tooManyEntries: tooManyEntries,
    budgetState: budgetState,
    originAllowed: originAllowed,
    safeExportName: safeExportName,
  };
});