#!/usr/bin/env node
// Fermix Stage-1 编译器（纯 C23 种子，零 Rust）的 arm64-v8a / Android API 26+ 构建脚本。
//
// 上游：https://github.com/fermix-lang/fermix
// 源码：<fermix>/bootstrap/seed/fermix1.c + <fermix>/runtime/fermix_std.c（配 -I runtime）
// 工具链探测（全部靠环境变量 / PATH，禁止硬编码宿主机绝对路径）：
//   1. --cc / FERMIX_CC / CC 显式指定（可带参数，如 "zig cc"）
//   2. Android NDK：$ANDROID_NDK_HOME|$ANDROID_NDK_ROOT 下的 aarch64-linux-android26-clang
//   3. PATH 上的 aarch64-linux-android26-clang
//   4. 宿主机 clang（自动加 --target=aarch64-linux-android26）
//   5. 宿主机 gcc
//   6. zig cc（-target aarch64-linux-android26）
//
// 用法：
//   node tools/build-fermix-android.mjs [--src <fermix 源码目录>] [--out <输出路径>]
//                                       [--cc <编译器>] [--skip-pin-check] [--json]
// 环境变量：
//   FERMIX_SRC   fermix 源码目录（默认：仓库同级的 ../fermix）
//   FERMIX_CC    等同 --cc
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPAT_H = path.join(root, "tools", "fermix-android-compat.h");
const SSOT = path.join(root, "ssot", "manifest.json");

function die(msg) {
  console.error("build-fermix-android: " + msg);
  process.exit(1);
}

function usage() {
  console.log(
    "用法: node tools/build-fermix-android.mjs [options]\n" +
    "  --src <dir>        Fermix 源码目录（默认 $FERMIX_SRC 或 ../fermix）\n" +
    "  --out <file>       输出可执行文件（默认 build/fermix/fermix）\n" +
    "  --cc <compiler>    显式编译器/命令（如 clang、gcc、\"zig cc\"）\n" +
    "  --skip-pin-check   跳过与 ssot/manifest.json 里 fermix.commit 的比对\n" +
    "  --json             以 JSON 输出构建摘要\n" +
    "  -h, --help         显示本帮助\n");
}

function parseArgs(argv) {
  const o = { src: null, out: null, cc: null, skipPin: false, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--src") o.src = argv[++i];
    else if (a.startsWith("--src=")) o.src = a.slice(6);
    else if (a === "--out") o.out = argv[++i];
    else if (a.startsWith("--out=")) o.out = a.slice(6);
    else if (a === "--cc") o.cc = argv[++i];
    else if (a.startsWith("--cc=")) o.cc = a.slice(5);
    else if (a === "--skip-pin-check") o.skipPin = true;
    else if (a === "--json") o.json = true;
    else if (a === "-h" || a === "--help") o.help = true;
    else die("未知参数: " + a + "（--help 看用法）");
  }
  return o;
}

function splitCmd(s) {
  return String(s).trim().split(/\s+/).filter(Boolean);
}

function lookPath(name) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch { /* next */ }
  }
  return null;
}

/**
 * 找到 NDK 的 aarch64-linux-android26-clang 包装器与 sysroot（只看环境变量，无硬编码路径）。
 * 官方预编译的 NDK 包装器是给 x86_64 桌面主机的；在 arm64 安卓主机上不能直接 exec，
 * 这时改由宿主机 clang 带 --target + NDK sysroot（+ NDK 的 libunwind 资源目录）编译，
 * 用的是同一套 NDK 头文件与 API 26 的库。
 */
