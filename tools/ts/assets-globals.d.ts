// assets 目录里 JS 的全局声明。
//
// 这些名字是 Java 侧 evaluateJavascript 直接调用的入口，或模块之间互相挂的钩子，
// 运行时一定存在。给它们补声明，是为了让 tsc --checkJs 只报真问题，
// 不被「window 上没有这个属性」这类噪音淹没。
//
// 新增一个 window.piXxx 回调时，在这里补一行——否则 checkJs 会报 TS2339。

import type { AndroidBridge } from "./bridge";

declare global {
  // —— 页面里以 <script> 引入的第三方库（没有 npm 类型包）——
  /** DOMPurify：净化 markdown 渲染结果。 */
  const DOMPurify: { sanitize(html: string, opts?: any): string };
  /** marked：markdown → HTML。 */
  const marked: { parse(src: string, opts?: any): string };
  /** xterm.js：终端。 */
  const Terminal: any;
  /** xterm.js 的 fit 插件。 */
  const FitAddon: any;

  // —— DOM 元素上挂的自定义字段 ——
  // app.js 习惯把状态直接挂在元素上（节流时间戳、跟随标记等）。这些不是 DOM
  // 标准属性，但运行时的确存在，声明出来即可。
  interface HTMLElement {
    _copyTimer?: any;
    _closeTimer?: any;
    _t?: any;
    _follow?: boolean;
    _followLastTop?: number;
    _view?: any;
    _pendingText?: string | null;
    _paintAt?: number;
    _argPaintAt?: number;
    _session?: any;
    _teleportTargets?: any;
    _copyText?: string;
    __piCtxBound?: boolean;
    __piAboutBound?: boolean;
    S?: any;
    state?: any;
    detail?: any;
    scopes?: any;
    scheduler?: any;
    deps?: any;
    depsTail?: any;
    subs?: any;
    unref?: any;
    syncNativeDock?: () => void;
    [key: string]: any;
  }

  interface Element {
    _copyTimer?: any;
    _closeTimer?: any;
    _t?: any;
    _follow?: boolean;
    _followLastTop?: number;
    _view?: any;
    _pendingText?: string | null;
    _paintAt?: number;
    _argPaintAt?: number;
    _session?: any;
    _teleportTargets?: any;
    _copyText?: string;
    __piCtxBound?: boolean;
    __piAboutBound?: boolean;
    S?: any;
    state?: any;
    detail?: any;
    scopes?: any;
    scheduler?: any;
    deps?: any;
    depsTail?: any;
    subs?: any;
    unref?: any;
    syncNativeDock?: () => void;
    [key: string]: any;
  }

  interface EventTarget {
    closest?(sel: string): Element | null;
    [key: string]: any;
  }

  interface Event {
    pointerId?: number;
    clientX?: number;
    isPrimary?: boolean;
    detail?: any;
    [key: string]: any;
  }

  interface Window {
    /** Java 侧注入的桥；未注入时为 undefined。 */
    AndroidBridge?: AndroidBridge;
    /** 设置页 Vue 实例的桥。 */
    piSettingsBridge?: any;
    /** 设置页 Vue 应用实例。 */
    miuixSettings?: any;
    // piProtocol 的精确类型由 tools/ts/index.ts 声明，这里不要重复声明成 any，
    // 否则两个 tsconfig 一起编译时会报「声明类型不一致」。
    /** 原生 shell 标记。 */
    piNativeShell?: boolean;

    // —— Java 侧会直接调的入口 ——
    piAuthLine?: (...args: any[]) => void;
    piAuthState?: (...args: any[]) => void;
    piBack?: () => boolean | void;
    piBoot?: (msg?: string) => void;
    piCheckUpdate?: () => void;
    piCloseAccentWheel?: () => boolean | void;
    piCloseGlassEditor?: () => boolean | void;
    piCurve?: { start: () => void; stop: () => void };
    piDockMetrics?: (l: number, t: number, w: number, h: number) => void;
    piFit?: () => void;
    piFocus?: () => void;
    piImage?: (b64: string, mime: string, name: string) => void;
    piImeInset?: (bottom: number) => void;
    piMcpList?: (payload: string) => void;
    piMcpLoginDone?: (name: string, code: number, msg: string) => void;
    piMcpLoginLine?: (name: string, stream: string, text: string) => void;
    piNativeTab?: (index: number) => void;
    piOnResume?: () => void;
    piOpenAbout?: () => void;
    piOpenGlassEditor?: () => void;
    piOpenLogin?: (provider?: string) => void;
    piOpenUpdate?: () => void;
    piOpenWelcome?: (force?: boolean) => void;
    /** 并行槽位已安装标记（extras.js 用来防重复安装）。 */
    piParallelInstalled?: boolean;
    piPerf?: () => any;
    /** 会话导出（export-browser.js）。 */
    exportSessionFile?: (path: string) => void;
    /** 应用内浏览器入口（export-browser.js）。 */
    openInBrowser?: (url: string) => void;
    /** 浏览器当前地址回传。 */
    piBrowserUrl?: (url: string) => void;
    /** 浏览器元素选取结果回传。 */
    piBrowserPicked?: (html: string) => void;
    piPickedFiles?: (b64: string) => void;
    /** 通用确认对话框（app.js piConfirm）。 */
    piConfirmDialog?: (message: string, okText?: string, danger?: boolean) => Promise<boolean>;
    /** 通用输入对话框（app.js piPrompt）。 */
    piPromptDialog?: (message: string, value?: string, okText?: string) => Promise<string | null>;
    /** 口令输入对话框：masked input，值只进内存（加密备份/恢复用）。 */
    piPromptPassword?: (message: string, okText?: string) => Promise<string | null>;
    /** 轻提示（app.js toast）。 */
    piToast?: (msg: string) => void;
    /** 弹层开合（app.js showSheetLayer/hideSheetLayer，带底栏联动）。 */
    piShowSheet?: (sheet: HTMLElement, scrim: HTMLElement) => void;
    piHideSheet?: (sheet: HTMLElement, scrim: HTMLElement) => void;
    /** 收起抽屉（app.js closeDrawer）。 */
    piCloseDrawer?: () => void;
    /** Git 面板（git-panel.js）。 */
    piOpenGit?: () => void;
    piCloseGit?: () => boolean;
    /** Git 解析层（git-core.js UMD）。 */
    PiGitCore?: any;
    piRenderUpdateInfo?: () => void;
    piRpc?: (b64: string) => void;
    piRpcLog?: (line: string) => void;
    piRpcState?: (state: string, detail?: string) => void;
    piSendCmd?: (type: string, extra?: any, cb?: any) => void;
    piSetContext?: (pct: number, silent?: boolean) => void;
    piSetContextThreshold?: (n: number) => void;
    piSetDock?: (name: string, animate?: boolean) => void;
    piSetParallelSlots?: (n: number) => void;
    piSetPermissionLevel?: (level: string) => void;
    piSlotBoot?: (slot: number, msg: string) => void;
    piSlotLog?: (slot: number, line: string) => void;
    piSlotRpc?: (slot: number, b64: string) => void;
    piSlotRpcMany?: (slot: number, arr: string[]) => void;
    piSlotState?: (slot: number, state: string, detail?: string) => void;
    piStartUpdateDownload?: () => void;
    piState?: (state: string, detail?: string) => void;
    piSyncAccessChip?: () => void;
    piSystemThemeChanged?: (dark: boolean) => void;
    piTakeShare?: () => void;
    piTtsDone?: () => void;
    piUpdateDownload?: (d: any) => void;
    piUpdateResult?: (r: any) => void;
    piVoice?: (text: string, final: boolean) => void;
    piVoiceError?: (msg: string) => void;
    piWrite?: (b64: string) => void;
    piWriteMany?: (arr: string[]) => void;
  }
}

export {};
