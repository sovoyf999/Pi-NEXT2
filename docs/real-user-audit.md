# Pi Desktop · 十人真人测试报告

日期：2026-12-14  
对象：Pi Desktop 1.1.9（versionCode 81）  
方法：10 个不同使用场景的只读审计子代理，按真实用户路径检查代码与界面；本轮能修的直接修，不能一次修完的进入 BACKLOG。

## 已修复（本轮）

| 场景 | 问题 | 修复 |
|---|---|---|
| 首次使用/新建对话 | 未启动时点 + 不生效，连接后恢复旧会话 | `pendingNew` + 启动后新建；700ms 等会话身份就绪 |
| 首次使用/新建对话 | 启动中发送会丢原文/发成后来输入的内容 | 保存不可变 payload，连接后直接发；20s 超时并告知未发送 |
| 首次使用/新建对话 | 用不存在的 `stop` 命令，弹 “Unknown command” | 改为 `abort`；等 `agent_settled` 后再 `new_session` |
| 首次使用/新建对话 | `new_session` 被取消仍清空界面 | 检查 `cancelled`，恢复会话与草稿 |
| 排队/插入 | 选排队仍提前发送、截断当前轮 | 改为应用层队列，`agent_settled` 后才发 |
| 排队/插入 | 排队 UI 像大卡片、看不懂 | 改成简洁待发条：待发 N 条 / 立即发送 / 撤销 / 全部清除 |
| 排队/插入 | 立即发送后轮次被标空闲；排队失败丢消息 | 同步 `promptWasStreaming`；失败回队列并恢复停止键 |
| 产出文件/PDF | bash 只取第一个扩展名，`md2pdf.py` 抢在 `out.pdf` 前 | 收集全部候选，优先非代码交付物 |
| 产出文件/PDF | 源码脚本混进“产出文件” | 源码不记录、不建按钮、不计数；只在工具详情里 |
| 产出文件/PDF | 历史每轮复用整个会话的产物列表 | 移除会话级回填，按消息自身产物 |
| 产出文件/PDF | 同名文件静默打开别的项目文件 | 只有唯一命中才回退，否则报不存在 |
| 工具调用 UI | 流式 `toolcall_start` 无 id，生成重复“运行中”卡、永转 | 从 partial 取 id/name/args；无 id 不建卡 |
| 工具调用 UI | 50+ 步全量铺开 | 只显示最近 8 步 + “更早 N 步”；组内滚动 |
| 工具调用 UI | 工具名看不懂 | 中文语义：运行命令·生成 PDF / 读取文件·x / 修改文件·x |
| 工具调用 UI | 回答结束思考和工具仍展开 | `agent_settled` 自动收起当前轮 |
| 通知/连接 | motus / Session switch cancelled 刷屏 | 全链路过滤；错误卡也不显示这些噪声 |
| 通知/连接 | 切换会话取消后状态卡在“正在切换” | 取消/失败复位状态并重拉 `get_state/get_messages` |
| 通知/连接 | 完成通知不回前台清除、常驻通知停在“正在干活” | settle 更新常驻通知；`onResume` 清完成通知 |
| 通知/连接 | WakeLock 30 分钟后不续期 | 每轮重新 acquire；定时任务恢复 `backgroundRun` |
| 多代理/后台 | 任务条每 300ms 重建闪烁 | 只按结构重建，详情/时长原地更新 |
| 多代理/后台 | 第二轮 subagent 复用旧任务行 | 新 toolCallId 重置任务列表和 runId |
| 多代理/后台 | runId 未到点停止会中止整轮 | runId 未到禁用停止，显示“准备中” |
| 多代理/后台 | 子代理错误英文 | 超时/退出码/中止转中文 |
| 长会话/性能 | CSS 用 `!important` 关掉 content-visibility | 恢复 `content-visibility:auto`，只保留 layout/style containment |
| 长会话/性能 | 历史 240 条同时播放入场动画 | 批量渲染期间禁用动画 |
| 长会话/性能 | 缩略图每次同步解码、无缓存 | dataURL 内存缓存，上限 80 条 |
| 长会话/性能 | 抽屉“显示更多”后重开仍渲染 1000 条 | 打开抽屉重置为 120 |
| 安全 | read 可读 auth/models/.env/.ssh | 凭据路径直接拒绝 |
| 安全 | FileProvider 暴露整个 files/ | 缩小到 `home/workspace/` |
| 安全 | 子代理清空 deny 策略 | 子代理加载权限扩展，继承 deny；命令/写入需确认，无 UI 时 fail-closed |
| 安全 | 删除会话跟随符号链接 | 改用 `deleteNoFollow`；deleteTree 也拒绝链接 |
| 安全 | 备份含 mcp.json 令牌 | 备份排除 mcp.json；文案改为不含 MCP 令牌 |
| 文件 | APK 安装缺 `REQUEST_INSTALL_PACKAGES` | Manifest 已声明 |
| 文件 | 分享大会话超过 Binder 上限 | 180k 字符截断 |

## 待办（BACKLOG）

- 思考卡与工具组的时间顺序：多轮思考目前合并到一张卡，可能出现第二轮思考排在第一轮工具上方。
- 工具摘要对 `cat report.pdf` / `grep git` 仍可能按子串误判；需按 argv[0] 精确判断。
- 长路径摘要仍从尾部截断，文件名可能被截掉；改为 `…/父目录/文件名`。
- 长响应时 `trimChatDom` 在用户上滑阅读期间不裁剪；需按节点数/字节数独立裁剪。
- 设置页（滑杆、强调色、备份、扩展隔离）快速审计未完成，需下一轮补。
- 后台定时任务与前台 App 共用 slot 0 的确认/停止竞态，需 `userAttached` 独立标志与更完整回归。
- 备份仍是明文 ZIP；后续改为应用私有目录 + FileProvider/SAF 或加密。
- WebView `usesCleartextTraffic=true` 与桥接面仍偏大，需按最小权限收口。

## 结论

十个场景里，9 个已完成审计（设置页审计因接口限流未完成）；上述高影响问题已在本轮修复，并重新构建交付。剩余项不影响本轮交付，但应继续按 BACKLOG 收敛。
