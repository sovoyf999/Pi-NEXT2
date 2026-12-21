#!/bin/sh
# 本机跑全部治理门禁（与 .github/workflows/ci.yml 的步骤一一对应）。
# 用法：sh tools/run-gates.sh [--fast]
#   --fast 跳过需要 chromium 的几道（本机 chromium 起得来，一般不用）
set -u
cd "$(dirname "$0")/.." || exit 1

FAILED=""
PASSED=0
run() {
    name="$1"; shift
    if "$@" > "$TMPDIR/gate.log" 2>&1; then
        PASSED=$((PASSED + 1))
        printf 'ok   %s\n' "$name"
    else
        FAILED="$FAILED $name"
        printf 'FAIL %s\n' "$name"
        tail -6 "$TMPDIR/gate.log" | sed 's/^/     /'
    fi
}

for f in tools/verify-*-unit.mjs tools/governance-engine.test.mjs \
         tools/governance-labels.test.mjs tools/sync-issue-checklist.test.mjs \
         tools/verify-builtin-skills.mjs tools/verify-session-index.mjs; do
    run "$f" node "$f"
done

for f in tools/verify-webview-ui.mjs tools/verify-css-vars.mjs tools/verify-pi-runtime.mjs \
         tools/verify-keyboard-pos.mjs tools/verify-i18n.mjs tools/verify-accent-ink.mjs \
         tools/verify-fermix.mjs tools/verify-fmx-abi.mjs tools/verify-doc-tavern.mjs \
         tools/verify-protocol.mjs tools/verify-ui-style.mjs tools/verify-lint.mjs \
         tools/verify-app-ts.mjs tools/verify-16kb.mjs tools/verify-live-updates.mjs \
         tools/verify-version-update.mjs tools/verify-preview-dock.mjs \
         tools/verify-think-split.mjs tools/verify-termux-packages.mjs tools/verify-governance.mjs; do
    run "$f" node "$f"
done

# 防篡改与核心冻结也在 CI 里跑，这里漏掉过 → 改了 workflow 忘了刷新冻结清单，
# 本地 71 道全绿、Release 校验才红。补上。
run tools/check-anti-tamper.mjs node tools/check-anti-tamper.mjs

for f in tools/verify-*.test.mjs tools/check-anti-tamper.test.mjs; do
    case "$f" in
        tools/verify-session-index.test.mjs) continue ;;  # 要 kotlinc，单独跑
    esac
    run "$f" node "$f"
done

printf '\n%d gates passed' "$PASSED"
if [ -n "$FAILED" ]; then
    printf ', FAILED:%s\n' "$FAILED"
    exit 1
fi
printf '\n'
