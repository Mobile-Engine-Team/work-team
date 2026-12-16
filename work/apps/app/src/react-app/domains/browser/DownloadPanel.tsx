import {t} from '../../../i18n';
import {isActiveDownload, type BrowserDownload} from './utils/types';
import fileDownloadCancelIcon from './assets/fileDownload/file-download-cancel.svg';
import fileDownloadDeleteIcon from './assets/fileDownload/file-download-delete.svg';
import fileDownloadIcon from './assets/fileDownload/file-download-icon.svg';
import './css/DownloadPanel.css';

interface DownloadPanelProps {
    /** 最近下载任务，最新任务在前。 */
    downloads: BrowserDownload[];
    /** 关闭下载弹层。 */
    onClose: () => void;
    /** 取消进行中下载或移除已结束记录。 */
    onRemoveDownload: (download: BrowserDownload) => Promise<boolean>;
}

const formatDownloadBytes = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    if (unitIndex === 0) return `${Math.round(value)}${units[unitIndex]}`;
    const formatted = value >= 100
        ? Math.round(value).toString()
        : value.toFixed(1).replace(/\.0$/, '');
    return `${formatted}${units[unitIndex]}`;
};

const formatDownloadProgress = (download: BrowserDownload) => download.totalBytes > 0
    ? `${formatDownloadBytes(download.receivedBytes)}/${formatDownloadBytes(download.totalBytes)}`
    : formatDownloadBytes(download.receivedBytes);

const getDownloadMetaText = (download: BrowserDownload) => {
    if (download.state === 'completed') {
        const size = download.totalBytes > 0 ? download.totalBytes : download.receivedBytes;
        return `${formatDownloadBytes(size)} · 已完成`;
    }
    return formatDownloadProgress(download);
};

export const DownloadPanel = ({downloads, onClose, onRemoveDownload}: DownloadPanelProps) => (
    <>
        <div className="browser-menu-backdrop" onClick={onClose} />
        <div className="browser-menu-popup browser-download-popup">
            <div className="browser-download-header">{t('browser.downloads')}</div>
            {downloads.map(download => (
                <div className="browser-download-item" key={download.id} data-download-state={download.state}>
                    <div className="browser-download-row">
                        <img className="browser-download-file-icon" src={fileDownloadIcon} alt="" aria-hidden="true" />
                        <div className="browser-download-detail">
                            <span className="browser-download-filename" title={download.filename}>{download.filename}</span>
                            <span className="browser-download-size">{getDownloadMetaText(download)}</span>
                        </div>
                        <button
                            className="nav-btn browser-download-remove"
                            type="button"
                            aria-label={t(
                                isActiveDownload(download.state)
                                    ? 'common.cancel'
                                    : 'common.remove'
                            )}
                            onClick={async () => {
                                // 删除最后一条记录成功后同时收起空面板。
                                if (await onRemoveDownload(download) && downloads.length === 1) {
                                    onClose();
                                }
                            }}
                        >
                            <img
                                src={download.state === 'completed' ? fileDownloadDeleteIcon : fileDownloadCancelIcon}
                                alt=""
                                aria-hidden="true"
                            />
                        </button>
                    </div>
                    {download.state !== 'completed' && (
                        download.totalBytes > 0 ? (
                            <progress
                                className="browser-download-progress"
                                value={download.receivedBytes}
                                max={download.totalBytes}
                            />
                        ) : (
                            <progress className="browser-download-progress" />
                        )
                    )}
                </div>
            ))}
        </div>
    </>
);
