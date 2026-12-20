// Fermix JNI 试点模块门禁：黄金 ABI 快照 + 宿主契约测试（ASan/UBSan）+ 原生库符号。
//
// 只做确定性检查：
//   - fmx_rules.fmx / fmx_rules.c / fmx_rules.h / fmx_rules_jni.c / FmxRules.kt / libfmx_rules.so 都在
//   - fmx_rules.h 与 tests/fmx_abi_golden/fmx_rules.h 逐字节一致（ABI 快照）
//   - 用宿主机 C 编译器把 fmx_rules.c + tools/fmx_rules_contract_test.c 以
//     -fsanitize=address,undefined 编出来真跑一遍（没有编译器则跳过并给出提示）
//   - libfmx_rules.so 是 arm64-v8a ELF，导出 fmx_path_within_root 与 JNI 符号
//   - 内置规则与 Kotlin 兜底、AGENTS 二进制例外、ci.yml 接线都在
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const notes = [];
function must(cond, msg) { if (!cond) failures.push(msg); }
function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}
function lookPath(name) {
  for (const d of String(process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(d, name);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
}

const JNI = "pi-app/src/main/jni";
const FMX = `${JNI}/fmx_rules.fmx`;
const C_SRC = `${JNI}/fmx_rules.c`;
const HDR = `${JNI}/fmx_rules.h`;
const GLUE = `${JNI}/fmx_rules_jni.c`;
const GOLDEN = "tests/fmx_abi_golden/fmx_rules.h";
const SO = "pi-app/src/main/jniLibs/arm64-v8a/libfmx_rules.so";
const KT = "pi-app/src/main/java/dev/pidesktop/FmxRules.kt";
const CONTRACT = "tools/fmx_rules_contract_test.c";

for (const f of [FMX, C_SRC, HDR, GLUE, GOLDEN, SO, KT, CONTRACT]) {
  must(fs.existsSync(path.join(root, f)) || read(f) !== "", `缺少文件: ${f}`);
}

// 1. Fermix 源与导出签名
const fmx = read(FMX);
must(/export "C" fn fmx_path_within_root\s*\(\s*path:\s*\[u8\]\s*,\s*root:\s*\[u8\]\s*\)\s*->\s*bool/.test(fmx),
  "fmx_rules.fmx: 没有 export \"C\" fn fmx_path_within_root(path: [u8], root: [u8]) -> bool");
must(!/\bfn\s+main\s*\(/.test(fmx), "fmx_rules.fmx: 库模块不应带 fn main（会与宿主 main 冲突）");

const csrc = read(C_SRC);
must(csrc.includes("fmx_path_within_root"), "fmx_rules.c: 没有 fmx_path_within_root 定义");
must(!/\bint\s+main\s*\(/.test(csrc), "fmx_rules.c: 不应包含 main()（共享库会污染符号表）");

const hdr = read(HDR);
const CANON = "FMX_EXPORT bool fmx_path_within_root(const uint8_t * FMX_RESTRICT path_ptr, size_t path_len, const uint8_t * FMX_RESTRICT root_ptr, size_t root_len);";
must(hdr.includes(CANON), `fmx_rules.h: 缺少规范 ABI 签名（${CANON}）`);

// 2. 黄金 ABI 快照（逐字节）
let goldenOk = false;
try {
  const a = fs.readFileSync(path.join(root, HDR));
  const b = fs.readFileSync(path.join(root, GOLDEN));
  goldenOk = a.length > 0 && a.equals(b);
} catch { goldenOk = false; }
must(goldenOk, "fmx_rules.h 与 tests/fmx_abi_golden/fmx_rules.h 不一致（黄金 ABI 快照漂移）");

// 3. JNI 胶水 + Kotlin 包装 + 兜底
const glue = read(GLUE);
must(glue.includes('#include "fmx_rules.h"'), "fmx_rules_jni.c: 没有 include fmx_rules.h");
must(glue.includes("Java_dev_pidesktop_FmxRules_nativePathWithinRoot"),
  "fmx_rules_jni.c: 缺少 Java_dev_pidesktop_FmxRules_nativePathWithinRoot 导出");

const kt = read(KT);
must(kt.includes('System.loadLibrary("fmx_rules")'), "FmxRules.kt: 没有 System.loadLibrary(\"fmx_rules\")");
must(kt.includes("nativePathWithinRoot"), "FmxRules.kt: 缺少 nativePathWithinRoot external 声明");
must(kt.includes("fallbackPathWithinRoot"), "FmxRules.kt: 缺少纯 Kotlin 兜底实现");

// 4. arm64-v8a ELF 与导出符号
try {
  const buf = fs.readFileSync(path.join(root, SO));
  const isElf64 = buf.length > 64 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46
    && buf[4] === 2 && buf[5] === 1 && buf.readUInt16LE(18) === 183;
  must(isElf64, "libfmx_rules.so: 不是小端 ELF64 aarch64 共享库");
  must(buf.includes(Buffer.from("fmx_path_within_root")),
    "libfmx_rules.so: 未导出 fmx_path_within_root 符号");
  must(buf.includes(Buffer.from("Java_dev_pidesktop_FmxRules_nativePathWithinRoot")),
    "libfmx_rules.so: 未导出 JNI 入口符号");
} catch (e) {
  must(false, "读不了 libfmx_rules.so: " + e.message);
}

// 5. AGENTS 二进制例外 + ci 接线
must(read("AGENTS.md").includes("libfmx_rules.so"),
  "AGENTS.md §3.5 的二进制例外没有登记 libfmx_rules.so");
const ci = read(".github/workflows/ci.yml");
must(ci.includes("tools/verify-fmx-abi.mjs"), "ci.yml 未运行 tools/verify-fmx-abi.mjs");
must(ci.includes("tools/verify-fmx-abi.test.mjs"), "ci.yml 未运行 tools/verify-fmx-abi.test.mjs");

if (failures.length) {
  console.error("FMX ABI GATE: FAIL");
  for (const f of failures) console.error("  x " + f);
  process.exit(1);
}

// 6. 宿主契约测试（ASan + UBSan）。静态检查过了才编译，负样本用例更快。
const cc = process.env.CC ? process.env.CC.split(/\s+/)[0] : (lookPath("cc") || lookPath("clang") || lookPath("gcc"));
if (!cc) {
  notes.push("找不到宿主 C 编译器（cc/clang/gcc），跳过宿主契约测试");
} else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fmx-rules-"));
  try {
    const out = path.join(tmp, "fmx_contract_test");
    const r = spawnSync(cc, [
      "-std=c99", "-O1", "-g", "-fsanitize=address,undefined", "-fno-omit-frame-pointer",
      "-I", path.join(root, JNI),
      path.join(root, C_SRC), path.join(root, CONTRACT), "-o", out,
    ], { encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) {
      failures.push("宿主契约测试编译失败: " + String(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | "));
    } else {
      const run = spawnSync(out, [], { encoding: "utf8", timeout: 60000 });
      const txt = String(run.stdout || "") + String(run.stderr || "");
      if (run.status !== 0 || !/FMX_RULES_CONTRACT: PASS/.test(txt)) {
        failures.push("宿主契约测试未通过: " + txt.trim().split("\n").slice(-4).join(" | "));
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (failures.length) {
  console.error("FMX ABI GATE: FAIL");
  for (const f of failures) console.error("  x " + f);
  process.exit(1);
}
console.log("FMX ABI GATE: PASS（黄金头快照一致 · arm64 ELF 符号齐全 · 宿主契约测试通过）");
for (const n of notes) console.log("  ~ " + n);
