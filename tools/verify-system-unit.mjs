// 系统面板契约门禁：命令白名单、输出截断、batterystats/内存解析、
// 估算标注；Kotlin 侧与前端接线点名。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/system-core.js"), "utf8"), sandbox);
const sc = sandbox.PiSystemCore;
assert.ok(sc && typeof sc.commandAllowed === "function", "system-core.js 必须挂 PiSystemCore");
function read(rel) { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } }
let passed = 0;

// 1. 命令白名单：允许只读/受控前缀，拒绝元字符与未列入命令
{
  for (const ok of ["pm list packages", "dumpsys battery", "settings get global adb_enabled",
    "logcat -d", "screencap -p /sdcard/a.png", "pm path com.example", "input tap 10 10"]) {
    assert.equal(sc.commandAllowed(ok), true, ok);
  }
  for (const bad of ["", "rm -rf /", "reboot", "su", "dumpsys battery; rm -rf /",
    "pm list packages && reboot", "cat /etc/passwd", "dumpsys $(whoami)", "dumpsys `id`",
    "dumpsys battery | sh", "pm list packages > /sdcard/x"]) {
    assert.equal(sc.commandAllowed(bad), false, bad);
  }
  passed++;
}

// 2. 输出截断
{
  const short = sc.truncateOutput("hi", 10);
  assert.equal(short.text, "hi");
  assert.equal(short.truncated, false);
  const big = sc.truncateOutput("x".repeat(sc.MAX_OUTPUT + 100));
  assert.equal(big.truncated, true);
  assert.ok(big.text.length < sc.MAX_OUTPUT + 100);
  assert.match(big.text, /已截断/);
  passed++;
}

// 3. /proc/meminfo：用 MemAvailable 计算可用/已用
{
  const text = "MemTotal:       11000000 kB\nMemFree:         2000000 kB\n"
    + "MemAvailable:    6000000 kB\nBuffers:          100000 kB\n";
  const m = sc.parseMeminfo(text);
  assert.equal(m.total, 11000000);
  assert.equal(m.available, 6000000);
  assert.equal(m.used, 5000000);
  assert.equal(m.source, "proc");
  passed++;
}

// 4. 本地耗电估算必须标 estimate，无电流时不给瓦数
{
  const a = sc.estimateBattery({ level: 80, voltage: 4200, current: 500000, temperature: 310 });
  assert.equal(a.estimate, true);
  assert.equal(a.level, 80);
  assert.ok(Math.abs(a.watts - 2.1) < 1e-6);
  assert.equal(a.temperatureC, 31);
  const b = sc.estimateBattery({ level: 50, voltage: 0, current: 0 });
  assert.equal(b.watts, null);
  assert.match(b.note, /无电流读数/);
  passed++;
}

// 5. batterystats 解析：按 uid 取 mAh，取不到返回 null
{
  const text = "Estimated power use (mAh):\n  Uid u0a101: 12.5 mAh\n  Uid u0a102: 3.0 mAh\n";
  // Android 应用 uid = 10000 + appId，所以 u0a101 对应 uid 10101。
  const r = sc.parseBatteryStats(text, 10101);
  assert.equal(r.estimate, false);
  assert.equal(r.mAh, 12.5);
  assert.equal(r.uid, 10101);
  assert.equal(sc.parseBatteryStats(text, 99999), null);
  assert.equal(sc.parseBatteryStats("", 10101), null);
  passed++;
}

// 6. 工作通知文案
{
  assert.equal(sc.workNotificationText({ running: 0, queued: 0 }), "空闲");
  assert.equal(sc.workNotificationText({ running: 2, queued: 3 }), "2 个会话运行中 · 3 条排队");
  assert.equal(sc.workNotificationText({ running: 1, queued: 0 }), "1 个会话运行中");
  passed++;
}

