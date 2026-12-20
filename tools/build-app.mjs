// 把 tools/ts-app/app.ts 变成 pi-app/src/main/assets/app.js。
//
// 管线：类型擦除（erase-types.mjs），不是 tsc/esbuild 的 printer。
// 原因：几十条门禁按源码字面量做锚点（中文文案、函数调用形态、缩进），
// tsc 会改缩进和 catch 换行，esbuild 会改引号和 shorthand —— 产物必须
// 与手写 JS 时代逐字节兼容。app.ts 是纯 var/function 的 ES5 风格代码，
// TS 只加了类型注解，擦掉注解就是原文。
//
// 类型检查不在这里做：verify-app-ts 门禁负责 tsc -p（noEmit）+ 漂移核对。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eraseTypes } from "./erase-types.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const entry = path.join(here, "ts-app/app.ts");
const outfile = path.join(root, "pi-app/src/main/assets/app.js");

const out = eraseTypes(fs.readFileSync(entry, "utf8"));
fs.writeFileSync(outfile, out);
console.log(`app.js built from app.ts (${out.length} bytes)`);
