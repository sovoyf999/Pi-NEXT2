// 从 WebBridge.java 生成 bridge.d.ts。
//
// 为什么不手写：140 个方法，Java 加一个、改一个签名，手写声明必然漂移。
// 桥接契约已经在 Java 侧由门禁强制对齐，TS 声明直接从同一份源码抽。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JAVA_DIR = path.join(root, "pi-app/src/main/java/dev/pidesktop");
const OUT = path.join(root, "tools/ts/bridge.d.ts");

function javaSource() {
  for (const name of ["WebBridge", "MainActivity"]) {
    for (const ext of ["kt", "java"]) {
      const p = path.join(JAVA_DIR, `${name}.${ext}`);
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error("找不到 WebBridge / MainActivity 源码");
}

const src = fs.readFileSync(javaSource(), "utf8");
const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+([\w<>[\].]+)\s+(\w+)\s*\(([^)]*)\)/g;

function tsType(javaType) {
  const t = javaType.trim();
  if (t === "void") return "void";
  if (t === "boolean") return "boolean";
  if (/^(int|long|double|float|short|byte)$/.test(t)) return "number";
  if (t === "String") return "string";
  if (/^\w+\[\]$/.test(t)) return tsType(t.slice(0, -2)) + "[]";
  return "unknown"; // 复杂类型先 unknown，用到时再收紧
}

const methods = [];
let m;
while ((m = re.exec(src)) !== null) {
  const [, ret, name, args] = m;
  const params = args.trim() === "" ? [] : args.split(",").map((a) => {
    const parts = a.trim().replace(/^final\s+/, "").split(/\s+/);
    const pName = parts.pop();
    return `${pName}: ${tsType(parts.join(" "))}`;
  });
  methods.push(`  ${name}(${params.join(", ")}): ${tsType(ret)};`);
}
if (methods.length === 0) throw new Error("没有抽到任何 @JavascriptInterface 方法");

const out = `// 由 tools/gen-bridge-dts.mjs 从 ${path.basename(javaSource())} 生成，勿手改。
// Java 侧改签名后重跑生成器；verify-governance 会核对数量一致。

export interface AndroidBridge {
${methods.join("\n")}
}

declare global {
  interface Window {
    AndroidBridge: AndroidBridge;
  }
}
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out);
console.log(`bridge.d.ts: ${methods.length} methods -> ${path.relative(root, OUT)}`);
