// 组件管理器契约门禁：清单校验、sha256/https 规则、Zip Slip 路径、
// 解压预算、状态文案；Kotlin 安装器与前端接线机械点名。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(
  fs.readFileSync(path.join(root, "pi-app/src/main/assets/components-core.js"), "utf8"), sandbox);
const cc = sandbox.PiComponentCore;
assert.ok(cc && typeof cc.normalizeManifest === "function", "components-core.js 必须挂 PiComponentCore");

function read(rel) {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
}
let passed = 0;

const SHA = "a".repeat(64);
const good = (over) => Object.assign({
  id: "pandoc", name: "Pandoc", desc: "", version: "1.0.0",
  url: "https://example.com/p.tgz", sha256: SHA, size: 1000, bin: "pandoc", requires: [],
}, over);

// 1. 清单校验：合法项通过，缺 https / sha256 不对 / id 不合法都拒绝
{
  const ok = cc.normalizeManifest({ components: [good({})] });
  assert.equal(ok.ok, true, "合法清单应通过");
  assert.equal(ok.components.length, 1);
  assert.equal(ok.components[0].id, "pandoc");
  assert.equal(cc.normalizeManifest({ components: [good({ url: "http://x/y" })] }).ok, false, "http 必须拒绝");
  assert.equal(cc.normalizeManifest({ components: [good({ url: "ftp://x/y" })] }).ok, false, "ftp 必须拒绝");
  assert.equal(cc.normalizeManifest({ components: [good({ sha256: "ABC" })] }).ok, false, "短 sha 必须拒绝");
  assert.equal(cc.normalizeManifest({ components: [good({ sha256: "A".repeat(64) })] }).ok, true,
    "大写 sha 应被规整为小写后通过");
  assert.equal(cc.normalizeManifest({ components: [good({ sha256: "z".repeat(64) })] }).ok, false,
    "非十六进制 sha 必须拒绝");
  assert.equal(cc.normalizeManifest({ components: [good({ id: "../etc" })] }).ok, false, "路径式 id 必须拒绝");
  assert.equal(cc.normalizeManifest({ components: [good({ id: "Pandoc" })] }).ok, false, "大写 id 必须拒绝");
  assert.equal(cc.normalizeManifest({ components: [good({ id: "" })] }).ok, false, "空 id 必须拒绝");
  assert.equal(cc.normalizeManifest({}).ok, false, "缺 components 必须拒绝");
  assert.equal(cc.normalizeManifest([]).ok, false, "数组不是清单");
  passed++;
}

// 2. 重复 id 与缺失依赖
{
  assert.equal(cc.normalizeManifest({ components: [good({}), good({})] }).ok, false, "重复 id 必须拒绝");
  const dep = cc.normalizeManifest({ components: [good({ id: "tessdata", requires: ["tesseract"] })] });
  assert.equal(dep.ok, false, "依赖不在清单里必须拒绝");
  const okDep = cc.normalizeManifest({ components: [
    good({ id: "tesseract", requires: [] }),
    good({ id: "tessdata", requires: ["tesseract"] }),
  ] });
  assert.equal(okDep.ok, true, "依赖齐全应通过");
  assert.equal(cc.normalizeManifest({ components: [good({ requires: ["pandoc"] })] }).ok, false,
    "不能依赖自己");
  passed++;
}

// 3. Zip Slip：绝对路径、`..`、反斜杠、盘符、空段、NUL 一律拒绝
{
  for (const bad of ["/etc/passwd", "\\windows\\x", "C:/x", "a/../../b", "../x", "a//b",
    "a/./b", "a\u0000b", "", "a/b/"]) {
    assert.equal(cc.safeEntryPath(bad), null, "必须拒绝：" + JSON.stringify(bad));
  }
  assert.equal(cc.safeEntryPath("./bin/pandoc"), "bin/pandoc", "./ 前缀应剥掉");
  assert.equal(cc.safeEntryPath("bin/pandoc"), "bin/pandoc");
  assert.equal(cc.safeEntryPath("share/pandoc/templates/x.latex"), "share/pandoc/templates/x.latex");
  assert.equal(cc.safeEntryPath("x".repeat(2000)), null, "超长路径必须拒绝");
  passed++;
}

// 4. 解压预算：条目数、总量、压缩比
{
  assert.equal(cc.checkExtractBudget(10, 1000, 1000).ok, true);
  assert.equal(cc.checkExtractBudget(cc.LIMITS.maxEntries + 1, 0, 0).ok, false, "条目数超限");
  assert.equal(cc.checkExtractBudget(1, cc.LIMITS.maxTotalBytes + 1, 1e12).ok, false, "总量超限");
  assert.equal(cc.checkExtractBudget(1, 1e9, 1000).ok, false, "压缩比异常（炸弹）");
  assert.equal(cc.checkExtractBudget(1, 100000, 100000).ok, true, "正常压缩比应通过");
  assert.equal(cc.checkEntrySize(cc.LIMITS.maxEntryBytes + 1).ok, false, "单条目超限");
  assert.equal(cc.checkEntrySize(-1).ok, false, "负数大小必须拒绝");
  assert.equal(cc.checkEntrySize(1024).ok, true);
  passed++;
}

