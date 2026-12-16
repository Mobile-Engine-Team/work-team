import {useStore} from 'zustand';
import {TabBar} from './TabBar';
import {NavigationBar} from './NavigationBar';
import {BrowserLoadingState} from './BrowserLoadingState';
import {getBrowserStartupStore} from './browser-startup-store';
import {createBrowserTab, normalizeBrowserAddress, removeBrowserTab} from './utils/browser-navigation';
import type {BrowserStartupTab} from './utils/types';

export function BrowserStartupView({sessionId}: {sessionId: string}) {
    const store = getBrowserStartupStore(sessionId);
    const {snapshot, update, setComposing} = useStore(store);
    const active = snapshot.tabs.find(item => item.tab.id === snapshot.activeTabId);
    const changeActive = (change: (item: BrowserStartupTab) => BrowserStartupTab) => update(current => ({
        ...current, tabs: current.tabs.map(item => item.tab.id === current.activeTabId ? change(item) : item),
    }));
    const navigate = () => changeActive(item => {
        const url = normalizeBrowserAddress(item.draft);
        return {...item, pendingUrl: url, navigationRevision: store.getState().snapshot.revision + 1,
            tab: {...item.tab, url, title: url, favicon: null, isLoading: true}};
    });
    return <div className="browser-app browser-startup-view">
        <TabBar tabs={snapshot.tabs.map(item => item.tab)} activeTabId={snapshot.activeTabId}
            onTabSelect={activeTabId => update(current => ({...current, activeTabId, addressSelection: null}))}
            onTabClose={(event, tabId) => {
                event.stopPropagation();
                update(current => {
                    const remaining = removeBrowserTab(current.tabs.map(item => item.tab), current.activeTabId, tabId);
                    return {...current, activeTabId: remaining.activeTabId,
                        tabs: current.tabs.filter(item => remaining.tabs.some(tab => tab.id === item.tab.id)),
                        addressSelection: null};
                });
            }}
            onCreateTab={() => {
                const tab = createBrowserTab();
                update(current => ({...current, tabs: [...current.tabs, {tab, draft: '', pendingUrl: null, navigationRevision: 0}],
                    activeTabId: tab.id, addressSelection: null}));
            }} />
        <NavigationBar inputUrl={active?.draft ?? ''}
            onInputChange={draft => changeActive(item => ({...item, draft}))}
            onNavigate={navigate} onGoBack={() => {}} onGoForward={() => {}}
            navigationEnabled={false}
            onReload={() => changeActive(item => ({...item, pendingUrl: item.tab.url,
                navigationRevision: store.getState().snapshot.revision + 1,
                tab: {...item.tab, favicon: null, isLoading: true}}))}
            onStopLoading={() => changeActive(item => ({...item, pendingUrl: null,
                navigationRevision: store.getState().snapshot.revision + 1,
                tab: {...item.tab, isLoading: false}}))}
            onOpenSettings={() => update(current => ({...current, settingsOpen: true}))}
            onRemoveDownload={async () => false} onTrustCertificate={async () => {}}
            isLoading={Boolean(active?.tab.isLoading)} downloads={[]}
            onAddressSelection={(start, end) => update(current => ({...current,
                addressSelection: {tabId: current.activeTabId, start, end}}))}
            onAddressComposition={setComposing} />
        <div className="browser-content">
            <BrowserLoadingState phase="starting" />
        </div>
    </div>;
}
