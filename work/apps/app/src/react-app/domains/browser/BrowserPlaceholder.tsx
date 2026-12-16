import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {InnerBrowserDisplayState} from '@openwork/types/inner-browser-display';
import type {ComposerDraft} from '@/app/types';
import {OPEN_WORKBENCH_EVENT} from '../session/panel/workbench-store';
import {computeBounds} from '../session/panel/utils';
import {createBrowserPresentation, createBrowserTooltipPlacement, hasBrowserPresentationOccluder} from './browser-presentation';
import {browserErrorMessage, consumeBrowserControlTransition} from './utils/useBrowserDisplayState';
import {INNER_BROWSER_LAYOUT_STATE} from './utils/types';
import {useStore} from 'zustand';
import {BrowserStartupView} from './BrowserStartupView';
import {getBrowserStartupStore} from './browser-startup-store';
import {t} from '../../../i18n';
import './css/screenShare.css';

const TAKEOVER_ENDED_MESSAGE = '结束接管';

interface ScreenShareViewProps {
    id: string;
    state: InnerBrowserDisplayState | null;
    fitWidth: boolean;
    startupError?: string | null;
    onRetry?: () => void;
    onClose: () => void;
    sendTakeoverMessage: (draft: ComposerDraft, sessionId: string) => Promise<void> | void;
}

