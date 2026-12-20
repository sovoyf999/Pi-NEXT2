// 类型擦除器：app.ts → app.js，除类型注解外一个字符都不改。
//
// 为什么不用 tsc/esbuild 的 printer：两者都会重排格式（tsc 改缩进和
// catch 换行，esbuild 改引号和 shorthand），而几十条门禁按源码字面量
// 做锚点（中文文案、函数调用形态、缩进）。产物必须与手写 JS 时代
// 逐字节兼容，否则门禁全红、还得把门禁锚点全改一遍 —— 那是把裁判
// 改成迎合被告，方向反了。
//
// app.ts 的类型注解形态是受控的（迁移时只加了这几种）：
//   var x: any = / : any[] / : number / : {…}[]
//   function f(a?, b?: string)          ← 可选参数
//   function f(a: string): string {     ← 参数/返回类型
//   (expr as any)
// 逐条正则擦除，注释/引号/缩进/空行原样保留。
// 擦完跑 node --check 验证语法，再跑 tsc -p 验证类型（见 verify-app-ts）。
import fs from "node:fs";

export function eraseTypes(src) {
  let s = src;
  // 1) 变量声明的类型注解：var x: T = → var x =
  //    T 覆盖 any / any[] / number / string / boolean / 对象字面量类型（含数组）
  //    例外：「: any = null」「: number = 0」这类「先置空再循环赋值」的行，
  //    checkJs 会把 null 收窄成 never；原文靠 /** @type {any} */ 压住。
  //    擦除时把 JSDoc 注解写回上一行，产物与原文逐字节一致。
  s = s.replace(
    /(\n([ \t]*))(var\s+\w+)\s*:\s*(any|number)\s*=\s*(null|0)\s*;/g,
    (m, nl, indent, decl, ty, init) => `${nl}${indent}/** @type {${ty}} */${nl}${indent}${decl} = ${init};`,
  );
  // 复合声明：var best: any = null, bestDist = Infinity;
  s = s.replace(
    /(\n([ \t]*))(var\s+\w+)\s*:\s*(any|number)\s*=\s*(null|0)\s*,/g,
    (m, nl, indent, decl, ty, init) => `${nl}${indent}/** @type {${ty}} */${nl}${indent}${decl} = ${init},`,
  );
  s = s.replace(
    /(\bvar\s+\w+)\s*:\s*(?:any\[\]|any|number|string|boolean|\{[^{}]*\}(?:\[\])?)\s*=/g,
    "$1 =",
  );
  // 2) 函数形参：name?: Type → name；name: Type → name
  //    只在形参列表里做（function …( … ) 的第一层），用逐函数处理避免误伤
  //    对象字面量里的 key: value。
  s = s.replace(/(\bfunction\s*\w*\s*\()([^)]*)(\))/g, (m, head, params, tail) => {
    if (!params.trim()) return m;
    const cleaned = params
      .split(",")
      .map((p, idx) => {
        let t = p.replace(/^(\s*)(\w+)\?(?:\s*:\s*[^,]+)?(\s*)$/, "$1$2$3")
                 .replace(/^(\s*)(\w+)\s*:\s*[^,]+(\s*)$/, "$1$2$3");
        // 原文形参是 "a, b"（逗号后单空格）；擦除 ?/类型后把前导空格规范回单空格。
        if (idx > 0) t = t.replace(/^\s+/, " ");
        return t;
      });
    return head + cleaned.join(",") + tail;
  });
  // 3) 返回类型：): T { → ) {
  //    T 覆盖 Promise<…> / 基本类型 / 联合（{kbd:boolean} | null | undefined）
  s = s.replace(/\)\s*:\s*(?:Promise<[^>]*>|[A-Za-z][\w<>\[\]| ]*|\{[^{}]*\}(?:\s*\|\s*(?:null|undefined))*)\s*\{/g, ") {");
  // 4) as any 断言。分两种：
  //    a) (x as any)._t —— 原文是 /** @type {any} */ (x)._t（checkJs 靠它
  //       压住「函数对象上挂字段」的报错），写回 JSDoc 形态；
  //    b) (x as any).y 其余 —— 原文就是 x.y，去括号；
  //    c) 独立 as any（e.target as Node 之类）直接删。
  //    不能按「(x).」泛化去括号 —— 会误伤 esc(text) 等正常括号。
  s = s.replace(/\((\w+)\s+as\s+any\)\._t/g, "/** @type {any} */ ($1)._t");
  s = s.replace(/\((\w+)\s+as\s+any\)\./g, "$1.");
  // (($('x') || {}) as any).value → /** @type {any} */ (($('x') || {})).value
  // （$ 在 TS 里返回 HTMLElement|null，|| {} 后没有 value；checkJs 靠注解压住）
  s = s.replace(/\(\(\$\('(\w+)'\) \|\| \{\}\) as any\)\.value/g,
    "/** @type {any} */ (($('$1') || {})).value");
  s = s.replace(/\s+as\s+any\b/g, "");
  s = s.replace(/contains\(e\.target as Node\)/g, "contains(/** @type {any} */ (e.target))");
  s = s.replace(/\s+as\s+Node\b/g, "");
  return s;
}

// CLI：node tools/erase-types.mjs <in.ts> <out.js>
if (process.argv[1] && process.argv[1].endsWith("erase-types.mjs")) {
  const [inPath, outPath] = process.argv.slice(2);
  if (!inPath || !outPath) {
    console.error("用法: node tools/erase-types.mjs <in.ts> <out.js>");
    process.exit(1);
  }
  const out = eraseTypes(fs.readFileSync(inPath, "utf8"));
  fs.writeFileSync(outPath, out);
  console.log(`erased ${inPath} -> ${outPath}`);
}
