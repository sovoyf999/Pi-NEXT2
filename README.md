# Pi Desktop

<img src="pi-app/src/main/res/drawable/icon.png" width="96" align="right" alt="Pi Desktop 图标">

**把一台安卓设备变成可以随身携带的本地 AI 工作站。**

Pi Desktop 在手机上直接运行官方 Pi 编码 agent：内置 Node、bash、git、curl、jq、Python 与 ffmpeg，
agent 在应用私有工作区里读写文件、执行命令、跑构建、处理媒体，不依赖远程开发机，也不上传你的文件。
聊天、终端、文件、项目、定时任务都在一个应用里，离线可用，联网只发生在你配置的模型接口上。

[English](README.en.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/pi-desktop?label=release)](https://github.com/sovoyf999/pi-desktop/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/pi-desktop)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi 1.9.1](https://img.shields.io/badge/Pi-1.9.1-111111)

## 它是什么

手机上的 agent 通常只是远程服务的遥控器：文件在云端、命令在别人的机器上、断网就停摆。
Pi Desktop 反过来——运行时、文件、会话、密钥全部在设备本地，模型只负责思考，工具调用都在手机上真实执行。

它适合这些场景：

- 在通勤、旅行、床上，用一部手机改代码、查日志、跑脚本；
- 把手机当作一台随时可用的 Linux 小机器，随手写 Python、转码、处理文档；
- 给不方便开电脑的场合留一个完整的编码助手；
- 用多个会话并行处理不同任务，像桌面上开多个编辑器窗口一样。

## 快速开始

1. 从 [Releases](https://github.com/sovoyf999/pi-desktop/releases/latest) 下载 APK 并安装（arm64，Android 8 以上）。
2. 首次启动会展开本地运行时，界面上有进度提示，等它完成。
3. 打开右上角菜单 → 登录，选择账号登录，或填入你自己的 API Key / 自定义兼容接口。
4. 在输入框里描述你要做的事，例如「把工作区里的 CSV 合并成一份」。
5. agent 需要执行命令或改文件时，会弹出确认卡片；你可以逐条确认，也可以在设置里调整权限等级。

包名 `dev.pidesktop`，调试签名侧载包。应用不需要 root。

## 功能

**聊天与任务**
- 流式回答、思考块、工具调用卡片、Markdown、代码高亮、代码块与表格一键复制；
- 对任意回答重新生成，或追加意见继续追问；
- 图片附件、通用文件导入、系统语音输入；
- 后台完成时推送系统通知，切走应用也不会错过结果。

**并行会话**
- 同时运行 1–4 个独立任务，顶栏槽位切换；
- 切走不会打断正在跑的那一轮，新对话自动落在空闲槽；
- 子代理模式默认开启：主 Agent 作为主理人，把任务拆给最多 3 个子代理并行执行，再汇总结果；可在设置里关闭。

**本地工作区**
- 文件浏览、预览、编辑、新建、分享；
- 项目切换：不同子目录各自一套文件和终端；
- 每条回复的复制/收藏按钮旁有「产出文件」，自动收集本轮写过的文件，一键打开预览。

**终端**
- 真正的 bash（PTY + xterm），以及 Pi 的 TUI 模式，可随时切换；
- 终端和工作区跟随当前项目目录。

**模型与上下文**
- 多提供商、自定义接口（地址、协议、密钥、多个模型 ID、上下文窗口）；
- 接口页可以「自动获取」模型清单：按接口协议请求 `/models`，把返回的 ID 和上下文窗口一次填进来，不用逐个手输；
- 选择模型界面带搜索、按接口分组、上下文与价格提示，点一下即切换；
- 思考强度五档：默认 / 低 / 高 / 最大 / 关闭；
- 顶部实时显示今日用量与会话用量，可识别 `128k`、`1m` 这类缩写；
- 上下文占用进度条 + 可拖动压缩阈值（50–100%），越线自动压缩。

**更新**
- 设置 → 检查更新：显示应用版本、内置 Pi 运行时版本（都从安装包里读，不写死）、GitHub 最新 Release 与更新日志；
- 一键下载到工作区 `downloads/` 并交给系统安装器；可在设置里关掉启动时的自动检查。

**安全**
- 权限等级：全部拒绝 / 安全放行 / 全部放行 / 自动；
- 工具确认总开关，bash、读、编辑、写入可逐项控制；
- 所有密钥、会话、日志都在应用私有存储里，没有遥测。

**外观**
- 浅色 / 深色自动跟随，强调色色相轮盘 + HEX + 不透明度；
- 界面缩放、紧凑模式、字体与间距可调。

## 使用技巧

- **长任务**：直接让它跑，切到别的会话或退出应用，完成后会收到通知。
- **多个任务**：默认并行 2 个，可在设置里调到 1–4；用顶栏的「+」开新槽，每个槽有自己的会话历史。
- **子代理**：让主 Agent 把调研、改代码、跑测试拆成 2–3 个独立子任务；它会用 `subagent` 工具并行执行，再把结果汇总给你。
- **改代码**：先在项目里选好目录，让 agent 读取文件、提出修改，确认卡片里能看到具体命令和路径。
- **省 token**：把压缩阈值调到 70–80%，长对话会自动摘要，不会一直吃满上下文。
- **查历史**：抽屉里按今天 / 昨天 / 本周分组，搜索框可以搜标题；收藏按钮把重要回答钉住。
- **装机必备**：Node/npm、Python/pip、ffmpeg、git、rg、fd 都已经在本地，agent 可以直接 `npm install` / `pip install`，不用另装运行时。

## 架构

```
pi-app/src/main
├─ java/dev/pidesktop/MainActivity.java   全屏 WebView + AndroidBridge + 原生 Compose 底栏
├─ java/dev/pidesktop/PiService.java      前台服务，1–4 个独立 RPC 会话进程
├─ java/dev/pidesktop/RuntimeInstaller.java   assets/usr.zip → 应用私有目录
├─ jni/pty.c                              PTY：终端与 shell
└─ assets/                                聊天界面、终端、设置
```

- 聊天：WebView ⇄ AndroidBridge ⇄ Pi RPC（JSONL）；
- 工具确认：Pi 扩展把工具调用转成确认卡片，结果回传后继续执行；
- 运行时：Node + Pi + bash/git/curl/jq/Python/ffmpeg，首次启动解压。

## 构建

需要 JDK 21 与 Android SDK 37。仓库不包含体积约 131 MB 的本地运行时包
`pi-app/src/main/assets/usr.zip`（内含 Node、Pi、npm/npx、bash、git、Python/pip、ffmpeg 等，
解压后约 370 MB），可直接从 [Releases](https://github.com/sovoyf999/pi-desktop/releases/latest) 的 APK 里取出：

```sh
unzip -p PiDesktop-*.apk assets/usr.zip > pi-app/src/main/assets/usr.zip
python3 tools/check-runtime-pack.py pi-app/src/main/assets/usr.zip
```

签名密钥不入库。本地没有 `pi-app/keystore/debug.keystore` 时 release 产物为未签名包；
需要可安装的包时先生成调试签名：

```sh
keytool -genkeypair -keystore pi-app/keystore/debug.keystore -alias androiddebugkey \
  -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000
./gradlew :pi-app:assembleRelease
# → pi-app/build/outputs/apk/release/pi-app-release.apk
```

`targetSdk` 固定为 28：Android 10 起禁止从应用私有目录 `exec()`，而本地 Node/Pi
运行时必须以应用身份执行。`lint { disable += "ExpiredTargetSdkVersion" }` 由此而来。

## 隐私

- 文件、会话、密钥、日志均在应用私有存储；
- 无统计、无遥测；联网只用于你配置的模型接口和你主动执行的安装；
- 侧载调试签名，请从本仓库 Releases 获取。

## 第三方

Pi 为 MIT 许可。运行时包含 Node.js、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 及依赖；
界面包含 xterm.js、marked、DOMPurify 与 OFL 字体。详见 [THIRD-PARTY.md](THIRD-PARTY.md)。

## 许可证

原创代码使用 [MIT License](LICENSE)。第三方组件保留各自许可证。
