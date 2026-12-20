// verify-16kb.mjs 的自测：证明它真能拦住 16 KB 未对齐的 .so。
//
// 这条门禁只在 16 KB 页设备上才「显形」（普通手机上一切正常），所以必须用
// 人造样本证明它会红：造一个 PT_LOAD 对齐 0x1000 的 64 位 ELF，门禁必须失败；
// 换成 0x4000 必须通过。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + String(extra).slice(0, 300) : "")); }
}

/** 造一个最小 64 位小端 ELF，只有一个 PT_LOAD，p_align 可指定。 */
function fakeElf(align) {
  const buf = Buffer.alloc(64 + 56 + 16);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // ELFDATA2LSB
  buf[6] = 1;
  buf.writeBigUInt64LE(2n, 16); // e_type ET_EXEC
  buf.writeBigUInt64LE(0xb7n, 18); // e_machine AArch64
  buf.writeBigUInt64LE(1n, 20); // e_version
  buf.writeBigUInt64LE(0n, 24); // e_entry
  buf.writeBigUInt64LE(64n, 32); // e_phoff
  buf.writeBigUInt64LE(0n, 40); // e_shoff
  buf.writeUInt32LE(0, 48); // e_flags
  buf.writeUInt16LE(64, 52); // e_ehsize
  buf.writeUInt16LE(56, 54); // e_phentsize
  buf.writeUInt16LE(1, 56); // e_phnum
  const ph = 64;
  buf.writeUInt32LE(1, ph); // p_type PT_LOAD
  buf.writeUInt32LE(5, ph + 4); // p_flags
  buf.writeBigUInt64LE(0n, ph + 8); // p_offset
  buf.writeBigUInt64LE(0n, ph + 16); // p_vaddr
  buf.writeBigUInt64LE(0n, ph + 24); // p_paddr
  buf.writeBigUInt64LE(16n, ph + 32); // p_filesz
  buf.writeBigUInt64LE(16n, ph + 40); // p_memsz
  buf.writeBigUInt64LE(BigInt(align), ph + 48); // p_align
  return buf;
}

function makeRepo(align) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kb16-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-16kb.mjs"), path.join(dir, "tools/verify-16kb.mjs"));
  fs.mkdirSync(path.join(dir, "pi-app/src/main/jniLibs/arm64-v8a"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pi-app/src/main/jniLibs/arm64-v8a/libfake.so"), fakeElf(align));
  // usr.zip：放一个合法的空 zip（只有 EOCD），门禁不应因它报错
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/usr.zip"), eocd);
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-16kb.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 120000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /16KB GATE PASS/.test(r.out), r.out.slice(0, 400));
}

// 2. 4 KB 对齐必须红
{
  const dir = makeRepo(0x1000);
  try {
    const r = runIn(dir);
    chk("rejects_4k_aligned", r.code !== 0 && /libfake\.so/.test(r.out) && /0x1000/.test(r.out), r.out.slice(0, 400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 3. 16 KB 对齐必须绿
{
  const dir = makeRepo(0x4000);
  try {
    const r = runIn(dir);
    chk("accepts_16k_aligned", r.code === 0 && /16KB GATE PASS/.test(r.out), r.out.slice(0, 400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 4. 2 MB 对齐（新工具链默认）也必须绿
{
  const dir = makeRepo(0x200000);
  try {
    const r = runIn(dir);
    chk("accepts_2m_aligned", r.code === 0, r.out.slice(0, 400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 5. 含 SVE 指令的库必须红（这台设备内核没开 SVE，装了会 SIGILL）
//
// 用人造样本而不是真编一个库：门禁只要在反汇编里看到 z0./ptrue/whilelt 就该报。
// 这里塞一段伪造的 objdump 输出到临时目录，通过 PATH 让它先被找到。
{
  const dir = makeRepo(0x4000);
  const fakeBin = path.join(dir, "fakebin");
  fs.mkdirSync(fakeBin, { recursive: true });
  const fakeObjdump = path.join(fakeBin, "objdump");
  fs.writeFileSync(fakeObjdump, `#!/bin/sh
echo "  4005a0:\t25 8e 4a 04\tadd\tz0.s, z0.s, z1.s"
`);
  fs.chmodSync(fakeObjdump, 0o755);
  try {
    const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-16kb.mjs")], {
      cwd: dir, encoding: "utf8", timeout: 120000,
      env: { ...process.env, PATH: fakeBin + path.delimiter + (process.env.PATH || "") },
    });
    chk("rejects_sve_instructions", r.status !== 0 && /含 SVE 指令/.test((r.stdout || "") + (r.stderr || "")),
      ((r.stdout || "") + (r.stderr || "")).slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(`16KB gate self-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
