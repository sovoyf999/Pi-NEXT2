/* ui-style.js — 界面风格切换（Miuix / Material）。
   在 app.js 之后加载：它要复用 app.js 的 $ / toast / savePiPref，
   并且要等 Vue 设置页挂载好才能往里注入那一行。

   两套风格的实际样式全在 ui-style.css，这里只负责：
     1. 读写 localStorage 的 tau.uiStyle
     2. 切 body 上的 .ui-miuix / .ui-material
     3. 在设置页注入「界面风格」那一行
     4. 把风格告诉原生侧（底栏图标与状态栏要跟着变）
*/
(function () {
  'use strict';

  var KEY = 'tau.uiStyle';
  var STYLES = [
    {
      id: 'miuix',
      name: 'Miuix',
      hint: 'HyperOS 风：大圆角、柔和面、发丝边',
      radius: 7
    },
    {
      id: 'material',
      name: 'Material',
      hint: 'M3 Expressive：色调面、胶囊控件、弹性动效',
      radius: 11
    }
  ];
  var DEFAULT_STYLE = 'miuix';

  function normalize(v) {
    var s = String(v || '').trim().toLowerCase();
    return s === 'material' ? 'material' : (s === 'miuix' ? 'miuix' : DEFAULT_STYLE);
  }

  function current() {
    try { return normalize(localStorage.getItem(KEY)); } catch (e) { return DEFAULT_STYLE; }
  }

  /** 把风格写到 body 与原生侧。可以重复调用。 */
  function apply(style, opts) {
    var s = normalize(style);
    var body = document.body;
    if (!body) return s;
    body.classList.toggle('ui-miuix', s === 'miuix');
    body.classList.toggle('ui-material', s === 'material');
    body.setAttribute('data-ui-style', s);
    try { localStorage.setItem(KEY, s); } catch (e) {}
    // 原生底栏自己画图标与选中态，风格不同它的内边距也不同。
    try { if (window.AndroidBridge && window.AndroidBridge.setUiStyle) window.AndroidBridge.setUiStyle(s); } catch (e) {}
    // 圆角变了，composer 的几何要重算（原生玻璃层缓存了旧圆角）。
    // 这里只触发一次 resize，别调 applyTheme：它要求传主题值，传空会把主题重置成 system。
    try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    paintPills();
    if (!opts || !opts.silent) {
      try { if (window.toast) window.toast('界面风格：' + (s === 'material' ? 'Material' : 'Miuix')); } catch (e) {}
    }
    return s;
  }

  /** 设置页里那两个按钮的选中态。两个入口（旧版 HTML 行、Vue 注入行）都要刷。 */
  function paintPills() {
    var cur = current();
    var roots = [document.getElementById('uiStyleRow'), document.getElementById('uiStyleRowVue')];
    for (var r = 0; r < roots.length; r++) {
      var root = roots[r];
      if (!root) continue;
      var bs = root.querySelectorAll('button[data-style]');
      for (var i = 0; i < bs.length; i++) {
        var on = bs[i].getAttribute('data-style') === cur;
        bs[i].classList.toggle('on', on);
        bs[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
  }

  /** 旧版设置页里那行是静态 HTML，只需要挂一次事件。 */
  function bindStaticRow() {
    var row = document.getElementById('uiStyleRow');
    if (!row || row._uiStyleBound) return;
    row._uiStyleBound = true;
    var bs = row.querySelectorAll('button[data-style]');
    for (var i = 0; i < bs.length; i++) {
      bs[i].addEventListener('click', function () {
        apply(this.getAttribute('data-style'));
      });
    }
    paintPills();
  }

  /** 往 Vue 设置页的外观分组里插一行「界面风格」。 */
  function inject() {
    var root = document.getElementById('miuixSettingsRoot');
    if (!root) return false;
    if (root.querySelector('#uiStyleRowVue')) return true;
    var card = root.querySelector('.ms-scroll .m-card');
    if (!card) return false;

    var row = document.createElement('div');
    row.id = 'uiStyleRowVue';
    row.className = 'ms-ui-style';
    var head = document.createElement('div');
    head.className = 'ms-ui-style-head';
    head.innerHTML = '<span>界面风格</span><small>两套设计语言，随时切换</small>';
    var chips = document.createElement('div');
    chips.className = 'ms-ui-style-chips';
    STYLES.forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-style', s.id);
      b.title = s.hint;
      var sw = document.createElement('span');
      sw.className = 'ms-ui-style-swatch';
      sw.style.borderRadius = s.radius + 'px';
      var label = document.createElement('span');
      label.textContent = s.name;
      b.appendChild(sw);
      b.appendChild(label);
      b.addEventListener('click', function () { apply(s.id); });
      chips.appendChild(b);
    });
    row.appendChild(head);
    row.appendChild(chips);
    card.appendChild(row);
    paintPills();
    return true;
  }

  // Vue 设置页是懒挂载的：等它出现再注入，注完就断开，别在流式输出时白跑。
  var mo = null;
  function watch() {
    if (!window.MutationObserver) return;
    try {
      mo = new MutationObserver(function () {
        if (inject()) { try { mo.disconnect(); } catch (e) {} }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
  }

  function boot() {
    apply(current(), { silent: true });
    bindStaticRow();
    if (!inject()) watch();
  }

  window.piUiStyle = {
    get: current,
    set: apply,
    styles: STYLES,
    inject: inject
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
