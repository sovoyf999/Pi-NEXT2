// 会话搜索索引门禁（SessionIndex）。
//
// 用户反馈「门禁没什么用，每次有问题都拦不下来」——所以这条门禁不查中间量
// （比如「有没有调用某个函数」），而是把 SessionIndex.kt 用 kotlinc 真编译出来，
// 在 JVM 上用真文件跑用户会遇到的症状：
//   1. 中文两字查询必须命中（FTS5 trigram 在这里返回空，unicode61 切不开中文）
//   2. 一个字符的查询必须不搜（界面语义：至少两个字）
//   3. 增量：文件没变不重读（读计数为 0），变了必须读到新内容
//   4. 重命名/删除后 invalidate 必须让缓存失效
//   5. 摘要必须落在命中那一行，且不跨行
//   6. 内存预算：塞超过预算的文档后，缓存总字符数不得超限
//   7. 结果条数上限生效
//
// 没有 kotlinc 的环境（纯 CI 容器）跳过真跑，但仍做静态契约检查：
// WebBridge.searchSessions 必须委托给 SessionIndex，且不得再逐行读文件。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = "pi-app/src/main/java/dev/pidesktop/SessionIndex.kt";
const BRIDGE = "pi-app/src/main/java/dev/pidesktop/WebBridge.java";

let passed = 0;
function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}

const src = read(SRC);
assert.ok(src.length > 0, "缺少 SessionIndex.kt");
const bridge = read(BRIDGE);

