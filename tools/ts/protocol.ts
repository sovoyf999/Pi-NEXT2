// Pi RPC 协议类型。来源：运行时包里的 docs/rpc.md、docs/json.md、docs/message-types.md。
// 只覆盖 WebView 实际消费的部分；新增事件时对着正典补，不猜字段。

// ---- 内容块（message-types.md）----

export interface TextContent {
  type: "text";
  text: string;
  textSignature?: string;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  thinkingSignature?: string;
  redacted?: boolean;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
  namespace?: string;
}

export type ContentBlock = TextContent | ImageContent | ThinkingContent | ToolCall;

// ---- 用量（message-types.md）----

export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  reasoning?: number;
  totalTokens: number;
  cost: UsageCost;
}

// ---- 消息（message-types.md）----

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp: number;
}

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface AssistantMessage {
  role: "assistant";
  content: (TextContent | ThinkingContent | ToolCall)[];
  api: string;
  provider: string;
  model: string;
  responseModel?: string;
  usage: Usage;
  stopReason: StopReason;
  errorMessage?: string;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  isError: boolean;
  usage?: Usage;
  timestamp: number;
}

export type AgentMessage = UserMessage | AssistantMessage | ToolResultMessage;

// ---- 助手消息增量事件（json.md）----

export type AssistantMessageEvent =
  | { type: "start" }
  | { type: "text_start"; contentIndex: number }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "text_end"; contentIndex: number; content: string }
  | { type: "thinking_start"; contentIndex: number }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "thinking_end"; contentIndex: number; content: string }
  | { type: "toolcall_start"; contentIndex: number; id: string; toolName: string }
  | { type: "toolcall_delta"; contentIndex: number; delta: string }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }
  | { type: "done"; reason: string; message: AssistantMessage }
  | { type: "error"; reason: string; error: AssistantMessage };

// ---- 会话事件（json.md）----

export type SessionEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[]; willRetry: boolean }
  | { type: "agent_settled"; aborted: boolean }
  | { type: "turn_start" }
  | { type: "turn_end"; message: AssistantMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: AgentMessage }
  | { type: "message_update"; usage: Usage; assistantMessageEvent: AssistantMessageEvent }
  | { type: "message_end"; message: AgentMessage };

// ---- RPC 响应（rpc.md）----

export interface RpcResponse<T = unknown> {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: T;
  error?: string;
}

// ---- RPC 命令（rpc-commands.md，只列 WebView 在用的）----

export interface PromptCommand {
  id?: string;
  type: "prompt";
  message: string;
}

export interface GetStateCommand {
  id?: string;
  type: "get_state";
}

export type RpcCommand = PromptCommand | GetStateCommand | { id?: string; type: string; [k: string]: unknown };

/** 把命令序列化成 Pi RPC 的一行 JSON。WebView 侧唯一的命令出路口。 */
export function encodeCommand(command: RpcCommand): string {
  return JSON.stringify(command);
}

/** 解析 Java 侧经 base64 传来的单条 RPC 记录。坏记录返回 null，由调用方提示。 */
export function decodeRecord(text: string): RpcResponse | import("./protocol").SessionEvent | null {
  try {
    const record = JSON.parse(text) as RpcResponse | import("./protocol").SessionEvent;
    return record && typeof record.type === "string" ? record : null;
  } catch {
    return null;
  }
}

// ---- JSONL 分帧（rpc.md / json.md）----
// 只按 LF 切记录；U+2028/U+2029 在 JSON 字符串里合法，不是记录边界。
export function splitRecords(buffer: string): { records: string[]; rest: string } {
  const records: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer.charCodeAt(i) === 10) {
      let line = buffer.slice(start, i);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.length > 0) records.push(line);
      start = i + 1;
    }
  }
  return { records, rest: buffer.slice(start) };
}
