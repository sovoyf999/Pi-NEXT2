# Tau UI 重构改造计划（第二轮）

> 依据 `docs/design.md`（第一轮产出）。本文件只列**改什么、改成什么样、什么不许动**，不写实现代码。
> 目标：把 Tau 的视觉语法换成 antigem/Eta 那套「内容优先 + 单色阶 + 空间渐隐 + 三寄存器排版 + 锚点展开」，**产品身份与全部业务能力保持不变**。

---

## 0. 前提假设（若不同意请先否掉，再进第三轮）

1. **底色转中性冷灰**：浅色画布 `#F7F7F7` / 卡片 `#FFFFFF` / 气泡 `#F0F0F0`，深色 `#141414 → #1C1C1C → #242424 → #292929`。放弃现在的米黄暖底（`#f6f3eb` / `#1f1e1d`）。
2. **保留 Miuix / Material 双风格开关**，两套 token 共用新基准（颜色、字号、间距同一套；圆角与层级各留差异）。
3. **保留**：τ 品牌、色轮盘自选强调色、液态玻璃引擎与参数面板、四枚原生底栏、全部设置项与 8 语。
4. **不引入**：antigem 的主题库 / 壁纸 / monet / Jarvis / Teams / 宠物 / IDE / 悬浮窗；不加 `VIBRATE` 权限。

---

## 1. 业务逻辑与功能：一律不许动

以下改动**只许碰样式与容器结构**，任何一处逻辑变化都算回归：

| 领域 | 冻结内容 |
| --- | --- |
| 桥接契约 | `WebBridge.java` 保持 **202 个 `@JavascriptInterface`**，零新增零删除；`piDockMetrics` / `piNativeTab` / `piBack` / `piFocus` / `piOnResume` / `piSystemThemeChanged` / `piSettingsBridge` 七个全局必须继续存在（`verify-webview-ui` 断言） |
| 必需 DOM id | `chat`、`input`、`sendBtn`、`settingsSheet`、`miuixSettingsRoot`、`filesPage` 六个 id 不许改名（门禁按 id 断言） |
| 会话与流式 | `piSlotRpc` / `piSlotRpcMany` / `handleRecord` / `handleResponse`、`agent_start`/`agent_end`/`agent_settled`、`get_state` 对账、`setSendStop`、队列 `pi.queue.*`、草稿 `tau.draft.*`、中断卡片置顶、`todo_write` 卡片收尾 |
| 存储键 | 全部 `tau.*` 键名与语义不变（刚完成更名，不再动） |
| 权限与安全 | `permission-extension.js` / `pi-permission.js` 逐字节一致、确认档位、`approve_tools` / `approve_deny`、全部放行风险提示 |
| 运行时 | `RuntimeInstaller` 预热与闸门、Termux 包库、组件库队列/去重/进度、Pi 更新、备份（PIBK1）、定时任务 |
| 原生层 | `NativeDock`、`ComposerGlass`、`DockStyle` 的参数读写、`LiquidGlass` AGSL 参数、`pi.glass` / `pi.liquid` 等开关语义 |
| 多语言 | 8 语字典键集完全一致（`verify-i18n`），新增文案必须 8 语齐 |
| 布局硬约束 | 390/360/412dp 无横向溢出；键盘弹起整页不被顶飞；`#composer` 仍最大 820 居中；底栏仍四枚常驻 tab |

---

## 2. 门禁影响：改哪些文件会红，怎么同步

