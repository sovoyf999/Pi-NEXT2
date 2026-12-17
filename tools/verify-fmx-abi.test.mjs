// verify-fmx-abi.mjs 的自测：临时仓库里逐条制造违规，确认每条都会真的变红。
// 干净样例会真跑一遍宿主契约测试（ASan+UBSan），证明编译链路本身可用。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}

const COPY = [
  "tools/verify-fmx-abi.mjs",
  "tools/fmx_rules_contract_test.c",
  "pi-app/src/main/jni/fmx_rules.fmx",
  "pi-app/src/main/jni/fmx_rules.c",
  "pi-app/src/main/jni/fmx_rules.h",
  "pi-app/src/main/jni/fmx_rules_jni.c",
  "pi-app/src/main/jniLibs/arm64-v8a/libfmx_rules.so",
  "pi-app/src/main/java/dev/pidesktop/FmxRules.kt",
  "tests/fmx_abi_golden/fmx_rules.h",
];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fmx-abi-gate-"));
  for (const rel of COPY) {
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, rel), dst);
  }
  fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "二进制例外: gradle-wrapper.jar 与 libfmx_rules.so\n");
  fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"),
    "steps:\n  - run: node tools/verify-fmx-abi.mjs\n  - run: node tools/verify-fmx-abi.test.mjs\n");
  return dir;
}
function run(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-fmx-abi.mjs")], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const cleanup = [];
function repo() { const d = makeRepo(); cleanup.push(d); return d; }

// 1. 干净样例通过（含真实契约测试编译运行）
let d = repo();
let r = run(d);
chk("clean_passes", r.code === 0 && /FMX ABI GATE: PASS/.test(r.out), r.out.slice(0, 400));

// 2. 黄金头快照漂移
d = repo();
fs.appendFileSync(path.join(d, "tests/fmx_abi_golden/fmx_rules.h"), "\n/* drift */\n");
r = run(d);
chk("golden_drift_fails", r.code !== 0 && /黄金 ABI 快照漂移/.test(r.out), r.out.slice(0, 200));

// 3. .so 不是 arm64 ELF
d = repo();
fs.writeFileSync(path.join(d, "pi-app/src/main/jniLibs/arm64-v8a/libfmx_rules.so"), "not an elf");
r = run(d);
chk("bad_so_fails", r.code !== 0 && /aarch64/.test(r.out), r.out.slice(0, 200));

// 4. JNI 胶水缺导出函数
d = repo();
fs.writeFileSync(path.join(d, "pi-app/src/main/jni/fmx_rules_jni.c"), '#include "fmx_rules.h"\n');
r = run(d);
chk("glue_missing_symbol_fails", r.code !== 0 && /nativePathWithinRoot/.test(r.out), r.out.slice(0, 200));

// 5. 库模块带 main()
d = repo();
fs.appendFileSync(path.join(d, "pi-app/src/main/jni/fmx_rules.fmx"), "\nfn main() -> i32 { return 0; }\n");
r = run(d);
chk("fmx_main_fails", r.code !== 0 && /fn main/.test(r.out), r.out.slice(0, 200));

// 6. Kotlin 包装没写 loadLibrary
d = repo();
fs.writeFileSync(path.join(d, "pi-app/src/main/java/dev/pidesktop/FmxRules.kt"),
  "object FmxRules { fun pathWithinRoot(p: String, r: String): Boolean = false }\n");
r = run(d);
chk("kotlin_loader_missing_fails", r.code !== 0 && /loadLibrary/.test(r.out), r.out.slice(0, 200));

// 7. AGENTS 未登记二进制例外
d = repo();
fs.writeFileSync(path.join(d, "AGENTS.md"), "无例外\n");
r = run(d);
chk("agents_exception_missing_fails", r.code !== 0 && /libfmx_rules\.so/.test(r.out), r.out.slice(0, 200));

// 8. ci.yml 未接线
d = repo();
fs.writeFileSync(path.join(d, ".github/workflows/ci.yml"), "steps: []\n");
r = run(d);
chk("ci_missing_fails", r.code !== 0 && /verify-fmx-abi\.mjs/.test(r.out), r.out.slice(0, 200));

// 9. 契约测试的负样本：C 实现行为改坏（头仍与黄金快照一致），宿主契约测试必须红
d = repo();
fs.writeFileSync(path.join(d, "pi-app/src/main/jni/fmx_rules.c"),
  '#include "fmx_rules.h"\n' +
  'FMX_EXPORT bool fmx_path_within_root(const uint8_t * FMX_RESTRICT path_ptr, size_t path_len, ' +
  'const uint8_t * FMX_RESTRICT root_ptr, size_t root_len) { (void)path_ptr; (void)path_len; (void)root_ptr; (void)root_len; return false; }\n');
r = run(d);
chk("contract_test_catches_bug", r.code !== 0 && /契约测试未通过/.test(r.out), r.out.slice(0, 300));

for (const x of cleanup) fs.rmSync(x, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("VERIFY FMX ABI SELFTEST FAILED"); process.exit(1); }
console.log("VERIFY FMX ABI SELFTEST PASS");
