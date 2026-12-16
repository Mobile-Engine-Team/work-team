import type { BrowserCertificateState, BrowserCertificateTrustPrompt, InnerBrowserDisplayState } from '@openwork/types/inner-browser-display';

export const INNER_BROWSER_LAYOUT_STATE = Object.freeze({
    AUTO: 0,
    NORMAL: 1,
    ENLARGED: 2,
});

export const innerBrowserSessionPartition = (windowId: string) =>
    `persist:custom-session-${windowId}`;

export const isBlankUrl = (url?: string) => !url || url === 'about:blank';

export const shouldShowTabLoading = (tab?: Tab) => Boolean(
    tab?.isLoading &&
    tab.isMainFrameLoading !== false &&
    !isBlankUrl(tab.url)
);

export type InnerBrowserTabCommand =
    | {type: 'startup-apply'; snapshot: BrowserStartupSnapshot; replace: boolean}
    | {type: 'startup-start'; revision: number}
    | {type: 'create'; url: string}
    | {type: 'navigate'; url: string}
    | {type: 'list'}
    | {type: 'close'; tabId: number}
    | {type: 'activate'; tabId: number}
    | {type: 'get-active'};

export interface BrowserLoadError {
    /** 失败导航的目标地址。 */
    url: string;
    /** Electron 网络错误码，0 表示调用阶段异常。 */
    errorCode: number;
    /** 用于错误页展示的错误说明。 */
    errorDescription: string;
}

export interface Tab {
    /** 当前标签是否可以后退；未收到 guest 状态时不启用按钮。 */
    canGoBack?: boolean;
    /** 当前标签是否可以前进；未收到 guest 状态时不启用按钮。 */
    canGoForward?: boolean;
    certificateState?: BrowserCertificateState;
    zoomFactor?: number;
    /** React tab 标识，同时作为 CDP targetId。 */
    id: number;
    /** guest 当前或待导航地址。 */
    url: string;
    /** guest 页面标题。 */
    title: string;
    /** guest favicon URL. */
    favicon?: string | null;
    /** 当前 tab 是否仍在加载。 */
    isLoading: boolean;
    /** 主框架导航期间是否允许显示加载状态。 */
    isMainFrameLoading?: boolean;
    /** 主框架最近一次加载错误。 */
    loadError?: BrowserLoadError | null;
}

export interface BrowserStartupTab {
    tab: Tab;
    draft: string;
    pendingUrl: string | null;
    navigationRevision: number;
}

export interface BrowserStartupSnapshot {
    revision: number;
    initialTabId: number;
    tabs: BrowserStartupTab[];
    activeTabId: number;
    settingsOpen: boolean;
    addressSelection: {tabId: number; start: number; end: number} | null;
}

export interface Bounds {
    /** 原生 view 内容区宽度。 */
    width: number;
    /** 原生 view 内容区高度。 */
    height: number;
}

export interface BrowserWindowBounds extends Bounds {
    /** 相对主窗口内容区的横坐标。 */
    x: number;
    /** 相对主窗口内容区的纵坐标。 */
    y: number;
}

export interface InnerBrowserOpenResult {
    /** 主进程是否成功打开 URL。 */
    ok: boolean;
    /** 实际使用的会话浏览器 id。 */
    windowId?: string;
    /** 规范化后的 URL。 */
    url?: string;
    /** 打开失败原因。 */
    error?: string;
}

export interface InnerBrowserCreateResult {
    ok: true;
    state: InnerBrowserDisplayState;
    /** 后台 view 是否已迁入主窗口接管。 */
    takeoverActive: boolean;
    /** 当前浏览器是否正在等待用户点击手动接管。 */
    manualTakeoverRequested: boolean;
}

export type DownloadDirectoryRequest =
    /** 读取当前持久设置。 */
    | { action: 'get' }
    /** 设置固定下载目录，并保留当前启用状态。 */
    | { action: 'select'; path: string }
    /** 仅为一个暂停下载选择目录。 */
    | { action: 'select-once'; downloadId: string; path: string }
    /** 启用或关闭固定目录。 */
    | { action: 'set-enabled'; enabled: boolean };

export type DownloadDirectoryResult =
    | { ok: true; path: string | null; enabled: boolean }
    | { ok: false; error: string };

export interface BrowserDownload {
    /** 主进程分配的下载生命周期标识。 */
    id: string;
    /** 当前展示或最终保存的文件名。 */
    filename: string;
    /** 已接收字节数。 */
    receivedBytes: number;
    /** 总字节数，未知时为 0。 */
    totalBytes: number;
    /** Electron 下载状态的 UI 投影。 */
    state: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';
}

/** 进行中和暂停中的下载都仍由主进程持有 DownloadItem。 */
export const isActiveDownload = (state: BrowserDownload['state']) =>
    state === 'progressing' || state === 'paused';

