import { memo, useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import type { BrowserCertificateState } from '@openwork/types/inner-browser-display';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { t } from '../../../i18n';
import {isBlankUrl, type BrowserDownload, type BrowserLoadError} from './utils/types';
import leftIcon from './assets/search/left-icon.svg';
import leftActiveIcon from './assets/search/left-active-icon.svg';
import moreIcon from './assets/search/more-icon.svg';
import refreshIcon from './assets/search/refresh-icon.svg';
import refreshStopIcon from './assets/search/refresh-stop-icon.svg';
import rightIcon from './assets/search/right-icon.svg';
import rightActiveIcon from './assets/search/right-active-icon.svg';
import searchIcon from './assets/search/serch-icon.svg';
import searchLockIcon from './assets/search/search-lock-icon.svg';
import unsafeIcon from './assets/browserStatus/unsafe-icon.svg';
import accessNoIcon from './assets/browserStatus/access-no-icon.svg';
import noTrustCertificateIcon from './assets/browserStatus/no-trust-certificate.svg';
import trustCertificateIcon from './assets/browserStatus/trust-certificate-icon.svg';
import zoomInIcon from './assets/search/zoom-in-icon.svg';
import zoomOutIcon from './assets/search/zoom-out-icon.svg';
import fileDownloadHistoryIcon from './assets/fileDownload/file-download-history.svg';
import fileDownloadIngIcon from './assets/fileDownload/file-download-ing.svg';
import settingIcon from './assets/setting/setting-icon.svg';
import './css/BrowserApp.css';
import { DownloadPanel } from './DownloadPanel';
interface NavigationBarProps {
    navigationEnabled?: boolean;
    /** 活动标签是否可以后退；未收到状态时禁用按钮。 */
    canGoBack?: boolean;
    /** 活动标签是否可以前进；未收到状态时禁用按钮。 */
    canGoForward?: boolean;
    inputRef?: RefObject<HTMLInputElement | null>;
    onAddressSelection?: (start: number, end: number) => void;
    onAddressComposition?: (composing: boolean) => void;
    certificateState?: BrowserCertificateState;
    loadError?: BrowserLoadError | null;
    onTrustCertificate: () => Promise<void>;
    /** 地址栏受控值。 */
    inputUrl: string;
    zoomFactor?: number;
    showZoomTooltip?: boolean;
    /** 更新地址栏草稿。 */
    onInputChange: (value: string) => void;
    /** 将地址栏内容导航到活动 guest。 */
    onNavigate: () => void;
    /** 后退活动 guest 的导航历史。 */
    onGoBack: () => void;
    /** 前进活动 guest 的导航历史。 */
    onGoForward: () => void;
    /** 重新加载活动 guest。 */
    onReload: () => void;
    /** 停止活动 guest 的当前加载。 */
    onStopLoading: () => void;
    /** 打开浏览器设置页。 */
    onOpenSettings: () => void;
    /** 取消任务或删除已结束的下载记录。 */
    settingsActive?: boolean;
    onRemoveDownload: (download: BrowserDownload) => Promise<boolean>;
    /** 活动 guest 的加载状态。 */
    isLoading: boolean;
    /** 最近下载任务的状态投影。 */
    downloads: BrowserDownload[];
}

const SECURITY_PRESENTATION = {
    unverified: {labelKey: 'browser.security_unverified', tone: 'neutral', icon: searchIcon},
    https: {labelKey: 'browser.security_https', tone: 'success', icon: searchLockIcon},
    http: {labelKey: 'browser.not_secure', tone: 'warning', icon: unsafeIcon},
    'certificate-exception': {labelKey: 'browser.security_certificate_exception', tone: 'warning', icon: trustCertificateIcon},
    'certificate-error': {labelKey: 'browser.security_certificate_error', tone: 'danger', icon: noTrustCertificateIcon},
} satisfies Record<BrowserCertificateState['kind'], {labelKey: string; tone: string; icon: string}>;

export const NavigationBar: React.FC<NavigationBarProps> = memo(({
                                                                     navigationEnabled = true,
                                                                     canGoBack = false,
                                                                     canGoForward = false,
                                                                     inputRef,
                                                                     onAddressSelection,
                                                                     onAddressComposition,
                                                                     inputUrl,
                                                                     zoomFactor = 1,
                                                                     showZoomTooltip = false,
                                                                     onInputChange,
                                                                     onNavigate,
                                                                     onGoBack,
                                                                     onGoForward,
                                                                     onReload,
                                                                     onStopLoading,
                                                                     onOpenSettings,
                                                                     settingsActive = false,
                                                                     onRemoveDownload,
                                                                     isLoading,
                                                                     downloads,
                                                                     certificateState,
                                                                     loadError,
                                                                     onTrustCertificate,
                                                                 }) => {
    // 菜单与下载面板互斥，避免两个浮层同时打开。
    const [openPopup, setOpenPopup] = useState<'menu' | 'downloads' | null>(null);
    // 仅用于完成动画，不代表真实下载状态。
    const [showDownloadNotice, setShowDownloadNotice] = useState(false);
    const [zoomTooltipOpen, setZoomTooltipOpen] = useState(false);
    const zoomTriggerId = useId();
    // 保存上一批状态，用于识别新增任务和首次完成事件。
    const previousDownloadsRef = useRef<BrowserDownload[]>([]);
    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (e.key === 'Enter') onNavigate();
    }, [onNavigate]);

    const securityKind = certificateState?.kind ?? 'unverified';
    const {labelKey: securityLabelKey, tone: securityTone, icon: securityIcon} = SECURITY_PRESENTATION[securityKind];
    const securityLabel = t(securityLabelKey);
    const hasAccessError = Boolean(loadError) && securityKind !== 'certificate-error';
    const securityActionLabel = hasAccessError ? t('browser.error_title')
        : securityKind === 'certificate-error' ? t('browser.trust_certificate') : securityLabel;
    // 空地址判断用于输入框展示，安全提示统一依据页面连接状态。
    const addressIsBlank = isBlankUrl(inputUrl);
    const addressIsUnsafe = !hasAccessError && securityKind === 'http';
    const addressIcon = hasAccessError ? accessNoIcon : securityIcon;
    const zoomPercent = Math.round(zoomFactor * 100);
    const zoomLabel = t('browser.zoom_level', {percent: `${zoomPercent}%`});
    const zoomIcon = zoomFactor < 1 ? zoomInIcon : zoomFactor > 1 ? zoomOutIcon : null;
    const activeDownload = downloads.find(download => download.state === 'progressing');
    const isDownloading = Boolean(activeDownload);
    const activeDownloadProgress = activeDownload && activeDownload.totalBytes > 0
        ? Math.max(0, Math.min(1, activeDownload.receivedBytes / activeDownload.totalBytes))
        : null;
    const activeDownloadProgressDegrees = Math.round((activeDownloadProgress ?? 0.35) * 360);

    useEffect(() => {
        // 对比前后快照，只在新增下载或状态首次变为 completed 时触发提示动画。
        const downloadCompleted = downloads.some(download =>
            download.state === 'completed'
            && previousDownloadsRef.current.find(previous => previous.id === download.id)?.state !== 'completed'
        );
        const downloadStarted = downloads[0]?.id !== previousDownloadsRef.current[0]?.id;
        previousDownloadsRef.current = downloads;

        if (downloadCompleted || downloadStarted) {
            // 新任务会清除旧完成动画，只有首次 completed 才将提示置为 true。
            setShowDownloadNotice(downloadCompleted);
        }
    }, [downloads]);

    return (
        <div className="browser-toolbar">
            <div className="nav-buttons">
                <Tooltip disableHoverablePopup>
                    <TooltipTrigger render={(
                        <span className="inline-flex">
                            <button className="nav-btn nav-history-btn" type="button" onClick={onGoBack} disabled={!navigationEnabled || !canGoBack} aria-label={t('workbench.browser_back')}>
                                <img src={navigationEnabled && canGoBack ? leftActiveIcon : leftIcon} alt="" aria-hidden="true" />
                            </button>
                        </span>
                    )} />
                    <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t('workbench.browser_back')}
                    </TooltipContent>
                </Tooltip>
                <Tooltip disableHoverablePopup>
                    <TooltipTrigger render={(
                        <span className="inline-flex">
                            <button className="nav-btn nav-history-btn" type="button" onClick={onGoForward} disabled={!navigationEnabled || !canGoForward} aria-label={t('workbench.browser_forward')}>
                                <img src={navigationEnabled && canGoForward ? rightActiveIcon : rightIcon} alt="" aria-hidden="true" />
                            </button>
                        </span>
                    )} />
                    <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t('workbench.browser_forward')}
                    </TooltipContent>
                </Tooltip>
                <Tooltip disableHoverablePopup>
                    <TooltipTrigger render={(
                        <span className="inline-flex">
                            <button
                                className="nav-btn"
                                type="button"
                                onClick={isLoading ? onStopLoading : onReload}
                                aria-label={isLoading ? t('workbench.browser_stop_reload') : t('workbench.browser_reload')}
                            >
                                <img src={isLoading ? refreshStopIcon : refreshIcon} alt="" aria-hidden="true" />
                            </button>
                        </span>
                    )} />
                    <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t(isLoading ? 'workbench.browser_stop_reload' : 'workbench.browser_reload')}
                    </TooltipContent>
                </Tooltip>
            </div>

            <div className="address-bar">
                <div className="url-input-wrapper">
                    <button
                        className="nav-btn url-icon browser-status-icon"
                        type="button"
                        title={securityActionLabel}
                        aria-label={securityActionLabel}
                        data-security-state={securityKind}
                        data-tone={hasAccessError ? 'warning' : securityTone}
                        disabled={securityKind !== 'certificate-error' || !certificateState?.canTrust}
                        onClick={onTrustCertificate}
                    >
                        <img src={addressIcon} alt="" aria-hidden="true" />
                    </button>
                    {addressIsUnsafe && (
                        <span className="browser-security-label">{t('browser.not_secure')}</span>
                    )}
                    <input
                        ref={inputRef}
                        className="url-input"
                        value={addressIsBlank ? '' : inputUrl}
                        placeholder={t('workbench.browser_url_placeholder')}
                        onChange={(e) => onInputChange(e.target.value)}
                        onKeyDown={handleKeyDown}
                        onFocus={(e) => e.target.select()}
                        onSelect={event => onAddressSelection?.(event.currentTarget.selectionStart ?? 0, event.currentTarget.selectionEnd ?? 0)}
                        onCompositionStart={() => onAddressComposition?.(true)}
                        onCompositionEnd={() => onAddressComposition?.(false)}
                    />
                    {zoomIcon && (
                        <Tooltip
                            disableHoverablePopup
                            open={showZoomTooltip || zoomTooltipOpen}
                            onOpenChange={setZoomTooltipOpen}
                            triggerId={zoomTriggerId}
                        >
                            <TooltipTrigger id={zoomTriggerId} render={(
                                <span
                                    className='browser-zoom-indicator'
                                    data-no-icon={zoomIcon ? undefined : true}
                                    role={zoomIcon ? 'img' : undefined}
                                    tabIndex={zoomIcon ? 0 : -1}
                                    aria-label={zoomLabel}
                                    onMouseEnter={() => setZoomTooltipOpen(true)}
                                    onFocus={() => setZoomTooltipOpen(true)}
                                >
                                    {zoomIcon && <img src={zoomIcon} alt='' aria-hidden='true' />}
                                </span>
                            )} />
                            <TooltipContent side='bottom' sideOffset={6} showArrow>
                                {zoomLabel}
                            </TooltipContent>
                        </Tooltip>
                    )}
                </div>
            </div>

            {downloads.length > 0 && (
                <div className="browser-downloads">
                    <Tooltip disableHoverablePopup>
                        <TooltipTrigger render={(
                            <span className="inline-flex">
                                <button
                                    className={`nav-btn download-button${isDownloading ? ' downloading' : ''}${showDownloadNotice ? ' download-completed' : ''}`}
                                    type="button"
                                    aria-label={t('browser.downloads')}
                                    aria-expanded={openPopup === 'downloads'}
                                    onClick={() => {
                                        setShowDownloadNotice(false);
                                        setOpenPopup(open => open === 'downloads' ? null : 'downloads');
                                    }}
                                >
                                    {isDownloading ? (
                                        <span
                                            className="download-progress-ring"
                                            style={{
                                                background: `conic-gradient(#1890FF ${activeDownloadProgressDegrees}deg, #E5F3FF 0deg)`,
                                            }}
                                        />
                                    ) : null}
                                    <img
                                        src={isDownloading || showDownloadNotice ? fileDownloadIngIcon : fileDownloadHistoryIcon}
                                        alt=""
                                        aria-hidden="true"
                                    />
                                </button>
                            </span>
                        )} />
                        <TooltipContent side="bottom" sideOffset={6} showArrow>
                            {t('browser.downloads')}
                        </TooltipContent>
                    </Tooltip>
                    {openPopup === 'downloads' && (
                        <DownloadPanel
                            downloads={downloads}
                            onClose={() => setOpenPopup(null)}
                            onRemoveDownload={onRemoveDownload}
                        />
                    )}
                </div>
            )}

            <div className="browser-menu">
                <Tooltip disableHoverablePopup>
                    <TooltipTrigger render={(
                        <span className="inline-flex">
                            <button
                                className="nav-btn menu-button"
                                type="button"
                                aria-label={t('workbench.browser_more_actions')}
                                aria-expanded={openPopup === 'menu'}
                                onClick={() => setOpenPopup(open => open === 'menu' ? null : 'menu')}
                            >
                                <img src={moreIcon} alt="" aria-hidden="true" />
                            </button>
                        </span>
                    )} />
                    <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t('workbench.browser_more_actions')}
                    </TooltipContent>
                </Tooltip>
                {openPopup === 'menu' && (
                    <>
                        <div className="browser-menu-backdrop" onClick={() => setOpenPopup(null)} />
                        <div className="browser-menu-popup">
                            <button
                                className={`browser-menu-item${settingsActive ? ' selected' : ''}`}
                                type="button"
                                aria-current={settingsActive ? 'page' : undefined}
                                onClick={() => {
                                    setOpenPopup(null);
                                    onOpenSettings();
                                }}
                            >
                                <img className="browser-menu-item-icon" src={settingIcon} alt="" aria-hidden="true" />
                                <span>设置</span>
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
});

NavigationBar.displayName = 'NavigationBar';
