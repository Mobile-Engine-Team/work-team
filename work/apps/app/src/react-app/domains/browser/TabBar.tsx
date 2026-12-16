import {memo, MouseEvent} from 'react';
import {t} from '../../../i18n';
import {isBlankUrl, shouldShowTabLoading, Tab} from './utils/types';
import webAddIcon from './assets/search/web-add.svg';
import webCloseIcon from './assets/search/web-close.svg';
import webDefaultIcon from './assets/search/web-default-icon.svg';
import './css/BrowserApp.css';
interface TabBarProps {
    /** 按展示顺序排列的 tab。 */
    tabs: Tab[];
    /** 当前活动 tabId。 */
    activeTabId: number;
    /** 切换可见 guest。 */
    onTabSelect: (id: number) => void;
    /** 关闭 tab 并撤销 guest 映射。 */
    onTabClose: (e: MouseEvent, id: number) => void;
    /** 创建空白 tab。 */
    onCreateTab: () => void;
}

const TabLoadingIcon = memo(() => (
    <span className="tab-loading-icon" aria-hidden="true" />
));

const tabLabel = (tab: Tab) => {
    if (isBlankUrl(tab.url)) return t('browser.new_tab');
    return tab.title || t('browser.loading_page');
};

const tabIcon = (tab: Tab) => isBlankUrl(tab.url) ? webDefaultIcon : tab.favicon ?? webDefaultIcon;

export const TabBar: React.FC<TabBarProps> = memo(({
                                                       tabs,
                                                       activeTabId,
                                                       onTabSelect,
                                                       onTabClose,
                                                       onCreateTab,
                                                   }) => {
    return (
        <div className="browser-tabs-container">
            <div className="browser-tabs-scroll">
                {tabs.map(tab => (
                    <div
                        key={tab.id}
                        className={`browser-tab ${tab.id === activeTabId ? 'active' : ''}`}
                        onClick={() => onTabSelect(tab.id)}
                    >
                        <div className="tab-content">
                            {/* 标签自身显示加载状态，切换标签时不依赖全局 loading，避免状态串到其它标签。 */}
                            {shouldShowTabLoading(tab) && !tab.favicon && <TabLoadingIcon />}
                            {(tab.favicon || !shouldShowTabLoading(tab)) && (
                                <img
                                    className="tab-default-icon"
                                    src={tabIcon(tab)}
                                    alt=""
                                    aria-hidden="true"
                                    onError={(event) => {
                                        event.currentTarget.src = webDefaultIcon;
                                    }}
                                />
                            )}
                            <span className="tab-title">{tabLabel(tab)}</span>
                            <button
                                className="tab-close"
                                type="button"
                                onClick={(e) => onTabClose(e, tab.id)}
                                aria-label={t('common.close')}
                                title={t('common.close')}
                            >
                                <img src={webCloseIcon} alt="" aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                ))}
            </div>
            <button
                className="new-tab-btn"
                type="button"
                onClick={onCreateTab}
                title={t('browser.new_tab')}
                aria-label={t('browser.new_tab')}
            >
                <img src={webAddIcon} alt="" aria-hidden="true" />
            </button>
        </div>
    );
});

TabBar.displayName = 'TabBar';