| 门禁 | 会被什么改红 | 同步动作 |
| --- | --- | --- |
| `verify-css-vars.mjs` | `#topbar`/`#composer`/`#sendBtn`/`.mi-card`/`#dock` 的计算样式与 `--bg`/`--accent`/`--sans`/`--glass-light`/`--ease-ios` 等 57 项基线 | 改完样式后 `node tools/verify-css-vars.mjs --write` 重生成 `tools/css-vars-baseline.json`（需 `allow-gate-edit`） |
| `verify-ui-style.mjs` | `ui-style.css` 必须最后加载、首帧读 `tau.uiStyle`、token 名 `--ui-radius-card/--ui-surface/--ui-border/--ui-dur/--ui-ease`、`#uiStyleRow` + Vue 注入行、两套风格必须有可测差异、`.mi-pill` 按钮可见可点 | 保留这些锚点；新 token 只增不改名 |
| `verify-webview-ui.mjs` | 必需 id / 全局；探针要量 `.msg.user .bubble`、`.tool-group`、`#composer`、`#dock .dock-inner`、`.mi-card/.mi-pill/.mi-ico`、设置页标题/返回/卡片/行高；断言 `.msg-act` 40×40、产出文件图标 ≥16px、状态行单行不换行、`get_state` 对账、todo 不转圈、组件库连点不重复、`#compSheet` 无 `will-change` | 保留全部 class 名与几何；若必须改，同步改探针（`allow-gate-edit`） |
| `verify-accent-ink.mjs` | `app.js` 里 `accentInk()` 函数、6 个预设色对比度 ≥3.0、CSS 里 `background: var(--accent)` 必须配 `var(--on-accent)` | 强调色拆分后让 `accentInk` 返回 `--accent-on-fill`；所有实心填充块改用新变量 |
| `verify-preview-dock` / `verify-think-split` / `verify-keyboard-pos` / `verify-live-updates` / `verify-16kb` | 各自锚定 `#dock` 预览、思考拆分、键盘位移、Live Updates、16KB 对齐 | 不动这些行为 |
| `verify-lint`（ESLint + `tsc --checkJs`） | 改 `app.ts` 后 | `node tools/build-app.mjs` 再跑 |
| `check-anti-tamper` | `app.ts`、`verify-*.mjs`、`permission-extension.js`、`pi-*.js`、`PiService.kt` 等 88 个冻结文件 | 改后 `node tools/check-anti-tamper.mjs --write`，PR 挂 `allow-gate-edit` / `allow-core-edit` |

---

## 3. 逐页 / 逐组件改造表

### 3.1 全局 token（新增 `tokens.css`，最先落地）

| 现有 | 改造后 | 说明 |
| --- | --- | --- |
| `--bg` `--bg2` `--bg3` `--bg4` | `--canvas` `--surface` `--raised` `--sunken` | 四档单色阶：画布 / 卡片 / 抬升 / 下沉 |
| `--line` | `--line` + `--line-strong` | 细线 0.5px，深色亮一档 |
| `--accent`（一色多用） | `--accent-fill` / `--accent-text` / `--accent-on-fill` / `--accent-soft` | 色轮盘仍写 `--accent-h` 色相，三段由它派生 |
| `--fg` `--fg2` `--fg3` | `--ink` / `--ink-summary`(65%) / `--ink-action`(48%) / `--ink-secondary`(52%) | 按 Eta 的墨色分层 |
| `--user-bg` `--think-bg` `--code-bg` | `--bubble-user` `--surface-thinking` `--surface-code` | 值按 design.md §1.1 |
| `--radius` 单一 14px | `--r-card:16` `--r-sheet:26` `--r-bubble:22/4` `--r-code:12` `--r-control:999` | 分角色，不再一个圆角走天下 |
| `--dur-2` 等 | `--dur-fast:120ms` `--dur-base:180ms` `--dur-slow:260ms` `--ease-out` `--ease-drawer` | 禁 `ease-in` |

落地方式：新建 `pi-app/src/main/assets/tokens.css` 并在 `index.html` 里**排在 `ui-style.css` 之前**（`ui-style.css` 仍必须最后，门禁要求）；`app.css` 里 4 套互相覆盖的 `body.light/body.dark` 主题块收敛为 tokens 一处定义。

### 3.2 聊天帧（`#topbar` / `#ctxBar` / `#chatScroll` / `#empty` / `#jumpBottom`）

