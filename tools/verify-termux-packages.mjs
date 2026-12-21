// Termux 扩展包门禁：清单完整、必装/可选分组、依赖闭合、等长前缀别名可成立。
//
// 这条门禁盯的是「装不上 / 装坏」两类问题：
//   - 清单里任何一项 URL 不是 https、sha256 不是 64 位十六进制、依赖指向不存在的 id，
//     都会让安装链路在运行时才失败 → 这里提前拦；
//   - 可选包之间不能互相依赖（必装基础库必须兜住可选包的所有依赖）；
//   - 前缀重写靠「等长别名」：/data/data/com.termux/files (27) 必须与应用别名同长，
//     且 build.gradle.kts 的 applicationId 长度要放得下补位段。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const KT = path.join(root, "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt");
const BRIDGE = path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java");
const GRADLE = path.join(root, "pi-app/build.gradle.kts");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra).slice(0, 400) : "")); }
}

const FROM_FILES = "/data/data/com.termux/files";
const ID_RE = /^[a-z0-9][a-z0-9+.-]{0,63}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const BASE = "https://mirrors.tuna.tsinghua.edu.cn/termux/apt/termux-main/";

// ---- 1. 清单结构 ----
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(ASSETS, "termux-packages.json"), "utf8"));
} catch (e) {
  chk("manifest_parses", false, String(e && e.message));
}
if (manifest) {
  chk("manifest_groups", Array.isArray(manifest.required) && Array.isArray(manifest.optional),
    Object.keys(manifest));
  const req = Array.isArray(manifest.required) ? manifest.required : [];
  const opt = Array.isArray(manifest.optional) ? manifest.optional : [];
  chk("required_nonempty", req.length > 0, req.length);
  chk("optional_nonempty", opt.length > 0, opt.length);

  const all = [...req, ...opt];
  const ids = new Set();
  let dup = false;
  for (const e of all) { if (ids.has(e.id)) dup = true; ids.add(e.id); }
  chk("ids_unique", !dup);

  const badId = all.filter((e) => !ID_RE.test(String(e.id || "")));
  chk("ids_valid", badId.length === 0, badId.map((e) => e.id).slice(0, 5));

  const badUrl = all.filter((e) => !/^https:\/\//i.test(String(e.url || "")) || /[\s"'<>\\]/.test(String(e.url || "")));
  chk("urls_https", badUrl.length === 0, badUrl.map((e) => e.id).slice(0, 5));
  const badBase = all.filter((e) => !String(e.url || "").startsWith(BASE));
  chk("urls_from_tuna_mirror", badBase.length === 0, badBase.map((e) => e.id).slice(0, 5));

  const badSha = all.filter((e) => !SHA_RE.test(String(e.sha256 || "")));
  chk("sha256_format", badSha.length === 0, badSha.map((e) => e.id).slice(0, 5));

  const badSize = all.filter((e) => !(Number(e.size) > 0));
  chk("sizes_positive", badSize.length === 0, badSize.map((e) => e.id).slice(0, 5));

  const urlSet = new Set();
  let urlDup = false;
  for (const e of all) { if (urlSet.has(e.url)) urlDup = true; urlSet.add(e.url); }
  chk("urls_unique", !urlDup);

  const unknown = [];
  for (const e of all) {
    for (const d of (e.requires || [])) {
      if (!ids.has(d)) unknown.push(e.id + "->" + d);
      if (d === e.id) unknown.push(e.id + "->self");
    }
  }
  chk("requires_resolve", unknown.length === 0, unknown.slice(0, 5));

  const reqIds = new Set(req.map((e) => e.id));

  // 可选包之间可以互相依赖（大模块的依赖落在别的可选模块里），但不能成环：
  // 成环的话 tplan 的拓扑排序会把环里的包排在依赖前面，装到一半报「请先安装依赖」。
  {
    const graph = Object.create(null);
    for (const e of [...req, ...opt]) graph[e.id] = (e.requires || []).slice();
    const mark = Object.create(null);
    let cyc = null;
    const dfs = (n) => {
      if (cyc) return;
      if (mark[n] === 1) { cyc = n; return; }
      if (mark[n] === 2) return;
      mark[n] = 1;
      for (const d of (graph[n] || [])) dfs(d);
      mark[n] = 2;
    };
    for (const id of Object.keys(graph)) dfs(id);
    chk("requires_acyclic", !cyc, cyc);
  }

  const CATS = new Set(["cli", "editor", "archive", "net", "data", "build",
    "cc", "android", "gpu", "media", "lang-go", "lang-node", "lang-rust",
    "lang-python", "lang-jvm", "lang-php", "lang-erlang", "lang-lisp",
    "lang-modern", "lang-retro", "haskell"]);
  const badCat = opt.filter((e) => !CATS.has(e.cat));
  chk("optional_cats_valid", badCat.length === 0, badCat.map((e) => e.id).slice(0, 5));

  // 必装组里每个包自身的 requires 也只能指向必装组（闭包自洽）
  const reqBad = [];
  for (const e of req) for (const d of (e.requires || [])) if (!reqIds.has(d)) reqBad.push(e.id + "->" + d);
  chk("required_closure_self_contained", reqBad.length === 0, reqBad.slice(0, 5));
}

// ---- 2. 等长别名不变式 ----
chk("from_prefix_27_bytes", Buffer.byteLength(FROM_FILES, "utf8") === 27);
{
  const g = fs.readFileSync(GRADLE, "utf8");
  const m = g.match(/applicationId\s*=\s*"([^"]+)"/);
  const pkg = m ? m[1] : "";
  chk("applicationId_parsed", !!pkg, pkg);
  if (pkg) {
    const prefix = "/data/data/" + pkg + "/";
    const padLen = FROM_FILES.length - prefix.length;
    chk("alias_pad_room", padLen >= 1, { pkg, padLen });
    const alias = prefix + "x".repeat(Math.max(0, padLen));
    chk("alias_same_length", alias.length === FROM_FILES.length, { alias, len: alias.length });
  }
}
{
  const kt = fs.readFileSync(KT, "utf8");
  chk("kt_from_prefix_matches", kt.includes('"/data/data/com.termux/files"'));
  chk("kt_alias_symlink", /createSymbolicLink/.test(kt));
  chk("kt_rejects_length_mismatch", /from\.size != to\.size/.test(kt));
  // 运行时解包必须纯 Java：ProcessBuilder 调 /system/bin/tar 在 shell 里能跑，
  // 但在应用进程（untrusted_app 域）里必然失败 —— 曾因此让首次启动直接起不来。
  const ri = fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt"), "utf8");
  const codeOnly = ri.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  chk("installer_no_external_tar", !/ProcessBuilder\s*\([^)]*tar/.test(codeOnly) &&
    !/"\/system\/bin\/tar"/.test(codeOnly), "运行时解包不能依赖系统 tar");
  chk("installer_uses_java_xz", /XZInputStream/.test(codeOnly) && /org\.tukaani\.xz/.test(ri));
  chk("installer_verifies_node", /bin\/node/.test(codeOnly) && /RuntimeException|IOException/.test(codeOnly));
  chk("kt_verifies_sha", /MessageDigest\.getInstance\("SHA-256"\)/.test(kt));
  chk("kt_handles_symlinks", /type == '2'/.test(kt));
  chk("kt_per_id_workdir", /termux-pkg-\$id/.test(kt));
  chk("kt_records_files", /\.put\("files", filesArr\)/.test(kt));
}

