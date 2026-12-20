#!/bin/sh
# 重建 jniLibs 里的两个原生库（libpty.so / libfmx_rules.so）。
#
# 为什么不在 Gradle 里编：本机没有可用的 Android CMake/NDK 交叉编译链（NDK 自带的
# clang 是 x86_64，跑不起来），所以用底座 clang 21 + NDK sysroot 手动交叉编译，
# 产物直接放进 jniLibs/。改 .c 之后跑这个脚本，别手编 —— 参数写错会生成
# 在真机上 SIGILL 的库。
#
# 目标架构的选择（这台设备是骁龙 8 Gen 3 / ARMv9.2）：
#   -march=armv9.2-a  拿到 dotprod / i8mm / bf16，这是本机 CPU 真有的
#   +nosve            必须有。clang 21 按 armv9.x 基线会生成 SVE 指令，而多数
#                     安卓内核没给用户态开 SVE（本机 /proc/cpuinfo 的 Features
#                     里没有 sve，HWCAP_SVE 也是 0），带 SVE 的库一跑就 SIGILL。
#                     上游 LLVM 22 才修（PR #176340），本机是 21.1.8。
#
# 换到别的机器上编、或要给更老的设备装，把 MARCH 改成
#   -march=armv8.6-a+dotprod+i8mm+bf16
# （armv8.6 不会带 SVE，兼容性更宽）。
#
# 用法：sh tools/build-jni.sh [--check]
#   --check 只编译到临时目录并比对，不覆盖 jniLibs（用于 CI 与门禁）
set -eu

cd "$(dirname "$0")/.." || exit 1

MARCH="-march=armv9.2-a+nosve"
NDK="${ANDROID_NDK_HOME:-$HOME/android-sdk/ndk/28.2.13676358}/toolchains/llvm/prebuilt/linux-x86_64"
SYSROOT="$NDK/sysroot"
# clang 21 默认会去找它自己那套 runtime 库（指向 Termux 的 libunwind），
# 交叉编译时必须显式指向 NDK 的 aarch64 版本，否则链接报 unable to find -l:libunwind.a。
RT="$(ls -d "$NDK"/lib/clang/*/lib/linux/aarch64 2>/dev/null | head -1)"

if [ ! -d "$SYSROOT" ]; then
    echo "找不到 NDK sysroot: $SYSROOT" >&2
    echo "设置 ANDROID_NDK_HOME，或把 NDK 装到 ~/android-sdk/ndk/" >&2
    exit 1
fi
if [ -z "$RT" ] || [ ! -d "$RT" ]; then
    echo "找不到 NDK 的 aarch64 runtime 库目录（libunwind.a 所在处）" >&2
    exit 1
fi

CC=${CC:-clang}
FLAGS="-target aarch64-linux-android26 --sysroot=$SYSROOT $MARCH -O2 -fPIC -fvisibility=hidden -ffunction-sections -fdata-sections -L$RT"

CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1
OUT="$TMPDIR/jni-build"
rm -rf "$OUT" && mkdir -p "$OUT"

build() {
    name=$1; shift
    # shellcheck disable=SC2086
    $CC $FLAGS -shared -o "$OUT/$name" "$@" || {
        echo "编译 $name 失败" >&2
        exit 1
    }
    # 编出来必须没有 SVE 指令，否则在没开 SVE 的设备上是 SIGILL。
    if objdump -d "$OUT/$name" 2>/dev/null | grep -qE '\bz[0-9]+\.|\bptrue\b|\bwhilelt\b'; then
        echo "$name 里出现了 SVE 指令 —— 这台设备的内核没开 SVE，装上会 SIGILL" >&2
        exit 1
    fi
    echo "  $name  $(wc -c < "$OUT/$name") 字节"
}

echo "编译 jniLibs（$MARCH）："
build libpty.so pi-app/src/main/jni/pty.c
build libfmx_rules.so pi-app/src/main/jni/fmx_rules.c pi-app/src/main/jni/fmx_rules_jni.c

if [ "$CHECK" = "1" ]; then
    echo "已编译到 $OUT（--check，未覆盖 jniLibs）"
    exit 0
fi

cp "$OUT/libpty.so" "$OUT/libfmx_rules.so" pi-app/src/main/jniLibs/arm64-v8a/
echo "已写入 pi-app/src/main/jniLibs/arm64-v8a/"
