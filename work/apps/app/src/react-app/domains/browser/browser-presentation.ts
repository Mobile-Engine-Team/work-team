import type {BrowserPresentationRequest} from './utils/types';
import {sameBounds} from '../session/panel/utils';

const BROWSER_OVERLAY_SELECTOR = [
    '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]',
    '[role="listbox"]', '[role="tooltip"]', '[data-slot="dropdown-menu-content"]',
    '[data-slot="popover-content"]', '[data-slot="tooltip-content"]',
    '[data-slot="select-content"]', '[data-slot="hover-card-content"]',
    '[data-slot="autocomplete-popup"]', '[data-sonner-toast]',
].join(', ');

/** 悬停提示优先放入浏览器之外的空闲区域，避免边缘提示让整块原生视图消失。 */
export function createBrowserTooltipPlacement(content: HTMLElement) {
    const placements = new Map<HTMLElement, {x: number; y: number}>();
    return {
        update() {
            const browserRect = content.getBoundingClientRect();
            const active = new Set<HTMLElement>();
            for (const tooltip of document.querySelectorAll('[data-slot="tooltip-content"]')) {
                const positioner = tooltip.parentElement;
                if (!(tooltip instanceof HTMLElement) || !positioner || positioner.getAttribute('role') !== 'presentation' ||
                    content.contains(tooltip) || !tooltip.checkVisibility({checkVisibilityCSS: true})) continue;
                active.add(positioner);
                const placement = placements.get(positioner);
                // 独立平移保留 Base UI 的定位与动画；已有独立平移仍由原组件负责。
                if (!placement && positioner.style.getPropertyValue('translate')) continue;
                const rect = positioner.getBoundingClientRect();
                const left = rect.left - (placement?.x ?? 0);
                const right = rect.right - (placement?.x ?? 0);
                const top = rect.top - (placement?.y ?? 0);
                const bottom = rect.bottom - (placement?.y ?? 0);
                const intersects = left < browserRect.right && right > browserRect.left &&
                    top < browserRect.bottom && bottom > browserRect.top;
                const candidates = intersects ? [
                    {x: Math.floor(browserRect.left - right), y: 0},
                    {x: Math.ceil(browserRect.right - left), y: 0},
                    {x: 0, y: Math.floor(browserRect.top - bottom)},
                    {x: 0, y: Math.ceil(browserRect.bottom - top)},
                ].filter(({x, y}) => left + x >= 0 && right + x <= window.innerWidth &&
                    top + y >= 0 && bottom + y <= window.innerHeight) : [];
                candidates.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - Math.abs(b.x) - Math.abs(b.y));
                const target = candidates[0];
                if (!target) {
                    if (placement) { positioner.style.removeProperty('translate'); placements.delete(positioner); }
                    continue;
                }
                if (placement?.x === target.x && placement.y === target.y) continue;
                placements.set(positioner, target);
                positioner.style.setProperty('translate', `${target.x}px ${target.y}px`);
            }
            for (const positioner of placements.keys()) {
                if (active.has(positioner)) continue;
                positioner.style.removeProperty('translate');
                placements.delete(positioner);
            }
        },
        dispose() {
            for (const positioner of placements.keys()) positioner.style.removeProperty('translate');
            placements.clear();
        },
    };
}

/** 原生浏览器不能参与主界面的层叠，覆盖区域内的浮层出现时暂时隐藏。 */
export function hasBrowserPresentationOccluder(content: HTMLElement) {
    const browserRect = content.getBoundingClientRect();
    const overlays = document.querySelectorAll(`${BROWSER_OVERLAY_SELECTOR}, .absolute, .fixed`);
    for (const overlay of overlays) {
        if (!(overlay instanceof HTMLElement) || content.contains(overlay) || overlay.contains(content) ||
            !overlay.checkVisibility({checkVisibilityCSS: true})) continue;
        const rect = overlay.getBoundingClientRect();
        const left = Math.max(rect.left, browserRect.left);
        const top = Math.max(rect.top, browserRect.top);
        const right = Math.min(rect.right, browserRect.right);
        const bottom = Math.min(rect.bottom, browserRect.bottom);
        if (left >= right || top >= bottom) continue;
        if (overlay.matches(BROWSER_OVERLAY_SELECTOR)) return true;
        const front = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (front && overlay.contains(front)) return true;
    }
    return false;
}

interface BrowserPresentationOptions {
    read: () => BrowserPresentationRequest;
    send: (request: BrowserPresentationRequest) => Promise<unknown>;
    onError: (error: unknown) => void;
    schedule: (callback: FrameRequestCallback) => number;
    cancel: (id: number) => void;
}

/** 连续区域变化只保留最新值；释放与在途请求共用顺序，迟到请求不会重新挂载。 */
export function createBrowserPresentation({read, send, onError, schedule, cancel}: BrowserPresentationOptions) {
    let pending: BrowserPresentationRequest | null = null;
    let last: BrowserPresentationRequest | null = null;
    let running = false;
    let disposed = false;
    let frame: number | null = null;
    const flush = async () => {
        if (running) return;
        running = true;
        try {
            while (pending) {
                const request = pending;
                pending = null;
                if (last && last.visible === request.visible && last.release === request.release &&
                    last.fitWidth === request.fitWidth &&
                    last.startup?.snapshot.revision === request.startup?.snapshot.revision &&
                    ((!last.bounds && !request.bounds) || (request.bounds && sameBounds(last.bounds ?? null, request.bounds)))) continue;
                const result = await send(request);
                if (result !== false) last = request;
            }
        }
        catch (error) { onError(error); }
        finally { running = false; if (pending) void flush(); }
    };
    return {
        update() {
            if (disposed || frame !== null) return;
            frame = schedule(() => {
                frame = null;
                if (disposed) return;
                pending = read();
                void flush();
            });
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            if (frame !== null) cancel(frame);
            pending = {...read(), visible: false, release: true};
            void flush();
        },
    };
}
