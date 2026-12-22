# 更新日志

本文件记录 Tau 的发布变更，只保留当前版本序列（`versionSeries = "tau"`）。
改名前的历史条目已随仓库重置移除。

## 版本与发布约定

- `versionCode` 单调递增，`versionName` 为 `0.1β` 这类带标签的形式。
- 两者只在 `pi-app/build.gradle.kts` 里定义一次，是唯一来源；`SECURITY.md` 与 `AGENTS.md`
  的版本基线必须与之逐字一致，由 `tools/verify-governance.mjs` 强制校验。
- 安装包 `dev.tau`，arm64-v8a，`minSdk 26` / `targetSdk 28` / `compileSdk 37.2`，调试签名侧载。

---

## 0.3β — versionCode 113

主题：**项目正式更名为 Tau（τ = 2π）**，应用标识与仓库名一次性切换到 Tau。`versionCode` 112 → 113。

- **应用标识**：`applicationId` 由 `dev.pidesktop` 改为 `dev.tau`（`namespace` 暂保留 `dev.pidesktop`，源码目录分步迁移）；`ssot/manifest.json` 新增 `namespace` 字段，`verify-governance.mjs` 按 `app.namespace` 校验。
- **用户可见名称**：应用名、启动页、设置页、关于卡片、欢迎向导、miuix 设置页与 8 语字典统一为 `Tau`；`README`、`NOTICE`、`THIRD-PARTY`、`CONTRIBUTING`、`GOVERNANCE`、`SUPPORT`、`SECURITY`、`AGENTS` 与 `CHANGELOG` 同步更名，GitHub 仓库地址改为 `sovoyf999/Tau`。
- **视觉标识**：启动图标、自适应图标前景（`ic_launcher_foreground.xml` 与各密度 `ic_launcher.png`）、通知小图标 `icon.png` 与应用内 `#i-pi-mark` 品牌符号全部换成 τ 标识（珊瑚色顶横 + 蓝色竖干与右弯脚）；窗口标题同步为 `Tau`。
- **本地存储键**：WebView `localStorage` 前缀由 `pi.*` 切换为 `tau.*`（新包名全新数据目录，无需迁移）；`index.html` 首帧主题/风格/强调色读取、`ui-style.js`、`extras.js` 与 `app.ts` 全量同步，门禁断言一并更新。
- **工程标识**：`FileProvider` authority `dev.tau.files`、Shizuku provider `dev.tau.shizuku`、OAuth 回调 scheme `dev.tau`、定时任务 action `dev.tau.*`、组件广播 action `dev.tau.action.COMPONENT`、User-Agent 与日志 tag、备份 MANIFEST 头、Termux 等长前缀别名（`/data/data/dev.tau/xxxxxxxx`）同步切换；`permission-extension.js` 与 `pi-permission.js` 保持字节一致。
- **门禁**：`verify-governance.mjs` 支持独立 `namespace` 与 `applicationId`；`verify-preview-dock` / `verify-think-split` / `verify-ui-style` / `verify-termux-packages` 及 Python 单测中的包名、仓库名、存储键断言同步更新，并为 `ssot.app.namespace` 漂移补了负例自测；`verify-webview-ui.mjs` 探针改为在 `get_state` 返回后同步读取状态文字，避免被启动闸门每 500ms 写入的「展开运行时」抢跑造成偶发假失败；`frozen-manifest.json` 刷新。

---

## 0.2.2β — versionCode 112

主题：**修掉 0.2.1β 实测剩下的解包卡 0、组件库状态残留、弹窗直角、操作行被压扁与会话结束仍显示运行中**。`versionCode` 111 → 112。

- **ghc 解包不再卡在 0**：`extractTar` 每 16 MB 回调一次已解压字节数，`rewritePrefix`
  与 `mergeTree` 也按已处理字节上报进度；界面从「解包 0 B / 216 MB」变成实时增长的
  「解包 512 MB → 1.5 GB → …」。
- **前缀重写改为流式**：以前 `readBytes()` 整文件读进内存（ghc 的 247 MB 文件会 OOM），
  超过 256 MB 的 `.p.a` 还被跳过没重写。现在 1 MB 分块 + 模式重叠原地替换，内存恒定，
  大小文件都完整重写。
- **组件库安装状态残留**：重复点「全部安装」会把同一个包排两遍（第一遍装完已显示
  226/226，第二遍又从头下载）；现在入队按「已装 / 进行中 / 队列中」去重，全部装完清空
  进度状态且总览卡不再画进度条。阶段名与 message 相同时不再显示两遍（「合并到运行时
  合并到运行时」）。「检查更新」现在会把所有可更新包逐个卸完再装，不再只更第一个。
- **组件库弹窗圆角**：去掉 `#compSheet` 的 `will-change`（Android WebView 合成层会吃掉
  `overflow:auto` 的圆角），并使用统一弹层圆角 `--radius-sheet`（26px）。
- **消息操作行被压扁**：`.msg-act` 增加 `flex: 0 0 auto` 禁止收缩，操作行允许换行；
  「引用 / 产出文件」胶囊高度与圆形按钮一致（40px），图标恢复到 17px 不再被挤小。
- **会话结束仍显示「干活中」**：`get_state` 明确 `isStreaming=false` 时清掉本地残留的
  「干活中」与停止按钮；模型 `stop` 收尾后主动 `get_state` 对账；`agent_end` 后先显示
  「收尾中」；`agent_settled` 用 `try/finally` 保证任何一步抛错也能收尾；RPC 批量处理
  捕获异常时留下日志，不再静默吞掉。
- 门禁：新增解包进度、流式重写、队列去重、进度文案去重、残留进度、更新全部、弹窗圆角、
  操作行不收缩、`get_state` 对账、`agent_settled` finally、`message_end` 对账断言，
  全部带负例自测；WebView 门禁真跑组件库两次连点安装与 `isStreaming=false` 对账。

---

## 0.2.1β — versionCode 111

主题：**修掉「装完又没装」、ghc 大包解压失败、中断提醒被任务清单挡住**。`versionCode` 110 → 111。

- **运行时预热提前到 App 启动**：以前本地运行时只在第一次 `startRpc` 时展开；欢迎页
  第 4 步刚把 Termux 必装库写进 `usr/`，升级场景下 `.ready` 还是旧 STAMP，
  `ensureRuntime()` 就 `deleteRec(usr)` 把刚装的库全删——用户实测「首页装一半，
  进去又说没安装」。现在 `MainActivity.onCreate` 后台调 `RuntimeInstaller.ensure()`，
  `PiService` 与它共用同一把锁；前端闸门和组件库安装都先等 `runtimeReady()`，
  未就绪时状态行提示「正在展开本地运行时」。
- **大包解压限额按实测拆开**：ghc 的 deb 只有 226 MB，但 data.tar 里单个 `.p.a`
  就 797 MB、总解压 2.81 GB、19318 个条目。以前把下载上限 512 MB 当单条目上限，
  一到 512 MB 就报「单个条目过大」。现在单条目 1 GB / 总解压 6 GB / 条目 10 万，
  下载上限仍只管下载。
- **中断提醒置顶**：任务中途被停止后，中断卡片原来插在消息末尾，展开的任务清单
  把它顶出屏幕，用户只看到「卡在任务清单」不知道能继续。现在插到当前会话消息区
  最前面并滚动到可见位置。
- **任务完成后不再转圈**：`todo_write` 流式 `toolcall_start` 参数为空时被误建
  一张「Write · 运行中」普通工具卡，而 `updateToolCard` 又跳过 `todo_write`，
  蓝圈永远停不下来（用户截图里的「Write 全部完成」）。`todo_write` 现在无条件
  只走任务清单卡片；`agent_settled` 时把漏收尾的「运行中」工具统一收尾；
  `refreshToolGroup` 不再覆盖任务清单卡片的「全部完成」。
- 门禁：新增运行时预热时序、大包三档限额、中断提醒置顶、todo 完成后不转圈断言
  （WebView 真跑事件），都有负例自测。

## 0.2β — versionCode 110

主题：**组件库（Termux 扩展包）+ 下载源测速 + 一轮源头修复**。`versionCode` 109 → 110。

### Termux 扩展包组件库

- 新增 `TermuxPackages.kt` + `assets/termux-packages.json`：Termux 官方 aarch64
  包（必装基础库 55 个 + 可选工具 171 个，按 21 个模块分类）。
  `.deb` 的 `data.tar.xz` 用 **XZ for Java** 在进程内流式解压（不再依赖运行时
  自带 Python —— 那是个死锁：Python 本身就在必装库里），解包后做等长前缀别名
  `/data/data/<pkg>/<补位> → files` 重写 RUNPATH/shebang，SHA-256 先校验再落盘。
- 组件库面板：必装 / 可选分组、依赖拓扑排序、一键安装一组或全部、单包安装/卸载、
  检查更新（已装版本 vs 清单版本，先卸再装）、已装文件清单登记支持卸载。
- **下载源选择 + 测速**：默认清华源，可切换中科大 / 北外 / 南大 / 中科院软件所 /
  南科大；展开下载源列表可逐个显示测速结果（耗时 ms 与 KB/s），「全部测速」并发
  实测每个源下载清单里第一个包，测完可一键「用最快」。
- **并发预取**：点「全部安装」时整条队列交给原生，4 条连接并行下载到独立的
  `cache/termux-prefetch/<id>.deb.part`，SHA 校验通过后再原子改名；安装线程串行
  消费（解包/合并不能并发，会互相覆盖 `usr/`）。
- **后台下载**：安装期间拉起前台服务并显示通知（下载进度百分比），关掉组件库
  窗口 / 切后台 / 息屏继续安装；队列结束或失败都会收掉前台通知。
- **竞态修复（ENOENT）**：预取与安装以前共用 `cache/termux-pkg-$id` 并各自
  `deleteTree`，预取线程会把安装线程刚打开的 `openssl.deb` 删掉 → `open failed:
  ENOENT`，装到第 9 个就整队中断、欢迎页却显示"已下载"。现在预取用独立目录 +
  `.part` 原子改名 + 跳过 `running` 中的包，安装只读自己的目录。
- **卡死 / 退不出去修复**：进度回调以前每 512KB 调一次 `render()`（`innerHTML=''`
  重建 226 行 + 21 个模块卡），主线程被占满连 × 按钮都点不动。改为就地更新进度条
  （`tpatchProgress`），`render()` 60ms 合并节流，`tload()` 600ms 缓存；
  安装进行中允许关闭组件库（后台继续，不再锁死窗口）；失败/完成路径都正确收尾通知。
- 组件库操作按钮去掉 `42vw` 省略号裁剪（「全部安装 · 226 个 · …」→ 完整显示）。

### 欢迎向导（5 步）

- 新增第 4 步「装上常用库」：**必装基础库没装完不许进入主界面**（去掉了右上角
  「跳过」），第 4 步未装齐时主按钮变成「安装必装库」并锁定组件库；
  非首启但库没装齐也会退回欢迎页第 4 步。装完自动刷新状态。
- 欢迎页第一步三个功能块改为圆角液态玻璃块（原来浅色主题把 `.w-feature` 套进了
  `.w-card` 的投影、又没有圆角 → 三个直角方框），图标换成本地控制/Bolt 图标。
- 欢迎页浅色主题适配（原来是固定深墨夜景），去掉图标动画。

### 会话与文件

- **每会话独立工作目录**：`workspace/task-<时间戳>` 占位，模型通过
  `name_task_dir`（`pi-taskdir.js`）改成贴合任务的名字；目录名 / 会话标题 /
  侧栏路径统一由 `syncTaskName` 同步，切换会话与 `get_state` 时刷新侧栏路径；
  重命名会话时会同步目录名。
- **产出文件**：新增 `recentTaskFiles` 原生接口，每轮结束直接扫描工作目录里的
  新文件（中文名、无扩展名如 `1点TXT` 也能识别），不再靠猜工具命令文本；
  产出文件面板列出整个对话生成的文件（按时间排序）；「产出文件」按钮在
  操作行独立分组，胶囊圆角统一。
- 首轮结束自动用首条消息起标题，默认模型用于目录命名 / 标题 / 记忆整理。
- 工作区路径简短显示（`workspace/xxx`），设置页显示工作区根目录。

### 性能

- 去掉 `setDock` 里的强制同步布局（`offsetWidth`/`offsetParent`/`clientWidth`），
  底栏胶囊改用 `data-index` + 缓存等分宽度；拖拽落点同样不读布局。
- `.msg` 开 `content-visibility: auto`，页面容器 `contain: layout paint`；
  流式渲染改增量（冻结已排版段落）。
- 抽屉会话列表延后到动画后填充，`listSessions` 加 1.2s 缓存；
  `NativeDock.capture()` 500ms 节流 + 滚动期间不抓帧。

### APK 瘦身与运行时

- 运行时从 `usr.zip` 改为 `usr.tar.xz`（`noCompress` 加 `xz`），APK 157 MB → 约 100 MB；
  `RuntimeInstaller.kt` 改为纯 Java `XZInputStream` 流式解 tar（不调系统 tar，应用
  `untrusted_app` 域里 `/system/bin/tar` 不可用）。新增 `termux_xz_in_process` 门禁。
- 运行时包更新：新增 `pi-taskdir.js`、`termux-packages.json` 等资源。

### 界面与设置

- 设置页二级页隐藏重复的分类标题；权限档位标签统一走 `piRefreshPermLevel`
  （原来刷的是不存在的 `#setPermLevels`，标签永远显示「逐项确认」）；点击权限
  弹层 `#permList` 真正生效；「全部放行」「全部拒绝」都要风险确认弹窗，
  全部拒绝也会确认。
- 扩展页拆三栏（技能 / 插件 / MCP）+ 技能 / 插件 / MCP 市场 + 自定义；
  组件库「检查更新」。
- 压缩触发点改为 60%–90% 滑块，直接存百分比不再被重置回 60%。
- 回复操作行分组：复制/朗读/重新生成 · 收藏 · 引用/产出文件（胶囊等圆角），
  收藏不再夹在中间）。
- 引用回答的新 UI（`.quote-bar`）；输入框 placeholder 垂直对齐；手势返回逐层
  退（不再直接退出 App）；主页空状态全屏；删掉左上角 Pi 下面的文件夹名。
- 后台保活与通知：Live Updates 进度胶囊（Android 16）、回复完成通知、后台任务
  通知，App 在后台时思考不被暂停。

### 门禁与文档

- 新增 `tools/verify-termux-packages.mjs`（85 项）+ `.test.mjs`（23 项）：
  清单结构、镜像源（默认清华、https、唯一）、并发预取与原子改名、
  `mirrorUrl` 重写、桥接方法、下载源 UI、欢迎页功能块圆角、`termuxEndBatch`
  收尾、进度就地更新等；负例覆盖退回共用目录、去掉 mirrorUrl、去掉圆角、
  砍掉下载源 UI 等。
- 新增/更新门禁：`verify-16kb`（16 KB 页对齐；CI 源码副本不含运行时包时跳过而非报错）、`verify-think-split`、
  产出文件/目录名同步/欢迎页闸门检查；修复 `verify-governance` 计数漂移。
- README（中英）同步结构与桥接数量（202 个 `@JavascriptInterface`）。

## 0.1β — versionCode 109

主题：改名 **Pi-NEXT**，版本序列从 0.1 重新起算（`ssot/manifest.json` 里记作
`app.versionSeries = "pi-next"`，所以 tag 基线 `v1.7.x` 不再参与比较，改由
`versionCode` 单调递增把关）。`versionCode` 从 108 升到 109，可以覆盖安装旧版。

### 会话搜索提速

- 新增 `SessionIndex.kt`：进程内正文索引，按 `(mtime, size)` 增量，LRU + 4M 字符预算。
  旧的 `searchSessions` 每按一次键就把每个 `.jsonl` 从头读一遍，会话一多输入框就卡。
- **没有用 SQLite FTS5**：`unicode61` 切不开中文（整句一个 token），`trigram`
  又对少于 3 个字符的查询直接返回空，而界面明确支持「至少两个字」——
  中文两字词（部署、报错、登录）恰恰是最常见的查询。所以自己做倒排，
  语义与原来的逐行子串匹配一致。
