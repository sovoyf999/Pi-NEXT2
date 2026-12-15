# LEDGER — 自主迭代记录

每轮按五步：读状态 → 找问题 → 修复 → 验证 → 记录并补充 BACKLOG。

| 轮次 | 目标 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 首页「继续上次」在 Pi 未连接时点击，`switch_session` 回调失败但状态停在“正在切换会话…” | 已修复：未连接时先 startRpc，250ms 轮询到 running 再切换，15s 超时提示 | `node --check app.js`；`./gradlew :pi-app:assembleRelease` BUILD_OK |
| 2 | TTS 初始化失败/引擎报错时前端喇叭一直显示“朗读中” | 已修复：native onInit 失败也回调 `piTtsDone`；前端加 30s 兜底；speak 抛错立即复位 | `node --check`；`gradlew assembleRelease` BUILD_OK |
| 3 | 分享超长会话时 `shareText` 可能触发 Binder 事务上限 | 已修复：native 侧超过 180k 字符截断并提示；前端提前 toast | `node --check`；`gradlew assembleRelease` BUILD_OK |
| 4 | 折叠旧消息后 `S.toolCards` 仍持有已断开节点 | 已修复：trim 后清理 `isConnected===false` 的工具卡 | `node --check`；BUILD_OK |
| 5 | 打开超大历史时 `renderHistory` 一次性创建全部消息节点 | 已修复：超过 260 条只回放最近 240 条，并显示折叠提示 | `node --check`；BUILD_OK |
| 6 | `usageHistory` 会话维度漏计 toolResult/compaction 的 usage，与日/模型口径不一致 | 已修复：任何带 usage 的记录都并入会话维度 | 编译 BUILD_OK |
| 7 | 首页每次显示都同步调 listSessions/listRecentFiles，空态切换时卡顿 | 已修复：10s 缓存，空态复用最近一次结果 | `node --check`；BUILD_OK |
| 8 | 分享/复制 Markdown 时把代码块压平，丢失围栏与语言 | 已修复：克隆节点把 pre 还原成带语言的围栏代码块 | `node --check`；BUILD_OK |
| 9 | 导出的 Markdown 不含附件图片与产出文件路径 | 已修复：用户消息加图片占位，Pi 段追加产出文件路径 | `node --check`；BUILD_OK |
| 10 | 首页数据缓存 10s 内不失效，新建/删除会话后显示旧数据 | 已修复：new_session/agent_settled/新建槽/切会话时 invalidateHome | `node --check`；BUILD_OK |
| 11 | 文件页目录与文件混排，没有按目录优先、名称排序 | 已修复：目录优先 + 中文名称排序 | `node --check`；BUILD_OK |
| 12 | 文件页没有面包屑，深层目录只能一层层返回 | 已修复：工作区/每一级目录都是可点击 crumb，目录优先排序 | `node --check`；BUILD_OK |
| 13 | `refreshChatImages` 每个会话 settled 时重读全部 slot 的缩略图，并行时浪费 IO | 已修复：settled 只刷新 active slot，切槽时刷新目标槽 | `node --check`；BUILD_OK |
| 14 | 思考卡只显示“思考 · N 轮”，看不出正在思考 | 已修复：思考进行中在 summary 加旋转图标 | jsdom：UI_CHECK_PASS |
| 15 | 输入 `/` 没有命令候选 | 已修复：斜杠菜单，内置命令 + `~/.pi/agent/prompts` 模板，回车选第一项 | jsdom：SLASH_MENU open=true count=12 |
| 16 | API/模型无返回时没有提示 | 已修复：本轮无 assistant 消息且未 abort 时提示“Pi 本轮没有返回内容”并置错误状态 | `node --check`；BUILD_OK |
| 17 | 思考中发消息看不出是插入还是排队 | 已修复：输入卡内显示“插入当前轮/排队下一轮”，可点击切换，发送时 toast 确认 | jsdom：QUEUE_HINT text=插入当前轮 |
| 18 | 输入 `/` 时菜单跑到屏幕顶部（键盘打开时 `--chat-pad` 不是视口偏移） | 已修复：菜单改为 composerWrap 内 absolute，锚在 `bottom:100%` | jsdom SLASH_MENU open；构建 OK |
| 19 | 产出文件点击仍报“文件不存在”（相对路径/换项目后路径失效） | 已修复：新增 native `resolveFile`，依次尝试 raw、项目根、workspace、同名最新文件；预览/缩略图统一解析 | 编译 BUILD_OK |
| 20 | 没有后台任务/子代理面板 | 已新增抽屉“任务”：按槽显示运行状态、当前工具、subagent 子任务；badge 显示运行数 | jsdom 无异常；构建 OK |
| 21 | 性能只有代码优化，没有真机数据 | 已新增 rAF 帧监视：诊断页显示 fps、卡顿次数、最长帧，打开诊断时重置 | 诊断页代码路径 BUILD_OK |
| 22 | 缺少预算上限（清单 14.5 / 2.7） | 已新增设置“每日用量上限”：关/20M/50M/100M/200M，发送前检查，80% 提醒，达到后拦截 | BUILD_OK |
| 23 | 屏幕熄灭时长任务可能被 CPU 限流（清单 12.9） | 已新增 partial WakeLock：`setSendStop(true)` 获取、结束释放，Activity 销毁释放，30 分钟上限 | BUILD_OK |
| 24 | 设置“每日用量上限”把中文挤成竖排、按钮溢出 | 已修复：预算按钮移到独立 5 列网格，标签独占一行 | jsdom 无异常；BUILD_OK |
| 25 | 后台任务/子代理只能进抽屉看，聊天页不直观 | 已新增输入栏上方紧凑任务条：每槽一个 chip，显示标题+当前工具/子代理数，横向滚动，点一下切换 | jsdom UI_CHECK_PASS |
| 26 | 发送后不自动滚到底，键盘/布局自动滚动被当成用户上滑 | 已修复：仅真实触摸滚动才暂停跟随；键盘打开和发送后强制回底 | jsdom PASS；BUILD_OK |
| 27 | 输入框上方只有横向会话 chip，看不出子代理逐项进度，也不能单独停止 | 已重做：玻璃卡片「后台任务 N」，每行类型/标题/当前动作/已用时/停止；子代理逐条列出，可按子代理取消 | jsdom TASK_PANEL rows=3、TASK_STOP、UI_CHECK_PASS |
| 28 | 子代理无法单独停止；后台槽事件污染可见槽队列提示与 WakeLock；设置叠存储/帮助返回顺序错；大文件预览可被截断保存 | 已修复：控制目录 + cancelSubagent 桥；setSendStop 按槽；piBack 顺序；截断/二进制禁用编辑；预算选中态与跨天判断 | BUILD SUCCESSFUL 1m15s；APK 1.1.8 SHA256 2721d63c… |
| 29 | 底栏启动先白后黑；后台任务混入普通会话且详情是原始 JSON；任务卡每秒重建闪烁；工作记录与子代理挤在一个大框 | 已修复：原生底栏/输入框从 pi_ui 预读深色；任务卡只列子代理与显式后台任务并清洗命令摘要；时间就地更新 + 700ms 收起缓冲；聊天拆成工作记录/后台任务/子代理三组 | jsdom 2 组、3 行子代理、UI_CHECK_PASS；BUILD SUCCESSFUL；APK 1.1.9 SHA256 db461f6a… |
| 30 | 上下文阈值滑杆拖动时左右横跳；强调色变浅后加号/按钮白字看不清 | 已修复：滑杆值固定宽度、拖动期间禁止设置重绘、rAF 合并标签；对比色阈值下调并统一 --on-accent，轮盘不再强制白色 | jsdom UI_CHECK_PASS；BUILD SUCCESSFUL |
| 31 | 新增会话不切过去且不会启动；会话标签按活跃时间重排导致位置乱跳；通知刷屏；TTS 长文静默失败；清理跟随符号链接 | 已修复：标签稳定按槽位排序并露出当前项，切换即启动 RPC；通知按文本 60s 合并并过滤已知噪声；TTS 按引擎上限分段；清理拒绝符号链接；用量去重顺序 | SLOT_CREATE count=4 active=新对话 started=[0,3]；BUILD SUCCESSFUL；APK SHA256 4c3d5242… |
| 32 | TTS 长文超过引擎 4000 字静默失败；用量去重吞记录；存储统计后几类恒为 0；会话启动失败无重试 | 已修复：TTS 按 getMaxSpeechInputLength 分段并串行播报；去重移到确认 usage 后；存储每类独立时间预算；启动 10s 超时重试；新会话未启动时排队 pendingNew | 强制重编 BUILD SUCCESSFUL（50/50 任务）；APK SHA256 13857e93… |
| 33 | 切换会话时同步解码全部缩略图，新增会话首次启动没有重试，通知仍在聊天里刷 | 已修复：缩略图延后 90ms 且只刷新最近 12 张；启动 10s 超时重试；通知合并与噪声过滤；任务卡去掉重模糊 | 强制全量 BUILD SUCCESSFUL 50/50；UI_CHECK_PASS；APK SHA256 ef4112b4… |
| 34 | 历史通知仍保留大量重复；强调色圆点看不出当前选择 | 已修复：读取通知时合并同文本并丢弃会话切换噪声；强调色圆点显示选中环 | UI_CHECK_PASS ACCENT_INK；BUILD SUCCESSFUL 50/50；APK SHA256 720df2d1… |
| 35 | 标签横向滚动设置错了容器；新建会话连续重绘三次标签；聊天内重复通知仍会刷 | 已修复：滚动 bar 而非内层 flex；合并 mark/switch 重绘；聊天通知 8 秒内同文本去重 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50；APK SHA256 105dd7c2… |
| 36 | 缺少跨会话长期记忆（H2/H5） | 已加入：MEMORY.md + pi-memory 扩展，每轮作为参考注入；设置→提示词→长期记忆可编辑，留空即关闭 | node 读取测试 MEMORY_LOAD；BUILD SUCCESSFUL；APK 含 assets/pi-memory.js |
| 37 | 崩溃/被杀后看不出哪些工具没跑完（B2/7.5）；通知没有分类 | 已加入：历史加载扫描 toolCall/toolResult 配对并提示中断数量；通知中心增加全部/错误/任务筛选 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50；APK SHA256 5a3e9dfb… |
| 38 | 会话列表一次渲染全部记录，千条会卡；MCP 保存非法 JSON 会直接打断 Pi | 已加入：抽屉分页 120 条 + 显示更多，搜索重置并保留置顶；mcp.json 保存前 JSON 校验，扩展页说明单服务器故障隔离 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50 |
| 39 | 关键按钮/会话标签缺少无障碍语义 | 已加入：发送/停止、会话标签 aria-current、任务停止按钮 aria-label | 构建通过；APK SHA256 4f795151… |
| 40 | 用量只能看不能导出（J12） | 已加入：用量面板「导出 CSV」，含每日与按模型两张表，走系统分享面板 | BUILD SUCCESSFUL 50/50；UI_CHECK_PASS；APK SHA256 e7e699c7… |
| 41 | 顶部会话标签 bug 多；并行会话入口不可靠 | 已移除：固定单会话，顶部标签隐藏，+ 只新建当前会话，设置移除并行会话 | SLOT_BAR hidden=true；UI_CHECK_PASS |
| 42 | 第三方 pi-subagents 与内置子代理冲突，出现 subagent_launch 和原始 JSON；子代理标签英文 | 已加入默认扩展隔离（--no-extensions + 显式加载内置扩展），仅内置 subagent；JSON 快照折叠；子代理提示要求中文 | BUILD SUCCESSFUL 50/50；APK SHA256 3b99e2f5… |
| 43 | 对照 cccodroid 缺少前台工作状态（work island） | 已加入：agent start/tool start/settled 更新常驻通知“正在干活/正在运行 X/已就绪”，1.5s 节流 | BUILD SUCCESSFUL 50/50 |
| 44 | 文件页只能看不能删；对应 ccc 0.6.16 文件删除 | 已加入：每行 ⋯ 删除，二次确认，拒绝工作区根目录与符号链接逃逸 | BUILD SUCCESSFUL；APK SHA256 c3e1a211… |
| 45 | 对照 ccc 0.8.5 缺少可迁移备份 | 已加入：设置→导出备份，ZIP 打包 workspace/sessions/AGENTS/MEMORY/skills/prompts/extensions，排除 Key 与 auth.json，写入 /sdcard/cccodroid | 构建通过；备份路径返回 |
| 46 | 缺少压缩包浏览/解压（ccc 0.6.11/0.7.9） | 已加入原生 ZIP 模块：列条目、限制 1000 条、解压到工作区，拒绝 `..`/绝对路径/越界，300 MB 上限 | BUILD SUCCESSFUL 50/50 |
| 47 | 缺少 APK 安装入口（ccc 0.6.13） | 已加入：预览 .apk 显示安装按钮，FileProvider 授权 + 系统安装确认；APK 仍在工作区内 | 构建通过；Manifest 含 dev.pidesktop.files provider |
| 48 | 缺少 PDF 预览/逐页查看（ccc 0.7.8 PDF 工具） | 已加入：PdfRenderer 逐页渲染、上一页/下一页、无上传；加密 PDF 报错 | APK SHA256 ba91b219… |
| 49 | 缺少大文件分享（ccc 0.7.16 零拷贝分享） | 已加入：预览页「分享」走 FileProvider + ACTION_SEND，不复制文件、不限 512 MB，单个上限 2 GB | BUILD SUCCESSFUL 50/50；APK SHA256 5f2560cf… |
| 50 | 抽屉会话长按无反应，不能置顶/重命名/导出/删除 | 已修复：长按 460ms 打开菜单，移动 12px 才取消，增加 contextmenu 与触屏回退；右侧 ⋯ 也可直接打开 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50；APK SHA256 d7edb792… |
| 51 | 发送键在思考中变成停止键，无法一边生成一边插入/排队 | 已拆分：发送键始终是发送（带 streamingBehavior），新增独立红色停止按钮，仅运行时显示 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50 |
| 52 | ~/workspace/test.pdf 这类产出文件不显示“产出文件” | 已修复：识别 ~/workspace 路径、bash 输出扩展名、助手正文中的文件路径；PDF/Office/ZIP/APK 等都算产物 | BUILD SUCCESSFUL；APK SHA256 45c0ef5a… |
| 53 | 思考结束后 summary 的转圈一直转 | 已修复：thinking_end / text_start / toolcall_start / message_end 都清 thinkRoundActive 并重绘 summary；只有 thinking_delta 期间保留 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50；APK SHA256 3bd1b37d… |
| 54 | 发送/停止两个圆钮样式突兀 | 已改为同一胶囊：发送是强调色圆钮，停止是同一胶囊内的红色方钮，运行时才出现 | UI_CHECK_PASS；BUILD SUCCESSFUL |
| 55 | 选“排队下一轮”仍立刻发送并截断当前轮；排队无提示 | 已改为应用层排队：followUp 只入队不调 Pi，agent_settled 后自动发送；用户气泡带“排队中”标签，提示条显示已排队 N 条；停止时清空队列 | QUEUE_FOLLOWUP heldNoSend=true queueTags=1 sentAfterSettle=true；BUILD SUCCESSFUL；APK SHA256 577ee61f… |
| 56 | 回答后思考/工具记录仍展开，工具列表又长又难懂 | 已设计新层级：运行中只保留中文摘要，本轮结束自动收起思考和工具组；工具组内部滚动、折叠时隐藏复制按钮；工具名/意图中文化 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50 |
| 57 | 生成 PDF 时把 md2pdf.py 等源码也塞进产出文件 | 已修复：产物分交付物/源码，存在 PDF/Office/图片/ZIP 等时只显示交付物；只有源码时才回退显示脚本 | 构建通过；APK SHA256 ec050c84… |
| 58 | 工具组一次展开 50+ 行，阅读负担大 | 已加入时间线布局与“更早 N 步”：每组只显示最近 8 步，早期步骤可一键展开；结束自动收起思考与工具组 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50；APK SHA256 885c7433… |
| 59 | 新建任务/对话报 motus、Session switch cancelled 等插件错误；发送后再连 API 无提示 | 已过滤插件噪声 toast，超长错误截断；未连接时保留待发消息并在 running 后自动发送；发送 1.2s 后显示“等待模型响应…”；新建对话前确认会停止当前任务 | UI_CHECK_PASS；BUILD SUCCESSFUL |
| 60 | 排队逻辑看不懂、缺可见列表 | 已加入输入框上方“下一轮自动发送 · N 条”面板，逐条可取消；状态栏显示排队数；本轮结束自动发送并提示 | QUEUE_FOLLOWUP queuePanelRows=1；APK SHA256 5bae7119… |
| 61 | 排队 UI 太像一张卡片，不像 ccc 的待发条 | 已改为简洁待发条：待发 N 条 · 本轮结束后依次发送；每行立即发送/撤销；全部清除；无卡片边框 | UI_CHECK_PASS queuePanelRows=1 |
| 62 | 新建对话在未连接/停止中直接请求 new_session，导致 Session switch cancelled 与延迟 | 已修复：未连接时 pendingNew 并提示；停止后等 agent_settled 再发 new_session；延后 700ms；过滤插件噪声 toast | BUILD SUCCESSFUL 50/50；APK SHA256 fc0a73b8… |
| 63 | 只生成脚本时仍出现“产出文件”按钮 | 已修复：源码永远不算交付物；没有 PDF/文档/图片等产物时不创建“产出文件”按钮，已有按钮会移除 | UI_CHECK_PASS；BUILD SUCCESSFUL；APK SHA256 46cb1660… |
| 64 | 十人真人审计：PDF 产物被脚本抢先、历史产物串轮、同名文件误开、切换会话卡状态、错误卡片噪声 | 已修复：bash 产物取非代码候选、源码不记录/不建按钮/不计数；移除会话级产物回填；同名文件仅唯一命中才回退；switchSession 取消/失败复位；motus/session cancelled 全链路过滤 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50 |
| 65 | 真人审计安全项：read 可读凭据、FileProvider 暴露全 files、子代理清空 deny | 已加固：read 拦截 auth/models/.env/.ssh/id_*；FileProvider 仅 workspace；子代理加载权限扩展并只自动放行只读工具，写/命令需确认但无 UI 时 fail-closed | BUILD SUCCESSFUL；APK SHA256 70092314… |
| 66 | 流式 toolcall_start 无 id 导致重复“运行中”卡片、工具组永转；历史批量渲染动画卡顿 | 已修复：从 partial 取 id/name/args；无 id 不建卡；批量历史禁用入场动画；恢复 content-visibility | UI_CHECK_PASS；BUILD SUCCESSFUL |
| 67 | 任务条随 detail 每 300ms 重建、子代理第二批复用旧行、runId 未到可误停整轮 | 已修复：任务条只按结构重建、详情原地更新；新 toolCallId 重置子代理行；runId 未到禁用停止；错误中文化 | BUILD SUCCESSFUL；APK SHA256 85b42570… |
| 68 | 十人补测：排队立即发送状态错、失败丢消息、标签残留；文件删除跟随链接、APK 缺权限、分享超 Binder | 已修复：立即发送同步 promptWasStreaming；失败回队列/复位；撤销清除气泡；deleteSession 用 deleteNoFollow；Manifest 加 REQUEST_INSTALL_PACKAGES；会话分享 180k 截断 | BUILD SUCCESSFUL 50/50 |
| 69 | 设置补测：导出备份死按钮、强调色对比不足、onResume 复活并行槽 | 已修复：绑定 exportBackupRow；ink 阈值 0.179；onResume 强制单槽、原生默认改 1 | UI_CHECK_PASS；APK SHA256 8e880c11… |
| 70 | 工具卡参数默认展开、工具组内滚不动且没有回到底部按钮 | 已修复：closed details 强制隐藏参数体；工具组接入独立 scroll-follow，组内右下角加 ↓ 返回底部；新工具到达时自动跟随（用户上滑则暂停） | UI_CHECK_PASS；BUILD SUCCESSFUL；APK SHA256 e08206f5… |
| 71 | 工具组出现整排空白横条且无法滚动 | 根因：`.tool { content-visibility:auto }` 在嵌套滚动容器里把工具卡内容跳过；改为 visible，并给组体加 touch-action/overscroll | 构建成功；APK SHA256 7c02a62f… |
| 72 | 工具参数框内部滑不动；启动仍卡 | 已去掉工具内层滚动，只保留工具组单一滚动容器；帧监视只在诊断页运行；首帧后再启动 Pi；底栏截帧降为 0.35/240ms | UI_CHECK_PASS；BUILD SUCCESSFUL；APK SHA256 6755f563… |
| 73 | 排队用户消息提前插进上一轮，导致问答顺序错乱；消息卡只有单层方形阴影 | 已修复：followUp 只在待发条显示，真正发送时才插入气泡；消息卡改为多层阴影+渐变+统一大圆角 | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50；APK SHA256 8940b38c… |
| 74 | 20 人真人审计第 1 批：会话列表 100 条上限、长按菜单叠两层、删运行中会话、切会话丢草稿、断网/失败提示误导、默认模型假切换 | 已修复：listSessions 上限 500、⋯ 长按防重复、运行中会话拒删并清置顶、切换前保存草稿、离线提示、失败后不再补“无响应”、模型切换看回调、lastModel 带 provider | UI_CHECK_PASS；BUILD SUCCESSFUL 50/50 |
| 75 | 折叠工具组后不再跟底、思考卡回底阈值错、上滑 100px 被拽回 | 已修复：大幅高度收缩时重置锚点并跟底；折叠时强制回底；跟随阈值统一 80px；搜索防抖；长路径保留文件名 | APK SHA256 7a891761… |
| 76 | 第2批真人：定时任务在前台劫持 slot0、后台无 WakeLock、待发消息切会话丢失、新建未连接不清界面 | 已修复：前台不再进入 headless；PiService 按运行轮次持有/释放 WakeLock；待发消息按槽发送；未连接新建清界面/草稿 | BUILD SUCCESSFUL 50/50 |
| 77 | PDF 只按 72dpi 渲染；会话 sidecar 在 `.jsonl` 空基名时可删整个会话库 | 已修复：PDF 缩放上限 4x；sidecar 空基名拒绝并做 canonical 直接子项校验 | APK SHA256 b0b1e15c… |
| 78 | 第2批真人：设置返回不复位 Dock、轮盘圆点错位/不读已存色、备份同步阻塞 | 已修复：设置关闭 wrapper 复位 Dock；轮盘 canvas 不再内联 240px 并读取 currentAccent；备份延后 60ms 再打包 | BUILD SUCCESSFUL 50/50 |
| 79 | 安全补测：子代理读白名单绕过凭据拦截、子代理可写、stdin EPIPE、包检测路径不全、子进程启动 MCP | 已修复：凭据检查优先；子代理白名单外 fail-closed；stdin error 监听；检测 extensions/project 路径；子进程 --no-mcp | APK SHA256 862de1d2… |
| 80 | 产出文件列表含不存在文件、卡片阴影被裁成方形、工具详情代码无法上下滑 | 已修复：产物入列/渲染/点击前都校验文件存在并最多 12 条；消息卡恢复 content-visibility:visible 保住多层圆角阴影；工具详情改成独立 260px 滚动体，与思考卡一致 | UI_CHECK_PASS；BUILD SUCCESSFUL；APK SHA256 52c1c72c… |
| 81 | 传不了大文件：1 GB 视频完全打不开，附件卡在 20 MB；另有排队标签残留、超时丢消息、401 无登录入口、缩略图缓存不失效等 | 已改：原生选择器把文件流式拷到工作区（不再读进内存、不再 base64），新增回环 MediaServer 按 Range 提供本地媒体，视频/音频/大图直接流式播放与拖动；导入视频抽 6 帧连同元数据交给模型；排队/待发标签在投递后清除、超时把文字与附件放回输入框、进程退出立即让挂起请求失败、401/429 分别给恢复入口、缩略图强制刷新、工具流式输出按 120ms 合并；子代理凭据检查前置并移除 fetch、HTML 预览去掉 allow-scripts、ZIP 解压先判额度、错误回合不再报“已生成回复”、分享内容标注来源 | UI_CHECK_PASS；LOGIC_PASS；ATT_PASS；PERM_PASS；三门口禁全过；APK SHA256 146f7d0e… |
| 82 | 对照 61 集 Pi Agent 课程：缺 MCP 服务器管理、技能 SKILL.md 编辑与 /skill:name、压缩与行为设置（settings.json） | 已加入：MCP 面板（`pi mcp list --json` 真连每台服务器看状态/工具数/报错、增删改启停、exposure、OAuth 登录、日志）；技能面板（列表/新建/编辑/删除，frontmatter 含 disable-model-invocation 并保留未知键，/skill:name 进斜杠菜单，/reload 用重启 Pi 重载）；设置页新增上下文压缩（enabled/reserveTokens/keepRecentTokens）、steeringMode/followUpMode、defaultTools，去掉客户端按百分比的自动压缩改由 Pi 原生 compaction 负责；手敲 /reload 等应用命令不再发给模型 | UI_CHECK_PASS；NEWFEAT_CHECK_PASS；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 7697b159… |
| 83 | 运行中左下角的加载动画消失；运行中不能切换会话（提示“这一轮还在跑，先停止再切换会话”） | 已修：切到后台时停掉的加载动画，回前台后按状态栏 busy 重新启动（visibilitychange + piOnResume + applyMotion）；运行中切会话改为自动 abort 当前轮、等 agent_settled 收尾后再 switch_session，切换后清掉排队消息和残留回合状态，并用 turnEpoch 让上一会话的“等待模型响应/无响应”定时器作废 | UI_CHECK_PASS；SWITCH_CHECK_PASS；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 622a006c… |
| 84 | 分段回答挤成一个气泡没有分隔；侧边栏只占 88vw 不铺满；状态行在输入框下面；插入当前轮/排队下一轮是纯文字胶囊不好看 | 已改：同一回合里被思考/工具隔开的第 2 段起 `.text` 加顶部横线与留白；抽屉全屏（inset 0 / 100% / 直角无阴影 / 主题底色）；`#statusLine` 移到 `.composer-row` 上方；发送方式改成两枚带图标的开关（i-steer 插入 / i-queue 排队），激活态用强调色 | UI_CHECK_PASS；NEWFEAT_CHECK_PASS；LAYOUT_CHECK（divider 1px、drawer 100%、statusLine 首位）；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 7c5dbb22… |
| 85 | 运行中切换会话会把当前任务停掉（1.3.1 的 abort 再切）；用户要的是原会话在后台继续跑 | 已改：切换会话时若当前槽在跑，改用空闲槽（优先 0 号槽，其余 1..4）启动/复用并 switch_session 到目标会话，原槽留在后台继续流式输出；切回运行中的会话直接切回原槽（不重载、不打断）；后台结束时 toast+通知中心提醒；空闲后台槽离开时释放进程；`usedSlotCount()` 让抽屉在跑标记/首页任务卡/会话占用判断覆盖后台槽；新建对话在运行中也走后台继续；去掉抽屉里“并行 N”标签 | UI_CHECK_PASS；NEWFEAT_CHECK_PASS；BGSWITCH_CHECK（aborts=0、started=[0,1]、switch_session 在 1 号槽、后台输出只进隐藏槽、后台完成提醒、切回原槽 switchDelta=0）；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 40de6ec3… |
| 86 | 流式输出/调工具时往下拉被硬拽回去；1.3.2 把侧边栏做成左右全屏（应只上下全屏贴边）；工具调用全挤进同一个“工作记录”框，不按“回答→工具→回答→再工具”分段 | 已改：`watchChatFollow` 手指在拖时 scrollTop 只要回退 1px 就立即 `followBottom=false`（旧逻辑要滑出 80px 才算离开底部，而流式每帧写回底部永远拖不出去），`scrollBottom` 在手指按住时不抢滚动；工具框 `toolGroupFor` 只在还是正文最后一个元素时复用、否则按时间顺序追加新框，`startAssistant` 每轮重置组指针、`renderContentBlocks` 每消息重置；抽屉改为贴左边上下全屏侧栏 `min(88vw,352px)` 高 100%；`flushToolOutput` 保留展开工具卡的 scrollTop | UI_CHECK_PASS；NEWFEAT_CHECK_PASS；ROUNDS_CHECK（thinking｜text｜group｜text｜group｜text，2 组各 1 步）；SCROLL_CHECK（小拖动即刻停跟、流式不再拉回、回底恢复跟随）；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 9913565e… |
| 87 | 抽屉贴边后直角边框丑；主页欢迎界面被长标题撑出屏幕宽度、变成左右滑动而不是上下 | 已改：抽屉保留上下全屏但右侧两角加 26px 圆角；`.home-grid` 列定义改为 `repeat(2, minmax(0, 1fr))`、卡片 `min-width: 0; max-width: 100%; overflow: hidden` 让“继续上次”长标题能省略号截断不再撑宽网格；`#chatScroll` 加 `overflow-x: hidden` 只留纵向滚动 | CSSFIX_CHECK（grid minmax、card min-width 0、drawer radius 26px、chatScroll x hidden）；UI_CHECK_PASS；NEWFEAT_CHECK_PASS；ROUNDS/SCROLL 无回归；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 02b7fefa… |
| 88 | 展开的工具详情（代码/输出）里没有小“回到输出底部”按钮（旧的 tg-jump 在组体不再滚动后永远不出现）；聊天里竖屏视频占满整屏；输入框附件条的 ▶ 缩略图跑到了左上角 | 已改：`ensureToolCard` 加 `.tool-jump` ↓ 按钮，`.tool-body` 接入 `installScrollFollow`（展开时停在开头→显示 ↓；上翻阅读时显示 ↓、点一下回底；新输出在底部时跟底、上翻时保持位置）；`flushToolOutput` 按 `_follow` 跟底或保留 scrollTop；`.bubble-video` 限高 280px 按比例缩放；`span.attach-glyph` 恢复 flex 居中（`.attach-thumb{display:block}` 覆盖了 `.attach-glyph{display:flex}`） | TOOLJUMP_CHECK；GLYPH_CHECK（display flex/居中，video max-height 280）；UI/NEWFEAT/ROUNDS/SCROLL/BGSWITCH 无回归；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 8c243ac5… |
| 89 | 登录/接口面板底部蓝色“保存并连接”盖住错误提示（如“至少填一个模型 ID”）；登录界面只有三个简陋 Tab，功能太少 | 已改：重做“接口与型号”面板——顶部接口数/当前在用摘要，按 账号登录 / 第三方 API Key / 自定义接口 / 新建 分组的自定义下拉（显示已登录/已配 Key/正在使用），点选后渲染对应编辑区；自定义接口表单补齐 标识（已保存不可改）/显示名称/地址/协议/认证方式(Bearer 或 x-api-key)/API Key(已保存留空不改)/模型(每行一个可带窗口 128k)/默认上下文窗口/图片输入开关/示例模板，按钮 测试连接·清除 Key·删除·保存并连接 与“正在使用/已配 Key”徽章；内置 Key 与账号登录各有保存/清除/开始登录。整块表单放进 `#pvBody`（`min-height:0;overflow-y:auto`）里滚动，提示框 `#pvMsg` 固定在按钮行上方，蓝色按钮不再遮挡提示。原生 Bridge 新增 `listAuthProviders/clearAuthProvider/saveCustomProviderEx/clearCustomProviderKey/testProviderJson`，`listCustomProviders` 补 `authHeader/supportsImages/modelList`；`makeDropdown` 支持 optgroup 分组与 destroy | PV_CHECK（58 项全过：选择/回填/校验提示/保存 payload/测试/清除/删除/OAuth/下拉分组/提示在按钮上方）；UI_CHECK_PASS；NEWFEAT_CHECK_PASS；其余 8 个 jsdom 回归 ERR []；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 7760918e… |
| 90 | “接口与型号”仍是底部抽屉，半屏高度里放不下表单和下拉菜单，提示还是被挡；用户要求改成全屏 | 已改：`#loginSheet` 改为全屏页面（`position: fixed; inset: 0; height: 100%; max-height: none; border-radius: 0; background: var(--bg)`，隐藏 scrim 和拖拽条，标题 26px 加粗，关闭按钮 40px 圆形，内边距按 `--safe-t/--safe-b` 适配），`#pvBody` 撑满剩余高度滚动；自定义下拉 `.dd-menu` 打开时按窗口高度/宽度夹紧 top/left/max-height，不再掉出屏幕底部 | PV_CHECK（全屏 computed 样式 fixed/100%/maxHeight none/圆角 0、scrim 不显示、下拉菜单夹紧到 750≤752、其余 58 项全过）；UI_CHECK_PASS；NEWFEAT_CHECK_PASS；其余 6 个 jsdom 回归 ERR []；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 5660e45a… |
| 91 | 1.3.8 全屏规则 `html body #loginSheet { display:flex !important }` 优先级压过 `.hidden{display:none !important}`，登录页一进应用就永久占屏、空白、关不掉 | 已改：全屏规则取消 `display:flex !important` 并补 `html body #loginSheet.hidden { display:none !important }`（关闭后真正隐藏、未打开时不再盖住聊天界面）；PV_CHECK 增加打开前/打开后/点关闭后 computed display 断言 | PV_CHECK_PASS（hidden→none、open→flex、× 关闭后 none、全屏样式/下拉夹紧等全过）；UI_CHECK_PASS；NEWFEAT_CHECK_PASS；其余 6 个 jsdom 回归 ERR []；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 d9c61419… |
| 92 | 接口有 91 个模型要一个个手输模型 ID；选择模型弹层又丑又难用 | 已改：① 原生新增 `fetchProviderModels`（GET /models，解析 data/models 数组，支持 id/name 与 contextWindow、context_length、limit.context 等窗口字段，最多 500 个，错误带回状态码与响应片段），接口面板模型标签旁加“自动获取”按钮，一键把模型清单（带猜到的窗口）填进模型框并显示“共 N 个模型”；② 重做“选择模型”：顶部搜索框（模型名/ID/接口名过滤，带清空按钮与“匹配 N / M”计数），按接口分组并显示每组数量，每行单选圆点 + 名称 + 上下文/可思考/费用元信息，当前模型高亮、默认模型带“默认”标签，空状态给“去配置接口”按钮，列表独立滚动、关闭按钮真正隐藏面板 | MODEL_CHECK（26 项：搜索/分组/计数/高亮/默认标签/选择发送 set_model/重开重置/关闭隐藏/空状态全过）；PV_CHECK（新增自动获取 8 项：缺地址拦截、填充模型与窗口、计数文案、按钮复位、401 错误提示、获取后保存 payload 正确）；UI/NEWFEAT/其余 6 个 jsdom 回归无回归；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 bea13c5f… |
| 93 | 更新页缺失，设置页底部等处写死「Pi 1.9.1」，Pi 升级后界面就撒谎；用户要求参照 cccodroid 的更新界面 | 已改：① 新增「设置 → 检查更新」页：应用版本 + versionCode、内置 Pi 运行时版本（都从 `bridge.appInfo()` 读，运行时装什么版本就显示什么）、检查 GitHub Release、更新日志 Markdown 渲染、下载并交给系统安装器、启动时自动检查开关（可关）；② 原生新增 `appInfo/checkUpdate/checkUpdateAsync/downloadUpdate/downloadUpdateAsync/isUpdateHost`，网络请求全部放后台线程（原来同步 `@JavascriptInterface` 会把 JS 线程卡十几秒），下载只接受 https 且主机在 GitHub 发布域名白名单内、逐跳校验重定向（≤5 跳）、按 Content-Length 校验完整性、先写 `.part` 再改名、上限 400 MB、返回绝对路径给安装器；③ 删掉 `index.html`/`app.js`/`extras.js`/`miuix-settings.js` 里所有写死的运行时版本；④ 审计修掉一批静默吞错：配置损坏时新增/清除接口会把 models.json 整份覆盖（改 `readMapFileStrict`，读失败就报错不写）、`listCustomProviders`/`listAuthProviders` 读失败不再报成「没有接口」、tag 不是版本号时不再谎报「已是最新」、测试连接 HTTP 200 但没模型列表不再算成功、读不出已存 Key 不再冒充 401、运行时版本读失败与「没装」分开显示、更新检查/下载加 30s/10min 看门狗；⑤ 治理门禁加两条机械检查：assets 里禁止出现写死的 `Pi x.y.z`、页面调用的每个 `bridge.*` 方法在 Java 侧必须挂着 `@JavascriptInterface`（注入不存在的探针验证过会红） | UPD_CHECK（57 项：版本渲染/检查/日志/下载安装/失败/超时/自动检查/返回键/非版本 tag 全过）；PV_CHECK（新增损坏配置 4 项：提示、计数、禁用保存、恢复）；UI/NEWFEAT/MODEL 与 6 个 jsdom 回归无回归；`tools/verify-governance.mjs` 通过（含新增两项）；permission 12/12、subagent 8/8；BUILD SUCCESSFUL；APK SHA256 3b97bfb2…（终版：含全部 strict 读取修复） |
| 94 | 用户报四个界面缺陷：技能面板「新建技能」被底栏挡住、抽屉图标两两重复、设置页「逐条/一次全部」竖排、默认模型与默认接口设不了 | 已修：① `nativeModalOpen()` 补上 `skillSheet/skillEditSheet/mcpSheet/mcpEditSheet/mcpLogSheet/bookmarkSheet/projectSheet`（原缺 7 个贴底浮层，原生底栏压在 WebView 之上，这些面板打开时底栏不收起，正好盖住最后一行按钮），`watchIds` 同步补 bookmark/project；② 抽屉 17 个格子两两撞车（能力=任务 i-bolt、大纲=时间线 i-timeline、关于=库 i-book），新增 `i-toggle/i-outline/i-info` 并替换；③ `.mi-row-main{flex:1 1 auto}` 把 `.mi-acts` 压到一字宽、`.mi-pill` 无 `nowrap`，「一次全部」被逐字折行，改为 `#settingsSheet .mi-acts{flex:0 0 auto;nowrap}` + `.mi-pill{flex:0 0 auto;nowrap;word-break:keep-all}`；④ 1.4.0 重做选模型界面时丢了星标，`saveDefaultModel()` 成死代码——恢复每行星标（行改 `div[role=button]` 以便嵌套 button，整行仍直接选模型、星标只改默认不切会话、再点取消），接口面板三处加「设为默认接口」（Pi 的 `resolveCliModel()` 无 `--model` 直接返回空，故默认接口必须连模型一起记；不切当前会话），摘要加「默认接口」行，`getPiSettings()` 补 `default_provider/default_model` 并在启动时回填 localStorage | FIX4_CHECK（47 项：7 个贴底面板打开收起底栏/关闭恢复、17 按钮图标无重复、18 个胶囊 nowrap 且 flex-grow 0、星标写两处并切会话/取消/不误触选模型、三面板默认按钮设与取消且不切会话）；PV_CHECK 58 项、MODEL_CHECK 26 项、UPD_CHECK 57 项、UI/NEWFEAT/STRICT 全过，6 个 jsdom 回归 ERR []；三门口禁全过；BUILD SUCCESSFUL；APK SHA256 9d9d0209e6e913a1a720cd4afaa24881350e2c21ed712c03e47d66c2beaa09b7 |
