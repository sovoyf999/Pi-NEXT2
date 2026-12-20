// RPC 客户端：把 JSONL 记录关联到请求、分发事件。
// 不依赖 Node API，可以在 WebView 里跑（传输由调用方注入）。

import type { RpcCommand, RpcResponse, SessionEvent } from "./protocol";
import { splitRecords } from "./protocol";

export interface RpcTransport {
  send(line: string): void;
}

type Pending = { resolve: (r: RpcResponse) => void; reject: (e: Error) => void };

export class RpcClient {
  private buffer = "";
  private nextId = 1;
  private pending = new Map<string, Pending>();
  private listeners = new Set<(e: SessionEvent) => void>();

  constructor(private transport: RpcTransport) {}

  onEvent(fn: (e: SessionEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 喂入 stdout 字节流解码后的文本；按 LF 分帧。 */
  feed(chunk: string): void {
    this.buffer += chunk;
    const { records, rest } = splitRecords(this.buffer);
    this.buffer = rest;
    for (const line of records) {
      let record: RpcResponse | SessionEvent;
      try {
        record = JSON.parse(line);
      } catch {
        continue; // 半行/坏行不该让整个客户端死掉
      }
      if (record.type === "response") {
        const p = record.id ? this.pending.get(record.id) : undefined;
        if (p && record.id) {
          this.pending.delete(record.id);
          if (record.success) p.resolve(record);
          else p.reject(new Error(record.error || "rpc failed"));
        }
      } else {
        for (const fn of this.listeners) fn(record as SessionEvent);
      }
    }
  }

  request(command: RpcCommand): Promise<RpcResponse> {
    const id = command.id ?? `req-${this.nextId++}`;
    const withId = { ...command, id };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.transport.send(JSON.stringify(withId) + "\n");
    });
  }
}