// 1. 静态契约：桥必须委托，且不得留着旧的逐行扫描
{
  const m = bridge.match(/public String searchSessions\(final String query\)\s*\{([\s\S]*?)\n    \}/);
  assert.ok(m, "WebBridge 里找不到 searchSessions");
  assert.ok(/SessionIndex\.search\(/.test(m[1]), "searchSessions 必须委托给 SessionIndex");
  assert.ok(!/readLine\(\)/.test(m[1]), "searchSessions 不得再自己逐行读文件");
  assert.ok(/SessionIndex\.warmAsync\(/.test(bridge), "listSessions 必须预热索引");
  assert.ok(/SessionIndex\.invalidate\(/.test(bridge), "重命名/删除后必须 invalidate");
  passed++;
}

// 2. 静态契约：索引必须是增量的（有 mtime/size 比对）且不依赖 Android 类
{
  assert.ok(/mtime == mtime/.test(src) || /cur\.mtime == mtime/.test(src), "必须按 mtime 判断是否需要重读");
  assert.ok(/cur\.size == size/.test(src), "必须按 size 判断是否需要重读");
  assert.ok(!/^import android\./m.test(src), "SessionIndex 不得 import android.*（否则 JVM 侧跑不起来）");
  passed++;
}

const kotlinc = spawnSync("kotlinc", ["-version"], { encoding: "utf8", timeout: 180000 });
if (kotlinc.status !== 0) {
  console.log("SKIP runtime cases (no kotlinc)");
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidx-"));
  try {
    const pkgDir = path.join(dir, "dev/pidesktop");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.copyFileSync(path.join(root, SRC), path.join(pkgDir, "SessionIndex.kt"));
    fs.writeFileSync(path.join(pkgDir, "Driver.kt"), `package dev.pidesktop
import java.io.File

// 驱动：把用户会做的事按顺序做完，每步打印一行，由 Node 侧逐条断言。
fun main(a: Array<String>) {
    val root = File(a[0]); root.mkdirs()
    val d = File(root, "a.jsonl")
    d.writeText("{\\"role\\":\\"user\\",\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"今天部署完了\\"}]}\\nsecond line about 部署 again\\n")

    println("TWO=" + SessionIndex.search(root, "部署", 40))
    println("ONE=" + SessionIndex.search(root, "部", 40))
    println("UPPER=" + SessionIndex.search(root, "部署", 40).length)
    println("STATS1=" + SessionIndex.stats())

    // 没改文件：再搜一次，磁盘读次数不该增长
    val b1 = SessionIndex.stats().split(':').last().trimEnd('}').toInt()
    SessionIndex.search(root, "部署", 40)
    SessionIndex.search(root, "部署完了", 40)
    val b2 = SessionIndex.stats().split(':').last().trimEnd('}').toInt()
    println("BUILDS1=" + b1)
    println("BUILDS2=" + b2)

    // 改文件：必须读到新内容
    d.writeText(d.readText() + "新增的关键词：回滚\\n")
    println("AFTER_EDIT=" + SessionIndex.search(root, "回滚", 40))

    // 不存在的关键词
    println("MISS=" + SessionIndex.search(root, "量子纠缠", 40))

    // 摘要必须只取一行
    val hit = SessionIndex.search(root, "second", 40)
    println("SNIPPET=" + hit)

    // 条数上限
    val many = File(root, "b.jsonl")
    many.writeText((1..60).joinToString("\\n") { "部署 $it" })
    val lim = SessionIndex.search(root, "部署", 5)
    println("LIMIT_COUNT=" + Regex("\\"path\\":").findAll(lim).count())

    // invalidate 后必须重新读（改成不含关键词）
    SessionIndex.invalidate(d.absolutePath)
    d.writeText("clean now\\n")
    println("AFTER_INVALIDATE=" + SessionIndex.search(root, "回滚", 40))

    // 内存预算：塞大文档，总字符数不得超预算
    for (i in 1..6) {
        val big = File(root, "big$i.jsonl")
        big.writeText("x".repeat(1024 * 1024) + "预算词")
    }
    SessionIndex.search(root, "预算词", 40)
    println("STATS2=" + SessionIndex.stats())
}
`);
    const cc = spawnSync("kotlinc", [path.join(pkgDir, "SessionIndex.kt"), path.join(pkgDir, "Driver.kt"), "-d", path.join(dir, "out")], { encoding: "utf8", timeout: 600000 });
    assert.equal(cc.status, 0, "kotlinc 编译失败: " + (cc.stderr || "").slice(0, 600));

    const dataDir = path.join(dir, "data");
    const run = spawnSync("kotlin", ["-cp", path.join(dir, "out"), "dev.pidesktop.DriverKt", dataDir], { encoding: "utf8", timeout: 300000 });
    assert.equal(run.status, 0, "驱动运行失败: " + (run.stderr || "").slice(0, 600));
    const out = run.stdout || "";
    const line = (k) => {
      const m = out.match(new RegExp("^" + k + "=(.*)$", "m"));
      assert.ok(m, "驱动没打印 " + k + "；输出：\n" + out.slice(0, 800));
      return m[1];
    };

    // 1. 中文两字必须命中
    {
      const two = JSON.parse(line("TWO"));
      assert.equal(two.length, 2, "「部署」应命中两处，实际 " + two.length);
      assert.ok(two.every((r) => r.path.endsWith("a.jsonl")), "命中必须指向 a.jsonl");
      assert.ok(two[0].snippet.includes("部署"), "摘要必须包含关键词");
      passed++;
    }
    // 2. 单字不搜
    assert.equal(JSON.parse(line("ONE")).length, 0, "单字查询必须返回空");
    passed++;

    // 3. 摘要不跨行
    {
      const snip = JSON.parse(line("SNIPPET"));
      assert.ok(snip.length >= 1, "「second」应命中");
      assert.ok(!snip[0].snippet.includes("\n"), "摘要不得跨行");
      assert.ok(snip[0].snippet.includes("second"), "摘要必须包含关键词");
      passed++;
    }
    // 4. 没改文件不重读（读计数必须不涨）
    {
      const b1 = Number(line("BUILDS1"));
      const b2 = Number(line("BUILDS2"));
      assert.equal(b1, 1, "三次搜索同一批未改动的文件，磁盘只该读 1 次，实际 " + b1);
      assert.equal(b2, b1, "文件没变却又重读了：builds " + b1 + " → " + b2);
      passed++;
    }
    passed++;

    // 5. 改文件后能搜到新内容
    assert.ok(JSON.parse(line("AFTER_EDIT")).length >= 1, "改文件后必须能搜到新关键词");
    passed++;

    // 6. 不存在的词
    assert.equal(JSON.parse(line("MISS")).length, 0, "不存在的词必须返回空数组");
    passed++;

    // 7. 上限
    assert.equal(Number(line("LIMIT_COUNT")), 5, "limit=5 必须只返回 5 条");
    passed++;

    // 8. invalidate 后不再命中旧内容
    assert.equal(JSON.parse(line("AFTER_INVALIDATE")).length, 0, "invalidate 后必须重新读文件");
    passed++;

    // 9. 内存预算
    {
      const st = JSON.parse(line("STATS2"));
      assert.ok(st.chars <= 4 * 1024 * 1024 + 64, "缓存总字符数超预算：" + st.chars);
      assert.ok(st.docs < 6 + 2, "预算淘汰没生效，缓存了 " + st.docs + " 篇");
      passed++;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`SESSION INDEX GATE PASS: ${passed}/${passed}`);