- `listSessions` 打开抽屉时在后台预热索引；重命名/删除会 `invalidate`。
- 新增门禁 `tools/verify-session-index.mjs`（kotlinc 真编译跑真文件，12 项断言）
  + 自测 4 项，负例覆盖「增量判断写错 → 每次都重读」。

### 16 KB 页对齐

- 新增门禁 `tools/verify-16kb.mjs`：审计 `jniLibs`、`usr.zip` 内 186 个 `.so`
  与已构建 APK 的 `lib/*.so`，要求每个 `PT_LOAD` 的 `p_align ≥ 0x4000`。
- 审计结论：现有二进制全部已对齐（`libpty`、`libfmx_rules`、
  `libandroidx.graphics.path`、运行时里的 node/bash/rg/sqlite3 等）。
  `usr.zip` 里 5 个 `quickjs-wasi/*.so` 其实是 WebAssembly，按 ELF 魔数跳过。
- 自测 4 项：4 KB 对齐必须红、16 KB / 2 MB 必须绿。

### Live Updates 进度胶囊（Android 16）

- `PiService.notifyProgress` / `clearProgress`：API 36 走 `Notification.ProgressStyle`
  + `setRequestPromotedOngoing`，低版本退回 `setProgress`。
- 独立通道 `pi.progress`（`IMPORTANCE_DEFAULT` + 静音）——
  `IMPORTANCE_LOW` 的通道在状态栏只显示图标，不会变成胶囊。
- 接入点：工具开始执行（不确定进度）、Pi 运行时更新（确定进度 + 百分比）。
  消息增量**不推**（每个 token 闪一下比没有更烦）；本轮结束显式 `cancel`，
  否则胶囊会一直挂着。
- 新增门禁 `tools/verify-live-updates.mjs`（29 项）+ 自测 4 项。

### 工具链小步升级（一次一级，每级全门禁回归）

- AGP 9.3.3 → **9.5.3**，Gradle wrapper 9.5.0 → **9.6.0**（AGP 9.5 的最低要求）。
- Kotlin 2.4.20 → **2.5.0**。
- Compose BOM 2026.09.00 → **2026.12.00**；BOM 要求编译目标 ≥ 37.1，
  因此 `compileSdk` 升到 37.2（`compileSdkMinor = 2`）。
  **`targetSdk` 仍是 28** —— 它决定运行时行为（`exec` 权限），与编译目标无关。
- 治理门禁不再把 Gradle 版本写死成 9.5.0，改为「Gradle 9.x 且不低于 AGP 要求」。

### 其它

- `verify-lint.test.mjs` 之前一直是红的：它把探针写进 `app.js`，而 `app.js`
  已在 eslint ignores 里（TS 产物），ESLint 直接报「全部被忽略」。改用 `extras.js`。

---

## 1.7.2 — versionCode 108

主题：修「干净安装后一个内置技能都没有」。

- **内置技能在聊天路径也播种**：`ensureBuiltinSkills()` 此前只在 Shell（TUI）拉起时调用，聊天走的是 RPC 模式，这条路径从来没播种过 —— 所以删掉重装后 `~/.pi/agent/skills` 是空的，界面上技能数为 0。现在 RPC 启动前同样播种，两条拉起路径行为一致。
- **门禁补强**：`verify-builtin-skills` 现在要求 `ensureBuiltinSkills()` 至少被调用两次（TUI + RPC），并新增一条自测（只留 TUI 调用时必须变红）。

## 1.7.1 — versionCode 107

主题：Pi 内置治理技能、设置搜索覆盖二级菜单、删除无用的界面动效开关。

- **Pi 内置 5 个治理/评审技能**：APK 自带 `ssot-engineering`、`ssot-branch-pr-labels`、`ssot-ci-concurrency`、`ssot-hooks-sandbox-frontend`、`tavern-review`，首次启动播种到 `~/.pi/agent/skills/`；Pi 的系统提示词同步补上「按需加载内置技能」与「机械门禁」两条纪律。
- **删除「界面动效」设置项**：整个开关从设置页移除（此前保留的跟随系统 / 开两档也没有实际价值），动效继续尊重系统的「减少动态效果」设置。
- **设置搜索可搜二级菜单**：搜索框现在会检索每个设置子页里的条目，结果列出「所属分类 · 说明」，点一下直接跳到对应子页并高亮该行。
- **应用内许可说明更新**：关于页改为 AGPL-3.0-or-later，并修正内置组件的许可证列表（xterm.js / marked 为 MIT，DOMPurify 为 Apache-2.0 / MPL-2.0，OFL 字体）。

## 1.7.0 — versionCode 106

主题：交互收口、权限确认重做、中断可续跑、语音语言与设置二级菜单。

- **删除「关闭动效」选项**：界面动效只保留「跟随系统 / 开」，旧的 off 值自动按跟随系统处理，不再打断思考转圈。
- **中断恢复卡片**：任务被系统打断或手动停止后，在聊天里显示「上一轮被中断」卡片，引用原请求与未知操作提示，提供「继续 / 忽略」；继续会把断点续跑指令重新发送。
- **权限确认重做**：底部权限面板提供 5 档：全部拒绝 / 只读规划 / 逐项确认 / 自动接受编辑 / 全部放行；选择全部放行（或关闭总确认开关）必须经过风险说明与二次确认。
- **设置二级菜单**：设置首页改为 Miuix 分类列表（外观、模型、能力、权限、提示词、用量与后台、语言与语音、数据与关于），点进去才是二级页面，返回箭头先回分类首页。
- **语音切换联合国六种官方语言**：新增中文 / English / Français / Русский / Español / العربية 选择并接入 Android 语音识别。
- **用量页顶栏重做**：大标题 + 副标题 + 精简操作；从设置页点「用量与花费」不再先关设置再切两次底栏，也不再先用空数据重画导致闪烁；额度卡不再随 usageBody 每次变化反复整块重建。
- **状态行防遮挡**：状态文字负责省略，思考/权限确认 chip 固定可见，不再被挤掉。
- **品牌细节**：顶栏加入 Pi 标识，用户气泡带暖色强调，发送键品牌渐变；修复其他 UI 小问题。
- **全界面审计重做**：所有底部弹层统一为不透底表面（浅色 `#f7f7f7` / 深色纯黑），统一 36×4 把手、18px 半粗标题、34px 圆形关闭钮、副标题与按钮规格；扩展面板的「打开」按钮不再竖排换行；空状态与字体（标题、聊天正文统一无衬线）全部对齐。
- **思考中圈圈修复**：思考摘要不再每次增量都重建 spinner 节点（此前动画反复从 0° 重启，看起来是一直闪），改为常驻节点只切换显示与文字，动画连续旋转。
- **工具调用按指令类型合并**：读取 / 写入修改 / 联网 / 命令 / 其他工具 / 子代理 / 后台任务 各自合并成一行（如「读取 · a.js · b.js · ls src — 3 步」），默认折叠、点击展开，带运行状态、失败标记与条数；`bash` 按命令意图归类（查看/搜索归读取，写入归写入修改）。
- **会话大纲改为轮次导航**：每一轮显示用户提问 + Pi 首段回复 + 「N 条回复 · N 次工具调用 · N 段代码」统计，当前所在轮高亮，点击平滑滚到那一轮。
- **许可改为 AGPL-3.0-or-later**：本开发线先以 GPL-3.0-or-later 发布，现改为 AGPL（第 13 条把 copyleft 覆盖到通过网络使用本程序的用户，对应本机运行时向其他应用/设备开放 HTTP/RPC 端点的形态）；`LICENSE`、README 中英双语、`THIRD-PARTY.md` 同步更新，第三方组件仍保留各自许可。
- **治理改造（SSOT 落地）**：PR 模板与 `scripts/pr_governance.py` 迁移到 `<details><summary>简体中文</summary>` 折叠格式并补负向单测；新增 Docs Fast-Path / 未知路径 Fail-Closed 的 `ci_router.py` 与单测、`ci-gate` 与 `codeql-gate` 聚合门禁；CI 加 npm 缓存并合并重复 `npm ci`；新增 `.gitattributes`（`eol=lf`）、`review:*` / `impact:*` 标签与 `.github/tavern-experts.md` 领域专家配置。

## 1.6.0 — versionCode 105

主题是把对话界面收干净，并补齐上网搜索能力。

- **对话界面重做（参考 cccodroid 聊天页）**：白底无装饰；顶栏只留菜单、标题、新建；状态行移出输入框卡片，输入区只留「+ / 输入框 / 发送」。
- **工具卡不再合并分类**：普通工具每次调用显示一张独立圆角卡（蓝色工具名 + 摘要 + 完成/出错），不再塞进「工作记录」大类；思考过程改为左侧细线的「思考过程 N 字」折叠行。
- **上下文压缩提示修复**：压缩开始/结束复用同一条提示，显示压缩前后 token 数并在结束后刷新统计，不再出现多条重复提示；回放压缩摘要也带压缩前 token。
- **抽屉降噪**：主工具只留项目/文件/终端/模型四个，其余收进「更多工具」折叠区；空状态去掉四宫格仪表盘。
- **新增 `web_search` 工具**（`pi-websearch.js`）：免密钥联网搜索，Bing HTML 优先、DuckDuckGo 兜底，返回标题/链接/摘要，可继续用 `webfetch` 读正文；不依赖额外 API Key。
- **组件扩充**：OCR 训练数据新增英文、日文、德文、法文语言包（SHA-256 已校验），共 7 个可选组件。

## 1.5.3 — versionCode 104

主题是把 Pi 能碰到的范围扩大：共享存储可读写，并通过 Shizuku 增加沙箱外的特权命令工具。

- 新增 `READ_EXTERNAL_STORAGE` / `WRITE_EXTERNAL_STORAGE` 与旧版外部存储声明；首次启动自动申请一次，系统面板增加「共享存储」状态与「授予存储权限」按钮，授权后 Pi 的 shell/read 工具可直接读写 `/sdcard`（含 `/sdcard/cccodroid`）。
- 新增 `privileged_exec` 扩展（`pi-shizuku.js`）：通过回环令牌接口（`PrivServer`）调用 Shizuku `newProcess` 以 root/shell 身份执行命令，可读取其他应用私有目录（当 Shizuku 以 root 运行时）或执行系统命令；未授权或未运行时返回明确错误。
- `PiService` 启动时创建回环特权端点并把 `PI_PRIV_URL` / `PI_PRIV_TOKEN` 注入 Pi 子进程环境，token 为每进程随机值，仅监听 `127.0.0.1`，不暴露给 WebView 或日志。
- 门禁 `verify-system-unit` 增加特权通道、存储权限声明与 manifest 检查；CI 语法清单纳入 `pi-shizuku.js`。

## 1.5.2 — versionCode 103

主题是修 1.5.1 真机上暴露的四处缺陷。

- 系统面板改用官方 Shizuku API（13.1.5）探测 binder/授权状态，补上 provider/权限声明与面板内「申请授权」按钮；只弹系统授权框，不做任何自授权。
- 组件安装器把 tar/zip 目录条目尾部的 `/` 在路径校验前剥掉，修好 pandoc 等带目录条目的包报「条目路径不安全」的问题；安全校验仍拒绝 `..`、绝对路径与符号链接。
- 原生底栏遮挡修复：Git/组件/转换/系统 sheet 现在都算临时浮层，打开时收起底栏；系统 sheet 补上固定定位与安全区内边距；Git 面板的非仓库提示给出 `git init` 引导。
- 用量页卡顿修复：历史统计改走后台线程异步回调并复用共享缓存，厂商额度卡不再同步扫会话，MutationObserver 防抖；顺手修好按模型数据形状不匹配导致的空消费卡。

## 1.5.1 — versionCode 102

主题是修 1.5.0 装上去就卡：几个桥接方法在 JS 线程上做同步网络/子进程等待，界面会被冻住数秒。

- 新增 `officePreviewAsync` / `testProviderAsync` / `fetchProviderModelsAsync` / `queryProviderQuotaAsync`：工作放到后台线程池，结果以 JSON 回调给页面；原同步方法保留给门禁与旧调用方。
- 前端改走异步版，保留同步兜底；解析/测试结果带 token，切走文件后迟到的回包不会覆盖新内容。
- 用量页的厂商额度查询按厂商 id 回填、60 秒内复用上次结果，页面重绘不再反复发请求。
- 强调色轮盘不再监听整个 `document.body`：注入 HEX/透明度控件会触发全树扫描，改为只盯弹层，弹层出现前用一次性监听接住。

## 1.5.0 — versionCode 101

主题是把 10 条泳道的 #58–#67 功能集整合进 main：加密备份、Git 面板、定时任务可靠性、命令守卫加固、厂商额度卡片、Office/PDF 工具箱与组件管理器、路径与压缩包防线、会话导出与内置浏览器、系统面板。

- 新增加密完整备份与恢复（PIBK1 格式，PBKDF2+AES-GCM，原子替换可回滚）。
- 新增 Git 面板：状态 / diff / 提交 / 分支切换，解析层与运行时自动带的 git 协同。
- 定时任务与会话队列可靠性：支持停用、去重、忙时跳过与崩溃后恢复。
- 命令守卫加固：引号拼接、$IFS 折叠、变量间接调用规范化后再判定。
- 新增 Kimi / MiniMax 套餐预设入口与厂商余额 / 本地消费卡片。
- 新增 Markdown 编辑器、Office 预览、PDF 合并拆分；新增可选组件管理器（pandoc / OCR 语言包）以及文件预览行的「转换」与「识别文字」入口。
- 路径双核对、压缩包压缩比/大小上限、本地媒体接口来源收紧。
- 新增会话导出分享查看器、应用内浏览器与页面元素选取。
- 新增系统面板：Shizuku 状态、内存判读（MemAvailable）、耗电估算标注与常驻工作通知。
- 修复：用量页 MutationObserver 自激重渲染导致页面不空闲；Office 文本剥标签单轮替换不收敛（CodeQL js/incomplete-multi-character-sanitization）；组件安装路径与 tesseract 语言包目录构造错误。

## 1.4.7 — versionCode 100

主题是把 #46/#55 合入的 4-Lane 功能集带到可安装源码与发布产物：命名子代理档案、权限 allow/ask/deny 规则引擎、webfetch 工具、附件条横向滚动、cccodroid 0.8.5 重复只读调用提醒与斜杠菜单收口。

- 新增命名子代理档案：支持 `~/.pi/agent/agents/*.md`、项目 `.pi/agents/*.md`、`.claude/agents/*.md`，档案可指定系统提示、工具白名单、`readonly` 与模型。
- 新增权限规则引擎：`permissions.json` 按工具/命令/路径/URL 配置 allow/ask/deny，保留凭据拦截、硬护栏、fail-closed 与子代理只读白名单。
- 新增内置 `webfetch`：仅 http/https，限制超时/大小，HTML 去脚本样式转可读文本，挂载到 TUI/RPC。
- 修复附件条在窄屏上竖排遮挡聊天区：改为单行横向滚动。
- 重复只读调用提醒对齐 cccodroid 0.8.5：第 4 次相同只读调用才提示；斜杠菜单点击外部空白关闭。

## 1.4.6 — versionCode 99

主题是**零信任治理工作流补齐**（治理引擎 / 标签协议 / Issue 清单闭环 / Doc Tavern 四角色对抗评审）与 **Fermix 编程语言渐进接入**（Stage-1 编译器 arm64-v8a 构建脚本与 pin、内置 Fermix Skill、JNI 试点 `libfmx_rules.so` 与黄金 ABI 门禁），以及底栏「用量」全屏 Tab 页、会话恢复性能与 token 统计实时刷新等真机修复。


