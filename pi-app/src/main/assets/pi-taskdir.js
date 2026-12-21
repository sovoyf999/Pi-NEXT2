/**
 * Pi-NEXT — 任务目录命名。
 *
 * 每个对话一个独立工作目录（workspace/<名字>），名字由模型起。
 * 原生层在会话启动时先给一个 `task-<时间戳>` 占位目录，并把 Pi 的 cwd
 * 钉在那里（ProcessBuilder.directory）。模型在第一轮看到任务是什么之后，调这里的
 * `name_task_dir` 把目录改成贴合任务的名字，例如「写脚本」「剪视频」。
 *
 * 为什么由模型起名而不是用时间戳：用户明确要求「名字让 AI 决定」。
 * 时间戳对人不友好，而模型已经读过需求，知道这个任务在干什么。
 *
 * 与原生层的约定：
 *   - 名字会经过 cleanName() 过滤：不能含斜杠、不能以点开头、≤64 字；
 *   - 重命名后 Pi 的 cwd 跟着走（Linux 对目录 inode 的语义），不用重启；
 *   - 重名会被拒绝，模型应当换一个更具体的名字。
 */
import { Type } from "typebox";
import { renameSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 目录名上限，和 PiService.safeTaskDir 保持一致（改动要两边同步）。 */
export const MAX_NAME = 64;

/** 把模型给的名字清洗成合法目录名；返回空串表示不可用。 */
export function cleanName(raw) {
  let name = String(raw == null ? "" : raw).trim();
  if (!name) return "";
  // 模型有时会写成「「写脚本」」，把成对的包裹符号去掉
  name = name.replace(/^[「『"'`《]+/, "").replace(/[」』"'`》]+$/, "").trim();
  if (!name || name.length > MAX_NAME) return "";
  if (name.startsWith(".") || name.includes("/") || name.includes("\\")) return "";
  if (name === ".." || name.includes("\u0000")) return "";
  name = name.replace(/[:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
  if (!name || name === ".") return "";
  return name;
}

/** 当前工作目录名。 */
export function currentDirName(env) {
  const e = env || process.env;
  let pwd = e.PWD || "";
  if (!pwd) {
    try { pwd = process.cwd(); } catch { pwd = ""; }
  }
  const parts = String(pwd).split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

/** 占位目录（原生层建的）：task-MMdd-HHmmss 或 task-MMdd-HHmmss-2。 */
export function isPlaceholder(name) {
  return /^task-\d{4}-\d{6}(-\d+)?$/.test(String(name || ""));
}

/**
 * 把当前会话文件头里的 cwd 改成新目录路径。
 * 只改第一行（header），正文原样写回；失败静默，不影响改名本身。
 */
export function syncSessionCwd(ctx, target) {
  let sm = null;
  try { sm = ctx && ctx.sessionManager; } catch (err) { sm = null; }
  if (!sm) return false;
  try { if (typeof sm.cwd === "string") sm.cwd = target; } catch (err) {}
  let file = "";
  try { if (typeof sm.getSessionFile === "function") file = sm.getSessionFile() || ""; } catch (err) { file = ""; }
  if (!file) return false;
  try {
    const raw = readFileSync(file, "utf8");
    const nl = raw.indexOf("\n");
    const first = nl >= 0 ? raw.slice(0, nl) : raw;
    if (!first) return false;
    const head = JSON.parse(first);
    if (!head || typeof head !== "object" || !("cwd" in head)) return false;
    head.cwd = target;
    writeFileSync(file, JSON.stringify(head) + (nl >= 0 ? raw.slice(nl) : ""));
    return true;
  } catch (err) {
    return false;
  }
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  pi.registerTool({
    name: "name_task_dir",
    label: "NameTaskDir",
    description:
      "给当前对话的工作目录起一个贴合任务的名字（例如「写脚本」「剪视频」「修登录页」）。"
      + "每个对话都有独立目录，名字由你决定；起好后 cwd 会跟着改。"
      + "在第一次真正开始干活前调用一次即可，已经起过就不用再调。",
    promptSnippet: "Name this task's own working folder",
    promptGuidelines: [
      "这个对话有独立工作目录，默认是 task-时间戳 占位名。开始干活前调一次 name_task_dir 改成贴合任务的名字。",
      "名字要短、具体、能一眼看懂在做什么：2–12 个字，中文即可，例如「写脚本」「剪视频」「修登录页」。",
      "不要用斜杠、不要以点开头、不要超过 64 字；重名会被拒绝，换一个更具体的。",
      "只在一个对话第一次开工时起名；已经是有意义的名字就不要重复调用。",
    ],
    parameters: Type.Object({
      name: Type.String({ description: "任务目录名，例如「写脚本」" }),
    }),
    executionMode: "sequential",

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const name = cleanName(params && params.name);
      if (!name) {
        return {
          content: [{ type: "text", text: "名字不合法：不能为空、不能含斜杠、不能以点开头、不超过 64 字。" }],
          isError: true,
        };
      }
      const cur = currentDirName();
      if (cur === name) {
        return { content: [{ type: "text", text: "工作目录已经是「" + name + "」了，不用再改。" }] };
      }
      // 用 fs.renameSync 而不是 mv：不必依赖 PATH 里有没有 coreutils，
      // 也不受 seccomp 对 fork/exec 的影响。目录正在被当 cwd 用，
      // rename 之后进程的 cwd 会跟着 inode 走，不用重启 Pi。
      const cwd = process.cwd();
      const parent = path.dirname(cwd);
      const target = path.join(parent, name);
      try {
        if (existsSync(target)) {
          return {
            content: [{ type: "text", text: "已经有叫「" + name + "」的目录了，换一个更具体的名字。" }],
            isError: true,
          };
        }
        renameSync(cwd, target);
        // 会话文件头的 cwd 记的是旧路径：--continue 按 header.cwd 过滤，
        // 不同步的话重启后匹配不到这个会话（会被当成新会话）。
        syncSessionCwd(ctx, target);
      } catch (err) {
        const msg = String((err && err.message) || err).trim();
        return {
          content: [{ type: "text", text: "重命名失败：" + (msg || "未知错误") + "。可以换一个名字再试，或直接在当前目录继续干活。" }],
          isError: true,
        };
      }
      return {
        content: [{
          type: "text",
          text: "工作目录已改名为「" + name + "」。之后所有文件都放在这个目录里，不会和别的对话串台。",
        }],
      };
    },
  });
}
