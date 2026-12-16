import type {Tab} from './types';

let lastTabId = 0;

export function isAbortedBrowserNavigation(error: unknown) {
    if (error !== null && typeof error === 'object') {
        if ('errno' in error && typeof error.errno === 'number') {
            return error.errno === -3;
        }
        if ('code' in error && typeof error.code === 'string') {
            return error.code === 'ERR_ABORTED';
        }
    }

    // 兼容跨进程后只保留标准错误消息的情况。
    return error instanceof Error &&
        /^(?:Error invoking remote method '[^']+': Error: )?ERR_ABORTED \(-3\) loading /.test(error.message);
}

export function createBrowserTab(url = 'about:blank'): Tab {
    lastTabId = Math.max(Date.now(), lastTabId + 1);
    return {id: lastTabId, url, title: 'New Tab', favicon: null, isLoading: false, loadError: null};
}

export function normalizeBrowserAddress(input: string) {
    return input.startsWith('http') || input.startsWith('file://') || input.startsWith('about:')
        ? input : `https://${input}`;
}

export function removeBrowserTab(tabs: Tab[], activeTabId: number, tabId: number) {
    if (tabs.length <= 1) return {tabs, activeTabId};
    const remaining = tabs.filter(tab => tab.id !== tabId);
    return {
        tabs: remaining,
        activeTabId: activeTabId === tabId ? remaining[remaining.length - 1].id : activeTabId,
    };
}

export function waitForBrowserGuest(guest: Electron.WebviewTag) {
    const ready = () => Boolean(guest.dataset.domReady) &&
        (guest.getURL() !== 'about:blank' || !guest.isLoading());
    if (ready()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            clearTimeout(timeout);
            guest.removeEventListener('dom-ready', check);
            guest.removeEventListener('did-stop-loading', check);
        };
        const check = () => { if (ready()) {cleanup(); resolve();} };
        const timeout = setTimeout(() => {cleanup(); reject(new Error('浏览器标签启动超时'));}, 10000);
        guest.addEventListener('dom-ready', check);
        guest.addEventListener('did-stop-loading', check);
    });
}
