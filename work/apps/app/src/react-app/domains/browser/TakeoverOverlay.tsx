import {useCallback, useEffect, useRef, useState} from 'react';
import './css/TakeoverOverlay.css';
import type {InnerBrowserDisplayState} from '@openwork/types/inner-browser-display';
import {ManualTakeoverButton} from './ManualTakeoverButton';
import {browserErrorMessage} from './utils/useBrowserDisplayState';

interface TakeoverOverlayProps {
    /** 当前会话浏览器 id。 */
    windowId: string;
    state: InnerBrowserDisplayState | null;
}
export const TakeoverOverlay = ({windowId, state}: TakeoverOverlayProps) => {
    // 主进程事件决定接管控制层是否可见。
    const visible = state?.controlPhase === 'manual';
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // state 仅用于拖拽样式，事件判定使用下方 ref。
    const [isDragging, setIsDragging] = useState(false);
    const buttonRef = useRef<HTMLDivElement>(null);
    // 未拖动时使用与接管按钮相同的右下角定位。
    const [position, setPosition] = useState<{x: number; y: number} | null>(null);
    // 鼠标按下点和按钮起点共同计算拖拽偏移。
    const dragStartPos = useRef({ x: 0, y: 0 });
    const elementStartPos = useRef({ x: 0, y: 0 });
    // 区分短按结束接管与长按拖拽。
    const longPressTimer = useRef<NodeJS.Timeout | null>(null);
    // state 驱动样式，ref 则跨过 mouseup -> click 的事件边界阻止拖拽误触结束接管。
    const isDraggingRef = useRef(false);
    const hasDraggedRef = useRef(false);

    useEffect(() => {
        const handleResize = () => {
            const button = buttonRef.current;
            if (!button?.parentElement) return;
            const parent = button.parentElement;
            setPosition(previous => previous && {
                x: Math.max(0, Math.min(previous.x, parent.clientWidth - button.offsetWidth)),
                y: Math.max(0, Math.min(previous.y, parent.clientHeight - button.offsetHeight)),
            });
        };

        window.addEventListener('resize', handleResize);

        return () => {
            window.removeEventListener('resize', handleResize);
        };
    }, []);

    /** 左键按住 200ms 后进入拖拽，短按仍用于结束接管。 */
    const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        // 只记录左键点击
        if (e.button !== 0) return;

        dragStartPos.current = { x: e.clientX, y: e.clientY };
        elementStartPos.current = { x: e.currentTarget.offsetLeft, y: e.currentTarget.offsetTop };
        hasDraggedRef.current = false; // 重置拖拽标记

        // 延迟进入拖拽，避免普通点击被识别为移动。
        longPressTimer.current = setTimeout(() => {
            setIsDragging(true);
            isDraggingRef.current = true;
        }, 200);
    }, []);

    // document 级监听保证指针移出按钮后仍能完成拖拽和清理。
    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            // 长按尚未成立时若先移动超过阈值，只抑制点击，不立即拖动按钮。
            if (!isDragging && longPressTimer.current) {
                const deltaX = Math.abs(e.clientX - dragStartPos.current.x);
                const deltaY = Math.abs(e.clientY - dragStartPos.current.y);

                // 如果移动超过5px,取消长按并标记为已移动
                if (deltaX > 5 || deltaY > 5) {
                    hasDraggedRef.current = true;
                    if (longPressTimer.current) {
                        clearTimeout(longPressTimer.current);
                        longPressTimer.current = null;
                    }
                }
                return;
            }

            // 只有在拖拽状态下才执行移动逻辑
            if (!isDragging) return;

            // 进入拖拽状态后,任何移动都标记为已拖拽(即使回到原点)
            hasDraggedRef.current = true;

            const deltaX = e.clientX - dragStartPos.current.x;
            const deltaY = e.clientY - dragStartPos.current.y;

            let newX = elementStartPos.current.x + deltaX;
            let newY = elementStartPos.current.y + deltaY;

            // 限制在视口范围内
            const button = buttonRef.current;
            if (!button?.parentElement) return;
            const maxX = button.parentElement.clientWidth - button.offsetWidth;
            const maxY = button.parentElement.clientHeight - button.offsetHeight;

            newX = Math.max(0, Math.min(newX, maxX));
            newY = Math.max(0, Math.min(newY, maxY));

            setPosition({ x: newX, y: newY });
        };

        const handleMouseUp = () => {
            // 清除长按定时器
            if (longPressTimer.current) {
                clearTimeout(longPressTimer.current);
                longPressTimer.current = null;
            }

            const wasDragging = isDragging;
            const hadDragged = hasDraggedRef.current;

            if (isDragging) {
                setIsDragging(false);
            }

            // mouseup 后浏览器还会派发 click，短暂保留标记用于拦截该次 click。
            if (wasDragging || hadDragged) {
                isDraggingRef.current = true; // 保持为true以阻止点击
                hasDraggedRef.current = true; // 保持为true以阻止点击

                // 70ms 足以跨过紧随 mouseup 的 click，再允许下一次正常点击。
                setTimeout(() => {
                    isDraggingRef.current = false;
                    hasDraggedRef.current = false;
                }, 70);
            } else {
                // 如果没有拖拽也没有移动,立即重置
                hasDraggedRef.current = false;
            }
        };

        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);

        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
            if (longPressTimer.current) {
                clearTimeout(longPressTimer.current);
            }
        };
    }, [isDragging, position]);

    /** 仅短按结束接管；拖拽产生的 click 必须被拦截。 */
    const handleClick = useCallback((e: React.MouseEvent) => {

        // 如果正在拖拽或已经发生过移动，不触发点击事件
        if (isDraggingRef.current || hasDraggedRef.current) {
            e.stopPropagation();
            e.preventDefault();
            return;
        }

        if (pending) return;
        setPending(true);
        void window.electronAPIBrower.endTakeover?.(windowId)
            .catch(reason => setError(browserErrorMessage(reason)))
            .finally(() => setPending(false));
    }, [windowId, pending]);

    const beginTakeover = async () => {
        if (!state || pending) return;
        setPending(true);
        try { await window.electronAPIBrower.beginTakeover(windowId, state.revision); }
        catch (reason) { setError(browserErrorMessage(reason)); }
        finally { setPending(false); }
    };

    // 保留 DOM，仅切换 display，避免接管状态变化时控件重建闪烁。
    return (
        <>
            {state?.takeoverButtonVisible && <ManualTakeoverButton onTakeover={beginTakeover} pending={pending}/>}
            {error && <div className="browser-control-error" data-browser-control>{error}</div>}

            {/* 结束接管按钮 */}
            <div
                ref={buttonRef}
                data-browser-control
                className={`floating-lock-btn unlocked ${isDragging ? 'dragging' : ''}`}
                style={{
                    ...(position && {left: position.x, top: position.y, right: 'auto', bottom: 'auto'}),
                    display: visible ? 'flex' : 'none'  // ★ 使用display而非条件渲染
                }}
                onMouseDown={handleMouseDown}
                onClick={handleClick}
                title="结束接管"
            >
                <div className="lock-icon-inner">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <>
                            <rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/>
                            <rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>
                        </>
                    </svg>
                </div>
                <span className="lock-text">结束接管</span>
            </div>
        </>
    );
};
