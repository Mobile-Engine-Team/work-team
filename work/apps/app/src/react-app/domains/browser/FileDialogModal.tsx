import {type FormEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import mime from 'mime';
import {t} from '../../../i18n';
import {type BrowserFileChooserRequest, type BrowserFileEntry} from './utils/types';
import {browserLogger as log} from './utils/logger';
import desktopIcon from './assets/fileDownload/desktop.svg';
import diskIcon from './assets/fileDownload/disk-icon.svg';
import downloadIcon from './assets/fileDownload/download.svg';
import fileIcon from './assets/fileDownload/file-icon.svg';
import folderGrayIcon from './assets/fileDownload/folder-g.svg';
import folderYellowIcon from './assets/fileDownload/folder-y.svg';
import expandIcon from './assets/fileDownload/expend-icon.svg';
import generalFileIcon from './assets/fileDownload/general-file-icon.svg';
import leftIcon from './assets/fileDownload/left-icon.svg';
import reloadIcon from './assets/fileDownload/reload-icon.svg';
import rightIcon from './assets/fileDownload/right-icon.svg';
import searchIcon from './assets/fileDownload/search-icon.svg';
import upIcon from './assets/fileDownload/up-icon.svg';
import './css/FileDialogModal.css';

const RESIZE_EDGES = ['left', 'right', 'top', 'bottom'] as const;

type FileDialogModalProps = {
    /** 关闭当前选择器。 */
    onClose: () => void;
} & (
    {
        /** 网页 file input 发出的选择请求。 */
        request: BrowserFileChooserRequest;
        onCancel?: never;
        onSelectDirectory?: never;
    }
    | {
        request?: never;
        /** 取消下载目录选择时的回调。 */
        onCancel?: () => void;
        /** 确认下载目录。 */
        onSelectDirectory: (path: string) => Promise<void>;
    });

/** 按 HTML file input 的 accept 语义匹配扩展名、精确 MIME 和通配 MIME。 */
const matchesAcceptedType = (name: string, filters: string[]) => {
    if (filters.length === 0 || filters.includes('*/*')) {
        return true;
    }
    const fileName = name.toLowerCase();
    const extension = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1) : '';
    const mimeType = mime.getType(fileName);
    return filters.some(filter => {
        if (filter.startsWith('.')) {
            return fileName.endsWith(filter);
        }
        if (filter.endsWith('/*')) {
            return mimeType?.startsWith(filter.slice(0, -1)) ?? false;
        }
        if (mimeType === filter || mime.getAllExtensions(filter)?.has(extension)) {
            return true;
        }
        const subtype = filter.split('/')[1]?.split('+')[0].replace(/^x-/, '');
        return Boolean(subtype) && fileName.endsWith(`.${subtype}`);
    });
};

const isDriveRoot = (path: string) => path === '/' || /^[A-Za-z]:[\\/]$/.test(path);

