// TS 协议层入口：导出给 WebView 用。esbuild 打成单 IIFE，挂到 window.piProtocol。
import { RpcClient } from "./rpc-client";
import { initialState, reduce } from "./message-reducer";
import { splitRecords } from "./protocol";

export { RpcClient, initialState, reduce, splitRecords };

declare global {
  interface Window {
    piProtocol: {
      RpcClient: typeof RpcClient;
      initialState: typeof initialState;
      reduce: typeof reduce;
      splitRecords: typeof splitRecords;
    };
  }
}

if (typeof window !== "undefined") {
  window.piProtocol = { RpcClient, initialState, reduce, splitRecords };
}
