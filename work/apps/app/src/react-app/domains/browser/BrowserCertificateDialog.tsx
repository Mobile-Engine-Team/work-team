import type {BrowserCertificateTrustPrompt} from '@openwork/types/inner-browser-display';
import {t} from '../../../i18n';
import {BrowserConfirmDialog} from './BrowserConfirmDialog';
import siteIcon from './assets/search/web-default-icon.svg';
import './css/BrowserCertificateDialog.css';

interface BrowserCertificateDialogProps {
    prompt: BrowserCertificateTrustPrompt;
    busy: boolean;
    error: string | null;
    onCancel: () => void;
    onConfirm: () => void;
}

export function BrowserCertificateDialog({prompt, busy, error, onCancel, onConfirm}: BrowserCertificateDialogProps) {
    return (
        <BrowserConfirmDialog
            className="browser-certificate-dialog"
            showClose
            title={t('browser.security_certificate_error')}
            description={t('browser.certificate_verify_fingerprint')}
            confirmLabel={t('browser.certificate_trust_action')}
            cancelLabel={t('common.cancel')}
            busy={busy}
            onCancel={onCancel}
            onConfirm={onConfirm}>
            <div className="browser-certificate-summary">
                <div className="browser-certificate-host">
                    <img src={siteIcon} alt="" aria-hidden="true" />
                    <span>{prompt.hostname}</span>
                </div>
                <p className="browser-certificate-label">{t('browser.certificate_fingerprint_label')}</p>
                <code className="browser-certificate-fingerprint">{prompt.fingerprint}</code>
            </div>
            <p className="browser-certificate-scope">{t('browser.certificate_trust_scope')}</p>
            {error && <p className="browser-certificate-error" role="alert">{error}</p>}
        </BrowserConfirmDialog>
    );
}
