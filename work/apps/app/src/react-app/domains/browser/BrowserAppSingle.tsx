import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {TabBar} from './TabBar';
import {NavigationBar} from './NavigationBar';
import {BrowserSettingsPage} from './BrowserSettingsPage';
import {WebviewArea} from './WebviewArea';
import {useTabs} from './utils/useTabs';
import {shouldShowTabLoading, isActiveDownload, type BrowserDownload, type BrowserFileChooserRequest, Tab} from "./utils/types";
import './css/BrowserApp.css';
import {TakeoverOverlay} from './TakeoverOverlay';
import {ThinkingMessage} from './ThinkingMessage';
import {browserLogger as log} from './utils/logger';
import {FileDialogModal} from './FileDialogModal';
import {useBrowserDisplayState} from './utils/useBrowserDisplayState';
import {BrowserInputShield} from './BrowserInputShield';
import {BrowserCertificateDialog} from './BrowserCertificateDialog';
import type {BrowserCertificateTrustPrompt} from '@openwork/types/inner-browser-display';
import type {BrowserStartupSnapshot} from './utils/types';
import {createBrowserTab, isAbortedBrowserNavigation, normalizeBrowserAddress, waitForBrowserGuest} from './utils/browser-navigation';

type DownloadDirectoryDialog =
    | {kind: 'persistent'}
    | {kind: 'pending-download'; downloadId: string};

