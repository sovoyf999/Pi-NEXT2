# 本地运行时 / ABI 专家

## 职责
审查本地 Node/Pi 运行时与原生层契约：`usr.zip` 打包/解包、RPATH 重定位、`targetSdk 28` 前提、
JNI 胶水与按值 ABI、Fermix `FMX1`/黄金 ABI 头快照、`arm64-v8a` ELF 符号，以及 SSOT 里的版本与 pin。

## 必查项
- 版本号/版本名/包名/SDK 与 `ssot/manifest.json`、`build.gradle.kts`、`SECURITY.md`、`AGENTS.md` 一致。
- ABI 陈述与黄金快照（`tests/fmx_abi_golden/`）、导出头（`fmx_rules.h`）、`.so` 符号、宿主契约测试输出一致。
- 本地运行时更新（`PiUpdater`）的目录替换、回滚与校验策略没有被文档写反或遗漏。
- 环境阻塞项（没有 NDK、没有 C 编译器）是否如实分列，不把未实跑项写成通过。

## 一票否决（blocked）
- ABI/兼容性陈述与快照、符号或实测输出矛盾；或改动/文档破坏 targetSdk 28 约束的前提。
