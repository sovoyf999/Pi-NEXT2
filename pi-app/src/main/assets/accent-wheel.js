(function () {
  'use strict';
  var SIZE = 480, R = 216, C = 240; // 2x for anti-aliasing
  var canvas = null, dot = null, dragging = false;
  var fields = null, hexInput = null, alphaInput = null, alphaVal = null;
  var curHex = '#3482ff', curAlpha = 100;

  function hsvHex(h, s, v) {
    var i = Math.floor(h * 6), f = h * 6 - i;
    var p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    var r, g, b;
    switch (i % 6) {
      case 0: r = v; g = t; b = p; break;
      case 1: r = q; g = v; b = p; break;
      case 2: r = p; g = v; b = t; break;
      case 3: r = p; g = q; b = v; break;
      case 4: r = t; g = p; b = v; break;
      default: r = v; g = p; b = q; break;
    }
    function hx(x) { var n = Math.round(x * 255); return (n < 16 ? '0' : '') + n.toString(16); }
    return '#' + hx(r) + hx(g) + hx(b);
  }
  function hexToHsv(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    var h = 0;
    if (d > 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6; if (h < 0) h += 1;
    }
    return { h: h, s: max === 0 ? 0 : d / max, v: max };
  }

  function drawWheel(cv) {
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    cv.width = SIZE;
    cv.height = SIZE;
    var img = ctx.createImageData(SIZE, SIZE);
    var d = img.data;
    for (var y = 0; y < SIZE; y++) {
      for (var x = 0; x < SIZE; x++) {
        var dx = x - C, dy = y - C;
        var r = Math.sqrt(dx * dx + dy * dy);
        var i = (y * SIZE + x) * 4;
        // 1px anti-aliased rim instead of a hard jagged edge
        var a = R - r;
        if (a <= 0) { d[i + 3] = 0; continue; }
        var h = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) % 1;
        var hex = hsvHex(h, Math.min(1, r / R), 1);
        d[i] = parseInt(hex.slice(1, 3), 16);
        d[i + 1] = parseInt(hex.slice(3, 5), 16);
        d[i + 2] = parseInt(hex.slice(5, 7), 16);
        d[i + 3] = a >= 1.5 ? 255 : Math.round(a / 1.5 * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    // Fill the wrapper. The dot is positioned as a percentage of the wrapper,
    // so pinning the canvas to 240px made the two disagree on any other width.
    cv.style.width = '100%';
    cv.style.height = '100%';
  }

  function updateLabel() {
    var picker = document.querySelector('.ms-picker');
    if (!picker) return;
    var nodes = picker.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.children.length) continue;
      var t = (el.textContent || '').trim();
      if (t.indexOf('当前') === 0) {
        el.textContent = '当前：自定义 ' + curHex.toUpperCase() + (curAlpha < 100 ? ' · ' + curAlpha + '%' : '');
        return;
      }
    }
  }

  var accentApplyTimer = 0;
  var accentPending = '';
  function applyColor() {
    if (!/^#[0-9a-f]{6}$/i.test(curHex)) return;
    var a = Math.round(curAlpha / 100 * 255);
    var css = a >= 255 ? curHex : curHex + (a < 16 ? '0' : '') + a.toString(16);
    accentPending = css;
    if (dot) dot.style.background = css;
    updateLabel();
    // Repainting the whole accent subtree on every pointermove made the
    // settings page flicker; coalesce to ~14 fps while dragging.
    if (accentApplyTimer) return;
    accentApplyTimer = setTimeout(function () {
      accentApplyTimer = 0;
      try {
        if (window.piSettingsBridge && window.piSettingsBridge.applyAccent) {
          window.piSettingsBridge.applyAccent(accentPending);
        }
        var root = document.getElementById('miuixSettingsRoot');
        if (root) {
          root.style.setProperty('--m-color-primary', curHex);
          // Do not force white here: applyAccent() computes --on-accent from
          // luminance, and overwriting it makes pale accents unreadable.
        }
      } catch (e) {}
    }, 70);
  }

  function moveDot(h, s) {
    if (!dot) return;
    var r = Math.min(1, Math.max(0, s)) * R;
    dot.style.left = (C + Math.cos(h * Math.PI * 2) * r) / SIZE * 100 + '%';
    dot.style.top = (C + Math.sin(h * Math.PI * 2) * r) / SIZE * 100 + '%';
    dot.style.display = 'block';
  }

  function applyPoint(ev) {
    var b = canvas.getBoundingClientRect();
    var x = (ev.clientX - b.left) / b.width * SIZE;
    var y = (ev.clientY - b.top) / b.height * SIZE;
    var dx = x - C, dy = y - C;
    var r = Math.min(R, Math.sqrt(dx * dx + dy * dy));
    var h = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) % 1;
    curHex = hsvHex(h, r / R, 1);
    if (hexInput) hexInput.value = curHex.toUpperCase();
    moveDot(h, r / R);
    applyColor();
  }

  function ensureFields(cv) {
    if (fields) return;
    // 只在轮盘弹层里找：设置页里也有一个 .ms-picker（自带 canvas），
    // 用 document.querySelector 会先命中它，把 HEX/透明度插到设置页里，
    // 弹层这边就只剩一个孤零零的色相环 —— 实机上看到的就是这种错位。
    var host = document.getElementById('accentWheelSheet');
    var picker = (cv && cv.closest && cv.closest('.ms-picker'))
      || (host && host.querySelector('.ms-picker'))
      || document.querySelector('.ms-picker');
    if (!picker) return;
    fields = document.createElement('div');
    fields.className = 'ms-accent-fields';
    hexInput = document.createElement('input');
    hexInput.className = 'ms-accent-hex';
    hexInput.maxLength = 7;
    hexInput.spellcheck = false;
    hexInput.autocapitalize = 'off';
    hexInput.value = curHex.toUpperCase();
    alphaInput = document.createElement('input');
    alphaInput.type = 'range';
    alphaInput.min = '0';
    alphaInput.max = '100';
    alphaInput.value = String(curAlpha);
    alphaInput.className = 'ms-accent-alpha';
    alphaVal = document.createElement('span');
    alphaVal.className = 'ms-accent-alpha-val';
    alphaVal.textContent = curAlpha + '%';
    fields.appendChild(hexInput);
    fields.appendChild(alphaInput);
    fields.appendChild(alphaVal);
    var wrap = picker.querySelector('.ms-wheel-wrap');
    if (wrap && wrap.parentNode) wrap.parentNode.insertBefore(fields, wrap.nextSibling);

    var hexTimer = 0;
    hexInput.addEventListener('input', function () {
      clearTimeout(hexTimer);
      hexTimer = setTimeout(function () {
        var v = hexInput.value.trim();
        if (v.charAt(0) !== '#') v = '#' + v;
        if (!/^#[0-9a-f]{6}$/i.test(v)) return;
        curHex = v.toLowerCase();
        var hsv = hexToHsv(curHex);
        if (hsv) moveDot(hsv.h, hsv.s);
        applyColor();
      }, 240);
    });
    alphaInput.addEventListener('input', function () {
      curAlpha = Number(alphaInput.value) || 0;
      alphaVal.textContent = curAlpha + '%';
      applyColor();
    });
  }

  function attach(cv) {
    canvas = cv;
    fields = null; hexInput = null; alphaInput = null; alphaVal = null;
    drawWheel(cv);
    dot = (cv.parentNode || document).querySelector('.ms-wheel-dot');
    if (dot) dot.style.display = 'none';
    ensureFields(cv);
    function down(ev) { dragging = true; try { cv.setPointerCapture(ev.pointerId); } catch (e) {} applyPoint(ev); ev.preventDefault(); }
    function move(ev) { if (dragging) { applyPoint(ev); ev.preventDefault(); } }
    function up() { dragging = false; }
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
  }

  function scan() {
    var cv = document.getElementById('msAccentWheel');
    if (cv && cv !== canvas) {
      try { attach(cv); } catch (e) {}
    }
  }
  // 只盯轮盘弹层自己：attach() 会往弹层里插 HEX/透明度控件，
  // 观察 document.body 的整棵树等于「插节点→回调→再插」，流式输出时尤其明显。
  // 弹层首次出现时用一次性的 body 监听接住，接住后立刻断开。
  function watchSheet() {
    var host = document.getElementById('accentWheelSheet');
    if (!host) return false;
    try {
      new MutationObserver(function () {
        scan();
        var cv = document.getElementById('msAccentWheel');
        if (cv && cv === canvas && fields) { try { this.disconnect(); } catch (e) {} }
      }).observe(host, { childList: true, subtree: true });
    } catch (e) {}
    return true;
  }
  if (!watchSheet()) {
    var once = null;
    try {
      once = new MutationObserver(function () {
        // 脚本在 #accentWheelSheet 之前执行：等宿主出现后必须立刻 scan 一次，
        // 否则 canvas 永远停留在默认 300×150 空白（弹层打开只有标题和完成按钮）。
        if (watchSheet()) {
          scan();
          try { once.disconnect(); } catch (e) {}
        }
      });
      once.observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
  }
  scan();
  window.piAccentWheelScan = scan;
})();
