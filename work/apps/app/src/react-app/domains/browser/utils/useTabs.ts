import { useState, useCallback, useLayoutEffect } from 'react';
import { Tab } from './types';
import {createBrowserTab, removeBrowserTab} from './browser-navigation';

export const useTabs = () => {
    const [tabs, setTabs] = useState<Tab[]>([]);
    const [activeTabId, setActiveTabId] = useState<number>(0);
    const [showZoomTooltip, setShowZoomTooltip] = useState(false);
    /** 创建 tab 后立即设为活动项。 */
    const createTab = useCallback((url: string = 'about:blank') => {
        const newTab = createBrowserTab(url);
        setTabs(prev => [...prev, newTab]);
        setActiveTabId(newTab.id);
        return newTab.id;
    }, []);

    /** 关闭 tab；若关闭活动项，则选中剩余列表末项。 */
    const closeTab = useCallback((tabId: number) => {
        setTabs(prev => {
            const remaining = removeBrowserTab(prev, activeTabId, tabId);
            setActiveTabId(remaining.activeTabId);
            return remaining.tabs;
        });
    }, [activeTabId]);

    /** 按 tabId 合并 guest 事件产生的元数据。 */
    const updateTab = useCallback((tabId: number, updates: Partial<Tab>) => {
        setTabs(prev => prev.map(tab =>
            tab.id === tabId ? { ...tab, ...updates } : tab
        ));
    }, []);

    useLayoutEffect(() => {
        let disposed = false;
        let hideTooltipTimer: number | undefined;
        setShowZoomTooltip(false);
        const unsubscribe = window.electronAPIBrower?.onZoomFactorChanged(({tabId, zoomFactor, userInitiated}) => {
            if (disposed) return;
            updateTab(tabId, {zoomFactor});
            if (tabId !== activeTabId) return;
            if (zoomFactor === 1) {
                window.clearTimeout(hideTooltipTimer);
                setShowZoomTooltip(false);
            } else if (userInitiated) {
                window.clearTimeout(hideTooltipTimer);
                setShowZoomTooltip(true);
                hideTooltipTimer = window.setTimeout(() => setShowZoomTooltip(false), 1500);
            }
        });
        return () => {
            disposed = true;
            unsubscribe?.();
            window.clearTimeout(hideTooltipTimer);
        };
    }, [activeTabId, updateTab]);

    return {
        tabs,
        setTabs,
        activeTabId,
        setActiveTabId,
        createTab,
        closeTab,
        updateTab,
        zoomFactor: tabs.find(tab => tab.id === activeTabId)?.zoomFactor ?? 1,
        showZoomTooltip,
    };
};