- 新增平台无关本地治理工作流：`PI_GOVERNANCE_MODE=local|github|auto`、`.pi/board.md` 看板、lane 锁/git worktree 并发隔离、`agent_before_settle` 收工门禁与 `.pi/reviews/` 审计归档。
- 新增硬护栏：拦截高危破坏命令、治理/冻结文件越权修改与 github 模式无人值守 `gh pr merge`；保留原权限扩展的凭据拦截与 fail-closed 语义。
- 新增 GitHub 标签协议、Issue 清单自动闭环工作流与精简版 Doc Tavern 文档评审规范；新增 governance-engine / labels / sync-issue-checklist / verify-governance-unit 四组纯 Node 单测。
- 底栏「项目」标签换成「用量」，用量改成全屏 Tab 页（不再是底部弹层）；修了用量页打开后底栏被当成临时浮层 hide 掉、导致整个界面像卡死的问题——用量/收藏/项目都是底栏 tab 页，底栏必须常驻。设置页/项目页/收藏页关闭时底栏选中态同步回对话；切到终端/文件页时收起各 tab 页。`verify-webview-ui` 增加底栏四 tab 切换流程断言，`verify-ui-style` 底栏断言改为四枚标签。
- 会话恢复卡顿：`get_messages` 会把 toolResult 里 `read` 读到的截图 base64 原样带回（带十几张截图的会话 ~20MB），再经 Base64 → evaluateJavascript → 解码 JSON.parse 全压在主线程上。`PiService.postRpcLine` 在进 WebView 前清空 toolResult / `tool_execution_*` 里 image 块的 `data`（保留文字与 mimeType），界面侧 `toolResultText` 对图片块返回「[图片]」而不是把 base64 当文字渲染。实测该会话负载 19.7MB → 1.0MB。历史回放也按「同一轮连续工具共用一个折叠框」渲染（之前每恢复一次会话又碎成几十张「1 步」小卡片）。
- 设置页点「当前模型」打开模型面板时用 `closeSettings()`（底栏回对话）而不是 `closeSettings(true)`：之前从模型面板退出后底栏还亮着「设置」、页面却是对话。
- 右上角「今日 / 本次」token 统计改为实时：每条 assistant 回复 `message_end` 就请求一次 `get_session_stats`（之前只在整轮 `agent_settled` 才刷，多步任务几分钟不更新）。
- 新增单一事实来源 `ssot/manifest.json` 与 `docs/adr/0001-fermix-integration.md`：versionCode/versionName、应用身份与 SDK、Pi 运行时包名与通道、Fermix pin 收拢到一处，`verify-governance.mjs` 机械比对 build.gradle.kts / SECURITY.md / AGENTS.md / CHANGELOG.md / PiUpdater.kt。
- Fermix 阶段 1 工具链：`tools/build-fermix-android.mjs` 交叉编译 arm64-v8a（Android API 26+）的 Fermix Stage-1 编译器（纯 C23 种子、`-std=c23 -O2`、strip；按 NDK `aarch64-linux-android26-clang` → 宿主机 clang/gcc → `zig cc` 探测，工具链中性）；`tools/fermix-android-compat.h` 为 API<29 补 `timespec_get`；`THIRD-PARTY.md` 登记双协议（Apache-2.0 / MulanPSL-2.0）；`check-runtime-pack.py` 增加 `--require-fermix` 与 arm64 ELF 校验；新增 `verify-fermix` 门禁与负样本自测。
- 内置 Fermix Skill：`pi-app/src/main/assets/skills/fermix/SKILL.md`（frontmatter 合规），PiService 每次拉起 RPC 前把缺失的内置技能播种到 `~/.pi/agent/skills/<id>/SKILL.md`（已存在不覆盖）；内容区分零依赖子命令（`check`/`emit`/`export-h`/`bindgen-rust`/`emit-fmxi`）与需要 C 编译器的子命令（`build`/`run`/`test`），附 `--format=json` 诊断自修复循环与「禁止套用 Rust 语法（`let mut`）」提醒。`verify-fermix` 门禁增加 skill 与播种检查。
- Fermix JNI 试点模块（不碰冻结的 `pty.c`）：`pi-app/src/main/jni/fmx_rules.fmx` 用 Fermix 写纯计算路径规则（`fmx_path_within_root`，拒绝 `.`/`..`/空段/前缀陷阱），`fermix emit` 生成 `fmx_rules.c`、`fermix export-h --c-std=c99` 生成 `fmx_rules.h`；`fmx_rules_jni.c` 薄胶水 + `FmxRules.kt`（加载失败退回纯 Kotlin 同规则实现）编译为独立 `jniLibs/arm64-v8a/libfmx_rules.so`。新增 `tools/fmx_rules_contract_test.c`（ASan+UBSan 宿主契约测试，19 例）与 `tools/verify-fmx-abi.mjs` 黄金 ABI 头快照门禁（`tests/fmx_abi_golden/fmx_rules.h` 逐字节一致、arm64 ELF 符号齐全）；`AGENTS.md` §3.5 二进制例外与治理白名单登记 `libfmx_rules.so`，`ci.yml` 接入门禁与 JNI 语法检查。
- 契约级测试减熵纪律：`AGENTS.md` §5 明确测试按模块/能力契约边界组织、就地更新、禁止按修复/PR/Issue 叙事新增文件或追加回归用例；`verify-governance.mjs` 机械校验 `tools/*.test.mjs` 为小写 kebab-case 契约名、不带叙事词/编号、且必须有同名 `tools/<契约>.mjs`（3 条新负样本）。
- Doc Tavern 升级为四角色对抗评审套件：`docs/governance/doc-tavern/` 新增 `RUBRIC.md`（量化放行标准）、`SOP.md`（流程与归档）与 `personas/` 四份角色档案（Android 权限与路径安全红队、本地运行时 / ABI 专家、真实手机用户审稿人、CI / 测试减熵评审员），重写 README 与 `review-template.md`；新增 `tools/verify-doc-tavern.mjs` 门禁（9 条负样本自测）接入 CI 与治理/防篡改清单。

## 1.4.5 — versionCode 98

主题是**Pi 运行时可以脱离 APK 单独更新**、**补上 ask_user 提问工具**，以及此前一轮
的静态检查与界面缺陷修复。1.4.4 建了三道前端门禁，但它们只检查
「页面能不能跑起来」；类型错误、未定义变量、死代码仍然没人管。这一版补上这两类，
并修了设置页、收藏页、项目页里肉眼可见的问题。

### 修复：风格切换点不了、强调色行断行、设置页压底栏、原生底栏不跟风格

真机装上一版后发现四个问题：

- **切换按钮被藏了**：`#uiStyleRow .mi-pill:not(.on) { display: none }`
  把未选中的那颗也藏了，宽度 0，用户根本点不到 Material —— 「切换不了」。
  改成两颗都可见可点（小分段控件），选中态有底色。
- **强调色行断行**：app.css 里 `.mi-row.accent-row .mi-row-main { flex: 1 1 100% }`
  是图标隐藏时代的写法，Miuix 把图标显示出来后它把图标挤成单独一行。
  把 main 的基准改回「图标之后剩下的宽度」。
- **设置页底部被底栏盖住**：我们覆盖 `.mi-scroll` 的 padding-bottom 时把
  native-shell 原本的 128px 改成了 28px。改回 128px。
- **原生底栏不跟风格**：真机底栏是 Compose 的 NativeDock，不是 HTML 的
  `#dock`（`body.native-shell #dock { display:none }`）。`bridge.setUiStyle`
  在 Java 侧不存在，调用被 try/catch 吞了。补上 WebBridge.setUiStyle →
  NativeDock.Handle.setUiStyle：Miuix 悬浮胶囊底栏，Material 全宽导航条。

`verify-ui-style` 补一条「按钮必须可见可点」断言（量真实矩形，宽高任一为 0
就报错），并增加对应负例。自测 20 → 22 项。

### 新增：工作纪律扩展（把 Claude Code 的壳层约束搬过来）

「Pi 比 Claude Code 傻」里模型之外能补的部分，做在壳上（不换模型）：

- **内置 grep / find / ls 工具已启用**：Pi 默认只有 read/bash/edit/write，现在
  PiService 加 `--tools +grep,+find,+ls`（子代理也用同样的 flag）。搜内容/找文件/
  列目录走专用工具，不用在 bash 里手拼命令——弱模型最容易拼错引号与选项的地方。
- **新扩展 `pi-discipline.js`**：
  - 每次开跑在系统提示词后面追加【工作纪律】（先读后改、用专用工具、改完验证、
    多步先 todo、有歧义用 ask_user、报错如实、回复要短）+ 当前状态（待办清单 +
    本会话改过的文件）。
  - `edit` 前必须用 `read` 读过该文件（按解析后的绝对路径记在本进程里），没读过
    就拦下并告诉模型先 read；`write` 新建的文件视为已读。
  - 同一工具 + 同一参数（键序无关）连续第 3 次调用，或工具报错时，在工具结果末尾
    追加提示：不要重复调用 / 先读报错再改。
- `verify-workflow-unit` 增加 5 个用例（19 例），`verify-pi-runtime` 检查新扩展的
  挂载点与 `--tools` 参数；README / CI 的语法清单同步。

### 新增：Miuix / Material 双风格可切换

