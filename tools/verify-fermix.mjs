// Fermix 接入门禁（阶段 1）：工具链脚本、pin 登记、合规文档与运行时校验必须齐全且不漂移。
//
// 只做机械可判定的静态检查：
//   - ssot/manifest.json 有合法的 Fermix pin / 版本 / ABI 字段
//   - tools/build-fermix-android.mjs 走 C23 + -O2 + strip，探测 NDK/clang/gcc/zig，不硬编码宿主机路径
//   - tools/fermix-android-compat.h 提供 API<29 的 timespec_get 兜底（bionic 只在 API 29+ 声明它）
//   - tools/check-runtime-pack.py 校验 fermix 可执行文件
//   - THIRD-PARTY.md 登记 Fermix 的双协议与版本
//   - ci.yml 真的运行本门禁和它的自测
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
function must(cond, msg) { if (!cond) failures.push(msg); }
function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}
function readJavaOrKt(className) {
  const dir = "pi-app/src/main/java/dev/pidesktop/";
  return read(`${dir}${className}.kt`) || read(`${dir}${className}.java`);
}

let ssot = null;
try { ssot = JSON.parse(read("ssot/manifest.json")); } catch { /* reported below */ }
const fmx = (ssot && ssot.fermix) || {};
must(/^[0-9a-f]{40}$/.test(fmx.commit || ""), "ssot/manifest.json: fermix.commit 缺失或不是 40 位小写 hex");
must(typeof fmx.compilerVersion === "string" && fmx.compilerVersion.length > 0, "ssot/manifest.json: fermix.compilerVersion 缺失");
must(typeof fmx.abiVersion === "string" && fmx.abiVersion.length > 0, "ssot/manifest.json: fermix.abiVersion 缺失");

const build = read("tools/build-fermix-android.mjs");
must(build !== "", "缺少 tools/build-fermix-android.mjs");
for (const [needle, why] of [
  ["-std=c23", "必须用 C23 标准编译 Stage-1 种子"],
  ["-O2", "必须 -O2 编译"],
  ["strip", "必须 strip 产物"],
  ["aarch64-linux-android26-clang", "必须探测 NDK 的 aarch64-linux-android26-clang"],
  ["ANDROID_NDK_HOME", "必须通过环境变量探测 NDK，不能硬编码路径"],
  ["zig", "必须支持 zig cc 回退"],
  ["fermix-android-compat.h", "必须带上 API<29 的 timespec_get 兼容头"],
  ["fermix1.c", "必须编译 bootstrap/seed/fermix1.c"],
  ["fermix_std.c", "必须编译 runtime/fermix_std.c"],
  ["ssot/manifest.json", "必须从 SSOT 读 Fermix pin"],
]) must(build.includes(needle), `tools/build-fermix-android.mjs: 缺少 ${needle}（${why}）`);

// 禁止硬编码宿主机绝对路径（工具链中性）；第一行的 `#!/usr/bin/env node` 不算。
const badPath = build.replace(/^#!.*\n/, "").match(/\/(?:home|Users|data\/user|usr\/bin|opt\/|tmp\/)[^\s"'`]*/);
must(!badPath, `tools/build-fermix-android.mjs: 出现硬编码宿主机路径 ${badPath ? badPath[0] : ""}`);

const compat = read("tools/fermix-android-compat.h");
must(compat.includes("__ANDROID_API__ < 29") && compat.includes("timespec_get"),
  "tools/fermix-android-compat.h: 缺少 __ANDROID_API__ < 29 的 timespec_get 兜底");

const pack = read("tools/check-runtime-pack.py");
must(pack.includes("fermix"), "tools/check-runtime-pack.py: 没有校验 fermix 可执行文件");

const tp = read("THIRD-PARTY.md");
for (const needle of ["Fermix", "Apache-2.0", "MulanPSL-2.0",
  fmx.repo || "https://github.com/fermix-lang/fermix", fmx.compilerVersion || "1.0.0-beta.1"]) {
  must(tp.includes(needle), `THIRD-PARTY.md: 缺少 Fermix 合规登记「${needle}」`);
}

const ci = read(".github/workflows/ci.yml");
must(ci.includes("tools/verify-fermix.mjs"), "ci.yml 未运行 tools/verify-fermix.mjs");
must(ci.includes("tools/verify-fermix.test.mjs"), "ci.yml 未运行 tools/verify-fermix.test.mjs");

// 内置 Fermix Skill：APK assets 里的 SKILL.md 必须在首启时播种到 agent 的 skills 目录
const SKILL_PATH = "pi-app/src/main/assets/skills/fermix/SKILL.md";
const skill = read(SKILL_PATH);
must(skill !== "", `缺少内置技能 ${SKILL_PATH}`);
if (skill) {
  const fm = skill.match(/^---\n([\s\S]*?)\n---/);
  must(!!fm, "SKILL.md: 缺少 YAML frontmatter");
  if (fm) {
    must(/^name:\s*fermix\s*$/m.test(fm[1]), "SKILL.md: frontmatter name 必须是 fermix");
    must(/^description:\s*\S/m.test(fm[1]), "SKILL.md: frontmatter description 不能为空");
  }
  for (const needle of ["check --format=json", "emit", "export-h", "bindgen-rust", "emit-fmxi",
    "build", "run", "test", "let mut", "零依赖"]) {
    must(skill.includes(needle), `SKILL.md: 缺少关键内容「${needle}」`);
  }
}
const svc = readJavaOrKt("PiService");
must(svc.includes("ensureBuiltinSkills"), "PiService: 缺少内置技能首启播种（ensureBuiltinSkills）");
must(svc.includes("home/.pi/agent/skills"), "PiService: 播种逻辑没有指向 ~/.pi/agent/skills");

if (failures.length) {
  console.error("FERMIX GATE: FAIL");
  for (const f of failures) console.error("  x " + f);
  process.exit(1);
}
console.log(`FERMIX GATE: PASS（pin ${fmx.commit.slice(0, 12)} · Fermix ${fmx.compilerVersion} · ABI ${fmx.abiVersion}）`);
