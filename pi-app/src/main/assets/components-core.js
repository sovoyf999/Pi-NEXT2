/* components-core.js — 可选组件管理器的纯逻辑层：清单校验、sha256 格式、
   条目路径（Zip Slip）校验、解压预算、状态文案。不碰 DOM / 文件系统 / 网络。
   Node 契约测试（tools/verify-component-unit.mjs）用 vm 加载。
   ComponentInstaller.kt 的校验语义必须与本文件一致。 */
(function (root, factory) {
  root.PiComponentCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 单个组件解压后的总字节上限。pandoc 约 200 MB，留一倍余量。
  var MAX_TOTAL_BYTES = 512 * 1024 * 1024;
  // 单个条目上限：防止一个超大条目把磁盘塞满。
  var MAX_ENTRY_BYTES = 256 * 1024 * 1024;
  var MAX_ENTRIES = 20000;
  // 压缩比上限：一个 10 KB 的包声称解压出 2 GB，就是 zip bomb。
  var MAX_RATIO = 200;
  // id 只允许小写字母、数字、点和横线；它就是目录名。
  var ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
  var SHA256_RE = /^[0-9a-f]{64}$/;

  function isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /**
   * 校验一条清单项。返回 { ok, error?, value? }。
   * 任何一个字段不合格都整体拒绝——宁可不装，也不装一个来历不明的东西。
   */
  function normalizeEntry(raw) {
    if (!isObject(raw)) return { ok: false, error: '组件项不是对象' };
    var id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!ID_RE.test(id)) return { ok: false, error: '组件 id 不合法：' + String(raw.id) };
    var url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (!/^https:\/\//i.test(url)) return { ok: false, error: id + '：下载地址必须是 https' };
    if (/[\s"'<>\\]/.test(url)) return { ok: false, error: id + '：下载地址含非法字符' };
    var sha = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(sha)) return { ok: false, error: id + '：sha256 必须是 64 位十六进制' };
    var size = Number(raw.size);
    if (!isFinite(size) || size < 0 || size > MAX_TOTAL_BYTES) {
      return { ok: false, error: id + '：size 不合法' };
    }
    var requires = Array.isArray(raw.requires) ? raw.requires : [];
    for (var i = 0; i < requires.length; i++) {
      if (typeof requires[i] !== 'string' || !ID_RE.test(requires[i])) {
        return { ok: false, error: id + '：requires 含非法 id' };
      }
      if (requires[i] === id) return { ok: false, error: id + '：不能依赖自己' };
    }
    var bin = typeof raw.bin === 'string' ? raw.bin.trim() : '';
    if (bin && !/^[A-Za-z0-9._-]{1,64}$/.test(bin)) {
      return { ok: false, error: id + '：bin 名不合法' };
    }
    return {
      ok: true,
      value: {
        id: id,
        name: typeof raw.name === 'string' && raw.name ? raw.name : id,
        desc: typeof raw.desc === 'string' ? raw.desc : '',
        version: typeof raw.version === 'string' ? raw.version : '',
        url: url,
        sha256: sha,
        size: size,
        bin: bin,
        requires: requires.slice()
      }
    };
  }

  /**
   * 规范化整份清单：逐项校验，重复 id 与缺失依赖都报错。
   * 返回 { ok, components?, error? }。
   */
  function normalizeManifest(raw) {
    if (!isObject(raw)) return { ok: false, error: '清单不是对象' };
    if (!Array.isArray(raw.components)) return { ok: false, error: '清单缺少 components 数组' };
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < raw.components.length; i++) {
      var r = normalizeEntry(raw.components[i]);
      if (!r.ok) return { ok: false, error: r.error };
      if (seen[r.value.id]) return { ok: false, error: '重复的组件 id：' + r.value.id };
      seen[r.value.id] = true;
      out.push(r.value);
    }
    // 依赖必须在同一份清单里存在；否则装了也用不了。
    for (var j = 0; j < out.length; j++) {
      for (var k = 0; k < out[j].requires.length; k++) {
        if (!seen[out[j].requires[k]]) {
          return { ok: false, error: out[j].id + '：依赖的 ' + out[j].requires[k] + ' 不在清单里' };
        }
      }
    }
    return { ok: true, components: out };
  }

  function findComponent(components, id) {
    if (!Array.isArray(components)) return null;
    for (var i = 0; i < components.length; i++) {
      if (components[i] && components[i].id === id) return components[i];
    }
    return null;
  }

  /**
   * 解压条目的相对路径校验（Zip Slip）。
   * 拒绝绝对路径、盘符、反斜杠、`..` 段、空段和 NUL；允许 `./` 前缀。
   * 返回规范化后的相对路径（/ 分隔），不合格返回 null。
   */
  function safeEntryPath(name) {
    if (typeof name !== 'string') return null;
    var s = name;
    if (!s || s.length > 1024) return null;
    if (s.indexOf('\u0000') >= 0) return null;
    if (s.charAt(0) === '/' || s.charAt(0) === '\\') return null;
    if (/^[A-Za-z]:/.test(s)) return null;
    // 反斜杠一律拒绝，不去猜它想表达什么
    if (s.indexOf('\\') >= 0) return null;
    while (s.indexOf('./') === 0) s = s.slice(2);
    if (!s) return null;
    var parts = s.split('/');
    var kept = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p || p === '.') return null; // 空段（连续 /）和 . 段都不认
      if (p === '..') return null;
      kept.push(p);
    }
    return kept.join('/');
  }

  /**
   * 解压预算：累积检查条目数与字节数。
   * 返回 { ok, error?, total? }；调用方每次解压一个条目后把新总字节传回。
   */
  function checkExtractBudget(entries, totalBytes, compressedBytes) {
    var n = Number(entries);
    if (!isFinite(n) || n < 0 || n > MAX_ENTRIES) {
      return { ok: false, error: '条目数超过上限（' + MAX_ENTRIES + '）' };
    }
    var t = Number(totalBytes);
    if (!isFinite(t) || t < 0 || t > MAX_TOTAL_BYTES) {
      return { ok: false, error: '解压后总大小超过上限' };
    }
    if (compressedBytes > 0 && t > compressedBytes * MAX_RATIO) {
      return { ok: false, error: '压缩比异常，疑似压缩炸弹' };
    }
    return { ok: true, total: t };
  }

  function checkEntrySize(size) {
    var s = Number(size);
    if (!isFinite(s) || s < 0) return { ok: false, error: '条目大小不合法' };
    if (s > MAX_ENTRY_BYTES) return { ok: false, error: '单个条目过大' };
    return { ok: true };
  }

  /** 常量的只读副本，供 Kotlin 与测试对照。 */
  var LIMITS = {
    maxTotalBytes: MAX_TOTAL_BYTES,
    maxEntryBytes: MAX_ENTRY_BYTES,
    maxEntries: MAX_ENTRIES,
    maxRatio: MAX_RATIO
  };

  /**
   * 状态文案。installed: 已登记的 id→版本表；busy: 正在装的 id 集合（数组）。
   */
  function stateText(entry, installed, busy) {
    if (!entry || !entry.id) return '未知组件';
    var list = Array.isArray(busy) ? busy : [];
    if (list.indexOf(entry.id) >= 0) return '安装中…';
    var have = installed && installed[entry.id];
    if (have) {
      if (have.version && entry.version && have.version !== entry.version) {
        return '已安装 ' + have.version + '（可更新到 ' + entry.version + '）';
      }
      return '已安装';
    }
    return '未安装';
  }

  /** 未满足的依赖列表（用于禁用安装按钮）。 */
  function missingDeps(entry, installed) {
    if (!entry || !Array.isArray(entry.requires)) return [];
    var out = [];
    for (var i = 0; i < entry.requires.length; i++) {
      if (!installed || !installed[entry.requires[i]]) out.push(entry.requires[i]);
    }
    return out;
  }

  /** 人类可读的大小。 */
  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB';
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  return {
    LIMITS: LIMITS,
    normalizeEntry: normalizeEntry,
    normalizeManifest: normalizeManifest,
    findComponent: findComponent,
    safeEntryPath: safeEntryPath,
    checkExtractBudget: checkExtractBudget,
    checkEntrySize: checkEntrySize,
    stateText: stateText,
    missingDeps: missingDeps,
    formatSize: formatSize
  };
});