/** 单个区域承载原生浏览器视图，区域放大不会创建弹框或新浏览器。 */
const BrowserPlaceholder: React.FC<ScreenShareViewProps> = ({id, state, fitWidth, startupError, onRetry, onClose, sendTakeoverMessage}) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const fitWidthRef = useRef(fitWidth);
    const presentationRef = useRef<ReturnType<typeof createBrowserPresentation> | null>(null);
    const [error, setError] = useState<string | null>(null);
    const startupStore = getBrowserStartupStore(id);
    const presentedInstanceId = useStore(startupStore, value => value.presentedInstanceId);

    useLayoutEffect(() => {
        fitWidthRef.current = fitWidth;
        presentationRef.current?.update();
    }, [fitWidth]);

    const sendTakeoverEndedMessage = useCallback(async () => {
        const text = TAKEOVER_ENDED_MESSAGE;
        await sendTakeoverMessage({mode: 'prompt', text, parts: [{type: 'text', text}], attachments: []}, id);
    }, [id, sendTakeoverMessage]);

    useEffect(() => {
        if (!state) return;
        const transition = consumeBrowserControlTransition(state);
        if (transition === 'manual') {
            const text = '人工接管';
            void Promise.resolve(sendTakeoverMessage({mode: 'prompt', text, parts: [{type: 'text', text}], attachments: []}, id))
                .catch(reason => setError(browserErrorMessage(reason)));
        }
        else if (transition === 'ended') {
            void sendTakeoverEndedMessage().catch(reason => setError(browserErrorMessage(reason)));
        }
    }, [state, id, sendTakeoverMessage, sendTakeoverEndedMessage]);

    useEffect(() => window.electronAPIBrower.onCloseInnerBrowserPanel?.(windowId => {
        if (windowId !== id) return;
        onClose();
    }), [id, onClose]);

    useEffect(() => window.electronAPIBrower.onRequestEnlargeWindow?.((windowId, windowStatus) => {
        if (windowId !== id) return;
        window.dispatchEvent(new CustomEvent(OPEN_WORKBENCH_EVENT, {detail: {
            sessionId: id,
            ...(windowStatus === INNER_BROWSER_LAYOUT_STATE.AUTO ? {toggleExpand: true}
                : {expand: windowStatus === INNER_BROWSER_LAYOUT_STATE.ENLARGED}),
        }}));
    }), [id]);

    const instanceId = state?.instanceId;
    const visibleError = error ?? startupError;
    useLayoutEffect(() => {
        if (!instanceId || !containerRef.current) return;
        const bindingId = crypto.randomUUID();
        const tooltipPlacement = createBrowserTooltipPlacement(containerRef.current);
        const presentation = createBrowserPresentation({
            read: () => {
                tooltipPlacement.update();
                const content = containerRef.current;
                const bounds = content?.isConnected ? computeBounds(content) : undefined;
                const rect = content?.isConnected ? content.getBoundingClientRect() : null;
                const visible = Boolean(content?.isConnected && bounds && bounds.width > 0 && bounds.height > 0 &&
                    rect && rect.right > 0 && rect.bottom > 0 && rect.left < window.innerWidth && rect.top < window.innerHeight &&
                    content.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}) && !hasBrowserPresentationOccluder(content));
                return {
                    windowId: id, instanceId, bindingId,
                    visible, release: false, bounds,
                    fitWidth: fitWidthRef.current,
                    ...(startupStore.getState().presentedInstanceId !== instanceId
                        ? {startup: {snapshot: startupStore.getState().snapshot, commit: false}} : {}),
                };
            },
            send: async request => {
                if (!request.visible || request.release || startupStore.getState().presentedInstanceId === instanceId) {
                    return window.electronAPIBrower.syncBrowserPresentation(request);
                }
                // 输入法完成后再交接；每次确认都读取最新草稿，不能消费旧版本。
                while (presentationRef.current === presentation && !startupStore.getState().composing) {
                    const snapshot = startupStore.getState().snapshot;
                    await window.electronAPIBrower.syncBrowserPresentation({...request, startup: {snapshot, commit: false}});
                    if (presentationRef.current !== presentation || startupStore.getState().composing) return false;
                    if (startupStore.getState().snapshot !== snapshot) continue;
                    const result = await window.electronAPIBrower.syncBrowserPresentation({...request, startup: {snapshot, commit: true}});
                    if (presentationRef.current !== presentation) return false;
                    if (!result.presented) return false;
                    if (startupStore.getState().snapshot !== snapshot) continue;
                    startupStore.getState().presented(instanceId);
                    return;
                }
                return false;
            },
            onError: reason => setError(browserErrorMessage(reason)),
            schedule: callback => requestAnimationFrame(callback),
            cancel: frame => cancelAnimationFrame(frame),
        });
        presentationRef.current = presentation;
        const update = () => presentation.update();
        const unsubscribeStartup = startupStore.subscribe(update);
        const resizeObserver = new ResizeObserver(update);
        const mutationObserver = new MutationObserver(update);
        resizeObserver.observe(containerRef.current);
        mutationObserver.observe(document.body, {subtree: true, childList: true, attributes: true,
            attributeFilter: ['class', 'style', 'data-state', 'data-open', 'data-closed', 'hidden', 'inert', 'aria-hidden', 'role', 'data-slot']});
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        document.addEventListener('animationend', update, true);
        document.addEventListener('transitionend', update, true);
        update();
        return () => {
            presentationRef.current = null;
            unsubscribeStartup();
            resizeObserver.disconnect();
            mutationObserver.disconnect();
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
            document.removeEventListener('animationend', update, true);
            document.removeEventListener('transitionend', update, true);
            presentation.dispose();
            tooltipPlacement.dispose();
        };
    }, [id, instanceId, startupStore]);

    return (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
            <div ref={containerRef} className={`videoContainer${instanceId ? ' native-takeover-active' : ''}`}>
                {(!instanceId || presentedInstanceId !== instanceId) && !visibleError &&
                    <div className="h-full" inert={state?.inputBlocked}><BrowserStartupView sessionId={id} /></div>}
                {visibleError && <div className="error-container"><p>{visibleError}</p>
                    <button type="button" onClick={() => {setError(null); onRetry?.(); presentationRef.current?.update();}}>
                        {t('browser.retry_startup')}
                    </button>
                </div>}
            </div>
        </div>
    );
};

export default BrowserPlaceholder;
