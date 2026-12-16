import { X509Certificate, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

/** @typedef {import('@openwork/types/inner-browser-display').BrowserCertificateState} CertificateState */
/** session -> 本次应用运行已确认的主机与证书指纹集合；不持久化，弱引用不延长 session 生命周期。
 * @type {WeakMap<object, Set<string>>}
 */
const sessionTrust = new WeakMap();

/** 拒绝证书绕过命令，同时逐层检查非扁平 CDP 消息中的真实命令。
 * @param {string} method 要检查的 CDP 方法名。
 * @param {unknown} [params] CDP 请求参数，用于识别绕过证书校验的开关。
 */
export function isForbiddenCertificateCommand(method, params) {
    // 非扁平 CDP 消息仍须校验内部命令，不能借转发绕过证书策略。
    while (method === 'Target.sendMessageToTarget') {
        if (!params || typeof params !== 'object' || !('message' in params)
            || typeof params.message !== 'string') return true;
        try {
            /** @type {unknown} */
            const command = JSON.parse(params.message);
            if (!command || typeof command !== 'object' || !('method' in command)
                || typeof command.method !== 'string') return true;
            method = command.method;
            params = 'params' in command ? command.params : undefined;
        } catch { return true; }
    }
    return method === 'Security.setIgnoreCertificateErrors'
        || method === 'Security.setOverrideCertificateErrors'
        || method === 'Security.handleCertificateError'
        || method === 'Browser.setIgnoreCertificateErrors'
        || method === 'Target.exposeDevToolsProtocol';
}

/** 验证证书适用主机和有效期，生成仅绑定该主机与指纹的例外标识。
 * @param {Pick<import('electron').Certificate, 'data'>} certificate Electron 提供的证书原始数据。
 * @param {string} rawUrl 发生证书错误的目标地址，用于提取并校验主机名。
 */
export function certificateIdentity(certificate, rawUrl) {
    const url = new URL(rawUrl);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const cert = new X509Certificate(certificate.data);
    const matches = isIP(hostname) ? cert.checkIP(hostname) : cert.checkHost(hostname);
    const validFrom = Date.parse(cert.validFrom);
    const validTo = Date.parse(cert.validTo);
    if (url.protocol !== 'https:' || url.username || url.password || !matches
        || !Number.isFinite(validFrom) || !Number.isFinite(validTo)
        || Date.now() < validFrom || Date.now() >= validTo) return null;
    return {
        // 规范化主机名，IPv6 地址已移除方括号。
        hostname,
        // 证书 SHA-256 指纹，确认提示与例外记录均使用同一值。
        fingerprint: cert.fingerprint256,
        // 证书过期时刻，Unix 时间戳毫秒；确认时再次检查。
        validTo,
        // 主机名与指纹组合成的例外键，不能把单个证书例外扩散到其他主机。
        key: `${hostname}\0${cert.fingerprint256}`
    };
}

/**
 * 为一个浏览器 session 管理逐 guest 的失败证书、用户确认与运行期例外。
 * @param {{app: Pick<import('node:events').EventEmitter, 'on' | 'removeListener'>,
 * targetSession: Pick<import('electron').Session, 'setCertificateVerifyProc'>,
 * onStateChanged: (guestId: number, state: CertificateState) => void}} options
 * 参数对象：app 为 Electron 应用事件入口；targetSession 为要管理证书例外的网页分区；onStateChanged 接收指定网页的安全状态快照。
 */
export function createCertificateTrust({ app, targetSession, onStateChanged }) {
    // 当前 session 在本次应用运行已确认的例外集合，会话视图重建后仍可复用。
    let trusted = sessionTrust.get(targetSession);
    if (!trusted) {
        trusted = new Set();
        sessionTrust.set(targetSession, trusted);
    }
    /** 失败证书记录：url 为失败地址；identity 为已校验身份，null 表示不允许用户信任。
     * @typedef {{url: string, identity: ReturnType<typeof certificateIdentity>}} Failure
     */
    /** @typedef {Pick<import('electron').WebContents, 'id' | 'isDestroyed' | 'getURL' | 'loadURL'> & Pick<import('node:events').EventEmitter, 'on' | 'once'> & {session: object}} GuestContents */
    /** 网页记录：contents 为原生网页对象；confirmationId 为待消费确认标识；
     * failures 按地址记录证书失败；pending 为当前失败导航；state 为已发布的展示状态。
     * @typedef {{contents: GuestContents, confirmationId: string | null,
     * failures: Map<string, Failure>, pending: Failure | null, state: CertificateState}} Guest */
    /** guest id -> 导航失败、确认标识与展示状态；网页销毁时删除对应记录。
     * @type {Map<number, Guest>}
     */
    const guests = new Map();
    // 控制器是否已释放，释放后不再接受新的信任确认。
    let disposed = false;
    targetSession.setCertificateVerifyProc(null);

    /** 更新证书状态并作废旧确认标识，再通知所属标签页更新连接图标。
     * @param {number} id 网页 guest 的 webContents 标识。
     * @param {CertificateState['kind']} kind 当前要发布的连接安全状态。
     * @param {boolean} canTrust 是否允许用户为当前证书申请信任确认。
     */
    function publish(id, kind, canTrust) {
        const guest = guests.get(id);
        if (!guest) return;
        guest.confirmationId = null;
        guest.state = {
            // 当前连接安全类别，供外壳选择连接状态图标。
            kind,
            // 当前失败证书是否满足申请用户信任确认的条件。
            canTrust,
            // 状态变化时递增，旧提示持有的版本不得用于确认新导航的证书。
            revision: guest.state.revision + 1
        };
        onStateChanged(id, guest.state);
    }

    /** 校验证书身份，只接受当前会话中已经由用户确认的同主机同证书例外。
     * @param event 本次 Electron 事件，包含发送方或事件取消能力。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param url 当前入口处理的地址或已解析的 URL；不修改调用方原值。
     * @param error 本次失败的原始异常或错误说明。
     * @param certificate Electron 提供的服务端证书信息。
     * @param callback 向 Electron 返回是否放行本次证书错误的回调。
     */
    const onError = (event, contents, url, error, certificate, callback) => {
        const guest = contents && guests.get(contents.id);
        if (!guest || contents.isDestroyed() || contents.session !== targetSession) return;
        event.preventDefault();
        let identity = null;
        try {
            if (error === 'net::ERR_CERT_AUTHORITY_INVALID') identity = certificateIdentity(certificate, url);
        } catch {
            // 无法验证身份的证书不能加入例外。
        }
        const allowed = Boolean(identity && trusted.has(identity.key));
        if (!allowed) {
            if (guest.failures.size >= 32) guest.failures.clear();
            guest.failures.set(url, { url, identity });
        }
        callback(allowed);
    };
    app.on('certificate-error', onError);

    /** 登记 guest 的导航与销毁事件，证书错误仅影响对应标签页。
     * @param {GuestContents} contents 需要监听导航和证书状态的网页 guest。
     */
    function registerGuest(contents) {
        if (guests.has(contents.id)) return;
        /** @type {Guest} */
        const guest = {
            // 本记录所属的原生网页对象，确认前检查其存活状态。
            contents,
            // prepare 签发的一次性确认标识；状态改变或确认消费后置为 null。
            confirmationId: null,
            // URL -> 失败证书记录，用于关联证书错误与后续主框架加载失败。
            failures: new Map(),
            // 当前失败导航的证书记录；无待确认失败时为 null。
            pending: null,
            // 初始安全状态；尚无导航结果时不显示安全连接，也不允许确认信任。
            state: { kind: 'unverified', canTrust: false, revision: 0 }
        };
        guests.set(contents.id, guest);
        contents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
            if (!isMainFrame) return;
            guest.failures.clear(); guest.pending = null;
            // 新页面尚未提交，保留当前页面图标，同时作废旧证书确认。
            publish(contents.id, guest.state.kind, false);
        });
        contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
            if (!isMainFrame || code === -3) return;
            guest.pending = guest.failures.get(url) ?? null;
            publish(contents.id, guest.pending || (code <= -200 && code >= -219)
                ? 'certificate-error' : 'unverified', Boolean(guest.pending?.identity));
        });
        contents.on('did-navigate', (_event, address, httpResponseCode) => {
            const url = new URL(address);
            // HTTP(S) 错误文档保留加载失败处理结果；空白页等仍需更新状态。
            if (httpResponseCode < 0 && (url.protocol === 'http:' || url.protocol === 'https:')) return;
            guest.pending = null;
            // Chromium 可能缓存例外；已确认主机始终保守显示例外标志。
            const exception = [...trusted].some(key => key.startsWith(`${url.hostname.replace(/^\[|\]$/g, '')}\0`));
            publish(contents.id, url.protocol === 'http:' ? 'http'
                : url.protocol === 'https:' ? (exception ? 'certificate-exception' : 'https') : 'unverified', false);
        });
        contents.once('destroyed', () => guests.delete(contents.id));
    }

    /** 查询已登记网页的当前证书展示状态；未登记时返回未验证状态。
     * @returns {CertificateState}
     * @param id 网页 guest 的 webContents 标识。
     */
    function getState(id) {
        return guests.get(id)?.state ?? { kind: 'unverified', canTrust: false, revision: 0 };
    }

    /** 仅为当前仍可确认的证书错误签发一次性确认标识。
     * @param {number} id 发起信任确认的网页 guest 标识。
     * @param {number} revision 用户看到的证书状态版本，过期时拒绝操作。
     */
    function prepare(id, revision) {
        const guest = guests.get(id);
        const failure = guest?.pending;
        if (disposed || !failure?.identity || !guest.state.canTrust
            || guest.state.revision !== revision || guest.contents.isDestroyed()
            || Date.now() >= failure.identity.validTo) return null;
        guest.confirmationId = randomUUID();
        return { hostname: failure.identity.hostname, fingerprint: failure.identity.fingerprint,
            confirmationId: guest.confirmationId };
    }

    /** 复核状态与确认标识后登记例外，只重新 GET 失败地址而不重放表单。
     * @param {number} id 用户确认信任的网页 guest 标识。
     * @param {number} revision prepare 时对应的证书状态版本。
     * @param {string} confirmationId prepare 签发的一次性确认标识。
     */
    async function approve(id, revision, confirmationId) {
        const guest = guests.get(id);
        const failure = guest?.pending;
        if (disposed || !failure?.identity || !guest.state.canTrust
            || guest.state.revision !== revision || guest.contents.isDestroyed()
            || typeof confirmationId !== 'string' || guest.confirmationId !== confirmationId
            || Date.now() >= failure.identity.validTo) return false;
        guest.confirmationId = null;
        trusted.add(failure.identity.key);
         // 只重新 GET 失败地址，不重放原表单的 POST 请求体。
        await guest.contents.loadURL(failure.url);
        return true;
    }

    /** 移除全局错误监听和 guest 状态，保留同 session 本次运行已确认的例外。
     * 无入参。
     */
    function dispose() {
        disposed = true;
        app.removeListener('certificate-error', onError);
        guests.clear();
        // 同一持久 session 重建时仍保留本次应用运行的例外，重启后清除。
    }
    return { registerGuest, getState, prepare, approve, dispose };
}
