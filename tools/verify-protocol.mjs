// TS 协议层门禁：bundle 必须存在、是 IIFE、不含 eval/new Function/import/export。
//
// 为什么单独一道：pi-protocol.js 是生成产物，容易被当成「不用检查」。但它跑在
// file:// + 无 unsafe-eval 的 CSP 下，一旦有人手改成 ES module 或引入 eval，
// verify-webview-ui 能抓到加载失败，却说不清根因。这道门禁直接静态点名。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = path.join(root, "pi-app/src/main/assets/pi-protocol.js");
const TS_DIR = path.join(root, "tools/ts");
const problems = [];

function fail(msg) {
  console.error("PROTOCOL: FAIL");
  console.error("  x " + msg);
  process.exit(1);
}

if (!fs.existsSync(BUNDLE)) fail("缺少 pi-app/src/main/assets/pi-protocol.js（先跑 node tools/build-protocol.mjs）");
const bundle = fs.readFileSync(BUNDLE, "utf8");

// ES module 语法在 file:// 下会被 CORS 挡（Android WebView 默认不允许跨文件模块）。
if (/^\s*(import|export)\s/m.test(bundle)) problems.push("bundle 里有 import/export —— file:// 下会被 CORS 挡掉，必须用 esbuild format=iife");
// CSP 无 unsafe-eval。
if (/\beval\s*\(/.test(bundle)) problems.push("bundle 里有 eval() —— CSP 无 unsafe-eval，会被拦");
if (/new\s+Function\s*\(/.test(bundle)) problems.push("bundle 里有 new Function() —— 同上");
// 必须真的导出到 window.piProtocol，否则页面拿不到。
if (!/window\.piProtocol\s*=/.test(bundle)) problems.push("bundle 没有挂载 window.piProtocol");

// TS 源必须齐全，否则「重新打包」无从谈起。
for (const f of ["protocol.ts", "rpc-client.ts", "message-reducer.ts", "index.ts", "tsconfig.json"]) {
  if (!fs.existsSync(path.join(TS_DIR, f))) problems.push(`缺少 tools/ts/${f}`);
}

// app.js 的 RPC 出/入口必须走协议层。裸 JSON.stringify/parse 会让分帧和错误
// 处理另起一套，TS 层的 single source of truth 就名存实亡。
const APP_JS = path.join(root, "pi-app/src/main/assets/app.js");
if (fs.existsSync(APP_JS)) {
  const app = fs.readFileSync(APP_JS, "utf8");
  if (!/window\.piProtocol\.encodeCommand\(/.test(app)) problems.push("app.js 没有调用 piProtocol.encodeCommand");
  if (!/window\.piProtocol\.decodeRecord\(/.test(app)) problems.push("app.js 没有调用 piProtocol.decodeRecord");
  const sendFn = (app.match(/function rpcSendTo\(slot, obj\)\s*\{[\s\S]*?\n  \}/) || [""])[0];
  if (sendFn && /JSON\.stringify\(/.test(sendFn)) problems.push("rpcSendTo 里仍有裸 JSON.stringify");
  for (const name of ["piSlotRpc", "piSlotRpcMany"]) {
    const fn = (app.match(new RegExp(`window\\.${name}\\s*=\\s*function[\\s\\S]*?\\n  \\};`)) || [""])[0];
    if (fn && /JSON\.parse\(/.test(fn)) problems.push(`${name} 里仍有裸 JSON.parse`);
  }
}

if (problems.length) {
  console.error("PROTOCOL: FAIL");
  for (const p of problems) console.error("  x " + p);
  process.exit(1);
}
console.log(`PROTOCOL: PASS（bundle ${bundle.length} 字节，IIFE，无 eval/import/export）`);
