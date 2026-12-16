import { resolveRuntimeAppIdentity } from "../runtime-app-identity.mjs";
import { userInfo } from 'os';

// 浏览器 API 暴露到渲染进程 window 对象时使用的属性名。
export const BROWSER_API_GLOBAL = 'electronAPIBrower';

// 主进程发布完整展示状态，也通过同一通道响应渲染层的状态查询。
export const INNER_BROWSER_DISPLAY_STATE_CHANNEL = 'mobilework:inner-browser:display-state';
export const INNER_BROWSER_GET_ZOOM_FACTOR_CHANNEL = 'mobilework:inner-browser:get-zoom-factor';
export const INNER_BROWSER_ZOOM_FACTOR_CHANGED_CHANNEL = 'mobilework:inner-browser:zoom-factor-changed';
// 主窗口同步原生视图的区域、显隐及当前展示绑定。
export const INNER_BROWSER_SYNC_PRESENTATION_CHANNEL = 'mobilework:inner-browser:sync-presentation';
// 渲染层以预期版本申请人工接管，避免使用过期状态。
export const INNER_BROWSER_BEGIN_TAKEOVER_CHANNEL = 'mobilework:inner-browser:begin-takeover';
// 浏览器外壳确认指定实例和版本的输入状态已应用。
export const INNER_BROWSER_ACK_INTERACTION_CHANNEL = 'mobilework:inner-browser:ack-interaction';
// 浏览器外壳完成自身初始化后唤醒启动交接；不代表目标网页已加载。
export const INNER_BROWSER_STARTUP_READY_CHANNEL = 'mobilework:inner-browser:startup-ready';

// 渲染进程请求打开浏览器地址时使用的 IPC 通道。
export const INNER_BROWSER_OPEN_URL_CHANNEL = 'mobilework:inner-browser:open-url';

// 主进程通知渲染进程展开所属任务的浏览器侧栏。
export const INNER_BROWSER_OPENED_CHANNEL = 'mobilework:inner-browser:opened';

// 主进程把「用户主动点击、但被壳导航守卫拦下」的外部链接转交渲染层：
// 渲染层在该会话的内置浏览器侧栏里新建标签打开，不刷新会话界面。
export const INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL = 'mobilework:inner-browser:open-external-link';

// 渲染进程请求销毁会话浏览器时使用的 IPC 通道。
export const INNER_BROWSER_DELETE_VIEW_CHANNEL = 'mobilework:inner-browser:delete-view';

// 主进程通知渲染进程关闭浏览器面板时使用的 IPC 通道。
export const INNER_BROWSER_CLOSE_PANEL_CHANNEL = 'mobilework:inner-browser:close-panel';

// 主进程与渲染进程协商下载目录时使用的 IPC 通道。
export const INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL = 'mobilework:inner-browser:download-directory';

// 渲染进程请求取消下载时使用的 IPC 通道。
export const INNER_BROWSER_DOWNLOAD_CANCEL_CHANNEL = 'mobilework:inner-browser:download-cancel';

// 主进程推送下载状态变化时使用的 IPC 通道。
export const INNER_BROWSER_DOWNLOAD_UPDATED_CHANNEL = 'mobilework:inner-browser:download-updated';

// 渲染进程提交文件选择操作时使用的 IPC 通道。
export const INNER_BROWSER_FILE_CHOOSER_CHANNEL = 'mobilework:inner-browser:file-chooser';

// 主进程通知自定义文件选择器打开时使用的 IPC 通道。
export const INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL = 'mobilework:inner-browser:file-chooser-opened';

// 网页弹框的打开、关闭通知与用户回复分开传递，避免回复串到其他请求。
export const INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL = 'mobilework:inner-browser:page-dialog-opened';
// 渲染层提交指定 requestId 的网页弹框答复，主进程只消费对应的一次性回调。
export const INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL = 'mobilework:inner-browser:page-dialog-answer';

// 渲染进程同步 tab 与 guest webContents 映射时使用的 IPC 通道。
export const INNER_BROWSER_SYNC_TARGET_CHANNEL = 'mobilework:inner-browser:sync-target';

// 主进程向浏览器页发送标签命令时使用的 IPC 通道。
export const INNER_BROWSER_TAB_COMMAND_CHANNEL = 'mobilework:inner-browser:tab-command';

// 渲染进程请求创建或复用会话浏览器时使用的 IPC 通道。
export const INNER_BROWSER_CREATE_CHANNEL = 'create-inner-browser';