// 5. 状态文案与依赖
{
  const e = good({ version: "2.0.0" });
  assert.equal(cc.stateText(e, {}, []), "未安装");
  assert.equal(cc.stateText(e, { pandoc: { version: "2.0.0" } }, []), "已安装");
  assert.match(cc.stateText(e, { pandoc: { version: "1.0.0" } }, []), /可更新/);
  assert.equal(cc.stateText(e, {}, ["pandoc"]), "安装中…");
  // 跨 realm 的数组不是同一个 Array 构造器，deepEqual 会因原型不同而失败，逐项断言。
  const miss = cc.missingDeps(good({ requires: ["tesseract"] }), {});
  assert.equal(miss.length, 1);
  assert.equal(miss[0], "tesseract");
  assert.equal(cc.missingDeps(good({ requires: ["tesseract"] }), { tesseract: {} }).length, 0);
  assert.equal(cc.formatSize(2048), "2 KB");
  passed++;
}

// 6. 真实清单可被解析，且每一项都通过校验
{
  const raw = read("pi-app/src/main/assets/components.json");
  assert.ok(raw, "缺少 components.json");
  const m = cc.normalizeManifest(JSON.parse(raw));
  assert.equal(m.ok, true, "内置清单必须通过校验：" + (m.error || ""));
  assert.ok(m.components.length >= 1);
  for (const c of m.components) {
    assert.match(c.sha256, /^[0-9a-f]{64}$/, c.id + " 的 sha256");
    assert.match(c.url, /^https:\/\//, c.id + " 的 url");
  }
  passed++;
}

// 7. Kotlin 安装器机械点名：校验、预算、路径、暂存目录、登记表
{
  const kt = read("pi-app/src/main/java/dev/pidesktop/ComponentInstaller.kt");
  assert.ok(kt, "缺少 ComponentInstaller.kt");
  for (const needle of ["MessageDigest.getInstance(\"SHA-256\")", "safePath", "checkRatio",
    ".staging", "installed.json", "publishTessdata", "MAX_ENTRIES", "deleteTree",
    "setExecutable", "renameTo"]) {
    assert.ok(kt.includes(needle), "ComponentInstaller.kt 缺少：" + needle);
  }
  // 哈希不符时必须删掉下载文件，不留落地
  assert.match(kt, /SHA-256 校验失败/);
  assert.match(kt, /tmp\.delete\(\)/);
  // 符号链接条目必须跳过（tar 里的 '2' 类型）
  assert.ok(kt.includes("MAX_RATIO"), "缺少压缩比上限");
  // tar/zip 的目录条目名带尾斜杠，必须在安全校验前剥掉，否则 pandoc 等包必失败。
  assert.ok(/type\s*==\s*'5'[\s\S]{0,120}trimEnd\('\/'\)/.test(kt),
    "tar 目录条目必须先去掉尾斜杠再校验路径");
  assert.ok(/e\.isDirectory[\s\S]{0,160}trimEnd\('\/'\)/.test(kt),
    "zip 目录条目必须先去掉尾斜杠再校验路径");
  passed++;
}

// 8. 执行层机械点名：工作区路径校验、白名单参数、超时
{
  const kt = read("pi-app/src/main/java/dev/pidesktop/OfficeRunner.kt");
  assert.ok(kt, "缺少 OfficeRunner.kt");
  for (const needle of ["resolveInside", "canonicalPath", "PANDOC_TARGET_NAMES", "TIMEOUT_MS",
    "destroyForcibly", "TESSDATA_PREFIX", "renameTo"]) {
    assert.ok(kt.includes(needle), "OfficeRunner.kt 缺少：" + needle);
  }
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  for (const needle of ["componentList", "componentInstall", "componentRemove",
    "pandocConvertAsync", "ocrImageAsync", "workspaceRootPath", "piOfficeResult"]) {
    assert.ok(bridge.includes(needle), "WebBridge 缺少：" + needle);
  }
  passed++;
}

// 9. 前端接线：面板、转换入口、全局钩子
{
  const panel = read("pi-app/src/main/assets/components-panel.js");
  const conv = read("pi-app/src/main/assets/components-convert.js");
  const html = read("pi-app/src/main/assets/index.html");
  const app = read("pi-app/src/main/assets/app.js");
  assert.ok(panel.includes("piComponentProgress") && panel.includes("piComponentResult"),
    "面板必须处理原生进度/结果回调");
  assert.ok(panel.includes("window.piOpenComponents"), "缺少打开入口");
  assert.ok(conv.includes("pandocConvertAsync") && conv.includes("ocrImageAsync"),
    "转换入口必须调用对应桥方法");
  assert.ok(conv.includes("piPreviewOps"), "缺少预览操作行钩子");
  assert.ok(html.includes("drawerComp"), "index.html 缺少抽屉按钮");
  assert.ok(html.includes("components-core.js") && html.includes("components-panel.js")
    && html.includes("components-convert.js"), "index.html 未引入组件脚本");
  assert.ok(html.includes("previewConvert") && html.includes("previewOcr"), "预览操作行缺少按钮");
  assert.ok(app.includes("window.piShowSheet") && app.includes("window.piToast"),
    "app.js 必须导出 sheet/toast 给外部面板");
  passed++;
}

// 10. CI 与门禁清单都运行本门禁
{
  const ci = read(".github/workflows/ci.yml");
  assert.ok(ci.includes("verify-component-unit.mjs"), "ci.yml 未运行 verify-component-unit.mjs");
  assert.ok(ci.includes("node --check pi-app/src/main/assets/components-core.js"),
    "ci.yml 未做 components-core.js 语法检查");
  const gov = read("tools/verify-governance.mjs");
  assert.ok(gov.includes("verify-component-unit"), "verify-governance.mjs 的 GATES 未登记");
  passed++;
}

console.log(`component unit gate OK: ${passed}/10`);