按 [KernelSU Style UI Kit](https://github.com/chenaizhang/KernelSU-Style-UI-Kit)
展示的两套设计语言，在 Pi Desktop 里实现了一套**自己的**风格切换（那个仓库是
GPLv3，所以只读它的设计说明，不照搬源码，避免许可证传染）：

- **Miuix**（HyperOS 风）：整页 36px 大字标题、无返回箭头、白色独立圆角卡片
  （22px）、彩色图标块、76px 高设置行、克制的 180ms 动效。
- **Material**（M3 Expressive 风）：20px 小标题 + 返回箭头、浅灰分组底上的
  直角整块列表、无图标、72px 高设置行、明确的阴影、240ms 带回弹的动效。
- 两套风格的底栏都按参考图改成**两枚胶囊**（主页 / 设置），Miuix 淡灰选中、
  Material 淡紫选中。隐藏中间 tab 后 blob 的位置改按可见按钮等分计算，
  否则 `offsetLeft=0` 会把选中块算到屏幕最左边。

两套风格共用一套语义 token（圆角 / 表面 / 描边 / 阴影 / 动效），组件样式只读
token；全部放在独立的 `ui-style.css`，最后加载并且选择器带 `body.ui-*` 前缀 ——
app.css 有 767 个 `!important`，不同层级反复覆盖，第一版就是没压住 `.lg-glass`
的 `background` 简写，深色下顶栏一直白条。

切换入口在「设置 → 外观 → 界面风格」，选择写进 `pi.uiStyle`，启动脚本在首帧前
恢复；同时通知原生侧（`setUiStyle`），让底栏也跟着变。设置页的 Vue 版本里也
注入了同样的开关。

新门禁 `verify-ui-style`：headless chromium 在「两套风格 × 浅色/深色」四组下读
十几个组件的计算样式，断言两套风格必须真的不一样、深色不能是白底。自测 16 项。
开发时它抓出过一个典型假绿：`color-mix()` 写进 `background-color` 会算成纯白。

### 修复：提问卡片选项一多就滑不动

截图里六七个选项时，卡片上下两头都被裁掉，手指怎么滑都没反应。用 headless
chromium 派发真实触摸事件复现，量出是**两个独立的错叠在一起**：

- **上限用 100vh 算**：`.ask-card` 是 `max-height: calc(100vh - 200px)`。安卓上
  `adjustResize` 不缩窗口，`100vh` 恒等于布局高度（914），减 200 还是 714，
  而聊天区可见高度只有约 510 —— 卡片比可见区还高，题干和「提交回答」总有一头
  在屏幕外。改成 `--chat-view-h`（由 `syncChatPadding()` 按 `chatScroll.clientHeight`
  实时写入），卡片最多 `494px`，永远放得下。
- **`overscroll-behavior: contain` 把滑动整条吃掉**：卡片比可见区高、但内容不够滚
  时（`scrollHeight == clientHeight`），浏览器把这次滑动判给卡片，卡片滚不动，
  `contain` 又切断滚动链，外层聊天区收不到 —— 手指完全没反应。改成 `auto`，
  滚动链照常传给聊天区。

实测对照（393×600 视口、6 个选项）：

| | 卡片高度 | 可见区 | 上滑后 chatScroll |
|---|---|---|---|
| 修复前 | 467（顶部 -153，被裁） | 510 | `0 → 0`（不动） |
| 修复后 | 494（上限内） | 510 | `0 → 374`（题干可见） |

门禁加了两条断言 + 两条负例：卡片 `max-height` 不许用 `vh` 单位、卡片高度不许
超过聊天区可见高度、`overscroll-behavior` 不许是 `contain`。自测从 18 项涨到 22 项。

### 修复：状态行与工作记录都压回一行

两处都在偷偷占两行高度，把输入框和消息区往上顶：

- **工作记录标题栏**：`.tg-main` 原来是 `flex-direction: column`，「工作记录」占一行、
  「向你提问 · 请选择一个选项」占另一行。改成 row，标题固定宽度、当前动作吃剩余宽度
  并省略 —— 截断的是细节，不是分组名。中间补一个 `·` 分隔点，不然读起来像一句话。
  实测：标题与当前动作顶边从差一整行（19px）变成差 1px。
- **输入框状态行**：`#statusText` 之前是 `white-space: normal` + `-webkit-line-clamp: 2`，
  「12s · 等待模型响应」直接折成两行，chip 被挤到第二行。现在固定 `nowrap + ellipsis`，
  文案一律压到 5 个字以内（`等模型` / `干活中` / `压缩中` / `连接中` / `排队 2` …），
  秒数拆到独立的 `#statusTimer`，省略时先舍文字、保住秒数。
- 原生 boot 的长句子（「本地运行时已就绪，正在启动 Pi…」）经 `shortStatus()` 收敛成
  「启动 Pi」这类短标签；完整句子仍照原样进聊天区的 boot 通知，信息没丢。

门禁加了两条**真排版**断言（`verify-webview-ui` 用 headless chromium 量高度）：
状态行塞进远超宽度的文案后行高不许变、工作记录标题与副标题顶边差不超过 6px。
两条都配了负例，改回 column / 折行都会变红。

### 修复：键盘位置根治（Shizuku 可用后真机取证）

上一轮虽然写了测试，但还是在模拟环境里量。这次 Shizuku 恢复可用，直接装上
诊断版 APK、用 `priv input` 模拟点击、从 logcat 读 `console.log` 打出的真实数值：

```
kbd|bottom|ime|vvGap|resizeGap|innerH|vvH|vvOffsetTop|composerBottom
1|360.57|354.57|0|0|914|914|0|554
1|308|354.57|354.29|0|914|560|0|606
1|360.57|354.57|16.57|0|914|560|338|554   ← 起飞
```

一处一处挖出三个真根因：

- **cap 用 vv.height 算**：键盘弹起后 `vv.height` 缩到 560（914 的 61%），
  `round(560×0.55)=308`，把本该 360 的 bottom 截成 308 → composer 沉进键盘 46px。
  改成按布局高度 `innerHeight − 140` 封顶。
- **vvGap 阈值卡 120**：ask_user 卡片里的输入框获得焦点时，浏览器把可视区往下滚
  （`vvOffsetTop` 从 5 涨到 338），`vvGap` 随之从 354 掉到 16.57 → 旧代码
  `if (vvGap > 120)` 判 false → 掉进 ime 分支 → bottom=360 → 飞。改成 `vvGap > 1` 就用。
- **vvGap 被 clamp 成 0 但 offsetTop 还很大**：键盘关闭过渡时出现
  `vvGap=0、vvOffsetTop=355` → 又掉进 ime 分支。`offsetTop > 0` 也算「vv 在报告」。

还顺手修了 `layoutBase` 只增不减（过渡态会把写小，之后 resizeGap 永远 0）。

真机验证（同一台设备、同一个 ask_user 卡片）：`vvOffsetTop` 20→337 的整个过程中
`bottom` 跟着 `vvGap` 从 340 掉到 23.7、composer 底边 574→891 始终贴可视区底部。

### 修复：键盘位置这个 bug 改为「先测再修」

这个 bug 修了四轮，每轮我都是读代码 + 推理，从没在真实浏览器里把布局跑一遍，
于是每次都只修好其中一种情形。这一轮先写测试再改代码：

- 把 composer 的 bottom 算法抽成纯函数 `composerBottomFor(m)`，覆盖四种情形：
  窗口没缩+vv 报了 / 窗口缩了 / 窗口没缩+vv 没报 / 键盘收起。
- 新建 `tools/verify-keyboard-pos.mjs`：纯函数断言 + 真实 Chromium 里模拟
  `--ime-b` 跑页面，量 composer 的实际 `getBoundingClientRect()`，断言它
  必须落在键盘顶边之上、且不高于可视高度的 35%。
- 实测数值：`A_noResize_ime: composer.bottom=367 kbdTop=373`；
  `D_closed: composer.bottom=647 kbdTop=733` —— 都在正确位置。
- 新建 `verify-keyboard-pos.test.mjs`（11 项）：把公式改回老写法
  `ime - resizeGap` 必须红、公式没被用上必须红、上限去掉必须红。

### 修复：键盘弹起时 composer 沉到键盘底下（第四轮）

这轮终于量清楚了，两个独立问题：

- **composer 沉底**：`keyboardMetrics` 里写的是 `bottom = ime - resizeGap`，前提是
  「adjustResize 会把窗口缩掉」。实测本机 WebView 的 `innerHeight` 在键盘弹起后
  **一直是 733**（完全没缩），`resizeGap` 就是 0，于是走「保守贴底」分支
  `bottom = 6` —— composer 被键盘整个盖住。改成窗口没缩时 `bottom = ime + 6`，
  并加一条上限（不超过可视高度的 55%），任何情况下 composer 都不会飞到屏幕中间。
- **卡片顶部被裁**：`scrollAskInputIntoView` 里还留着一条「卡片放得下就滚聊天区」
  的分支，它把聊天区滚了 36px，卡片顶部被裁掉 12px。卡片现在自己能滚，
  这条分支永远不该触发 —— 删掉，滚动函数只允许碰 `card.scrollTop`。

探针实测（模拟 ime=360、窗口不缩）：composer 底边 367 ≤ 键盘顶 373；
卡片顶 113 > 聊天区顶 90；`chatScrollTop: 0`（聊天区没被滚）；状态行不截断。

### 新增：待办清单与计划模式（照 Claude Code 工作流搬的）

读 `ultraworkers/claw-code`（第三方 Rust 实现，MIT）的 `rust/crates/tools/src/lib.rs`
时发现 Pi 缺了 Claude Code 工作流的两块骨架，补上：

- **`todo_write`**（`pi-todo.js`）：语义逐条对齐 claw-code 的 `TodoWrite` ——
  每次提交**完整**清单（不是增量）、全部完成时清空持久化文件、状态只有三种。
  还搬了它的 `verification_nudge_needed`：全部完成、条目 ≥3、却没有一条写的是
  验证时，在结果里加一句提醒。这条治的是「模型干完就宣布胜利、从没跑过测试」。
- **`enter_plan_mode` / `exit_plan_mode`**（`pi-plan.js`）：进入后工具集换成只读
  （read/ls/find/grep/ask_user/todo_write），模型只能看不能改；方案写好调
  `exit_plan_mode` 让人批准，批准后按**进入前的工具集**恢复（不是恢复成全部 ——
  用户可能在进入前就关过某些能力）。

两条都挂在 TUI 和 RPC 两条拉起路径上，新增 `tools/verify-workflow-unit.mjs`（14 例）。

### 修复：卡片起飞、计时归零、状态行省略

- **点输入框卡片起飞（第三轮）**：前两轮改的是滚动函数，这次改结构 —— 卡片
  `max-height + overflow-y: auto` **自己滚**，整张卡片固定在可见区内；滚动目标
  从聊天区改成卡片内部。探针实测：卡片 172px 高、内部内容 1141px、输入框在卡片内可见。
- **秒数重进归零**：计时起点从局部变量 `waitT0` 改存 `slots[n].turnStartedAt`，
  切会话/退后台都在；`piOnResume` 回来立刻按它重算一次（后台时定时器被系统挂起，
  不重算会停在旧数字）。
- **「正在向你提问」被省略**：状态行原来把参数摘要也拼进工具名
  （`向用户提问 · 超时测试：这一轮我不给任何选项…`），窄屏上连「提问」都显示不完。
  改成状态行只放短标签，摘要存 `currentToolDetail` 给工具卡片用；
  `#statusText` 从 `nowrap + ellipsis` 改成允许换行 + 最多两行。

### 新增：Pi 运行时独立更新（不再随 APK 走）

此前 Pi 本体（`@earendil-works/pi-coding-agent`）躺在 `usr.zip` 里，上游发一版就得重打
137 MB 的运行时包再发一个 APK。现在「更新」面板里单独一行管它：

- **检查**：只读 npm 的 `dist-tags`（几十字节），和本机版本比较，不请求整份 packument。
- **安装**：用运行时自带的 node + npm 装到 `files/usr-update/stage`，再整目录换上去。
  三个关键参数：`--install-strategy=nested`（默认 hoist 会把依赖摊到顶层，目录就没法
  整体替换）、`--ignore-scripts`（安装脚本是任意代码执行，而我们只需要 dist）、
  `--prefix`（先落暂存目录，不直接写运行时）。
- **安全边界**：版本号先过白名单正则再拼进命令（它来自网络）；装完校验 `package.json`
  版本与 `dist/bundle/cli.js` 存在，通过后才 rename；rename 失败把备份 rename 回去。
  旧版本保留为 `pi-coding-agent.prev`，「回退」按钮可以在两次更新之间来回切。
- **生效**：安装前先停掉所有 Pi 会话（否则正在跑的 node 会读到半换掉的目录），装完
  自动重启 RPC。安装期间同一时刻只允许一个任务（`piRuntimeBusy`）。
- 实测：本机用这套流程装 1.10.0 用时 14–20 秒，183 个包，`pi --version` 正常。

### 修复：更新面板说明全空、按钮错位、没有下载进度、轮盘错位

全量巡检（把每个面板都渲染出来逐项量）发现的四个问题，前三个是同一个根因：

- **版本号 / 下载位置 / 关于更新全是空行**：`app.css` 里一条
  `.mi-row-main small { display: none }` 把全局说明文字藏了。设置页靠
  `.settings-page .mi-row-main small { display: block !important }` 单独救回来，
  更新面板不在那个容器里，于是整片说明消失。改成不藏 —— 这类「按容器打补丁」
  的写法，下一个面板一定会再踩。
- **两排按钮不对齐**：`#updRuntimeRow` 用 `flex-start`，下面那排用 `flex-end`。
  统一成 `flex-end`，并给面板内所有 `.mi-pill` 统一 `min-height`。
- **没有下载进度**：原来只有一句静态文字。`PiUpdater` 新增 `onPercent`，
  把 npm 的 `http fetch` 行数换算成百分比（实测 183 个包）；前端加了进度条，
  还没拿到百分比时走循环动画。
- **轮盘错位**：`accent-wheel.js` 的 `ensureFields` 用 `document.querySelector('.ms-picker')`
  找容器，而设置页里也有一个同名容器，于是 HEX 输入框和透明度滑条被插进了
  设置页的轮盘，弹层这边只剩一个孤零零的色相环。改成限定在 `#accentWheelSheet` 内查找。
- **「更新 Pi」按钮一直藏着**：只有查到新版本才显示，用户看到一排只剩
  「检查 Pi 新版本」，不知道这里能更新。改成常驻，没查到新版本时置灰。

`verify-pi-runtime` 自测 61 → 76 项，新增 5 条负例（全局藏 small、按钮错位、
没有进度、按钮常隐藏、轮盘容器被抢）。

### 修复：提问卡片再次被顶飞、chip 被压成「思…」

上一轮的滚动修复没修干净，实机上又飞了一次。这次找到了第二个来源：

- **键盘一弹就无条件 `scrollBottom(true)`**：卡片刚把自己摆好，这一下又把它拉回底部，
  题干和选项全被顶出屏幕，只剩按钮。现在 `activeElement` 在卡片里时跳过这一滚。
- **可见区只盯输入框**：只保证输入框可见，题干和选项照样会被顶飞。改成按整张卡片判断 ——
  卡片放得下就整张摆进来，放不下才退回「保证输入框可见」。
- **可见下界没扣 composer**：composer 是 `position: absolute` + `z-index`，浮在内容之上，
  不扣它就会压住卡片的按钮。

状态行同时修了两处：

- **chip 文案太长**：「思考强度: 最大」「工具确认 开」在窄屏上把状态文字挤成
  「等待模型响…」。chip 改成短值「思考 最大」「确认 开」，完整含义进 `title`。
- **chip 允许收缩**：`flex: 0 1 auto` 会把它压成「思…」，改成 `flex: 0 0 auto`。
- **`accessChip` 从文案反推状态**：`txt.indexOf('开')` 这种写法文案一改就点反，
  改成直接读 `getApproveTools()` / `getPermissionDeny()`。

`verify-pi-runtime` 自测从 43 项扩到 61 项，新增 6 条负例（键盘抢滚动、可见区忽略
composer、状态文字下限太小、chip 允许收缩、chip 长文案、accessChip 解析文案）。

### 修复：多选、回答后不回到底、状态行被截断

- **多选用不了**：前端多选逻辑本来就通（实测点两项都保持选中），问题是模型不知道有这个能力 ——
  它在回复里明说「❌ 不支持，schema 只有单选」。工具描述和 `promptGuidelines` 里把
  「`multiple: true` 支持多选」写成大写强调，并加了一条「不要告诉用户不支持多选」。
  同时兼容模型偶尔写的 `multiSelect` / `multi` 别名。
- **多选看不出来**：标题旁除了「可多选」角标，再加实时计数「已选 N 项」。
- **回答完不往下跳**：`settleAskCard` 收尾时按钮行消失、「已回答」一行出现，高度变了却没滚。
  现在收尾后滚两次（30ms / 260ms），把后续回答带进视野。
- **「等待模型响…」被省略**：秒数原来在尾巴上，状态行一挤最先被切掉。改成 `12s · 等待模型响应`
  放前面；`#statusText` 的最小宽度从 5em 提到 8.5em。
- **取消和超时分不清**：模型原来只收到一句「取消了或超时」。现在按等待时长区分，
  并在 `details` 里带上 `{ noAnswer, timedOut, waitedMs }`。

`verify-ask-unit` 扩到 16 例（含多选别名、多选答案全量回传、描述必须写明多选），
`verify-pi-runtime` 加了多选分叉与「回答后滚到底」的断言。

### 修复：键盘弹起时提问卡片被压住

`ask_user` 卡片首次上线后，实机上键盘一弹就有三处问题，都不报错：

- **卡片的按钮被输入框压住**：键盘打开时 `#chatScroll` 的下留白写死 130px，比浮在上面的
  composer 实际高度还小。改成跟着 `--chat-pad`（composer 高度 + 键盘偏移实时算出来）走。
- **输入框跑到屏幕外**：聚焦后没有把输入框滚进可见区。新增 `scrollAskInputIntoView()`，
  等两帧（IME inset 落定后）再按「可视高度减键盘高度」重算位置，最多重试三次。
- **跳转按钮压住「不回答」**：键盘打开时 `#jumpBottom` 正好落在卡片按钮那一行，
  改成上移并缩小。
- 顺带修了状态行显示原始工具名（`正在ask_u…`），改成中文标签「向用户提问」；
  提问的问句也会出现在状态行摘要里。

四条都加进了 `verify-pi-runtime` 的断言与负例自测（共 43 项）。

### 新增：ask_user 工具（AI 可以反过来问你）

模型遇到需求歧义或参数拿不准时，以前只能自己猜一个。`pi-ask.js` 注册了 `ask_user`，
提问渲染成**对话流里的一张卡片**，不是底部弹窗：单选圆点、多选方框、每项一行说明、
每题一个自由输入框，底下「提交回答 / 不回答」。一次可以问最多四道题。

怎么把结构化问题送到页面：RPC 的 `select` 只能回传一个字符串，装不下「多选」和
「说明」。所以走 `ctx.ui.input`，把整份问题 JSON 放进 title、前面带 `PI_ASK_V1:`
前缀；前端认出来就渲染富卡片，提交时把答案写成 JSON 回填。没有这个前端（终端里
跑的 Pi）就退化成一行纯文本，用户照常能答。

四条边界：子代理里不注册（没有对话通道，只会挂到超时）；用户取消/超时/提交空答案
要明确告诉模型「没回答」，不能当成同意；空问题直接报错不弹面板；UI 抛异常要变成
工具错误而不是打断整轮。权限扩展把 `ask_user` 加进免确认白名单——它本身就是一次
交互，再套一层确认只会让用户连点两次。

### 新增：两道门禁（总数 11 → 13，自测 11 → 13）

- **`tools/verify-pi-runtime.mjs`**（10 项自测）：Pi 运行时更新横跨页面按钮、app.js、
  WebBridge、PiUpdater.kt 四处，任何一处漏掉的表现都是「点了没反应」——不崩溃、不报错。
  门禁逐环机械点名，并断言安装策略与「先校验再 rename」的顺序。
- **`tools/verify-ask-unit.mjs`**（5 项自测）：ask_user 的九条行为用例。

写这两份自测时抓出三处**假绿**（门禁以为自己检查了、其实没有）：按钮接线正则用
`[\s\S]` 跨行，拆掉一颗按钮仍会命中下一颗的 `addEventListener`；`--install-strategy`
的断言匹配到 KDoc 注释里的裸字符串；rename 顺序断言写死了变量名 `target`，改名就绕过。
都已修正——这也是「门禁必须有自测」的理由。

## 1.4.5 — versionCode 98

主题是**补上缺失的静态检查**与**修一批界面缺陷**。1.4.4 建了三道前端门禁，但它们只检查
「页面能不能跑起来」；类型错误、未定义变量、死代码仍然没人管。这一版补上这两类，
并修了设置页、收藏页、项目页里肉眼可见的问题。

### 新增：Lint 门禁（ESLint 四条基础规则 + tsc --checkJs）

- **ESLint**：只开 `no-undef`、`no-unused-vars`、`eqeqeq` 三条阻断规则，`no-var` 记
  warning。app.js 有一万多行、零 lint 历史，一次开全量 recommended 会刷出几千条告警，
  团队只会选择无视；这四条是「几乎一定是 bug」的。
- **tsc --checkJs**：`tools/ts/tsconfig.checkjs.json` 对浏览器侧 JS 做类型推断检查，
  配合 1.4.4 的 `bridge.d.ts` 与新增的 `assets-globals.d.ts`（声明 `window.pi*` 回调、
  DOM 元素上挂的自定义字段、第三方库全局）。刻意排除三类文件：`pi-memory` /
  `pi-subagent` / `pi-permission`（Pi 的 Node 扩展，用 `node:fs`/`process`）、
  `miuix-settings`（Vue 打包产物）、xterm/marked/purify（vendored 第三方库）。
- 新增 `tools/verify-lint.mjs` 门禁与 8 项自测（含 no-undef / no-unused-vars / checkJs
  三个负例，证明会红）。门禁总数 8 → 9，自测 8 → 9。

### 修复：lint 查出的真问题

`tsc --checkJs` 首次运行报 560 个错误，逐类收口后清零。其中真实缺陷：
- `app.js` 里 `el.playsInline = true` 对 `audio` 元素也执行——该属性只在 `video` 上存在。
- `parseFloat(pct)` 收到 number 时行为不确定，改为 `parseFloat(String(pct))`。
- `textContent` 被赋 `string | number`，统一显式 `String(...)`。
- `assets-globals.d.ts` 暴露的两处签名不一致（`piCloseGlassEditor` 返回 void 却被当布尔用、
  `piSetContext` 实际接受两个参数）。
- ESLint 查出 19 处死代码：8 个从未被调用的函数（`createSlot`、`nearBottom`、
  `openToolResult`、`rpcRaw`、`lgMakeCanvas`、`closeMcpAll`、`keyboardOpen`、
  `composerCovered`、`watchComposerRect`、`defaultModelId`、`fireContextCompaction`）、
  若干赋值后从不读取的变量，以及 tools 脚本里 4 个未使用的 import。

### 修复：等待模型响应时看不清在干什么

状态行原来只说「等待模型响应…」，且被同一行的三个 chip 挤成「等待模型响…」。
现在显示已等待秒数，超过 10 秒提示可以点停止；状态行允许 chip 换行，状态文字有保底宽度。
思考卡片的折叠标题在思考进行中会显示当前阶段而不是干巴巴的「思考」。

### 修复：收藏页与项目页的底栏消失

`nativeModalOpen()` 把 `bookmarkSheet` 和 `projectSheet` 列进了「有浮层就隐藏底栏」的
名单，但 `showSheetLayer()` 里又特意放行了它们——两处逻辑矛盾，结果点进收藏或项目页
底栏就被隐藏，回不到别的 tab。把这两个 id 从 modal 名单里移除，与 `showSheetLayer`
的判断保持一致。

### 修复：设置页强调色一行文字被压成竖排

「强调色」这一行塞了 6 个色点 + 轮盘按钮，窄屏上把左侧标题挤成竖排单字。改成上下两段：
标题与说明占第一段，色点和轮盘占第二段并左对齐，色点不再压住任何文字。

### 修复：图片与 SVG 预览打不开

- **SVG 走不到图片分支**：`openPreview` 里刻意排除了 `.svg`，让它落到文本预览，于是
  看不到图。现在 SVG 和 PNG/JPG 一样按图片渲染，想看源码仍可点「编辑」。
- **`imageThumb` 解不了 SVG**：它用 `BitmapFactory`，对 SVG 必然返回 null。图片预览
  的兜底顺序改为「媒体服务 → `readFile` 的原始 base64 → 缩略图」，SVG 优先走 base64。
- **PNG 显示破图**：`mediaServer` 没起来时 `mediaUrl` 返回空串，而原来的兜底只有
  `imageThumb` 一条路。现在加了 `readFile` 的 base64 兜底，并在全部失败时给出
  「这张图打不开」的可读提示，而不是一个坏图标。

### 修复：被打断后留下的空气泡与遮挡的提示

- 停止生成后，如果这一轮一个字都没吐出来，聊天区会留下一个空气泡和一排
  「复制/朗读/重试/收藏」按钮。现在两处都清理：`abort()` 立刻撤掉空卡片，
  `finishAssistant()` 收尾时再查一遍；`addMsgActions()` 也不再给空卡片挂按钮。
- 「已请求停止」的 toast 会盖住消息操作按钮，而且状态行本来就会显示「已停止」。
  去掉这个 toast，同时把 toast 的默认位置上移 54px 避开操作栏。

### 修复：思考强度与工具确认一上一下

上一版把状态行拆成两行网格，结果思考强度在第 1 行、工具确认掉到第 2 行，看着像两个
孤立的按钮。改回单行 flex：状态文字占剩余宽度并可省略，三个 chip 紧挨着排在它后面，
不再 `margin-left: auto` 把工具确认推到最右。真放不下时整行横向滚动，不折行。
让 chip 折行的直接原因是 `#composer #statusLine` 里的 `flex-wrap: wrap`（上一版加的，
优先级高于 `#statusLine`），一并改回 `nowrap`。

### 改进：状态行改为两行网格布局

原来五个控件挤一行，状态文字被压成「等待模型响…」，思考强度还被挤到中间。现在：
第一行「状态文字 …… 思考强度（右对齐）」，第二行右侧放工具确认与插入/排队。
等待时不再只说「等待模型响应」——模型正在跑工具就报工具名（「正在运行命令 · 12 秒」），
并且去掉了「可以点停止」这句提示。

---

## 1.4.4 — versionCode 97

主题是**重构与前端保护网**。这一版不新增功能，行为与 1.4.3 一致；改动集中在
「让后续改动更安全」：补三道前端门禁、把原生实现搬出巨型类、前端 RPC 接入 TS 协议层。

### 新增：三道前端门禁（WebView UI / CSS 快照 / TS 协议层）

- **WebView UI 行为门禁**：headless chromium 跑真页面，从 `WebBridge` 的
  `@JavascriptInterface` 自动生成假 bridge（140 方法），断言无未捕获错误、无脚本被
  CORS 挡、6 个必需元素与 7 个 Java 回调齐全。刻意不开 `--allow-file-access-from-files`
  ——Android WebView 默认不允许，开了会让 ES module 在测试里通过、真机上炸。
- **CSS 计算样式快照**：采样 `html`/`body`/`#dock` 等元素的 `getComputedStyle`，
  dark/light 双主题与基线比对，`:root` 与 `body.dark` 任一处改动都会红。
- **TS 协议层门禁**：bundle 必须是 IIFE、无 `eval`/`new Function`/`import`/`export`，
  挂载 `window.piProtocol`；并静态断言 app.js 的 RPC 编解码必须走协议层。
- 每道门禁都有配套自测，用负例证明「会红」。门禁总数 6 → 8，自测 6 → 8。

### 修复：三个被门禁查出的前端缺陷

`copyText` 未定义（改为 `bridge.shareText` → `bridge.copyText` 三级兜底）、
`openPreview()` 里 `var note` 重复声明、slash 提示词模板与技能项缺 `run` 字段。

### 重构：桥接契约与实现抽成顶层 WebBridge

`MainActivity` 里的 `Bridge` 内部类有 4419 行、140 个 `@JavascriptInterface`。先抽出
顶层 `WebBridge.java` 作为契约单一来源，再把 140 个方法的**实现**整体搬过去：
`WebBridge` 持有 `private final MainActivity host`，注册点改为 `new WebBridge(this)`。
宿主字段/方法加 `host.` 限定，`MainActivity.this` 改 `host`；被用到的 41 处宿主
`private` 成员改包可见，public API 面不变。`bridge.d.ts` 重新生成逐字节一致，
JS 可见契约零漂移；迁移前后规范化 diff 仅剩 `MainActivity.this` → `host` 等等价变换。

### 迁移：六个 Android 类改为 Kotlin

`BootReceiver`、`ScheduleReceiver`、`OAuthActivity`、`MediaServer`、`PiCli`、
`RuntimeInstaller` 迁到 Kotlin；类名、AndroidManifest 组件名与 Java 侧静态调用点
（`MediaServer.mimeOf()`、`ScheduleReceiver.rescheduleAll()`）原样保留，混编编译通过。

### 新增：TS 协议层

`tools/ts/` 下按 Pi RPC 正典定义内容块、Usage、消息、会话事件与命令类型，配
`rpc-client.ts`（请求关联 + 事件分发）、`message-reducer.ts`（流式归约）；
esbuild 打成单文件 IIFE `pi-protocol.js`，兼容 `file://` 与现有 CSP。app.js 的命令
编码与记录解码统一走 `encodeCommand`/`decodeRecord`，删除裸 `JSON.stringify`/`parse`
兜底；`bridge.d.ts` 由 `gen-bridge-dts.mjs` 从 `WebBridge.java` 自动生成。单测 22 项。

---

## 1.4.3 — versionCode 96

主题是**补治理架构**。1.4.2 之前仓库只有「单仓静态门禁」：能检查代码写得对不对，
但拦不住有人顺手把门禁改松、拦不住 PR 正文写成空壳、也从来不在云端编译 Java。
这一版把这几层补上。

### 新增：防篡改门禁与核心冻结（Anti-Tamper / Core Freeze）

此前 `tools/verify-governance.mjs` 与被测代码同树，任何 PR 都能改掉门禁本身，
AGENTS.md 里虽然写明这条红线，但**没有任何机器校验**，只靠分支保护兜底。

- 新增 `tools/check-anti-tamper.mjs`，把受保护文件分成两组按 SHA-256 冻结：
  - `gate` 组（标签 `allow-gate-edit`）：治理脚本、五个工作流、`CODEOWNERS`、
    `AGENTS.md`、`SECURITY.md`、权限扩展的两份副本。
  - `core` 组（标签 `allow-core-edit`）：`PiService.java`、`RuntimeInstaller.java`、
    `pty.c`、`pi-subagent.js`、`pi-memory.js`。
- 两道校验：**哈希比对** + **相对 base 的 git diff**。只用哈希是不够的——
  同时改文件和清单就能自洽；所以只要在 PR 上下文里，就直接问 git「这个 PR 动了哪些文件」，
  受保护路径出现在 diff 里就必须有对应标签，与清单内容无关。清单自身被改同样需要标签。
- 标签不串用：`allow-gate-edit` 不能放行 core 组，反之亦然。
- 本地无 PR 上下文时视为未授权（如实报出，不静默放行）。
- `--write` 重写冻结清单在 PR 上下文里必须已带标签，防止随手改基线。

### 新增：PR 治理闭环

仓库此前没有任何 PR 治理工作流，也没有 PR / Issue 模板，结果是 PR #7–#10 四个版本
全堆在外面没合并。新增 `.github/workflows/pr-governance.yml` 与
`tools/verify-pr-governance.mjs`，六项检查：

1. **Conventional Title** —— 标题决定 Release 分类；只写版本号也拦（会生成一堆 "1.1.x"）。
2. **正文防摆设** —— 剔除模板占位符（`- [ ]`、`_No response_`、`TBD`、`N/A`）后
   真内容不足 60 字符即失败。
3. **爆炸半径** —— 单 PR 超 120 文件或 12000 行要求拆分；`large-pr-approved` 可豁免。
4. **门禁新鲜度** —— 分支落后 base 超 25 个提交时，旧门禁跑绿没有意义；`stale-base-ok` 可豁免。
5. **凭据 / 外发守卫** —— 正文里出现 OpenAI / Anthropic / GitHub / AWS / Slack / JWT / 私钥
   形状的串直接拦；指向 pastebin、gist、transfer.sh 等外部粘贴站也拦（内容外发且不可审计）。
6. **版本一致性** —— 改了 `versionCode` 就必须同步 `SECURITY.md`、`AGENTS.md` 与
   `CHANGELOG.md` 段落。

标题、正文、凭据三项**不可豁免**。

### 新增：门禁自测（5 份）

此前治理脚本本身零测试覆盖。现在每个门禁都配一份 `.test.mjs`，做法是在临时目录里
搭假仓库、真的改文件、真的跑脚本，确认它会红：

- `tools/check-anti-tamper.test.mjs` —— 18 项：清单缺失、改 gate/core 文件、标签串用、
  删受保护文件、**删清单条目绕过**、清单整体被删、无标签时拒绝 `--write`。
- `tools/verify-pr-governance.test.mjs` —— 14 项：好 PR 通过、坏标题、只有版本号的标题、
  空正文、占位符正文、三类真凭据、粘贴站、**占位符假 key 不误报**、版本漂移与同步、
  半径超限与豁免、无 PR 上下文。
- `tools/verify-governance.test.mjs` —— 16 项：缺文档、版本漂移、CHANGELOG 缺段落、
  权限扩展副本不一致、缺 `permissions` / `timeout`、`pull_request_target`、未锁 SHA、
  缺 `persist-credentials: false`、写死 Pi 版本、调不存在的 bridge 方法、
  只挂一次 `--extension`、权限扩展受 `extensions` 开关控制、跟踪 `.apk`、跟踪 `.pyc`。
- `tools/verify-permission-unit.test.mjs` —— 4 项：真实仓库 12/12、用例数与注释编号一致、
  注入「全部放行」的假扩展后门禁必须红。
- `tools/verify-subagent-unit.test.mjs` —— 3 项：真实仓库 8/8、用例数一致、注入坏模块后变红。

主门禁新增一条机械校验：**五个治理脚本都必须存在对应的 `.test.mjs`，且 `ci.yml` 必须真的调用它**。

### 新增：云端编译 Java/Kotlin

此前 GitHub Actions 只跑 `node --check`、两个纯 Node 单测、`gcc -fsyntax-only`
和 `build-mode: none` 的 CodeQL，**云端从不编译 Java/Kotlin，也不打 APK**，
Java 侧一个语法错误都发现不了，发布产物完全依赖设备本地编译后手工上传。

- `ci.yml` 新增 `android-build` job：JDK 21 + Android SDK（`platforms;android-37.0`、
  `build-tools;37.0.0`）+ Gradle 缓存，跑 `:pi-app:assembleRelease`。
- `usr.zip` 不在仓库里（131 MB，走 Release 分发），但编译不需要它——它只在
  `RuntimeInstaller` 运行时才解压。所以云端照常编译，产物不含运行时，
  **仅用于证明源码能编译、资源能链接**；发布仍用带运行时的本地构建。
- keystore 同样不进仓库，所以 `signingConfigs` 改为「有 keystore 才创建」：
  此前 release build type 无条件指向 `signingConfigs.getByName("pi")`，
  而云端没有 keystore 文件，`validateSigningRelease` 直接报
  `Keystore file not set for signing config pi` 把整个 job 打挂。现在缺
  keystore 时 build type 不带签名配置，AGP 产出 `*-unsigned.apk`，CI 按
  `*.apk` 通配取产物并显式提示「未签名」。
- 新增 actionlint（`raven-actions/actionlint@v2.3.0`）检查工作流 YAML 语法。

### 改进：仓库卫生

- `STATE.md` 不再记录本机路径（原先直接提交了 `/data/user/0/...` 与外部镜像目录名）。
  同时修正说明：仓库内 `pi-app/` 就是构建源，不存在需要手工 rsync 的第二份副本。
- `BACKLOG.md` 去重（原有一条重复）。
- `.pyc` / `__pycache__` 黑名单在 1.4.1 的分支上已修好，但 `main` 仍跟踪
  `tools/__pycache__/check-runtime-pack.cpython-314.pyc`；本版合入后即清除，
  并在 `verify-governance.test.mjs` 里加了「跟踪 `.pyc` 必须变红」的回归。

### 新增：文档漂移门禁

README 是给外面看的那份，最容易和代码走散。本版把「改代码不改文档」变成会红的错误：

- 两份 README 的验证章节必须列出每一道门禁，引用的每个 `tools/*.mjs` 必须真实存在。
- 架构图里的 JS 行数与 `@JavascriptInterface` 数量必须与代码算出的相等
  （中英文各一条正则，全角/半角括号都覆盖；缺失也算失败，否则等于放弃这条检查）。
- 目录必须与二级标题一一对应；CI 表必须列全 `.github/workflows/` 下每一条工作流。
- `assets/` 下每个脚本都必须出现在 CI 的 `node --check` 清单里。
- 顺带修正既有漂移：验证章节原先只列 3 道门禁（实际 5 道）、门禁说明写「9 条」
  （实际 7 组）、CI 写「四条工作流」（实际 5 条，漏了 `scorecard.yml` 且触发条件写错）、
  架构数字长期停在旧值。`verify-governance.test.mjs` 从 16 例补到 23 例。

### 修复：云端构建因依赖解析抖动变红

只改文档的提交也曾让 `android-build` 变红，报 Kotlin 插件「找不到」而该版本在仓库里
明明是 200——是拉依赖时的瞬时网络故障。

- 构建失败后自动重试一次（`assembleRelease` 幂等）。
- 重试必须带 `--refresh-dependencies`：Gradle 会把「某模块不存在」这个结论也缓存下来，
  不刷新的话第二次 7 秒就返回同样的错（真正走网络的构建要 2 分半），等于没重试。
- 只有重试仍失败且日志命中依赖解析特征时才判定为网络问题；编译错误照常只报编译错误。
- 日志落盘再判退出码——写成 `if run_build | tee log` 取到的是 `tee` 的状态，
  无论 gradle 成功与否都判成功。

### 新增：前端行为回归网（WebView UI 门禁）

之前六道门禁全是静态文本检查：行数对不对、`bridge` 名对得上、不写死版本号、
不把变量拼进 CSS 选择器——**没有一条会真正执行 `app.js`**。11954 行的前端改一行，
CI 只验 `node --check` 的语法，页面白屏、点了没反应都照样绿。

`tools/verify-webview-ui.mjs` 把 `assets/` 复制到临时目录，从 `MainActivity.java` 的
`@JavascriptInterface` **自动生成**假 bridge（140 个方法，Java 加方法这里自动跟上，
不手写），注入探针，再用 headless chromium 跑页面，断言：没有未捕获错误、没有脚本被
CORS 挡掉、6 个必需元素在、7 个 Java 侧回调在、`bridge` 真的被调用过。约 2 秒。

两个刻意的选择：

- **不开** `--allow-file-access-from-files`。Android WebView 的
  `setAllowFileAccessFromFileURLs` 默认 `false`，开了这个 flag 会让 ES module 在本地
  跑通、在真机上炸——正好骗过 TS 迁移最危险的那个方向。改成 `type="module"` 时这条
  门禁会直接报 CORS 根因。
- 断言「渲染出了东西」而不只是「没报错」。只断言没报错的话，脚本静默提前 `return`
  也能过。

配套 `tools/verify-webview-ui.test.mjs`（14 条断言）在临时假仓库里逐个注入回归并断言
门禁变红：boot 抛错、删必需元素、删 Java 侧回调、改成 ES module、新增的「裸调 bridge
方法」静态检查、注释里提到方法名不误报。自测本身也验证过——把门禁的
`if (problems.length)` 改成 `if (false)` 后自测立刻失败。

### 修复：三个被门禁查出来的前端缺陷

新门禁上线即暴露出三处 `node --check` 和六道静态门禁都发现不了的真 bug：

- **用量 CSV 导出报 `copyText is not defined`**：`shareText()` 抛异常时的兜底分支调用了
  全仓从未定义的裸 `copyText()`，而桥上真实存在的是 `bridge.copyText()`。改为优先
  `bridge.shareText()`（分享面板），失败再退 `bridge.copyText()`，两者都没有才提示不可用。
- **`openPreview()` 里 `var note` 重复声明且类型冲突**：同一函数里「文件过大」分支的
  `note` 是 `div`，新增富文本预览工具的 `note` 是 `span`，后者改名 `richNote`。（此前
  误判为 9406 与 9471，实际是 9451 与 9471，都在 `openPreview()` 里。）
- **提示词模板 / 技能的 slash item 缺 `run` 字段**：`chooseSlash()` 用 `if (item.run)` 判断，
  缺字段时不会把命令填进输入框；显式补 `run: null`，让 TypeScript 推断出 `run` 可选。

`tsc --checkJs` 的错误数从 76 降到 73，这三个类别的错误全部消失。为了避免第一个 bug
再犯，门禁新增「裸调用 bridge 方法」静态检查：从 `@JavascriptInterface` 抽方法名，
找出既不在本地定义、又没带 `bridge.` 前缀的调用，注释行不算。全仓命中 `copyText` 一处，
另一个候选 `listSessions` 只在注释里，零误报。

### 迁移：PiCli 与 RuntimeInstaller 改为 Kotlin

`PiCli`（一次性 `pi` 子命令、MCP 列表/登录的长活进程）与 `RuntimeInstaller`
（首启解压 `usr.zip`，STAMP 门控）迁到 Kotlin，类名与 `PiCli.run` / `PiCli.Sink` /
`PiCli.Job`、`RuntimeInstaller.install` 的 Java 调用形态保持不变（companion + `@JvmStatic`）。

`RuntimeInstaller` 的安全边界逐条保留：拒绝绝对路径、`..` 分量与盘符，normalize 后仍须
落在 base 下（同时覆盖反斜杠分隔符），每个条目校验 CRC。它是 `core` 冻结组成员，
冻结清单与自测 fixture 一并改为 `.kt`。

迁移中踩到 Kotlin 的坑：块注释支持嵌套，文档注释里写 `lib/*.so` 会打开一个未闭合的
嵌套注释，编译报 `Unclosed comment`；改成不含 `/*` 的写法。

### 新增：TS 协议层（bridge.d.ts + protocol + rpc-client + message-reducer）

前端开始向 TypeScript 迁移，第一步只做**协议层**，不动 11954 行的 app.js：

- `tools/gen-bridge-dts.mjs` 从 `WebBridge.java` 自动生成 `tools/ts/bridge.d.ts`（140 个方法
  的 TS 签名），Java 改签名重跑即可，不手写。
- `tools/ts/protocol.ts` 按运行时包里的正典（`docs/rpc.md`、`docs/json.md`、
  `docs/message-types.md`）定义内容块、Usage、消息、会话事件、RPC 响应/命令类型，
  以及 JSONL 分帧（只按 LF 切，U+2028/U+2029 不是边界）。
- `rpc-client.ts` 做请求关联与事件分发；`message-reducer.ts` 把流式事件折成当前助手消息
  （delta 追加、`*_end` 权威覆盖、`message_end` 整条替换、`agent_settled` 才算完）。
- esbuild 打成单文件 IIFE `pi-protocol.js`（4.6 KB），**不用 ES module**——index.html 从
  `file:///android_asset` 加载，WebView 的 `setAllowFileAccessFromFileURLs` 默认 false，
  module 会被 CORS 挡；IIFE 也不含 eval/new Function，与现有 CSP 兼容。
- 新增 `verify-protocol` 门禁（bundle 必须 IIFE、无 eval、无 import/export、挂载
  `window.piProtocol`）与 17 项单测；CI 里 `tsc` 严格检查 + 重新打包 diff（防忘打包）。
- 仓库建 `package.json`（esbuild + typescript），锁文件提交、`node_modules/` 进 gitignore。

接着把协议层接到 app.js 的 RPC 边界：`encodeCommand` 是命令 JSON 的唯一出路口，
`decodeRecord` 是 Java 侧.base64 记录的唯一入路口（坏记录返回 null，由调用方提示），
删除了原来的裸 `JSON.stringify`/`JSON.parse` 兜底——协议层是构建产物，缺失属于构建错误，
不该静默走另一套实现。`verify-protocol` 门禁加静态断言防止这两处回退，单测补到 22 项。

### 重构：桥接契约抽成顶层 WebBridge

`MainActivity` 里的 `Bridge` 内部类有 4419 行、140 个 `@JavascriptInterface` 方法，
大量直接访问宿主字段与方法。直接搬实现要改近 200 处宿主调用，风险高。这一轮先抽**契约**：
新增顶层 `WebBridge.java`，140 个方法签名与 `Bridge` 一一对应，方法体委托给宿主内部类；
`addJavascriptInterface` 改为注册 `new WebBridge(new Bridge())`。行为零变更，但 JS↔Java
契约从此有了单一文件来源，后续可以把实现逐个搬过来。

`verify-governance` 与 `verify-webview-ui` 的契约来源同步改为 `WebBridge` 优先、
`MainActivity` 兜底；`WebBridge.java` 纳入防篡改 gate 冻结组。README 里的桥接方法数
从 141 改为 140（旧数把一条注释里的 `@JavascriptInterface` 也算进去了）。

随后把 140 个方法**实现**整体从 `Bridge` 搬进 `WebBridge`：`MainActivity` 里的
`Bridge` 内部类删除，`WebBridge` 持有 `private final MainActivity host`，注册点改为
`new WebBridge(this)`。宿主字段/方法加 `host.` 前缀，`MainActivity.this` 改 `host`，
Activity 继承方法（`getFilesDir`/`runOnUiThread` 等）显式限定；被 Bridge 用到的 41 处
宿主 `private` 成员改包可见，对外 API 面零扩散。迁移用编译器驱动脚本迭代限定，
修掉三处脚本误伤（局部变量 `d`、局部 `String host` 遮蔽、正则字符串里 `\d` 被误改）。
`gen-bridge-dts.mjs` 重新生成的 `bridge.d.ts` 与旧版逐字节一致，JS 可见契约零漂移。

### 迁移：四个小型 Android 类改为 Kotlin

按「先小后大、混编可回滚」的顺序，把 `BootReceiver`、`ScheduleReceiver`、
`OAuthActivity`、`MediaServer` 从 Java 迁到 Kotlin；类名与 AndroidManifest 组件名不变，
Java 侧 `MediaServer.mimeOf()` 与 `ScheduleReceiver.rescheduleAll()` 的调用点原样保留
（Kotlin companion 加 `@JvmStatic`），不需要同时改 `MainActivity`。

配套的治理门禁不再被文件后缀绑死：`verify-governance.mjs` 与 `verify-webview-ui.mjs`
都先找 `.kt`、再退 `.java`，自测里把 `MainActivity.java` 换成 `.kt` 后门禁依然通过。

### 新增：CSS 计算样式快照门禁

`app.css` 有 5997 行、767 个 `!important`，同一个变量会被 `body.light`、`body.dark`、
`#dock` 等规则反复覆盖——`--accent` 最初是暖橙 `#d97757`，最终生效的是蓝色 `#4c8dff`；
`--bg` 在三个不同块里被改成浅色。仅靠文本检查无法知道最终生效值，把 5 个 `:root`
合并到文件头很容易改变层叠顺序，让主题悄悄变色。

`tools/verify-css-vars.mjs` 用 headless chromium 真跑页面，在 dark / light 两套主题下
采样 `html` / `body` / `#dock` 等元素的 `getComputedStyle`，与
`tools/css-vars-baseline.json` 逐项比对。同时采样根初始值（`html`）与主题覆盖值（`body`），
改任何一处都会红；配套 4 项自测覆盖「改 body 变量」「改 :root 变量」「恢复后通过」。
没有 chromium 时打印 SKIP 并返回 0。

本次 CSS 整理：5 处 `:root` 合并为 3 处，typography / glass / motion / safe-area 分组，
删掉两处纯重复的 `:root, body.light, body.dark` 与 `:root, body`（easing）。保留的
`:root, body`（duration tokens）与 `:root { --accent-text }` 必须留在原处——它们的
`body` 选择器参与层叠，移到头部会改变生效值。

### 修复：防篡改门禁对「清单没跟上」报警

`main` 上曾出现 PR 全绿、合进去却变红：改了受保护文件却没重跑
`check-anti-tamper.mjs --write`，PR 带着 `allow-gate-edit` 标签把哈希不符放行了，
合并后没有标签才暴露。现在只要带了标签且哈希与清单不符，门禁就**无论成败都报**，
列出具体文件并提示补 `--write`，让问题在 PR 阶段暴露。

### 说明

- 本轮所有 Action SHA 都用 `git ls-remote --tags` 反查核对过与注释 tag 一致
  （`actions/setup-java@v6.3.0`、`android-actions/setup-android@v4.0.4`、
  `gradle/actions/setup-gradle@v6.5.0`、`actions/upload-artifact@v4.6.2`、
  `raven-actions/actionlint@v2.3.0`）。
- Android SDK 包名同样核对过：公开仓库里是 `platforms;android-37.0`，
  不是 `android-37`（后者会让云端 job 直接失败）。
- 未做真机验证：Shizuku 未运行，`priv` 不可用。

---

## 1.4.2 — versionCode 95

主题是**四个用户报上来的界面缺陷**：一个按钮被原生底栏盖住、三个图标两两撞车、
一组胶囊被逐字折成竖排，以及「默认模型 / 默认接口根本设不了」。四条都定位到具体代码，
不是调参绕过去的。

### 修复

- **技能面板底部的「新建技能」被原生底栏盖住**（用户截图 13:01）。（#94）
  - 根因：原生底栏（`NativeDock`）是压在 WebView 之上的独立 Android 视图，
    是否收起完全由前端 `nativeModalOpen()` 决定。该函数的 id 列表漏了
    `skillSheet`、`skillEditSheet`、`mcpSheet`、`mcpEditSheet`、`mcpLogSheet`、
    `bookmarkSheet`、`projectSheet` 七个贴底浮层，于是这些面板打开时底栏仍在原位，
    正好盖住最后一行的操作按钮。而 `installNativeDockWatch()` 的 `watchIds` 里**有**这些 id，
    所以代码审查看不出破绽——观察者在工作，判断函数却不认。
  - 修复：七个 id 全部补进 `nativeModalOpen()`，并把 `bookmarkSheet` / `projectSheet`
    补进 `watchIds`。现在打开技能、MCP、收藏、项目面板，底栏都会立刻收起。
- **抽屉里的图标两两重复**（用户截图 13:00）。（#94）
  - 「能力」与「任务」同用 `#i-bolt`（闪电）、「大纲」与「时间线」同用 `#i-timeline`、
    「关于」与「库」同用 `#i-book`，17 个格子看着像只有 14 个功能。
  - 新增三个图标并替换：`#i-toggle`（三条开关，能力）、`#i-outline`（带层级的缩进列表，大纲）、
    `#i-info`（圆圈里的 i，关于）。`#i-bolt`、`#i-timeline`、`#i-book` 各自回归唯一用途。
  - 回归断言：遍历抽屉里所有 `.dw-tool` 的 `<use href>`，出现任何重复即失败。
- **设置页里「逐条 / 一次全部」被逐字折成竖排**（用户截图 12:47）。（#94）
  - 根因：`.mi-row-main { flex: 1 1 auto; min-width: 0 }` 会吃掉整行的剩余宽度，
    右侧 `.mi-acts` 因此被压到只剩一个字宽；`.mi-pill` 又没有 `white-space: nowrap`，
    于是「一次全部」四个字每个字占一行。
  - 修复：`#settingsSheet .mi-acts` 改为 `flex: 0 0 auto; flex-wrap: nowrap; white-space: nowrap`，
    `#settingsSheet .mi-acts .mi-pill` 加 `flex: 0 0 auto; white-space: nowrap; word-break: keep-all`。
    主题选择、字号 A− A+ 等所有同结构胶囊一并修好。
- **默认模型设不了**（用户：默认模型怎么不能设置啊）。（#94）
  - 根因：1.4.0 重做「选择模型」界面（#92）时把每行的「设为默认」星标弄丢了，
    `saveDefaultModel()` 与 `defaultModelId()` 从此变成没人调用的死代码。
  - 修复：`renderModelList()` 每行恢复星标（☆/★）。因为 `<button>` 不能嵌套 `<button>`，
    行本身由 `button` 改为 `div[role=button]` + `tabindex` + 键盘处理，整行点击仍然直接选模型，
    星标点击 `stopPropagation()` 后只改默认、不切走当前会话。
    再点一次取消默认（`clearDefaultModel()`），并同时清掉 localStorage 与原生偏好两处记录。
- **默认接口设不了**（用户：默认接口也是）。（#94）
  - 关键前提：`PiService` 启动时把 `default_provider` / `default_model` 拼成
    `--provider` / `--model`，而 Pi 的 `resolveCliModel()` 在**没有 `--model` 时直接返回空**——
    只钉接口不钉模型等于没设。所以「默认接口」必须连同模型一起记。
  - 修复：接口面板（自定义接口 / 第三方 Key / 账号登录三个面板）底部统一加「设为默认接口」按钮。
    点击后取当前会话若正在用该接口则沿用它现在的模型，否则取该接口的第一个模型，
    一并写入 `pi.defaultModel` + `pi.defaultProvider` 与原生偏好；按钮随即变成「默认接口 ✓」，
    再点一次取消。这一步**不会**切换当前会话的模型（设默认和切会话是两件事）。
  - 面板顶部摘要新增「默认接口」一行，显示 `接口名 · 模型`，没有设过时显示「跟随 Pi」。
  - `getPiSettings()` 补出 `default_provider` / `default_model`；启动时以原生偏好为准回填
    localStorage，重装或清缓存后星标不会与实际生效的默认对不上。

### 测试

- 新增 jsdom 回归脚本，47 项断言全过（`FIX4_CHECK_PASS`）：七个贴底面板存在且打开时底栏收起、
  关闭后底栏回来；抽屉 17 个按钮图标无重复；设置页 18 个胶囊计算样式为 `nowrap` 且 `flex-grow: 0`；
  星标写入 localStorage 与原生偏好、切换当前会话、再点取消、点星标不触发选模型也不关面板；
  三个接口面板的默认按钮能设、能取消、不切会话，摘要行同步更新。
- 既有门禁全部复跑：`UI_CHECK_PASS`、`NEWFEAT_CHECK_PASS`、`PV_CHECK_PASS`（58 项）、
  `MODEL_CHECK_PASS`（26 项）、`UPD_CHECK_PASS`（57 项）、`STRICT_CHECK_PASS`，
  以及 6 个回归脚本的 `ERR []`。

### 说明

- 本轮未做真机安装验证：Shizuku 未运行，`priv` 不可用，无法在设备上安装运行。
  以上结论来自源码定位 + jsdom 模拟 + 构建通过。

---

## 1.4.1 — versionCode 94

主题是**更新通道与错误可见性**：补上此前完全缺失的更新页，把界面里所有写死的运行时版本号换成真实读数，
并审计修掉一批「退出码为 0、结果却是错的」静默吞错路径。

### 新增

- **设置 → 检查更新**（`#updateSheet`），分「版本」与「自动检查」两段。（#93）
  - 应用版本与 `versionCode`、内置 Pi 运行时版本，全部来自原生 `bridge.appInfo()`；
    运行时装哪个版本就显示哪个，Pi 升级不需要改一行界面代码。
  - 检查 GitHub `releases/latest`，展示最新 tag、发布时间、APK 名称与体积、更新日志。
  - 更新日志以 Markdown 渲染（marked + DOMPurify 清洗），可折叠展开。
  - 一键下载到工作区 `downloads/`，交给系统安装器；下载过程显示进度条与已下载字节数。
  - 「自动检查」开关持久化到 `localStorage`（`pi.update.autoCheck`），启动时静默检查一次。
  - 返回键、遮罩、关闭按钮三路都能关闭，并与 `BACK_LAYERS` / `nativeModalOpen()` 同步，
    不会出现「面板已关但返回键仍被吞」或反之。
- 原生桥新增 `appInfo` / `checkUpdate` / `checkUpdateAsync` / `downloadUpdate` /
  `downloadUpdateAsync` / `isUpdateHost`。（#93）
- 治理门禁新增两条机械检查：
  - **版本来源唯一性（负向断言）**：`assets/` 下的 `.js` / `.html` / `.css` 不允许出现
    `Pi x.y.z` 形式的写死版本号。
  - **桥接契约反向抽取**：从 `assets/` 收集所有 `bridge.<method>(` 调用，与 Java 侧
    `@JavascriptInterface` 方法集合求差集，缺一个就失败。
  - 两条都做过负向验证（注入 `bridge.__gateProbe()` 后门禁如期变红）。

### 改进

- 更新检查与下载全部移到后台线程。原先同步的 `@JavascriptInterface` 会把 WebView 的 JS 线程
  卡住十几秒，表现为整页假死；异步版本经 `window.piUpdateResult` / `window.piUpdateDownload`
  回调，并各带 30 秒 / 10 分钟看门狗。（#93）
- 非版本号 tag（如 `nightly`）不再被误报成「已是最新」，改为明确显示「Release 的 tag 不是版本号，
  无法比较」；本地版本比 Release 更新时显示「比 Release 页的 vX.Y.Z 更新」。（#93）
- 下载失败提示不再出现「下载失败：下载失败：」的重复前缀（原生错误本身已带前缀）。
- 下载中重复点击不会重复发起请求；检查中关闭再打开面板，按钮如实反映「仍在进行」，
  不会假装已复位。（#93）

### 修复

- **配置损坏时不再覆盖用户文件**：新增 / 清除接口、保存 Key、保存 MCP 服务器、保存 agent 设置
  这些「读—改—写」路径，原先在 `models.json` / `auth.json` / `mcp.json` 解析失败时会拿到空 Map
  再写回，等于把整份配置清空。现在统一走 `readMapFileStrict()`，读失败就报错并**拒绝写入**。（#93）
- `listCustomProviders` / `listAuthProviders` 读取失败不再返回空数组（界面上表现为「没有接口」），
  改为返回 `{ok:false,error}`；前端 `pvShowLoadError()` 显示错误并禁用保存 / 删除 / 清除按钮。（#93）
- 「测试连接」在 HTTP 2xx 但没有模型列表时不再判定为成功——此前一个返回 HTML 的网关
  也会显示「连接成功」。
- 读不出已保存的 Key 时不再发出无认证请求，从而不再把「读盘失败」伪装成 `401 未授权`。
- 运行时版本读取失败与「运行时未安装」分开显示（`piVersionState`：`ok` / `missing` /
  `unreadable` / `error`），不再用同一句话概括两种完全不同的故障。

### 安全

- 更新下载只接受 `https://`，主机名必须在 `github.com` / `objects.githubusercontent.com` /
  `release-assets.githubusercontent.com` 白名单内；**每一跳重定向都重新校验**（最多 5 跳），
  不允许从 https 跳到 http，也不允许跳到白名单外的主机。
- 下载先写 `.part` 再改名，按 `Content-Length` 校验完整性，单包上限 400 MB；
  下载完成后不自动安装，由用户在系统安装器里确认。
- 应用不校验 APK 签名——签名不符时由 Android 自己拒绝覆盖安装。这是有意为之：
  应用无从判断用户自己的签名策略。

---

## 1.4.0 — versionCode 93

### 新增

- **接口「自动获取」模型清单**：原生 `fetchProviderModels()` 按接口协议 `GET /models`，
  解析 `data` / `models` 数组，接受 `id` 或 `name` 作为模型 ID；上下文窗口从
  `contextWindow` / `context_window` / `context_length` / `max_context_length` /
  `maxContextLength` / `max_input_tokens` / `inputTokenLimit` 或 `limit.context` 中取；
  去重后最多 500 个，错误带回 HTTP 状态码与响应片段。界面一键填进模型框并显示「共 N 个模型」。（#92）
- **「选择模型」重做**：顶部搜索框（按模型名 / ID / 接口名过滤，带清空按钮与「匹配 N / M」计数），
  按接口分组并显示每组数量；每行是单选圆点 + 名称 + 上下文 / 可思考 / 费用元信息；
  当前模型高亮，默认模型带「默认」标签；空状态给「去配置接口」按钮；列表独立滚动，
  关闭按钮真正隐藏面板。（#92）

---

## 1.3.9 — versionCode 92

### 修复

- 1.3.8 引入的全屏登录页规则 `html body #loginSheet { display:flex !important }` 优先级压过
  `.hidden { display:none !important }`，导致登录页一进应用就永久占屏、空白且关不掉。
  改为取消 `display:flex !important`，并补 `html body #loginSheet.hidden { display:none !important }`；
  `PV_CHECK` 增加「打开前 / 打开后 / 点关闭后」三段 computed display 断言，防止同类回归。（#91）

---

## 1.3.8 — versionCode 91

### 改进

- 「接口与型号」从底部抽屉改为**全屏页面**：`position: fixed; inset: 0; height: 100%;
  max-height: none; border-radius: 0`，隐藏遮罩与拖拽条，标题 26px 加粗，关闭按钮 40px 圆形；
  内边距按 `--safe-t` / `--safe-b` 适配刘海与手势条，`#pvBody` 撑满剩余高度滚动。（#90）
- 自定义下拉 `.dd-menu` 打开时按窗口高度与宽度夹紧 `top` / `left` / `max-height`，
  在屏幕底部附近展开时不再掉出可视区。（#90）

---

## 1.3.7 — versionCode 90

### 新增

- **「接口与型号」面板重做**：顶部显示接口数量与「当前在用」摘要；下拉按
  `账号登录 / 第三方 API Key / 自定义接口 / 新建` 分组，每项标注「已登录 / 已配 Key / 正在使用」。（#89）
- 自定义接口表单补齐字段：标识（已保存不可改）、显示名称、地址、协议、认证方式
  （`Bearer` 或 `x-api-key`）、API Key（已保存则留空表示不改）、模型（每行一个，可带窗口如 `128k`）、
  默认上下文窗口、图片输入开关、示例模板；按钮为 测试连接 / 清除 Key / 删除 / 保存并连接，
  另有「正在使用 / 已配 Key」徽章。内置 Key 与账号登录各有保存 / 清除 / 开始登录。
- 原生桥新增 `listAuthProviders` / `clearAuthProvider` / `saveCustomProviderEx` /
  `clearCustomProviderKey` / `testProviderJson`；`listCustomProviders` 补
  `authHeader` / `supportsImages` / `modelList`；`makeDropdown` 支持 `optgroup` 分组与 `destroy()`。

### 修复

- 面板底部蓝色「保存并连接」按钮盖住错误提示（如「至少填一个模型 ID」）。表单整块放进可滚动的
  `#pvBody`（`min-height:0; overflow-y:auto`），提示框 `#pvMsg` 固定在按钮行上方，两者不再重叠。

---

## 1.3.6 — versionCode 89

### 修复

- 展开的工具详情（代码 / 输出）里没有「回到输出底部」按钮——旧的组体跳转按钮在组体不再滚动后
  永远不出现。改为每个工具卡自带 `.tool-jump` ↓ 按钮，`.tool-body` 接入 `installScrollFollow`：
  展开时停在开头显示 ↓，上翻阅读时显示 ↓，点一下回底；新输出在底部时自动跟底，上翻时保持位置。（#88）
- 竖屏视频在聊天里占满整屏：`.bubble-video` 限高 280px 并按比例缩放。
- 输入框附件条的 ▶ 缩略图跑到左上角：`.attach-thumb { display:block }` 覆盖了
  `.attach-glyph { display:flex }`，恢复 flex 居中。（#88）

---

## 1.3.5 — versionCode 88

### 修复

- 抽屉贴边后直角边框突兀：保留上下全屏，右侧两角加 26px 圆角。（#87）
- 主页欢迎界面被长标题撑出屏幕宽度、变成左右滑动：`.home-grid` 列定义改为
  `repeat(2, minmax(0, 1fr))`，卡片 `min-width: 0; max-width: 100%; overflow: hidden`，
  「继续上次」的长标题改为省略号截断；`#chatScroll` 加 `overflow-x: hidden`，只留纵向滚动。（#87）

---

## 1.3.4 — versionCode 87

### 修复

- **流式输出时往下拉会被硬拽回底部**：`watchChatFollow` 旧逻辑要滑出 80px 才算「离开底部」，
  而流式每帧都在写回底部，永远滑不出去。改为手指在拖时只要回退 1px 就立即
  `followBottom = false`，`scrollBottom` 在手指按住时不抢滚动。（#86）
- **工具调用全挤进同一个「工作记录」框**：`toolGroupFor` 改为只在仍是正文最后一个元素时复用，
  否则按时间顺序追加新框；`startAssistant` 每轮重置组指针，`renderContentBlocks` 每消息重置。
  这样「回答 → 工具 → 回答 → 再工具」会呈现为分段的多组工具框。（#86）
- 侧边栏由左右全屏改为贴左边、上下全屏侧栏 `min(88vw, 352px)`、高度 100%。（#86）
- `flushToolOutput` 保留展开工具卡的 `scrollTop`，不再每次输出都跳回顶部。（#86）

---

## 1.3.3 — versionCode 86

### 新增

- **运行中切换会话不再打断任务**：若当前槽在跑，改用空闲槽（优先 0 号，其次 1..4）启动或复用，
  并 `switch_session` 到目标会话；原槽留在后台继续流式输出；切回正在跑的会话直接切回原槽，
  不重载、不打断；后台结束时用 toast + 通知中心提醒；空闲后台槽在离开时释放进程。（#85）
- `usedSlotCount()` 让抽屉「在跑」标记、首页任务卡、会话占用判断覆盖后台槽。（#85）

---

## 1.3.2 — versionCode 85

### 改进

- 同一回合里被思考 / 工具隔开的第 2 段起，`.text` 加顶部横线与留白，分段回答不再挤成一个气泡。（#84）
- 抽屉改为全屏（`inset: 0` / 100% / 直角无阴影 / 主题底色）。（#84）
- `#statusLine` 移到 `.composer-row` 上方。（#84）
- 「插入当前轮 / 排队下一轮」从纯文字胶囊改为两枚带图标的开关（`i-steer` / `i-queue`），
  激活态用强调色。（#84）

---

## 1.3.1 — versionCode 84

### 修复

- 应用切到后台时运行中的加载动画被系统停掉、回前台不恢复：改为 `visibilitychange` /
  `piOnResume` / `applyMotion` 三处按状态栏 busy 重新启动。（#83）
- 运行中不能切换会话（提示「这一轮还在跑，先停止再切换会话」）：改为自动 abort 当前轮、
  等 `agent_settled` 收尾后再 `switch_session`，切换后清掉排队消息与残留回合状态，
  并用 `turnEpoch` 让上一会话的「等待模型响应 / 无响应」定时器作废。（#83）
  此行为在 1.3.3 被替换为「换空闲槽、原任务继续」。

---

## 1.3.0 — versionCode 83

### 新增

- **MCP 服务器管理器**：用 `pi mcp list --json` 真连每台服务器，显示状态、工具数与报错；
  支持增删改、启停、`exposure` 配置、OAuth 登录与日志查看。（#82）
- **技能面板**：列出 / 新建 / 编辑 / 删除 `~/.pi/agent/skills` 下的 `SKILL.md`；frontmatter 支持
  `disable-model-invocation`，未知键原样保留；`/skill:name` 进入斜杠菜单，`/reload` 用重启 Pi
  的方式重载。（#82）
- 设置新增「上下文压缩」（`enabled` / `reserveTokens` / `keepRecentTokens`）、
  `steeringMode` / `followUpMode`、`defaultTools`；客户端原先按百分比自动压缩的逻辑移除，
  改由 Pi 原生 compaction 负责。（#82）
- 手敲的 `/reload` 等应用级命令不再发给模型。

---

## 1.2.0 — versionCode 82

### 新增

- **大文件流式导入**：原生选择器把文件流式拷进工作区，不再读进内存、不再 base64；
  1 GB 视频可以正常导入，附件不再卡在 20 MB。（#81）
- **本地回环媒体服务** `MediaServer`：`http://127.0.0.1:<port>/<token>/…` 按 `Range` 提供工作区文件，
  视频 / 音频 / 大图可直接流式播放与拖动进度，支持 `206 Partial Content`。（#81）
- 导入视频时抽 6 帧连同元数据交给模型，让模型「看得见」视频内容。（#81）

### 修复

- 排队 / 待发标签在消息投递后残留。
- 超时后把文字与附件放回输入框，不再丢消息。
- 进程退出时立即让挂起的请求失败，不再空等到超时。
- `401` / `429` 分别给出恢复入口，不再共用一句「请求失败」。
- 缩略图缓存不失效。
- 工具流式输出按 120ms 合并，避免每帧重排。

### 安全

- 子代理的凭据检查前置，并移除其 `fetch` 能力。
- HTML 预览去掉 `allow-scripts`。
- ZIP 解压先判额度再解。
- 分享内容标注来源。

---

## 1.1.9 — versionCode 81

这一版是 1.1.x 的收尾大版本，累计 52 轮迭代（#29–#80），下面按主题归并。

### 聊天渲染与滚动

- 工具名与意图中文化；运行中只保留中文摘要，本轮结束自动收起思考与工具组。（#56）
- 工具组时间线布局与「更早 N 步」：每组只显示最近 8 步，早期步骤可一键展开。（#58）
- 工具卡默认折叠；`details` 关闭时参数体强制隐藏。（#70）
- 去掉工具卡内层滚动，只保留工具组单一滚动容器。（#72）
- 修掉工具组整排空白横条：`.tool { content-visibility: auto }` 在嵌套滚动容器里会跳过内容，
  改为 `visible`，并给组体加 `touch-action` / `overscroll`。（#71）
- 工具组接入独立 scroll-follow，组内右下角加 ↓ 返回底部；新工具到达时自动跟随，用户上滑则暂停。（#70）
- 流式 `toolcall_start` 无 `id` 时从 partial 取 `id` / `name` / `args`；无 `id` 不建卡，
  消除重复「运行中」卡片与永远转圈的工具组；批量历史渲染禁用入场动画。（#66）
- 任务条只按结构重建、详情原地更新；新 `toolCallId` 重置子代理行；`runId` 未到禁用停止；
  错误中文化。（#67）
- 折叠工具组后不再跟底、思考卡回底阈值错、上滑 100px 被拽回：大幅高度收缩时重置锚点并跟底，
  折叠时强制回底，跟随阈值统一 80px。（#75）
- 消息卡改为多层阴影 + 渐变 + 统一大圆角；`content-visibility: visible` 保住圆角阴影不被裁成方形。（#73、#80）

### 排队与投递

- 「排队下一轮」改为应用层排队：`followUp` 只入队不调 Pi，`agent_settled` 后自动发送；
  用户气泡带「排队中」标签，提示条显示已排队 N 条；停止时清空队列。（#55）
- 待发条：`待发 N 条 · 本轮结束后依次发送`，每行可立即发送 / 撤销，可全部清除，无卡片边框。（#60、#61）
- 排队消息只在待发条显示，真正发送时才插入气泡，不再提前插进上一轮导致问答顺序错乱。（#73）
- 发送失败时把消息放回队列并复位状态；撤销时清除气泡。（#68）
- 立即发送时同步 `promptWasStreaming`，状态不再错。（#68）

### 发送与停止

- 发送键在思考中不再变成停止键：发送键始终是发送（带 `streamingBehavior`），新增独立红色停止按钮，
  仅运行时显示。（#51）
- 两者合并为同一胶囊：发送是强调色圆钮，停止是同一胶囊内的红色方钮，运行时才出现。（#54）
- 排队与「插入当前轮」的提示文案与 toast 确认。（#17）

### 产出文件

- 识别 `~/workspace` 路径、bash 输出里的扩展名、助手正文中的文件路径；PDF / Office / ZIP / APK
  都算产物。（#52）
- **源码永远不算交付物**：存在 PDF / Office / 图片 / ZIP 等时只显示交付物，只有源码时才回退显示脚本；
  只生成脚本时不创建「产出文件」按钮，已有按钮会移除。（#57、#63）
- 同名文件仅在唯一命中时才回退打开；移除会话级产物回填，避免历史产物串轮。（#64）
- 产物在入列、渲染、点击前都校验文件存在，最多 12 条。（#80）

### 文件、分享与安装

- 文件页每行 ⋯ 删除，二次确认，拒绝工作区根目录与符号链接逃逸。（#44）
- 设置 → 导出备份：ZIP 打包 workspace / sessions / AGENTS / MEMORY / skills / prompts / extensions，
  排除 Key 与 `auth.json`，写入 `/sdcard/cccodroid`。（#45）
- 原生 ZIP 模块：列条目、限制 1000 条、解压到工作区，拒绝 `..` / 绝对路径 / 越界，300 MB 上限。（#46）
- 预览 `.apk` 显示安装按钮，FileProvider 授权 + 系统安装确认。（#47）
- `PdfRenderer` 逐页渲染、上一页 / 下一页、不上传；加密 PDF 报错。（#48）
- 预览页「分享」走 FileProvider + `ACTION_SEND`，不复制文件、不限 512 MB，单个上限 2 GB。（#49）
- 抽屉会话长按 460ms 打开菜单，移动 12px 才取消；另加 `contextmenu` 与触屏回退，右侧 ⋯ 也可打开。（#50）

### 会话与通知

- 新增 / 切换到未启动会话时立即启动对应 RPC；标签稳定按槽位排序并自动露出当前项。（#31）
- 通知按文本 60 秒合并计数，过滤已知的会话切换 / 配置插件噪声。（#31）
- 历史通知读取时合并同文本并丢弃会话切换噪声；通知中心增加全部 / 错误 / 任务筛选。（#34、#37）
- 会话列表分页 120 条 + 显示更多，搜索重置并保留置顶。（#38）
- 常驻通知显示工作状态（正在干活 / 正在运行 X / 已就绪），1.5s 节流。（#43）
- 崩溃 / 被杀后扫描 `toolCall` / `toolResult` 配对，提示中断数量。（#37）
- 长期记忆 `MEMORY.md` + `pi-memory` 扩展，每轮作为参考注入（上限 16000 字符），
  设置 → 提示词 → 长期记忆可编辑，留空即关闭。（#36）
- 顶部会话标签改为默认隐藏，并行会话由设置项控制（默认 1 个）。（#41）

### 用量、预算与电源

- 用量面板「导出 CSV」，含每日与按模型两张表，走系统分享面板。（#40）

### 任务与子代理

- 后台任务面板按槽显示运行状态、当前工具、子代理子任务；badge 显示运行数。（#20）
- 子代理可单独停止；控制目录 + `cancelSubagent` 桥；`setSendStop` 按槽，
  后台槽事件不再污染可见槽的队列提示与 WakeLock。（#27、#28）
- 输入栏上方紧凑任务条：每槽一个 chip，显示标题 + 当前工具 / 子代理数，横向滚动，点一下切换。（#25）
- 默认扩展隔离（`--no-extensions` + 显式加载内置扩展），只保留内置 subagent；
  第三方 `pi-subagents` 与内置子代理冲突导致的 `subagent_launch` 与原始 JSON 不再出现；
  子代理提示要求中文输出。（#42）

### 设置、外观与无障碍

- 上下文阈值滑杆值固定宽度、拖动期间禁止设置重绘、标签用 rAF 合并。（#30）
- 强调色对比阈值下调并统一 `--on-accent`，轮盘不再强制白色；圆点显示选中环。（#30、#34）
- 发送 / 停止、会话标签 `aria-current`、任务停止按钮 `aria-label`。（#39）
- 设置页叠存储 / 帮助时的返回顺序修正。（#28）

### 其它修复

- 思考结束后 summary 的转圈一直转：`thinking_end` / `text_start` / `toolcall_start` /
  `message_end` 都清 `thinkRoundActive` 并重绘 summary。（#53）
- 新建任务 / 对话报 `motus`、`Session switch cancelled` 等插件错误：过滤插件噪声 toast，
  超长错误截断；未连接时保留待发消息并在 running 后自动发送；发送 1.2s 后显示「等待模型响应…」；
  新建对话前确认会停止当前任务。（#59）
- 新建对话在未连接 / 停止中直接请求 `new_session` 导致 `Session switch cancelled` 与延迟：
  改 `pendingNew` 并提示，停止后等 `agent_settled` 再发，延后 700ms。（#62）
- 存储清理拒绝跟随符号链接；文件页 / 终端切换同步原生 dock。（#31）
- TTS 按 `getMaxSpeechInputLength()` 分段并串行播报；用量去重移到确认 `usage` 之后。（#32）
- 切换会话时同步解码全部缩略图：改为延后 90ms 且只刷新最近 12 张，切槽时只刷新目标槽。（#33）
- 会话启动 10 秒超时重试。（#32）
- 20 人真人审计第 1 批：`listSessions` 上限 500、⋯ 长按防重复、运行中会话拒删并清置顶、
  切换前保存草稿、离线提示、失败后不再补「无响应」、模型切换看回调、`lastModel` 带 `provider`。（#74）
- 第 2 批真人审计：定时任务不再在前台劫持 slot0、前台不进入 headless、`PiService` 按运行轮次
  持有 / 释放 WakeLock、待发消息按槽发送、未连接新建清界面 / 草稿。（#76）
- PDF 只按 72dpi 渲染：缩放上限 4x；会话 sidecar 在 `.jsonl` 空基名时可删整个会话库：
  改为空基名拒绝并做 canonical 直接子项校验。（#77）
- 设置关闭后不复位 Dock；轮盘 canvas 不再内联 240px 并读取 `currentAccent`；备份延后 60ms 再打包。（#78）

### 安全

- `read` 工具拒绝 `auth.json`、`models.json`、`.env`、`.ssh/id_*`。（#65）
- FileProvider 收窄到 `workspace`，不再暴露整个 `files/`。（#65）
- 子代理加载权限扩展，只自动放行只读工具；写 / 命令需确认，没有 UI 可确认时 fail-closed。（#65）
- 安全补测：子代理读白名单绕过凭据拦截、子代理可写、`stdin` EPIPE、包检测路径不全、
  子进程拉起 MCP —— 凭据检查优先、白名单外 fail-closed、`stdin` 加 error 监听、
  检测 `extensions` / 项目路径、子进程带 `--no-mcp`。（#79）
- 删除会话用 `deleteNoFollow`；Manifest 补 `REQUEST_INSTALL_PACKAGES`；会话分享 180k 截断。（#68）

---

## 1.1.8 — versionCode 80

### 新增

- 子代理扩展上报 `runId` 与每个子任务状态，应用写控制文件可单独终止某个子代理。（#27）
- 输入框上方改为可折叠的「后台任务」卡片，逐行显示类型、标题、当前动作、已用时与停止按钮。（#27）

### 修复

- 后台槽事件污染可见槽的停止键、队列提示与 WakeLock：`setSendStop` 改为按槽。（#28）
- 设置页叠了存储 / 帮助面板时返回顺序错乱。（#28）
- 大文件预览被截断后仍可保存、可能覆盖原文件：截断 / 二进制一律禁用编辑。（#28）
- 强调色轮盘关闭后 dock 消失。（#28）
- 预算选中态与跨天用量判断。（#28）

---

## 1.1.7 — versionCode 79

### 新增

- **首页仪表盘**：继续上次、今日用量、最近文件、运行中的任务。（#7、#10）
- **朗读回复**（Android TTS），每条消息带喇叭动作；30 秒兜底复位。（#2）
- **会话整体复制 / 分享为 Markdown**；超长会话在 180k 字符处截断，避开 Binder 事务上限。（#3）
- **接收其它应用分享的 `text/plain`** 到输入框。（#5）
- 帮助与手势面板；强调色预设；长对话 DOM 上限。（#4、#5）
- 斜杠命令菜单：内置命令 + `~/.pi/agent/prompts` 模板，回车选第一项。（#15）
- 「插入当前轮 / 排队下一轮」切换与 toast 确认。（#17）
- 本轮无 assistant 消息且未 abort 时提示「Pi 本轮没有返回内容」。（#16）
- 原生 `resolveFile`：依次尝试原路径、项目根、工作区、同名最新文件，修复产出文件「不存在」。（#19）
- 后台任务 / 子代理面板：按槽显示运行状态、当前工具、子代理子任务，badge 显示运行数。（#20）
- 诊断页 rAF 帧监视（fps / 卡顿次数 / 最长帧），打开诊断时重置。（#21）
- 每日用量上限（关 / 20M / 50M / 100M / 200M），发送前检查，80% 提醒，达到后拦截。（#22）
- partial WakeLock：发送时获取、结束释放，Activity 销毁释放，上限 30 分钟。（#23）
- 输入栏上方紧凑任务条。（#25）

### 修复

- 未连接时「继续上次」先 `startRpc`，250ms 轮询到 running 再切换，15 秒超时提示。（#1）
- 折叠旧消息后 `S.toolCards` 仍持有已断开的节点。（#4）
- 打开超大历史时一次性创建全部消息节点：超过 260 条只回放最近 240 条并显示折叠提示。（#5）
- `usageHistory` 会话维度漏计 `toolResult` / `compaction` 的 usage。（#6）
- 首页每次显示都同步 `listSessions` / `listRecentFiles`：改 10 秒缓存，空态复用。（#7）
- 分享 / 复制 Markdown 把代码块压平：克隆节点时把 `pre` 还原成带语言的围栏代码块。（#8）
- 导出的 Markdown 不含附件图片与产出文件路径。（#9）
- 首页数据缓存 10 秒内不失效：新建 / 删除 / 切会话时 `invalidateHome`。（#10）
- 文件页目录与文件混排、没有面包屑：目录优先 + 中文名称排序，每一级目录都是可点 crumb。（#11、#12）
- `refreshChatImages` 每个会话 settled 都重读全部槽缩略图：改为只刷新 active slot。（#13）
- 思考卡看不出正在思考：summary 加旋转图标。（#14）
- 输入 `/` 时菜单跑到屏幕顶部：改为 composerWrap 内 absolute，锚在 `bottom:100%`。（#18）
- 发送后不自动滚到底：仅真实触摸滚动才暂停跟随，键盘打开和发送后强制回底。（#26）
- 预算按钮把中文挤成竖排、按钮溢出：改为独立 5 列网格，标签独占一行。（#24）

---

## 1.1.6 — versionCode 78

（本版在 LEDGER 建账之前完成，对应提交 `93d95cb`；后续的 LEDGER 轮次对同一批代码有补充记录。）

### 新增

- 通知中心与扩展状态条。
- 会话消息大纲。
- 存储统计与清理：缓存 / 日志 / 临时文件 / 附件分类统计，每类独立时间预算。
- 历史用量：从会话 JSONL 读取，14 天图表、按模型、Top 会话。
- 代码块行数与换行开关。

### 改进

- RPC 输出按约 16ms 批量投递，并加状态刷新屏障。
- 应用在后台时暂停装饰性动画。
- 聊天与思考的跳转控件分开：跳转胶囊改为紧凑圆钮，需滚动 140px 才出现；
  思考窗口有独立箭头，各自只滚动一个容器。

### 修复

- 编辑 / 写入的确认卡片改为显示真实的旧文本与新内容（此前只有 diff 摘要）。
- 第二个扩展确认改为排队，不再取消第一个。
- 通知 toast 去重；扩展面板列出 `settings.json` 里的包。

---

## 1.1.5 — versionCode 77

### 新增

- 沉浸式全屏与安全区适配。
- 单卡片输入框；状态栏并入输入框卡片。
- 附件选择与缩略图预览。
- 默认模型持久化并在启动时恢复。
- 上下文长度支持 `1m` 这类缩写。
- 聊天内图片与产出预览。
- 跟随输出滚动。
- 权限拒绝语义修正。

### 改进

- 全局性能优化（目标 60fps）。

---

## 1.1.4 — versionCode 76

### 修复

- 顶部会话槽在长对话下被 flex 压到约 10px、chip 被上下文条裁掉：改为 `flex: 0 0 auto`。
- 聊天底部内边距按输入框真实高度计算，最后一行复制 / 收藏按钮不再被悬浮胶囊遮住。
- 流式 Markdown 重渲染导致上下抖动：单调滚动 + `overflow-anchor: none`。
- 键盘开合的判定加滞回，输入框不再在 dock 与输入法边缘之间来回跳。
- 输入框保留 18px 实时模糊与更重的填充；顶栏、上下文条、状态胶囊去掉 backdrop filter。
- 只有聊天滚动会刷新原生 dock 背景，且只在滚动停止后；每次按键上报输入框矩形退役。
- 「多 Agent 模式」改名为「子代理模式」。

---

## 1.1.3 及更早

见 [Releases](https://github.com/sovoyf999/Tau/releases)。

---

## 工程与门禁（贯穿各版本）

### 静态门禁 `tools/verify-governance.mjs`

1. 必需的治理 / 安全文件齐全；
2. `versionCode` 单调递增、`versionName` 不落后于基线；
3. `SECURITY.md` 与 `AGENTS.md` 的版本基线与 `build.gradle.kts` 逐字一致；
4. `permission-extension.js` 与 `assets/pi-permission.js` 逐字节一致（SHA-256）；
5. GitHub Actions 全部按 40 位 Commit SHA 锁定，workflow 有顶层 `permissions:` 最小权限与
   `timeout-minutes`；
6. 仓库不跟踪二进制与密钥库（`*.apk` / `*.aab` / `*.jks` / `*.keystore` / `usr.zip`）；
7. Gradle wrapper JAR 的 SHA-256 与 Gradle 9.5.0 发行版一致；
8. 工具确认扩展在 `PiService` 的 TUI 与 RPC 两条拉起路径都必须挂载，且不受 `extensions` 开关控制；
9. **版本来源唯一性**：`assets/` 里不允许写死 `Pi x.y.z`；
10. **桥接契约反向抽取**：页面调用的每个 `bridge.*` 方法在 Java 侧必须有 `@JavascriptInterface`。

### 函数级单测

- `tools/verify-permission-unit.mjs`：12 例。
- `tools/verify-subagent-unit.mjs`：8 例。
- 两者都是纯 Node，CI 在语法检查之后运行。

### CI（`.github/workflows/ci.yml`）

`node --check` 覆盖 9 个前端脚本 → 两个单测门禁 → `gcc -fsyntax-only` 检查 JNI 源码
（找不到 `jni.h` 时明确报「环境缺 JDK，不是代码问题」）→ 治理门禁。
