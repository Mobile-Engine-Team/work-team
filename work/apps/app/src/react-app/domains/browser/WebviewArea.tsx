import {memo, useCallback, useEffect, useLayoutEffect, useRef,useState } from 'react';
import {createPortal} from 'react-dom';
import {innerBrowserSessionPartition, isBlankUrl, Tab} from './utils/types';
import type {BrowserPageDialogRequest} from './utils/types';
import './css/BrowserApp.css';
import {browserLogger as log} from './utils/logger';
import {BrowserLoadingState} from './BrowserLoadingState';
import {BrowserConfirmDialog} from './BrowserConfirmDialog';
import {BrowserEmptyState} from './BrowserEmptyState';
import {BrowserErrorPage} from './BrowserErrorPage';
import {isAbortedBrowserNavigation} from './utils/browser-navigation';
import contextMenuCheckIcon from './assets/otherOperation/check-icon.svg';
import contextMenuClearCacheIcon from './assets/otherOperation/clearCache-icon.svg';
import contextMenuCopyIcon from './assets/otherOperation/copy-icon.svg';

const IGNORED_LOAD_ERROR_CODES = new Set([-3]);

type CacheNotice =
    | {kind: 'success'; tabId: number}
    | {kind: 'error'};

const isErrorPageTitle = (title: string) =>
    title.includes('无法访问') ||
    title.includes('无法显示') ||
    title.includes('This site can') ||
    title.includes('This page can');

interface WebviewAreaProps {
    deferNavigation?: boolean;
    /** 全部 tab 元数据。 */
    tabs: Tab[];
    /** 当前可见 guest 对应的 tabId。 */
    activeTabId: number;
    /** 合并 guest 导航、标题和加载事件。 */
    onTabUpdate: (tabId: number, updates: Partial<Tab>) => void;
    /** 同步活动 tab 的地址栏。 */
    onUrlChange: (url: string) => void;
    /** 同步活动 tab 的全局加载按钮。 */
    onLoadingChange: (loading: boolean) => void;
    /** 将网页弹窗转换为新 tab。 */
    onOpenUrlInNewTab: (url: string) => void;
    /** 地址栏当前值，错误重试时优先使用。 */
    currentInputUrl: string;
    /** tabId 到真实 guest 元素的命令索引。 */
    webviewRefs: React.MutableRefObject<Map<number, Electron.WebviewTag>>;
    /** 当前会话浏览器的 WindowManager id。 */
    viewId: string;
}