| 组件 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| `#topbar` | 左对齐标题 + 右侧 5 个按钮挤在一行，`--bg` 实底 + 1px 底边 | 三槽居中：左 40dp 圆形菜单 / 中 15.5/19 SemiBold 标题 + 11.5/14 项目·状态副标题（11dp 状态点）/ 右最多一个快捷 + 更多；60dp 行高；玻璃开时 32dp 渐进模糊带 + 20% 染色，关时同几何实色渐变 | `menuBtn`/`searchBtn`/`filesBtn`/`termBtn`/`modelBtn`/`newBtn` 六个 id 与回调、`piDockMetrics` |
| `#title` / `#subtitle` | 18px 衬线标题 + 10.5px 等宽副标题 | 15.5/19 SemiBold + 11.5/14 Regular；副标题承载「项目 · 会话状态」 | `subtitle` 仍由 `session_info_changed` 更新 |
| `#ctxBar` | 一条通栏进度条 + 左右文字 | 收折成 2px 细线贴在顶栏下沿；点开为实色锚点浮层（保留 `#ctxText`/`#ctxRight`/`#ctxBarTrack`/`#ctxBarFill` 四个 id 供探针与逻辑使用） | 上下文用量计算与压缩触发逻辑 |
| `#chatScroll` 留白 | 顶 8 / 底 12 固定 | 顶部 = 实测顶栏高 + 10；底部 = 实测底栏总高 + 14；宽屏 820 居中外加侧留白，背景仍铺满 | 滚动锁、跟随底部、锚点恢复 |
| `#empty` | 76px 圆角方块 logo + 衬线大标题 + 4 张 `home-card` + 3 个 hint 胶囊 | logo 降到 60dp 无底块；标题 22/28 Bold；`home-grid` 改成「标签 12.5 + 数值 20/26 + 说明 12」的三行信息卡，圆角 16、间距 10；hint 胶囊改 999 圆角细描边 | 四个卡片 id（`homeResume/homeUsage/homeFiles/homeTasks`）与点击逻辑、hint 的 `data-hint` |
| `#jumpBottom` | 38dp 实心圆 | 40dp 玻璃圆 + 18dp 箭头；160/100ms 淡入淡出、0.84→1 缩放 | 跳转与显隐判定 |
| 页面切换 | 各页 `slideIn` 动画 | 统一「新页全宽推入 + 旧页反方向 1/4 宽 + 最高 15% 压暗」，一个进度值驱动 | 返回栈、手势返回 |

### 3.3 消息流（`.msg` / `.bubble` / `.thinking` / `.tool` / `.tool-group` / `.msg-actions`）

| 组件 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| 用户气泡 | `--user-bg` 实底 + 1px 同色描边，圆角 16 | 右对齐、最大 316（宽屏 520）、上两角与左下 22 + 右下 4、内边距 16/10.5、16/23 字号；编辑态 1dp primary 描边 | 引用、附件、图片网格、发送/重试 |
| 助手回答 | `.msg.bot .body` 里一层层卡片 | 直接画在画布：左右 20、上 4、下 6；正文 16/25 letter-spacing 0.1；墨色 86/95/76/52 四档；无卡片背景 | Markdown 渲染、代码/表格/图片/视频、思考拆分 |
| `.thinking` | 12px 等宽摘要 + `--think-bg` 卡片 | 13.5/21 摘要、90° 旋转箭头、细竖连接线；展开 160ms / 收起 120ms；思考内标题 14/21 | 单轮一卡、折叠状态持久化 |
| `.tool` / `.tool-group` | 11.5px 摘要行 + 卡片 | 摘要 13.5；4 直接子项（工具名 / 参数 / 统计 `+12 -4 · 1.4s` / 状态）保留；满宽贴边 + 左侧 3px 状态条保留；代码块圆角 12、0.5 描边 | 工具合并、todo 卡收尾、报错自动展开、`settleToolCards` |
| `.msg-actions` / `.msg-act` | 40dp 圆 + 11px 文字按钮混排 | 28dp 视觉槽 + 16dp 图标 + 2dp 间距 + 4dp 顶距，触摸区仍 40（探针断言 40×40 与图标 ≥16，保持不变）；仅在回答完成非空时 160ms 淡入 | 复制/引用/收藏/产出文件/朗读/重试全部动作 |
| 新消息入场 | `fadeIn .18s` | 180ms 淡入；重生成与历史恢复**不做**位移；禁用 reduced-motion 时直接到位 | — |
| 块间距 | 段落 `0 0 .75em` | 按 design.md §4.2 的 13 条间距表（首块 0 / 分割线 16 / 标题前 22-20-16 / 段后列表 8 / 其余 13，思考 ×0.75） | 解析器与 block key |

### 3.4 Composer（`#composerWrap` / `#statusLine` / `#composer` / 队列 / 附件 / 斜杠）

