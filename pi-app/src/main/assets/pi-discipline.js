/**
 * Pi-NEXT — 工作纪律（让模型少犯错的壳层约束）。
 *
 * 为什么需要它：Pi 的系统提示词很短，把判断全交给模型。Claude 模型扛得住，
 * 普通模型就会「不读文件直接改」「在 bash 里手拼 grep 拼错引号」「同一个调用
 * 失败还反复重试」「改完不验证就宣布完成」。这里把 Claude Code 里那套工作
 * 纪律搬成三块机制：
 *
 *   1. 提示词：每次开跑前在系统提示词后面追加一段【工作纪律】+ 当前状态
 *      （待办清单 + 本会话改过的文件），弱模型靠每轮提醒才记得住。
 *   2. 工具闸门：edit 之前必须用 read 读过该文件（按绝对路径记在本进程里），
 *      没读过就拦下来，并告诉模型先用 read。write 新建的文件视为已读。
 *   3. 事后提示：同一个工具 + 同样参数连续第 3 次调用、或工具报错时，在
 *      工具结果的末尾追加一句提示（不要重复调用 / 先读报错再改）。
 *
 * 只依赖 node 内置模块，不 import typebox，方便单元测试直接加载。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

/** 提示词里的纪律正文。导出给测试断言用。 */
export const DISCIPLINE = [
  "【工作纪律】按下面的任务流程做事，每一步都有可见产物，不要跳步：",
  "",
  "一、理解（不写代码）",
  "1. 先读再改：用 grep 定位、用 read（可带 offset/limit）读相关段落，读完再 edit；没 read 过的文件直接 edit 会被拦截。",
  "2. 不确定的事实先查本地文件或工具，不凭记忆下结论；需求有歧义或要在方案间取舍时用 ask_user 问，不要猜。",
  "",
  "二、计划（3 步以上必须做）",
  "3. 用 todo_write 列出步骤，每完成一步就更新一次状态；只保留一条 in_progress。",
  "4. 涉及删改多个文件、改信任边界或不可逆操作时，先 enter_plan_mode 给出方案，等人批准再动手。",
  "",
  "三、执行",
  "5. 用专用工具：搜内容用 grep、找文件用 find、看目录用 ls；bash 只用来跑命令、测试和构建。",
  "6. 一次只改一件事；只改必要的地方，不顺手重排格式、改名、加无用注释。",
  "",
  "四、验证（宣布完成之前）",
  "7. 改完必须跑验证：测试、编译或至少一次语法检查（如 node --check）。失败先读报错再改；同一调用失败两次就停下来说明情况。",
  "8. 不得用 .skip / #[ignore] / || true / 放宽断言让门禁变绿；改门禁必须同时补它自己的测试，并贴真实命令输出。",
  "9. 没跑过就不许说「已通过」「已修复」；环境阻塞要如实分列「实跑通过」与「未验证」。",
  "",
  "五、交付",
  "10. 回复给三件事：结论、改了哪些文件（绝对路径）、怎么验证的。不要写空话、客套话和长篇免责声明。",
  "11. 不做重复只读调用：同一轮里完全相同参数的 bash/read/grep/find/ls 连续第 4 次会收到提示；先换方法或说明卡在哪。",
  "",
  "六、核心准则（始终生效，任何任务都按这五条做）",
  "12. 机械门禁优于口头承诺：能写成检查脚本的规则就别只写在文档里。",
  "13. 零静默绕过：不用 .skip / #[ignore] / || true / 放宽断言换绿；不删测试、不改阈值。",
  "14. 单一事实来源：同一份事实只写一处（代码 / 配置 / 文档之一），改一处要同步校验。",
  "15. 小步提交：一次只做一件事；改动可回滚，说明写清「决定 / 原因 / 不选什么」。",
  "16. 证据交付：贴真实命令与输出；截图或文件路径要能被用户直接打开。",
  "",
  "七、内置技能（按任务类型加载全文，别把规则硬背进上下文）",
  "17. 改代码 / 加门禁 / 写测试 → 先读 ssot-engineering 的 SKILL.md。",
  "18. 开分支、写 PR、用标签 → ssot-branch-pr-labels。",
  "19. 动 CI / workflow / 分支保护 → ssot-ci-concurrency。",
  "20. 配 Hook、排查沙箱、做前端或 E2E 验收 → ssot-hooks-sandbox-frontend。",
  "21. 方案评审、PR 评审、红队/盲审 → tavern-review。",
  "22. 技能文件在 ~/.pi/agent/skills/<name>/SKILL.md，用 read 读全文；只在任务命中时读，不要一次全读。",
].join("\n");

/** 只允许出现的「空参数」占位，避免 undefined 之类的键顺序问题。 */
function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableJson(value[k])).join(",") + "}";
}

/** 工具调用的签名：同工具 + 同参数（键序无关）算同一次调用。 */
export function callSig(toolName, input) {
  return String(toolName || "") + "\u0000" + stableJson(input || {});
}

