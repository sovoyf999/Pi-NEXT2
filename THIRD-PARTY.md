# Third-party components

Pi-NEXT's original code is AGPL-3.0-or-later licensed (see [LICENSE](LICENSE); v1.6.0 and earlier
were MIT, and the v1.7.0 line moved from GPL-3.0-or-later to AGPL-3.0-or-later so section 13's
network copyleft covers the local runtime's HTTP/RPC endpoints). The app bundles or builds on the following third-party components. Their licenses apply
to those components, not to the original Pi-NEXT code.

## Design references (ported parameters, not copied code)

| Component | License | What was taken |
| --- | --- | --- |
| miuix (compose-miuix-ui) | Apache-2.0 | Settings design tokens ported to CSS: row title 17sp/medium, summary 14sp at 60% ink, 16dp inside padding, card corner 16dp with 12dp outer margin, switch 49×28dp with 20dp thumb (4dp start, 21dp travel), large title 32sp, section label 14sp bold at 28dp/8dp padding, light/dark color scheme values (`top.yukonga.miuix.kmp.theme.Colors`, `TextStyles`, `Switch`, `Card`, `Component`, `TopAppBar`, `SmallTitle`) |
| KernelSU-Style-UI-Kit | GPL-3.0 | MIUI/HyperOS settings structure reference (grouped white cards, large centered title, colored category icons). AGPL-3.0 is a GPL-3.0-compatible copyleft, so GPL-derived design work can be incorporated |
| Material 3 (m3.material.io) | spec (CC-BY-4.0 docs) | M3 shape/typography/motion tokens for the Material style: 28dp dialogs, 16dp cards, 12dp grouped-list inner corners, 56dp list rows, 52×32dp switch with 24dp thumb, emphasized easing cubic-bezier(.2,0,0,1) |
| antigem (sovoyf999/antigem) | GPL-3.0-or-later · Copyright (C) 2026 Santosh Kurmi | Workflow/capability design reference at `d17e8fb`: issue-driven PR decomposition, deterministic gate/test pairing, bilingual collapsible PR metadata, and signed-in URL-safety review heuristics. No code from `antigem` was copied; Pi-NEXT remains AGPL-3.0-or-later (GPLv3 §13 / AGPLv3 §13 compatible). Upstream: https://github.com/sovoyf999/antigem |

## Runtime (included in the release APK, not committed to this repository)

| Component | License | Upstream |
| --- | --- | --- |
| Pi coding agent | MIT | https://pi.dev · https://github.com/earendil-works/pi |
| Node.js | MIT | https://nodejs.org |
| GNU bash | GPL-3.0-or-later | https://www.gnu.org/software/bash/ |
| git | GPL-2.0 | https://git-scm.com |
| curl | MIT-like (curl license) | https://curl.se |
| jq | MIT | https://jqlang.github.io/jq/ |
| ripgrep | MIT / Unlicense | https://github.com/BurntSushi/ripgrep |
| fd | MIT / Apache-2.0 | https://github.com/sharkdp/fd |
| Python 3.14 + pip/ensurepip | PSF-2.0 | https://www.python.org |
| npm / npx | Artistic-2.0 | https://www.npmjs.com |
| FFmpeg / ffprobe | GPL-3.0-or-later (`-buildconf`: `--enable-gpl --enable-version3`, with libass/libbluray) | https://ffmpeg.org · corresponding source available from the Termux build recipes and on request |
| SQLite | Public domain | https://sqlite.org |
| Fermix Stage-1 compiler (`fermix`) | Apache-2.0 / MulanPSL-2.0 (dual, upstream `LICENSE` + `LICENSE-MULAN`) | https://github.com/fermix-lang/fermix @ `1197baaa0d3bd5ddca563224784abd36a0c4bcd3` · compiler/ABI `1.0.0-beta.1`; built from the pure C23 seed (`bootstrap/seed/fermix1.c` + `runtime/fermix_std.c`) by `tools/build-fermix-android.mjs` (pin recorded in `ssot/manifest.json`) |
| Termux packages and their dependencies | respective upstream licenses | https://termux.dev |

The runtime is assembled from a local Termux/cccodroid toolchain (RPATH-relocated for the app's
private prefix); it is not vendored in this repository. See the upstream projects for full license
texts.

## Android app dependencies

| Component | License | Notes |
| --- | --- | --- |
| Jetpack Compose (BOM, UI, Foundation, Material 3, Activity Compose) | Apache-2.0 | Gradle dependencies |
| AndroidX / Kotlin standard library | Apache-2.0 | Gradle dependencies |
| Kyant0 Backdrop and Shapes | Apache-2.0 | `io.github.kyant0:backdrop:1.0.6`, `io.github.kyant0:shapes:1.2.0` |
| AndroidLiquidGlass catalog components (`pi-app/src/main/java/com/kyant/backdrop/catalog/`) | Apache-2.0 | Lift gesture, highlight and bottom-tab helpers adapted from the Kyant0 catalog |

## Web UI assets (included in `pi-app/src/main/assets/`)

| Component | License | Files |
| --- | --- | --- |
| xterm.js | MIT | `xterm.js`, `xterm.css` |
| marked | MIT | `marked.js`; see `licenses/marked-LICENSE` |
| DOMPurify | Apache-2.0 OR MPL-2.0 | `purify.js`; see `licenses/dompurify-LICENSE` |
| Inter, Source Han-derived CJK and Spectral fonts | SIL Open Font License 1.1 | `fonts/`; see `OFL-CC-Text.txt` and `OFL-CCMono.txt` |

## Android system components

The build compiles against the official Android SDK (`compileSdk 37`). Android is a trademark of
Google LLC; the SDK is not redistributed in this repository.