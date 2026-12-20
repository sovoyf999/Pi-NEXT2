// 消息归约：把流式事件折成「当前正在生成的助手消息」。
// 规则来自 json.md：delta 只追加；*_end 是权威内容；message_end 替换整条。

import type {
  AssistantMessage,
  AssistantMessageEvent,
  ContentBlock,
  SessionEvent,
  TextContent,
  ThinkingContent,
  ToolCall,
  Usage,
} from "./protocol";

export interface StreamingState {
  message: AssistantMessage | null;
  usage: Usage | null;
  settled: boolean;
}

export function initialState(): StreamingState {
  return { message: null, usage: null, settled: false };
}

function blockAt(blocks: ContentBlock[], index: number, make: () => ContentBlock): ContentBlock {
  while (blocks.length <= index) blocks.push({ type: "text", text: "" });
  const existing = blocks[index];
  const fresh = make();
  if (existing.type !== fresh.type) blocks[index] = fresh;
  return blocks[index];
}

function applyDelta(state: StreamingState, ev: AssistantMessageEvent): void {
  if (!state.message) return;
  const blocks = state.message.content;
  switch (ev.type) {
    case "text_start":
      blockAt(blocks, ev.contentIndex, (): TextContent => ({ type: "text", text: "" }));
      break;
    case "text_delta": {
      const b = blockAt(blocks, ev.contentIndex, (): TextContent => ({ type: "text", text: "" }));
      if (b.type === "text") b.text += ev.delta;
      break;
    }
    case "text_end": {
      const b = blockAt(blocks, ev.contentIndex, (): TextContent => ({ type: "text", text: "" }));
      if (b.type === "text") b.text = ev.content; // 权威内容，覆盖增量拼接
      break;
    }
    case "thinking_start":
      blockAt(blocks, ev.contentIndex, (): ThinkingContent => ({ type: "thinking", thinking: "" }));
      break;
    case "thinking_delta": {
      const b = blockAt(blocks, ev.contentIndex, (): ThinkingContent => ({ type: "thinking", thinking: "" }));
      if (b.type === "thinking") b.thinking += ev.delta;
      break;
    }
    case "thinking_end": {
      const b = blockAt(blocks, ev.contentIndex, (): ThinkingContent => ({ type: "thinking", thinking: "" }));
      if (b.type === "thinking") b.thinking = ev.content;
      break;
    }
    case "toolcall_start":
      blockAt(blocks, ev.contentIndex, (): ToolCall => ({
        type: "toolCall", id: ev.id, name: ev.toolName, arguments: {},
      }));
      break;
    case "toolcall_end": {
      const b = blockAt(blocks, ev.contentIndex, (): ToolCall => ev.toolCall);
      if (b.type === "toolCall") Object.assign(b, ev.toolCall);
      break;
    }
    default:
      break;
  }
}

export function reduce(state: StreamingState, event: SessionEvent): StreamingState {
  switch (event.type) {
    case "message_start":
      if (event.message.role === "assistant") {
        return { ...state, message: { ...event.message, content: [...event.message.content] }, settled: false };
      }
      return state;
    case "message_update":
      applyDelta(state, event.assistantMessageEvent);
      return { ...state, usage: event.usage };
    case "message_end":
      if (event.message.role === "assistant") {
        return { ...state, message: event.message }; // 权威整条替换
      }
      return state;
    case "agent_settled":
      return { ...state, settled: true };
    default:
      return state;
  }
}
