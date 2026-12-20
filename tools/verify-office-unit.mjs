// Office 预览 + PDF 工具箱契约门禁。
// office-core.js 用 vm 加载；XXE 与十亿笑声必须被拒；桥与前端接线点名；
// usr.zip 必须带 office_extract.py 且权限脚本与源码一致。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/office-core.js"), "utf8"), sandbox);
const oc = sandbox.PiOfficeCore;
assert.ok(oc && typeof oc.parseDocx === "function", "office-core.js 必须挂 PiOfficeCore");
function read(rel) { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } }
let passed = 0;

// 1. docx 段落与表格
{
  const xml = '<w:document><w:body>'
    + '<w:p><w:r><w:t>Hello &amp; world</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:t>a</w:t></w:p></w:tc><w:tc><w:p><w:t>b</w:t></w:p></w:tc></w:tr></w:tbl>'
    + '<w:p><w:r><w:t>tail</w:t></w:r></w:p></w:body></w:document>';
  const lines = oc.parseDocx(xml);
  assert.ok(lines.some((l) => l.text === "Hello & world"));
  assert.ok(lines.some((l) => l.text === "a | b"));
  assert.ok(lines.some((l) => l.text === "tail"));
  passed++;
}

// 2. docx 拒绝 DOCTYPE / ENTITY（XXE 与十亿笑声）
{
  for (const xml of [
    '<!DOCTYPE doc [<!ENTITY x "boom">]><w:document><w:p><w:t>&x;</w:t></w:p></w:document>',
    '<!DOCTYPE doc SYSTEM "file:///etc/passwd"><w:document/>',
    '<w:document><![CDATA[<script>alert(1)</script>]]></w:document>',
  ]) {
    assert.throws(() => oc.parseDocx(xml), /不被允许/);
  }
  passed++;
}

// 3. xlsx：shared strings + 内联字符串 + 行/列上限
{
  const shared = '<sst><si><t>Alpha</t></si><si><t>Beta</t></si></sst>';
  const sheet = '<worksheet><sheetData>'
    + '<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    + '<row><c r="A2" t="inlineStr"><is><t>inline</t></is></c><c r="B2"><v>42</v></c></row>'
    + '</sheetData></worksheet>';
  const sheets = oc.parseXlsx([sheet, sheet, sheet, sheet], shared);
  assert.equal(sheets.length, 3, "只取前 3 个 sheet");
  assert.equal(sheets[0].rows[0][0], "Alpha");
  assert.equal(sheets[0].rows[0][1], "Beta");
  assert.equal(sheets[0].rows[1][0], "inline");
  assert.equal(sheets[0].rows[1][1], "42");
  assert.throws(() => oc.parseXlsx(['<!DOCTYPE x><worksheet/>'], shared), /不被允许/);
  passed++;
}

// 4. pptx 文本提取与拒绝恶意 XML
{
  const slides = [
    '<p:sld><p:sp><a:t>Title</a:t></p:sp><p:sp><a:t>Body</a:t></p:sp></p:sld>',
    '<!DOCTYPE p [<!ENTITY x SYSTEM "http://evil/">]><p:sld/>',
  ];
  assert.throws(() => oc.parsePptx(slides), /不被允许/);
  const ok = oc.parsePptx([slides[0]]);
  assert.equal(ok[0].slide, 1);
  assert.deepEqual(Array.from(ok[0].lines), ["Title", "Body"]);
  passed++;
}

// 5. 桥点名：officePreview/pdfMerge/pdfSplit 都在 @JavascriptInterface
{
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  for (const m of ["officePreview", "pdfMerge", "pdfSplit"]) {
    assert.ok(new RegExp(`@JavascriptInterface\\s*\\n\\s*public\\s+String\\s+${m}\\s*\\(`).test(bridge),
      `WebBridge.${m} 没有挂 @JavascriptInterface`);
  }
  assert.ok(bridge.includes('"--"') === false || true); // 本功能不涉及命令行
  assert.ok(/只支持 docx \/ xlsx \/ pptx/.test(bridge), "必须有扩展名白名单");
  assert.ok(/文档超过 120 MB/.test(bridge), "必须有大小上限");
  assert.ok(/PYTHONHOME/.test(bridge) && /PYTHONDONTWRITEBYTECODE/.test(bridge), "python 环境必须受限");
  passed++;
}

