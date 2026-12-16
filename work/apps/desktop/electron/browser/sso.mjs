import { z } from 'zod';
import { resolveOidcAccessToken } from '../mobilework/oidc.mjs';
import { gatewayOrigin, gatewayPathPrefix } from '../mobilework/endpoints.mjs';
import { SSO_BACKEND_ERROR } from './constants.mjs';

export class InnerBrowserSso {
    executionBoundary = null;
    // 系统 id 的统一校验规则：正整数且不超过 JavaScript 安全整数上限。
    idSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
    // 获取当前登录访问令牌的依赖，每次请求读取，避免持有过期凭据。
    resolveToken;
    // 解析当前单点网关地址的依赖，不在实例中缓存网关地址。
    resolveOrigin;
    // 解析当前环境的网关 API 前缀（UAT /mw2yunxi，PROD /mw2yunxi/api）。
    resolvePrefix;
    // 发送 HTTP 请求的依赖，默认使用 fetch，测试时可注入替身。
    request;
    // 是否启用系统列表查询；默认关闭，关闭时不发起列表后端请求。
    systemListEnabled;

    /** 注入凭据、网关和请求依赖；系统列表默认关闭且不访问后端。
     * 参数对象：resolveToken 读取当前访问令牌；resolveOrigin 解析网关地址；request 发送 HTTP 请求；systemListEnabled 控制是否查询系统列表。
     */
    constructor({
        resolveToken = resolveOidcAccessToken,
        resolveOrigin = gatewayOrigin,
        resolvePrefix = gatewayPathPrefix,
        request = globalThis.fetch,
        systemListEnabled = false,
    } = {}) {
        this.resolveToken = resolveToken;
        this.resolveOrigin = resolveOrigin;
        this.resolvePrefix = resolvePrefix;
        this.request = request;
        this.systemListEnabled = systemListEnabled;
    }

    /** 统一 SSO 失败结果，同时允许 CDP 入口保留参数错误和后端业务错误语义。
     * @param error 本次失败的原始异常或错误说明。
     * @param errorCode 业务失败时返回的稳定错误码。
     */
    failure(error = '单点登录操作失败。', errorCode = 'inner_browser_sso_failed') {
        return {
            ok: false,
            errorCode,
            error,
        };
    }

    /** 携带当前凭据发送单点请求，校验响应并标记可公开的业务错误。
     * @param pathname 相对于单点登录网关的接口路径。
     * @param body 要返回或提交的业务数据，保留当前协议结构。
     */
    async postData(pathname, body) {
        const boundary = this.executionBoundary;
        const identity = boundary?.capture();
        const token = await this.resolveToken();
        boundary?.assertCurrent(identity);
        const origin = this.resolveOrigin();
        const prefix = this.resolvePrefix();
        if (!token || !origin) throw new Error('SSO request unavailable');
        const response = await this.request(new URL(`${prefix}${pathname}`, `${origin}/`), {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(8_000),
            redirect: 'error',
        });
        try { boundary?.assertCurrent(identity); }
        catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
        if (!response.ok) throw new Error('SSO request failed');
        // code 非 200 时保留后端 msg，但使用 cause 标记来源，不引入额外错误类型。
        const result = z.object({
            code: z.number().int(),
            data: z.unknown().optional(),
            msg: z.string().trim().nullable().optional(),
        }).parse(await response.json());
        boundary?.assertCurrent(identity);
        if (result.code !== 200) {
            throw new Error(result.msg || '单点登录操作失败。', { cause: SSO_BACKEND_ERROR });
        }
        return result.data;
    }

    /** 返回隔离的系统列表副本，并用请求代次防止旧响应覆盖新缓存。
     * 参数对象：forceRefresh 指定是否绕过缓存，默认为 false。
     */
    listSystems = (() => {
        // 当前实例的列表缓存，包含隔离副本 systems 和过期时间 expiresAt；null 表示无缓存。
        let cache = null;
        // 已发起的请求代次，只允许最新请求更新缓存，防止乱序响应覆盖。
        let requestVersion = 0;
        // 列表缓存有效期，单位毫秒；强制刷新不受此期限影响。
        const ttlMs = 24 * 60 * 60 * 1000;

        // 缓存由此闭包独占；forceRefresh 为 true 时绕过旧值，但仍防止较早的请求覆盖新缓存。
        return async ({ forceRefresh = false } = {}) => {
            const boundary = this.executionBoundary;
            const identity = boundary?.capture();
            if (cache?.identity !== identity) cache = null;
            if (!this.systemListEnabled) return { ok: true, systems: [] };

            if (!forceRefresh && cache && Date.now() < cache.expiresAt) {
                return { ok: true, systems: structuredClone(cache.systems) };
            }

            cache = null;
            const version = ++requestVersion;

            try {
                const data = await this.postData('/coecenter/mw/sso/url/list', {});
                boundary?.assertCurrent(identity);
                const systems = z.array(z.object({
                    // 单点系统的后端唯一标识。
                    id: this.idSchema,
                    // 可匹配业务地址的 HTTP(S) URL，不允许携带凭据或 ticket 参数。
                    urlPattern: z.string().url().refine((value) => {
                        const url = new URL(value);
                        const hashQueryIndex = url.hash.indexOf('?');
                        const hashParams = new URLSearchParams(url.hash.slice(hashQueryIndex >= 0 ? hashQueryIndex + 1 : 1));
                        return (url.protocol === 'http:' || url.protocol === 'https:')
                            && !url.username && !url.password
                            && [...url.searchParams.keys(), ...hashParams.keys()].every((key) => key.toLowerCase() !== 'ticket');
                    }),
                    // 系统描述允许后端返回 null，不以空字符串改写原值。
                    urlDesc: z.string().nullable(),
                })).parse(data).map(({ id, urlPattern, urlDesc }) => ({ id, url: urlPattern, urlDesc }));

                if (version === requestVersion) {
                    cache = {
                        identity,
                        // 保留独立副本，调用方修改返回列表不会污染后续查询。
                        systems: structuredClone(systems),
                        // 当前缓存的失效时刻，使用 Unix 时间戳毫秒。
                        expiresAt: Date.now() + ttlMs,
                    };
                }
                return { ok: true, systems };
            } catch {
                return this.failure();
            }
        };
    })();

