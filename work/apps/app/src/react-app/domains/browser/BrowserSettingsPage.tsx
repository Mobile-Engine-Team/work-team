import fileAddressIcon from './assets/setting/file-address-icon.svg';
import settingBackIcon from './assets/setting/setting-back-icon.svg';
import settingDownloadIcon from './assets/setting/setting-download-icon.svg';
import tipsIcon from './assets/setting/tips-icon.svg';
import './css/BrowserSettingsPage.css';

interface BrowserSettingsPageProps {
    /** 当前持久下载目录。 */
    downloadDirectory: string;
    /** 是否直接使用持久目录。 */
    downloadDirectoryEnabled: boolean;
    /** 返回浏览器页面。 */
    onBack: () => void;
    /** 打开目录选择器。 */
    onChangeDirectory: () => void;
    /** 持久化下载目录开关。 */
    onDownloadDirectoryEnabledChange: (enabled: boolean) => void;
}

export const BrowserSettingsPage = ({
    downloadDirectory,
    downloadDirectoryEnabled,
    onBack,
    onChangeDirectory,
    onDownloadDirectoryEnabledChange,
}: BrowserSettingsPageProps) => (
    <div className="browser-settings-page">
        <header className="browser-settings-header">
            <button
                className="nav-btn browser-settings-back"
                type="button"
                aria-label="返回"
                onClick={onBack}
            >
                <img src={settingBackIcon} alt="" aria-hidden="true" />
            </button>
            <span className="browser-settings-title">设置</span>
        </header>
        <div className="browser-settings-body">
            <aside className="browser-settings-sidebar" aria-label="设置分类">
                <div className="browser-settings-nav-item" aria-current="page">
                    <img src={settingDownloadIcon} alt="" aria-hidden="true" />
                    <span>下载内容</span>
                </div>
            </aside>
            <main className="browser-settings-content">
                <section className="browser-settings-section">
                    <h1>下载内容保存位置</h1>
                    <div className="browser-settings-location-row">
                        <div className="browser-settings-path-field" title={downloadDirectory}>
                            <img src={fileAddressIcon} alt="" aria-hidden="true" />
                            <span>{downloadDirectory || '系统默认下载地址'}</span>
                        </div>
                        <button
                            className="browser-settings-change"
                            type="button"
                            onClick={onChangeDirectory}
                        >
                            更改
                        </button>
                    </div>
                    <p className="browser-settings-helper">点击「更改」选择新的保存文件夹</p>
                </section>

                <section className="browser-settings-section browser-settings-section-toggle">
                    <div className="browser-settings-toggle-copy">
                        <h2>每次下载前询问保存位置</h2>
                        <p>开启后每次下载都会弹出文件夹选择，关闭后将使用设置的下载保存位置或者系统默认下载地址</p>
                    </div>
                    <label className="browser-settings-toggle">
                        <input
                            type="checkbox"
                            role="switch"
                            aria-label="每次下载前询问保存位置"
                            checked={!downloadDirectoryEnabled}
                            onChange={event => onDownloadDirectoryEnabledChange(!event.target.checked)}
                        />
                        <span aria-hidden="true" />
                    </label>
                </section>

                <div className="browser-settings-tip">
                    <img src={tipsIcon} alt="" aria-hidden="true" />
                    <span>更改保存位置仅对新的下载任务生效，已完成的下载内容不受影响。</span>
                </div>
            </main>
        </div>
    </div>
);