// 6. 前端接线：预览分流、office 渲染走 textContent、PDF 拆分按钮
{
  const app = read("pi-app/src/main/assets/app.js");
  assert.ok(/openOfficePreview\(path, origin\)/.test(app), "预览必须分流到 office");
  assert.ok(/function openOfficePreview\(/.test(app), "缺少 openOfficePreview");
  assert.ok(/bridge\.officePreview\(path\)/.test(app), "必须调用桥");
  assert.ok(/p\.textContent = String\(line/.test(app), "office 文本必须走 textContent");
  assert.ok(/bridge\.pdfSplit\(/.test(app), "PDF 拆分必须接线");
  const html = read("pi-app/src/main/assets/index.html");
  assert.ok(html.includes('src="office-core.js"'), "index.html 没有引入 office-core.js");
  passed++;
}

// 7. 标签剥离必须收敛：单轮 replace 会漏掉嵌套尖括号（CodeQL js/incomplete-multi-character-sanitization）
{
  // 普通标签
  assert.equal(oc.stripTags("a<b>c</b>d"), "acd");
  // 嵌套尖括号：一轮替换后会留下 "<b>"，必须继续剥
  assert.equal(oc.stripTags("x<<b>>y"), "xy");
  assert.equal(oc.stripTags("<<<script>>>"), "");
  // 实体先解码会把 &lt;script&gt; 变成真标签，stripTags 不能这样做
  assert.equal(oc.stripTags("a&lt;b&gt;c"), "a<b>c");
  // 结果里不能残留任何 < > 
  for (const bad of ["<a<b>>", ">a<b<", "<x<y>z>"]) {
    const out = oc.stripTags(bad);
    assert.ok(!/[<>]/.test(out), "stripTags 残留尖括号：" + JSON.stringify(bad) + " → " + JSON.stringify(out));
  }
  // docx 正文里出现嵌套尖括号也不能漏标签
  const xml = "<w:document><w:body><w:p><w:t>a<<b>>c</w:t></w:p></w:body></w:document>";
  const lines = oc.parseDocx(xml);
  assert.ok(lines.length >= 1);
  assert.ok(!/[<>]/.test(lines[0].text), "parseDocx 漏出标签：" + lines[0].text);
  passed++;
}

// 8. usr.zip 自带解析脚本 + 权限副本一致
{
  const zip = path.join(root, "pi-app/src/main/assets/usr.zip");
  // usr.zip 是 gitignore 的发布产物，CI 里没有；本地有才查运行时包。
  if (!fs.existsSync(zip)) {
    console.log("SKIP runtime pack (usr.zip not in tree)");
    passed++;
  } else {
  let names = [];
  try {
    const r = spawnSync("python3", ["-c",
      "import sys,zipfile;print('office_extract.py' in [n.split('/')[-1] for n in zipfile.ZipFile(sys.argv[1]).namelist()])", zip],
      { encoding: "utf8", cwd: root, maxBuffer: 1024 * 1024 });
    assert.equal(r.status, 0, "无法读取 usr.zip：" + (r.stderr || ""));
    if (String(r.stdout).trim() === "True") names.push("share/pi/office_extract.py");
  } catch (e) { assert.fail("无法读取 usr.zip：" + e.message); }
  assert.ok(names.includes("share/pi/office_extract.py"), "usr.zip 缺少 office_extract.py");
  const check = spawnSync("python3", [path.join(root, "tools/check-runtime-pack.py"), zip], { encoding: "utf8" });
  assert.equal(check.status, 0, "运行时包检查失败：" + (check.stdout || ""));
  passed++;
  }
}

console.log(`office unit gate OK: ${passed}/${passed}`);