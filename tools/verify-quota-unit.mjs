// 套餐预设与额度卡片契约门禁。quota-core.js 用 vm 以经典脚本加载；
// 桥的 URL 白名单与前端接线用源码点名。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/quota-core.js"), "utf8"), sandbox);
const q = sandbox.PiQuotaCore;
assert.ok(q && Array.isArray(q.PLAN_PRESETS), "quota-core.js 必须挂 PiQuotaCore");
const { PLAN_PRESETS, planPreset, quotaRequest, parseQuota, providerSpendCards } = q;
function read(rel) { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } }
let passed = 0;

// 1. 预设表：Kimi / MiniMax 专属端点与官方模型
{
  const ids = PLAN_PRESETS.map((p) => p.id);
  assert.ok(ids.includes("kimi-code-plan"));
  assert.ok(ids.includes("minimax-coding-plan"));
  for (const p of PLAN_PRESETS) {
    assert.match(p.baseUrl, /^https:\/\//, p.id);
    assert.ok(Array.isArray(p.models), p.id);
    assert.ok(p.quota && p.quota.url.startsWith("https://"), p.id);
  }
  assert.equal(planPreset("kimi-code-plan").quota.kind, "moonshot");
  assert.equal(planPreset("minimax-coding-plan").quota.kind, "minimax");
  assert.equal(planPreset("nope"), null);
  passed++;
}

// 2. 余额请求：minimax 用 query key，其余 Bearer；无 Key 不发请求
{
  assert.equal(quotaRequest("kimi-code-plan", ""), null);
  const k = quotaRequest("kimi-code-plan", "secret-key");
  assert.equal(k.bearer, true);
  assert.equal(k.url, "https://api.moonshot.cn/v1/users/me/balance");
  const m = quotaRequest("minimax-coding-plan", "a b&c");
  assert.equal(m.bearer, false);
  assert.match(m.url, /api_key=a%20b%26c$/);
  assert.equal(quotaRequest("nope", "x"), null);
  passed++;
}

// 3. 余额响应解析：不同厂商字段名 / 坏数据
{
  // vm 跨 realm 对象原型不同，用字段逐项断言代替 deepEqual。
  const a = parseQuota("moonshot", '{"total_balance":100,"used_balance":20,"currency":"CNY"}');
  assert.equal(a.currency, "CNY"); assert.equal(a.total, 100);
  assert.equal(a.used, 20); assert.equal(a.remaining, 80);
  const b = parseQuota("minimax", '{"balance":12.5,"currency":"USD"}');
  assert.equal(b.currency, "USD"); assert.equal(b.remaining, 12.5);
  const c = parseQuota("openrouter", '{"data":{"credits":7,"currency":"USD"}}');
  assert.equal(c.currency, "USD"); assert.equal(c.remaining, 7);
  assert.equal(parseQuota("moonshot", "not json"), null);
  assert.equal(parseQuota("moonshot", "{}"), null);
  passed++;
}

// 4. 本地按厂商消费卡片聚合
{
  const cards = providerSpendCards({
    "moonshot/kimi-k2": [100, 50, 1000, 0],
    "moonshot/kimi-thinking": [10, 5, 0, 0],
    "openrouter/gpt": [1, 2, 3, 4],
    "bad": [0, 0, 0, 0],
  });
  assert.equal(cards.length, 2);
  assert.equal(cards[0].provider, "moonshot");
  assert.equal(cards[0].models, 2);
  assert.equal(cards[0].tokens, 1165);
  assert.equal(cards[1].provider, "openrouter");
  assert.equal(providerSpendCards(null).length, 0);
  passed++;
}

// 5. 桥端点白名单 + 接线
{
  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  assert.ok(/@JavascriptInterface\s*\n\s*public String queryProviderQuota\(/.test(bridge),
    "WebBridge.queryProviderQuota 没有挂 @JavascriptInterface");
  for (const p of PLAN_PRESETS) {
    assert.ok(bridge.includes(`"${p.quota.url}"`), `桥缺少额度端点白名单 ${p.quota.url}`);
  }
  assert.ok(/不支持的额度查询端点/.test(bridge), "必须拒绝白名单外 URL");
  assert.ok(!/Log\.[a-z]+\([^)]*key/.test(bridge), "Key 不得进日志");
  passed++;
}

// 6. 前端接线：预设按钮、额度卡、用量页刷新
{
  const html = read("pi-app/src/main/assets/index.html");
  for (const id of ["pvPlanPresets", "quotaCards"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少 #${id}`);
  }
  assert.ok(html.includes('src="quota-core.js"') && html.includes('src="quota-panel.js"'), "没有引入额度脚本");
  const panel = read("pi-app/src/main/assets/quota-panel.js");
  assert.ok(/piOpenProviderEditor/.test(panel), "预设必须打开新建接口表单");
  assert.ok(/queryProviderQuota/.test(panel), "额度卡必须查询桥");
  assert.ok(!/innerHTML\s*=\s*[^']/.test(panel.replace(/innerHTML = '';/g, "")), "不得用 innerHTML 拼不可信文本");
  const app = read("pi-app/src/main/assets/app.js");
  assert.ok(/window\.piOpenProviderEditor\s*=/.test(app), "app.js 缺少 piOpenProviderEditor");
  assert.ok(/piRefreshQuota\(\)/.test(app), "用量页打开时必须刷新额度卡");
  passed++;
}

console.log(`quota unit gate OK: ${passed}/${passed}`);