// 渲染进程请求挂载或隐藏原生浏览器视图时使用的 IPC 通道。
export const INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL = 'toggle-base-window';

// 渲染进程请求切换接管区域大小时使用的 IPC 通道。
export const INNER_BROWSER_TOGGLE_ENLARGE_WINDOW_CHANNEL = 'toggle-enlarge-window';

// 主进程通知渲染进程进入人工接管状态时使用的 IPC 通道。
export const INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL = 'need-request-manual-takeover';

// 主进程通知渲染进程切换接管区域大小时使用的 IPC 通道。
export const INNER_BROWSER_REQUEST_ENLARGE_WINDOW_CHANNEL = 'need-request-enlarge-window';

// 主进程推送浏览器自动化过程消息时使用的 IPC 通道。
export const INNER_BROWSER_THINKING_MESSAGE_CHANNEL = 'send-thinking-message';

// 主进程通知渲染进程浏览器视图边界变化时使用的 IPC 通道。
export const INNER_BROWSER_VIEW_BOUNDS_CHANGED_CHANNEL = 'browser-view-bounds-changed';

// 网页请求新建内嵌标签页时使用的 IPC 通道。
export const INNER_BROWSER_NEW_TAB_REQUEST_CHANNEL = 'new-tab-request';

// 渲染进程请求结束人工接管时使用的 IPC 通道。
export const INNER_BROWSER_END_TAKEOVER_CHANNEL = 'end-takeover';

// 主进程同步接管遮罩显隐状态时使用的 IPC 通道。
export const INNER_BROWSER_TAKEOVER_OVERLAY_VISIBILITY_CHANNEL = 'takeover-overlay-visibility';

// 渲染进程请求清理浏览器会话缓存时使用的 IPC 通道。
export const INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL = 'clear-session-cache';
// 主进程向浏览器外壳发布指定标签的证书状态与确认版本。
export const INNER_BROWSER_CERTIFICATE_STATE_CHANNEL = 'mobilework:inner-browser:certificate-state';
// 浏览器外壳申请证书确认提示或提交一次性确认标识时使用的 IPC 通道。
export const INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL = 'mobilework:inner-browser:trust-certificate';

// WindowManager 通知 CDPProxy 新建调试目标时使用的进程内事件名。
export const TARGET_CREATED_EVENT = 'inner-browser-target-created';

// WindowManager 通知 CDPProxy 销毁调试目标时使用的进程内事件名。
export const TARGET_DESTROYED_EVENT = 'inner-browser-target-destroyed';

// CDPProxy 向 WindowManager 传递下载策略时使用的进程内事件名。
export const DOWNLOAD_BEHAVIOR_EVENT = 'inner-browser-download-behavior';

// WindowManager 向 CDPProxy 转发下载进度时使用的进程内事件名。
export const DOWNLOAD_EVENT = 'inner-browser-download-event';

// CDPProxy 请求 WindowManager 处理文件上传时使用的进程内事件名。
export const FILE_UPLOAD_REQUEST_EVENT = 'inner-browser-file-upload-request';

// CDP 文件选择请求等待页面响应的最长时间，单位毫秒。
export const FILE_CHOOSER_TIMEOUT_MS = 10000;

// 只标记 SSO 后端明确返回的业务失败，避免把其他异常文本透传给 CDP 调用方。
export const SSO_BACKEND_ERROR = 'inner_browser_sso_backend_error';

// 内嵌浏览器自定义 CDP 服务固定监听的本机端口。
export const INNER_BROWSER_CDP_PORT = resolveRuntimeAppIdentity().innerBrowserCdpPort;

// 后台浏览器连续空闲三十分钟后回收，活动事件会重新计时。
export const BROWSER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
// 仅检查内存中的空闲时间戳，不轮询网页或发送 CDP 命令。
export const BROWSER_IDLE_CHECK_INTERVAL_MS = 1000;

// 浏览器进程级设置在 userData 目录中的文件名。
export const INNER_BROWSER_SETTINGS_FILE = 'inner-browser-settings.json';

// 内嵌浏览器对外模拟的 Chrome 主版本号。
export const INNER_BROWSER_CHROME_VERSION = '120.0.0.0';

// 内嵌页面请求使用的固定桌面 Chrome User-Agent。
export const INNER_BROWSER_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${INNER_BROWSER_CHROME_VERSION} Safari/537.36`;

// 使用操作系统账户主目录，避免受运行时 HOME 重定向影响。
export const SYSTEM_HOME_DIRECTORY = userInfo().homedir;
