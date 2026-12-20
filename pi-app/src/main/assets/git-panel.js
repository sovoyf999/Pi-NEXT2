/* git-panel.js — Git 面板 UI。依赖 git-core.js（解析）与 AndroidBridge（执行）。
   所有文本经 textContent 写入；diff 用 <pre> 纯文本展示，不走 innerHTML。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function bridge() { return window.AndroidBridge || null; }
  function core() { return window.PiGitCore || null; }
  function toast(msg) { try { if (window.piToast) window.piToast(msg); } catch (e) {} }

  function show(sheet, scrim) {
    if (window.piShowSheet) { window.piShowSheet(sheet, scrim); return; }
    sheet.classList.remove('hidden');
    scrim.classList.remove('hidden');
  }
  function hide(sheet, scrim) {
    if (window.piHideSheet) { window.piHideSheet(sheet, scrim); return; }
    sheet.classList.add('hidden');
    scrim.classList.add('hidden');
  }

  var state = { files: [], checked: {}, branch: '', logShown: false };

  function callJson(fn, args) {
    var ab = bridge();
    if (!ab || typeof ab[fn] !== 'function') return { ok: false, error: 'Git 接口未连接' };
    try { return JSON.parse(ab[fn].apply(ab, args) || '{}'); }
    catch (e) { return { ok: false, error: e.message }; }
  }

  function renderStatus() {
    var c = core();
    var box = $('gitStatusList');
    if (!box || !c) return;
    box.innerHTML = '';
    var r = callJson('gitStatus', ['']);
    if (!r.ok) {
      var e = document.createElement('div');
      e.className = 'ext-empty';
      e.textContent = r.error || '这个目录不是 git 仓库；在终端里运行 git init 后这里就能看改动、提交和切分支';
      box.appendChild(e);
      $('gitBranch').textContent = '—';
      return;
    }
    var st = c.parseStatusZ(r.raw || '');
    state.files = st.files;
    state.branch = st.branch;
    var label = st.branch || '（无分支）';
    if (st.ahead) label += ' ↑' + st.ahead;
    if (st.behind) label += ' ↓' + st.behind;
    $('gitBranch').textContent = label;
    if (!st.files.length) {
      var clean = document.createElement('div');
      clean.className = 'ext-empty';
      clean.textContent = '工作区干净，没有待提交改动';
      box.appendChild(clean);
      return;
    }
    st.files.forEach(function (f) {
      var row = document.createElement('label');
      row.className = 'git-row';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!state.checked[f.path];
      cb.addEventListener('change', function () { state.checked[f.path] = cb.checked; });
      var badge = document.createElement('span');
      badge.className = 'git-badge git-' + (f.untracked ? 'u' : f.conflict ? 'c' : f.staged ? 's' : 'm');
      badge.textContent = f.untracked ? '?' : (f.y !== ' ' ? f.y : f.x);
      var name = document.createElement('span');
      name.className = 'git-path';
      name.textContent = f.orig ? (f.orig + ' → ' + f.path) : f.path;
      var view = document.createElement('button');
      view.className = 'set-btn git-view';
      view.textContent = 'diff';
      view.addEventListener('click', function (ev) {
        ev.preventDefault();
        showDiff(f.path, f.staged && !f.unstaged);
      });
      row.appendChild(cb);
      row.appendChild(badge);
      row.appendChild(name);
      row.appendChild(view);
      box.appendChild(row);
    });
  }

  function showDiff(path, staged) {
    var r = callJson('gitDiff', ['', path, !!staged]);
    var view = $('gitDiffView');
    var logView = $('gitLogView');
    logView.classList.add('hidden');
    state.logShown = false;
    if (!r.ok) { toast(r.error || 'diff 失败'); return; }
    var c = core();
    var t = c ? c.truncateDiff(r.diff || '（无差异）', 262144) : { text: r.diff || '' };
    view.textContent = t.text;
    view.classList.remove('hidden');
  }

  function renderBranches() {
    var c = core();
    var sel = $('gitBranchSel');
    if (!sel || !c) return;
    var r = callJson('gitBranches', ['']);
    sel.innerHTML = '';
    if (!r.ok) return;
    c.parseBranches(r.raw || '').forEach(function (b) {
      var o = document.createElement('option');
      o.value = b.name;
      o.textContent = b.name;
      if (b.current) o.selected = true;
      sel.appendChild(o);
    });
  }

  function renderLog() {
    var c = core();
    var view = $('gitLogView');
    if (!view || !c) return;
    var r = callJson('gitLog', ['', 30]);
    view.innerHTML = '';
    if (!r.ok) { toast(r.error || '没有提交记录'); return; }
    c.parseLog(r.raw || '').forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'git-log-row';
      var h = document.createElement('span');
      h.className = 'git-log-hash';
      h.textContent = it.hash.slice(0, 8);
      var s = document.createElement('span');
      s.className = 'git-log-subject';
      s.textContent = it.subject;
      var m = document.createElement('span');
      m.className = 'git-log-meta';
      m.textContent = it.author + ' · ' + String(it.date).slice(0, 10);
      row.appendChild(h);
      row.appendChild(s);
      row.appendChild(m);
      view.appendChild(row);
    });
    $('gitDiffView').classList.add('hidden');
    view.classList.remove('hidden');
    state.logShown = true;
  }

  function doCommit() {
    var c = core();
    var msg = ($('gitCommitMsg').value || '').trim();
    var problem = c ? c.commitMessageProblem(msg) : (msg ? null : '写一句提交说明');
    if (problem) { toast(problem); return; }
    var paths = state.files.filter(function (f) { return state.checked[f.path]; })
      .map(function (f) { return f.path; });
    if (!paths.length) { toast('先勾选要提交的文件'); return; }
    var confirm = window.piConfirmDialog;
    var go = confirm
      ? confirm('提交 ' + paths.length + ' 个文件到分支 ' + (state.branch || '当前分支') + '？\n（只 commit，不推送）', '提交', false)
      : Promise.resolve(true);
    go.then(function (ok) {
      if (!ok) return;
      var r = callJson('gitCommit', ['', msg, JSON.stringify(paths)]);
      if (!r.ok) { toast(r.error || '提交失败'); return; }
      toast('已提交');
      $('gitCommitMsg').value = '';
      state.checked = {};
      renderStatus();
      renderBranches();
    });
  }

  function openGit() {
    if (window.piCloseDrawer) window.piCloseDrawer();
    state.checked = {};
    $('gitDiffView').classList.add('hidden');
    $('gitLogView').classList.add('hidden');
    renderStatus();
    renderBranches();
    show($('gitSheet'), $('gitScrim'));
  }
  function closeGit() { hide($('gitSheet'), $('gitScrim')); }

  function wire() {
    var btn = $('drawerGit');
    if (!btn || btn._piGitBound) return;
    btn._piGitBound = true;
    btn.addEventListener('click', openGit);
    $('gitClose').addEventListener('click', closeGit);
    $('gitScrim').addEventListener('click', closeGit);
    $('gitRefresh').addEventListener('click', function () { renderStatus(); renderBranches(); });
    $('gitCommitBtn').addEventListener('click', doCommit);
    $('gitLogBtn').addEventListener('click', function () {
      if (state.logShown) { $('gitLogView').classList.add('hidden'); state.logShown = false; }
      else renderLog();
    });
    $('gitBranchSel').addEventListener('change', function () {
      var name = this.value;
      var c = core();
      var problem = c ? c.branchNameProblem(name) : null;
      if (problem) { toast(problem); renderBranches(); return; }
      if (name === state.branch) return;
      var confirm = window.piConfirmDialog;
      var go = confirm
        ? confirm('切换到分支 ' + name + '？未提交的改动会跟着过去。', '切换', false)
        : Promise.resolve(true);
      go.then(function (ok) {
        if (!ok) { renderBranches(); return; }
        var r = callJson('gitCheckout', ['', name]);
        if (!r.ok) { toast(r.error || '切换失败'); renderBranches(); return; }
        toast('已切换到 ' + name);
        renderStatus();
        renderBranches();
      });
    });
  }

  window.piOpenGit = openGit;
  window.piCloseGit = function () {
    var s = $('gitSheet');
    if (s && !s.classList.contains('hidden')) { closeGit(); return true; }
    return false;
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();