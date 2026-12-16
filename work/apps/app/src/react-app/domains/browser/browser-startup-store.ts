import {createStore} from 'zustand/vanilla';
import type {BrowserStartupSnapshot} from './utils/types';
import {createBrowserTab} from './utils/browser-navigation';

interface BrowserStartupState {
    snapshot: BrowserStartupSnapshot;
    presentedInstanceId: string | null;
    composing: boolean;
    update: (change: (snapshot: BrowserStartupSnapshot) => BrowserStartupSnapshot) => void;
    setComposing: (composing: boolean) => void;
    presented: (instanceId: string) => void;
}

function createStartupStore() {
    const tab = createBrowserTab();
    return createStore<BrowserStartupState>((set) => ({
        snapshot: {
            revision: 0, initialTabId: tab.id,
            tabs: [{tab, draft: '', pendingUrl: null, navigationRevision: 0}], activeTabId: tab.id,
            settingsOpen: false, addressSelection: null,
        },
        presentedInstanceId: null,
        composing: false,
        update: change => set(state => ({
            snapshot: {...change(state.snapshot), revision: state.snapshot.revision + 1},
        })),
        setComposing: composing => set({composing}),
        presented: presentedInstanceId => set({presentedInstanceId}),
    }));
}

const sessions = new Map<string, ReturnType<typeof createStartupStore>>();

export function getBrowserStartupStore(sessionId: string) {
    let store = sessions.get(sessionId);
    if (!store) {
        store = createStartupStore();
        sessions.set(sessionId, store);
    }
    return store;
}

export function clearBrowserStartup(sessionId: string) {
    sessions.delete(sessionId);
}
