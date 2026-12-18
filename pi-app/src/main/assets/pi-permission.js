/**
 * Pi Desktop tool confirmation.
 *
 * 模式（环境变量，优先级从高到低）：
 *   PI_APPROVE_DENY=1   → 拒绝所有工具调用（权限等级「全部拒绝」/ 后台定时任务）
 *   PI_APPROVE_TOOLS=1  → 对副作用工具弹确认；PI_APPROVE_<TOOL>=0 的单个工具
 *                         不询问（旧版「逐项确认 / 全部放行」开关的语义）
 *   其余                → 不询问，直接放行（工具确认关闭）
 *
 * 凭据文件永远拒绝，与上面的模式无关：关掉「工具确认」只该省掉询问，
 * 不该把 API Key、SSH 私钥和 .env 交出去。
 *
 * 未知工具名按拒绝处理（fail-closed）。
 */

import { readFileSync } from "node:fs";
import path from "node:path";

// Paths that hold secrets. Matched against the tool's own path arguments, so a
// read/grep/find/glob aimed at them is caught the same way.
const SECRET_PATH = new RegExp(
  [
    "(^|[\\\\/])\\.pi[\\\\/]agent[\\\\/](auth|models|models-store|settings)\\.json$",
    "(^|[\\\\/])\\.env(\\.[a-z0-9]+)?$",
    "(^|[\\\\/])\\.ssh([\\\\/]|$)",
    "(^|[\\\\/])id_(rsa|ed25519|ecdsa|dsa)(\\.pub)?$",
    "(^|[\\\\/])\\.aws[\\\\/]credentials$",
    "(^|[\\\\/])\\.netrc$",
    "(^|[\\\\/])\\.git-credentials$",
    "(^|[\\\\/])\\.npmrc$",
    "(^|[\\\\/])\\.pypirc$",
    "(^|[\\\\/])\\.docker[\\\\/]config\\.json$",
    "(^|[\\\\/])\\.kube[\\\\/]config$",
    "(^|[\\\\/])\\.android[\\\\/]adbkey(\\.pub)?$",
    "(^|[\\\\/])ccapp-providers\\.json$",
    "(^|[\\\\/])credentials(\\.json)?$",
  ].join("|"),
  "i"
);

function secretHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (SECRET_PATH.test(s)) return true;
  // A recursive grep/find whose pattern names a secret file is the same leak.
  return /\.pi[\\/]agent[\\/]auth|\.ssh[\\/]id_|\.aws[\\/]credentials|\.git-credentials/i.test(s);
}

// Every argument that may carry a path or a pattern, per tool.
function pathsOf(name, input) {
  const out = [];
  if (!input || typeof input !== "object") return out;
  const keys = ["path", "file_path", "filePath", "file", "target", "directory", "dir",
    "cwd", "pattern", "glob", "include", "query", "cmd", "command", "script", "url"];
  for (const k of keys) {
    const v = input[k];
    if (typeof v === "string" && v) out.push(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x) out.push(x);
  }
  return out;
}

