import {t} from '../../../i18n';
import type {BrowserCertificateState} from '@openwork/types/inner-browser-display';
import type {BrowserLoadError} from './utils/types';
import warningIcon from './assets/browserStatus/warning-icon.svg';
import reloadIcon from './assets/browserStatus/reload-icon.svg';
import tipsIcon from './assets/setting/tips-icon.svg';

type BrowserErrorPageProps = {
    error: BrowserLoadError;
    certificateState?: BrowserCertificateState;
    onRetry: () => void;
};

function errorAddress(url: string) {
    try {
        return new URL(url).host || url;
    } catch {
        return url;
    }
}

export function BrowserErrorPage({error, certificateState, onRetry}: BrowserErrorPageProps) {
    const isCertificateError = certificateState?.kind === 'certificate-error';
    return (
        <div className={isCertificateError ? 'browser-error-page browser-certificate-error-page' : 'browser-error-page'}>
            <div className="browser-error-content">
                <img className="browser-error-icon" src={warningIcon} alt="" aria-hidden="true" />
                <h1>{t(isCertificateError ? 'browser.security_certificate_error' : 'browser.error_title')}</h1>
                <p className="browser-error-url">{isCertificateError ? error.url : errorAddress(error.url)}</p>
                <p className="browser-error-message">{t(isCertificateError ? 'browser.certificate_error_hint' : 'browser.error_hint')}</p>
                {!isCertificateError && (
                    <p className="browser-error-code">
                        {error.errorDescription} ({error.errorCode})
                    </p>
                )}
                <button className="browser-error-retry" type="button" onClick={onRetry}>
                    <img src={reloadIcon} alt="" aria-hidden="true" />
                    {t('browser.error_reload')}
                </button>
                {isCertificateError && certificateState?.canTrust && (
                    <p className="browser-error-note">
                        <img src={tipsIcon} alt="" aria-hidden="true" />
                        <span>{t('browser.certificate_fingerprint_hint')}</span>
                    </p>
                )}
            </div>
        </div>
    );
}
