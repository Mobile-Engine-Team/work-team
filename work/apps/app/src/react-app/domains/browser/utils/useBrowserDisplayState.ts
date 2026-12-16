import {useEffect, useState} from 'react';
import type {InnerBrowserDisplayState} from '@openwork/types/inner-browser-display';
import {formatMobileWorkError, resolveMobileWorkBoundaryError} from '../../shared/errors/mobilework-error';

const consumedTransitions = new Map<string, {instanceId: string; transitionId: string}>();

export function consumeBrowserControlTransition(state: InnerBrowserDisplayState) {
    if (!state.transitionId) return null;
    const previous = consumedTransitions.get(state.windowId);
    if (previous?.instanceId === state.instanceId && previous.transitionId === state.transitionId) return null;
    consumedTransitions.set(state.windowId, {instanceId: state.instanceId, transitionId: state.transitionId});
    return state.controlPhase === 'manual' ? 'manual' : 'ended';
}

export function browserErrorMessage(error: unknown) {
    return formatMobileWorkError(resolveMobileWorkBoundaryError(error, 'ipcDesktopFailed'));
}

/** 先订阅再取快照，旧实例和迟到的旧版本不能覆盖已接收的状态。 */
export function useBrowserDisplayState(windowId: string, enabled: boolean, create = false) {
    const [state, setState] = useState<InnerBrowserDisplayState | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        setState(null);
        setError(null);
        if (!enabled || !windowId) return;
        let disposed = false;
        let instanceId: string | null = null;
        const pending = new Map<string, InnerBrowserDisplayState>();
        const accept = (next: InnerBrowserDisplayState) => {
            if (disposed || next.windowId !== windowId) return;
            if (!instanceId) {
                const previous = pending.get(next.instanceId);
                if (!previous || previous.revision < next.revision) pending.set(next.instanceId, next);
                return;
            }
            if (next.instanceId !== instanceId) return;
            setState(previous => previous && previous.revision > next.revision ? previous : next);
        };
        const unsubscribe = window.electronAPIBrower.onDisplayStateChanged(accept);
        const read = create ? window.electronAPIBrower.createInnerBrowser(windowId) : window.electronAPIBrower.getDisplayState(windowId);
        void read.then(result => {
            if (disposed) return;
            instanceId = result.state.instanceId;
            accept(result.state);
            const buffered = pending.get(instanceId);
            if (buffered) accept(buffered);
            pending.clear();
        }).catch(reason => { if (!disposed) setError(browserErrorMessage(reason)); });
        return () => { disposed = true; unsubscribe(); };
    }, [windowId, enabled, create, attempt]);
    return {state, error, retry: () => setAttempt(value => value + 1)};
}
