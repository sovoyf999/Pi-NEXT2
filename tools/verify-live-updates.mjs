// Live Updates 进度通知门禁。
//
// 这条链是「页面事件 → bridge → 通知」，断在任何一环的表现都是「切出去之后
// 什么都看不到」，而且不会报错。所以逐环点名：
//   1. 前端：tool_execution_start 必须推进度、agent_settled 必须收胶囊
//   2. 桥：workProgress / workProgressDone 必须挂 @JavascriptInterface
//   3. 原生：PiService 必须有独立通道（IMPORTANCE_LOW 的通道不会变胶囊）
//      + API 36 走 ProgressStyle、低版本退回 setProgress
//   4. 结束必须显式 cancel，否则胶囊会永远停在那里
//
// 另外把「不该弹胶囊」的情形也钉住：普通消息增量（message_update）不得推送，
// 否则每来一个 token 闪一下。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}

const ts = read("tools/ts-app/app.ts");
const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
const svc = read("pi-app/src/main/java/dev/pidesktop/PiService.kt");
const dts = read("tools/ts/bridge.d.ts");

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

// ---- 1. 前端 ----
ok(/function workProgress\(/.test(ts), "app.ts 缺少 workProgress()");
ok(/bridge\.workProgress\(/.test(ts), "workProgress 必须调 bridge.workProgress");
ok(/function workProgressDone\(/.test(ts), "app.ts 缺少 workProgressDone()");
{
  const start = ts.match(/case 'tool_execution_start':[\s\S]*?break;/);
  ok(!!start, "找不到 tool_execution_start 分支");
  ok(/workProgress\(/.test(start[0]), "工具开始时必须推进度");
}
{
  const settled = ts.match(/case 'agent_settled':[\s\S]*?\n      case '/);
  ok(!!settled, "找不到 agent_settled 分支");
  ok(/workProgressDone\(/.test(settled[0]), "本轮结束时必须收掉胶囊");
}
// 不该推的地方
{
  const upd = ts.match(/case 'message_update':[\s\S]*?break;/);
  ok(upd && !/workProgress\(/.test(upd[0]), "message_update 不得推进度（会每个 token 闪一下）");
}
// 限流：文案不变时必须有时间窗，否则工具高频 update 会刷爆通知栏
ok(/now - progressAt < \d+/.test(ts), "workProgress 必须有同文案限流");

// ---- 2. 桥 ----
ok(/@JavascriptInterface\s+public void workProgress\(/.test(bridge), "WebBridge.workProgress 必须挂 @JavascriptInterface");
ok(/@JavascriptInterface\s+public void workProgressDone\(/.test(bridge), "WebBridge.workProgressDone 必须挂 @JavascriptInterface");
ok(/workProgress\(text: string, percent: number\)/.test(dts), "bridge.d.ts 缺少 workProgress 声明");

// ---- 3. 原生 ----
ok(/LIVE_CHANNEL/.test(svc), "PiService 必须有独立的进度通道");
{
  const ch = svc.match(/NotificationChannel\(LIVE_CHANNEL[\s\S]*?nm\.createNotificationChannel\(live\)/);
  ok(!!ch, "找不到进度通道的创建代码");
  ok(/IMPORTANCE_DEFAULT/.test(ch[0]), "进度通道必须是 IMPORTANCE_DEFAULT（LOW 不会变胶囊）");
  ok(/setSound\(null, null\)/.test(ch[0]), "进度通道必须静音");
}
ok(/fun notifyProgress\(/.test(svc), "PiService 缺少 notifyProgress()");
ok(/fun clearProgress\(/.test(svc), "PiService 缺少 clearProgress()");
{
  const np = svc.match(/fun notifyProgress\([\s\S]*?\n    \}\n/);
  ok(!!np, "找不到 notifyProgress 方法体");
  ok(/VERSION\.SDK_INT >= 36/.test(np[0]), "API 36 必须走 ProgressStyle");
  ok(/Notification\.ProgressStyle\(\)/.test(np[0]), "缺少 ProgressStyle 实例");
  ok(/setProgress\(/.test(np[0]), "低版本必须退回 setProgress");
  ok(/setRequestPromotedOngoing\(true\)/.test(np[0]), "必须请求提升为常驻（Live Updates 的前提）");
  ok(/LIVE_ID/.test(np[0]), "必须复用固定通知 id（否则每次更新新增一条）");
  ok(/setOnlyAlertOnce\(true\)/.test(np[0]), "必须 setOnlyAlertOnce，否则每次更新都响");
}
{
  const cp = svc.match(/fun clearProgress\([\s\S]*?\n    \}\n/);
  ok(cp && /nm\.cancel\(LIVE_ID\)/.test(cp[0]), "clearProgress 必须 cancel(LIVE_ID)");
}

// ---- 4. 运行时更新也要接上 ----
ok(/workProgress\(msg, -1\)/.test(bridge), "Pi 运行时更新的 onProgress 必须推进度");
{
  // 只看 piRuntimeUpdateAsync 这个方法体，不能把后面的 rollback 也算进来。
  const m = bridge.match(/void piRuntimeUpdateAsync[\s\S]*?\n    \}/);
  ok(!!m, "找不到 piRuntimeUpdateAsync 方法体");
  ok(/workProgressDone\(\)/.test(m[0]), "运行时更新结束后必须收胶囊");
}

console.log(`LIVE UPDATES GATE PASS: ${passed}/${passed}`);
