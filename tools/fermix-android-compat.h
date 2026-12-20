/*
 * Fermix 的 runtime/fermix_std.c 用到 C11 的 timespec_get()，而 bionic 的
 * <time.h> 只在 API 29+ 才声明它（__BIONIC_AVAILABILITY_GUARD(29)）。
 * 构建脚本用 `-include tools/fermix-android-compat.h` 把这个头带进来，
 * 在 __ANDROID_API__ < 29 时用 clock_gettime(CLOCK_REALTIME) 提供 static inline 兜底，
 * 从而保持 --target=aarch64-linux-android26 不变（minSdk 26）。
 */
#ifndef FERMIX_ANDROID_COMPAT_H
#define FERMIX_ANDROID_COMPAT_H

#if defined(__ANDROID__) && defined(__ANDROID_API__) && __ANDROID_API__ < 29
#include <time.h>

static inline int timespec_get(struct timespec *ts, int base) {
    (void)base;
    if (ts == 0) return 0;
    return clock_gettime(CLOCK_REALTIME, ts) == 0 ? 1 : 0;
}
#endif

#endif /* FERMIX_ANDROID_COMPAT_H */