// ---- 3. 桥接与面板接线 ----
{
  const br = fs.readFileSync(BRIDGE, "utf8");
  for (const n of ["termuxList", "termuxInstall", "termuxRemove"]) {
    chk("bridge_" + n, new RegExp("@JavascriptInterface\\s*(?:@[\\w.]+\\s*)*public\\s+[\\w<>[\\].]+\\s+" + n + "\\s*\\(").test(br), n);
  }
  chk("bridge_progress_cb", br.includes('"piTermuxProgress"'));
  chk("bridge_result_cb", br.includes('"piTermuxResult"'));
}
{
  const p = fs.readFileSync(path.join(ASSETS, "components-panel.js"), "utf8");
  chk("panel_termux_section", p.includes("Termux 扩展库"));
  chk("panel_tabs", p.includes("cl-tabs") && p.includes("文档与 OCR"));
  chk("panel_cat_modules", p.includes("TCAT_ORDER") && p.includes("command") === false && p.includes("命令行增强"));
  chk("panel_install_all", /function tinstallAll\(/.test(p) && /function tinstallGroup\(/.test(p));
  chk("panel_termux_progress", p.includes("window.piTermuxProgress"));
  chk("panel_termux_result", p.includes("window.piTermuxResult"));
  chk("panel_dep_chain", /function tplan\(/.test(p) && /function tinstallChain\(/.test(p));
  chk("panel_one_click_required", p.includes("badge: '必装'") && /function tinstallGroup\(/.test(p));
  // 必装闸门：判据必须真的逐个检查必装包；启动流程必须等面板脚本就绪再判。
  // 用户实测「没装常用库还是进去了」——闸门在面板脚本执行前就判了 undefined。
  chk("panel_gate_fn", /window\.piRequiredReady\s*=/.test(p) && /function tRequiredReady\(/.test(p));
  chk("panel_gate_blocks_close", /tGate && !tRequiredReady\(\)/.test(p));
  const appJs = fs.readFileSync(path.join(ASSETS, "app.js"), "utf8");
  chk("app_gate_waits_for_panel", /gateCheck/.test(appJs) && /setTimeout\(gateCheck/.test(appJs),
    "启动闸门必须轮询等待面板脚本就绪");
  chk("app_gate_opens_locked_sheet", /welcomeOpenComponents\(true\)/.test(appJs)
    && /piOpenComponents\(!!gate\)/.test(appJs),
    "闸门必须从欢迎页锁定组件库，不能绕过");
  // 检查更新：已装与清单版本不一致要能列出来，且更新走「先卸再装」
  chk("panel_update_check", /function tstale\(/.test(p) && /function tcheckUpdates\(/.test(p));
  chk("panel_update_reinstall", /pendingUpd\[id\]/.test(p));
  // 扩展页三栏 + 市场
  const extHtml = fs.readFileSync(path.join(ASSETS, "index.html"), "utf8");
  chk("ext_three_tabs", (extHtml.match(/data-exttab=/g) || []).length === 3, "技能/插件/MCP 三个 tab");
  chk("ext_market_entry", /id="extMarket"/.test(extHtml));
  chk("ext_market_impl", /function openExtMarket\(/.test(appJs) && /EXT_MARKET/.test(appJs));
  // 动画：切 tab 不许再强制同步布局；抽屉内容要在动画后填
  chk("no_forced_layout_on_tab", !/void chatEl\.offsetWidth/.test(appJs)
    && !/target\.offsetWidth/.test(appJs) && !/blob\.offsetWidth/.test(appJs),
    "切 tab 不得读 offsetWidth 强制重排");
  chk("dock_cached_index", /data-index="0"/.test(extHtml) && /getAttribute\('data-index'\)/.test(appJs));
  chk("drawer_defers_list", /requestAnimationFrame\(function \(\) \{\s*requestAnimationFrame/.test(appJs));
  chk("compositor_only_anim", /contain: layout paint/.test(fs.readFileSync(path.join(ASSETS, "app.css"), "utf8")));
  const css = fs.readFileSync(path.join(ASSETS, "app.css"), "utf8");
  chk("css_req_details", css.includes(".t-req-details"));
  const html = fs.readFileSync(path.join(ASSETS, "index.html"), "utf8");
  chk("html_loads_panel", html.includes('src="components-panel.js"'));
  // 本轮修复的门禁：会话目录名跟随标题 / 产出文件从工作目录直读 / 欢迎页闸门
  chk("task_name_unified", /function syncTaskName\(/.test(appJs) && /bridge\.syncTaskName\(/.test(appJs)
    && /syncTaskName\(slot, String\(ev\.args\.name\)\)/.test(appJs),
    "目录名必须同时更新会话标题和侧栏路径");
  chk("artifact_fs_scan", /function scanTurnArtifacts\(/.test(appJs) && /recentTaskFiles\(/.test(appJs)
    && /scanTurnArtifacts\(renderSlot\)/.test(appJs),
    "产出文件必须扫工作目录，不能只猜命令文本");
  chk("artifact_cjk_noext", /var bare = \/.*一-鿿/.test(appJs), "命令解析必须支持中文名");
  chk("bridge_recent_task_files", /recentTaskFiles\(final int slot, final long since\)/.test(fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8")));
  chk("bridge_sync_task_name", /syncTaskName\(final int slot, final String rawName\)/.test(fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8")));
  chk("welcome_libs_gate", /function requiredLibsReady\(/.test(appJs) && /welcomePrimary[\s\S]*requiredLibsReady\(\)/.test(appJs)
    && /welcomeGo\(3\)/.test(appJs), "欢迎页第 4 步必须拦住必装库");
  chk("no_legacy_gate_callback", !/piGateCleared/.test(appJs), "不再用组件库回调绕过欢迎页闸门");
  // xz 解包不许再依赖运行时自带的 Python：Python 本身就在必装库里，
  // 「装库要 Python、Python 要装库」是死锁（用户实测只看到「缺少 Python，无法解压 .xz」）。
  const tp = fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/TermuxPackages.kt"), "utf8");
  // 去掉注释再判：注释里会提到「以前靠 Python」，那不是代码。
  const tpCode = tp.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  chk("termux_xz_in_process", /org\.tukaani\.xz\.XZInputStream/.test(tpCode)
    && !/bin\/python3/.test(tpCode) && !/缺少 Python/.test(tpCode),
    "Termux 包必须用 XZ for Java 在进程内解，不能依赖必装库里的 Python");
  // 组件库按钮文案不能被 42vw 的省略号截掉（截图里「全部安装 · 226 个 · …」）
  chk("comp_chip_not_clipped", /\.comp-actions \.chip \{[^}]*max-width: none/.test(css),
    "组件库操作按钮要放开 max-width，数量不能被截断");
  // 设置二级页不许重复显示分类标题；权限档位标签要走 extras.js 的统一判据
  chk("subpage_no_dup_section", /subpage-hide-sec/.test(appJs) && /subpage-hide-sec/.test(css));
  chk("perm_level_refresh_unified", /window\.piRefreshPermLevel\s*=/.test(fs.readFileSync(path.join(ASSETS, "extras.js"), "utf8"))
    && /piRefreshPermLevel/.test(appJs)
    && !/setPermLevels/.test(appJs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")),
    "权限档位标签只能由 piRefreshPermLevel 刷新，不能指向不存在的 setPermLevels");
  // 组件库卡死的根因：进度回调重建整页 DOM。必须改成就地更新。
  const panel = fs.readFileSync(path.join(ASSETS, "components-panel.js"), "utf8");
  chk("termux_progress_no_rebuild", /function tpatchProgress\(/.test(panel)
    && /if \(!tpatchProgress\(e\.id\)\)/.test(panel),
    "进度回调只能就地更新进度条，不能 render() 重建整页");
  chk("termux_render_throttled", /function renderNow\(\)/.test(panel)
    && /renderPending/.test(panel),
    "render 必须合并同一帧内的多次请求");
  chk("termux_close_while_installing", /var installing = !!tcurrent/.test(panel)
    && /tGate && !installing && !tRequiredReady\(\)/.test(panel),
    "安装进行中必须允许关闭组件库");
  // 下载提速：并行预取 + 稀疏进度回调
  chk("termux_prefetch_parallel", /fun prefetch\(ids: List<String>\)/.test(tpCode)
    && /Math\.min\(4, queue\.size\)/.test(tpCode),
    "整条队列要并行预取，不能串行握手");
  chk("termux_prefetch_bridged", /termuxPrefetch\(/.test(fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8"))
    && /termuxPrefetch/.test(panel));
  // 欢迎页不许有「跳过」：有它闸门就形同虚设
  chk("welcome_no_skip", !/wSkip/.test(fs.readFileSync(path.join(ASSETS, "index.html"), "utf8"))
    && !/wSkip/.test(appJs),
    "欢迎页不能有跳过按钮，必装库没装齐就不该进主界面");
  // 竞态：预取和安装以前共用 cache/termux-pkg-$id 且各自 deleteTree →
  // 用户实测 openssl.deb ENOENT、装到第 9 个就断。预取必须用独立目录，
  // 且只写 .part 再改名，绝不碰安装目录。
  const prefetchBody = (() => {
    const i = tpCode.indexOf("fun prefetch(");
    if (i < 0) return "";
    const j = tpCode.indexOf("private object NoopListener", i);
    return tpCode.slice(i, j > i ? j : i + 4000);
  })();
  chk("termux_prefetch_separate_dir", /PREFETCH_DIR|\"termux-prefetch\"/.test(tpCode)
    && /prefetchDir\(\)/.test(tpCode)
    && !/deleteTree\(work\)/.test(prefetchBody)
    && !/termux-pkg-/.test(prefetchBody),
    "预取必须使用独立缓存目录，不能和安装工作目录共用并互相删除");
  chk("termux_prefetch_atomic", /\.deb\.part/.test(tpCode) && /renameTo\(deb\)/.test(tpCode),
    "预取要先写 .part、校验 SHA 后再原子改名");
  chk("termux_prefetch_skips_running", /if \(running\.containsKey\(id\)\) continue/.test(tpCode),
    "预取必须跳过正在安装的包");
  // 下载源选择 + 测速
  {
    const m = manifest || {};
    const mirrors = Array.isArray(m.mirrors) ? m.mirrors : [];
    chk("mirrors_ok", mirrors.length >= 2
      && mirrors.every((x) => typeof x.id === "string" && /^[a-z0-9-]+$/.test(x.id)
        && typeof x.name === "string" && x.name.length > 0
        && /^https:\/\//.test(String(x.base || "")) && String(x.base).endsWith("/")),
      mirrors.map((x) => x.id));
    chk("mirrors_default_tuna", mirrors.length > 0 && mirrors[0].id === "tuna"
      && mirrors[0].base === BASE, "默认下载源必须是清华源且与清单前缀一致");
    chk("mirrors_unique_ids", new Set(mirrors.map((x) => x.id)).size === mirrors.length);
  }
  chk("termux_mirror_rewrite", /fun mirrorUrl\(/.test(tpCode) && /TUNA_BASE/.test(tpCode)
    && /download\(mirrorUrl\(/.test(tpCode),
    "下载必须走当前选中的镜像源（mirrorUrl），默认清华");
  const bridgeSrc = fs.readFileSync(BRIDGE, "utf8");
  chk("termux_mirror_bridge", /public String termuxMirrors\(\)/.test(bridgeSrc)
    && /public String termuxSetMirror\(/.test(bridgeSrc)
    && /public void termuxSpeedTest\(\)/.test(bridgeSrc),
    "WebBridge 必须有 termuxMirrors / termuxSetMirror / termuxSpeedTest");
  chk("termux_mirror_ui", /function tmirrorCard\(/.test(panel)
    && /window\.piMirrorSpeed\s*=/.test(panel)
    && /termuxSpeedTest/.test(panel) && /\.cl-mirror-item/.test(css),
    "组件库必须有下载源选择与测速界面");
  // 欢迎页三个功能块的直角 bug：浅色规则曾把 .w-feature 套进 .w-card 的
  // box-shadow（而 .w-feature 没有圆角）→ 三个直角方框。现在 .w-feature 自己圆角。
  chk("welcome_feature_radius", /\.w-feature \{[^}]*border-radius:\s*18px/.test(css)
    && !/html body #welcome \.w-card,\s*\n\s*html body #welcome \.w-feature,/.test(css),
    "欢迎页三个功能块必须是圆角玻璃块，不能再吃到没有圆角的卡片投影");
  // 失败/结束时都要收掉前台通知，不能把「正在安装组件」永远挂在通知栏
  chk("termux_endbatch_on_fail", /e\.ok === false[\s\S]{0,400}termuxEndBatch/.test(panel),
    "安装失败路径也必须调用 termuxEndBatch");
  chk("termux_endbatch_on_success", /tqueue\.length === 0 && tbusy\.length === 0[\s\S]{0,200}termuxEndBatch/.test(panel),
    "队列装完最后一包也要调用 termuxEndBatch");
  // ghc 的 data.tar 单条目 797 MB、总量 2.81 GB、条目 19318 个：
  // 下载上限 512 MB 不能再拿来当单条目上限，三档限额要分别抬到实测值之上。
  const limit = (name) => {
    const m = tpCode.match(new RegExp(name + " = ([\\dL \\*]+)"));
    if (!m) return 0;
    const bytes = m[1].split("*").reduce((a, p) => a * Number(p.trim().replace("L", "")), 1);
    return bytes / (1024 * 1024 * 1024);
  };
  chk("termux_big_pkg_limits", limit("MAX_ENTRY") >= 1 && limit("MAX_UNPACKED") >= 4
    && /MAX_ENTRIES = 100000/.test(tpCode)
    && /size > MAX_ENTRY/.test(tpCode)
    && !/size > MAX_DOWNLOAD\)\s*throw IllegalStateException\("单个条目过大/.test(tpCode),
    "ghc 等大包必须按实测放宽单条目/总解压/条目数上限");
  // 首页装一半进去又说没装：升级时 .ready 还是旧 STAMP，startRpc 里的
  // install() 会 deleteRec(usr) 把刚装的包全删。必须在 App 启动时预热，
  // 前端等 runtimeReady 再判必装库，安装队列也要等运行时就绪。
  const ri = fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/RuntimeInstaller.kt"), "utf8");
  const svc = fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/PiService.kt"), "utf8");
  const act = fs.readFileSync(path.join(root, "pi-app/src/main/java/dev/pidesktop/MainActivity.kt"), "utf8");
  chk("runtime_warmup_on_create", /Thread\(\{[\s\S]{0,900}RuntimeInstaller\.ensure\(applicationContext/.test(act)
    && /"pi-runtime-prep"/.test(act), "启动时必须后台预热 RuntimeInstaller");
  chk("runtime_serialized_ensure", /fun ensure\(context: Context, progress: Progress\): File = synchronized\(lock\)/.test(ri)
    && /RuntimeInstaller\.ensure\(this, this\)/.test(svc),
    "启动预热与 startRpc 必须共用串行 ensure，禁止并发 deleteRec(usr)");
  chk("runtime_ready_gate", /public boolean runtimeReady\(\)/.test(bridgeSrc)
    && /RuntimeInstaller\.isReady\(host\)/.test(bridgeSrc)
    && /bridge\.runtimeReady\(\)/.test(appJs)
    && /展开运行时/.test(appJs)
    && /runtimeReady/.test(panel),
    "前端闸门必须等运行时就绪，组件库安装也要等运行时");
  // 解包不能停在 0：解包/前缀重写/合并三阶段都必须持续回调进度；
  // 前缀重写改为流式，不能再 readBytes() 整文件（ghc 247 MB 文件会 OOM，
  // >256 MB 的 .p.a 以前还被静默跳过）。
  chk("termux_unpack_progress", /unpackDeb\(deb, stage, id\) \{ done ->/.test(tpCode)
    && /listener\.progress\(id, "extract", 0, 0, fmtBytes\(done\)\)/.test(tpCode)
    && /if \(total >= nextReport\)/.test(tpCode)
    && /rewritePrefix\(stage, alias\) \{ done, total ->/.test(tpCode)
    && /mergeTree\(stage, usrDir\(context\)\) \{ done, total ->/.test(tpCode),
    "解包/重写/合并必须持续上报进度，不能卡在 0");
  chk("termux_rewrite_streaming", !/f\.readBytes\(\)/.test(tpCode)
    && !/256L \* 1024 \* 1024/.test(tpCode)
    && /private fun rewriteFilePrefix\(/.test(tpCode)
    && /RandomAccessFile\(f, "rw"\)/.test(tpCode),
    "前缀重写必须流式分块，不能整文件读内存或跳过 256 MB 以上文件");
  // 安装队列去重 + 进度文案去重 + 全装完不残留进度条
  chk("termux_queue_dedupe", /instNow\[id0\]/.test(panel)
    && /if \(id0 === tcurrent \|\| tbusy\.indexOf\(id0\) >= 0\) continue;\s*if \(tqueue\.indexOf\(id0\) >= 0 \|\| addedIds\.indexOf\(id0\) >= 0\) continue;/.test(panel),
    "重复点全部安装不能把同一个包排两遍（否则全装完还显示下载进度）");
  chk("termux_progress_text_dedupe", /function tprogressText\(p\)/.test(panel)
    && /extra === label \|\| extra === String\(p\.phase/.test(panel)
    && !/tphaseText\(p\.phase\) \+ \(p\.total > 0/.test(panel),
    "阶段名和 message 相同不能显示两遍（合并到运行时 合并到运行时）");
  chk("termux_no_stale_progress", /pendingN > 0 && tcurrent && tbusy\.indexOf\(tcurrent\) >= 0/.test(panel)
    && /tprogress = \{\}/.test(panel),
    "全部装完后不能再显示下载进度条");
  chk("termux_update_all", /function tUpdNext\(\)/.test(panel)
    && /tUpdQueue = stale\.map/.test(panel)
    && /if \(plan\.length\) tqueuePush\(plan\);\s*tUpdNext\(\);/.test(panel),
    "检查更新的多个包要逐个卸+装到完，不能只更新第一个");
  // 组件库弹窗圆角：will-change 会把固定弹层提成合成层，Android WebView
  // 在 overflow:auto 下丢掉 border-radius；去掉 will-change 并用统一弹层圆角。
  const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, "");
  chk("comp_sheet_radius", /#compSheet \{[^}]*border-radius: var\(--radius-sheet, 26px\) var\(--radius-sheet, 26px\) 0 0/.test(cssCode)
    && !/#drawer, #compSheet, #settingsSheet/.test(cssCode)
    && !/#compSheet[^{\n]*\{[^}]*will-change/.test(cssCode),
    "组件库弹窗必须保持圆角，不能被 will-change 合成层吃掉");
  // 消息操作行：圆形按钮 flex 压缩后变椭圆、图标跟着被挤小
  chk("msg_act_no_shrink", /\.msg-actions \{[^}]*flex-wrap: wrap/.test(css)
    && /\.msg-act \{[^}]*flex: 0 0 auto/.test(css)
    && /\.msg-act\.has-label \{[^}]*flex: 0 0 auto/.test(css)
    && /\.msg-act\.has-label \.icon \{[^}]*width: 17px/.test(css),
    "操作行按钮和胶囊不能被 flex 压扁，图标保持原尺寸");
  // 会话结束仍在运行中：get_state 明确 isStreaming=false 时必须清掉本地残留状态；
  // agent_settled 任何一步抛错也要在 finally 里收尾。
  const gsBlock = appJs.slice(appJs.indexOf("case 'get_state':"), appJs.indexOf("case 'get_available_models':"));
  chk("state_reconcile_not_streaming", /if \(d\.isStreaming\)/.test(gsBlock)
    && /else if \(S\.streaming \|\|/.test(gsBlock)
    && /setSendStop\(false, stslot\)/.test(gsBlock)
    && /settleToolCards\(slots\[stslot\], false\)/.test(gsBlock),
    "get_state 返回 isStreaming=false 时必须清掉「干活中」和停止按钮");
  const asBlock = appJs.slice(appJs.indexOf("case 'agent_settled':"), appJs.indexOf("case 'message_start':"));
  chk("agent_settled_finally", /var settledOk = false/.test(asBlock)
    && /try \{/.test(asBlock) && /finally \{/.test(asBlock)
    && /if \(!settledOk\)/.test(asBlock)
    && /setSendStop\(false, slot\)/.test(asBlock),
    "agent_settled 收尾必须有 finally 兜底，不能把界面留在干活中");
  chk("message_end_reconcile", /stopR && stopR !== 'toolUse'[\s\S]{0,220}get_state/.test(appJs),
    "模型 stop 收尾后要主动 get_state 对账，agent_settled 丢失也能停下");
}

console.log(fail ? `FAILED ${fail} / ${pass + fail}` : `ok termux-packages gate: ${pass} checks`);
process.exit(fail ? 1 : 0);