export const BrowserApp = () => {
    // 地址栏草稿与 tab.url 分离，确认导航后才写入 guest。
    const [inputUrl, setInputUrl] = useState('');
    const addressInputRef = useRef<HTMLInputElement>(null);
    const draftsRef = useRef(new Map<number, string>());
    const editingRef = useRef(new Set<number>());
    const [starting, setStarting] = useState(false);
    const startupRef = useRef<{
        snapshot: BrowserStartupSnapshot; replace: boolean; baseTabId: number; settingsOpened: boolean;
        started: Map<number, number>;
    } | null>(null);
    const navigateTabRef = useRef<(tabId: number, url: string) => void>(() => {});
    const openSettingsRef = useRef<(() => Promise<void>) | null>(null);
    // URL query 中的会话浏览器 id。
    const [windowId, setWindowId] = useState('');
    const {state: displayState} = useBrowserDisplayState(windowId, Boolean(windowId));
    const displayStateRef = useRef(displayState);
    displayStateRef.current = displayState;
    // null 表示设置页未打开，空字符串表示正在读取目录。
    const [downloadDirectory, setDownloadDirectory] = useState<string | null>(null);
    // 关闭时每个新下载都会暂停并单独询问目录。
    const [downloadDirectoryEnabled, setDownloadDirectoryEnabled] = useState(false);
    // 主进程推送的最近下载状态，最多保留 10 项。
    const [downloads, setDownloads] = useState<BrowserDownload[]>([]);
    // 非空时显示网页 file input 对应的文件选择器。
    const [fileChooserRequest, setFileChooserRequest] = useState<BrowserFileChooserRequest | null>(null);
    // 区分修改固定目录和为单个暂停下载选择目录。
    const [downloadDirectoryRequests, setDownloadDirectoryRequests] = useState<DownloadDirectoryDialog[]>([]);
    const downloadDirectoryRequest = downloadDirectoryRequests[0] ?? null;

    const {
        tabs,
        setTabs,
        activeTabId,
        setActiveTabId,
        createTab,
        closeTab,
        updateTab,
        zoomFactor,
        showZoomTooltip,
    } = useTabs();
    // tabId -> <webview> 的命令索引。导航按钮必须作用于真实 guest，而不是 React 元数据。
    const webviewRefs = useRef<Map<number, Electron.WebviewTag>>(new Map());
    // Electron 事件订阅只注册一次，通过 ref 读取最新状态，避免闭包捕获初始化时的 tab。
    const tabsRef = useRef<Tab[]>([]);
    const activeTabIdRef = useRef<number>(0);
    // 同一次 window.open 可能同时从主进程和 webview 事件上报，按 URL 短时间去重避免重复开两个标签。
    const recentNewTabRequestsRef = useRef<Map<string, number>>(new Map());
    const activeTab = tabs.find(t => t.id === activeTabId);
    const [certificatePrompt, setCertificatePrompt] = useState<(BrowserCertificateTrustPrompt & {tabId: number; revision: number}) | null>(null);
    const [confirmingCertificate, setConfirmingCertificate] = useState(false);
    const [certificateError, setCertificateError] = useState<string | null>(null);
    const certificateRequestRef = useRef(0);
    const preparingCertificateRef = useRef(false);
    const confirmingCertificateRef = useRef(false);
    const currentCertificateRevision = activeTab?.certificateState?.revision;
    const visibleCertificatePrompt = certificatePrompt?.tabId === activeTabId
        && certificatePrompt.revision === currentCertificateRevision
        && activeTab?.certificateState?.canTrust ? certificatePrompt : null;
    useEffect(() => {
        certificateRequestRef.current += 1;
        setCertificatePrompt(null);
        setCertificateError(null);
    }, [activeTabId, currentCertificateRevision]);
    // 使用 ref 保持对 closeTab 的最新引用，避免将其加入初始化 useEffect 的依赖数组
    const closeTabRef = useRef<(tabId: number, notifyTarget?: boolean) => boolean>(() => false);
    // loading 状态由 webview 事件回传，用于驱动刷新按钮在“刷新/停止”之间切换。
    /** 将 guest 加载状态写回当前活动 tab。 */
    const handleLoadingChange = useCallback((loading: boolean) => {
        const targetId = activeTabIdRef.current;
        if (targetId) {
            updateTab(targetId, { isLoading: loading });
        }
    }, [updateTab]);

    /** 合并主进程 setWindowOpenHandler 与 guest new-window 对同一次弹窗的重复上报。 */
    const openUrlInNewTab = useCallback((url: string) => {
        if (!url || url === 'about:blank') return;

        const now = Date.now();
        const lastOpenedAt = recentNewTabRequestsRef.current.get(url) || 0;
        if (now - lastOpenedAt < 500) {
            return;
        }

        recentNewTabRequestsRef.current.set(url, now);
        for (const [requestUrl, openedAt] of recentNewTabRequestsRef.current) {
            if (now - openedAt > 5000) {
                recentNewTabRequestsRef.current.delete(requestUrl);
            }
        }

        createTab(url);
    }, [createTab]);

    // 同步 refs 以便在全局方法和事件回调中访问最新状态
    useEffect(() => {
        tabsRef.current = tabs;
        activeTabIdRef.current = activeTabId;
    }, [tabs, activeTabId]);
    const activeUrl = activeTab?.url;
    useEffect(() => {
        setInputUrl(draftsRef.current.get(activeTabId) ?? activeUrl ?? '');
    }, [activeTabId, activeUrl]);

    const changeAddress = (draft: string) => {
        editingRef.current.add(activeTabId);
        draftsRef.current.set(activeTabId, draft);
        setInputUrl(draft);
    };
    const syncAddress = (url: string) => {
        if (editingRef.current.has(activeTabId)) return;
        draftsRef.current.set(activeTabId, url);
        setInputUrl(url);
    };



    // 命令监听与就绪确认在布局提交时安装，不依赖尚未展示的外壳绘制首帧。
    useLayoutEffect(() => {
        // viewId/windowId 关联会话与后台 WindowManager，initialUrl 只用于首个 tab。
        const params = new URLSearchParams(window.location.search);
        const initialUrl = params.get('initialUrl') || 'about:blank';
        const viewId = params.get('viewId') || '';

        // 将 viewId 存储到 window 对象供其他组件使用
        setWindowId(viewId)
        log.info('[chat:InnerBrowser] Initialized with viewId:', viewId);

        const initialTab = createBrowserTab(initialUrl);
        setTabs([initialTab]);
        setActiveTabId(initialTab.id);
        setInputUrl(initialUrl);
        // 初始化只读取开关；具体目录在用户打开设置页时再加载。
        window.electronAPIBrower?.downloadDirectory?.({action: 'get'}).then(result => {
            if (result?.ok) {
                setDownloadDirectoryEnabled(result.enabled);
            }
        }).catch(error => {
            log.error('[chat:InnerBrowser] Failed to get download directory:', error);
        });

        // 监听新标签页请求
        const unsubscribe = window.electronAPIBrower?.onNewTabRequest?.((url: string) => {
            openUrlInNewTab(url);
        });
        const unsubscribeCertificate = window.electronAPIBrower?.onCertificateStateChanged?.(({ tabId, state }) => {
            updateTab(tabId, { certificateState: state });
        });
        // CDPProxy 通过 MessagePort 发出 tab 命令；返回值会作为同一端口上的命令结果回传。
        const unsubscribeTabCommand = window.electronAPIBrower?.onTabCommand?.(async (command) => {
            if (command.type === 'startup-apply') {
                const previous = startupRef.current;
                if (previous && previous.snapshot.revision >= command.snapshot.revision) return previous.snapshot.revision;
                const startup = {...(previous ?? {
                    replace: command.replace, baseTabId: activeTabIdRef.current,
                    started: new Map<number, number>(), settingsOpened: false,
                }), snapshot: command.snapshot};
                startupRef.current = startup;
                if (startup.snapshot.revision === 0) return 0;
                const actualId = (id: number) => !startup.replace && id === startup.snapshot.initialTabId ? startup.baseTabId : id;
                const imported = startup.snapshot.tabs.map(item => {
                    const id = actualId(item.tab.id);
                    draftsRef.current.set(id, item.draft);
                    editingRef.current.add(id);
                    const existing = !startup.replace && id === startup.baseTabId
                        ? tabsRef.current.find(tab => tab.id === id) : null;
                    return existing ? {...existing, isLoading: item.pendingUrl ? true : existing.isLoading}
                        : {...item.tab, id, url: item.pendingUrl ?? 'about:blank', loadError: null};
                });
                const importedIds = new Set(imported.map(tab => tab.id));
                const previousIds = new Set(previous?.snapshot.tabs.map(item => actualId(item.tab.id)));
                flushSync(() => {
                    setStarting(true);
                    setTabs(startup.replace ? imported : [
                        ...tabsRef.current.filter(tab => !importedIds.has(tab.id) && !previousIds.has(tab.id)),
                        ...imported,
                    ]);
                    setActiveTabId(actualId(startup.snapshot.activeTabId));
                    setInputUrl(startup.snapshot.tabs.find(item => item.tab.id === startup.snapshot.activeTabId)?.draft ?? '');
                });
                await Promise.all(imported.map(tab => {
                    const guest = webviewRefs.current.get(tab.id);
                    if (!guest) throw new Error('浏览器标签尚未就绪');
                    return waitForBrowserGuest(guest);
                }));
                return startup.snapshot.revision;
            }
            if (command.type === 'startup-start') {
                const startup = startupRef.current;
                if (!startup || startup.snapshot.revision !== command.revision) return false;
                flushSync(() => setStarting(false));
                if (displayStateRef.current?.inputBlocked) return false;
                for (const item of startup.snapshot.tabs) {
                    if (startup.started.get(item.tab.id) === item.navigationRevision) continue;
                    const id = !startup.replace && item.tab.id === startup.snapshot.initialTabId ? startup.baseTabId : item.tab.id;
                    const guest = webviewRefs.current.get(id);
                    if (item.navigationRevision === 0 || !guest) continue;
                    if (!item.pendingUrl) {
                        guest.stop();
                    } else {
                        // about:blank 的 dom-ready 只负责准备 guest，不等待目标网页加载完成。
                        await waitForBrowserGuest(guest);
                        navigateTabRef.current(id, item.pendingUrl);
                    }
                    startup.started.set(item.tab.id, item.navigationRevision);
                }
                if (startup.snapshot.settingsOpen && !startup.settingsOpened) {
                    startup.settingsOpened = true;
                    void openSettingsRef.current?.();
                }
                const selection = startup.snapshot.addressSelection;
                if (selection) {
                    addressInputRef.current?.focus();
                    addressInputRef.current?.setSelectionRange(selection.start, selection.end);
                }
                return true;
            }
            if (command.type === 'create') {
                return createTab(command.url);
            }
            if (command.type === 'list') {
                return tabsRef.current.map(tab => tab.id);
            }
            if (command.type === 'navigate') {
                const tabId = activeTabIdRef.current;
                if (!webviewRefs.current.has(tabId)) return false;
                navigateTabRef.current(tabId, command.url);
                return true;
            }
            if (command.type === 'close') {
                // 命令来源就是 CDPProxy，false 防止 renderer 再回传同一次 target 销毁。
                return closeTabRef.current(command.tabId, false);
            }
            if (command.type === 'get-active') {
                return activeTabIdRef.current;
            }
            if (!tabsRef.current.some(tab => tab.id === command.tabId)) {
                return false;
            }
            setActiveTabId(command.tabId);
            return true;
        });
        // 下载 id 等于主进程分配的临时路径；同一 id 的进度在原位置更新。
        const unsubscribeDownload = window.electronAPIBrower?.onDownloadUpdated?.((download) => {
            if (!isActiveDownload(download.state)) {
                setDownloadDirectoryRequests(current => current.filter(request =>
                    request.kind !== 'pending-download' || request.downloadId !== download.id));
            }
            setDownloads(current => {
                const index = current.findIndex(item => item.id === download.id);
                if (index === -1) {
                    // 新任务插入顶部，并限制历史记录数量，避免长会话持续增长。
                    return [download, ...current].slice(0, 10);
                }
                return current.map(item => item.id === download.id ? download : item);
            });
        });
        // 主进程拦截 guest file input 后，用请求中的节点 id 打开自定义选择器。
        const unsubscribeFileChooser = window.electronAPIBrower?.onFileChooserOpened?.(setFileChooserRequest);
        // 固定目录关闭时，主进程先暂停下载，再要求 renderer 选择一次目录。
        const unsubscribeDownloadDirectory = window.electronAPIBrower?.onDownloadDirectoryRequested?.((downloadId) => {
            setDownloadDirectoryRequests(current => current.some(request =>
                request.kind === 'pending-download' && request.downloadId === downloadId)
                ? current : [...current, {kind: 'pending-download', downloadId}]);
        });
        void window.electronAPIBrower.browserStartupReady(viewId).catch(error => {
            log.error('[chat:InnerBrowser] Startup confirmation failed:', error);
        });

        return () => {
            if (typeof unsubscribe === 'function') unsubscribe();
            if (typeof unsubscribeTabCommand === 'function') unsubscribeTabCommand();
            if (typeof unsubscribeCertificate === 'function') unsubscribeCertificate();
            if (typeof unsubscribeDownload === 'function') unsubscribeDownload();
            if (typeof unsubscribeFileChooser === 'function') unsubscribeFileChooser();
            if (typeof unsubscribeDownloadDirectory === 'function') unsubscribeDownloadDirectory();
        };
    }, [createTab, openUrlInNewTab, setActiveTabId, setTabs,setWindowId, updateTab]);

    useEffect(() => {
        // closeTabRef 同时服务 React 点击和主进程命令，notifyTarget 防止双向同步形成回环。
        closeTabRef.current = (tabId: number, notifyTarget = true) => {
            const currentTabs = tabsRef.current;
            if (currentTabs.length <= 1 || !currentTabs.some(tab => tab.id === tabId)) {
                return false;
            }
            webviewRefs.current.delete(tabId);
            closeTab(tabId);
            if (notifyTarget) {
                window.electronAPIBrower?.syncTarget?.(windowId, tabId, null);
            }
            return true;
        };
    }, [closeTab, windowId]);

    /** 规范化地址并直接驱动活动 guest 导航。 */
    const navigateTab = useCallback((tabId: number, target: string) => {
        // 先更新标签状态，再直接调用当前 webview.loadURL；只依赖 src 更新时，新标签容易停在 about:blank。
        updateTab(tabId, { url: target, favicon: null, isLoading: true, loadError: null, title: target });
        const webview = webviewRefs.current.get(tabId);
        if (webview) {
            delete webview.dataset.userStopped;
            try {
                // loadURL 既可能同步抛错，也可能返回 rejected Promise，两条路径都需落入错误页状态。
                webview.loadURL(target).catch(error => {
                    if (webview.dataset.userStopped === 'true') return;
                    if (isAbortedBrowserNavigation(error)) return;
                    log.error('[chat:InnerBrowser] Navigation failed:', error);
                    updateTab(tabId, {
                        isLoading: false,
                        title: target,
                        loadError: {
                            url: target,
                            errorCode: 0,
                            errorDescription: error instanceof Error ? error.message : '页面加载失败',
                        },
                    });
                });
            } catch (e) {
                if (webview.dataset.userStopped === 'true') return;
                log.error('[chat:InnerBrowser] Navigation failed:', e);
                updateTab(tabId, {
                    isLoading: false,
                    title: target,
                    loadError: {
                        url: target,
                        errorCode: 0,
                        errorDescription: e instanceof Error ? e.message : '页面加载失败',
                    },
                });
            }
        }
    }, [updateTab]);
    navigateTabRef.current = navigateTab;
    const handleNavigate = useCallback(() => {
        editingRef.current.delete(activeTabId);
        draftsRef.current.delete(activeTabId);
        navigateTab(activeTabId, normalizeBrowserAddress(inputUrl));
    }, [activeTabId, inputUrl, navigateTab]);

    /** 弹框内容只使用主进程记录的失败证书，不读取地址栏草稿。 */
    const handleTrustCertificate = useCallback(async () => {
        const state = activeTab?.certificateState;
        if (!state?.canTrust || preparingCertificateRef.current || certificatePrompt) return;
        const request = certificateRequestRef.current;
        preparingCertificateRef.current = true;
        try {
            const result = await window.electronAPIBrower.getCertificateTrustPrompt(activeTabId, state.revision);
            const current = tabsRef.current.find(tab => tab.id === activeTabId)?.certificateState;
            if (result.prompt && request === certificateRequestRef.current
                && activeTabIdRef.current === activeTabId && current?.canTrust
                && current.revision === state.revision) {
                setCertificateError(null);
                setCertificatePrompt({...result.prompt, tabId: activeTabId, revision: state.revision});
            }
        } catch {
            log.error('[chat:InnerBrowser] Certificate preparation failed');
        } finally {
            preparingCertificateRef.current = false;
        }
    }, [activeTabId, activeTab, certificatePrompt]);

    const handleConfirmCertificateTrust = async () => {
        if (!visibleCertificatePrompt || confirmingCertificateRef.current) return;
        confirmingCertificateRef.current = true;
        const request = certificateRequestRef.current;
        setConfirmingCertificate(true);
        setCertificateError(null);
        try {
            const {tabId, revision, confirmationId} = visibleCertificatePrompt;
            const result = await window.electronAPIBrower.trustCertificate(tabId, revision, confirmationId);
            if (request !== certificateRequestRef.current) return;
            if (result.approved) setCertificatePrompt(null);
            else setCertificateError('确认已失效，请取消后重新点击地址栏的信任按钮。');
        } catch {
            if (request === certificateRequestRef.current) {
                setCertificateError('无法确认此证书，请取消后重试。');
            }
        } finally {
            confirmingCertificateRef.current = false;
            setConfirmingCertificate(false);
        }
    };

    /** 切换活动 tab；WebviewArea 根据 activeTabId 控制 guest 显隐。 */
    const handleTabSelect = useCallback((id: number) => {
        setActiveTabId(id);
    }, [setActiveTabId]);

    /** 关闭 tab 时阻止点击冒泡触发已删除 tab 的选中操作。 */
    const handleTabClose = useCallback((e: React.MouseEvent, id: number) => {
        e.stopPropagation();
        if (tabsRef.current.length === 1 && tabsRef.current[0].id === id) {
            void window.electronAPIBrower.deleteView(windowId)
                .catch(error => log.error('关闭浏览器失败:', error));
            return;
        }
        closeTabRef.current(id);
    }, [windowId]);

    /** 创建并激活空白 tab。 */
    const handleCreateTab = useCallback(() => {
        createTab();
    }, [createTab]);

    /** 调用活动 guest 的原生后退历史。 */
    const handleGoBack = useCallback(() => {
        const webview = webviewRefs.current.get(activeTabId);
        if (webview) {
            webview.goBack();
        }
    }, [activeTabId]);

    /** 调用活动 guest 的原生前进历史。 */
    const handleGoForward = useCallback(() => {
        const webview = webviewRefs.current.get(activeTabId);
        if (webview) {
            webview.goForward();
        }
    }, [activeTabId]);

    /** 清除旧错误状态后刷新活动 guest。 */
    const handleReload = useCallback(() => {
        const webview = webviewRefs.current.get(activeTabId);
        if (webview) {
            updateTab(activeTabId, { isLoading: true, loadError: null });
            webview.reload();
        }
    }, [activeTabId, updateTab]);

    /** 同时停止 guest 网络加载并复位 React loading 状态。 */
    const handleStopLoading = useCallback(() => {
        const webview = webviewRefs.current.get(activeTabId);
        if (webview) {
            webview.dataset.userStopped = 'true';
            webview.stop();
        }
        if (activeTabId) {
            updateTab(activeTabId, { isLoading: false, isMainFrameLoading: false, loadError: null });
        }
    }, [activeTabId, updateTab]);

    /** 进入设置页前从主进程读取最新下载目录。 */
    const handleDownloadDirectory = useCallback(async () => {
        setDownloadDirectory('');
        try {
            const result = await window.electronAPIBrower?.downloadDirectory?.({action: 'get'});
            if (result?.ok) {
                setDownloadDirectoryEnabled(result.enabled);
                setDownloadDirectory(result.path ?? '');
            } else if (result) {
                log.error('[chat:InnerBrowser] Failed to get download directory:', result.error);
            }
        } catch (error) {
            log.error('[chat:InnerBrowser] Failed to get download directory:', error);
        }
    }, []);
    openSettingsRef.current = handleDownloadDirectory;

    // 两类目录选择共用弹窗，但发送给主进程的 action 保持不同。
    const handleSelectDownloadDirectory = useCallback(async (path: string) => {
        const result = await window.electronAPIBrower?.downloadDirectory?.(
            downloadDirectoryRequest?.kind === 'pending-download'
                ? {action: 'select-once', downloadId: downloadDirectoryRequest.downloadId, path}
                : {action: 'select', path},
        );
        if (!result?.ok) {
            throw new Error(result && !result.ok ? result.error : 'Failed to set download directory');
        }
        if (!result.path) {
            throw new Error('Failed to set download directory');
        }
        if (downloadDirectoryRequest?.kind === 'persistent') {
            // 单次下载选目录不修改设置页展示的持久配置。
            setDownloadDirectoryEnabled(result.enabled);
            setDownloadDirectory(current => current === null ? null : result.path);
        }
    }, [downloadDirectoryRequest]);

    /** 取消目录弹窗时，同时取消仍在等待目录的下载。 */
    const handleCancelDownloadDirectory = useCallback(() => {
        if (downloadDirectoryRequest?.kind === 'pending-download') {
            const downloadId = downloadDirectoryRequest.downloadId;
            window.electronAPIBrower?.cancelDownload?.(downloadId).then(cancelled => {
                if (cancelled) {
                    setDownloads(current => current.filter(item => item.id !== downloadId));
                }
            }).catch(error => {
                log.error('[chat:InnerBrowser] Failed to cancel pending download:', error);
            });
        }
    }, [downloadDirectoryRequest]);

    /** 切换固定下载目录，并以主进程返回值更新 UI。 */
    const handleDownloadDirectoryEnabledChange = useCallback(async (enabled: boolean) => {
        try {
            const result = await window.electronAPIBrower?.downloadDirectory?.({action: 'set-enabled', enabled});
            if (!result?.ok) {
                log.error('[chat:InnerBrowser] Failed to update download directory:', result?.error);
                return;
            }
            setDownloadDirectoryEnabled(result.enabled);
            setDownloadDirectory(current => current === null ? null : result.path ?? '');
        }
        catch (error) {
            log.error('[chat:InnerBrowser] Failed to update download directory:', error);
        }
    }, []);

    /** 进行中的任务先请求主进程取消，结束任务只移除本地记录。 */
    const handleRemoveDownload = useCallback(async (download: BrowserDownload) => {
        if (isActiveDownload(download.state)) {
            try {
                if (!await window.electronAPIBrower?.cancelDownload?.(download.id)) {
                    return false;
                }
            } catch (error) {
                log.error('[chat:InnerBrowser] Failed to cancel download:', error);
                return false;
            }
        }
        setDownloads(current => current.filter(item => item.id !== download.id));
        setDownloadDirectoryRequests(current => current.filter(request =>
            request.kind !== 'pending-download' || request.downloadId !== download.id));
        return true;
    }, []);

    return (
        <div className="browser-app">
            <div className="browser-interaction-root" inert={displayState?.inputBlocked}>
                <TabBar
                    tabs={tabs}
                    activeTabId={activeTabId}
                    onTabSelect={handleTabSelect}
                    onTabClose={handleTabClose}
                    onCreateTab={handleCreateTab}
                />

                <NavigationBar
                    canGoBack={activeTab?.canGoBack}
                    canGoForward={activeTab?.canGoForward}
                    inputUrl={inputUrl}
                    zoomFactor={zoomFactor}
                    showZoomTooltip={showZoomTooltip}
                    inputRef={addressInputRef}
                    onInputChange={changeAddress}
                    onNavigate={handleNavigate}
                    onGoBack={handleGoBack}
                    onGoForward={handleGoForward}
                    onReload={handleReload}
                    onStopLoading={handleStopLoading}
                    onOpenSettings={handleDownloadDirectory}
                    settingsActive={downloadDirectory !== null}
                    onRemoveDownload={handleRemoveDownload}
                    isLoading={shouldShowTabLoading(activeTab)}
                    downloads={downloads}
                    certificateState={activeTab?.certificateState}
                    loadError={activeTab?.loadError}
                    onTrustCertificate={handleTrustCertificate}
                />

                <WebviewArea
                    tabs={tabs}
                    activeTabId={activeTabId}
                    onTabUpdate={updateTab}
                    onUrlChange={syncAddress}
                    onLoadingChange={handleLoadingChange}
                    onOpenUrlInNewTab={openUrlInNewTab}
                    currentInputUrl={inputUrl}
                    webviewRefs={webviewRefs}
                    viewId={windowId}
                    deferNavigation={starting}
                />
            </div>
            <BrowserInputShield state={displayState} webviewRefs={webviewRefs}/>
            {visibleCertificatePrompt && (
                <BrowserCertificateDialog
                    prompt={visibleCertificatePrompt}
                    error={certificateError}
                    busy={confirmingCertificate}
                    onCancel={() => setCertificatePrompt(null)}
                    onConfirm={() => void handleConfirmCertificateTrust()}
                />
            )}
            {fileChooserRequest && (
                <div data-browser-control>
                    <FileDialogModal
                        key={`${fileChooserRequest.webContentsId}:${fileChooserRequest.backendNodeId}`}
                        request={fileChooserRequest}
                        onClose={() => setFileChooserRequest(null)}
                    />
                </div>
            )}
            {/* 网页文件选择优先，避免两个全屏对话框同时挂载。 */}
            {!fileChooserRequest && downloadDirectoryRequest !== null && (
                <div data-browser-control>
                    <FileDialogModal
                        key={downloadDirectoryRequest.kind === 'pending-download' ? downloadDirectoryRequest.downloadId : 'persistent'}
                        onCancel={handleCancelDownloadDirectory}
                        onClose={() => setDownloadDirectoryRequests(current => current.filter(request => request !== downloadDirectoryRequest))}
                        onSelectDirectory={handleSelectDownloadDirectory}
                    />
                </div>
            )}
            {/* 设置页以覆盖层方式挂载，底层 guest 保持运行和登录状态。 */}
            {downloadDirectory !== null && (
                <BrowserSettingsPage
                    downloadDirectory={downloadDirectory}
                    downloadDirectoryEnabled={downloadDirectoryEnabled}
                    onBack={() => setDownloadDirectory(null)}
                    onChangeDirectory={() => setDownloadDirectoryRequests(current => [...current, {kind: 'persistent'}])}
                    onDownloadDirectoryEnabledChange={handleDownloadDirectoryEnabledChange}
                />
            )}
            {/* 始终挂载以持续接收主进程接管状态，内部通过 display 控制显隐。 */}
            <TakeoverOverlay windowId={windowId} state={displayState} />
            {windowId && <ThinkingMessage id={windowId}/>}
        </div>
    );
};