const formatFileSize = (entry: BrowserFileEntry) => {
    if (entry.isDirectory || typeof entry.size !== 'number') return '—';
    if (entry.size < 1024) return `${entry.size} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = entry.size / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
};

const formatModifiedAt = (modifiedAt?: number | string) => {
    if (modifiedAt === undefined || modifiedAt === null || modifiedAt === '') return '—';
    const timestamp = typeof modifiedAt === 'number' ? modifiedAt : Number(modifiedAt);
    if (!Number.isFinite(timestamp)) return '—';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '—';
    const pad = (value: number) => value.toString().padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const getLocationIcon = (location: BrowserFileEntry, index: number) => {
    if (isDriveRoot(location.path)) return diskIcon;
    const normalizedName = location.name.toLowerCase();
    if (normalizedName.includes('desktop') || normalizedName === '桌面') return desktopIcon;
    if (normalizedName.includes('download') || normalizedName === '下载') return downloadIcon;
    if (index === 0) return folderGrayIcon;
    return fileIcon;
};

export const FileDialogModal = (props: FileDialogModalProps) => {
    const {onCancel, onClose, onSelectDirectory, request} = props;
    // 无 request 表示下载目录模式，默认只允许选择目录。
    const directory = request?.directory ?? true;
    // 下载目录模式没有多选概念，默认沿用单选行为。
    const mode = request?.mode ?? 'selectSingle';
    const accept = request?.accept ?? '';
    const overlayRef = useRef<HTMLDivElement>(null);
    const dialogRef = useRef<HTMLElement>(null);
    // pointer 按下时保存完整几何快照，移动和四边缩放共用同一结构。
    const resizeRef = useRef<{
        edge: 'left' | 'right' | 'top' | 'bottom' | 'move';
        pointerId: number;
        startX: number;
        startY: number;
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
    } | null>(null);
    // 异步目录响应通过 ref 读取最新路径，避免闭包拿到旧状态。
    const currentPathRef = useRef('');
    // 目录切换可能并发返回；只允许最后一次请求更新路径、历史栈和条目列表。
    const loadRequestRef = useRef(0);
    const [currentPath, setCurrentPath] = useState('');
    const [parentPath, setParentPath] = useState('');
    // 地址栏草稿与 currentPath 分离，加载成功后才更新当前目录。
    const [pathInput, setPathInput] = useState('');
    const [entries, setEntries] = useState<BrowserFileEntry[]>([]);
    const [locations, setLocations] = useState<BrowserFileEntry[]>([]);
    // 仅记录用户访问顺序，不等同于文件系统父目录。
    const [previousPaths, setPreviousPaths] = useState<string[]>([]);
    // 仅供本次弹框前进使用；弹框卸载后不再保留。
    const [nextPaths, setNextPaths] = useState<string[]>([]);
    // 保存主进程返回的绝对路径，确认时原样回传。
    const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useLayoutEffect(() => {
        const overlay = overlayRef.current;
        const dialog = dialogRef.current;
        if (!overlay || !dialog) return;
        const observer = new ResizeObserver(() => {
            resizeRef.current = null;
            dialog.style.removeProperty('position');
            dialog.style.removeProperty('left');
            dialog.style.removeProperty('top');
        });
        observer.observe(overlay);
        return () => observer.disconnect();
    }, []);

    /** 枚举目录；仅最新请求成功后更新目录及对应的访问历史。 */
    const loadDirectory = useCallback(async (
        path: string,
        navigation: 'push' | 'back' | 'forward' | 'refresh' = 'push',
    ) => {
        const requestId = ++loadRequestRef.current;
        setLoading(true);
        setError(null);
        try {
            // renderer 不直接读取磁盘，目录枚举统一由主进程完成。
            const result = await window.electronAPIBrower?.fileChooser?.({action: 'list', path});
            // 用户已切换到其它目录时丢弃迟到响应。
            if (requestId !== loadRequestRef.current) {
                return;
            }
            if (!result?.ok) {
                setError(result?.error ?? t('common.something_went_wrong'));
                return;
            }
            if (!result.path || !result.parentPath || !result.entries || !result.locations) {
                setError(t('common.something_went_wrong'));
                return;
            }
            const previousPath = currentPathRef.current;
            if (previousPath && previousPath !== result.path) {
                if (navigation === 'back') {
                    setPreviousPaths(paths => paths.slice(0, -1));
                    setNextPaths(paths => [...paths, previousPath]);
                } else if (navigation === 'forward') {
                    setNextPaths(paths => paths.slice(0, -1));
                    setPreviousPaths(paths => [...paths, previousPath]);
                } else if (navigation === 'push') {
                    setPreviousPaths(paths => [...paths, previousPath]);
                    setNextPaths([]);
                }
            }
            currentPathRef.current = result.path;
            setCurrentPath(result.path);
            setParentPath(result.parentPath);
            setPathInput(result.path);
            setEntries(result.entries);
            setLocations(result.locations);
            setSelectedPaths([]);
            setSearchQuery('');
        }
        catch (loadError) {
            if (requestId === loadRequestRef.current) {
                setError(loadError instanceof Error ? loadError.message : t('common.something_went_wrong'));
            }
        }
        finally {
            if (requestId === loadRequestRef.current) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        // 新的 file input 节点到达时从默认目录重新打开，避免沿用上次浏览位置。
        void loadDirectory('');
    }, [loadDirectory, request?.backendNodeId, request?.webContentsId]);

    /** 关闭 UI；网页上传模式还需向原 file input 派发 cancel。 */
    const handleCancel = useCallback(() => {
        onCancel?.();
        onClose();
        if (!request) {
            return;
        }
        // UI 无需等待 cancel 回执；主进程失败只记录日志，不重新打开已关闭弹窗。
        window.electronAPIBrower?.fileChooser?.({
            action: 'cancel',
            webContentsId: request.webContentsId,
            backendNodeId: request.backendNodeId,
        }).catch(cancelError => {
            log.error('[chat:InnerBrowser] Failed to cancel file chooser:', cancelError);
        });
    }, [onCancel, onClose, request]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                handleCancel();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handleCancel]);

    // 网页上传模式必须等待主进程把路径写入原始 file input 后，才能关闭对话框。
    const submitSelection = useCallback(async (paths: string[]) => {
        if (paths.length === 0) {
            return;
        }
        setLoading(true);
        setError(null);
        try {
            if (onSelectDirectory) {
                // 下载目录模式把单一路径交回 BrowserAppSingle 处理持久或单次选择。
                await onSelectDirectory(paths[0]);
            }
            else if (request) {
                // 主进程会校验 guest 与 input 节点归属，再通过 CDP 写入文件列表。
                const result = await window.electronAPIBrower?.fileChooser?.({
                    action: 'select',
                    webContentsId: request.webContentsId,
                    backendNodeId: request.backendNodeId,
                    paths,
                });
                if (!result?.ok) {
                    setError(result?.error ?? t('common.something_went_wrong'));
                    return;
                }
            }
            onClose();
        }
        catch (selectError) {
            setError(selectError instanceof Error ? selectError.message : t('common.something_went_wrong'));
        }
        finally {
            setLoading(false);
        }
    }, [onClose, onSelectDirectory, request]);

    /** 单击目录用于选择，文件按单选/多选模式更新集合。 */
    const handleEntryClick = (entry: BrowserFileEntry) => {
        if (entry.isDirectory) {
            if (directory) {
                setSelectedPaths([entry.path]);
            }
            return;
        }
        if (directory) {
            return;
        }
        if (mode === 'selectSingle') {
            setSelectedPaths([entry.path]);
            return;
        }
        // 多选模式再次点击同一文件即取消选择。
        setSelectedPaths(current => current.includes(entry.path)
            ? current.filter(path => path !== entry.path)
            : [...current, entry.path]);
    };

    /** 双击目录进入下一级，双击单选文件直接确认。 */
    const handleEntryDoubleClick = (entry: BrowserFileEntry) => {
        if (entry.isDirectory) {
            void loadDirectory(entry.path);
        }
        else if (!directory && mode === 'selectSingle') {
            void submitSelection([entry.path]);
        }
    };

    const handlePathSubmit = (event: FormEvent) => {
        // 地址栏输入只负责导航目录，不直接把该路径加入选择结果。
        event.preventDefault();
        void loadDirectory(pathInput);
    };

    /** 返回本次弹框内的上一目录，成功后才更新历史。 */
    const handleBack = () => {
        const path = previousPaths[previousPaths.length - 1];
        if (!path) {
            return;
        }
        void loadDirectory(path, 'back');
    };

    /** 恢复本次弹框内后退前的目录，失败时保留历史。 */
    const handleForward = () => {
        const path = nextPaths[nextPaths.length - 1];
        if (!path) {
            return;
        }
        void loadDirectory(path, 'forward');
    };

    // 拖动开始时固化初始矩形，后续 pointer move 始终基于该快照，避免累计误差。
    const startDialogPointer = (
        event: ReactPointerEvent<HTMLElement>,
        edge: 'left' | 'right' | 'top' | 'bottom' | 'move',
    ) => {
        const dialog = dialogRef.current;
        const overlay = overlayRef.current;
        // 标题栏内按钮保留自身点击行为，不能启动整个对话框拖动。
        if (!dialog || !overlay || (edge === 'move' && event.target instanceof Element && event.target.closest('button'))) {
            return;
        }
        event.preventDefault();
        const rect = dialog.getBoundingClientRect();
        const overlayRect = overlay.getBoundingClientRect();
        const left = rect.left - overlayRect.left;
        const top = rect.top - overlayRect.top;
        // 从 CSS 居中布局切换为绝对坐标时复用当前矩形，防止按下瞬间跳位。
        dialog.style.position = 'absolute';
        dialog.style.left = `${left}px`;
        dialog.style.top = `${top}px`;
        dialog.style.width = `${rect.width}px`;
        dialog.style.height = `${rect.height}px`;
        resizeRef.current = {
            edge,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            left,
            right: left + rect.width,
            top,
            bottom: top + rect.height,
            width: rect.width,
            height: rect.height,
        };
        // 捕获 pointer 后，指针移出拖拽边缘仍会继续收到 move/up。
        event.currentTarget.setPointerCapture(event.pointerId);
    };

    /** 根据起始矩形移动或缩放，并限制在当前视口内。 */
    const updateDialogBounds = (event: ReactPointerEvent<HTMLElement>) => {
        const dialog = dialogRef.current;
        const overlay = overlayRef.current;
        const resize = resizeRef.current;
        if (!dialog || !overlay || !resize || resize.pointerId !== event.pointerId) {
            return;
        }
        if (resize.edge === 'move') {
            const left = Math.min(
                Math.max(8, resize.left + event.clientX - resize.startX),
                Math.max(8, overlay.clientWidth - resize.width - 8),
            );
            const top = Math.min(
                Math.max(8, resize.top + event.clientY - resize.startY),
                Math.max(8, overlay.clientHeight - resize.height - 8),
            );
            dialog.style.left = `${left}px`;
            dialog.style.top = `${top}px`;
            return;
        }
        const minimumWidth = Math.min(460, overlay.clientWidth - 16);
        // 最小值也受视口约束，小窗口下仍保留左右各 8px 空间。
        if (resize.edge === 'right') {
            const width = Math.min(
                overlay.clientWidth - resize.left - 8,
                Math.max(minimumWidth, resize.width + event.clientX - resize.startX),
            );
            dialog.style.width = `${width}px`;
            return;
        }
        if (resize.edge === 'left') {
            const left = Math.max(8, Math.min(
                resize.right - minimumWidth,
                resize.left + event.clientX - resize.startX,
            ));
            dialog.style.left = `${left}px`;
            dialog.style.width = `${resize.right - left}px`;
            return;
        }
        const minimumHeight = Math.min(320, overlay.clientHeight - 16);
        if (resize.edge === 'bottom') {
            const height = Math.min(
                overlay.clientHeight - resize.top - 8,
                Math.max(minimumHeight, resize.height + event.clientY - resize.startY),
            );
            dialog.style.height = `${height}px`;
            return;
        }
        const top = Math.max(8, Math.min(
            resize.bottom - minimumHeight,
            resize.top + event.clientY - resize.startY,
        ));
        dialog.style.top = `${top}px`;
        dialog.style.height = `${resize.bottom - top}px`;
    };

    const stopDialogPointer = (event: ReactPointerEvent<HTMLElement>) => {
        if (resizeRef.current?.pointerId !== event.pointerId) {
            return;
        }
        resizeRef.current = null;
        // 主动释放捕获，避免后续指针事件继续发送到已结束的缩放边缘。
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    // 目录模式未点选子目录时，确认按钮默认提交当前目录。
    const confirmPaths = selectedPaths.length > 0
        ? selectedPaths
        : directory && currentPath ? [currentPath] : [];
    // accept 为空时明确展示未限制文件类型，而不是留下空白说明。
    const acceptedTypes = accept.trim() || '所有文件 (*.*)';
    const visibleEntries = useMemo(() => {
        const query = searchQuery.trim().toLocaleLowerCase();
        const filters = accept.toLowerCase().split(',').map(filter => filter.trim()).filter(Boolean);
        // 目录始终保留用于继续导航；目录模式正常展示文件但不把文件加入选择结果。
        return entries.filter(entry =>
            (!query || entry.name.toLocaleLowerCase().includes(query)) &&
            (entry.isDirectory || directory || matchesAcceptedType(entry.name, filters)));
    }, [accept, directory, entries, searchQuery]);
    const locationSections = useMemo(() => {
        const quick = locations.filter(location => !isDriveRoot(location.path));
        const drives = locations.filter(location => isDriveRoot(location.path));
        return [
            {label: '快速访问', items: quick},
            {label: locations.some(location => location.path === '/') ? t('browser.file_system') : '此电脑', items: drives},
        ].filter(section => section.items.length > 0);
    }, [locations]);

    return (
        <div ref={overlayRef} className="fdm-overlay" role="presentation">
            <section
                ref={dialogRef}
                className="fdm-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={directory ? t('create_skill.pick_folder') : t('mcp.open_file')}
            >
                {RESIZE_EDGES.map(edge => (
                    <div
                        className={`fdm-resize-handle fdm-resize-handle-${edge}`}
                        aria-hidden="true"
                        key={edge}
                        onPointerDown={event => startDialogPointer(event, edge)}
                        onPointerMove={updateDialogBounds}
                        onPointerUp={stopDialogPointer}
                        onPointerCancel={stopDialogPointer}
                    />
                ))}
                <header
                    className="fdm-header"
                    onPointerDown={event => startDialogPointer(event, 'move')}
                    onPointerMove={updateDialogBounds}
                    onPointerUp={stopDialogPointer}
                    onPointerCancel={stopDialogPointer}
                >
                    <span className="fdm-title">
                        {directory ? t('create_skill.pick_folder') : t('mcp.open_file')}
                    </span>
                    <button
                        className="fdm-close-btn"
                        type="button"
                        title={t('common.close')}
                        onClick={handleCancel}
                    >
                        <span aria-hidden="true">×</span>
                    </button>
                </header>
                <form className="fdm-path-bar" onSubmit={handlePathSubmit}>
                    <button
                        className="fdm-back-btn"
                        type="button"
                        title={t('dashboard.modal_back')}
                        disabled={loading || previousPaths.length === 0}
                        onClick={handleBack}
                    >
                        <img src={leftIcon} alt="" aria-hidden="true" />
                    </button>
                    <button
                        className="fdm-back-btn"
                        type="button"
                        title="前进"
                        disabled={loading || nextPaths.length === 0}
                        onClick={handleForward}
                    >
                        <img src={rightIcon} alt="" aria-hidden="true" />
                    </button>
                    <button
                        className="fdm-back-btn"
                        type="button"
                        title={parentPath}
                        disabled={loading || parentPath === currentPath}
                        onClick={() => void loadDirectory(parentPath)}
                    >
                        <img src={upIcon} alt="" aria-hidden="true" />
                    </button>
                    <label className="fdm-path-field">
                        <img src={folderYellowIcon} alt="" aria-hidden="true" />
                        <input
                            className="fdm-path-input"
                            aria-label={t('common.path')}
                            autoComplete="off"
                            dir="ltr"
                            spellCheck={false}
                            value={pathInput}
                            onChange={event => setPathInput(event.target.value)}
                        />
                    </label>
                    <button
                        className="fdm-back-btn fdm-refresh-btn"
                        type="button"
                        title={currentPath}
                        disabled={loading || currentPath.length === 0}
                        onClick={() => void loadDirectory(currentPath, 'refresh')}
                    >
                        <img src={reloadIcon} alt="" aria-hidden="true" />
                    </button>
                    <label className="fdm-search">
                        <img src={searchIcon} alt="" aria-hidden="true" />
                        <input
                            type="search"
                            aria-label={t('sidebar.search')}
                            placeholder="搜索文件"
                            value={searchQuery}
                            onChange={event => {
                                setSearchQuery(event.target.value);
                                setSelectedPaths([]);
                            }}
                            onKeyDown={event => {
                                if (event.key === 'Enter') {
                                    event.preventDefault();
                                }
                            }}
                        />
                    </label>
                </form>
                <div className="fdm-browser">
                    <aside className="fdm-locations">
                        {locationSections.map(section => (
                            <div className="fdm-location-section" key={section.label}>
                                <div className="fdm-location-heading">
                                    <img src={expandIcon} alt="" aria-hidden="true" />
                                    {section.label}
                                </div>
                                {section.items.map((location, index) => (
                                    <button
                                        className={`fdm-location${location.path === currentPath ? ' selected' : ''}`}
                                        type="button"
                                        key={location.path}
                                        title={location.path}
                                        disabled={loading}
                                        onClick={() => void loadDirectory(location.path)}
                                    >
                                        <span
                                            className="fdm-location-icon"
                                            style={{maskImage: `url("${getLocationIcon(location, index)}")`}}
                                            aria-hidden="true"
                                        />
                                        <span>{location.name}</span>
                                    </button>
                                ))}
                            </div>
                        ))}
                    </aside>
                    <div className="fdm-content" role="listbox" aria-multiselectable={mode === 'selectMultiple'}>
                        <div className="fdm-table-header" aria-hidden="true">
                            <span>名称</span>
                            <span>修改时间</span>
                            <span>大小</span>
                        </div>
                        {loading ? (
                            <div className="fdm-loading">{t('mw_settings.common.loading')}</div>
                        ) : error ? (
                            <div className="fdm-error">{error}</div>
                        ) : visibleEntries.map(entry => {
                            const selected = selectedPaths.includes(entry.path);
                            return (
                                <button
                                    className={`fdm-entry${selected ? ' selected' : ''}${directory && !entry.isDirectory ? ' file-only' : ''}`}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    key={entry.path}
                                    onClick={() => handleEntryClick(entry)}
                                    onDoubleClick={() => handleEntryDoubleClick(entry)}
                                >
                                    <span className="fdm-entry-name-cell">
                                        <img
                                            className="fdm-entry-icon"
                                            src={entry.isDirectory ? folderYellowIcon : generalFileIcon}
                                            alt=""
                                            aria-hidden="true"
                                        />
                                        <span className="fdm-entry-name" title={entry.name}>{entry.name}</span>
                                    </span>
                                    <span className="fdm-entry-modified">{formatModifiedAt(entry.modifiedAt)}</span>
                                    <span className="fdm-entry-size">{formatFileSize(entry)}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>
                <footer className="fdm-footer">
                    {!directory && (
                        <div className="fdm-file-type">
                            <span>文件类型</span>
                            <div title={acceptedTypes}>{acceptedTypes}</div>
                        </div>
                    )}
                    <button className="fdm-cancel-btn" type="button" onClick={handleCancel}>
                        {t('common.cancel')}
                    </button>
                    <button
                        className="fdm-confirm-btn"
                        type="button"
                        disabled={loading || confirmPaths.length === 0}
                        onClick={() => void submitSelection(confirmPaths)}
                    >
                        {t('mw_settings.common.confirm')}
                    </button>
                </footer>
            </section>
        </div>
    );
};
