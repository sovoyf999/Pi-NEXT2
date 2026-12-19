/**
 * Pi Desktop — privileged_exec tool (Shizuku-backed shell).
 *
 * Pi's normal bash/read/write tools run as the app's sandboxed UID. When
 * Shizuku is authorized, the native side exposes a loopback endpoint
 * (PI_PRIV_URL + PI_PRIV_TOKEN) that runs a command through Shizuku. On devices
 * where Shizuku runs as root this gives full filesystem/system access; when it
 * runs as adb shell it gives shell-level access. The token is per-process and
 * never exposed to the WebView.
 */
import { Type } from "typebox";

export const MAX_OUTPUT_CHARS = 100000;

export function bridgeConfig(env) {
  const e = env || (typeof process !== "undefined" ? process.env : {}) || {};
  const url = String(e.PI_PRIV_URL || "").trim().replace(/\/+$/, "");
  const token = String(e.PI_PRIV_TOKEN || "").trim();
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token) return null;
  return { url, token };
}

export function formatResult(r) {
  if (!r || typeof r !== "object") return "privileged_exec 返回了无法解析的结果";
  if (!r.ok) return "privileged_exec 失败：" + String(r.error || "未知错误");
  const uid = Number(r.uid);
  const head = "uid=" + (Number.isFinite(uid) ? uid : "?")
    + (uid === 0 ? "（root）" : "")
    + " · exit=" + (r.exitCode == null ? "?" : r.exitCode)
    + (r.timedOut ? " · 超时已终止" : "")
    + (r.truncated ? " · 输出已截断" : "");
  const out = String(r.stdout || "");
  const err = String(r.stderr || "");
  let text = head;
  if (out) text += "\n--- stdout ---\n" + out;
  if (err) text += "\n--- stderr ---\n" + err;
  if (!out && !err) text += "\n（无输出）";
  if (text.length > MAX_OUTPUT_CHARS) text = text.slice(0, MAX_OUTPUT_CHARS) + "\n…（已截断）";
  return text;
}

export async function runPrivileged(command, opts) {
  const options = opts || {};
  const cfg = bridgeConfig(options.env);
  if (!cfg) throw new Error("特权通道未启动：请确认 Pi Desktop 已启动且 Shizuku 已授权");
  const timeoutMs = Math.max(1000, Math.min(120000, Number(options.timeoutMs) || 30000));
  const body = {
    command: String(command || ""),
    timeout_ms: timeoutMs,
    cwd: String(options.cwd || "/"),
  };
  const res = await fetch(cfg.url + "/exec", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Pi-Token": cfg.token,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch (_) {
    throw new Error("特权通道返回异常（HTTP " + res.status + "）");
  }
  if (!res.ok && parsed && parsed.ok !== true) {
    throw new Error(String(parsed.error || ("HTTP " + res.status)));
  }
  return parsed;
}

export default function (pi) {
  pi.registerTool({
    name: "privileged_exec",
    label: "Shizuku 特权命令",
    description:
      "Run a shell command through Shizuku (root when Shizuku runs as root, otherwise adb shell). "
      + "Use this when the normal sandboxed bash/read tools get Permission denied, when reading or writing "
      + "paths outside the app sandbox (for example /sdcard, /data/user/0/<other-app>, /data/local/tmp), "
      + "or when a system command needs elevated privileges.",
    promptSnippet: "Run a shell command via Shizuku with elevated (root/shell) privileges",
    promptGuidelines: [
      "Prefer normal read/grep/ls/bash inside the workspace; use privileged_exec only when sandbox permissions block you or system-level access is required.",
      "When the user gives a path outside the app sandbox (for example another app's private directory), try privileged_exec with ls/cat/cp instead of immediately saying Permission denied.",
      "Check the exit code and uid in the result; uid=0 means root, uid=2000 means adb shell.",
      "Never print secrets from credential files in your reply.",
    ],
    parameters: Type.Object({
      command: Type.String({ description: "要执行的 shell 命令（/system/bin/sh -c）" }),
      cwd: Type.Optional(Type.String({ description: "工作目录，默认 /" })),
      timeout_ms: Type.Optional(Type.Number({ description: "超时毫秒数，1000–120000，默认 30000" })),
    }),
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      try {
        const r = await runPrivileged(params && params.command, {
          cwd: params && params.cwd,
          timeoutMs: params && params.timeout_ms,
        });
        return {
          content: [{ type: "text", text: formatResult(r) }],
          details: {
            uid: r.uid, exitCode: r.exitCode, timedOut: r.timedOut, truncated: r.truncated,
          },
          isError: r.ok !== true || (r.exitCode !== 0 && r.exitCode != null),
        };
      } catch (err) {
        const msg = (err && err.message) ? err.message : String(err);
        return { content: [{ type: "text", text: "privileged_exec 失败：" + msg }], isError: true };
      }
    },
  });
}
