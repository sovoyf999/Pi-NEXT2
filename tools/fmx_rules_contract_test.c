/*
 * Host contract test for the Fermix-authored path rule module (fmx_rules.fmx).
 * tools/verify-fmx-abi.mjs compiles this together with fmx_rules.c using
 * -fsanitize=address,undefined and runs it. Keep it pure: no filesystem, no net.
 */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "fmx_rules.h"

static int failures = 0;

static void expect(const char *name, bool got, bool want) {
    if (got != want) {
        failures++;
        printf("FAIL %s: got %d want %d\n", name, (int)got, (int)want);
    }
}

static bool within(const char *path, const char *root) {
    return fmx_path_within_root((const uint8_t *)path, strlen(path),
                                (const uint8_t *)root, strlen(root));
}

int main(void) {
    /* 正例：同一路径 / 子路径 / 根为 "/" */
    expect("same", within("/a/b/c", "/a/b/c"), true);
    expect("child", within("/a/b/c/d", "/a/b/c"), true);
    expect("single_level", within("/a", "/a"), true);
    expect("root_slash_child", within("/a/b", "/"), true);
    expect("root_slash_same", within("/", "/"), true);

    /* 前缀陷阱：字节前缀相同但不是路径段边界 */
    expect("prefix_trap_sibling", within("/a/bc", "/a/b"), false);
    expect("prefix_trap_ab", within("/ab", "/a"), false);

    /* 路径穿越 / 点段 / 空段 */
    expect("dotdot_inside", within("/a/b/../c", "/a/b"), false);
    expect("dotdot_root_escape", within("/a/../b", "/a"), false);
    expect("dotdot_trailing", within("/a/b/..", "/a/b"), false);
    expect("dot_inside", within("/a/./b", "/a"), false);
    expect("double_slash", within("/a//b", "/a"), false);
    expect("root_has_dotdot", within("/a/../b", "/a/.."), false);
    expect("root_trailing_slash_and_dotdot", within("/a/b/../c", "/a/b/"), false);

    /* 非法输入：相对路径 / 空串 */
    expect("relative_path", within("a/b", "/a"), false);
    expect("relative_root", within("/a/b", "a"), false);
    expect("empty_path", within("", "/a"), false);
    expect("empty_root", within("/a", ""), false);

    if (failures) {
        printf("FMX_RULES_CONTRACT: FAIL (%d)\n", failures);
        return 1;
    }
    printf("FMX_RULES_CONTRACT: PASS\n");
    return 0;
}
