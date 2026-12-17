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
  // bash can still cat a secret through a variable; catch the obvious forms.
  if (name === "bash") {
    const cmd = String((input && input.command) || "");
    if (/\.pi\/agent\/auth|\.ssh\/id_|\.aws\/credentials|\.git-credentials|\.netrc/.test(cmd)) return true;
  }
  return false;
}

/** Hard guard aligned with PreToolUse. Kept separate from the confirmation
 *  policy below so credential interception and fail-closed semantics stay
 *  untouched. Can be disabled only with explicit PI_GOVERNANCE_HARD_GUARD=0. */
function hardGuard(name, input) {
  if (String(process.env.PI_GOVERNANCE_HARD_GUARD || "1") === "0") return "";
  const tool = String(name || "").toLowerCase();
  const obj = input && typeof input === "object" ? input : {};
  if (tool !== "bash" && tool !== "shell") return "";
  const text = [obj.command, obj.cmd, obj.script].filter((x) => typeof x === "string").join("\n");
  for (const raw of text.split(/\r?\n|&&|\|\||;/)) {
    const c = raw.trim().replace(/^sudo\s+/, "");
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
    if (process.env.PI_APPROVE_TOOLS !== "1") return;
    // Sub-agent children cannot show a confirmation, so anything outside the
    // read-only set is refused outright. `fetch` used to be on the list, which
    // let a child read a secret and post it out with no prompt at all.
    if (process.env.PI_SUBAGENT_CHILD === "1") {
      if (/^(read|grep|glob|ls|find|web_search)$/.test(String(name))) return;
      return { block: true, reason: "子代理只能使用只读工具" };
    }
    if (name === "read") {
      return;
    }
    // ask_user 只是把问题抛回给用户，自己什么都不做；它本身就是一次交互，
    // 再套一层「允许使用 ask_user 吗」只会让用户连点两次。
    if (name === "ask_user") {
      return;
    }

    const perTool = process.env["PI_APPROVE_" + String(name).toUpperCase()];
    if (perTool === "0") return;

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