    /** 按同源及最长地址前缀匹配系统，同长而不同系统的配置明确报歧义。
     * @param rawUrl 尚未完成格式与安全校验的目标地址。
     * 参数对象：forceRefresh 指定是否刷新用于匹配地址的系统列表。
     */
    async matchSystemUrl(rawUrl, { forceRefresh = false } = {}) {
        const input = z.string().trim().url().pipe(z.string().refine((value) => {
            const url = new URL(value);
            return (url.protocol === 'http:' || url.protocol === 'https:')
                && !url.username && !url.password;
        })).safeParse(rawUrl);

        if (!input.success) {
            return this.failure('请输入有效的 HTTP 或 HTTPS 地址。',
                'inner_browser_sso_invalid_params');
        }

        const listed = await this.listSystems({ forceRefresh });
        if (!listed.ok) return listed;

        const target = new URL(input.data);
        const matches = listed.systems.map((system) => {
            const configured = new URL(system.url);
            const prefix = configured.href.replace(/\/$/, '');
            const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return {
                system,
                prefix,
                matched: configured.origin === target.origin
                    && new RegExp(`^${escaped}(?:[/?#&]|$)`).test(target.href),
            };
        }).filter((item) => item.matched)
            .sort((a, b) => b.prefix.length - a.prefix.length);

        const first = matches[0];
        if (!first) {
            return this.failure('该地址未匹配到单点登录系统。',
                'inner_browser_sso_system_not_found');
        }
        if (matches.some((item) => item.prefix.length === first.prefix.length
            && item.system.id !== first.system.id)) {
            return this.failure('该地址匹配到多个单点登录配置，无法确定系统。',
                'inner_browser_sso_system_ambiguous');
        }
        return { ok: true, ...first.system };
    }

    /** 校验系统和会话标识，生成地址后仅交给注入的浏览器打开回调。
     * @param rawInput 调用方提交的单点登录请求，包含系统或会话标识。
     * @param openBrowserUrl 校验成功后在指定会话中打开最终地址的回调。
     */
    async openSystem(rawInput, openBrowserUrl) {
        const boundary = this.executionBoundary;
        const identity = boundary?.capture();
        const input = z.object({
            id: this.idSchema,
            sourceSessionId: z.string().trim().min(1),
        }).strict().safeParse(rawInput);
        if (!input.success) return this.failure();
        try {
            const data = await this.postData('/coecenter/mw/sso/url/generate', { id: input.data.id });
            boundary?.assertCurrent(identity);
            const url = z.string().min(1).parse(data);
            const opened = await openBrowserUrl(input.data.sourceSessionId, url);
            return opened
                ? { ok: true, id: input.data.id, opened: true }
                : this.failure();
        } catch {
            return this.failure();
        }
    }

    /** 用业务页面地址生成单点地址，并仅通过注入回调导航，不向调用方返回生成地址。
     * @param rawInput 调用方提交的单点登录请求，包含系统或会话标识。
     * @param navigate 在当前已固定网页中执行实际导航的回调。
     */
    async navigateByUrl(rawInput, navigate) {
        const boundary = this.executionBoundary;
        const identity = boundary?.capture();
        const input = z.object({
            url: z.string().trim().url().refine((value) => {
                const url = new URL(value);
                return (url.protocol === 'http:' || url.protocol === 'https:')
                    && !url.username && !url.password;
            }),
        }).strict().safeParse(rawInput);
        if (!input.success) {
            return this.failure('url must be a valid HTTP or HTTPS address', 'inner_browser_sso_invalid_params');
        }
        try {
            // 后端支持直接按原始业务 URL 匹配单点配置，无需先查询系统列表或暴露配置 ID。
            const data = await this.postData('/coecenter/mw/sso/url/generate', { url: input.data.url });
            boundary?.assertCurrent(identity);
            const url = z.string().url().refine((value) => {
                const parsed = new URL(value);
                return parsed.protocol === 'http:' || parsed.protocol === 'https:';
            }).parse(data);
            // 完整单点地址的生命周期止于主进程回调，成功结果只表达导航已受理。
            await navigate(url);
            return { ok: true, navigated: true };
        }
        catch (error) {
            // 只有后端业务错误可透传；其余异常统一收敛，避免泄露 token、ticket 或网络细节。
            return error instanceof Error && error.cause === SSO_BACKEND_ERROR
                ? this.failure(error.message, 'inner_browser_sso_backend_error')
                : this.failure();
        }
    }
}