export interface BrowserFileChooserRequest {
    /** 触发选择器的 guest WebContents id。 */
    webContentsId: number;
    /** CDP 定位 file input 的节点 id。 */
    backendNodeId: number;
    /** input 是否允许多选。 */
    mode: 'selectSingle' | 'selectMultiple';
    /** 是否选择目录而非文件。 */
    directory: boolean;
    /** 原 input 的 accept 属性。 */
    accept?: string;
}

export interface BrowserFileEntry {
    /** 文件或目录显示名。 */
    name: string;
    /** 主进程返回的绝对路径。 */
    path: string;
    /** 是否可继续进入的目录。 */
    isDirectory: boolean;
    /** 文件大小；目录不返回。 */
    size?: number;
    /** 最近修改时间的 Unix 毫秒时间戳。 */
    modifiedAt?: number | string;
}

export type BrowserFileChooserAction =
    | { action: 'list'; path?: string }
    | { action: 'select'; webContentsId: number; backendNodeId: number; paths: string[] }
    | { action: 'cancel'; webContentsId: number; backendNodeId: number };

export type BrowserFileChooserResult =
    | { ok: true; path?: string; parentPath?: string; entries?: BrowserFileEntry[]; locations?: BrowserFileEntry[] }
    | { ok: false; error: string };

export interface BrowserPageDialogRequest {
    requestId: string;
    webContentsId: number;
    type: 'alert' | 'confirm';
    message: string;
}

export type BrowserPageDialogUpdate = BrowserPageDialogRequest | {requestId: string; type: 'closed'};

export interface ElectronAPI {
    onPageDialogOpened: (callback: (update: BrowserPageDialogUpdate) => void) => () => void;
    answerPageDialog: (requestId: string, accepted: boolean) => Promise<void>;
    getCertificateTrustPrompt: (tabId: number, revision: number) => Promise<{ ok: true; prompt: BrowserCertificateTrustPrompt | null }>;
    trustCertificate: (tabId: number, revision: number, confirmationId: string) => Promise<{ ok: true; approved: boolean }>;
    onCertificateStateChanged: (callback: (update: { tabId: number; state: BrowserCertificateState }) => void) => () => void;
    getDisplayState: (windowId: string) => Promise<{ ok: true; state: InnerBrowserDisplayState }>;
    getZoomFactor: (tabId: number) => Promise<number | null>;
    onZoomFactorChanged: (callback: (update: { tabId: number; zoomFactor: number; userInitiated: boolean }) => void) => () => void;
    syncBrowserPresentation: (request: BrowserPresentationRequest) => Promise<{ ok: true; presented?: boolean }>;
    browserStartupReady: (windowId: string) => Promise<void>;
    beginTakeover: (windowId: string, expectedRevision: number) => Promise<{ ok: true; state: InnerBrowserDisplayState }>;
    ackInteractionState: (instanceId: string, revision: number) => Promise<{ ok: true }>;
    onDisplayStateChanged: (callback: (state: InnerBrowserDisplayState) => void) => () => void;
    /** 按会话创建或复用后台浏览器。 */
    createInnerBrowser: (windowId: string) => Promise<InnerBrowserCreateResult>;
    /** 在指定会话中打开 URL。 */
    openUrl?: (windowId: string, url: string) => Promise<InnerBrowserOpenResult>;
    /** 销毁指定会话浏览器。 */
    deleteView: (windowId: string) => Promise<void>;
    /** 读取或修改下载目录。 */
    downloadDirectory?: (request: DownloadDirectoryRequest) => Promise<DownloadDirectoryResult>;
    /** 固定目录关闭时，接收暂停下载的选目录请求。 */
    onDownloadDirectoryRequested?: (callback: (downloadId: string) => void) => () => void;
    /** 取消主进程持有的 DownloadItem。 */
    cancelDownload?: (id: string) => Promise<boolean>;
    /** 接收下载进度和终态更新。 */
    onDownloadUpdated?: (callback: (download: BrowserDownload) => void) => () => void;
    /** 枚举文件或确认网页 file input。 */
    fileChooser?: (action: BrowserFileChooserAction) => Promise<BrowserFileChooserResult>;
    /** 接收被 CDP 截获的网页文件选择请求。 */
    onFileChooserOpened?: (callback: (request: BrowserFileChooserRequest) => void) => () => void;
    /** 同步 React tab 与 guest WebContents 的映射。 */
    syncTarget?: (windowId: string, tabId: number, webContentsId: number | null) => void;
    /** 接收 CDPProxy 发出的 tab 命令。 */
    onTabCommand?: (callback: (command: InnerBrowserTabCommand) => number | boolean | number[] | Promise<number | boolean | number[]>) => () => void;
    /** 默认迁移原生 view；presentationOnly 时仅同步接管视图的显隐和边界。 */
    toggleBaseWindow: (windowId: string, visible: boolean, bounds?: BrowserWindowBounds, presentationOnly?: boolean) => Promise<void>;
    /** 通知会话 renderer 切换普通或放大布局。 */
    toggleEnlargeWindow?: (windowId: string, windowStatus: number) => Promise<void>;
    /** 接收网页新窗口对应的 tab 创建请求。 */
    onNewTabRequest?: (callback: (url: string) => void) => () => void;
    /** 接收原生 view 尺寸变化。 */
    onBrowserViewBoundsChanged?: (callback: (bounds: Bounds) => void) => () => void;
    /** 接收当前会话人工接管状态。 */
    onRequestManualTakeover?: (callback: (windowId: string,takeover:boolean) => void) => () => void;
    /** 接收打开成功通知，展开所属任务的浏览器侧栏。 */
    onInnerBrowserOpened?: (callback: (windowId: string) => void) => () => void;
    /** 接收被壳导航守卫拦下的用户点击外链，在内置浏览器侧栏里打开。 */
    onOpenExternalLink?: (
        callback: (payload: { url: string; correlationId?: string }) => void,
    ) => () => void;
    /** 接收工具侧关闭浏览器的通知。 */
    onCloseInnerBrowserPanel?: (callback: (windowId: string) => void) => () => void;
    /** 接收接管区域布局状态。 */
    onRequestEnlargeWindow?: (callback: (windowId: string, windowStatus: number) => void) => () => void;
    /** 接收当前会话的自动化过程消息。 */
    onThinkingMessage?: (callback: (windowId:string,message:string) => void) => () => void;
    /** 结束接管并保留原生视图。 */
    endTakeover?: (windowId: string) => Promise<{ success: boolean } | undefined>;
    /** 接收原生 view 上方遮罩的显隐状态。 */
    onTakeoverOverlayVisibility?: (callback: (show: boolean) => void) => () => void;
    /** 清理指定持久分区的页面存储与 HTTP 缓存。 */
    clearSessionCache?: () => Promise<boolean>;
}