| 组件 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| `#composerWrap` | `linear-gradient(180deg, transparent, var(--bg) 40%)` + 12 边距 | Eta 竖向渐隐：0% 透明 → 26% 86% → 55% 98% → 100% 实色；左右 14 / 上 14 / 下 10 + 安全区 | 键盘 inset 只吃一次 |
| `#composer` | 18px 圆角、1px 描边、`--bg2` 实底 | 24px 圆角；玻璃开=薄玻璃 + Small 边描边 + 轻阴影；关=`surfaceContainer` + 0.5dp 50% 描边；内部 10 横 / 8 纵 | `lg-glass` class 保留（原生玻璃依赖） |
| `#input` | 15px / 1.45 | 16/22 居中对齐、无 trim、光标 primary、占位符摘要墨；3 行展开、6 行后内滚 | 草稿、Enter 模式、斜杠、@ 提及、粘贴图片 |
| `#statusLine` | 10.5px 等宽一行，含 canvas 曲线、状态点、模型名、思考胶囊、确认胶囊、队列模式 | 保持单行不换行（门禁断言 `nowrap` + `ellipsis`）；字号升到 12.5；思考/确认胶囊改 999 圆角细描边；`#curveLoader` 保留 | `setStatus`、计时器、队列模式切换、`accessChip` |
| 发送键 | 实心方块 / 圆角按钮 | 32dp 圆形 primary；0.72→1 缩放 160ms + 130ms 淡入，退出 110/90ms；停止键独立红色 | `sendBtn`/`stopBtn` id、禁用条件、队列语义 |
| `#queuePanel` | 卡片列表 | 紧贴胶囊上方、同宽、从底部短促展开、内部滚动 | 发送即发 / 删除绑定 item id |
| 附件 chips / `#taskStrip` | 独立横条 | 同宽、8dp 间距、非弹跳弹簧插入 | 上传进度、重试、缩略图 |

### 3.5 底栏（`#dock` + 原生 `NativeDock`）

| 组件 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| `#dock` 几何 | 悬浮玻璃胶囊 + 滑块 blob | 保持四枚 tab 与 44 高；玻璃开=薄玻璃 + 20 图标；关=纯不透明同几何（现在已有分支，统一到新 token） | `--dock-w/h/ico/slot-w` 四个变量名（css-vars 基线）、`data-dock` 四值、`dockBlob` |
| 原生玻璃参数 | `DockStyle` saturation 1.5 / lens 24 / tint 0.4 | 按 design.md 收到 saturation 1.2 / lens 19 / tint 0.2，作为默认值；用户改过的值优先 | 参数面板、`pi.glass` 持久化、切主题锁 |
| 图标 | 20/24 混用 | 统一 20 图标 + 12.5 标签 | 标签跟随语言、选中态 |

### 3.6 抽屉（`#drawer`）

| 项 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| 面板 | `--bg2` + 右 1px 边、`slideIn .2s` | 实色 `surfaceVariant`、82% 宽、末端 24 圆角、无玻璃采样；开关沿用现有动画与手势 | 会话列表数据、排序、置顶、搜索、长按菜单、删除确认 |
| 头部 | 46dp 方块 logo + 衬线标题 | 56 行高、16 边、左侧 τ 标识 + 右侧新建圆按钮 | `drawerVersion` 版本号刷新 |
| 行 | 62 行高、无圆角 | 46 最小行高、14 圆角、2 间距、12 内边距、15.5 标题；选中浅色 raised / 深色白 9%；6dp 运行点 | 运行中思考动画、选中态判定 |
| 渐变 | 无 | 顶/底各 20dp 表面色渐隐（前 24dp / 后 24dp） | — |

### 3.7 设置（`#settingsSheet` 8 组 + `#miuixSettingsRoot` Vue 页）

| 项 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| 外壳 | 26–34px 大标题 + 返回箭头 + 副标题，卡片圆角 20–24 | 返回与搜索浮在干净表面，大标题在下方；滚动时标题折叠为居中紧凑标题；卡片 16 圆角、16 gutter、12 组距 | `settingsClose`、`SETTINGS_GROUPS` 八组、搜索对二级菜单的覆盖、`_piShowSettingsPage` |
| 行语义 | 全部「标题 + 副标题 + 箭头」，副标题常驻 | 按点按语义分形态：**跳转页**=标题 + 细箭头（去副标题）；**开关**=标题 + 开关；**选值**=标题 + 当前值 + 下拉；**动作**=动词 + 对象；**状态/记录**=名称 + 数值 | 每个 id 与事件、确认弹窗、未保存守卫 |
| 图标 | emoji / 方块底 / 彩色 | 统一 24dp 线性图标、无底块、无彩色背景 | `mi-ico` class 名（探针要量宽度与 display） |
| 分隔线 | 1px 通栏 | 0.5px、`onSurface` 20%、16 尾缩进、首尾行不画 | — |
| 搜索 | 常驻输入框 | 按需展开（点搜索按钮展开成聚焦输入框 + 返回 + 清除），结果带完整路径 | 现有搜索实现与索引范围 |
| Vue 设置页 | 独立 miuix bundle 样式 | 与旧设置页共用同一套 token 与行语义；`uiStyleRowVue` 注入行保留 | `ui-style.js` 注入逻辑、`tau.uiStyle` 持久化 |

