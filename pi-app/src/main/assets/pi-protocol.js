"use strict";
(() => {
  // tools/ts/protocol.ts
  function encodeCommand(command) {
    return JSON.stringify(command);
  }
  function decodeRecord(text) {
    try {
      const record = JSON.parse(text);
      return record && typeof record.type === "string" ? record : null;
    } catch {
      return null;
    }
  }
  function splitRecords(buffer) {
    const records = [];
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

  // tools/ts/rpc-client.ts
  var RpcClient = class {
    constructor(transport) {
      this.transport = transport;
      this.buffer = "";
      this.nextId = 1;
      this.pending = /* @__PURE__ */ new Map();
      this.listeners = /* @__PURE__ */ new Set();
    }
    onEvent(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }
    /** 喂入 stdout 字节流解码后的文本；按 LF 分帧。 */
    feed(chunk) {
      this.buffer += chunk;
      const { records, rest } = splitRecords(this.buffer);
      this.buffer = rest;
      for (const line of records) {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (record.type === "response") {
          const p = record.id ? this.pending.get(record.id) : void 0;
          if (p && record.id) {
            this.pending.delete(record.id);
            if (record.success) p.resolve(record);
            else p.reject(new Error(record.error || "rpc failed"));
          }
        } else {
          for (const fn of this.listeners) fn(record);
        }
      }
    }
    request(command) {
      const id = command.id ?? `req-${this.nextId++}`;
      const withId = { ...command, id };
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.transport.send(JSON.stringify(withId) + "\n");
      });
    }
  };

  // tools/ts/message-reducer.ts
  function initialState() {
    return { message: null, usage: null, settled: false };
  }
  function blockAt(blocks, index, make) {
    while (blocks.length <= index) blocks.push({ type: "text", text: "" });
    const existing = blocks[index];
    const fresh = make();
    if (existing.type !== fresh.type) blocks[index] = fresh;
    return blocks[index];
  }
  function applyDelta(state, ev) {
    if (!state.message) return;
    const blocks = state.message.content;
    switch (ev.type) {
      case "text_start":
        blockAt(blocks, ev.contentIndex, () => ({ type: "text", text: "" }));
        break;
      case "text_delta": {
        const b = blockAt(blocks, ev.contentIndex, () => ({ type: "text", text: "" }));
        if (b.type === "text") b.text += ev.delta;
        break;
      }
      case "text_end": {
        const b = blockAt(blocks, ev.contentIndex, () => ({ type: "text", text: "" }));
        if (b.type === "text") b.text = ev.content;
        break;
      }
      case "thinking_start":
        blockAt(blocks, ev.contentIndex, () => ({ type: "thinking", thinking: "" }));
        break;
      case "thinking_delta": {
        const b = blockAt(blocks, ev.contentIndex, () => ({ type: "thinking", thinking: "" }));
        if (b.type === "thinking") b.thinking += ev.delta;
        break;
      }
      case "thinking_end": {
        const b = blockAt(blocks, ev.contentIndex, () => ({ type: "thinking", thinking: "" }));
        if (b.type === "thinking") b.thinking = ev.content;
        break;
      }
      case "toolcall_start":
        blockAt(blocks, ev.contentIndex, () => ({
          type: "toolCall",
          id: ev.id,
          name: ev.toolName,
          arguments: {}
        }));
        break;
      case "toolcall_end": {
        const b = blockAt(blocks, ev.contentIndex, () => ev.toolCall);
        if (b.type === "toolCall") Object.assign(b, ev.toolCall);
        break;
      }
      default:
        break;
    }
  }
  function reduce(state, event) {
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
          return { ...state, message: event.message };
        }
        return state;
      case "agent_settled":
        return { ...state, settled: true };
      default:
        return state;
    }
  }

  // tools/ts/index.ts
  if (typeof window !== "undefined") {
    window.piProtocol = { RpcClient, initialState, reduce, splitRecords, encodeCommand, decodeRecord };
  }
})();
