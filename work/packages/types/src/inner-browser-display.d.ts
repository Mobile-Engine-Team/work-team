export type BrowserControlPhase = 'idle' | 'automation' | 'requesting-manual' | 'manual';
export interface BrowserConnectionPolicy {
    blockUserInput: boolean;
}
export interface InnerBrowserDisplayState {
    windowId: string;
    instanceId: string;
    revision: number;
    controlPhase: BrowserControlPhase;
    connectionCount: number;
    inputBlocked: boolean;
    takeoverButtonVisible: boolean;
    transitionId: string | null;
}
export interface BrowserCertificateState {
    kind: 'unverified' | 'https' | 'http' | 'certificate-error' | 'certificate-exception';
    canTrust: boolean;
    revision: number;
}
export interface BrowserCertificateTrustPrompt {
    hostname: string;
    fingerprint: string;
    confirmationId: string;
}
export const DEFAULT_BROWSER_CONNECTION_POLICY: Readonly<BrowserConnectionPolicy>;
export function parseBrowserConnectionPolicy(params: URLSearchParams): BrowserConnectionPolicy;
export function resolveBrowserInteraction(policies: BrowserConnectionPolicy[], hasConnection: boolean,
    phase: BrowserControlPhase): { inputBlocked: boolean; takeoverButtonVisible: boolean };
