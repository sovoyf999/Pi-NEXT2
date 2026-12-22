// verify-termux-packages.mjs 的自测：证明它真能拦住「装不上 / 装坏」的清单。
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

const FILES = [
  "pi-app/src/main/assets/termux-packages.json",
  "pi-app/src/main/assets/components-panel.js",
  "pi-app/src/main/assets/extras.js",
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/app.css",
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt",
  "pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt",
  "pi-app/src/main/java/dev/pidesktop/PiService.kt",
  "pi-app/src/main/java/dev/pidesktop/MainActivity.kt",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
  "pi-app/build.gradle.kts",
];

function makeRepo(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "termux-pkg-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-termux-packages.mjs"),
    path.join(dir, "tools/verify-termux-packages.mjs"));
  for (const rel of FILES) {
    const to = path.join(dir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (mutate && mutate[rel]) {
      fs.writeFileSync(to, mutate[rel](fs.readFileSync(path.join(root, rel), "utf8")));
    } else {
      fs.copyFileSync(path.join(root, rel), to);
    }
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-termux-packages.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 60000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库必须通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0, r.out.slice(-300));
}

// 2. 坏 sha256 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/termux-packages.json": (s) => {
      const j = JSON.parse(s); j.optional[0].sha256 = "deadbeef"; return JSON.stringify(j);
    },
  }));
  chk("bad_sha_rejected", r.code !== 0 && /sha256_format/.test(r.out), r.out.slice(-200));
}

// 3. 可选包循环依赖 → 红（可选→可选本身是允许的）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/termux-packages.json": (s) => {
      const j = JSON.parse(s);
      j.optional[0].requires = [j.optional[1].id];
      j.optional[1].requires = [j.optional[0].id];
      return JSON.stringify(j);
    },
  }));
  chk("requires_cycle_rejected", r.code !== 0 && /requires_acyclic/.test(r.out), r.out.slice(-200));
}

// 4. 依赖指向不存在的 id → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/termux-packages.json": (s) => {
      const j = JSON.parse(s); j.optional[0].requires = ["no-such-pkg"]; return JSON.stringify(j);
    },
  }));
  chk("unknown_dep_rejected", r.code !== 0 && /requires_resolve/.test(r.out), r.out.slice(-200));
}

// 5. 非 https 地址 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/termux-packages.json": (s) => {
      const j = JSON.parse(s); j.optional[0].url = "http://evil.example/x.deb"; return JSON.stringify(j);
    },
  }));
  chk("http_url_rejected", r.code !== 0 && /urls_https/.test(r.out), r.out.slice(-200));
}

// 6. applicationId 长到放不下补位 → 红（等长别名不成立）
{
  const r = runIn(makeRepo({
    "pi-app/build.gradle.kts": (s) => s.replace(/applicationId\s*=\s*"[^"]+"/, 'applicationId = "dev.tau.application"'),
  }));
  chk("long_application_id_rejected", r.code !== 0 && /alias_pad_room/.test(r.out), r.out.slice(-200));
}

// 7. 面板少了 termux 结果回调 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) => s.replace(/window\.piTermuxResult/g, "window.piOther"),
  }));
  chk("panel_missing_callback_rejected", r.code !== 0 && /panel_termux_result/.test(r.out), r.out.slice(-200));
}

// 8. 运行时解包退回外部 tar → 红（曾在应用进程里失败导致首启崩溃）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt": (s) =>
      s.replace(/XZInputStream/g, "ExternalTar").replace(/private fun extractTarXz/,
        'private fun extractTarXz() { ProcessBuilder("/system/bin/tar").start() }\n        private fun unusedExtract'),
  }));
  chk("external_tar_rejected", r.code !== 0 && /installer_no_external_tar|installer_uses_java_xz/.test(r.out), r.out.slice(-200));
}

// 9. 闸门退回「脚本没就绪就放行」→ 红（用户实测没装库也能进）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) =>
      s.replace(/gateCheck/g, "noGate").replace(/piOpenComponents\(true\)/g, "piOpenComponents(false)"),
  }));
  chk("gate_timing_regression_rejected",
    r.code !== 0 && /app_gate_waits_for_panel|app_gate_opens_locked_sheet/.test(r.out), r.out.slice(-200));
}

// 10. 装包器丢了等长前缀重写 → 红（会把 Termux 路径写死进 usr/）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace(/from\.size != to\.size/g, "false"),
  }));
  chk("missing_prefix_guard_rejected", r.code !== 0 && /kt_rejects_length_mismatch/.test(r.out), r.out.slice(-200));
}

// 11. 回退到「只猜命令文本」→ 红（1点TXT 中文无扩展名漏掉）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) => s.replace(/scanTurnArtifacts\(renderSlot\)/g, "void 0"),
  }));
  chk("artifact_fs_regression_rejected", r.code !== 0 && /artifact_fs_scan/.test(r.out), r.out.slice(-200));
}

