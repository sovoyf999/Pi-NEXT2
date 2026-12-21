<details>
<summary>简体中文</summary>

# 仓库治理规范 — Pi-NEXT

本文件说明 `sovoyf999/Pi-NEXT2` 的维护者决策模型、双轨质量门禁与变更放行规则。

### 核心原则
- **确定性优先（Harness First）**：能用机器脚本与 CI 判定的规则（语法、单测、防篡改、供应链 SHA 锁定）全部固化为门禁，不依赖肉眼记忆。
- **双轨评审**：确定性 CI（`ci.yml` / `pr-governance.yml`）负责客观对错；高风险与架构变更引入 Doc Tavern 对抗评审（`.github/tavern-experts.md` 与 `docs/governance/doc-tavern/`）。
- **防篡改与最小权限**：门禁脚本与信任边界核心路径均纳入 `tools/frozen-manifest.json` 哈希冻结，修改须由维护者显式加签（`allow-gate-edit` / `allow-core-edit`）。
- **单聚合门禁（Aggregator-Only）**：主分支保护只锁定聚合检查（`ci-gate`、`codeql-gate`、`PR Governance`），避免分片或快速路径调整导致分支保护锁死。

</details>

# Governance

This document defines the decision model, review boundaries, and release controls for `sovoyf999/Pi-NEXT2`.

## Roles & Decision Making

- **Maintainers** (listed in `.github/CODEOWNERS`) hold final merge authority over `main`, release tags, branch protection rules, and exemption labels (`allow-gate-edit`, `allow-core-edit`, `large-pr-approved`, `stale-base-ok`, `stage0-break-glass`).
- **Contributors & AI Agents** may propose changes through pull requests following [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md).
- **Architectural Decisions**: Changes affecting Android trust boundaries, JNI/Fermix ABI contracts, runtime packaging, or `targetSdk` must be documented as an Architecture Decision Record in `docs/adr/`.

## Dual-Track Quality Assurance

1. **Deterministic CI & Anti-Tamper Track**:
   - `.github/workflows/ci.yml` routes pure-documentation PRs through the fail-closed Docs Fast-Path (`scripts/ci_router.py`) while running full verification and `assembleRelease` on code, unknown paths, and `main` pushes.
   - Branch protection locks only aggregator checks (`ci-gate`, `codeql-gate`, `PR Governance`).
   - `tools/check-anti-tamper.mjs` + `tools/frozen-manifest.json` enforce hash integrity on governance scripts, workflows, and trust-boundary core files.
   - `.github/workflows/pr-auto-merge.yml` enables squash auto-merge only for eligible same-repository, non-protected PRs via `scripts/auto_merge_policy.py` (always evaluated from `main`).
2. **Adversarial Review Track (Doc Tavern)**:
   - Domain-specific expert rules live in `.github/tavern-experts.md`, paired with the repository's review rubric and archive convention in `docs/governance/doc-tavern/`.

## Security & Releases

- Security response procedures and trust boundaries are maintained in [`SECURITY.md`](SECURITY.md).
- Release tags must be ancestors of `origin/main` and pass `.github/workflows/release.yml` SHA-256 and version checks.
