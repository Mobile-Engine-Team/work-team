import {LoaderCircle} from 'lucide-react';
import {t} from '../../../i18n';

export function BrowserLoadingState({phase}: {phase: 'starting' | 'page'}) {
    return <div className={`browser-loading-state${phase === 'starting' ? ' browser-loading-state-starting' : ''}`} role="status" aria-live="polite">
        {phase === 'starting'
            ? <span className="browser-startup-spinner" aria-hidden="true" />
            : <LoaderCircle className="animate-spin" aria-hidden="true" />}
        <span className="browser-loading-title">{t(phase === 'starting' ? 'browser.starting' : 'browser.loading_page')}</span>
        {phase === 'starting' && <span className="browser-loading-description">{t('browser.starting_hint')}</span>}
    </div>;
}
