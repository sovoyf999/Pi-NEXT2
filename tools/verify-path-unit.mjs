// 路径/压缩包/本地接口校验的契约门禁。
//
// path-core.js 用 vm 以经典脚本加载；Java/Kotlin 侧实现用源码机械点名，
// 并断言两侧常量与判定语义一致（同一个数字、同一条正则思路）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/path-core.js"), "utf8"), sandbox);
const pc = sandbox.PiPathCore;
assert.ok(pc && typeof pc.originAllowed === "function", "path-core.js 必须挂 PiPathCore");
function read(rel) { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } }
let passed = 0;

// 1. 条目名：绝对路径 / 盘符 / .. 段都拒绝，正常相对路径放行
{
  for (const bad of ["/etc/passwd", "C:/win.ini", "a/../../x", "..", "a\\..\\b", ""]) {
    assert.equal(pc.unsafeEntryName(bad), true, bad);
  }
  for (const ok of ["a.txt", "dir/sub/file", "x/y.txt", "dir/..hidden"]) {
    assert.equal(pc.unsafeEntryName(ok), false, ok);
  }
  passed++;
}

// 2. 压缩炸弹：单条目上限与压缩比
{
  assert.equal(pc.PER_ENTRY, 64 * 1024 * 1024);
  assert.equal(pc.RATIO_LIMIT, 100);
  assert.equal(pc.entryBomb(65 * 1024 * 1024, 1024), true, "单条目超 64MB");
  assert.equal(pc.entryBomb(50 * 1024 * 1024, 1000), true, "压缩比 50000:1");
  assert.equal(pc.entryBomb(2 * 1024 * 1024, 1000), true, "2MB 压到 1000 字节（2097:1）仍是炸弹");
  assert.equal(pc.entryBomb(2 * 1024 * 1024, 1024 * 1024), false, "2MB 压到 1MB（2:1）正常放行");
  assert.equal(pc.entryBomb(100, 100), false);
  assert.equal(pc.entryBomb(2 * 1024 * 1024, 0), false, "packed=0 不按比值判");
  passed++;
}

// 3. 条目数与累计预算
{
  assert.equal(pc.MAX_ENTRIES, 2000);
  assert.equal(pc.tooManyEntries(2000), false);
  assert.equal(pc.tooManyEntries(2001), true);
  assert.equal(pc.budgetState(0, 0, 100), "ok");
  assert.equal(pc.budgetState(pc.TOTAL_LIMIT - 10, 0, 100), "total");
  assert.equal(pc.budgetState(0, pc.PER_ENTRY - 10, 100), "entry");
  passed++;
}

// 4. 本地媒体来源：非回环 / 外部 Origin 拒绝
{
  assert.equal(pc.originAllowed("", "127.0.0.1"), true);
  assert.equal(pc.originAllowed(undefined, "::1"), true);
  assert.equal(pc.originAllowed("http://127.0.0.1:8080", "127.0.0.1"), true);
  assert.equal(pc.originAllowed("null", "127.0.0.1"), true, "file:// 场景");
  assert.equal(pc.originAllowed("https://evil.example", "127.0.0.1"), false);
  assert.equal(pc.originAllowed("http://127.0.0.1:8080", "192.168.1.5"), false, "非回环对端");
  assert.equal(pc.originAllowed("http://localhost", "localhost"), true);
  passed++;
}

// 5. 导出文件名清洗
{
  assert.equal(pc.safeExportName("会话 2026/12/18.md"), "___2026_12_18.md");
  assert.equal(pc.safeExportName(""), "export");
  assert.ok(pc.safeExportName("a".repeat(200)).length <= 80);
  passed++;
}

// 6. Java/Kotlin 侧实现与纯逻辑对齐
{
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  // 双核对：canonical 之后必须再走字面路径逐段校验
  assert.ok(/literalWithinRoot\(root, f\)/.test(bridge), "safeWorkspaceFile 必须做字面路径逐段校验");
  assert.ok(/Files\.isSymbolicLink/.test(bridge), "必须用 NOFOLLOW 的 isSymbolicLink 判定");
  assert.ok(/if \(seg\.equals\("\.\."\)\) return false;/.test(bridge), "字面校验必须拒绝 .. 段");
  // 压缩包防线
  for (const needle of ["final int maxEntries = 2000", "final long perEntry = 64L * 1024 * 1024",
    "final long ratioLimit = 100L", "e.getCompressedSize()", "literalWithinRoot(outDir, out)"]) {
    assert.ok(bridge.includes(needle), `extractArchive 缺少 ${needle}`);
  }
  const media = read("pi-app/src/main/java/dev/pidesktop/MediaServer.kt");
  assert.ok(/fun originAllowed\(origin: String\?, remote: String\?\)/.test(media), "MediaServer 缺少 originAllowed");
  assert.ok(/originAllowed\(originHeader, client\.inetAddress/.test(media), "serve() 必须调用来源校验");
  assert.ok(media.includes("127\\\\.0\\\\.0\\\\.1"), "MediaServer 必须只接受回环 Origin");
  passed++;
}

// 7. 前端引入与门禁接线
{
  const html = read("pi-app/src/main/assets/index.html");
  assert.ok(html.includes('src="path-core.js"'), "index.html 没有引入 path-core.js");
  const ci = read(".github/workflows/ci.yml");
  assert.ok(ci.includes("node --check pi-app/src/main/assets/path-core.js"), "ci.yml 没有对 path-core.js 做语法检查");
  assert.ok(ci.includes("node tools/verify-path-unit.mjs"), "ci.yml 没有运行本门禁");
  passed++;
}

console.log(`path unit gate OK: ${passed}/${passed}`);