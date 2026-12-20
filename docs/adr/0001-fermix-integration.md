# ADR-0001：渐进式接入 Fermix 与零信任工作流补齐

- 状态：Accepted（2026-12-17）
- 上游：<https://github.com/fermix-lang/fermix> @ `1197baaa0d3bd5ddca563224784abd36a0c4bcd3`（compiler / ABI `1.0.0-beta.1`，ABI 协议 `FMX1`）

## 背景

Pi Desktop 在 Android 应用私有目录里运行本地 Pi 编码代理，已有防篡改门禁、PR 治理与函数级单测红线。
Fermix 的 Stage-1 编译器只依赖纯 C23 种子源码（`bootstrap/seed/fermix1.c` + `runtime/fermix_std.c`，
零 Rust 依赖），strip 后约 1 MiB，可以交叉编译为 arm64-v8a 二进制并登记进本仓运行时，供 Pi Agent 在手机上调用。
同时 Fermix 仓库的几项零信任工作流实践（SSOT 清单、契约级测试减熵纪律、Doc Tavern 四角色对抗评审）
适合补齐本仓目前缺失的治理拼图。

## 决策

分两阶段渐进落地，全部走独立特性分支 + PR：

1. **阶段 1（工具链 + Skill + 合规）**
   - `tools/build-fermix-android.mjs`：工具链中性的 arm64-v8a（Android API 26+）构建脚本，
     依次探测 NDK `aarch64-linux-android26-clang`、宿主机 `clang`/`gcc`、`zig cc`；`-std=c23 -O2` 编译并 strip。
   - Fermix 的 commit SHA / 版本 / ABI 协议登记进 `ssot/manifest.json`（唯一事实来源）。
   - `tools/check-runtime-pack.py` 增加 `fermix` 可执行文件校验；`THIRD-PARTY.md` 如实登记版本、源码地址与双协议
     （`Apache-2.0` / `MulanPSL-2.0`）。
   - 新增内置 `fermix` Skill（`SKILL.md`），供 Pi Agent 在手机上直接调用。
2. **阶段 2（原生 JNI 试点，独立 `.so`）**
   - 选一个纯计算、无系统调用、边界清晰的独立小模块（路径/规则校验），用 Fermix 写核心逻辑，
     `fermix emit` + `fermix export-h --c-std=c99` 生成 C 与头文件，再写极薄一层 JNI 胶水编译为
     独立的 `libfmx_rules.so`。
   - **不触碰冻结的 `pi-app/src/main/jni/pty.c`**（避开 `forkpty` async-signal-safe 风险与 `allow-core-edit` 边界）。
   - 配齐宿主契约单测（`clang -fsanitize=address,undefined`）与黄金 ABI 快照门禁，接入 CI。
3. **零信任工作流补齐**
   - `ssot/manifest.json` + `tools/verify-governance.mjs` 机械一致性校验（versionCode / versionName /
     内置 Pi 运行时范围 / Fermix pin SHA）。
   - `AGENTS.md` 明确契约级测试减熵纪律，并由治理脚本机械约束。
   - Doc Tavern 扩为四角色：Android 权限与路径安全红队、本地运行时/ABI 专家、真实手机用户审稿人、CI/测试减熵评审员。

## 边界与产物归属

- 仓库只存：源码、Fermix `.fmx` 源、生成后的 C 与头文件、pin、门禁与文档。
- **不入库**：`fermix` 可执行文件、`libfmx_*.so` 预编译产物（由构建脚本产出；若确需入库，必须先更新
  `AGENTS.md` §3.5 的二进制例外清单并经 `allow-gate-edit` 审核）。
- 运行时（`usr.zip`）当前不含 C 编译器：零依赖子命令 `check`、`emit`、`export-h`、`bindgen-rust`、`emit-fmxi`
  可直接运行；`build`、`run`、`test` 需要 C 编译器，在运行时补齐前属已知限制，文档与 Skill 必须如实区分。
- 本机缺少 Android NDK 时，构建脚本回退到宿主机 `clang`（Termux clang 默认 target `aarch64-linux-android24`）
  或 `zig cc`。bionic 的 `timespec_get` 自 API 29 起才声明，脚本以 `-include tools/fermix-android-compat.h`
  提供 `clock_gettime(CLOCK_REALTIME)` 兜底，保持 API 26 目标不变。

## 回滚

- 阶段 1 不进入应用运行时执行路径：回滚 = revert 对应 PR；`ssot/manifest.json` 只是校验源。
- 阶段 2 的 `.so` 由 Kotlin 侧懒加载并用 try/catch 兜底：加载或调用失败即退回既有纯 Kotlin/JS 校验路径；
  回滚 = 移除 `.so` 并 revert 调用点。
- 所有新增门禁都带负样本 `.test.mjs`，回滚时同批删除。