export interface BrowserPresentationRequest {
    windowId: string;
    instanceId: string;
    bindingId: string;
    visible: boolean;
    release: boolean;
    bounds?: BrowserWindowBounds;
    fitWidth?: boolean;
    startup?: {snapshot: BrowserStartupSnapshot; commit: boolean};
}

declare global {
    interface Window {
        electronAPIBrower: ElectronAPI;
    }

    namespace Electron {
        interface WebviewTitleUpdatedEvent extends Event {
            title: string;
        }

        interface WebviewNavigationEvent extends Event {
            url: string;
            /** 页内导航是否发生在主框架；完整页面导航不提供该字段。 */
            isMainFrame?: boolean;
        }

        interface WebviewFailLoadEvent extends Event {
            errorCode: number;
            errorDescription: string;
            validatedURL: string;
            isMainFrame?: boolean;
        }

        interface WebviewNewWindowEvent extends Event {
            url: string;
            preventDefault(): void;
        }

        interface WebviewContextMenuEvent extends Event {
            params: {x: number; y: number; selectionText: string};
        }

        interface WebviewFaviconUpdatedEvent extends Event {
            favicons: string[];
        }

        interface WebviewTag extends HTMLElement {
            addEventListener(
                type: 'context-menu',
                listener: (this: WebviewTag, ev: WebviewContextMenuEvent) => void,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'page-title-updated',
                listener: (this: WebviewTag, ev: WebviewTitleUpdatedEvent) => any,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'page-favicon-updated',
                listener: (this: WebviewTag, ev: WebviewFaviconUpdatedEvent) => void,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'did-start-navigation',
                listener: (this: WebviewTag, ev: Event & { isMainFrame: boolean; isInPlace: boolean }) => void,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'did-navigate' | 'did-navigate-in-page',
                listener: (this: WebviewTag, ev: WebviewNavigationEvent) => any,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'did-fail-load',
                listener: (this: WebviewTag, ev: WebviewFailLoadEvent) => any,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'load-commit',
                listener: (this: WebviewTag, ev: Event) => any,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: 'new-window',
                listener: (this: WebviewTag, ev: WebviewNewWindowEvent) => any,
                options?: boolean | AddEventListenerOptions
            ): void;
            addEventListener(
                type: string,
                listener: EventListenerOrEventListenerObject,
                options?: boolean | AddEventListenerOptions
            ): void;
            getZoomFactor(): number;
            setZoomFactor(factor: number): void;
            getWebContentsId(): number;
            inspectElement(x: number, y: number): void;
            insertCSS(css: string): Promise<string>;
            executeJavaScript(code: string, userGesture?: boolean): Promise<any>;
            getTitle(): string;
            getURL(): string;
            isLoading(): boolean;
            /** 查询 guest 是否存在可后退的历史记录。 */
            canGoBack(): boolean;
            /** 查询 guest 是否存在可前进的历史记录。 */
            canGoForward(): boolean;
            goBack(): void;
            goForward(): void;
            reload(): void;
            stop(): void;
            loadURL(url: string): Promise<void>;
            src: string;
            dataset: DOMStringMap;
        }
    }
}
