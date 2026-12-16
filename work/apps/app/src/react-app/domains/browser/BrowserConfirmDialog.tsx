import {useEffect, useId, useRef} from 'react';
import type {ReactNode} from 'react';
import {t} from '../../../i18n';
import closeIcon from './assets/search/web-close.svg';
import './css/BrowserConfirmDialog.css';

interface BrowserConfirmDialogProps {
    title: string;
    description?: string;
    children?: ReactNode;
    confirmLabel: string;
    cancelLabel?: string;
    hideCancel?: boolean;
    busy?: boolean;
    className?: string;
    showClose?: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}

export function BrowserConfirmDialog({
    title, description, children, confirmLabel,
    cancelLabel = '取消', hideCancel = false, busy = false, className, showClose = false, onCancel, onConfirm,
}: BrowserConfirmDialogProps) {
    const ref = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const descriptionId = useId();
    useEffect(() => {
        const dialog = ref.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);
    return (
        <dialog ref={ref} className={className ? `browser-confirm-dialog ${className}` : 'browser-confirm-dialog'} data-browser-control
            aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}
            aria-busy={busy}
            onCancel={event => {
                event.preventDefault();
                if (!busy) onCancel();
            }}>
            <h2 id={titleId}>{title}</h2>
            {showClose && (
                <button className="browser-confirm-close" type="button" aria-label={t('common.close')}
                    disabled={busy} onClick={onCancel}>
                    <img src={closeIcon} alt="" aria-hidden="true" />
                </button>
            )}
            {description && <p id={descriptionId}>{description}</p>}
            <div className="browser-confirm-content">{children}</div>
            <footer>
                {!hideCancel && (
                    <button type="button" autoFocus disabled={busy}
                        onClick={onCancel}>{cancelLabel}</button>
                )}
                <button type="button" className="browser-confirm-primary" autoFocus={hideCancel} disabled={busy}
                    onClick={onConfirm}>{busy ? '处理中…' : confirmLabel}</button>
            </footer>
        </dialog>
    );
}
