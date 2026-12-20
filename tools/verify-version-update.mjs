// 「有没有新版」判定门禁。
//
// 为什么单独一道：改名 Pi-NEXT 时版本序列从 1.7.2 重启到 0.1β，仓库里还留着
// 一串 v1.x 的旧 tag。纯比数字会把 v1.7.2 判成「有新版」，用户点下去就被
// 降回改名前的包 —— 不报错、不崩溃，只是安静地把人推回旧版。这类 bug
// 只有把判定函数真跑一遍才拦得住。
//
// 用 kotlinc 真编译 Versioning.kt 在 JVM 上跑（它刻意不 import Android 类），
// 没有 kotlinc 的环境退回静态契约检查。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = "pi-app/src/main/java/dev/pidesktop/Versioning.kt";
const BRIDGE = "pi-app/src/main/java/dev/pidesktop/WebBridge.java";

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } };

const src = read(SRC);
const bridge = read(BRIDGE);
ok(src.length > 0, "缺少 Versioning.kt");
ok(!/^import android\./m.test(src), "Versioning 不得 import android.*（否则 JVM 侧跑不起来）");

// 桥必须委托，不能自己再算一遍
{
  const m = bridge.match(/boolean newer = cmp != Integer\.MIN_VALUE && Versioning\.isNewer\(tag, cur\);/);
  ok(!!m, "checkUpdate 必须用 Versioning.isNewer 判定");
  ok(!/LEGACY_CEILING/.test(bridge), "旧序列封顶只能有一份（Versioning.kt）");
}

const kotlinc = spawnSync("kotlinc", ["-version"], { encoding: "utf8", timeout: 180000 });
if (kotlinc.status !== 0) {
  console.log("SKIP runtime cases (no kotlinc)");
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ver-"));
  try {
    const pkg = path.join(dir, "dev/pidesktop");
    fs.mkdirSync(pkg, { recursive: true });
    fs.copyFileSync(path.join(root, SRC), path.join(pkg, "Versioning.kt"));
    fs.writeFileSync(path.join(pkg, "Driver.kt"), `package dev.pidesktop

fun main() {
    val cases = listOf(
        // tag, current, 期望 isNewer
        Triple("v1.7.2", "0.1β", false),   // 旧序列：绝不能推降级
        Triple("v1.6.0", "0.1β", false),
        Triple("v1.0.0", "0.1β", false),
        Triple("v1.7.2", "1.7.2", false),  // 同名不算新
        Triple("v1.7.1", "1.7.2", false),
        Triple("v0.2.0", "0.1β", true),    // 新序列内正常升级
        Triple("v0.1.5", "0.1β", true),
        Triple("v0.0.9", "0.1β", false),   // 比本地旧
        Triple("v2.0.0", "0.1β", true),    // 真·新大版本（超出旧序列封顶）
        Triple("nightly", "0.1β", false),  // 不是版本号
        Triple("release-notes", "0.1β", false)
    )
    for (c in cases) {
        println("CASE=" + c.first + "|" + c.second + "|" + Versioning.isNewer(c.first, c.second))
    }
    println("PARTS=" + (Versioning.parts("v1.7.2")?.joinToString(",") ?: "null"))
    println("PARTS_NULL=" + (Versioning.parts("nightly") == null))
    println("CMP=" + Versioning.compare("1.7.2", "1.7.10"))
}
`);
    const cc = spawnSync("kotlinc", [path.join(pkg, "Versioning.kt"), path.join(pkg, "Driver.kt"), "-d", path.join(dir, "out")], { encoding: "utf8", timeout: 600000 });
    ok(cc.status === 0, "kotlinc 编译失败: " + (cc.stderr || "").slice(0, 500));

    const run = spawnSync("kotlin", ["-cp", path.join(dir, "out"), "dev.pidesktop.DriverKt"], { encoding: "utf8", timeout: 300000 });
    ok(run.status === 0, "驱动运行失败: " + (run.stderr || "").slice(0, 500));
    const out = run.stdout || "";

    const expected = [
      ["v1.7.2", "0.1β", "false"],
      ["v1.6.0", "0.1β", "false"],
      ["v1.0.0", "0.1β", "false"],
      ["v1.7.2", "1.7.2", "false"],
      ["v1.7.1", "1.7.2", "false"],
      ["v0.2.0", "0.1β", "true"],
      ["v0.1.5", "0.1β", "true"],
      ["v0.0.9", "0.1β", "false"],
      ["v2.0.0", "0.1β", "true"],
      ["nightly", "0.1β", "false"],
      ["release-notes", "0.1β", "false"],
    ];
    for (const [tag, cur, want] of expected) {
      const line = `CASE=${tag}|${cur}|${want}`;
      ok(out.includes(line), `判定错误：${tag} vs ${cur} 期望 newer=${want}；输出：\n${out.slice(0, 600)}`);
    }
    ok(/PARTS=1,7,2/.test(out), "parts 解析 v1.7.2 应为 1,7,2");
    ok(/PARTS_NULL=true/.test(out), "parts(\"nightly\") 必须返回 null（无法比较 ≠ 已是最新）");
    ok(/CMP=-1/.test(out), "1.7.2 应小于 1.7.10（按段比较，不是按字符串）");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`VERSION UPDATE GATE PASS: ${passed}/${passed}`);