function credentialBlocked(name, input) {
  for (const p of pathsOf(name, input)) {
    if (secretHit(p)) return true;
  }
  // bash can still cat a secret through a variable or quoted path; check both
  // the raw text and the normalized form (quotes stripped, $IFS folded).
  if (name === "bash") {
    const cmd = String((input && input.command) || "");
    const norm = normalizeCommand(cmd);
    const pattern = /(\.pi\/agent\/auth|\.ssh\/id_|\.aws\/credentials|\.git-credentials|\.netrc)(?:\/|\s|$|["'`])/i;
    if (pattern.test(cmd) || pattern.test(norm)) return true;
  }
  return false;
}

const RULE_ACTIONS = new Set(["allow", "ask", "deny"]);

function agentDir(env) {
  const e = env || process.env;
  return e.PI_AGENT_DIR || (e.HOME ? path.join(e.HOME, ".pi", "agent") : "");
}

/** Parse permissions.json: either raw tool map or { permission|permissions: {...} }. */
export function parsePermissionRules(text) {
  try {
    const root = JSON.parse(String(text || ""));
    const raw = root && typeof root === "object" && !Array.isArray(root)
      ? (root.permission || root.permissions || root)
      : null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [tool, value] of Object.entries(raw)) {
      const key = String(tool).toLowerCase();
      if (typeof value === "string" && RULE_ACTIONS.has(value)) {
        out[key] = value;
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const map = {};
        for (const [pattern, action] of Object.entries(value)) {
          if (typeof action === "string" && RULE_ACTIONS.has(action)) map[String(pattern)] = action;
        }
        if (Object.keys(map).length) out[key] = map;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Merge user ~/.pi/agent/permissions.json with project .pi/permissions.json (project wins). */
export function loadPermissionRules(env, cwd) {
  const e = env || process.env;
  const files = [];
  const dir = agentDir(e);
  if (dir) files.push(path.join(dir, "permissions.json"));
  const base = cwd || process.cwd();
  files.push(path.join(base, ".pi", "permissions.json"));
  let merged = {};
  for (const file of files) {
    let rules = {};
    try { rules = parsePermissionRules(readFileSync(file, "utf8")); } catch { continue; }
    for (const [tool, value] of Object.entries(rules)) {
      if (typeof value === "string") {
        merged[tool] = value;
      } else {
        merged[tool] = { ...(typeof merged[tool] === "object" ? merged[tool] : {}), ...value };
      }
    }
  }
  return merged;
}

/** Glob match (* and ?) used by allow/ask/deny permission patterns. */
export function matchPermissionPattern(pattern, value) {
  const p = String(pattern || "");
  if (p === "*") return true;
  let re = "^";
  for (const ch of p) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  re += "$";
  try { return new RegExp(re).test(String(value || "")); } catch { return false; }
}

export function permissionSubject(toolName, input) {
  const name = String(toolName || "").toLowerCase();
  const obj = input && typeof input === "object" ? input : {};
  if (name === "bash" || name === "shell") return String(obj.command || obj.cmd || obj.script || "");
  if (name === "read" || name === "edit" || name === "write") {
    return String(obj.path || obj.file_path || obj.filePath || obj.file || "");
  }
  if (name === "grep" || name === "find" || name === "ls" || name === "glob") {
    return String(obj.path || obj.pattern || obj.glob || obj.query || "");
  }
  if (name === "webfetch" || name === "web_fetch" || name === "fetch") return String(obj.url || "");
  try { return JSON.stringify(obj); } catch { return ""; }
}

/** Return { action: "allow"|"ask"|"deny"|"none", pattern?, subject? } for one tool call. */
export function evaluatePermissionRules(rules, toolName, input) {
  const name = String(toolName || "").toLowerCase();
  const config = rules && typeof rules === "object" ? rules : {};
  const conf = Object.prototype.hasOwnProperty.call(config, name) ? config[name] : config["*"];
  if (conf === undefined) return { action: "none", subject: permissionSubject(name, input) };
  const subject = permissionSubject(name, input);
  if (typeof conf === "string" && RULE_ACTIONS.has(conf)) {
    return { action: conf, pattern: "*", subject };
  }
  if (!conf || typeof conf !== "object") return { action: "none", subject };
  let best = null;
  for (const [pattern, action] of Object.entries(conf)) {
    if (!RULE_ACTIONS.has(action)) continue;
    if (!matchPermissionPattern(pattern, subject)) continue;
    const literal = pattern.replace(/[*?]/g, "").length;
    const score = pattern === "*" ? 0 : 1000 + literal + (pattern.includes("*") || pattern.includes("?") ? 0 : 10000);
    if (!best || score >= best.score) best = { action, pattern, subject, score };
  }
  if (!best) return { action: "none", subject };
  return { action: best.action, pattern: best.pattern, subject };
}

/**
 * 去掉成对引号与 shell 转义，让 `"r"m -rf /` / `r\\m` 这类写法现出原形。
 * 只删引号/反斜杠字符，不解释转义语义（例如 `\\n` 不会被当成换行），
 * 因此不会把 echo "rm -rf /" 这种字符串参数误判成命令——规则只看命令位。
 */
function stripQuotes(text) {
  return String(text || '').replace(/["'`\\]/g, '');
}

/**
 * 规范化一行 shell 命令，供 hardGuard 的正则匹配：
 *  1. $IFS / ${IFS} / "$IFS" 视作空白（shell 用它替代空格）
 *  2. 去成对引号和反斜杠
 *  3. 展开同一行里 X=rm 形式的简单变量赋值（最多 8 个）
 * 只用于检测，不用于执行；任何读不懂的形态都保留原样，交给下面的规则。
 */
export function normalizeCommand(text) {
  let s = String(text || '').replace(/\$\{?IFS\}?|["'`]\$IFS["'`]/g, '');
  s = stripQuotes(s);
  // 同一行里的 X=value 赋值：rm=git 这类写法不能骗过后面的命令位匹配。
  const vars = new Map();
  const assign = /(?:^|[;\s])([A-Za-z_][A-Za-z0-9_]*)=([^\s;]+)/g;
  let m;
  while ((m = assign.exec(s)) !== null && vars.size < 8) vars.set(m[1], m[2]);
  for (const [k, v] of vars) {
    const re = new RegExp('\\$' + k + '\\b', 'g');
    s = s.replace(re, v);
  }
  // 赋值本身不是命令，去掉以减少干扰；保留 ; 让后续分段仍能匹配。
  s = s.replace(/(?:^|[;\s])[A-Za-z_][A-Za-z0-9_]*=[^\s;]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s.replace(/^;\s*/, '').trim();
}

/** Hard guard aligned with PreToolUse. Kept separate from the confirmation
 *  policy below so credential interception and fail-closed semantics stay
 *  untouched. Can be disabled only with explicit PI_GOVERNANCE_HARD_GUARD=0. */
function hardGuard(name, input) {
  if (String(process.env.PI_GOVERNANCE_HARD_GUARD || "1") === "0") return "";
  const tool = String(name || "").toLowerCase();
  const obj = input && typeof input === "object" ? input : {};
  if (tool !== "bash" && tool !== "shell") return "";
  if (process.env.PI_SUBAGENT_CHILD === "1") return ""; // 子代理只读白名单另行拒绝，无需硬护栏
  const text = [obj.command, obj.cmd, obj.script].filter((x) => typeof x === "string").join("\n");
  // 先整体规范化（变量赋值与 $VAR 展开可能跨 ; 分段），再按命令分隔符切开。
  for (const raw of normalizeCommand(text).split(/\r?\n|&&|\|\||;/)) {
    const c = normalizeCommand(raw).replace(/^sudo\s+/, "");
    // echo/printf/grep 这类把危险文本当参数（或当模式）的命令，命令位不是
    // 危险动词，不拦。credentialBlocked 仍会独立拦截真正的凭据路径。
    if (/^(echo|printf|grep|rg|sed|awk)\s/i.test(c)) continue;
    if (/^rm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~\/?|\$HOME(?:\/|\s|$))/i.test(c)) return "禁止 rm -rf 根目录或主目录";
    if (/^git\s+reset\s+--hard(\s|$)/i.test(c)) return "禁止 git reset --hard";
    if (/^git\s+push(\s+[^\s]+)*\s+--force(-with-lease)?(\s|$)/i.test(c)
      || /^git\s+push\s+--force(-with-lease)?/i.test(c)) return "禁止 git push --force";
    if (/^git\s+push\b[^\n]*\b(origin\s+)?(main|master)\b/i.test(c)
      || /^git\s+push\b[^\n]*HEAD\s*:\s*(refs\/heads\/)?(main|master)\b/i.test(c)) {
      return "禁止直接推送 main/master，请先走 PR";
    }
    const mode = String(process.env.PI_GOVERNANCE_MODE || "local").toLowerCase();
    if (mode === "github" && /^gh\s+pr\s+merge(\s|$)/i.test(c)) return "github 模式下禁止 Agent 无人值守 gh pr merge";
  }
  return "";
}

export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    const name = event && event.toolName;
    const input = (event && event.input) || {};

    const guard = hardGuard(name, input);
    if (guard) return { block: true, reason: guard };
    if (process.env.PI_APPROVE_DENY === "1") {
      return { block: true, reason: "权限等级为全部拒绝" };
    }
    if (!name) {
      return { block: true, reason: "未知工具，已拒绝" };
    }
    // Checked before every other branch: the sub-agent whitelist used to return
    // first, so a child process could read the API key with no confirmation at all.
    if (credentialBlocked(name, input)) {
      return { block: true, reason: "禁止访问凭据文件" };
    }
    // "安全放行" blocks the side-effecting tools but still allows read-only.
    if (process.env["PI_DENY_" + String(name).toUpperCase()] === "1") {
      return { block: true, reason: "该工具已被权限等级禁止" };
    }
    // Explicit per-tool / per-command rules (OpenCode/Claude-Code style).
    // Rules cannot weaken credential interception, hard guards or the child
    // read-only allowlist: deny is evaluated first for every process.
    const rules = loadPermissionRules(process.env, (ctx && ctx.cwd) || process.cwd());
    const rule = evaluatePermissionRules(rules, name, input);
    if (rule.action === "deny") {
      return { block: true, reason: "权限规则拒绝 " + name + (rule.pattern ? "（匹配 " + rule.pattern + "）" : "") };
    }
    // Sub-agent children cannot show a confirmation, so anything outside the
    // read-only set is refused outright. `fetch` used to be on the list, which
    // let a child read a secret and post it out with no prompt at all.
    if (process.env.PI_SUBAGENT_CHILD === "1") {
      if (!/^(read|grep|glob|ls|find|web_search)$/.test(String(name))) {
        return { block: true, reason: "子代理只能使用只读工具" };
      }
      if (rule.action === "ask") {
        return { block: true, reason: "子代理无法确认权限规则 ask（" + name + "）" };
      }
      return;
    }
    if (rule.action === "allow") return;
    const forceAsk = rule.action === "ask";
    if (!forceAsk && process.env.PI_APPROVE_TOOLS !== "1") return;
    if (name === "read" && !forceAsk) {
      return;
    }
    // ask_user 只是把问题抛回给用户，自己什么都不做；它本身就是一次交互，
    // 再套一层「允许使用 ask_user 吗」只会让用户连点两次。
    if (name === "ask_user" && !forceAsk) {
      return;
    }

    const perTool = process.env["PI_APPROVE_" + String(name).toUpperCase()];
    if (!forceAsk && perTool === "0") return;

    let detail = "";
    if (name === "bash") {
      detail = String(input.command || "");
    } else if (name === "edit") {
      const p = String(input.path || input.file_path || "");
      const oldT = String(input.oldText || input.old_string || "");
      const newT = String(input.newText || input.new_string || "");
      // Show what actually changes; approving a bare path was blind approval.
      detail = p + "\n\n-" + oldT.slice(0, 260).split("\n").join("\n-") +
        "\n\n+" + newT.slice(0, 260).split("\n").join("\n+");
    } else if (name === "write") {
      const p = String(input.path || input.file_path || "");
      const body = String(input.content || input.text || "");
      detail = p + "\n\n" + body.slice(0, 500);
    } else {
      try { detail = JSON.stringify(input); } catch { detail = String(input); }
    }

    const ok = await ctx.ui.confirm(
      "允许 Pi 使用「" + name + "」？",
      String(detail).slice(0, 800),
      { timeout: 120000 }
    );
    if (!ok) {
      return { block: true, reason: "用户在 Pi Desktop 里拒绝了这次工具调用" };
    }
  });
}
