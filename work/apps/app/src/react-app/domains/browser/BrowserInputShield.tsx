import {useLayoutEffect, useRef} from 'react';
import type {InnerBrowserDisplayState} from '@openwork/types/inner-browser-display';
import type {MutableRefObject} from 'react';

interface BrowserInputShieldProps {
    state: InnerBrowserDisplayState | null;
    webviewRefs: MutableRefObject<Map<number, Electron.WebviewTag>>;
}

/** 遮罩与焦点管理仅作用于 browser.html，不拦截聊天区或 CDP 发给 guest 的输入。 */
export function BrowserInputShield({state, webviewRefs}: BrowserInputShieldProps) {
    const shieldRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (!state) return;
        const stop = (event: Event) => {
            if (event.target instanceof Element && event.target.closest('[data-browser-control]')) return;
            event.preventDefault();
            event.stopPropagation();
        };
        const holdFocus = () => {
            for (const guest of webviewRefs.current.values()) guest.blur();
            shieldRef.current?.focus({preventScroll: true});
        };
        const onFocus = (event: FocusEvent) => {
            if (event.target instanceof Element && event.target.closest('[data-browser-control], .browser-input-shield')) return;
            holdFocus();
        };
        const events = ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu',
            'dragstart', 'drop', 'keydown', 'keyup', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend'];
        if (state.inputBlocked) {
            for (const name of events) document.addEventListener(name, stop, {capture: true, passive: false});
            document.addEventListener('focusin', onFocus);
            holdFocus();
        }
        void window.electronAPIBrower.ackInteractionState(state.instanceId, state.revision)
            .catch(error => console.error('[InnerBrowser] Input state confirmation failed', error));
        return () => {
            for (const name of events) document.removeEventListener(name, stop, true);
            document.removeEventListener('focusin', onFocus);
        };
    }, [state, webviewRefs]);
    return state?.inputBlocked ? <div ref={shieldRef} className="browser-input-shield" tabIndex={-1}/> : null;
}