### 3.8 用量（`#usagePage`）

| 项 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| 头部 | `page-head`：返回 + 标题 + 副标题 + 导出 + 刷新 + 关闭 五个控件 | 三槽：返回 / 居中标题 + 11.5 副标题 / 最多一个快捷 + 更多；导出与刷新收进更多 | `usageBack`/`usageExport`/`usageRefresh`/`usageClosePage` 四个 id |
| 内容 | `quota-cards` + `usage-body` 卡片堆叠 | 分组卡片：额度卡（12.5 标签 + 20/26 数值 + 进度细线）、用量记录按日期分组、空/加载/失败三态 | 用量统计、导出、刷新、底栏保持可见 |

### 3.9 文件页 / 终端页（`#filesPage` / `#termPage`）

| 项 | 改后 | 不动 |
| --- | --- | --- |
| 文件页 | 与用量页同款三槽头 + 分组卡片；文件行 52 高、24 图标、16 间距；预览/重命名/删除仍在行菜单 | 路径双核对、大文件流式导入、预览返回栈 |
| 终端页 | 头部同款；终端本体（xterm 配色、字号、滚动）**保持原样**，只改外框圆角与安全区 | PTY、JNI、字号设置、粘贴/选择 |

### 3.10 欢迎向导（`#welcome`，5 步）

| 项 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| 品牌区 | 玻璃 logo 方块 + 发光 blob | 去发光 blob，保留 τ 标识与品牌名；进度条改 5 段细线 | 五步流程与顺序、必装库闸门、`welcomeGo`、跳过规则 |
| 步骤卡 | 各自圆角/描边不一 | 统一 16 圆角卡片、12.5 标签 + 16/24 标题；下载源测速、组件库进度仍在原步骤 | 下载源选择、测速、安装进度、必装闸门 |
| 按钮 | 多种胶囊 | 主按钮 999 圆角 primary，次按钮细描边；危险动作（跳过安装）保持语义色 | 全部回调 |

### 3.11 弹层 / 菜单（约 35 个 sheet）

| 项 | 改前 | 改后 | 不动 |
| --- | --- | --- | --- |
| 容器 | 部分 `will-change`、圆角 26、`backdrop-filter` 26px | 统一 26 圆角、实色面板（玻璃开时允许采样，但**不进列表页**）；去掉 `will-change`（曾吃掉圆角） | `#compSheet` 无 `will-change` 的断言、各 sheet 的 id 与开关函数 |
| 出现方式 | 部分从中心缩放 | 从触发按钮位置展开：圆角 4→24、位置与尺寸分弹簧；无玻璃时同位置实色缩放淡入；`transform-origin` 跟随触发点 | 关闭顺序、Back 栈 `BACK_LAYERS`、焦点回原控件 |
| 列表型 sheet（组件库 / 技能 / MCP / 项目 / 收藏） | 卡片 + 分隔线混排 | 分组卡片 + 0.5 分隔线 + 首尾圆角裁剪；空/加载/失败三态 | 安装队列、去重、进度文案、检查更新、全部更新 |
| `#permSheet`（权限确认） | 独立样式 | 与卡片同一套；危险动作单独置底 | 全部放行风险提示、拒绝也要弹窗、确认语义 |
| `#accentWheelSheet` / 玻璃编辑器 | 独立面板 | 同款面板与控件；色轮盘本身不动 | 色相计算、实时预览、首帧不闪 |