function ndkInfo() {
  const bases = [process.env.ANDROID_NDK_HOME, process.env.ANDROID_NDK_ROOT, process.env.ANDROID_NDK]
    .filter(Boolean);
  for (const base of bases) {
    const prebuiltRoot = path.join(base, "toolchains", "llvm", "prebuilt");
    let hosts = [];
    try { hosts = fs.readdirSync(prebuiltRoot); } catch { continue; }
    for (const h of hosts) {
      const pre = path.join(prebuiltRoot, h);
      const clang = path.join(pre, "bin", "aarch64-linux-android26-clang");
      const sysroot = path.join(pre, "sysroot");
      try { fs.accessSync(clang, fs.constants.X_OK); } catch { continue; }
      const probe = spawnSync(clang, ["--version"], { encoding: "utf8", timeout: 15000 });
      let unwind = null;
      try {
        const clangDir = path.join(pre, "lib", "clang");
        for (const v of fs.readdirSync(clangDir)) {
          const d = path.join(clangDir, v, "lib", "linux", "aarch64");
          try { fs.accessSync(path.join(d, "libunwind.a")); unwind = d; break; } catch { /* next */ }
        }
      } catch { /* ignore */ }
      return { base, host: h, clang, sysroot, runnable: probe.status === 0, unwind };
    }
  }
  return null;
}

