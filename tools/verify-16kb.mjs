// 16 KB 页对齐审计（Android 15+ 的 16 KB page size 设备）。
//
// 背景：Android 15 起部分设备用 16 KB 内存页。一个 .so 的 PT_LOAD 段对齐小于
// 0x4000 时，系统装载器直接拒绝加载 —— 表现是「装得上、一用就崩」或者
// 「安装被系统拒绝」，而且只在 16 KB 设备上出现，普通手机上一切正常。
//
// 这条门禁查三层，全部是只读：
//   1. jniLibs 里的 ELF：每个 PT_LOAD 的 p_align 必须 ≥ 0x4000
//   2. usr.zip 里的 ELF（自带的 node/bash/pi/各 .so）：同上
//   3. 已构建的 APK：lib/*.so 在 zip 里的数据偏移必须是 16 KB 的整数倍
//      （对齐由 AGP 按 zipalign -P 16 做；这里验成品，不验配置）
//
// 注意 usr.zip 里有些 *.so 其实是 WebAssembly（quickjs 扩展），按 ELF 魔数跳过，
// 不要按扩展名判。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE_16K = 0x4000;

let passed = 0;
const problems = [];

/** 在 PATH 里找一个可执行文件（CI 与本机都可能有不同的 llvm 工具名）。 */
function lookTool(name) {
  for (const d of String(process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(d, name);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
}

/** 解析 ELF 的 PT_LOAD 对齐值；不是 ELF 返回 null。 */
function loadAligns(buf) {
  if (buf.length < 64) return null;
  if (buf.readUInt32BE(0) !== 0x7f454c46) return null; // \x7fELF
  const is64 = buf[4] === 2;
  const le = buf[5] === 1;
  if (!is64) return { arch: "32-bit", aligns: [] };
  const rd = (o) => (le ? buf.readBigUInt64LE(o) : buf.readBigUInt64BE(o));
  const rd32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const phoff = Number(rd(0x20));
  const phentsize = buf.readUInt16LE ? (le ? buf.readUInt16LE(0x36) : buf.readUInt16BE(0x36)) : 0;
  const phnum = le ? buf.readUInt16LE(0x38) : buf.readUInt16BE(0x38);
  const aligns = [];
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    if (off + 56 > buf.length) break;
    const type = rd32(off);
    if (type !== 1) continue; // PT_LOAD
    aligns.push(Number(rd(off + 48)));
  }
  return { arch: "64-bit", aligns };
}

function checkElf(name, buf) {
  const info = loadAligns(buf);
  if (!info) return false; // 不是 ELF（例如 wasm），跳过
  if (info.arch !== "64-bit") return true; // 32 位 ELF 不是 16 KB 设备的加载对象
  if (info.aligns.length === 0) {
    problems.push(`${name}: 没有 PT_LOAD 段，无法判断对齐`);
    return true;
  }
  const bad = info.aligns.filter((a) => a < PAGE_16K);
  if (bad.length) {
    problems.push(`${name}: PT_LOAD 对齐 ${bad.map((a) => "0x" + a.toString(16)).join(",")} < 0x4000`);
  }
  return true;
}

// 1. jniLibs
{
  const dir = path.join(root, "pi-app/src/main/jniLibs");
  let n = 0;
  if (fs.existsSync(dir)) {
    for (const abi of fs.readdirSync(dir)) {
      for (const f of fs.readdirSync(path.join(dir, abi))) {
        if (!f.endsWith(".so")) continue;
        const p = path.join(dir, abi, f);
        if (!fs.statSync(p).isFile()) continue;
        checkElf(`jniLibs/${abi}/${f}`, fs.readFileSync(p));
        n++;
      }
    }
  }
  assert.ok(n > 0, "jniLibs 里一个 .so 都没找到");
  console.log(`jniLibs: 检查了 ${n} 个 .so`);
  passed++;
}

// 1b. jniLibs 里不得出现 SVE 指令
//
// 和 16 KB 对齐同一类问题：只在特定设备上炸，普通手机上完全正常。
// clang 21 按 `-march=armv9-a` / `-mcpu=cortex-x4` 这类目标会生成 SVE 指令，
// 但多数安卓内核没给用户态开 SVE（本机 /proc/cpuinfo 的 Features 里没有 sve），
// 带 SVE 的库一加载就 SIGILL。上游 LLVM 22 才修（PR #176340）。
// 门禁只看 jniLibs（我们自己编的那两个），不去扫 usr.zip 里的第三方库。
{
  const dir = path.join(root, "pi-app/src/main/jniLibs");
  const objdump = lookTool("objdump") || lookTool("llvm-objdump");
  if (!objdump) {
    console.log("SKIP SVE check (no objdump)");
  } else {
    let scanned = 0;
    for (const abi of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      for (const f of fs.readdirSync(path.join(dir, abi))) {
        if (!f.endsWith(".so")) continue;
        const p = path.join(dir, abi, f);
        const r = spawnSync(objdump, ["-d", p], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
        if (r.status !== 0) continue;
        // z0..z31 寄存器、ptrue、whilelt 都只出现在 SVE 里
        const hit = (r.stdout || "").match(/\bz\d+\.|\bptrue\b|\bwhilelt\b/);
        if (hit) {
          problems.push(`jniLibs/${abi}/${f}: 含 SVE 指令（${hit[0]}）—— 内核没开 SVE 的设备上会 SIGILL；用 tools/build-jni.sh 重编（带 +nosve）`);
        }
        scanned++;
      }
    }
    console.log(`jniLibs: SVE 检查了 ${scanned} 个 .so`);
    passed++;
  }
}

// 2. 运行时包（usr.tar.xz，旧版是 usr.zip）
{
  const xzPath = path.join(root, "pi-app/src/main/assets/usr.tar.xz");
  const zipPath = path.join(root, "pi-app/src/main/assets/usr.zip");
  let n = 0;
  if (fs.existsSync(xzPath)) {
    // 一次解到临时目录（本机约 5 秒），再按文件扫。
    // 不要对每个成员单独跑 `tar -xOf`：那等于把 370 MB 重复解 N 遍。
    const { execFileSync } = await import("node:child_process");
    const os = await import("node:os");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi16kb-"));
    try {
      execFileSync("tar", ["-xJf", xzPath, "-C", tmp], { stdio: "ignore", maxBuffer: 64 * 1024 * 1024 });
      const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const fp = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(fp);
          else if (/\.(so|so\.\d+)$/.test(ent.name)) {
            const fd = fs.openSync(fp, "r");
            const head = Buffer.alloc(65536);
            const got = fs.readSync(fd, head, 0, 65536, 0);
            fs.closeSync(fd);
            if (got > 0 && checkElf(`usr.tar.xz:${path.relative(tmp, fp)}`, head.subarray(0, got))) n++;
          }
        }
      };
      walk(tmp);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    console.log(`usr.tar.xz: 检查了 ${n} 个 .so`);
  } else if (fs.existsSync(zipPath)) {
    const zip = fs.readFileSync(zipPath);
    const entries = readCentralDirectory(zip);
    for (const e of entries) {
      if (!/\.(so|so\.\d+)$/.test(e.name)) continue;
      const data = readEntry(zip, e);
      if (!data) continue;
      if (checkElf(`usr.zip:${e.name}`, data)) n++;
    }
    console.log(`usr.zip: 检查了 ${n} 个 .so`);
  } else {
    // 仓库按设计不含运行时包（78 MB，走 Release 分发）；CI 的源码副本里
    // 没有它。本地构建目录有 usr.tar.xz 时会照常审计 —— 不能因为 CI
    // 形态就把整条门禁变红（0.1β 的 main 上 CI 就一直卡在这里）。
    console.log("SKIP runtime pack alignment（仓库不含 usr.tar.xz / usr.zip）");
  }
  passed++;
}

// 3. 已构建的 APK（有才查）
{
  const apks = [
    "pi-app/build/outputs/apk/release/pi-app-release.apk",
    "pi-app/build/outputs/apk/debug/pi-app-debug.apk",
  ].map((r) => path.join(root, r)).filter((p) => fs.existsSync(p));
  if (!apks.length) {
    console.log("SKIP apk alignment (还没有构建产物)");
  } else {
    for (const apk of apks) {
      const buf = fs.readFileSync(apk);
      const entries = readCentralDirectory(buf);
      let n = 0, stored = 0;
      for (const e of entries) {
        if (!e.name.startsWith("lib/") || !e.name.endsWith(".so")) continue;
        // extractNativeLibs=true（本工程就是这样）时系统会把 .so 解压到
        // nativeLibraryDir 再加载，压缩条目（method 8）的 zip 内偏移无所谓，
        // 真正决定能不能加载的是 ELF 自己的 PT_LOAD 对齐。只有不压缩存放
        // （method 0，mmap 直接加载）的条目才要求 zip 偏移 16 KB 对齐。
        const data = readEntry(buf, e);
        if (data) checkElf(`${path.basename(apk)}:${e.name}`, data);
        if (e.method === 0) {
          stored++;
          const local = e.headerOffset;
          const nameLen = buf.readUInt16LE(local + 26);
          const extraLen = buf.readUInt16LE(local + 28);
          const dataOff = local + 30 + nameLen + extraLen;
          if (dataOff % PAGE_16K !== 0) {
            problems.push(`${path.basename(apk)}:${e.name}: 未压缩存放但 zip 数据偏移 ${dataOff} 不是 16 KB 对齐（余 ${dataOff % PAGE_16K}）`);
          }
        }
        n++;
      }
      console.log(`${path.basename(apk)}: 检查了 ${n} 个 lib/*.so（其中未压缩存放 ${stored} 个）`);
    }
    passed++;
  }
}

if (problems.length) {
  console.error("16 KB 对齐问题：\n  " + problems.join("\n  "));
  process.exit(1);
}
console.log(`16KB GATE PASS: ${passed}/${passed}`);

// ---- 最小 zip 读取（不引第三方库，CI 与本机都能跑） ----

function readCentralDirectory(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是合法的 zip（找不到 EOCD）");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("中央目录损坏");
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const headerOffset = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    out.push({ name, method, compSize, uncompSize, headerOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function readEntry(buf, e) {
  const local = e.headerOffset;
  if (buf.readUInt32LE(local) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(local + 26);
  const extraLen = buf.readUInt16LE(local + 28);
  const start = local + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return raw;
  if (e.method === 8) return zlib.inflateRawSync(raw);
  return null;
}
