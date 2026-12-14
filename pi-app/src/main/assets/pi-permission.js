/**
 * Pi Desktop tool confirmation.
 *
 * 模式（环境变量，优先级从高到低）：
 *   PI_APPROVE_DENY=1   → 拒绝所有工具调用（权限等级「全部拒绝」/ 后台定时任务）
 *   PI_APPROVE_TOOLS=1  → 对副作用工具弹确认；PI_APPROVE_<TOOL>=0 的单个工具
 *                         不询问（旧版「逐项确认 / 全部放行」开关的语义）
 *   其余                → 不询问，直接放行（工具确认关闭）
 *
 * 未知工具名按拒绝处理（fail-closed）。
 */
export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    const name = event && event.toolName;

    if (process.env.PI_APPROVE_DENY === "1") {
      return { block: true, reason: "权限等级为全部拒绝" };
    }
    if (!name) {
      return { block: true, reason: "未知工具，已拒绝" };
    }
    // "安全放行" blocks the side-effecting tools but still allows read-only.
    if (process.env["PI_DENY_" + String(name).toUpperCase()] === "1") {
      return { block: true, reason: "该工具已被权限等级禁止" };
    }
    if (process.env.PI_APPROVE_TOOLS !== "1") return;
    // Sub-agent children cannot show UI; allow only read-only tools.
    if (process.env.PI_SUBAGENT_CHILD === "1" &&
        /^(read|grep|glob|ls|find|web_search|fetch)$/.test(String(name))) return;
    if (name === "read") {
      const p = String((event && event.input && (event.input.path || event.input.file_path)) || "");
      if (/(^|[\\/])\.pi[\\/]agent[\\/](auth|models|models-store)\.json$/i.test(p) ||
          /(^|[\\/])\.env(\.|$)/i.test(p) ||
          /(^|[\\/])\.ssh[\\/]/i.test(p) ||
          /(^|[\\/])id_(rsa|ed25519|ecdsa)$/i.test(p)) {
        return { block: true, reason: "禁止读取凭据文件" };
      }
      return;
    }

    const perTool = process.env["PI_APPROVE_" + String(name).toUpperCase()];
    if (perTool === "0") return;

    const input = (event && event.input) || {};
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