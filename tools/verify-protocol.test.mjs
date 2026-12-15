// TS 协议层单测：直接 import TS 源文件，用 esbuild 现场转译成可执行 JS。
// 测的是归约规则与 JSONL 分帧，不测 UI。
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// 把测试文件和 TS 源一起打成 CJS，再用 node 跑。
const testEntry = path.join(os.tmpdir(), `pi-protocol-test-${process.pid}.mjs`);
const testSource = `
import { splitRecords, encodeCommand, decodeRecord } from ${JSON.stringify(path.join(here, "ts/protocol.ts"))};
import { RpcClient } from ${JSON.stringify(path.join(here, "ts/rpc-client.ts"))};
import { initialState, reduce } from ${JSON.stringify(path.join(here, "ts/message-reducer.ts"))};

async function main() {
let pass = 0, fail = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; }
  else { fail++; console.error("FAIL " + name + "\\n  actual:   " + a + "\\n  expected: " + e); }
}
function ok(name, cond) { if (cond) pass++; else { fail++; console.error("FAIL " + name); } }

// ---- JSONL 分帧 ----
eq("split_lf", splitRecords('{"a":1}\\n{"b":2}\\n'), { records: ['{"a":1}', '{"b":2}'], rest: "" });
eq("split_crlf", splitRecords('{"a":1}\\r\\n'), { records: ['{"a":1}'], rest: "" });
eq("split_partial", splitRecords('{"a":1}\\n{"b":'), { records: ['{"a":1}'], rest: '{"b":' });
// U+2028 在 JSON 字符串里合法，不是记录边界
eq("split_u2028", splitRecords('{"t":"a\\u2028b"}\\n').records.length, 1);

// ---- 命令编码 / 记录解码 ----
eq("encode_command", JSON.parse(encodeCommand({ id: "r1", type: "prompt", message: "hi" })), { id: "r1", type: "prompt", message: "hi" });
eq("decode_response", decodeRecord('{"type":"response","command":"get_state","success":true}').type, "response");
eq("decode_event", decodeRecord('{"type":"agent_start"}').type, "agent_start");
ok("decode_bad_json", decodeRecord("{oops") === null);
ok("decode_no_type", decodeRecord('{"foo":1}') === null);

// ---- RPC 客户端 ----
const sent = [];
const client = new RpcClient({ send: (l) => sent.push(l) });
const events = [];
client.onEvent((e) => events.push(e));
const p = client.request({ type: "get_state" });
ok("request_sent", sent.length === 1 && sent[0].endsWith("\\n"));
const reqId = JSON.parse(sent[0]).id;
client.feed(JSON.stringify({ id: reqId, type: "response", command: "get_state", success: true, data: { x: 1 } }) + "\\n");
const resp = await p;
eq("response_correlated", resp.data, { x: 1 });
client.feed(JSON.stringify({ type: "agent_start" }) + "\\n");
eq("event_dispatched", events.map((e) => e.type), ["agent_start"]);
// 失败响应 reject
const p2 = client.request({ type: "prompt", message: "x" });
const id2 = JSON.parse(sent[1]).id;
client.feed(JSON.stringify({ id: id2, type: "response", command: "prompt", success: false, error: "boom" }) + "\\n");
let rejected = false;
try { await p2; } catch (e) { rejected = e.message === "boom"; }
ok("error_rejected", rejected);
// 半行不炸
client.feed('{"type":"agent_');
client.feed('start"}\\n');
eq("partial_reassembled", events.map((e) => e.type), ["agent_start", "agent_start"]);

// ---- 消息归约 ----
const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content, stopReason) => ({ role: "assistant", content, api: "x", provider: "p", model: "m", usage, stopReason, timestamp: 1 });
let s = initialState();
s = reduce(s, { type: "message_start", message: assistant([], "pending") });
s = reduce(s, { type: "message_update", usage, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" } });
s = reduce(s, { type: "message_update", usage, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" } });
eq("delta_appended", s.message.content[0].text, "Hello");
// text_end 是权威内容：即使与增量拼接不一致也以它为准
s = reduce(s, { type: "message_update", usage, assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Hello!" } });
eq("text_end_authoritative", s.message.content[0].text, "Hello!");
// thinking 块
s = reduce(s, { type: "message_update", usage, assistantMessageEvent: { type: "thinking_delta", contentIndex: 1, delta: "hmm" } });
eq("thinking_block", s.message.content[1], { type: "thinking", thinking: "hmm" });
// toolcall
s = reduce(s, { type: "message_update", usage, assistantMessageEvent: { type: "toolcall_start", contentIndex: 2, id: "t1", toolName: "bash" } });
s = reduce(s, { type: "message_update", usage, assistantMessageEvent: { type: "toolcall_end", contentIndex: 2, toolCall: { type: "toolCall", id: "t1", name: "bash", arguments: { cmd: "ls" } } } });
eq("toolcall_complete", s.message.content[2].arguments, { cmd: "ls" });
// message_end 整条替换
const final = assistant([{ type: "text", text: "final" }], "stop");
s = reduce(s, { type: "message_end", message: final });
eq("message_end_replaces", s.message.content, [{ type: "text", text: "final" }]);
eq("stop_reason", s.message.stopReason, "stop");
// agent_settled
s = reduce(s, { type: "agent_settled", aborted: false });
ok("settled", s.settled === true);
// 用户消息不该覆盖助手流
const before = s.message;
s = reduce(s, { type: "message_end", message: { role: "user", content: "hi", timestamp: 2 } });
ok("user_message_ignored", s.message === before);

console.log("\\n" + pass + " passed, " + fail + " failed");
if (fail) { console.error("PROTOCOL SELFTEST FAILED"); process.exit(1); }
console.log("PROTOCOL SELFTEST PASS");
}
main();
`;
fs.writeFileSync(testEntry, testSource);
const bundle = path.join(os.tmpdir(), `pi-protocol-test-${process.pid}.cjs`);
try {
  await build({
    entryPoints: [testEntry],
    outfile: bundle,
    bundle: true,
    format: "cjs",
    platform: "node",
    target: ["node18"],
    logLevel: "silent",
  });
  const r = spawnSync(process.execPath, [bundle], { encoding: "utf8" });
  process.stdout.write(r.stdout || "");
  process.stderr.write(r.stderr || "");
  process.exit(r.status ?? 1);
} finally {
  fs.rmSync(testEntry, { force: true });
  fs.rmSync(bundle, { force: true });
}
