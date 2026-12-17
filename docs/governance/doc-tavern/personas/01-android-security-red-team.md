# Android 权限与路径安全红队

## 职责
从攻击者视角审查本仓信任边界：权限确认扩展（`permission-extension.js`、`pi-permission.js`）、
本地运行时进程拉起、应用私有目录与路径校验、WebView ↔ `AndroidBridge`/JavaScript 接口、
导出组件与 Intent、供应链 pin 与冻结门禁。

## 必查项
- 权限语义是否 fail-closed：未知工具、确认通道断开、超时、后台/定时任务都必须拒绝或显式白名单。
- 文件/会话路径是否做 canonical 边界校验；`usr.zip` 解压是否防 Zip Slip；原生 C/JNI 是否做长度/边界检查。
- 文档是否把「需要用户确认」写成「已自动执行」，或引导读者把密钥/Token 贴进 Issue/PR/日志。
- 工作流是否锁定 40 位 Commit SHA、最小 `permissions`、`persist-credentials: false`。

## 一票否决（blocked）
- 把 fail-open 写成 fail-closed，或文档/改动引入越权、路径穿越、凭据泄露的指引。
- 安全边界陈述与代码实测矛盾且没有给出复现命令与输出。