// 12. 欢迎页闸门被砍 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) => s.replace(/function requiredLibsReady\(/, "function noRequiredLibsReady("),
  }));
  chk("welcome_gate_regression_rejected", r.code !== 0 && /welcome_libs_gate/.test(r.out), r.out.slice(-200));
}

// 13. 目录名不同步到会话标题 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) => s.replace(/syncTaskName\(slot, String\(ev\.args\.name\)\)/g, "void 0"),
  }));
  chk("task_name_regression_rejected", r.code !== 0 && /task_name_unified/.test(r.out), r.out.slice(-200));
}

// 14. xz 解包退回「调运行时 Python」→ 红（Python 在必装库里，死锁）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace(/org\.tukaani\.xz\.XZInputStream\(wrapped, 64 \* 1024 \* 1024\)\.use \{ xz ->[\s\S]*?\}/,
        'val py = File(usrDir(context), "bin/python3.14")'),
  }));
  chk("termux_python_dep_rejected", r.code !== 0 && /termux_xz_in_process/.test(r.out), r.out.slice(-200));
}

// 15. 组件库按钮回到 42vw 省略号 → 红（数量被截断）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.css": (s) => s.replace(/\.comp-actions \.chip \{[^}]*\}/, ".comp-actions .chip {}"),
  }));
  chk("comp_chip_clip_rejected", r.code !== 0 && /comp_chip_not_clipped/.test(r.out), r.out.slice(-200));
}

// 16. 进度回调退回 render() 重建整页 → 红（组件库卡死、退不出去的根因）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) =>
      s.replace(/if \(!tpatchProgress\(e\.id\)\) \{/, "if (true) {"),
  }));
  chk("progress_rebuild_rejected", r.code !== 0 && /termux_progress_no_rebuild/.test(r.out), r.out.slice(-200));
}

// 17. 欢迎页重新加回「跳过」→ 红（闸门形同虚设）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/index.html": (s) =>
      s.replace("</header>", '<button id="wSkip">跳过</button></header>'),
  }));
  chk("welcome_skip_rejected", r.code !== 0 && /welcome_no_skip/.test(r.out), r.out.slice(-200));
}

// 18. 安装中不许关闭组件库 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) =>
      s.replace(/tGate && !installing && !tRequiredReady\(\)/, "tGate && !tRequiredReady()"),
  }));
  chk("close_blocked_rejected", r.code !== 0 && /termux_close_while_installing/.test(r.out), r.out.slice(-200));
}

// 19. 并行预取被砍 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace(/Math\.min\(4, queue\.size\)/, "1"),
  }));
  chk("prefetch_serial_rejected", r.code !== 0 && /termux_prefetch_parallel/.test(r.out), r.out.slice(-200));
}

// 20. 预取退回与安装共用 termux-pkg-$id 目录 → 红（ENOENT 竞态的根因）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace(/val dir = prefetchDir\(\)/, 'val dir = File(context.cacheDir, "termux-pkg-$id")'),
  }));
  chk("prefetch_shared_dir_rejected", r.code !== 0 && /termux_prefetch_separate_dir/.test(r.out), r.out.slice(-200));
}

// 21. 下载不走 mirrorUrl → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace(/download\(mirrorUrl\(/g, "download(("),
  }));
  chk("mirror_rewrite_rejected", r.code !== 0 && /termux_mirror_rewrite/.test(r.out), r.out.slice(-200));
}

// 22. 欢迎页功能块圆角被去掉 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.css": (s) =>
      s.replace(/\.w-feature \{[^}]*\}/, (m) => m.replace(/border-radius:\s*18px/, "border-radius: 0")),
  }));
  chk("welcome_radius_rejected", r.code !== 0 && /welcome_feature_radius/.test(r.out), r.out.slice(-200));
}

// 23. 下载源 UI 被砍 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) =>
      s.replace(/function tmirrorCard\(/g, "function tXCard("),
  }));
  chk("mirror_ui_rejected", r.code !== 0 && /termux_mirror_ui/.test(r.out), r.out.slice(-200));
}

// 24. 大包单条目/总解压限额退回 → 红（ghc 会报「单个条目过大」）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace(/private const val MAX_ENTRY = 1024L \* 1024 \* 1024/, "private const val MAX_ENTRY = 512L * 1024 * 1024"),
  }));
  chk("big_pkg_limit_rejected", r.code !== 0 && /termux_big_pkg_limits/.test(r.out), r.out.slice(-200));
}

