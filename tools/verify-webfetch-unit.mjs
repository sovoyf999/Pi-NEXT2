// Pure-Node unit gate for pi-webfetch.js (no network, no external deps).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(root, "pi-app/src/main/assets/pi-webfetch.js");
let src = fs.readFileSync(srcPath, "utf8");
const importLine = 'import { Type } from "typebox";';
assert.ok(src.includes(importLine), "pi-webfetch.js must import typebox");
const stub = `const Type = new Proxy({}, { get: () => (v) => v || {} });`;
src = src.replace(importLine, stub);
const tmp = path.join(os.tmpdir(), "pi-webfetch-unit-" + process.pid + "-" + Date.now() + ".mjs");
fs.writeFileSync(tmp, src, "utf8");
const mod = await import(pathToFileURL(tmp).href);
fs.unlinkSync(tmp);

const {
  default: register, normalizeFetchUrl, decodeEntities, htmlToText,
  fetchWebPage, MAX_CHARS,
} = mod;
let passed = 0;

function fakeRes(body, opts) {
  const o = opts || {};
  const buf = Buffer.from(String(body), "utf8");
  return {
    ok: (o.status || 200) >= 200 && (o.status || 200) < 300,
    status: o.status || 200,
    statusText: o.statusText || "",
    headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? (o.contentType || "text/html; charset=utf-8") : null) },
    async arrayBuffer() {
      const ab = new ArrayBuffer(buf.length);
      new Uint8Array(ab).set(buf);
      return ab;
    },
  };
}

// 1. URL validation: only http/https, no embedded credentials
{
  assert.equal(normalizeFetchUrl("https://example.com/a?b=1").hostname, "example.com");
  assert.equal(normalizeFetchUrl("http://example.com").protocol, "http:");
  for (const bad of ["", "file:///etc/passwd", "ftp://example.com/x", "javascript:alert(1)",
    "https://user:pass@example.com/", "data:text/html,hi", "not a url"]) {
    assert.equal(normalizeFetchUrl(bad), null, String(bad));
  }
  passed++;
}

// 2. entity decoding (named + numeric)
{
  assert.equal(decodeEntities("a &amp; b &lt; c &#39;d&#x27; &nbsp;e"), "a & b < c 'd'  e");
  passed++;
}

// 3. HTML to readable text strips scripts/styles/comments and keeps structure
{
  const out = htmlToText(
    "<html><head><style>.x{color:red}</style></head><body>"
    + "<!-- hidden --><script>evil()</script><h1>Hello &amp; world</h1>"
    + "<ul><li>One</li><li>Two &lt;3</li></ul></body></html>"
  );
  assert.match(out, /Hello & world/);
  assert.match(out, /- One/);
  assert.match(out, /Two <3/);
  assert.ok(!/evil|color:red|hidden/.test(out), out);
  passed++;
}

// 4. fetchWebPage extracts HTML and reports metadata
{
  const r = await fetchWebPage("https://example.com/doc", {
    fetchImpl: async (url) => {
      assert.equal(url, "https://example.com/doc");
      return fakeRes("<html><body><h1>Example</h1><p>Hello</p></body></html>");
    },
  });
  assert.equal(r.status, 200);
  assert.match(r.contentType, /text\/html/);
  assert.match(r.text, /Example/);
  assert.match(r.text, /Hello/);
  assert.equal(r.truncated, false);
  passed++;
}

// 5. plain text / JSON stays raw; html format returns markup
{
  const plain = await fetchWebPage("https://example.com/data.json", {
    fetchImpl: async () => fakeRes("{\"ok\":true}", { contentType: "application/json" }),
  });
  assert.equal(plain.text, "{\"ok\":true}");
  const raw = await fetchWebPage("https://example.com/", {
    format: "html",
    fetchImpl: async () => fakeRes("<h1>Raw</h1>"),
  });
  assert.equal(raw.text, "<h1>Raw</h1>");
  assert.equal(raw.format, "html");
  passed++;
}

// 6. invalid URL and non-2xx responses reject
{
  await assert.rejects(() => fetchWebPage("file:///etc/passwd", { fetchImpl: async () => fakeRes("x") }), /http/);
  await assert.rejects(
    () => fetchWebPage("https://example.com/missing", { fetchImpl: async () => fakeRes("no", { status: 404, statusText: "Not Found" }) }),
    /HTTP 404/
  );
  passed++;
}

// 7. oversized text is truncated with a marker
{
  const long = "a".repeat(MAX_CHARS + 500);
  const r = await fetchWebPage("https://example.com/long", {
    fetchImpl: async () => fakeRes(long, { contentType: "text/plain" }),
  });
  assert.equal(r.truncated, true);
  assert.ok(r.text.endsWith("已截断）"));
  assert.ok(r.text.length < long.length);
  passed++;
}

