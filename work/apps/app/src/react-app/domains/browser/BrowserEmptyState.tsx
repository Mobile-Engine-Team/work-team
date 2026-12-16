import { t } from '../../../i18n';
import browserEmptyIcon from './assets/browserStatus/browser-empty-icon.svg';

export function BrowserEmptyState() {
    return (
        <div className="browser-empty-state" aria-hidden="true">
            <img className="browser-empty-icon" src={browserEmptyIcon} alt="" />
            <div className="browser-empty-text">{t('browser.empty_hint')}</div>
        </div>
    );
}
