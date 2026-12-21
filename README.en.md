# Pi-NEXT

<img src="pi-app/src/main/res/drawable/icon.png" width="96" align="right" alt="Pi-NEXT icon">

**Turn an Android device into a portable local AI workstation.**

Pi-NEXT runs the official [Pi](https://pi.dev) coding agent directly on the phone. The runtime,
files, sessions and keys all live on the device: the agent reads and writes files, runs commands,
builds projects and processes media inside an app-private workspace, while the model only supplies
the thinking. Nothing is executed on a remote IDE server and your files are never uploaded.

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Third-party](THIRD-PARTY.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/Pi-NEXT2?label=release)](https://github.com/sovoyf999/Pi-NEXT2/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/Pi-NEXT2)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi](https://img.shields.io/badge/Pi-1.9.x-111111)

> The `1.9.x` badge is a documentation range only. **The Pi runtime version shown in the app is read
> from the installed package at runtime** (`bridge.appInfo()`), so upgrading the runtime needs no UI
> change. `tools/verify-governance.mjs` rejects any hard-coded `Pi x.y.z` under `assets/`.

---

## Contents

- [The problem it solves](#the-problem-it-solves)
- [Quick start](#quick-start)
- [Features](#features)
- [Tips](#tips)
- [Architecture](#architecture)
- [Build](#build)
- [Verify](#verify)
- [Privacy and security](#privacy-and-security)
- [Known limitations](#known-limitations)
- [Third-party components](#third-party-components)
- [License](#license)

---

## The problem it solves

An agent on a phone is usually a remote control for a cloud service: the files are in the cloud, the
commands run on someone else's machine, and everything stops when the network does. Pi-NEXT
inverts that — runtime, files, sessions and keys are local; the model only thinks, and every tool
call executes on the phone.

Good fits:

- Editing code, reading logs and running scripts on a commute, a trip, or in bed;
- Treating the phone as a small always-available Linux box for Python, transcoding, documents;
- Keeping a complete coding assistant around when a laptop is impractical;
- Running several tasks side by side, like multiple editor windows on a desktop.

---

## Quick start

1. Download the APK from [Releases](https://github.com/sovoyf999/Pi-NEXT2/releases/latest) and
   install it (arm64-v8a, Android 8+).
2. The first launch extracts the bundled runtime (~335 MB unpacked) with an on-screen progress
   indicator. A five-step wizard covers local-first, model endpoint, permissions, common libraries (the required base libraries must finish installing before the main UI opens) and done.
3. Open the top-right menu → login, use account login, or enter your own API key / custom
   compatible endpoint.
4. Describe the task, e.g. "merge the CSVs in the workspace into one file".
5. When the agent needs to run a command or edit a file it shows a confirmation card. Confirm one by
   one, or change the permission level in Settings.

| Item | Value |
| --- | --- |
| Package | `dev.pidesktop` |
| Signing | Debug-signed sideload build (not on Google Play) |
| ABI | `arm64-v8a` only |
| `minSdk` / `targetSdk` / `compileSdk` | 26 / 28 / 37 |
| APK size | ≈ 95 MB (contains the `assets/usr.tar.xz` runtime) |
| Runtime after extraction | ≈ 335 MB in app-private `files/usr` |
| Root | Not required |

`targetSdk` is pinned to 28 **on purpose**: Android 10+ forbids `exec()` from app-private storage,
and the bundled Node / Pi runtime must execute as the app UID from `files/usr`. That is why
`lint { disable += "ExpiredTargetSdkVersion" }` is set.

---

## Features

### Chat and tasks

- Streaming replies, thinking blocks, tool-call cards, Markdown rendering, syntax highlighting,
  one-tap copy for code blocks and tables;
- Tool names and intents rendered in Chinese; thinking and tool groups collapse automatically when a
  turn ends; tool groups are laid out as a timeline showing the latest 8 steps with an expander for
  earlier ones;
- Tool cards collapsed by default, with an independently scrolling argument body and a
  "back to output bottom" button;
- Regenerate any reply, or keep pushing with a follow-up;
- Image attachments, generic file import, system voice input;
- Read replies aloud (Android TTS), long text split at the engine's per-call limit and played
  serially;
- Copy or share a whole conversation as Markdown (truncated at 180k characters to stay under the
  Binder transaction limit);
- Receive `text/plain` shares from other apps straight into the composer;
- Slash menu: `/compact` `/context` `/cost` `/usage` `/new` `/model` `/settings` `/files`
  `/outline` `/notices` `/storage` `/skills` `/reload` `/help`, plus templates from
  `~/.pi/agent/prompts` and `/skill:name`;
- System notifications when a background turn finishes; after a crash or kill, reopening the app
  pairs `toolCall` / `toolResult` records and reports which tools never finished.

### Sessions and parallelism

- New / switch / rename / delete / search / pin / export sessions; long-press for 460 ms opens the
  menu;
- Up to 5 slots, with the parallel limit configurable from 1 to 5 (default 1);
- **Switching sessions never interrupts a running turn**: if the current slot is busy, the target
  session opens in a free slot and the original keeps streaming in the background; switching back to
  a running session returns to its original slot without reloading;
- Background sessions announce completion via toast and the notification centre, and also when they
  need a tool confirmation;
- Idle background slots release their process when you leave them;
- Sub-agent mode (on by default): the main agent splits work across up to 3 parallel sub-agents and
  merges the results. Each sub-agent can be stopped individually.

### Queueing and steering

- Two ways to send while a turn is running, as two icon toggles in the composer:
  - **Steer into the current turn** (`steeringMode`) — delivered to the running agent immediately;
  - **Queue for the next turn** (`followUpMode`) — shown in the pending strip and sent
    automatically, in order, after the current turn settles.
- The pending strip supports per-item send-now / undo and clear-all; queued messages never get
  spliced into the previous turn and scramble the Q&A order;
- A failed send puts the text and attachments back into the composer or the queue instead of losing
  them.

### Local workspace

- Browse, preview, edit, create, share and delete files (delete asks twice and refuses the workspace
  root and symlink escapes);
- Breadcrumb navigation, directories first, Chinese-aware name sorting;
- Project switching: each subfolder gets its own file view and terminal;
- Every reply's action row carries an **artifacts** entry that collects the deliverables written in
  that turn (PDF / Office / images / ZIP / APK). Source code is never counted as a deliverable, and
  every artifact is existence-checked before listing, rendering and opening;
- Native ZIP: list entries, extract into the workspace (rejects `..`, absolute paths and escapes,
  300 MB cap);
- PDF paging via `PdfRenderer` (zoom capped at 4x; encrypted PDFs report an error);
- `.apk` preview with an install button (FileProvider grant + system installer confirmation);
- Zero-copy sharing of large files (`ACTION_SEND`, 2 GB per file);
- **Streaming import of large files**: the native picker copies the file into the workspace as a
  stream — no full read into memory, no base64 — so a 1 GB video imports fine;
- Video / audio / large images stream from a loopback `MediaServer` over `Range` requests with
  seeking. Imported videos also contribute 6 sampled frames so the model can "see" them.

### Terminal

- A real bash (JNI `forkpty` + xterm.js) and Pi's TUI mode, switchable at any time;
- Terminal and workspace follow the current project directory.

### Models and endpoints

- Multiple providers and custom endpoints (base URL, protocol `openai-completions` /
  `openai-responses` / `anthropic-messages`, auth style `Bearer` or `x-api-key`, key, multiple model
  IDs, context window);
- **Auto-fetch model list**: `GET /models` per the endpoint's protocol, filling in IDs and context
  windows in one tap (up to 500 models) instead of typing them by hand;
- **Model picker**: search across name / ID / provider, grouping by provider, context / reasoning /
  cost metadata, current model highlighted, default model marked;
- Five thinking levels: default / low / high / max / off;
- Live today and session usage in the top bar, understanding shorthands such as `128k` and `1m`;
- Context occupancy bar; compaction delegated to Pi's native implementation
  (`reserveTokens` / `keepRecentTokens`).

### Extensions, MCP and skills

- **MCP server manager**: `pi mcp list --json` actually connects to each server and reports status,
  tool counts and errors; add / edit / remove, enable / disable, `exposure` configuration, OAuth
  login, log tail;
- **Skills panel**: list / create / edit / delete `SKILL.md` files under `~/.pi/agent/skills`;
  frontmatter supports `disable-model-invocation` and preserves unknown keys;
- **Extension isolation** (on by default): `--no-extensions` plus explicitly loaded built-ins, so
  third-party plugins cannot collide with the sub-agent extension;
- **Long-term memory** `MEMORY.md`: preferences, facts and project conventions injected across
  sessions (capped at 16,000 characters). Editable under Settings → Prompts → Memory; leave it empty
  to disable.

### Component library (Termux packages)

- Termux aarch64 packages in two groups: 55 required base libraries and 171 optional tools
  across 21 modules (CLI, editors, archive, network, data, C/C++, Android, GPU, media,
  Go/Node/Rust/Python/JVM/PHP/Erlang/Lisp/modern/retro languages, Haskell);
- the onboarding step 4 blocks the main UI until the required base libraries are installed;
- install one / one group / all, uninstall, check for updates (uninstall then reinstall on version change);
- **download mirror selection**: Tsinghua by default, plus USTC / BFSU / NJU / ISCAS / SUSTech,
  with per-mirror speed test (ms + KB/s) and a "fastest" shortcut;
- parallel prefetch (4 connections) with atomic rename, foreground service so installs continue
  in background, pure-Java XZ extraction of `data.tar.xz` (no Python dependency);
- SHA-256 verified before writing; per-package file manifest enables clean uninstall.

### Usage and budget

- Usage panel: tokens, cache and cost for the current session; historical usage parsed from session
  JSONL (14-day chart, per-model, top sessions);
- CSV export (daily and per-model tables) through the system share sheet;
- Daily usage cap (off / 20M / 50M / 100M / 200M): checked before sending, warns at 80%, blocks at
  100%;
- Partial wake lock held for the duration of a turn (30-minute ceiling) so long tasks are not
  throttled with the screen off.

### Storage and backup

- Storage stats and cleanup across workspace / sessions / cache / logs / temp / attachments, each
  category with its own time budget;
- Export backup: a ZIP of `workspace` / `sessions` / `AGENTS.md` / `MEMORY.md` / `skills` /
  `prompts` / `extensions`, **excluding API keys and `auth.json`**.

### Updates

- Settings → Check for updates: app version and `versionCode`, the bundled Pi runtime version (both
  read from the installed package, never hard-coded), the latest GitHub release and its notes;
- One-tap download into the workspace `downloads/` handed to the system installer, with a progress
  bar and byte count;
- The startup auto-check can be turned off; otherwise it runs once silently at launch.

### Security

- Permission levels: deny all / safe auto-allow / confirm each / allow all;
- Master tool-confirmation switch plus per-tool control for bash, read, edit and write;
- The `read` tool refuses `auth.json`, `models.json`, `.env` and `.ssh/id_*`;
- Sub-agents auto-allow read-only tools only; writes and commands need confirmation and
  **fail closed** when no UI is available to confirm;
- The FileProvider exposes only `workspace`;
- All keys, sessions and logs live in app-private storage. No telemetry.

### Appearance

- Light / dark / follow system; accent presets plus a hue wheel with HEX and opacity;
- Liquid-glass panels (blur, lens, colour, opacity adjustable);
- Chat font size 12–22 px, three UI scale steps, compact mode and Enter-key behaviour; the settings
  search covers both top-level categories and every item inside sub-pages, and jumps straight there.

---

## Tips

- **Long tasks**: just let them run. Switch sessions or leave the app; you get a notification when
  the turn finishes.
- **Parallel tasks**: raise the parallel session limit above 1 in Settings and slot chips appear in
  the top bar; the top-right `+` opens a new slot. Switching sessions mid-turn does not interrupt
  the running one.
- **Sub-agents**: ask the main agent to split research, code changes and tests into 2–3 independent
  subtasks; it dispatches them with the `subagent` tool and merges the results. Turn it off in
  Settings if you do not want it.
- **Editing code**: pick the project directory first, let the agent read files and propose changes;
  the confirmation card shows the exact command and path, and edit / write cards show the real old
  and new text.
- **Saving tokens**: use Pi's native compaction and tune `reserveTokens` / `keepRecentTokens` to your
  conversation length.
- **History**: the drawer groups sessions by time and the search box matches titles; long-press a
  session to pin, rename, export or delete it.
- **Batteries included**: Node/npm, Python/pip, ffmpeg, git, rg and fd are already local, so the
  agent can `npm install` / `pip install` without installing another runtime.
- **Large files**: a 1 GB video can be dropped into the conversation; the model receives 6 sampled
  frames.

---

## Architecture

```
pi-app/src/main
├─ java/dev/pidesktop/
│  ├─ MainActivity.java      full-screen WebView + AndroidBridge
│  ├─ WebBridge.java         bridge contract (203 @JavascriptInterface methods), delegating to MainActivity
│  ├─ PiService.java         foreground service, up to 5 RPC session slots + PTY
│  ├─ MediaServer.kt       loopback HTTP serving workspace media over Range
│  ├─ RuntimeInstaller.kt  assets/usr.tar.xz → files/usr (STAMP-gated)
│  ├─ OAuthActivity.kt     Pi account login
│  ├─ PiCli.kt             pi CLI wrapper
│  ├─ ScheduleReceiver.kt  scheduled prompts (AlarmManager)
│  ├─ BootReceiver.kt      restores schedules after reboot
│  ├─ NativeDock.kt          native liquid-glass dock (Compose)
│  ├─ ComposerGlass.kt       native glass composer
│  ├─ DockStyle.kt           dock styling
│  └─ Pty.java               JNI declarations
├─ jni/pty.c                 forkpty + execve + TIOCSWINSZ + SIGWINCH
│                             (built by tools/build-jni.sh as armv9.2-a+nosve: dotprod/i8mm/bf16
│                              yes, SVE no — the kernel here does not enable it, SVE would SIGILL)
└─ assets/
   ├─ index.html app.js app.css      chat UI (~14.9k lines JS / 6.7k lines CSS)
   ├─ miuix-settings.js/.css         settings page
   ├─ extras.js glass-editor.js accent-wheel.js
   ├─ pi-permission.js               tool-confirmation extension (Pi side)
   ├─ pi-subagent.js                 sub-agent extension
   ├─ pi-memory.js                   long-term memory extension
   ├─ pi-discipline.js               work-discipline extension (prompt + read-before-edit + loop hints)
   ├─ pi-shizuku.js                  Shizuku privileged command extension (privileged_exec)
   ├─ pi-websearch.js                 keyless web search extension (web_search)
   ├─ xterm.js marked.js purify.js   third-party libs (bundled)
   ├─ fonts/ OFL fonts
   └─ usr.tar.xz                        local runtime (not committed; see Build)
```

- **Chat**: WebView ⇄ `AndroidBridge` ⇄ `PiService.RpcSession` ⇄ `pi --mode rpc` (JSONL), with
  output batched at roughly 16 ms;
- **Terminal**: xterm.js ⇄ PTY ⇄ Pi TUI or `bash -l`;
- **Tool confirmation**: Pi `tool_call` ⇄ extension `ctx.ui.confirm` ⇄ `extension_ui_request` ⇄
  in-app card ⇄ `extension_ui_response`. The extension is force-mounted on both the TUI and RPC
  launch paths and is not subject to the "extensions" toggle;
- **Runtime**: Node 26 + Pi 1.9.x + bash/git/curl/jq/rg/fd/Python 3.14/ffmpeg, extracted on first
  launch.

### App-private paths

| Purpose | Path |
| --- | --- |
| HOME | `files/home` |
| Workspace | `files/home/workspace` |
| Pi config | `files/home/.pi/agent` (`auth.json`, `models.json`, `mcp.json`, `extensions/`, `skills/`, `MEMORY.md`, `AGENTS.md`) |
| Sessions | `files/home/.pi/chat-sessions` |
| Runtime | `files/usr` |
| Logs | `files/home/.pi/pi-ui.log`, `pi-rpc.log` |

---

## Build

Requires JDK 21 and Android SDK 37 (`compileSdk 37`), Gradle 9.5.

The repository does **not** carry `pi-app/src/main/assets/usr.tar.xz` (≈ 78 MB: Node, Pi, npm/npx,
bash, git, Python/pip, ffmpeg; ≈ 335 MB unpacked) — it ships through Releases, not Git. Take it from
any release APK:

```sh
unzip -p PiDesktop-*.apk assets/usr.tar.xz > pi-app/src/main/assets/usr.tar.xz
python3 tools/check-runtime-pack.py pi-app/src/main/assets/usr.tar.xz
```

`check-runtime-pack.py` verifies that the required executables are present, that entry names cannot
escape the extraction directory, and that the archive is not empty. Exit code 0 means it is safe to
publish.

Signing keys are not committed (`.gitignore` excludes `*.jks`, `*.keystore`, `*.apk`, `*.aab`).
Without `pi-app/keystore/debug.keystore` the release build stays unsigned; generate a debug key to
produce an installable APK:

```sh
keytool -genkeypair -keystore pi-app/keystore/debug.keystore -alias androiddebugkey \
  -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000
./gradlew :pi-app:assembleRelease
# → pi-app/build/outputs/apk/release/pi-app-release.apk
```

The command used for local builds here (skips lint vital, about one minute):

```sh
./gradlew :pi-app:assembleRelease -x lintVitalAnalyzeRelease -x lintVitalRelease --no-daemon
```

---

## Verify

```sh
# Syntax: same list CI runs (UI scripts + Pi extensions)
for f in app extras miuix-settings glass-editor accent-wheel ui-style pi-permission pi-subagent pi-memory pi-ask pi-todo pi-plan pi-protocol pi-discipline pi-governance pi-webfetch pi-shizuku pi-websearch; do
  node --check "pi-app/src/main/assets/$f.js"
done
node --check permission-extension.js

# Gates
node tools/verify-permission-unit.mjs     # 23 cases
node tools/verify-subagent-unit.mjs       # 8 cases
node tools/verify-webfetch-unit.mjs       # 9 cases (webfetch + web_search)
node tools/verify-backup-unit.mjs         # 9 cases (PIBK1 encrypted backup: roundtrip/tamper/cross-check)
node tools/verify-git-unit.mjs            # 8 cases (Git panel: porcelain parsing / real-repo loop / native checks)
node tools/verify-quota-unit.mjs            # 6 cases (plan presets / quota endpoint allowlist / parsing)
node tools/verify-schedule-unit.mjs         # 8 cases (scheduler: multi-day / dedupe / busy skip / crash catch-up)
node tools/verify-office-unit.mjs           # 7 cases (OOXML / XXE / PDF tools / runtime script)
node tools/verify-path-unit.mjs            # 7 cases (literal path / zip bomb / local origin)
node tools/verify-browser-unit.mjs          # 7 cases (export escaping / browser scheme allowlist / picker wiring)
node tools/verify-system-unit.mjs           # 7 cases (command allowlist / memory reading / battery estimate flag)
node tools/verify-component-unit.mjs      # 10 cases (optional components and doc conversion)
node tools/verify-governance-unit.mjs     # 6 cases (local governance + hard guards)
node tools/verify-ask-unit.mjs            # 9 cases (ask_user tool)
node tools/verify-pi-runtime.mjs          # Pi runtime self-update: page/JS/bridge/native chain
node tools/verify-keyboard-pos.mjs        # composer position under IME (real chromium, three layouts)
node tools/verify-i18n.mjs               # 8 UI languages: key-set parity + flags in the picker
node tools/verify-app-ts.mjs             # app.ts typecheck + app.js build-drift check
node tools/verify-accent-ink.mjs         # ink colour on the accent fill (stable across colours, 3:1 min)
node tools/governance-engine.test.mjs    # local board/lanes/stop gate
node tools/governance-labels.test.mjs    # human/agent label protocol
node tools/sync-issue-checklist.test.mjs # Issue checklist loop
node tools/verify-governance.mjs          # static governance gate
node tools/check-anti-tamper.mjs          # anti-tamper / core freeze
node tools/verify-pr-governance.mjs       # PR lifecycle (remote parts skipped without PR context)
node tools/verify-webview-ui.mjs          # actually runs the page: headless chromium + fake bridge
node tools/verify-css-vars.mjs           # CSS computed-style snapshot against theme/layout drift
node tools/verify-protocol.mjs           # TS protocol bundle: IIFE / no eval / no import-export
node tools/verify-lint.mjs               # ESLint four base rules + tsc --checkJs
node tools/verify-ui-style.mjs           # Miuix / Material styles x light/dark, measured
node tools/verify-fermix.mjs             # Fermix integration: build script / compat header / pin / compliance
node tools/verify-fmx-abi.mjs           # Fermix JNI pilot: golden ABI header + host contract test (ASan/UBSan)
node tools/verify-doc-tavern.mjs         # Doc Tavern four-role review kit: personas / rubric / SOP / template present
node tools/verify-builtin-skills.mjs     # bundled skills: frontmatter, seeding and prompt pointers for the 6 SKILL.md files
node tools/verify-session-index.mjs      # session search index: CJK two-char hits, incremental re-read, memory budget (real kotlinc run)
node tools/verify-16kb.mjs               # 16 KB page alignment: jniLibs + usr.tar.xz + every PT_LOAD in the APK
node tools/verify-live-updates.mjs       # long-task progress chip: frontend/bridge/notification wiring + must be dismissed
node tools/verify-preview-dock.mjs        # dock must return after preview back (real chromium open/close)
node tools/verify-think-split.mjs         # thinking split per segment: think→tool→think order + per-card summary
node tools/verify-version-update.mjs      # "is there an update" decision: legacy tags must not downgrade (real kotlinc run)

# Gate self-tests: prove the twelve above actually fail when they should
node tools/verify-governance.test.mjs
node tools/check-anti-tamper.test.mjs
node tools/verify-pr-governance.test.mjs
node tools/verify-permission-unit.test.mjs
node tools/verify-subagent-unit.test.mjs
node tools/verify-ask-unit.test.mjs
node tools/verify-pi-runtime.test.mjs
node tools/verify-keyboard-pos.test.mjs
node tools/verify-webview-ui.test.mjs
node tools/verify-css-vars.test.mjs
node tools/verify-protocol.test.mjs
node tools/verify-lint.test.mjs
node tools/verify-16kb.test.mjs
node tools/verify-session-index.test.mjs
node tools/verify-live-updates.test.mjs
node tools/verify-preview-dock.test.mjs
node tools/verify-think-split.test.mjs
node tools/verify-version-update.test.mjs
node tools/verify-ui-style.test.mjs
node tools/verify-governance-unit.test.mjs
node tools/verify-webfetch-unit.test.mjs
node tools/verify-backup-unit.test.mjs
node tools/verify-git-unit.test.mjs
node tools/verify-quota-unit.test.mjs
node tools/verify-office-unit.test.mjs
node tools/verify-path-unit.test.mjs
node tools/verify-browser-unit.test.mjs
node tools/verify-system-unit.test.mjs
node tools/verify-component-unit.test.mjs
node tools/verify-schedule-unit.test.mjs
```

### What `tools/verify-governance.mjs` checks (7 groups)

1. **Governance files and version consistency**: required files exist; `versionCode` increases
   monotonically and `versionName` is not behind the baseline; the baselines in `SECURITY.md` and
   `AGENTS.md` match `build.gradle.kts` exactly; the current version has its own `CHANGELOG.md`
   section with the matching `versionCode`; `permission-extension.js` and `assets/pi-permission.js`
   are byte-identical; both function-level unit tests exist and are called by CI; **every gate must
   ship a `.test.mjs` self-test, and `ci.yml` must actually run it**. **Documentation drift** also
   lives in this group and is aligned mechanically for both READMEs: every gate must appear in the
   verification section, every `tools/*.mjs` path mentioned must exist, the JS line count and the
   `@JavascriptInterface` count in the architecture diagram must equal what the code computes (one
   regex per language, covering full-width and half-width brackets), the table of contents must
   match the level-2 headings one-for-one, the CI table must list every workflow under
   `.github/workflows/`, and every script under `assets/` must appear in CI's `node --check` list.
   A check that only lives in code never makes it onto the page.
2. **Workflow supply chain**: every Action is pinned to a full 40-character commit SHA with the
   corresponding tag in a comment (cross-checked with `git ls-remote --tags`); top-level
   `permissions:` and `timeout-minutes` are mandatory; `pull_request_target` is banned; checkout
   steps must set `persist-credentials: false`.
3. **Binaries and keystores**: no `.apk` / `.zip` / `.pyc` / `.keystore` tracked (the Gradle wrapper
   JAR and `libpty.so` are the two exceptions with sources in-tree); the wrapper JAR matches the
   official distribution SHA-256 and pins Gradle 9.5.0.
4. **Trust boundary**: the tool-confirmation extension is mounted on both the TUI and RPC launch
   paths in `PiService` and is not gated by the `extensions` toggle.
5. **Single source of version truth**: no hard-coded `Pi x.y.z` anywhere under `assets/`; the runtime
   version may only come from `bridge.appInfo()`.
6. **Bridge contract reverse extraction**: every `bridge.*` method called from the page must exist
   as a `@JavascriptInterface` method on the Java side.
7. **Paths never go into CSS selectors**: `querySelector('[x="' + variable + '"]')` fails the gate —
   a backslash in the path produces a broken selector that either matches nothing or throws
   `SyntaxError`.

Groups 5, 6 and 7 have been negative-tested: injecting a probe makes the gate fail and point at the
line, so they are not checks that only ever print "OK".

### Two more gates

- **`tools/check-anti-tamper.mjs`** — 23 protected files frozen in two groups: `gate` (gate scripts,
  workflows, `CODEOWNERS`, `AGENTS.md`, `SECURITY.md`, permission extensions) and `core`
  (`PiService`, `RuntimeInstaller`, `pty.c`, sub-agent and memory extensions). A hash manifest alone
  is not enough — editing the file *and* the manifest together is self-consistent — so in PR context
  it also runs `git diff --name-only base...HEAD`: any protected path in the diff requires the
  `allow-gate-edit` / `allow-core-edit` label.
- **`tools/verify-pr-governance.mjs`** — Conventional Commits title, substantive body (≥60 chars
  after stripping placeholders), blast radius under 120 files / 12000 lines, not more than 25
  commits behind base, no keys or paste-site links, and a `versionCode` change must update
  `SECURITY.md` / `AGENTS.md` / `CHANGELOG.md`.
- **`tools/verify-webview-ui.mjs`** — the five gates above are all static text checks; none of them
  ever executes `app.js`. This one copies `assets/` to a temp dir, **generates** a fake bridge from
  the `@JavascriptInterface` methods in `WebBridge.java` (add a Java method and it follows
  automatically — nothing hand-written), injects a probe, and runs the page in headless chromium.
  It asserts: no uncaught errors, no script blocked by CORS, the 6 required elements exist, the 7
  Java-side callbacks exist, and the bridge was actually called. Takes about 2 seconds.
  Two deliberate choices: it does **not** pass `--allow-file-access-from-files` (Android WebView
  defaults `setAllowFileAccessFromFileURLs` to false, so that flag would let ES modules pass here
  and fail on device — exactly the migration direction we most need to catch), and it asserts that
  things rendered, not merely that nothing threw (a script that silently returns early would
  otherwise pass). Prints SKIP and exits 0 where chromium is not installed.
- **`tools/verify-css-vars.mjs`** — app.css defines 106 global custom properties, and the same
  property gets overwritten later by `body.light`, `body.dark`, `#dock` and friends. Text checks
  cannot tell which value actually wins. This gate runs the page in headless chromium, samples
  `getComputedStyle` on key elements in both light and dark themes, and diffs against
  `tools/css-vars-baseline.json`. Any CSS restructuring, `:root` merge, or token change must keep
  the snapshot stable, so a theme cannot silently change color while all syntax checks pass.
  Prints SKIP and exits 0 where chromium is not installed.
- **`tools/verify-protocol.mjs`** — the TS protocol layer (`tools/ts/`) is bundled by esbuild into a
  single IIFE, `pi-protocol.js`. This gate statically checks the bundle: no `import`/`export` (blocked
  by CORS under file://), no `eval`/`new Function` (CSP has no unsafe-eval), and it really attaches
  `window.piProtocol`. CI also runs strict `tsc`, rebuilds and diffs against the committed bundle
  (editing TS without rebuilding turns it red), and runs 17 reducer/framing unit tests.

### CI

Nine workflows under `.github/workflows/`, each with its own trigger:

| Workflow | Trigger | What it covers |
| --- | --- | --- |
| `ci.yml` | push / PR to `main` | `scripts/ci_router.py` routes first (docs-only PRs take the fast path; unknown paths and `main` pushes fail closed to the full lane), then: script syntax, unit tests, gate self-tests, `gcc -fsyntax-only`, actionlint, the governance gate, the anti-tamper gate; an `android-build` job really runs `assembleRelease` (JDK 21 + `platforms;android-37.0` + `build-tools;37.0.0`); a final `ci-gate` aggregates every result |
| `codeql.yml` | push / PR to `main`, plus weekly | CodeQL scan (javascript-typescript / java-kotlin / python / actions, `build-mode: none`), with a `codeql-gate` job aggregating the matrix into one required check |
| `pr-governance.yml` | PR events (open, edit, sync, reopen, label, ready) | Whether the PR should land (English Conventional title, 简体中文 + Summary, Verification checklist, Related Issues, blast radius, freshness, outbound leaks) |
| `release.yml` | when a Release is published | Verifies the tag's commit is an ancestor of `origin/main` and that the release body carries the SHA-256 and current `versionName` |
| `scorecard.yml` | push to `main`, weekly, branch-protection changes | OpenSSF Scorecard, results on the Security tab |
| `sync-issue-checklist.yml` | after a PR merges into `main` | Checks matching unchecked `- [ ]` Issue tasks from `Check:` / `Done:` / `Checklist:` directives in the PR body |
| `sync-agent-labels.yml` | PR events and Issue comments | 4-Lane mutual-exclusion label controller: whitelisted labels, mutex/protection locks, `/claim` `/blocked` `/unclaim`, controller script only from the default branch |
| `pr-cleanup.yml` | after a PR is merged and closed | Deletes temporary branches, skipping `main`, `release/*`, `spike/*` and fork branches |
| `ci-refresh-open-prs.yml` | after workflow/gate changes land on `main` | Calls update-branch for stale same-repo open PRs with anti-starvation aging, docs/leaf-first priority, and per-run batch cap |
| `pr-auto-merge.yml` | PR lifecycle events | Zero-zizmor same-repo auto-merge gate evaluating `scripts/auto_merge_policy.py` from `main` to enable/revoke squash auto-merge on eligible low-risk PRs |

The cloud `android-build` job has no `usr.tar.xz` (78 MB, distributed via Releases) and no keystore
(gitignored), so its artifact is **unsigned and runtime-free** — a compile check, not an installable
build. Publishable packages are still built locally.

Dependencies are fetched live from Google / Maven Central / the Plugin Portal, and a single network
hiccup can redden the whole run (observed once: the Kotlin plugin reported "not found" while that
version returned 200 from the repository). `assembleRelease` is idempotent, so a failure is retried
once, and the retry must pass `--refresh-dependencies`: Gradle caches the "module does not exist"
verdict too, so without a refresh the second attempt returns the same error in 7 seconds while a
real network build takes 2m30s — that is not a retry. Only a retry that still fails with
dependency-resolution signatures is reported as a network problem; compile errors are reported as
compile errors.

---

## Privacy and security

- Files, sessions, API keys and logs stay in app-private storage. No analytics, no telemetry.
- Network access happens only for: your configured model endpoint, update checks, and package
  installs you run yourself.
- Update checks read the public `releases/latest` endpoint and upload nothing. Downloads accept
  `https://` only, with the host on a GitHub release-domain allowlist, and **every redirect hop is
  re-validated** (at most 5 hops).
- Debug-signed sideload build; get it from this repository's Releases. The app does not verify APK
  signatures — Android itself refuses an install signed by a different key.
- The full trust boundary and threat model are in [SECURITY.md](SECURITY.md).

---

## Known limitations

- First launch extracts ≈ 335 MB; a new `STAMP` triggers a re-extract.
- Scheduled prompts use `AlarmManager` daily and are restored after reboot; battery optimisation can
  delay them by a few minutes.
- Only `arm64-v8a` is packaged.
- The workspace is app-private; `/sdcard` is used only to hand files to you (backup archives,
  downloaded APKs).
- There is no Android 10+ `exec()` workaround: `targetSdk 28` is a deliberate trade-off, at the cost
  of newer system behaviours (such as newer scoped-storage semantics) following the older rules.

---

## Third-party components

Pi is AGPL-3.0-or-later licensed. The runtime also contains Node.js, bash, git (GPLv2), curl (MIT), jq (MIT),
ripgrep, fd, Python, ffmpeg and their dependencies. The UI includes xterm.js (MIT), marked (MIT),
DOMPurify (Apache-2.0 / MPL-2.0), miuix (Apache-2.0, source of the settings design tokens) and OFL fonts.
See [THIRD-PARTY.md](THIRD-PARTY.md), `assets/licenses/` and `assets/fonts/`.

## License

Original code is released under [AGPL-3.0-or-later](LICENSE) starting with v1.7.0
(v1.6.0 and earlier were MIT); copyright and relicensing notes live in [NOTICE.md](NOTICE.md). The v1.7.0 line was first published as GPL-3.0-or-later and is
now AGPL: section 13 extends the copyleft to users who interact with the program over a network,
which matches a local runtime that exposes HTTP/RPC endpoints to other apps and devices, while
still permitting the GPL-3.0 KernelSU-Style-UI-Kit design reference and miuix (Apache-2.0)
settings metrics to be incorporated.
Bundled third-party components keep their own licenses.
