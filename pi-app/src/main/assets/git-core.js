/* git-core.js — Git 面板的纯解析层。
   不碰 DOM、不碰桥；Node 契约测试（tools/verify-git-unit.mjs）直接 import。
   解析的是 git porcelain v1 -z / log 自定义分隔格式，全部按 NUL 切，
   文件名里的空格/换行/引号都不会骗过它。 */
/* UMD：浏览器挂 globalThis.PiGitCore；Node 契约测试用 vm 以经典脚本执行。 */
(function (root, factory) {
  root.PiGitCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STATUS_LABEL = {
    'M': '已修改', 'A': '新增', 'D': '已删除', 'R': '重命名', 'C': '复制',
    'U': '冲突', '?': '未跟踪', '!': '已忽略'
  };

  /** porcelain v1 -z：XY<space>path\0（重命名后跟原路径\0）。分支行以 ## 开头。 */
  function parseStatusZ(text) {
    var out = { branch: '', upstream: '', ahead: 0, behind: 0, files: [] };
    var parts = String(text || '').split('\0');
    for (var i = 0; i < parts.length; i++) {
      var rec = parts[i];
      if (!rec) continue;
      if (rec.indexOf('## ') === 0) {
        var head = rec.slice(3);
        var m = head.match(/^([^.]+?)(?:\.\.\.([^ ]+))?(?: \[(.*)\])?$/);
        if (m) {
          out.branch = m[1] || '';
          out.upstream = m[2] || '';
          var ab = m[3] || '';
          var am = ab.match(/ahead (\d+)/); if (am) out.ahead = parseInt(am[1], 10);
          var bm = ab.match(/behind (\d+)/); if (bm) out.behind = parseInt(bm[1], 10);
        } else out.branch = head;
        continue;
      }
      if (rec.length < 4) continue;
      var x = rec.charAt(0), y = rec.charAt(1);
      var path = rec.slice(3);
      var orig = null;
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        // -z 下重命名是两条记录：新路径\0原路径\0
        orig = parts[i + 1] || '';
        i++;
      }
      var staged = x !== ' ' && x !== '?';
      var unstaged = y !== ' ' && y !== '?';
      out.files.push({
        path: path, orig: orig,
        x: x, y: y,
        staged: staged, unstaged: unstaged,
        untracked: x === '?' && y === '?',
        conflict: x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D'),
        label: STATUS_LABEL[y !== ' ' ? y : x] || '变更'
      });
    }
    return out;
  }

  /** log 按记录分隔符 \x1e 切（git format 里写 %x1e），字段按 \x1f。
      subject 是最后一个字段：git 会在记录尾再补一个 \x1f，要去掉。 */
  function parseLog(text) {
    var out = [];
    String(text || '').split('\x1e').forEach(function (rec) {
      if (!rec.trim()) return;
      var f = rec.replace(/^\n/, '').split('\x1f');
      if (f.length < 4) return;
      var subject = f.slice(3).join('\x1f').replace(/[\x1f\n]+$/, '');
      out.push({ hash: f[0], author: f[1], date: f[2], subject: subject });
    });
    return out;
  }

  /** branch --list 输出：* 当前分支，+ worktree 占用。 */
  function parseBranches(text) {
    var out = [];
    String(text || '').split('\n').forEach(function (line) {
      if (!line.trim()) return;
      var cur = line.charAt(0) === '*';
      var name = line.slice(2).trim();
      if (name.indexOf('(') === 0) return; // detached HEAD 说明行
      out.push({ name: name, current: cur });
    });
    return out;
  }

  /** 提交信息门槛：空/纯空白拒绝；过长截断由调用方做。 */
  function commitMessageProblem(msg) {
    var s = String(msg || '').trim();
    if (!s) return '写一句提交说明';
    if (s.length > 2000) return '提交说明过长（上限 2000 字）';
    return null;
  }

  /** 分支名合法性：git check-ref-format 的子集（拒绝路径穿越与空白）。 */
  function branchNameProblem(name) {
    var s = String(name || '').trim();
    if (!s) return '分支名不能为空';
    if (s.length > 120) return '分支名过长';
    if (/[\s~^:?*\[\\]/.test(s)) return '分支名含非法字符';
    if (s.indexOf('..') >= 0 || s.indexOf('@{') >= 0) return '分支名含非法序列';
    if (s.charAt(0) === '/' || s.charAt(s.length - 1) === '/' || s.charAt(s.length - 1) === '.') return '分支名格式不对';
    if (s.charAt(0) === '-' || s.charAt(0) === '.') return '分支名不能以 - 或 . 开头';
    return null;
  }

  /** diff 文本截断（保头去尾，标注截断）。 */
  function truncateDiff(text, max) {
    var s = String(text || '');
    var lim = max || 262144;
    if (s.length <= lim) return { text: s, truncated: false };
    return { text: s.slice(0, lim) + '\n…（diff 过长，已截断）', truncated: true };
  }

  return {
    parseStatusZ: parseStatusZ,
    parseLog: parseLog,
    parseBranches: parseBranches,
    commitMessageProblem: commitMessageProblem,
    branchNameProblem: branchNameProblem,
    truncateDiff: truncateDiff,
    STATUS_LABEL: STATUS_LABEL
  };
});
