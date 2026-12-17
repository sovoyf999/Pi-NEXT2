---
name: fermix
description: "使用 Fermix 编程语言（Stage-1 编译器 fermix）编写、静态检查、导出 C 头/绑定与 .fmxi 接口。用户提到 Fermix、.fmx 文件、fermix check/emit/export-h/bindgen-rust 时使用。"
---

# Fermix 编程语言

Fermix 是一门面向系统编程的静态类型语言，自带 Stage-1 编译器 `fermix`（ABI v1.0.0-beta.1）。
本机运行时里如果装有 `bin/fermix`，它会出现在 `PATH` 里；先跑 `command -v fermix` 确认。

## 先确认环境（很重要）

`fermix` 的子命令分两类，不要混淆：

| 类别 | 子命令 | 依赖 |
| --- | --- | --- |
| 零依赖，直接能跑 | `check`、`emit`、`export-h`、`bindgen-rust`、`emit-fmxi`、`emit-tv`、`emit-lean`、`version` | 只需要 `fermix` 本体 |
| 需要 C 编译器 | `build`、`run`、`test` | 需要本机有 C23 编译器（`clang` / `gcc` / `zig`）。**本机 Pi 运行时默认不含 C 编译器**，先 `command -v clang gcc zig` 检查；找不到就改用 `check` / `emit`，不要反复尝试 `build` |

如果 `command -v fermix` 找不到：说明当前运行时包还没带 Fermix（它由仓库的
`tools/build-fermix-android.mjs` 构建后打进 `usr.zip` 的 `bin/fermix`）。直接把情况告诉用户，
不要下载来源不明的二进制。

## 常用命令

```sh
fermix --version                         # 版本与 ABI
fermix check foo.fmx                      # 静态语义/安全/契约检查；无输出即通过，报错 exit 1
fermix check --format=json foo.fmx        # 机器可读诊断数组，用来驱动自修复循环
fermix emit foo.fmx foo.c                 # 生成 ISO C23/C99/C89 源码
fermix emit --lib --c-std=c99 foo.fmx out # 生成 out.h + out.c 库
fermix export-h --c-std=c99 foo.fmx -o foo.h   # 只导出 C 公共 ABI 头
fermix bindgen-rust foo.fmx -o foo.rs     # 零 unsafe 的 Rust FFI 绑定
fermix emit-fmxi foo.fmx -o foo.fmxi      # 稳定模块接口 .fmxi（ABI v1.0 B26）
fermix build foo.fmx -o foo               # 编译成本机可执行文件（要 C 编译器）
fermix run foo.fmx                        # 编译并运行（要 C 编译器）
fermix test foo.fmx                       # 跑顶层 fn test_*()（要 C 编译器）
```

注意参数名：导出 C 标准是 `--c-std=c99`（不是 `--std=c99`）；`emit` 的库模式是 `--lib`。
`build --emit-c foo.fmx -o foo.c` 可在没有 C 编译器时只生成 C 源码。

## `--format=json` 诊断自修复循环

1. 把代码写到 `.fmx` 文件，跑 `fermix check --format=json file.fmx`。
2. 输出是一个 JSON 诊断数组（干净时是 `[]`）：
   `[{"file":"…","severity":"error","line":25,"col":25,"end_col":26,"code":"E1002","function":"bad","message":"…","hint":null}]`
3. 按 `code` + `line/col` 逐条修：常见码 `E1001`（字段存裸引用）、`E1002`（sink 移动后使用）、
   `E1003`（inout 别名冲突）、`E1005`（未定义符号）、`E1006`（类型不匹配）、`E1007`（调用参数个数/模式不匹配）、
   `E1008`（改不可变绑定）、`E2004`（调 extern "C" 没写 `using (FFI)`）、`E4001`（跨 C ABI 传非 frozen struct）。
4. 修完再跑 `check --format=json`，直到输出 `[]`，不要凭猜测跳过诊断。

## 核心语法差异（禁止套用 Rust 语法）

Fermix **不是 Rust**。不要写 `let mut` / `impl` / `match` 的 Rust 写法，也不要用 `println!`：

- 变量：不可变 `let x: i32 = 1;`；可变用 **`var`**：`var acc: i64 = 0;`（没有 `let mut`）。
- 类型写在冒号后面：`let p: Vec2 = Vec2.{ x: 3, y: 4 };` —— 结构体字面量是 `Type.{ field: v }`。
- 函数签名 `fn name(a: T, inout b: U) -> R ! Err`；`inout` 是独占可变借用（调用处写 `foo(inout x)`），
  `sink` 表示所有权转移。
- 能力要显式声明：`fn main() -> i32 using (FFI) { ... }`；调用 `extern "C"` 必须 `using (FFI)`。
- 错误是返回值：`fn f() -> T ! E`，调用处 `f() catch e => fallback` 或 `?`。
- 数值/别名：`pub` 才对外可见；`frozen struct` 才允许跨 C ABI 按值传递；`resilient struct` 对外是不透明句柄。
- 契约：`where requires(cond)` / `static ensures` 写在签名后面。
- 入口是 `fn main() -> i32 { return 0; }`；打印用 `@print_kv("k", v)` 这类内建。

## 参考

- 语言规范与诊断码：上游 `<https://github.com/fermix-lang/fermix>` 的 `SPEC.md`（ABI 章节 §3.12、诊断码 §5）。
- 本仓的 pin / 版本在 `ssot/manifest.json` 的 `fermix` 字段；错题一定对照版本，不要凭记忆。