### 3.12 动效与触感（全局）

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 时长 | 混杂 `.18s/.2s/.28s` | `--dur-fast:120` / `--dur-base:180` / `--dur-slow:260`；高频操作（切 tab、输入）不动画 |
| 曲线 | `ease` / `ease-in` 混用 | 只留 `cubic-bezier(.22,1,.36,1)` 与 `cubic-bezier(.2,0,0,1)`，禁用 `ease-in` |
| 入场 | `scale(0)`、`translateX(-16px)` | `scale(.95) + opacity`，`@starting-style` 或 `data-mounted`；`translateY(100%)` 用百分比 |
| 性能 | 多处 `backdrop-filter`（app.css 164 / liquid-glass.css 69 / ui-style.css 26） | 只保留顶栏、底栏、composer、锚点菜单四类；消息列表、设置页、抽屉一律不模糊；只动 `transform`/`opacity` |
| 触感 | 仅长按 `navigator.vibrate(8)` | 复用同一入口：菜单打开 / 选中 / 复制成功 / 二元切换各给一次短震；不逐 token 震，不新增 `VIBRATE` 权限 |

---

## 4. 实施顺序（第三轮按此分 4 个 PR）

| PR | 内容 | 验收 |
| --- | --- | --- |
| **PR1 · 基底** | `tokens.css`；收敛 4 套主题块；强调色三段拆分；`.mi-card/.mi-row` 行语义与分隔线；图标去底块；重生成 `css-vars-baseline.json` | 实色模式下全页截图；`verify-css-vars` / `verify-accent-ink` / `verify-ui-style` 绿 |
| **PR2 · 聊天帧** | 三槽顶栏 + 居中标题；`#ctxBar` 收折；底部渐隐 + 24 圆角 composer；消息流与操作行；工具组与思考卡节奏 | 首页 / 会话中 / 长回答 / 键盘弹起 四组截图；`verify-webview-ui` 绿 |
| **PR3 · 页面与弹层** | 抽屉、用量、文件、终端外框、欢迎向导、通用 sheet 与锚点展开、设置页外壳与搜索 | 每页截图；`verify-i18n` / `verify-keyboard-pos` / `verify-preview-dock` 绿 |
| **PR4 · 动效与玻璃** | 统一时长曲线；玻璃开关几何回退；底栏与 composer 玻璃参数；触感；性能复核 | 玻璃开/关各一套截图；帧率对比；`sh tools/run-gates.sh` 全绿 |

每个 PR 结束都：`node tools/build-app.mjs` → 构建 APK → 真机截图 → 与原界面并排对比 → 跑全量门禁 → 刷新冻结清单。

---

## 5. 截图与对比方案（第三轮每页执行）

1. 固定内容：同一段合成 Markdown（H1–H3、多段、有序/无序列表、代码块含 `!=` `->`、表格、引用、中英混排、emoji）。
2. 固定设置：浅色 / 深色 × 玻璃开 / 关 × 字号 100%，四组各截：首页空态、会话中、滚到长回答中部、键盘弹起、抽屉打开、设置首页、设置二级页、用量页。
3. 对比维度：换行位置、块间距、行高、墨色层级、圆角、控件几何、渐隐带位置。
4. 输出：每页一张「原界面 | 改后」并排图，附差异说明（含未做的部分与原因）。

---

## 6. 风险与对策

| 风险 | 对策 |
| --- | --- |
| `app.css` 1417 处 `!important` 导致新规则被后段覆盖 | 新样式全部放 `tokens.css` + 带 `body.*` 前缀的覆盖层；改完用 `verify-css-vars` 读计算值验证，不靠肉眼 |
| 顶栏三槽改变后探针量不到居中 | 保留左右动作组 id，先量再改；`verify-webview-ui` 里加一条「标题中心与画布中心偏差 < 2dp」断言 |
| 底部渐隐 + 玻璃叠加导致滚动掉帧 | 渐隐用 `mask-image` 或伪元素渐变，不整块 `backdrop-filter`；真机测 `dumpsys gfxinfo` |
| 强调色拆分漏改导致白字压浅色 | `verify-accent-ink` 已断言所有 `background: var(--accent)` 必须配 `var(--on-accent)`；新增块统一用 `--accent-fill` + `--accent-on-fill` |
| 行语义重排误伤事件绑定 | 只改 DOM 结构与 class，不动 id；每页改完跑 `verify-webview-ui` 的探针 |
| 8 语新增文案漏翻 | 新文案先入 `i18n-data.js` 8 语，再跑 `verify-i18n` |

---

确认本计划（尤其 §0 的四个假设）后，我从 **PR1 基底** 开始做，每改完一页构建、截图、并与原界面并排说明差异。