/** 把相对路径按 cwd 解析成绝对路径，供 read/edit 的去重比较用。 */
export function absPath(p, cwd) {
  const s = String(p || "").trim();
  if (!s) return "";
  try {
    return path.resolve(cwd || process.cwd(), s);
  } catch {
    return s;
  }
}

/** 待办文件路径：和 pi-todo.js 用同一个位置。 */
export function storePath(env) {
  const e = env || process.env;
  const base = e.PI_AGENT_DIR
    || (e.HOME ? path.join(e.HOME, ".pi", "agent") : null)
    || e.TMPDIR
    || "/tmp";
  return path.join(base, "todos.json");
}

/** 读磁盘上的待办清单，读不到就当空。 */
export function readTodos(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 每轮注入的「当前状态」块：待办进度 + 本会话改过的文件。
 * 没有待办也没有改过文件时返回空串（不往提示词里塞废话）。
 */
export function stateText(todos, modified) {
  const lines = [];
  const list = Array.isArray(todos) ? todos : [];
  if (list.length) {
    const done = list.filter((t) => t && t.status === "completed").length;
    lines.push("待办 " + done + "/" + list.length + "：");
    for (const t of list) {
      if (!t) continue;
      const mark = t.status === "completed" ? "[x]" : t.status === "in_progress" ? "[>]" : "[ ]";
      lines.push("  " + mark + " " + String(t.content || ""));
    }
  }
  const mods = Array.isArray(modified) ? modified : [];
  if (mods.length) {
    lines.push("本会话已修改文件：" + mods.slice(-12).join(", "));
  }
  if (!lines.length) return "";
  return "【当前状态】\n" + lines.join("\n");
}

/** 连续相同签名的次数（从末尾数）。 */
export function trailingRepeat(history, sig) {
  let n = 0;
  for (let i = history.length - 1; i >= 0 && history[i] === sig; i--) n++;
  return n;
}

/** 把提示追加到工具结果的 content 数组末尾（保留原有内容块）。 */
export function appendHint(content, hint) {
  const out = Array.isArray(content) ? content.slice() : [];
  out.push({ type: "text", text: "\n\n[提示] " + hint });
  return out;
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  /** 本会话用 read 读过的文件（绝对路径）。write 新建的也算。 */
  const readPaths = new Set();
  /** 本会话改过的文件（给提示词用）。 */
  const modified = [];
  /** 本轮最近的只读调用签名，用于循环检测。 */
  const history = [];
  const READ_ONLY_TOOLS = new Set(["bash", "read", "grep", "find", "ls", "glob"]);

  pi.on("session_start", async () => {
    readPaths.clear();
    modified.length = 0;
    history.length = 0;
  });

  pi.on("tool_call", async (event, ctx) => {
    const name = String((event && event.toolName) || "");
    const input = (event && event.input) || {};
    const cwd = (ctx && ctx.cwd) || process.cwd();
    const sig = callSig(name, input);
    if (READ_ONLY_TOOLS.has(String(name))) {
      history.push(sig);
      if (history.length > 200) history.shift();
    }

    if (name === "read" && input.path) {
      readPaths.add(absPath(input.path, cwd));
    } else if (name === "write" && input.path) {
      // 自己新写出来的文件当然可以继续改。
      readPaths.add(absPath(input.path, cwd));
    } else if (name === "edit" && input.path) {
      const p = absPath(input.path, cwd);
      if (p && !readPaths.has(p)) {
        return {
          block: true,
          reason:
            "还没用 read 读过 " + String(input.path) + "，不能直接 edit。"
            + "先调用 read（可以带 offset/limit 只读相关段落）把这个文件读一遍，再改。",
        };
      }
    }
    return undefined;
  });

  pi.on("tool_result", async (event) => {
    const name = String((event && event.toolName) || "");
    const input = (event && event.input) || {};
    if ((name === "edit" || name === "write") && event && event.isError !== true && input.path) {
      const file = String(input.path);
      if (modified.indexOf(file) < 0) modified.push(file);
    }

    const hints = [];
    const sig = callSig(name, input);
    const run = READ_ONLY_TOOLS.has(String(name)) ? trailingRepeat(history, sig) : 0;
    if (run >= 4) {
      hints.push(
        "你已经用完全相同的参数调用 " + name + " " + run + " 次了。不要重复同一个调用——"
        + "换一种方法，或者用 ask_user 问用户。"
      );
    }
    if (event && event.isError === true && run < 4) {
      hints.push(
        "工具返回了错误。先读上面的报错：路径不对就先 find/ls 确认，文本不匹配就先 read 对应位置；"
        + "不要用相同参数重试。"
      );
    }
    if (!hints.length) return undefined;
    return { content: appendHint(event && event.content, hints.join(" ")) };
  });

  pi.on("before_agent_start", async (event) => {
    // A new user turn starts with a clean loop-detection window.
    history.length = 0;
    const state = stateText(readTodos(storePath()), modified);
    const base = String((event && event.systemPrompt) || "");
    return { systemPrompt: base + "\n\n" + DISCIPLINE + (state ? "\n\n" + state : "") };
  });
}
