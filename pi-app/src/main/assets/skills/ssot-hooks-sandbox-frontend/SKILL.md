---
name: ssot-hooks-sandbox-frontend
description: "Hook、沙箱与前端边界：统一控制面 Hook 骨架 + 单仓 <30 行声明式 JSON Profile、人工审阅槽位与自动接力解耦、云端沙箱禁跑本地无头 Chromium（UI 验收走真实浏览器预览或 CI Playwright 系统 Chrome）、多语种 SSG/SEO 单源注册表、真实浏览器多视口验收（桌面 1440×900 / 手机 390×844）。配置 Hook、排查沙箱限制、做前端/静态站点或 E2E 验收时使用。"
---

# Hook、沙箱与前端边界

## 1. 统一 Hook 骨架 + 单仓薄 Profile

- 组织级 `.github` 控制面维护**唯一**的 Hook 主干脚本；每个子仓库只放 1 行 IDE shim + 一个声明式 `.github/hook-profile.json`（仓库专属规则、路径、开关）。
- Profile 保持 **<30 行、纯声明式、零可执行逻辑**；跨仓不允许逻辑漂移。
- **人工审阅槽位与自动接力槽位解耦**：等待人工 Review 的 PR 不能堵死夜间自动接力/Agent 车道。
- 三级解析顺序（迁移期）：① `CONTROL_PLANE_DIR` 环境变量 ② 同级 `../.github` 控制面仓库 ③ 本地同字节回退副本（CI 漂移检查；迁移完成后删除回退）。
- 沙箱里的 Agent **不要改隐藏 IDE Hook 目录**；需要的本地改动输出成人工操作清单。

## 2. 沙箱浏览器边界

- 云端/受限沙箱**禁止**启动本地无头 Chromium / Playwright（会挂到超时）。
- 沙箱内验收 UI：用真实浏览器顺序操作线上/预览 URL（一次一个，不并行）。
- Playwright E2E 只放 GitHub Actions runner 或本地桌面；优先用 runner 预装的系统 Chrome（`channel: 'chrome'`），不下载浏览器二进制。

## 3. 前端 / 静态站点治理

- **静态资源路径过滤**：纯静态资源（favicon、OG 图、静态媒体）与非运行时基准 JSON 可跳过完整 E2E，但仍跑轻量 lint/format/build。
- 未知路径、运行时代码、构建脚本、路由配置 → `fail-closed` 跑全量 E2E。
- **多语种单源注册表**：`hreflang`、sitemap、页面 metadata、canonical、SSG 预渲染路由都从同一个 locale registry 派生；新增/下线语言只改注册表 + 翻译包，另配 CI 一致性测试（预渲染路由 / sitemap / 注册表 key 三者对齐）。

## 4. 真实浏览器验收

- 不要只靠 `scrollWidth <= clientWidth` 判断布局：它漏掉重叠的标题、被裁切的标签、坏对比度、字体回退、断裂的抽屉。
- 用真实浏览器分别在桌面（如 1440×900）与手机（如 390×844）视口走真实用户流程，截图为证；报告具体元素与视口尺寸。
- 修复 UI 缺陷后复跑同一视口与流程，避免「改好了但另一处坏了」。

## 5. 交付清单

- [ ] 没有在沙箱里拉起本地无头浏览器。
- [ ] Playwright 只在 CI/桌面，使用系统 Chrome。
- [ ] 路径过滤只排除已验证的纯静态资源，未知路径 fail-closed。
- [ ] 多语种元数据来自单一注册表，并有对齐测试。
- [ ] UI 结论附带真实浏览器、双视口的证据。