// 7. Kotlin 与前端接线点名
{
  const kt = read("pi-app/src/main/java/dev/pidesktop/SystemBridge.kt");
  assert.ok(kt, "缺少 SystemBridge.kt");
  for (const needle of [
    '"rikka.shizuku.Shizuku"', "getBinder", "no_permission", "unavailable",
    "estimate", "allowedPrefixes", "256 * 1024", "parseMeminfo",
    "parseBatteryStats", "estimateBattery", "BatteryManager",
    "Shizuku.pingBinder()", "Shizuku.checkSelfPermission()", "Shizuku.requestPermission(",
  ]) {
    assert.ok(kt.includes(needle), `SystemBridge.kt 缺少 ${needle}`);
  }
  // 内存判读必须看 MemAvailable（代码，而不是注释里提一嘴）
  const ktCode = kt.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.ok(ktCode.includes('parsed["MemAvailable"]'), "内存必须按 MemAvailable 判读");
  // 只探测公开 binder，不做任何提权/注入
  assert.ok(!/Runtime\.getRuntime\(\)\.exec\(.*su\b/.test(kt), "不得尝试提权");
  assert.ok(!/Shizuku\.(grantPermission|dispatchPermissionConfirmationResult)\s*\(/.test(kt), "不得尝试自授权");
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  for (const m of ["systemInfo", "memoryInfo", "batteryInfo", "storageAccess"]) {
    assert.ok(new RegExp(`@JavascriptInterface\\s*\\n\\s*public\\s+String\\s+${m}\\s*\\(`).test(bridge),
      `WebBridge.${m} 没有挂 @JavascriptInterface`);
  }
  assert.ok(/@JavascriptInterface\s*\n\s*public\s+void\s+requestStorageAccess\s*\(/.test(bridge),
    "WebBridge.requestStorageAccess 没有挂 @JavascriptInterface");
  // Shizuku 特权命令：只走已授权 binder，经反射 newProcess；必须有回环 token 防护。
  assert.ok(kt.includes("execViaShizuku"), "SystemBridge 缺少 execViaShizuku");
  assert.ok(kt.includes("newProcess"), "SystemBridge 必须调用 Shizuku newProcess");
  assert.ok(kt.includes("Shizuku.getUid()"), "execute 结果必须回报 uid");
  const priv = read("pi-app/src/main/java/dev/pidesktop/PrivServer.kt");
  assert.ok(priv.includes("127.0.0.1") && priv.includes("X-Pi-Token") && priv.includes("execViaShizuku"),
    "PrivServer 必须只监听回环、校验 token 并调用 execViaShizuku");
  assert.ok(!/\\"command\\"\s*\+\s*command/.test(priv), "PrivServer 不得拼接命令进日志");
  const service = read("pi-app/src/main/java/dev/pidesktop/PiService.java");
  assert.ok(service.includes("PI_PRIV_TOKEN=") && service.includes("pi-shizuku.js"),
    "PiService 必须给 Pi 注入特权通道地址/token 并加载扩展");
  const ext = read("pi-app/src/main/assets/pi-shizuku.js");
  assert.ok(ext.includes("privileged_exec") && ext.includes("PI_PRIV_TOKEN") && ext.includes("X-Pi-Token"),
    "pi-shizuku.js 必须注册 privileged_exec 并带 token 调回环接口");
  const manifest = read("pi-app/src/main/AndroidManifest.xml");
  for (const perm of ["READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "requestLegacyExternalStorage"]) {
    assert.ok(manifest.includes(perm), "AndroidManifest 缺少 " + perm);
  }
  const html = read("pi-app/src/main/assets/index.html");
  for (const id of ["drawerSys", "sysSheet", "sysBody", "sysClose"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少 #${id}`);
  }
  assert.ok(html.includes('src="system-core.js"') && html.includes('src="system-panel.js"'),
    "没有引入系统面板脚本");
  const panel = read("pi-app/src/main/assets/system-panel.js");
  assert.ok(/systemInfo\(\)/.test(panel), "面板必须调用 systemInfo");
  assert.ok(/textContent/.test(panel), "必须用 textContent 渲染");
  assert.ok(!/innerHTML\s*=\s*[^']/.test(panel.replace(/innerHTML = '';/g, "")), "不得用 innerHTML 拼内容");
  passed++;
}

console.log(`system unit gate OK: ${passed}/${passed}`);