// 25. 启动预热退回 install/去掉 → 红（装一半进去被 deleteRec）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/MainActivity.kt": (s) =>
      s.replace("RuntimeInstaller.ensure(applicationContext", "RuntimeInstaller.install(applicationContext"),
  }));
  chk("runtime_warmup_rejected", r.code !== 0 && /runtime_warmup_on_create/.test(r.out), r.out.slice(-200));
}

// 26. PiService 不走串行 ensure → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/PiService.kt": (s) =>
      s.replace("RuntimeInstaller.ensure(this, this)", "RuntimeInstaller.install(this, this)"),
  }));
  chk("runtime_serialize_rejected", r.code !== 0 && /runtime_serialized_ensure/.test(r.out), r.out.slice(-200));
}

// 27. 桥接 runtimeReady 被删 → 红（前端闸门等不到运行时）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/WebBridge.java": (s) =>
      s.replace("public boolean runtimeReady()", "public boolean runtimeReadyX()"),
  }));
  chk("runtime_ready_gate_rejected", r.code !== 0 && /runtime_ready_gate/.test(r.out), r.out.slice(-200));
}

// 28. 解包进度回调被删 → 红（大包又会卡在 0）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace("if (total >= nextReport)", "if (false)"),
  }));
  chk("unpack_progress_rejected", r.code !== 0 && /termux_unpack_progress/.test(r.out), r.out.slice(-200));
}

// 29. 前缀重写退回整文件 readBytes → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt": (s) =>
      s.replace("private fun rewriteFilePrefix(", "private fun rewriteFilePrefixOld("),
  }));
  chk("rewrite_streaming_rejected", r.code !== 0 && /termux_rewrite_streaming/.test(r.out), r.out.slice(-200));
}

// 30. 队列去重被删 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) =>
      s.replace(/if \(id0 === tcurrent \|\| tbusy\.indexOf\(id0\) >= 0\) continue;\s*if \(tqueue\.indexOf\(id0\) >= 0 \|\| addedIds\.indexOf\(id0\) >= 0\) continue;/, ""),
  }));
  chk("queue_dedupe_rejected", r.code !== 0 && /termux_queue_dedupe/.test(r.out), r.out.slice(-200));
}

// 31. 进度文案去重被删 → 红（合并到运行时 合并到运行时）
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) =>
      s.replace("if (extra === label || extra === String(p.phase || '')) extra = '';", "if (false) extra = '';"),
  }));
  chk("progress_text_dedupe_rejected", r.code !== 0 && /termux_progress_text_dedupe/.test(r.out), r.out.slice(-200));
}

// 32. 组件库弹窗圆角退回 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.css": (s) =>
      s.replace("border-radius: var(--radius-sheet, 26px) var(--radius-sheet, 26px) 0 0 !important; background-clip: padding-box;", "border-radius: 0;"),
  }));
  chk("comp_sheet_radius_rejected", r.code !== 0 && /comp_sheet_radius/.test(r.out), r.out.slice(-200));
}

// 33. 操作行按钮可被 flex 压缩 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.css": (s) =>
      s.replace("flex: 0 0 auto; /* 不许被 flex 压缩：否则圆形按钮被挤成椭圆、图标跟着缩 */", "flex: 1;"),
  }));
  chk("msg_act_shrink_rejected", r.code !== 0 && /msg_act_no_shrink/.test(r.out), r.out.slice(-200));
}

// 34. get_state 不再清理残留状态 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) =>
      s.replace("else if (S.streaming || (slot != null && slots[slot] && slots[slot].streaming)) {", "else if (false && (slot != null && slots[slot] && slots[slot].streaming)) {"),
  }));
  chk("state_reconcile_rejected", r.code !== 0 && /state_reconcile_not_streaming/.test(r.out), r.out.slice(-200));
}

// 35. agent_settled finally 兜底被删 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) =>
      s.replace("if (!settledOk) {", "if (false) {"),
  }));
  chk("agent_settled_finally_rejected", r.code !== 0 && /agent_settled_finally/.test(r.out), r.out.slice(-200));
}

// 36. message_end 后不再 get_state 对账 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/app.js": (s) =>
      s.replace("if (stopR && stopR !== 'toolUse') {", "if (false) {"),
  }));
  chk("message_end_reconcile_rejected", r.code !== 0 && /message_end_reconcile/.test(r.out), r.out.slice(-200));
}

// 37. 检查更新退回只更第一个 → 红
{
  const r = runIn(makeRepo({
    "pi-app/src/main/assets/components-panel.js": (s) =>
      s.replace("function tUpdNext()", "function tUpdNextOld()"),
  }));
  chk("update_all_rejected", r.code !== 0 && /termux_update_all/.test(r.out), r.out.slice(-200));
}

console.log(fail ? `FAILED ${fail} / ${pass + fail}` : `ok termux-packages self-test: ${pass} checks`);
process.exit(fail ? 1 : 0);
