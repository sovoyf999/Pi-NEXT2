// 把 tools/ts/ 打成单文件 IIFE。
// 为什么必须是 IIFE：index.html 从 file:///android_asset 加载，Android WebView 的
// setAllowFileAccessFromFileURLs 默认 false，ES module 会被 CORS 挡掉（verify-webview-ui
// 门禁刻意不开 --allow-file-access-from-files 来抓这个方向）。esbuild format=iife
// 不产生 import/export，也没有 eval/new Function，与现有 CSP 兼容。
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const entry = path.join(here, "ts/index.ts");
const outfile = path.join(root, "pi-app/src/main/assets/pi-protocol.js");

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome80"], // Android WebView 的底线，不用太新的语法
  minify: false,         // 可读性优先；要压体积再开
  sourcemap: false,      // assets 里不放 map，调试用源码
  legalComments: "none",
  logLevel: "info",
});