/** 返回候选编译器列表：[{ label, argv: [bin, ...前置参数] }] */
function candidates(explicit) {
  const out = [];
  const cc = explicit || process.env.FERMIX_CC || process.env.CC || "";
  if (cc) out.push({ label: "explicit:" + cc, argv: splitCmd(cc) });
  const ndk = ndkInfo();
  if (ndk && ndk.runnable) {
    out.push({ label: "ndk:" + ndk.host + "/aarch64-linux-android26-clang", argv: [ndk.clang] });
  }
  const clang = lookPath("clang");
  // NDK 包装器在当前主机不可执行时：宿主机 clang + NDK sysroot，走同一套 NDK 头/库。
  if (ndk && !ndk.runnable && clang && fs.existsSync(ndk.sysroot)) {
    const argv = [clang, "--target=aarch64-linux-android26", "--sysroot=" + ndk.sysroot];
    if (ndk.unwind) argv.push("-L", ndk.unwind);
    out.push({ label: "clang(--target=aarch64-linux-android26, NDK sysroot " + ndk.host + ")", argv });
  }
  const ndkPath = lookPath("aarch64-linux-android26-clang");
  if (ndkPath && (!ndk || ndkPath !== ndk.clang)) out.push({ label: "path:aarch64-linux-android26-clang", argv: [ndkPath] });
  if (clang) out.push({ label: "clang(--target=aarch64-linux-android26)", argv: [clang, "--target=aarch64-linux-android26"] });
  const gcc = lookPath("gcc");
  if (gcc) out.push({ label: "gcc", argv: [gcc] });
  const zig = lookPath("zig");
  if (zig) out.push({ label: "zig cc", argv: [zig, "cc", "-target", "aarch64-linux-android26"] });
  return out;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { usage(); return; }
  if (!fs.existsSync(COMPAT_H)) die("缺少兼容头: tools/fermix-android-compat.h");
  let ssot = {};
  try { ssot = JSON.parse(fs.readFileSync(SSOT, "utf8")); } catch { die("读不了 ssot/manifest.json"); }
  const fmx = ssot.fermix || {};
  if (!fmx.commit) die("ssot/manifest.json 缺少 fermix.commit");

  const src = path.resolve(opts.src || process.env.FERMIX_SRC || path.join(root, "..", "fermix"));
  const seed = path.join(src, "bootstrap", "seed", "fermix1.c");
  const stdC = path.join(src, "runtime", "fermix_std.c");
  const stdH = path.join(src, "runtime", "fermix_std.h");
  for (const f of [seed, stdC, stdH]) {
    if (!fs.existsSync(f)) die(`找不到 Fermix 源码 ${f}（用 --src 或 FERMIX_SRC 指定源码目录）`);
  }

  // pin 校验：源码目录的 HEAD 必须等于 ssot 里的 fermix.commit
  if (!opts.skipPin) {
    const r = spawnSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" });
    if (r.status !== 0) {
      die(`无法读取 ${src} 的 git HEAD：请检出完整仓库（或 --skip-pin-check）`);
    }
    const head = String(r.stdout || "").trim();
    if (head !== fmx.commit) {
      die(`Fermix 源码 HEAD (${head}) 与 ssot/manifest.json 的 fermix.commit (${fmx.commit}) 不一致；` +
        `先 git -C <src> checkout ${fmx.commit}，或 --skip-pin-check`);
    }
  }

  const out = path.resolve(opts.out || path.join(root, "build", "fermix", "fermix"));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmpOut = out + ".tmp-" + process.pid;
  const runtimeDir = path.join(src, "runtime");
  const tries = candidates(opts.cc);
  if (!tries.length) die("找不到可用的 C23 编译器（--cc / CC / NDK / clang / gcc / zig 都没有）");

  const errors = [];
  let used = null;
  for (const c of tries) {
    const argv = [...c.argv, "-std=c23", "-O2", "-I", runtimeDir, "-include", COMPAT_H, seed, stdC, "-o", tmpOut];
    const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: 600000 });
    if (r.status === 0 && fs.existsSync(tmpOut)) { used = c; break; }
    const tail = String((r.stderr || r.stdout || "") + (r.error ? r.error.message : "")).trim().split("\n").slice(-3).join(" | ");
    errors.push(`${c.label}: ${tail || ("exit " + r.status)}`);
    try { fs.unlinkSync(tmpOut); } catch { /* ignore */ }
  }
  if (!used) die("所有候选编译器都失败：\n  " + errors.join("\n  "));

  // strip：优先用 NDK 的 llvm-strip，其次 PATH 上的 strip / llvm-strip
  const stripCands = [];
  if (used.argv[0] && /aarch64-linux-android26-clang$/.test(used.argv[0])) {
    stripCands.push(path.join(path.dirname(used.argv[0]), "llvm-strip"));
  }
  for (const n of ["strip", "llvm-strip"]) { const p = lookPath(n); if (p) stripCands.push(p); }
  let stripped = false;
  let note = "";
  for (const s of stripCands) {
    try { fs.accessSync(s, fs.constants.X_OK); } catch { continue; }
    const r = spawnSync(s, ["--strip-all", tmpOut], { encoding: "utf8" });
    if (r.status === 0) { stripped = true; break; }
  }
  // 某些 clang 发行版（如 Termux clang 带 --sysroot）会在产物里写死宿主机绝对 RUNPATH；
  // 运行时把可执行文件装在 <prefix>/bin，统一改成可重定位的 $ORIGIN/../lib。
  const patchelf = lookPath("patchelf");
  if (patchelf) {
    const r = spawnSync(patchelf, ["--set-rpath", "$ORIGIN/../lib", tmpOut], { encoding: "utf8" });
    if (r.status !== 0) note = "patchelf 失败: " + String(r.stderr || "").trim().split("\n")[0];
  }
  fs.renameSync(tmpOut, out);
  try { fs.chmodSync(out, 0o755); } catch { /* ignore */ }
  const buf = fs.readFileSync(out);
  const sha = createHash("sha256").update(buf).digest("hex");
  const summary = {
    ok: true, out, bytes: buf.length, sha256: sha, stripped,
    compiler: used.label, fermixCommit: fmx.commit, compilerVersion: fmx.compilerVersion || "",
    abiVersion: fmx.abiVersion || "",
    ...(note ? { note } : {}),
  };
  if (opts.json) console.log(JSON.stringify(summary));
  else {
    console.log(`fermix built: ${out}`);
    console.log(`  size: ${buf.length} bytes${stripped ? " (stripped)" : " (strip not available)"}`);
    console.log(`  sha256: ${sha}`);
    console.log(`  compiler: ${used.label}`);
    console.log(`  upstream: ${fmx.commit} fermix ${fmx.compilerVersion || "?"} ABI ${fmx.abiVersion || "?"}`);
  }
}

main();
