/* office-core.js — OOXML (docx/xlsx/pptx) 解析的纯函数层。
   输入 XML 字符串，输出纯文本/结构化行；产物交给调用方用 textContent 或
   DOMPurify.sanitize 渲染，不在这里拼 HTML。Node 契约测试直接 vm 加载。

   安全：拒绝 DOCTYPE / ENTITY / 外部实体；标签/属性全部按字面处理，
   不做实体展开（除了 5 个内置 XML 实体），防十亿笑声与 XXE。 */
(function (root, factory) {
  root.PiOfficeCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function decode(s) {
    return String(s == null ? '' : s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }

  /**
   * 剥掉标签，直到文本里不再出现 <…>。
   * 单次 replace(/<[^>]*>/g) 是不够的：像 "a<<b>>c" 这样的输入替换一轮后
   * 会留下 "<b>"，看起来还是标签。循环到不动点再解码实体，顺序也不能反——
   * 先解码会把 &lt;script&gt; 变成真标签，再剥就把用户文字吃掉了。
   */
  function stripTags(s) {
    var t = String(s == null ? '' : s);
    for (var guard = 0; guard < 32; guard++) {
      var next = t.replace(/<[^>]*>/g, '');
      if (next === t) break;
      t = next;
    }
    // 仍未收敛说明尖括号本身就不配对，直接把残余的 < 与 > 去掉。
    if (t.indexOf('<') >= 0 || t.indexOf('>') >= 0) t = t.replace(/[<>]/g, '');
    return decode(t);
  }

  /** 安全前提：任何含 DOCTYPE/ENTITY 的 XML 直接拒绝。 */
  function unsafeXml(xml) {
    return /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<!\[CDATA\[/i.test(String(xml || ''));
  }

  /** 取一个元素的全部直接文本（去掉子标签），用于 w:t / a:t / v: 等。 */
  function textOf(xml, tag) {
    var re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'g');
    var out = [], m;
    while ((m = re.exec(xml)) !== null) {
      var t = stripTags(m[1]);
      if (t) out.push(t);
    }
    return out;
  }

  /** docx: word/document.xml → 段落数组（表格按行拼接，保留分隔）。 */
  function parseDocx(xml) {
    if (unsafeXml(xml)) throw new Error("文档含不被允许的 XML 声明");
    var out = [];
    var body = String(xml || '');
    // 表格：逐 tr → 逐 tc 取文本，用 " | " 拼。
    var tableRe = /<w:tbl(?: [^>]*)?>([\s\S]*?)<\/w:tbl>/g;
    var tm;
    while ((tm = tableRe.exec(body)) !== null) {
      var rows = tm[1].split(/<w:tr(?: [^>]*)?>/).slice(1);
      rows.forEach(function (row) {
        var cells = row.split(/<w:tc(?: [^>]*)?>/).slice(1).map(function (cell) {
          return textOf(cell, 'w:t').join('').trim();
        });
        var line = cells.join(' | ').trim();
        if (line) out.push({ kind: 'table', text: line });
      });
    }
    // 去掉表格再按顺序取段落，避免重复。
    var plain = body.replace(/<w:tbl(?: [^>]*)?>[\s\S]*?<\/w:tbl>/g, '');
    var paras = plain.split(/<w:p(?: [^>]*)?>/).slice(1);
    paras.forEach(function (p) {
      var t = textOf(p, 'w:t').join('').trim();
      if (t) out.push({ kind: 'p', text: t });
    });
    return out.slice(0, 2000);
  }

  /** xlsx: sharedStrings.xml + sheetN.xml → 逐 sheet 的行数组（上限 500 行 × 50 列）。 */
  function parseXlsx(sheets, sharedXml) {
    if (unsafeXml(sharedXml || '') || (sheets || []).some(unsafeXml)) {
      throw new Error("表格含不被允许的 XML 声明");
    }
    var shared = textOf(sharedXml || '', 'si').map(function (s) { return stripTags(s).trim(); });
    if (!shared.length) shared = textOf(sharedXml || '', 't');
    var out = [];
    (sheets || []).slice(0, 3).forEach(function (xml, idx) {
      var rows = [];
      var rowRe = /<row(?: [^>]*)?>([\s\S]*?)<\/row>/g;
      var rm;
      while ((rm = rowRe.exec(xml)) !== null && rows.length < 500) {
        var cells = [];
        var cellRe = /<c([^>]*)>([\s\S]*?)<\/c>/g;
        var cm;
        while ((cm = cellRe.exec(rm[1])) !== null && cells.length < 50) {
          var attrs = cm[1] || '';
          var inner = cm[2] || '';
          var vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
          var val = vMatch ? decode(vMatch[1]) : '';
          if (/t="s"/.test(attrs) && val !== '') val = shared[Number(val)] || '';
          if (!val) {
            var inline = inner.match(/<is>([\s\S]*?)<\/is>/);
            if (inline) val = textOf(inline[1], 't').join('');
          }
          cells.push(val);
        }
        rows.push(cells);
      }
      out.push({ sheet: 'Sheet ' + (idx + 1), rows: rows });
    });
    return out;
  }

  /** pptx: slideN.xml → 每页文本行。 */
  function parsePptx(slides) {
    if ((slides || []).some(unsafeXml)) throw new Error("演示文稿含不被允许的 XML 声明");
    return (slides || []).slice(0, 200).map(function (xml, idx) {
      return { slide: idx + 1, lines: textOf(xml, 'a:t').map(function (t) { return t.trim(); }).filter(Boolean).slice(0, 100) };
    });
  }

  return {
    decode: decode, stripTags: stripTags, unsafeXml: unsafeXml,
    parseDocx: parseDocx, parseXlsx: parseXlsx, parsePptx: parsePptx,
  };
});