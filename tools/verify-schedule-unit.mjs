// 定时任务与会话队列可靠性契约门禁。
//
// 纯逻辑在 assets/sched-core.js（vm 以经典脚本执行）；Kotlin 侧
// ScheduleReceiver.kt / PiService.isScheduledBusy 用源码机械点名 + 与 JS
// 语义对齐断言。最后点前端队列持久化与手动运行接线。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/sched-core.js"), "utf8"), sandbox);
const sc = sandbox.PiSchedCore;
assert.ok(sc && typeof sc.shouldFire === "function", "sched-core.js 必须挂 PiSchedCore");
const { validTime, normalizeItem, runKey, shouldFire, nextTrigger, serializeQueue, deserializeQueue } = sc;

function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}
let passed = 0;

// 1. 时间校验
{
  for (const ok of ["00:00", "9:05", "23:59"]) assert.ok(validTime(ok), ok);
  for (const bad of ["", "24:00", "12:60", "1:2", "aa:bb", "12:00:00", " 12:00"]) assert.ok(!validTime(bad), bad);
  passed++;
}

// 2. 任务归一化：enabled 缺省 true，坏项返回 null
{
  const a = normalizeItem({ id: "1", time: "09:00", prompt: "hi" });
  assert.equal(a.enabled, true);
  const b = normalizeItem({ id: "2", time: "09:00", prompt: "hi", enabled: false });
  assert.equal(b.enabled, false);
  assert.equal(normalizeItem({ id: "", time: "09:00", prompt: "x" }), null);
  assert.equal(normalizeItem({ id: "1", time: "25:00", prompt: "x" }), null);
  assert.equal(normalizeItem({ id: "1", time: "09:00", prompt: "  " }), null);
  passed++;
}

// 3. 去重键：同 id 同分钟一致，跨分钟不同
{
  const d1 = new Date(2026, 11, 17, 9, 0, 10);
  const d2 = new Date(2026, 11, 17, 9, 0, 59);
  const d3 = new Date(2026, 11, 17, 9, 1, 0);
  assert.equal(runKey("a", d1), runKey("a", d2));
  assert.notEqual(runKey("a", d1), runKey("a", d3));
  assert.notEqual(runKey("a", d1), runKey("b", d1));
  passed++;
}

// 4. shouldFire：停用/时间不匹配/本分钟已跑/上一轮忙 → 都不触发
{
  const now = new Date(2026, 11, 17, 9, 0, 30);
  const item = { id: "a", time: "09:00", prompt: "p", enabled: true, last: "" };
  assert.equal(shouldFire(item, now, false), true);
  assert.equal(shouldFire({ ...item, enabled: false }, now, false), false);
  assert.equal(shouldFire({ ...item, time: "09:01" }, now, false), false);
  assert.equal(shouldFire({ ...item, last: runKey("a", now) }, now, false), false);
  assert.equal(shouldFire(item, now, true), false, "上一轮没跑完必须跳过，不叠加");
  passed++;
}

// 5. nextTrigger：今天已过 → 明天；未来 → 今天
{
  const now = new Date(2026, 11, 17, 10, 0, 0).getTime();
  const later = nextTrigger("23:00", now);
  assert.equal(new Date(later).getDate(), 17);
  const past = nextTrigger("09:00", now);
  assert.equal(new Date(past).getDate(), 18);
  assert.equal(nextTrigger("99:99", now), 0);
  passed++;
}

// 6. 队列序列化往返 + 崩溃恢复（inFlight → maybe，不自动补投）
{
  const json = serializeQueue([
    { text: "a", images: [] },
    { text: "b", images: ["x.png"], state: "inFlight" },
    { text: "", images: [] },
  ]);
  const parsed = JSON.parse(json);
  assert.equal(parsed.v, 1);
  assert.equal(parsed.items.length, 2, "空项必须丢弃");
  const restored = deserializeQueue(json);
  assert.equal(restored.length, 2);
  assert.equal(restored[0].state, "queued");
  assert.equal(restored[1].state, "maybe", "inFlight 崩溃后必须变 maybe，不能自动重发");
  // vm 沙箱里的数组跨 realm，deepEqual 会因原型不同而失败；比较长度即可。
  assert.equal(deserializeQueue("not json").length, 0);
  assert.equal(deserializeQueue(JSON.stringify({ v: 99, items: [] })).length, 0);
  assert.equal(JSON.parse(serializeQueue(new Array(80).fill({ text: "x" }))).items.length, 50);
  passed++;
}

// 7. Kotlin 侧机械点名：enabled/去重/忙跳过/跳过通知
{
  const kt = read("pi-app/src/main/java/dev/pidesktop/ScheduleReceiver.kt");
  assert.ok(kt, "缺少 ScheduleReceiver.kt");
  for (const needle of [
    '"enabled" -> item.enabled', "if (!item.enabled) continue",
    "lastRun:", "PiService.isScheduledBusy()", "notifySkipped", "rescheduleAll(context)",
  ]) {
    assert.ok(kt.includes(needle), `ScheduleReceiver.kt 缺少 ${needle}`);
  }
  const svc = read("pi-app/src/main/java/dev/pidesktop/PiService.java");
  assert.ok(/public static boolean isScheduledBusy\(\)/.test(svc), "PiService 缺少 isScheduledBusy()");
  assert.ok(/backgroundRun \|\| s\.scheduledAwaiting > 0/.test(svc), "isScheduledBusy 必须包含排队与运行态");
  passed++;
}

// 8. 前端接线：持久化、恢复、inFlight 先落盘、手动运行、停用开关
{
  const app = read("pi-app/src/main/assets/app.js");
  assert.ok(/function persistQueue\(/.test(app), "app.js 缺少 persistQueue");
  assert.ok(/function restoreQueues\(/.test(app), "app.js 缺少 restoreQueues");
  assert.ok(/try \{ restoreQueues\(\); \}/.test(app), "启动时必须调用 restoreQueues");
  assert.ok(/state: 'inFlight'/.test(app), "发送前必须标 inFlight");
  assert.ok(/function runScheduleNow\(/.test(app), "app.js 缺少 runScheduleNow");
  assert.ok(/bridge\.runScheduleNow/.test(app), "手动运行必须走桥");
  assert.ok(/s\.enabled === false/.test(app), "渲染必须显示停用态");
  const html = read("pi-app/src/main/assets/index.html");
  assert.ok(html.includes('src="sched-core.js"'), "index.html 没有引入 sched-core.js");
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  assert.ok(/@JavascriptInterface\s*\n\s*public void runScheduleNow\(/.test(bridge),
    "WebBridge.runScheduleNow 没有挂 @JavascriptInterface");
  passed++;
}

console.log(`schedule unit gate OK: ${passed}/${passed}`);