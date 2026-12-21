<details>
<summary>简体中文</summary>

# 参与贡献 — Pi-NEXT

感谢你对 Pi-NEXT 的关注。本仓库采用 **Harness Engineering（确定性门禁）+ OpenSSF 最佳实践** 协作模型，所有人类贡献者与 AI 编码代理遵守同一套规则。

### 提交前必做
1. 阅读 [`AGENTS.md`](AGENTS.md) 中的高危信任边界与红线。
2. 在本地运行确定性门禁并确保全绿：`sh tools/run-gates.sh` 与 `python3 -m unittest discover -s tests -v`。
3. 严禁提交密钥、APK、keystore 或 `usr.tar.xz` / `usr.zip` 等大体积构建产物。

### PR 规范
- **标题**：必须使用英文 Conventional Commits，例如 `fix(ui): keep save button above dock`。
- **正文**：顶部折叠简体中文摘要（`<details><summary>简体中文</summary>...</details>`）+ 英文正文 + `## Tracking`（`Closes #N` / `Refs: #N` / `Tracking: none`）+ `## Verification` 勾选清单。
- **受保护文件**：修改工作流、门禁脚本或信任边界核心文件时，须在 PR 正文说明理由，由维护者添加 `allow-gate-edit` 或 `allow-core-edit` 标签并同步刷新 `tools/frozen-manifest.json`。

</details>

# Contributing to Pi-NEXT

Thank you for contributing to Pi-NEXT. This repository follows a **Harness Engineering (deterministic gates) + OpenSSF best-practices** workflow shared by human contributors and AI coding agents alike.

## Before You Start

1. Read [`AGENTS.md`](AGENTS.md) for architecture boundaries, security redlines, and AI agent collaboration rules.
2. Check open [Issues](https://github.com/sovoyf999/Pi-NEXT2/issues) and [Discussions](https://github.com/sovoyf999/Pi-NEXT2/discussions) to avoid duplicate work.
3. For architecture or trust-boundary changes (for example `targetSdk`, JNI/ABI, or runtime packaging), open an ADR under `docs/adr/` first.

## Local Verification Gates

Run the deterministic local checks before opening or updating a pull request:

```bash
sh tools/run-gates.sh
python3 -m unittest discover -s tests -v
```

Never commit secrets, signing keystores, APKs, or `usr.tar.xz` / `usr.zip` runtime archives.

## Pull Request Rules

Every pull request is validated automatically by `.github/workflows/pr-governance.yml` and `.github/workflows/ci.yml`:

- **Title**: English [Conventional Commits](https://www.conventionalcommits.org/) (`<type>(scope): <description>`).
- **Body**: Follow `.github/PULL_REQUEST_TEMPLATE.md` — a top collapsible `<details><summary>简体中文</summary>...</details>` summary, an English `## Summary`, a `## Tracking` line (`Closes #N`, `Refs: #N`, or `Tracking: none`), and a completed `## Verification` checklist.
- **Protected files**: Changes to CI workflows, governance gates, or frozen trust-boundary paths require maintainer approval via `allow-gate-edit` or `allow-core-edit` and a refreshed `tools/frozen-manifest.json` (`node tools/check-anti-tamper.mjs --write`).
- **Auto-merge**: Low-risk same-repository PRs that do not touch protected control-plane/core paths and carry no blocking labels may be automatically queued for squash auto-merge by `.github/workflows/pr-auto-merge.yml` once required checks pass.

## Code of Conduct & Security

- Participation is governed by [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- Report security vulnerabilities privately per [`SECURITY.md`](SECURITY.md); do not open public issues for unpatched security bugs.