export const WebviewArea = memo(({
                                     tabs,
                                     activeTabId,
                                     onTabUpdate,
                                     onUrlChange,
                                     onLoadingChange,
                                     onOpenUrlInNewTab,
                                     currentInputUrl,
                                     webviewRefs,
                                     viewId,
                                     deferNavigation = false,
                                 }: WebviewAreaProps) => {
    const deferNavigationRef = useRef(deferNavigation);
    deferNavigationRef.current = deferNavigation;
    const [contextMenu, setContextMenu] = useState<{
        x: number; y: number; tabId: number;
        selectionText: string; guestX: number; guestY: number;
    } | null>(null);
    const [cacheNotice, setCacheNotice] = useState<CacheNotice | null>(null);
    const [pageDialogs, setPageDialogs] = useState<BrowserPageDialogRequest[]>([]);
    const pageDialog = pageDialogs[0];
    const contextMenuRef = useRef<HTMLDivElement>(null);
    // guest 事件监听器通过 ref 读取最新活动 tab，避免重复解绑。
    const activeTabIdRef = useRef(activeTabId);
    const tabsRef = useRef<Tab[]>(tabs);

    // 主框架加载失败时用自定义错误页覆盖 webview，避免用户看到空白页。
    const showLoadError = useCallback((
        tab: Tab,
        error: { url?: string; errorCode?: number; errorDescription?: string }
    ) => {
        if (webviewRefs.current.get(tab.id)?.dataset.userStopped === 'true') return;
        if (tab.id === activeTabIdRef.current) {
            onLoadingChange(false);
        }
        const failedUrl = error.url || tab.url;
        onTabUpdate(tab.id, {
            isLoading: false,
            isMainFrameLoading: false,
            title: failedUrl,
            loadError: {
                url: failedUrl,
                errorCode: error.errorCode ?? 0,
                errorDescription: error.errorDescription || '页面加载失败',
            },
        });
    }, [onLoadingChange, onTabUpdate, webviewRefs]);
    const closeContextMenu = useCallback(() => {
        setContextMenu(null);
    }, []);

    const handleClearCache = async () => {
        if (!contextMenu) return;
        const {tabId} = contextMenu;
        if (!webviewRefs.current.has(tabId)) return;
        closeContextMenu();

        try {
            const success = await window.electronAPIBrower?.clearSessionCache?.();
            setCacheNotice(success ? {kind: 'success', tabId} : {kind: 'error'});
        } catch {
            setCacheNotice({kind: 'error'});
        }
    };

    const dismissCacheNotice = () => {
        setCacheNotice(null);
        if (cacheNotice?.kind === 'success') {
            webviewRefs.current.get(cacheNotice.tabId)?.reload();
        }
    };

    useEffect(() => window.electronAPIBrower?.onPageDialogOpened(update => {
        setPageDialogs(current => update.type === 'closed'
            ? current.filter(request => request.requestId !== update.requestId)
            : [...current, update]);
    }), []);

    const answerPageDialog = async (accepted: boolean) => {
        if (!pageDialog) return;
        try {
            await window.electronAPIBrower?.answerPageDialog(pageDialog.requestId, accepted);
        } catch (error) {
            log.error('[chat:InnerBrowser] Failed to answer page dialog:', error);
        }
    };

    useEffect(() => {
        // guest 事件回调长期存活，通过 ref 读取最新 tab 列表和活动项。
        activeTabIdRef.current = activeTabId;
        tabsRef.current = tabs;
    }, [activeTabId, tabs]);

    useEffect(closeContextMenu, [activeTabId, closeContextMenu]);

    useLayoutEffect(() => {
        const menu = contextMenuRef.current;
        if (!contextMenu || !menu) return;
        const {width, height} = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.min(contextMenu.x, window.innerWidth - width - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(contextMenu.y, window.innerHeight - height - 8))}px`;
    }, [contextMenu]);

    /** 为 guest 绑定一次事件，并把稳定 tabId 与易变 webContentsId 同步给主进程/CDP。 */
    const attachWebviewListeners = useCallback((webview: Electron.WebviewTag, tab: Tab) => {
        // 同一元素已安装监听；重渲染不再重复上报目标映射。
        if (webview.dataset.listenersAttached) return;

        webview.addEventListener('ipc-message', {
            handleEvent(event: Event & {channel: string; args: unknown[]}) {
                if (event.channel === 'first-contentful-paint' && event.args[0] === webview.getURL()) {
                    webview.dataset.contentPainted = 'true';
                    if (typeof event.args[1] === 'string') {
                        onTabUpdate(tab.id, { favicon: event.args[1] });
                    }
                }
            }
        });

        // 只读取原生历史能力，按 tabId 回写，后台标签同样保持更新。
        const syncNavigationState = () => {
            if (webview.dataset.domReady !== 'true') return;
            onTabUpdate(tab.id, {
                canGoBack: webview.canGoBack(),
                canGoForward: webview.canGoForward(),
            });
        };

        const registerTarget = () => {
            const webContentsId = webview.getWebContentsId();
            if (!Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
                return;
            }
            // 将 React tabId 与 Electron guest id 绑定，供主进程 CDPProxy 查找目标。
            window.electronAPIBrower?.syncTarget?.(
                viewId,
                tab.id,
                webContentsId,
            );
        };
        const registerAttachedTarget = () => {
            try {
                registerTarget();
            } catch {
                log.info(`[chat:InnerBrowser] Waiting for webview attachment: tabId=${tab.id}`);
            }
        };
        webview.addEventListener('did-attach', registerTarget);
        webview.addEventListener('dom-ready', () => {
            webview.dataset.domReady = 'true';
            syncNavigationState();
        });
        registerAttachedTarget();

        // 页面标题更新
        webview.addEventListener('page-title-updated', (e: Event & { title: string }) => {
            if (deferNavigationRef.current) return;
            // 某些网络错误只更新内部错误页标题，不一定再次触发 did-fail-load。
            if (isErrorPageTitle(e.title)) {
                showLoadError(tab, { url: webview.src || tab.url });
                return;
            }

            onTabUpdate(tab.id, { title: e.title });
        });

        webview.addEventListener('page-favicon-updated', (e) => {
            if (deferNavigationRef.current) return;
            onTabUpdate(tab.id, { favicon: e.favicons[0] ?? null });
        });

        // 将 guest 最终 URL 回写 tab；仅活动 tab 同步地址栏。
        const handleNavigate = (e: Electron.WebviewNavigationEvent) => {
            syncNavigationState();
            if (deferNavigationRef.current || e.isMainFrame === false) return;
            if (e.type === 'did-navigate') delete webview.dataset.contentPainted;
            const currentTab = tabsRef.current.find(item => item.id === tab.id);
            const currentUrl = currentTab?.url || tab.url;
            // 首次就绪前忽略启动空白页回写，后续允许正常导航回空白页。
            if (
                isBlankUrl(e.url) &&
                !isBlankUrl(currentUrl) &&
                webview.dataset.domReady !== 'true'
            ) {
                return;
            }
            onTabUpdate(tab.id, { url: e.url, loadError: null });
            // 完整导航会替换 document；页内导航也会进入此处，但注入标记会直接跳过。
            injectWebviewScripts(webview)
            if (tab.id === activeTabIdRef.current) {
                closeContextMenu();
                onUrlChange(e.url);
            }
        };

        webview.addEventListener('did-navigate', handleNavigate);
        webview.addEventListener('did-navigate-in-page', handleNavigate);

        webview.addEventListener('did-start-navigation', e => {
            if (deferNavigationRef.current || !e.isMainFrame || e.isInPlace) return;
            delete webview.dataset.userStopped;
            delete webview.dataset.contentPainted;
            onTabUpdate(tab.id, { isMainFrameLoading: true, favicon: null });
        });

        // 加载状态
        const handleLoadStart = () => {
            if (deferNavigationRef.current) return;
            // 两个事件共同覆盖网络开始到主框架 commit 的加载阶段。
            if (tab.id === activeTabIdRef.current) {
                onLoadingChange(true);
            }
            onTabUpdate(tab.id, { isLoading: true, loadError: null });
        };
        webview.addEventListener('did-start-loading', handleLoadStart);
        webview.addEventListener('load-commit', handleLoadStart);

        webview.addEventListener('did-stop-loading', () => {
            syncNavigationState();
            if (deferNavigationRef.current) return;
            if (tab.id === activeTabIdRef.current) {
                onLoadingChange(false);
            }
            const title = webview.getTitle();
            if (isErrorPageTitle(title)) {
                showLoadError(tab, { url: webview.src || tab.url });
                return;
            }

            onTabUpdate(tab.id, { isLoading: false, isMainFrameLoading: false, title });
        });

        // 只处理主框架失败；子资源失败不应覆盖整个页面。
        webview.addEventListener('did-fail-load', (e: Event & {
            errorCode: number;
            errorDescription: string;
            validatedURL: string;
            isMainFrame?: boolean;
        }) => {
            if (IGNORED_LOAD_ERROR_CODES.has(e.errorCode) || e.isMainFrame === false) {
                return;
            }

            const failedUrl = e.validatedURL || webview.src || tab.url;
            log.error(`[chat:InnerBrowser] Page load failed (${e.errorCode}): ${e.errorDescription} ${failedUrl}`);
            showLoadError(tab, {
                url: failedUrl,
                errorCode: e.errorCode,
                errorDescription: e.errorDescription,
            });
        });


        // 脚本运行在被浏览页面上下文；window.__webviewScriptsLoaded 保证每次文档只注入一次。
        const injectWebviewScripts = (webview: Electron.WebviewTag) => {
            const script = `
            (function() {
                // 标记挂在当前 document 的 window 上；新文档会自然获得新的标记空间。
                if (window.__webviewScriptsLoaded) {
                    return;
                }
                window.__webviewScriptsLoaded = true;

                // 仅在 Electron 未提供插件信息时补齐，不覆盖页面可见的真实值。
                if (!navigator.plugins || navigator.plugins.length === 0) {
                    Object.defineProperty(navigator, 'plugins', {
                        get: () => [
                            { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
                            { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' }
                        ],
                        configurable: false
                    });
                }

                // 仅为空时补齐语言顺序，与主进程 Accept-Language 保持一致。
                if (!navigator.languages || navigator.languages.length === 0) {
                    Object.defineProperty(navigator, 'languages', {
                        get: () => ['zh-CN', 'zh', 'en'],
                        configurable: false
                    });
                }

                // 缺失时提供稳定硬件值，避免站点因 undefined 进入降级分支。
                if (!navigator.hardwareConcurrency) {
                    Object.defineProperty(navigator, 'hardwareConcurrency', {
                        get: () => 8,
                        configurable: false
                    });
                }

                if (!navigator.deviceMemory) {
                    Object.defineProperty(navigator, 'deviceMemory', {
                        get: () => 8,
                        configurable: false
                    });
                }

                // 通知权限统一表现为拒绝，避免网页反复请求桌面通知。
                if (navigator.permissions && navigator.permissions.query) {
                    const originalQuery = navigator.permissions.query.bind(navigator.permissions);
                    navigator.permissions.query = function(parameters) {
                        return originalQuery(parameters).then(result => {
                            if (parameters.name === 'notifications') {
                                result.state = 'denied';
                            }
                            return result;
                        });
                    };
                }

            })();
        `;
            // 在 guest 页面上下文补齐兼容行为；false 表示不伪造用户手势。
            webview.executeJavaScript(script, false).catch(error => {
                log.error('[chat:InnerBrowser] Failed to inject scripts:', error);
            });
        };

        // 兼容 guest new-window 事件；主进程侧仍会 deny 原生窗口创建。
        webview.addEventListener('new-window', (e: Event & { url: string; preventDefault: () => void }) => {
            e.preventDefault();
            if (e.url) {
                // 模拟浏览器行为：网页请求新窗口时在内置浏览器中创建新标签，而不是覆盖当前标签。
                onOpenUrlInNewTab(e.url);
            }
        });


        // 右键菜单事件
        webview.addEventListener('context-menu', e => {
            e.preventDefault();
            const {x, y, selectionText} = e.params;
            const rect = webview.getBoundingClientRect();
            // Electron 的右键坐标已包含 webview 在宿主页中的偏移。
            setContextMenu({
                x: x + 4,
                y: y + 4,
                tabId: tab.id, selectionText,
                guestX: x - rect.left, guestY: y - rect.top,
            });
        });

        webview.dataset.listenersAttached = 'true';
    }, [activeTabId, closeContextMenu, isBlankUrl, isErrorPageTitle, onLoadingChange, onOpenUrlInNewTab, onTabUpdate, onUrlChange, showLoadError, viewId]);

    // ref 回调是 guest 创建/销毁与主进程 target 注册之间的唯一汇合点。
    const setWebviewRef = useCallback((el: Electron.WebviewTag | null, tab: Tab) => {
        if (el) {
            webviewRefs.current.set(tab.id, el);
            attachWebviewListeners(el, tab);

            // ref 回调可能重复执行，src 只初始化一次，避免无意中重新导航。
            if (!el.dataset.initialSrcSet) {
                el.src = deferNavigation ? 'about:blank' : tab.url || 'about:blank';
                el.dataset.initialSrcSet = 'true';
            }
        } else {
            // guest 卸载后删除本地命令索引。
            webviewRefs.current.delete(tab.id);
        }
    }, [attachWebviewListeners, deferNavigation, webviewRefs]);

    // 兼容仍从 window.activeWebview 读取当前 guest 的菜单和调试入口。
    useEffect(() => {
        (window as any).activeWebview = webviewRefs.current.get(activeTabId);
    }, [activeTabId, webviewRefs]);

    /** 从当前地址栏重新导航，避免 reload 内部错误页。 */
    const handleRetry = useCallback((tab: Tab) => {
        const webview = webviewRefs.current.get(tab.id);
        let target = currentInputUrl || tab.url || tab.loadError?.url || '';
        if (target && !target.startsWith('http') && !target.startsWith('file://') && !target.startsWith('about:')) {
            target = 'https://' + target;
        }
        // 错误页的重试必须按地址栏当前值重新加载，不能只 reload 已失败的内部错误页。
        if (tab.id === activeTabIdRef.current) {
            onLoadingChange(true);
            onUrlChange(target);
        }
        onTabUpdate(tab.id, { url: target, title: target, favicon: null, isLoading: true, loadError: null });

        if (webview) {
            delete webview.dataset.userStopped;
            webview.loadURL(target).catch(error => {
                if (webview.dataset.userStopped === 'true') return;
                if (isAbortedBrowserNavigation(error)) return;
                log.error('[chat:InnerBrowser] Retry navigation failed:', error);
                if (tab.id === activeTabIdRef.current) {
                    onLoadingChange(false);
                }
                onTabUpdate(tab.id, {
                    isLoading: false,
                    loadError: {
                        url: target,
                        errorCode: 0,
                        errorDescription: error instanceof Error ? error.message : '页面加载失败',
                    },
                });
            });
        }
    }, [currentInputUrl, onLoadingChange, onTabUpdate, onUrlChange, webviewRefs]);

    return (
        <div className="browser-content">
            {tabs.map(tab => (
                <div
                    key={tab.id}
                    style={{
                        // 非活动 guest 仅隐藏不卸载，保留页面状态、历史和 CDP target。
                        display: tab.id === activeTabId ? 'flex' : 'none',
                        width: '100%',
                        height: '100%',
                        position: 'relative'
                    }}
                >
                    <webview
                        ref={el => setWebviewRef(el as Electron.WebviewTag, tab)}
                        // 固定桌面 Chrome UA，避免站点因 Electron UA 进入嵌入式浏览器降级页。
                        useragent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36"
                        // 每个会话使用独立持久分区，隔离 Cookie、缓存和登录态。
                        partition={innerBrowserSessionPartition(viewId)}
                        // 错误页展示时禁用 guest 命中测试，让覆盖层按钮可正常点击。
                        style={{ width: '100%', height: '100%', pointerEvents: tab.loadError ? 'none' : 'auto' }}
                        // 允许 guest 发出 new-window 事件；主进程仍会 deny 原生窗口并转换为 tab。
                        // @ts-expect-error React 会移除未知布尔属性；Electron 需要保留 allowpopups 属性。
                        allowpopups="true"
                    />
                    {(deferNavigation || (
                        tab.isLoading && tab.isMainFrameLoading &&
                        !isBlankUrl(tab.url) && !tab.loadError
                    )) && (
                        <BrowserLoadingState phase={deferNavigation ? 'starting' : 'page'} />
                    )}
                    {!deferNavigation && isBlankUrl(tab.url) && !tab.isLoading && !tab.loadError && (
                        <BrowserEmptyState />
                    )}
                    {tab.loadError && (
                        <BrowserErrorPage error={tab.loadError} certificateState={tab.certificateState} onRetry={() => handleRetry(tab)} />
                    )}
                </div>
            ))}
            {contextMenu && createPortal(<>
                <div
                    className="browser-context-backdrop"
                    onPointerDown={event => {
                        if (event.button === 0) closeContextMenu();
                    }}
                    onContextMenu={event => {
                        event.preventDefault();
                        setContextMenu(current => current && ({
                            ...current, x: event.clientX + 4, y: event.clientY + 4,
                        }));
                    }}
                />
                <div
                    className="custom-context-menu"
                    ref={contextMenuRef}
                    style={{
                        position: 'fixed',
                        left: contextMenu.x,
                        top: contextMenu.y,
                        zIndex: 10000,
                    }}
                >
                    <button
                        type="button"
                        className="menu-item"
                        disabled={contextMenu.selectionText.length === 0}
                        onClick={async () => {
                            try {
                                await navigator.clipboard.writeText(contextMenu.selectionText);
                                closeContextMenu();
                            } catch (error) {
                                log.error('[chat:InnerBrowser] Copy failed:', error);
                            }
                        }}
                    >
                        <img src={contextMenuCopyIcon} alt="" aria-hidden="true" />
                        复制
                    </button>
                    <button
                        type="button"
                        className="menu-item"
                        onClick={() => {
                            const webview = webviewRefs.current.get(contextMenu.tabId);
                            if (webview) {
                                webview.inspectElement(
                                    contextMenu.guestX,
                                    contextMenu.guestY,
                                );
                            }
                            closeContextMenu();
                        }}
                    >
                        <img src={contextMenuCheckIcon} alt="" aria-hidden="true" />
                        检查
                    </button>
                    <button
                        type="button"
                        className="menu-item"
                        onClick={() => void handleClearCache()}
                    >
                        <img src={contextMenuClearCacheIcon} alt="" aria-hidden="true" />
                        清除缓存
                    </button>
                </div>
            </>, document.body)}
            {pageDialog && (
                <BrowserConfirmDialog
                    key={pageDialog.requestId}
                    title="网页提示"
                    description={pageDialog.message}
                    confirmLabel="确定"
                    hideCancel={pageDialog.type === 'alert'}
                    onConfirm={() => void answerPageDialog(true)}
                    onCancel={() => void answerPageDialog(false)}
                />
            )}
            {cacheNotice && (
                <BrowserConfirmDialog
                    title={cacheNotice.kind === 'success' ? '缓存已清除' : '清除缓存失败'}
                    description={cacheNotice.kind === 'success'
                        ? '点击确定重新加载页面。'
                        : '请稍后重试。'}
                    confirmLabel="确定"
                    hideCancel
                    onConfirm={dismissCacheNotice}
                    onCancel={dismissCacheNotice}
                />
            )}
        </div>
    );
});

WebviewArea.displayName = 'WebviewArea';
