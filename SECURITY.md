# Security Policy / 安全策略

## Supported Versions / 支持版本

| Version | Supported |
| --- | --- |
| Latest release (`main`) | Yes |
| Older builds | No |

> 当前源码基线为 `versionCode 106 / versionName 1.7.0`。只使用 Release 说明中带有 SHA-256、且与对应 tag 源码一致的 APK。

## Reporting a Vulnerability / 报告安全漏洞

请不要在公开 Issue 中直接披露未修复的高危漏洞（如命令注入、路径穿越、WebView XSS、权限绕过或凭据泄露）。

Please do **not** open a public GitHub issue for undisclosed security vulnerabilities (such as command injection, path traversal, WebView XSS, tool-approval bypass, or credential exposure).

- **首选方式 / Preferred**：通过仓库的 **GitHub Security Advisories**（`Security -> Advisories -> Report a vulnerability`）私密提交。
- **回复预期 / Response**：维护者将在收到报告后尽快确认影响范围、评估修复方案并在新版本发布后公开致谢与说明。

## Security Model & Boundaries / 安全模型与边界

Pi Desktop 在 Android 应用私有沙盒目录内运行本地 Node / Pi 编码代理，核心信任边界包括：

1. **工具执行门禁（`permission-extension.js` + `PiService`）**：在调用 `bash` / `edit` / `write` 等具副作用工具前拦截并弹起确认卡片；安全拦截扩展不应被普通扩展开关意外卸载，后台定时任务也不应静默放行高危命令。
2. **WebView 与 `AndroidBridge`（`MainActivity.java` + `pi-app/src/main/assets/app.js`）**：Markdown 输出必须经 `DOMPurify` 清洗；所有涉及文件与会话路径的桥接方法必须通过 `getCanonicalPath()` 校验目录边界。
3. **运行时解包（`RuntimeInstaller.java`）**：解压 `pi-app/src/main/assets/usr.zip` 必须防范 Zip Slip 路径穿越，并建议配合完整性校验。
4. **发布透明度**：每个 Release 的二进制 APK 应与仓库对应提交/标签源码保持一致，并在 Release 说明中附带 SHA-256 校验值。
5. **更新检查与下载（`MainActivity` 的 `checkUpdate` / `downloadUpdate`）**：只读取公开的 `releases/latest` 接口，不上传任何本机信息；下载只接受 `https://` 且主机名必须在 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com` 白名单内，每一跳重定向都重新校验（最多 5 跳），写入 `home/workspace/downloads/` 前先写 `.part` 再改名，上限 400 MB。下载完成后不自动安装，由系统安装器让用户确认；应用不校验 APK 签名，签名不符时由 Android 拒绝覆盖安装。

## Known issues / 已确认但未修复的风险

下列内容已对着 `main` 源码逐条核实，修复前请视为产品当前行为（详细修复方向见 `AGENTS.md` 第 4 节）：

1. ~~关闭「扩展」会一并关闭工具确认门禁~~：1.1.7 起权限扩展改为无条件挂载（显式 `--extension` 与 `--no-extensions` 共存）。
2. **定时（后台）任务拒绝所有工具调用**——后台运行使用 `PI_APPROVE_DENY=1`，不会再静默放行；需要的操作请在应用内手动执行。
3. ~~确认扩展在 `toolName` 缺失时 fail-open~~：1.1.7 起未知工具名按拒绝处理。
4. **`usr.zip` 解压**：1.1.7 起逐条校验 CRC、按路径段拒绝 `..`、`.ready` 写入后 fsync；仍建议只从官方 Release 安装。
5. **子代理工具**：主 Agent 的 `subagent` 调用一旦被你确认，最多 3 个子进程会以 `PI_APPROVE_TOOLS=0` 执行各自的工具，不再逐条弹确认。不同意批量执行时，请在确认卡片上拒绝，或在设置里关闭「子代理模式」。

上述任一项的实际利用都需要用户已在自己的设备上主动开启对应功能或安装同签名 APK，不属于远程可触发的高危漏洞；但如果你有新的利用链（例如从 WebView 到 `AndroidBridge` 的路径穿越），请按上面的私密渠道报告。