// 8. tool registration + execute + error path
{
  const tools = [];
  register({ registerTool(def) { tools.push(def); } });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "webfetch");
  assert.ok(tools[0].promptGuidelines.some((g) => /untrusted/i.test(g)));
  const oldFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => fakeRes("<html><body><p>Fetched body</p></body></html>");
    const ok = await tools[0].execute("id", { url: "https://example.com/" });
    assert.match(ok.content[0].text, /Fetched body/);
    assert.equal(ok.details.status, 200);
    globalThis.fetch = async () => { throw new Error("network down"); };
    const bad = await tools[0].execute("id", { url: "https://example.com/" });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /webfetch 失败/);
  } finally {
    globalThis.fetch = oldFetch;
  }
  passed++;
}

// 9. web_search: 解析 Bing / DuckDuckGo HTML、结果链接清洗、双引擎兜底与工具注册
{
  const wsSrcPath = path.join(root, "pi-app/src/main/assets/pi-websearch.js");
  let wsSrc = fs.readFileSync(wsSrcPath, "utf8");
  assert.ok(wsSrc.includes(importLine), "pi-websearch.js must import typebox");
  wsSrc = wsSrc.replace(importLine, stub);
  const wsTmp = path.join(os.tmpdir(), "pi-websearch-unit-" + process.pid + "-" + Date.now() + ".mjs");
  fs.writeFileSync(wsTmp, wsSrc, "utf8");
  const ws = await import(pathToFileURL(wsTmp).href);
  fs.unlinkSync(wsTmp);
  assert.equal(ws.normalizeQuery("  hello   world "), "hello world");
  assert.equal(ws.normalizeQuery("x".repeat(ws.MAX_QUERY_CHARS + 1)), "");
  assert.equal(ws.cleanResultUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1"), "https://example.com/a?b=1");
  assert.equal(ws.cleanResultUrl("javascript:alert(1)"), "");
  assert.equal(ws.cleanResultUrl("https://user:pass@example.com/"), "");
  const ddg = ws.parseDuckDuckGoHtml(
    '<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">A &amp; B</a>'
    + '<a class="result__snippet" href="#">snippet <b>one</b></a></div>'
    + '<div class="result"><a class="result__a" href="https://example.org/x">Second</a></div>', 8);
  assert.equal(ddg.length, 2);
  assert.equal(ddg[0].title, "A & B");
  assert.equal(ddg[0].url, "https://example.com/a");
  assert.equal(ddg[0].snippet, "snippet one");
  const bing = ws.parseBingHtml(
    '<ol><li class="b_algo"><h2><a href="https://example.com/b">Bing Title</a></h2><p>Bing snippet</p></li>'
    + '<li class="b_algo"><a href="https://example.net/c"><h2>Second &amp; Co</h2></a><p>Two</p></li></ol>', 8);
  assert.equal(bing.length, 2);
  assert.equal(bing[0].url, "https://example.com/b");
  assert.equal(bing[1].title, "Second & Co");
  const okSearch = await ws.searchWeb("opencode ai", {
    fetchImpl: async (url) => {
      assert.match(url, /bing\.com\/search/);
      return { ok: true, status: 200, async text() { return '<li class="b_algo"><h2><a href="https://example.com/r">Result</a></h2><p>Snip</p></li>'; } };
    },
  });
  assert.equal(okSearch.engine, "bing");
  assert.equal(okSearch.results.length, 1);
  const fallback = await ws.searchWeb("fallback", {
    fetchImpl: async (url) => {
      if (/bing\.com/.test(url)) return { ok: false, status: 502, async text() { return ""; } };
      return { ok: true, status: 200, async text() { return '<a class="result__a" href="https://example.org/d">DDG</a>'; } };
    },
  });
  assert.equal(fallback.engine, "duckduckgo");
  assert.equal(fallback.results[0].url, "https://example.org/d");
  const tools = [];
  ws.default({ registerTool(def) { tools.push(def); } });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "web_search");
  const oldFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, async text() { return '<li class="b_algo"><h2><a href="https://example.com/r">Result</a></h2></li>'; } });
    const out = await tools[0].execute("id", { query: "test" });
    assert.match(out.content[0].text, /Result/);
    globalThis.fetch = async () => { throw new Error("offline"); };
    const bad = await tools[0].execute("id", { query: "test" });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /web_search 失败/);
  } finally {
    globalThis.fetch = oldFetch;
  }
  passed++;
}

console.log(`webfetch unit gate OK: ${passed}/${passed} cases passed`);
