# Pi Desktop

<img src="pi-app/src/main/res/drawable/icon.png" width="96" align="right" alt="Pi Desktop icon">

**An Android client that runs the official [Pi](https://pi.dev) coding agent locally.**

Pi Desktop bundles Node, Pi, bash, git, curl and jq into one APK. The agent reads and writes files,
runs commands and keeps its sessions on the device; nothing is executed on a remote IDE server.
The UI is our own Android/WebView + native Compose implementation; the bottom dock and appearance panel
use the official liquid-glass material library.

[简体中文](README.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/pi-desktop?label=release)](https://github.com/sovoyf999/pi-desktop/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/pi-desktop)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi 1.9.1](https://img.shields.io/badge/Pi-1.9.1-111111)

## Download

Get the latest APK from [Releases](https://github.com/sovoyf999/pi-desktop/releases/latest).

- Package: `dev.pidesktop`
- Version: `1.0beta` (versionCode 68)
- minSdk 26, targetSdk 28, arm64-v8a
- Debug-signed sideload build; not on Google Play
- APK ≈ 142 MB. On first launch it extracts ≈ 330 MB of runtime into app-private storage and shows progress.

Voice input uses the system speech service and needs microphone permission. After installing, open **Settings → Providers** and add an API key or a custom compatible
endpoint, or use Pi's account login from the login sheet.

## Features

| Area | What you get |
| --- | --- |
| Chat | Streaming text, thinking blocks, tool cards, Markdown, image attachments, generic file import (`@path`), system voice input |
| Sessions | New / switch / rename / delete / search / share; cross-session full-text search; history survives restarts |
| Login | Pi OAuth, API keys, custom compatible endpoints |
| Models | Model list, thinking level, context usage, cost |
| Tool safety | Master switch plus per-tool confirmation for bash/edit/write; one-tap “allow all” / “confirm all” |
| Files | Browse, preview, edit, create files and folders in the workspace |
| Terminal | Pi TUI and a real bash shell, switchable, both in a PTY |
| Projects | Switch between subfolders of the workspace; files and terminal follow |
| Extras | MCP/extensions/skills/prompts listing, one-tap built-in skills, `mcp.json` editor, Android scheduled prompts, Library (recent files), lineage timeline, bookmarks that jump back to messages, usage page |
| Settings | MiuiX-style full page: model/thinking, capability switches (bash/read/edit/write/skills/MCP/extensions), permissions, APPEND_SYSTEM.md / AGENTS.md, accent color, chat font, compact mode |

## Architecture

```
APK
├─ MainActivity       full-screen WebView + AndroidBridge (files, dialogs, camera, share)
├─ PiService          foreground service
│  ├─ RpcSession      node pi --mode rpc (JSONL chat protocol)
│  ├─ Session         PTY running Pi TUI or bash -l
│  └─ AuthSession     PTY running pi auth login
├─ RuntimeInstaller   extracts assets/usr.zip into files/usr (STAMP-gated)
├─ pi-app/src/main/jni/pty.c  forkpty + execve + TIOCSWINSZ + SIGWINCH
├─ permission-extension.js
│                     Pi extension: tool_call → extension_ui_request → app dialog
├─ tools/verify-governance.mjs
│                     reproducible repository gate
└─ pi-app/src/main/assets/
   ├─ index.html, app.css, app.js, xterm.js, marked.js, purify.js
   └─ usr.zip (not committed; ≈ 131 MB, stored uncompressed)
      ├─ bin/node, bash, rg, fd, git, curl, jq, pi
      ├─ libexec/git-core
      ├─ share/pi/pi-permission.js
      ├─ lib/*.so
      └─ lib/node_modules/@earendil-works/pi-coding-agent
```

Chat path: WebView ⇄ AndroidBridge ⇄ `PiService.RpcSession` ⇄ `pi --mode rpc` (JSONL).
Terminal path: xterm.js ⇄ PTY ⇄ Pi TUI or bash.
Tool confirmation: Pi `tool_call` ⇄ extension `ctx.ui.confirm` ⇄ `extension_ui_request` ⇄ app sheet ⇄
`extension_ui_response`.

App-private paths:

- HOME: `files/home`
- Workspace: `files/home/workspace`
- Pi config: `files/home/.pi/agent` (`auth.json`, `models.json`, `mcp.json`, `extensions/`)
- Sessions: `files/home/.pi/chat-sessions`
- Bookmarks: `files/home/pi-bookmarks.jsonl`
- Logs: `files/home/pi-ui.log`, `files/home/pi-rpc.log`

## Build

Requires JDK 21 and Android SDK 37. The repository does not carry the ~131 MB local runtime pack
`pi-app/src/main/assets/usr.zip` (Node, Pi, npm/npx, bash, git, Python/pip, ffmpeg; ~370 MB
unpacked). You can take it from a
[release](https://github.com/sovoyf999/pi-desktop/releases/latest) APK:

```sh
unzip -p PiDesktop-*.apk assets/usr.zip > pi-app/src/main/assets/usr.zip
python3 tools/check-runtime-pack.py pi-app/src/main/assets/usr.zip
```

The signing keystore is not committed. Without `pi-app/keystore/debug.keystore` the release build
stays unsigned; to produce an installable sideload APK, generate a debug key first:

```sh
keytool -genkeypair -keystore pi-app/keystore/debug.keystore -alias androiddebugkey \
  -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000
./gradlew :pi-app:assembleRelease
# → pi-app/build/outputs/apk/release/pi-app-release.apk
```

`targetSdk` is pinned to 28 on purpose: Android 10+ forbids `exec()` from app-private storage,
and the bundled Node/Pi runtime runs as the app UID.

## Verify

```sh
node --check pi-app/src/main/assets/app.js
node tools/verify-governance.mjs
```

`tools/verify-governance.mjs` is the static repository gate: required governance files, pinned
GitHub Actions, least-privilege workflow permissions, no committed binaries or keystores, and the
tool-confirmation mount points in `PiService`. CI runs the same checks on every pull request.

## Privacy and security

- Files, sessions, API keys and logs stay in the app's private storage.
- No analytics or telemetry is built in. Network access is used only for the provider endpoint you
  configure, and for explicit package installs you run.
- The tool-confirmation extension is enabled by default for `bash` / `edit` / `write`; it can be
  turned off in Settings. It does not implement per-command "always allow" rules yet.
- The APK is debug-signed for sideloading. Do not treat it as a Play Store release build.

## Limitations

- First launch extracts ≈ 330 MB; runtime updates with a new `STAMP` re-extract.
- Scheduled prompts use Android AlarmManager daily and are restored after reboot; battery optimizations may delay them by a few minutes.
- The screenshot tile explains how to attach a system screenshot; the camera tile uses the camera
  app's returned thumbnail.
- Workspace is app-private; `/sdcard` is only used to deliver the APK in the development setup.
- Only arm64-v8a is packaged.

## Third-party

Pi is MIT-licensed. The runtime also contains Node.js, bash, git (GPLv2), curl (MIT), jq (MIT),
ripgrep, fd and their dependencies. The UI includes xterm.js (MIT), marked (MIT), DOMPurify
(Apache-2.0 / MPL-2.0) and OFL fonts. See [THIRD-PARTY.md](THIRD-PARTY.md) and the license files
under `assets/licenses/` and `assets/fonts/`.

## License

Original code in this repository is released under the [MIT License](LICENSE). Bundled third-party
components keep their own licenses.