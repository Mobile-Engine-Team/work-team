export type AssetType = "all" | "expert" | "group" | "skill" | "connector";
export type AssetKind = "expert" | "group" | "skill" | "connector";
export type AssetStatus = "all" | "pending" | "on_shelf" | "off_shelf";
export type OwnershipType = "official" | "personal" | "thirdparty" | "team";

export type AssetQuery = {
  keyword?: string;
  assetType?: AssetType;
  assetStatus?: AssetStatus;
  ownershipType?: OwnershipType;
  category?: string;
  terminalType?: string;
  pageNo?: number;
  pageSize?: number;
};

export type AssetRecord = {
  assetId: string;
  /** 资产信息 ID（联系人接口等使用） */
  assetInfoId?: number;
  assetName: string;
  /** 卡片标题下方的类型标签；列表查询过滤用 {@link assetKind}。 */
  assetType: string;
  assetKind?: AssetKind;
  assetStatus?: string;
  category: string;
  ownershipType?: OwnershipType;
  ownershipSource?: string;
  assetRating?: string;
  assetForm?: string;
  ownerName?: string;
  isFeatured?: boolean;
  /** 创建人（详情页联系信息：createUserName/完整 orgName；卡片发布行不展示人名）。 */
  createUserName?: string;
  /** 发布组织名称（卡片只取二级机构；详情页展示完整路径）。 */
  orgName?: string;
  /** 建设类型：headquarters / provincial / external。 */
  constructionType?: string;
  /** 业务类型名称（技能市场卡片底栏左侧）。 */
  businessTypeName?: string;
  /** 使用量。 */
  usageCount?: number;
  /** 下载量。 */
  downloadCount?: number;
  /** 资产来源渠道；`zhongtai_skill_hub` 时卡片底栏右侧展示中台标。 */
  sourceChannel?: string;
  /** 创建时间（综合排序用；缺省可回退 shelfPublishedAt）。 */
  createdTime?: string;
  shelfAuditStatus?: string;
  shelfPublishedAt?: string;
  latestVersion?: string;
  description?: string;
  tags?: string[];
  iconDownloadUrl?: string;
  presetSourceId?: string;
  prompt?: string;
  /** 资产安全认证 DID；空则不展示认证图标。 */
  didContent?: string;
};

export type AssetListResponse = {
  code: number;
  msg: string;
  data: {
    total: number;
    pageNo: number;
    pageSize: number;
    records: AssetRecord[];
  } | null;
};

/** 专家详情扩展字段（接口当前返回对象；示例问法若为 string[] 也可兼容）。 */
export type AssetExpertDetailObject = {
  expertCode?: string;
  downloads?: number;
  installs?: number;
  stars?: number;
  currentVersionId?: string | null;
  promptExamples?: string[];
  quickPrompts?: string[];
};

export type AssetExpertDetail = string[] | AssetExpertDetailObject;

/** 专家团详情「团队成员」条目（兼容旧数组形态）。 */
export type AssetGroupMemberDetail = {
  id?: string;
  name?: string;
  title?: string;
  profession?: string;
  avatarDownloadUrl?: string;
  isPrimary?: boolean;
  badge?: string;
};

/** 专家团详情扩展字段；`members` 为逗号分隔字符串（接口字段「专家团成员」）。 */
export type AssetGroupDetailObject = {
  groupCode?: string;
  tagsJson?: string;
  currentVersionId?: string | null;
  /** 专家团成员，逗号分隔（亦兼容历史数组形态）。 */
  members?: string | AssetGroupMemberDetail[];
};

export type AssetGroupDetail = AssetGroupMemberDetail[] | AssetGroupDetailObject;

export type AssetDetailData = {
  assetId: string;
  assetName?: string;
  assetType?: string;
  assetKind?: AssetKind;
  category?: string;
  description?: string;
  tags?: string[];
  iconDownloadUrl?: string;
  /** 最新版本号（技能详情页「version」字段）。 */
  latestVersion?: string;
  expertDetail?: AssetExpertDetail | null;
  groupDetail?: AssetGroupDetail | null;
  /** 资产安全认证 DID；空则不展示认证图标。 */
  didContent?: string;
  installPackage?: {
    packageName: string;
    packageVersion: string;
    downloadUrl: string;
  } | null;
  /** 联系人信息 */
  createUserName?: string | null;
  orgName?: string | null;
};

export type AssetDetailResponse = {
  code: number;
  msg: string;
  data: AssetDetailData | null;
};

export type AssetInstallPackageResult = {
  assetId: string;
  packageVersion: string;
  filename: string;
  zipBytes: Uint8Array;
};

/** install-package 业务/HTTP 失败（JSON `{ code, msg }` 或非 2xx）。 */
export class AssetPackageDownloadError extends Error {
  readonly code: number;

  constructor(message: string, code: number) {
    super(message);
    this.name = "AssetPackageDownloadError";
    this.code = code;
  }
}

/** 资产平台业务/HTTP 错误，保留 code 供 Message 提示展示「错误码：XXX」。 */
export class AssetApiError extends Error {
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "AssetApiError";
    this.code = code;
  }
}

export function assetApiErrorCode(error: unknown): number | undefined {
  if (error instanceof AssetApiError && typeof error.code === "number") return error.code;
  if (error instanceof AssetPackageDownloadError) return error.code;
  return undefined;
}

/**
 * 资产平台成功码判定：旧资产中心 code=0，云溪 code=200。整体切换云溪后仍兼容旧值，
 * 过渡期两端可用。与主进程 assets-proxy.mjs 的 `isAssetApiSuccessCode` 语义一致。
 */
export function isAssetApiSuccess(code: unknown): boolean {
  return code === 0 || code === 200;
}

/** 用户可见的统一下载失败文案。 */
export const ASSET_PACKAGE_DOWNLOAD_FAILED_MESSAGE = "下载失败，请稍后重试";

export function assetPackageUserFacingMessage(error: unknown): string {
  if (error instanceof AssetPackageDownloadError) return ASSET_PACKAGE_DOWNLOAD_FAILED_MESSAGE;
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return ASSET_PACKAGE_DOWNLOAD_FAILED_MESSAGE;
}

/**
 * 云溪服务在网关上的路径前缀。资产平台已整体切换至云溪：网关在 `/asset/api/v1`
 * 之前加 `/mw2yunxi` 前缀路由转发到云溪。
 *
 * 与主进程 `apps/desktop/electron/mobilework/endpoints.mjs` 的
 * `ASSETS_GATEWAY_PATH_PREFIX` 保持一致（跨包边界无法 import，改动须两处同步）。
 */
const ASSETS_GATEWAY_PATH_PREFIX = "/mw2yunxi";

/** 默认按相对路径走（桌面端所有请求都经主进程代理，由主进程按 env 拼绝对地址）。 */
const DEFAULT_ASSETS_API_BASE = `${ASSETS_GATEWAY_PATH_PREFIX}/asset/api/v1/admin`;

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * 资产平台 API 基址；可通过 `VITE_MOBILEWORK_ASSETS_API_BASE` 覆盖。
 *
 * 默认值刻意是**相对路径**：桌面端 fetch 全部经 `assets:fetch` 走主进程代理
 * （见 assets-proxy.mjs），绝对 origin 只由主进程从 `CMCC_BASE` 派生一次。
 * 渲染层写死 origin 会让 uat 包直接请求生产资产平台。
 */
export function assetsApiBaseUrl(): string {
  const env = import.meta.env.VITE_MOBILEWORK_ASSETS_API_BASE;
  if (typeof env === "string" && env.trim()) return trimSlash(env.trim());
  return DEFAULT_ASSETS_API_BASE;
}

/**
 * 资产目录列表查询参数。
 *
 * staleTime: 0 + refetchOnMount: "always"：每次挂载都后台静默刷新，保证新鲜度；
 * gcTime: 5min：切 Tab / 离开页面后短暂保留缓存，再次进入先用缓存数据即时渲染
 * （loading 判定为「无 data」才整页加载，见 use-asset-infinite-list），0 等待。
 */
export const assetListQueryOptions = {
  staleTime: 0,
  gcTime: 5 * 60_000,
  refetchOnMount: "always" as const,
};

/** 资产目录单页条数上限（与接口约定一致）。 */
export const ASSET_LIST_PAGE_SIZE = 50;

/** 根据上一页响应计算下一页 pageNo；无更多时返回 undefined。 */
export function nextAssetPageNo(lastPage: AssetListResponse): number | undefined {
  const data = lastPage.data;
  if (!data) return undefined;
  const pageNo = data.pageNo ?? 1;
  const pageSize = data.pageSize ?? ASSET_LIST_PAGE_SIZE;
  const total = data.total ?? 0;
  const records = data.records ?? [];
  if (records.length === 0) return undefined;
  if (pageNo * pageSize >= total) return undefined;
  return pageNo + 1;
}

function assetsApiEnvToken(): string {
  const env = import.meta.env.VITE_MOBILEWORK_ASSETS_API_TOKEN;
  return typeof env === "string" ? env.trim() : "";
}

function buildAssetUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  // 网关绝对路径（如 /asset/api/v1/platform/assets，或已带 /mw2yunxi 前缀的
  // rbacmgr 接口如 /mw2yunxi/rbacmgr/api/web/domain/info），按 origin 拼接，不挂 admin 基址。
  if (normalized.startsWith("/asset/") || normalized.startsWith(`${ASSETS_GATEWAY_PATH_PREFIX}/`)) {
    // 切云溪后在 /asset 前补 /mw2yunxi 前缀（已带则不再加）。
    const prefixed = normalized.startsWith(ASSETS_GATEWAY_PATH_PREFIX)
      ? normalized
      : `${ASSETS_GATEWAY_PATH_PREFIX}${normalized}`;
    // 基址是相对路径时（默认）拿不到 origin，直接返回同源相对地址：web 模式靠
    // vite dev proxy 转发，桌面端根本走不到这里（已被主进程代理接管）。
    // 以前这里兜底到写死的生产 origin —— 而默认基址恰恰是相对路径，等于每次都
    // 走兜底，把 web 模式的资产请求全打到了生产。
    try {
      return `${new URL(assetsApiBaseUrl()).origin}${prefixed}`;
    } catch {
      return prefixed;
    }
  }
  return `${assetsApiBaseUrl()}${normalized}`;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function coerceProxyBodyBytes(body: Uint8Array | number[] | ArrayBuffer): Uint8Array {
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return Uint8Array.from(body);
}

function headersRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * 主进程响应缓存 hint（仅桌面端生效；Web 兜底直连时忽略）。
 * scope 区分缓存目录；key 通常为 assetId；version 缺失时按主进程默认 TTL（24h）过期。
 */
export type AssetFetchCacheHint = {
  scope: string;
  key: string;
  version?: string;
  ttlMs?: number;
  /** 缓存 JSON 响应（默认跳过 JSON，避免把业务错误体当 zip 缓存）。 */
  json?: boolean;
};

/** 下载字节进度回调：loaded 累计字节数，total 为 Content-Length（未知时 null）。 */
export type AssetDownloadBytesCallback = (loaded: number, total: number | null) => void;

/** Web 兜底直连时的字节进度包装：边读边报，桌面端走主进程进度事件（见 assetsFetch）。 */
function withByteProgress(response: Response, onBytes: AssetDownloadBytesCallback): Response {
  const totalHeader = Number(response.headers.get("content-length"));
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;
  if (!response.body) {
    onBytes(0, total);
    return response;
  }
  let loaded = 0;
  const reader = response.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      loaded += value.byteLength;
      onBytes(loaded, total);
      controller.enqueue(value);
    },
    cancel(reason) {
      void reader.cancel(reason);
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Uint8Array → base64：分块 `String.fromCharCode`（每块 32K），避免大文件
 * （如 20MB 安全扫描报告）逐字节字符串拼接的性能退化。
 */
function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
}

/**
 * 资产请求统一入口：
 * - 桌面端：主进程 `assets:fetch` 代理（OIDC token 不出 Renderer）
 * - Web/无 bridge：仅允许 env 服务账号 token（联调兜底）
 */
export async function assetsFetch(
  path: string,
  init?: RequestInit,
  cache?: AssetFetchCacheHint,
  onBytes?: AssetDownloadBytesCallback,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  const hasBody = init?.body != null && !(init.body instanceof FormData);
  if (!headers.has("Content-Type") && hasBody) {
    headers.set("Content-Type", "application/json");
  }

  const method = (init?.method || "GET").toUpperCase();
  let bodyBase64: string | undefined;
  /**
   * multipart 的 Content-Type（含 boundary）。只在桌面代理路径显式带上：那里 body
   * 由本函数序列化成字节，boundary 必须与之一致；Web 直连路径不能设，否则会覆盖
   * fetch 自己为同一 FormData 生成的 boundary，后端解不出分段。
   */
  let multipartContentType: string | undefined;
  if (init?.body instanceof FormData && method !== "GET" && method !== "HEAD") {
    // multipart 上传：由 Response 序列化 FormData（生成 boundary），并把带 boundary 的
    // Content-Type 一并透传给主进程代理——手动拼 boundary 会与序列化结果不一致。
    const serialized = new Response(init.body);
    bodyBase64 = bytesToBase64(new Uint8Array(await serialized.arrayBuffer()));
    const contentType = serialized.headers.get("Content-Type");
    if (contentType && !headers.has("Content-Type")) headers.set("Content-Type", contentType);
  } else if (init?.body != null && method !== "GET" && method !== "HEAD") {
    if (typeof init.body === "string") {
      bodyBase64 = btoa(unescape(encodeURIComponent(init.body)));
    } else if (init.body instanceof Uint8Array) {
      bodyBase64 = bytesToBase64(init.body);
    } else if (init.body instanceof ArrayBuffer) {
      bodyBase64 = bytesToBase64(new Uint8Array(init.body));
    } else if (init.body instanceof FormData) {
      // multipart：用 Response 让浏览器原生序列化，boundary 由它生成。
      const serialized = new Response(init.body);
      multipartContentType = serialized.headers.get("Content-Type") ?? undefined;
      const bytes = new Uint8Array(await serialized.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
      bodyBase64 = btoa(binary);
    }  else {
      throw new Error("资产请求暂不支持该 body 类型");
    }
  }

  const hasDesktopBridge =
    typeof window !== "undefined"
    && typeof (window as unknown as { __MOBILEWORK__?: { invoke?: unknown } }).__MOBILEWORK__?.invoke === "function";

  if (hasDesktopBridge) {
    const { assetsProxyFetch, subscribeAssetsDownloadProgress } = await import("../auth/mobilework-client");
    // 带进度回调时生成 downloadId，主进程流式下载期间经事件回推字节进度；
    // 缓存命中时无事件（秒回，卡片进度不闪现）。
    const downloadId = onBytes ? `assets-fetch-${Date.now()}-${Math.random().toString(36).slice(2)}` : undefined;
    const unsubscribe = onBytes && downloadId
      ? subscribeAssetsDownloadProgress((progress) => {
          if (progress.downloadId === downloadId) onBytes(progress.loaded, progress.total);
        })
      : null;
    try {
      if (multipartContentType) headers.set("Content-Type", multipartContentType);
      const proxied = await assetsProxyFetch({
        path,
        method,
        headers: headersRecord(headers),
        ...(bodyBase64 ? { bodyBase64 } : {}),
        ...(cache ? { cache } : {}),
        ...(downloadId ? { downloadId } : {}),
      });
      const bytes = proxied.bodyBytes != null
        ? coerceProxyBodyBytes(proxied.bodyBytes)
        : decodeBase64ToBytes(proxied.bodyBase64 ?? "");
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Response(copy.buffer as ArrayBuffer, {
        status: proxied.status,
        statusText: proxied.statusText,
        headers: proxied.headers,
      });
    } finally {
      unsubscribe?.();
    }
  }

  const token = assetsApiEnvToken();
  if (!token) {
    throw new Error("资产库请求需在桌面端登录后使用（OIDC 凭证仅主进程可用）");
  }
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(buildAssetUrl(path), { ...init, headers });
  return onBytes ? withByteProgress(response, onBytes) : response;
}

/** `<img>` 无法带 Authorization；经主进程代理拉取后转 blob URL。 */
/**
 * 图标/封面图主进程缓存 scope（与 desktop assets-proxy.mjs 的 ASSET_IMAGE_CACHE_SCOPE 一致，
 * 该 scope 内存/磁盘容量单独放宽）。图标/封面 URL 不含版本号，主进程按默认 24h TTL 过期。
 */
export const ASSET_IMAGE_CACHE_SCOPE = "asset-images";

export async function fetchAuthorizedAssetObjectUrl(url: string): Promise<string> {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("资源地址为空");

  // 优先抽成 admin 相对 path，走 assets:fetch；否则把完整 URL/同源 path 交给代理解析。
  let path = trimmed;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const absolute = new URL(trimmed);
      path = `${absolute.pathname}${absolute.search}`;
    }
    const adminMarker = "/asset/api/v1/admin";
    const markerIndex = path.indexOf(adminMarker);
    if (markerIndex >= 0) {
      path = path.slice(markerIndex + adminMarker.length) || "/";
    }
  } catch {
    // keep trimmed
  }

  // 专家/专家团/技能/工具图标：主进程按 URL 做内存+磁盘两级缓存，
  // 列表滚动、切换 Tab、重启 App 后均免重复回源（Web 兜底直连时忽略 hint）。
  const response = await assetsFetch(path, {
    headers: { Accept: "image/*, application/octet-stream, */*" },
  }, {
    scope: ASSET_IMAGE_CACHE_SCOPE,
    key: path,
  });
  if (!response.ok) throw formatHttpError("资源加载失败", response);
  const blob = await response.blob();
  if (!blob.size) throw new Error("资源为空");
  return URL.createObjectURL(blob);
}

/** 是否需要带资产平台鉴权才能加载（资产下载地址）。 */
export function needsAuthorizedAssetFetch(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/\/asset\//i.test(trimmed)) return true;
  try {
    const base = assetsApiBaseUrl();
    if (base.startsWith("http") && trimmed.startsWith(base)) return true;
  } catch {
    // ignore
  }
  return false;
}

/**
 * 经主进程资产代理拉取需鉴权的文件字节（结果文件 / 安装包等同路径约定）。
 * 不走图片缓存 scope，避免把大文档打进封面/icon 缓存。
 */
export async function fetchAuthorizedAssetBytes(
  url: string,
  onBytes?: AssetDownloadBytesCallback,
): Promise<ArrayBuffer> {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("资源地址为空");

  let path = trimmed;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const absolute = new URL(trimmed);
      path = `${absolute.pathname}${absolute.search}`;
    }
    const adminMarker = "/asset/api/v1/admin";
    const markerIndex = path.indexOf(adminMarker);
    if (markerIndex >= 0) {
      path = path.slice(markerIndex + adminMarker.length) || "/";
    }
  } catch {
    // keep trimmed
  }

  const response = await assetsFetch(
    path,
    { headers: { Accept: "application/octet-stream, */*" } },
    undefined,
    onBytes,
  );
  if (!response.ok) throw formatHttpError("资源加载失败", response);
  return response.arrayBuffer();
}

/** 将接口返回的相对下载地址补全为可 fetch 的 URL（Dev 相对基址走 Vite 代理）。 */
export function resolveAssetDownloadUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  const base = assetsApiBaseUrl();

  if (/^https?:\/\//i.test(trimmed)) {
    // Dev：相对基址时，把指向网关的绝对下载地址改写为同源路径（走 Vite 代理）。
    if (base.startsWith("/")) {
      try {
        const absolute = new URL(trimmed);
        if (
          absolute.pathname.startsWith(`${ASSETS_GATEWAY_PATH_PREFIX}/asset`)
          || absolute.pathname.startsWith("/asset")
          || absolute.pathname.startsWith("/mobilework-server")
        ) {
          return `${absolute.pathname}${absolute.search}`;
        }
      } catch {
        // fall through
      }
    }
    return trimmed;
  }

  // 接口常返回已带网关前缀的绝对路径（如 /asset/api/...），勿再拼 base，否则会变成 /asset/asset/...
  if (trimmed.startsWith("/")) {
    if (base.startsWith("/")) return trimmed;
    try {
      return `${new URL(base).origin}${trimmed}`;
    } catch {
      return trimmed;
    }
  }

  return `${base}/${trimmed.replace(/^\/+/, "")}`;
}

/**
 * 图标下载地址统一走 admin 侧接口：列表/详情下发的 iconDownloadUrl 指向
 * /asset/api/v1/platform/assets/{id}/icon，但网关只在 admin 侧实现了图标下载，
 * platform 侧请求 404 会导致卡片静默降级为内置图标。
 */
export function resolveAssetIconDownloadUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  const rewritten = trimmed.replace(
    /^((?:https?:\/\/[^/]+)?(?:\/mw2yunxi)?\/asset\/api\/v1\/)platform(\/assets\/[^/?]+\/icon\b)/i,
    "$1admin$2",
  );
  return resolveAssetDownloadUrl(rewritten);
}

function normalizeAssetKind(record: AssetRecord): AssetKind | undefined {
  if (record.assetKind) return record.assetKind;
  const type = record.assetType.trim().toLowerCase();
  if (type === "expert") return "expert";
  if (type === "group") return "group";
  if (type === "skill") return "skill";
  if (type === "connector") return "connector";
  return undefined;
}

function normalizeAssetRecord(record: AssetRecord): AssetRecord {
  const assetKind = normalizeAssetKind(record);
  const iconDownloadUrl = record.iconDownloadUrl ? resolveAssetIconDownloadUrl(record.iconDownloadUrl) : undefined;
  return {
    ...record,
    assetKind,
    ...(iconDownloadUrl ? { iconDownloadUrl } : {}),
  };
}

function normalizeListResponse(payload: AssetListResponse): AssetListResponse {
  if (!payload.data?.records) return payload;
  return {
    ...payload,
    data: {
      ...payload.data,
      records: payload.data.records.map(normalizeAssetRecord),
    },
  };
}

function normalizeDetailResponse(payload: AssetDetailResponse): AssetDetailResponse {
  if (!payload.data) return payload;
  const data = payload.data;
  const iconDownloadUrl = data.iconDownloadUrl ? resolveAssetIconDownloadUrl(data.iconDownloadUrl) : undefined;
  const installPackage = data.installPackage?.downloadUrl
    ? {
        ...data.installPackage,
        downloadUrl: resolveAssetDownloadUrl(data.installPackage.downloadUrl),
      }
    : (data.installPackage ?? null);
  return {
    ...payload,
    data: {
      ...data,
      ...(iconDownloadUrl ? { iconDownloadUrl } : {}),
      installPackage,
    },
  };
}

function buildAssetQuery(query: AssetQuery): string {
  const params = new URLSearchParams();
  if (query.keyword) params.set("keyword", query.keyword);
  if (query.assetType) params.set("assetType", query.assetType);
  if (query.assetStatus) params.set("assetStatus", query.assetStatus);
  if (query.ownershipType) params.set("ownershipType", query.ownershipType);
  if (query.category) params.set("category", query.category);
  if (query.terminalType) params.set("terminalType", query.terminalType);
  params.set("pageNo", String(Math.max(1, query.pageNo ?? 1)));
  params.set("pageSize", String(Math.max(1, query.pageSize ?? 10)));
  params.set("orderKey", "featuredDesc");
  return params.toString();
}

async function readJsonResponse<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new Error(`接口响应解析失败（HTTP ${response.status}）`);
  }
}

function formatHttpError(label: string, response: Response, msg?: string): AssetApiError {
  const message = msg?.trim() || `${label}（HTTP ${response.status}）`;
  return new AssetApiError(message, response.status);
}

/** GET /asset/api/v1/platform/assets（端侧目录；安装包等仍走 admin） */
export async function listAssets(query: AssetQuery): Promise<AssetListResponse> {
  // TODO(2026-09-22): 技能商城列表加载耗时实测埋点（[assets-perf]），实测完成后移除。
  const startedAt = performance.now();
  const qs = buildAssetQuery(query);
  let response: Response;
  try {
    response = await assetsFetch(`/asset/api/v1/platform/assets?${qs}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`资产列表加载失败：${message}`);
  }

  const payload = await readJsonResponse<AssetListResponse>(response);
  if (!response.ok) throw formatHttpError("资产列表加载失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.msg || "资产列表加载失败", payload.code);
  }
  console.log(`[assets-perf] renderer listAssets pageNo=${query.pageNo ?? "?"} in ${Math.round(performance.now() - startedAt)}ms`);
  return normalizeListResponse(payload);
}

/** GET /asset/api/v1/platform/assets/{assetId}/detail（端侧详情；安装包等仍走 admin） */
export async function getAssetDetail(
  assetId: string,
  options?: { version?: string },
): Promise<AssetDetailResponse> {
  let response: Response;
  const version = options?.version?.trim();
  // 工具连接等重复拉取场景：带版本号时主进程按 assetId@version 缓存详情 JSON；
  // 无版本号不缓存，避免详情展示长期陈旧。
  const cache: AssetFetchCacheHint | undefined = version
    ? { scope: "asset-details", key: assetId, version, json: true }
    : undefined;
  try {
    response = await assetsFetch(
      `/asset/api/v1/platform/assets/${encodeURIComponent(assetId)}/detail`,
      undefined,
      cache,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`资产详情加载失败：${message}`);
  }

  const payload = await readJsonResponse<AssetDetailResponse>(response);
  if (!response.ok) throw formatHttpError("资产详情加载失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code) || !payload.data) {
    throw new AssetApiError(payload.msg || "资产详情加载失败", payload.code);
  }
  return normalizeDetailResponse(payload);
}

/** 联系人信息响应数据（与 /asset/api/v1/client/contact 接口对齐） */
export type AssetContactData = {
  /** 用户 ID */
  userId?: number;
  /** 联系人姓名 */
  name?: string;
  /** 所属部门 */
  orgName?: string;
  /** 联系电话 */
  phone?: string;
  /** 联系邮箱 */
  email?: string;
};

/** 联系人信息接口响应 */
export type AssetContactResponse = {
  code: number;
  msg: string;
  data: AssetContactData | null;
};

/** GET /asset/api/v1/client/contact（获取资产联系人信息） */
export async function getAssetContact(
  assetInfoId: number,
): Promise<AssetContactData | null> {
  if (!assetInfoId) return null;

  let response: Response;
  try {
    const params = new URLSearchParams({ assetInfoId: String(assetInfoId) });
    response = await assetsFetch(`/asset/api/v1/client/contact?${params.toString()}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "网络请求失败";
    // console.warn(`[assets-api] 联系人信息加载失败：${message}`);
    return null;
  }

  const payload = await readJsonResponse<AssetContactResponse>(response);
  if (!response.ok || !isAssetApiSuccess(payload.code)) {
    // console.warn(`[assets-api] 联系人信息加载失败：${payload.msg || response.statusText}`);
    return null;
  }
  return payload.data;
}

/** 上架资源上传响应信封（与资产接口同一套 `{ code, msg, data }`）。 */
export type AssetResourceUploadResponse<T = unknown> = {
  code: number;
  msg: string;
  data: T | null;
};

/**
 * 上架资产中心的资源上传（如安全扫描报告）。
 * POST /asset/api/v1/out/manager/resources，multipart/form-data。
 *
 * 后端 HTTP 恒返回 200，真实结果在 `code` 里：`code === 200` 成功，其余抛
 * {@link AssetApiError}（透出后端 `msg`）。
 */
export async function uploadAssetResource<T = unknown>(
  file: File,
  field = "file",
): Promise<T | null> {
  const form = new FormData();
  form.append(field.trim() || "file", file, file.name);

  let response: Response;
  try {
    response = await assetsFetch("/asset/api/v1/out/manager/resources", {
      method: "POST",
      body: form,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`文件上传失败：${message}`);
  }

  const payload = await readJsonResponse<AssetResourceUploadResponse<T>>(response);
  if (!response.ok) throw formatHttpError("文件上传失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.msg || "文件上传失败", payload.code);
  }
  return payload.data;
}

/**
 * install-package 下载/安装使用的版本号：取详情接口 installPackage.packageVersion
 * （后端存储版本，install-package 的 version 参数按它精确匹配；列表 latestVersion
 * 的大小写格式可能与存储版本不一致，直接回传会下载失败）。详情拉取失败或无该字段
 * 时返回 ""，调用方按「无版本」处理（拉最新包）。
 */
export async function resolveAssetInstallPackageVersion(assetId: string): Promise<string> {
  const id = assetId.trim();
  if (!id) return "";
  try {
    const detail = await getAssetDetail(id);
    return detail.data?.installPackage?.packageVersion?.trim() ?? "";
  } catch {
    return "";
  }
}

/** GET /asset/api/v1/admin/assets/{assetId}/install-package（桌面端按 assetId@version 走主进程两级缓存） */
export async function downloadAssetInstallPackage(
  assetId: string,
  options?: { version?: string; packageType?: string; onBytes?: AssetDownloadBytesCallback },
): Promise<AssetInstallPackageResult> {
  const params = new URLSearchParams();
  if (options?.version) params.set("version", options.version);
  if (options?.packageType) params.set("packageType", options.packageType);
  const qs = params.toString();
  const path = `/assets/${encodeURIComponent(assetId)}/install-package${qs ? `?${qs}` : ""}`;

  let response: Response;
  const version = options?.version?.trim();
  try {
    response = await assetsFetch(
      path,
      { headers: { Accept: "application/zip, application/octet-stream, */*" } },
      {
        scope: "install-packages",
        key: options?.packageType ? `${assetId}:${options.packageType}` : assetId,
        ...(version ? { version } : {}),
      },
      options?.onBytes,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`安装包下载失败：${message}`);
  }

  return readZipInstallPackageResponse(response, assetId, options?.version);
}

/** 连接器安装包（JSON 形态）里客户端会用到的字段；其余字段不解析。 */
export type ConnectorPackageSecret = {
  key?: string;
  label?: string;
  default?: string;
};

export type ConnectorPackageServer = {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  /** 包体声明的传输方式；缺省时由渲染层按 URL 判定。 */
  transport?: string;
  /** 超时（毫秒）；包体直接给出引擎侧单位。 */
  timeout?: number;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  environment?: Record<string, string>;
};

export type ConnectorInstallPackage = {
  secrets?: ConnectorPackageSecret[];
  server?: ConnectorPackageServer;
};

/**
 * GET /asset/api/v1/admin/assets/{assetId}/install-package —— 连接器包体（JSON）。
 *
 * 连接器的 MCP 定义与密钥声明以包体为唯一来源；详情接口只提供版本号。
 * 非 JSON 响应（网关兜底页、zip 形态包）一律按失败处理。
 */
export async function downloadConnectorInstallPackage(
  assetId: string,
  options?: { version?: string },
): Promise<ConnectorInstallPackage> {
  const params = new URLSearchParams();
  if (options?.version) params.set("version", options.version);
  const qs = params.toString();
  const path = `/assets/${encodeURIComponent(assetId)}/install-package${qs ? `?${qs}` : ""}`;
  const version = options?.version?.trim();

  let response: Response;
  try {
    response = await assetsFetch(
      path,
      { headers: { Accept: "application/json" } },
      // json: true —— 主进程默认不缓存 JSON 响应，连接器包体需要按版本缓存。
      { scope: "install-packages", key: assetId, json: true, ...(version ? { version } : {}) },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`安装包下载失败：${message}`);
  }

  if (!response.ok) {
    const payload = await readJsonResponse<{ code?: number; msg?: string }>(response).catch(() => null);
    const code = typeof payload?.code === "number" ? payload.code : response.status;
    throw new AssetPackageDownloadError(payload?.msg?.trim() || "安装包下载失败", code);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) throw new Error("安装包格式不正确");

  const payload = await readJsonResponse<ConnectorInstallPackage & { code?: number; msg?: string }>(response)
    .catch(() => null);
  if (!payload) throw new Error("安装包格式不正确");
  // 业务失败也可能是 200 + JSON `{ code, msg }`。
  if (typeof payload.code === "number" && !isAssetApiSuccess(payload.code)) {
    throw new AssetPackageDownloadError(payload.msg?.trim() || "安装包读取失败", payload.code);
  }
  return payload;
}

async function readZipInstallPackageResponse(
  response: Response,
  assetId: string,
  version?: string,
): Promise<AssetInstallPackageResult> {
  const contentType = response.headers.get("content-type") ?? "";
  const looksLikeJson = contentType.includes("application/json");
  if (!response.ok || looksLikeJson) {
    // 业务失败时常返回 JSON { code, msg }；优先展示接口 msg，避免落到 zip 解析报错。
    const payload = await readJsonResponse<{ code?: number; msg?: string }>(response).catch(() => null);
    const code = typeof payload?.code === "number" ? payload.code : response.status;
    const msg = payload?.msg?.trim();
    if (msg || !response.ok || (typeof payload?.code === "number" && !isAssetApiSuccess(payload.code))) {
      throw new AssetPackageDownloadError(msg || "安装包下载失败", code);
    }
  }

  const zipBytes = new Uint8Array(await response.arrayBuffer());
  if (zipBytes.byteLength < 4 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
    throw new Error("安装包响应不是有效的 zip 文件");
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const filenameMatch = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
  const filename = filenameMatch
    ? decodeURIComponent(filenameMatch[1].replace(/"/g, ""))
    : `${assetId.toLowerCase()}.zip`;
  const packageVersion = version ?? "1.0.0";
  return { assetId, packageVersion, filename, zipBytes };
}

/**
 * 领域字典节点（树形结构，递归）。
 * 与资产接口的 `msg` / `name` 字段命名不同，领域接口用 `message` / `domainName`。
 */
export type Domain = {
  /** 领域 ID。 */
  id?: number;
  /** 上级领域 ID；根节点为 `0`。 */
  parentId?: number;
  /** 领域名称（展示用）。 */
  domainName?: string;
  /** 是否为用户关注领域；true 为是，其他为否。 */
  choice?: boolean;
  /** 子领域节点（递归同构）。 */
  children?: Domain[];
};

export type DomainListResponse = {
  code: number;
  message: string;
  data: Domain[] | null;
};

/**
 * 获取领域字典列表（树形）。
 * GET /web/domain/info
 *
 * 错误处理与 {@link listAssets} 对齐：网络异常抛包装后的 Error，HTTP 非 2xx 抛
 * {@link AssetApiError}，业务 `code` 非成功码（`0` / `200`）也抛 {@link AssetApiError},
 * 调用方取 `message` 直接展示给用户。
 *
 * 注：本接口响应字段为 `message`（非资产接口的 `msg`），调用方注意区分。
 */
export async function listDomains(): Promise<DomainListResponse> {
  const requestPath = "/mw2yunxi/rbacmgr/api/web/domain/info";
  let response: Response;
  try {
    response = await assetsFetch(requestPath);
  } catch (error) {
    // console.error("[listDomains] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`领域列表加载失败：${message}`);
  }

  const payload = await readJsonResponse<DomainListResponse>(response);
  // console.log("[listDomains] payload=========", payload);
  if (!response.ok) throw formatHttpError("领域列表加载失败", response, payload.message);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.message || "领域列表加载失败", payload.code);
  }
  return payload;
}

/**
 * 建设主体条目。接口字段为 `key`（业务编码：headquarters/provincial/external）与
 * `label`（展示名：总部统建/省专公司/外部生态），对应 `expert-onshelf-dialog` 的建设主体下拉。
 */
export type ConstructionType = {
  key?: string;
  label?: string;
};

/**
 * 建设主体列表响应信封。
 * 与 {@link AssetResourceUploadResponse} 同属 `/asset/api/v1/out/manager/` 路径族,
 * 故使用 `{ code, msg, data }`(`msg` 非 `message`,注意与 {@link DomainListResponse} 区分)。
 */
export type ConstructionTypeListResponse = {
  code: number;
  msg: string;
  data: ConstructionType[] | null;
};

/**
 * 获取建设主体列表。
 * GET /asset/api/v1/out/manager/constructionTypes
 *
 * 错误处理与 {@link listAssets} / {@link listDomains} 一致：网络异常抛包装后的 Error,
 * HTTP 非 2xx / 业务 `code` 非成功码(0/200)均抛 {@link AssetApiError},调用方取 `msg`
 * 直接展示给用户。
 */
export async function listConstructionTypes(): Promise<ConstructionTypeListResponse> {
  let response: Response;
  try {
    response = await assetsFetch("/asset/api/v1/out/manager/constructionTypes");
  } catch (error) {
    // console.error("[listConstructionTypes] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`建设主体列表加载失败：${message}`);
  }

  const payload = await readJsonResponse<ConstructionTypeListResponse>(response);
  // console.log("[listConstructionTypes] payload=========", payload);
  if (!response.ok) throw formatHttpError("建设主体列表加载失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.msg || "建设主体列表加载失败", payload.code);
  }
  return payload;
}

/**
 * 上架资产中心请求体（POST /asset/api/v1/out/manager/register）。
 * 字段值与上架设置提交表单对齐：assetType 为 `expert`（我的专家）或 `group`（我的专家团），
 * sourceChannel 固定 `client_publish`，supportTerminalTypes 固定 `MobileCoder,MobileWork`；未描述的字段传 null。
 */
export type ExpertAssetRegisterParams = {
  assetId: string | null;
  assetType: "expert" | "group";
  assetName: string | null;
  sourceChannel: "client_publish";
  summary: string | null;
  supportTerminalTypes: "MobileCoder,MobileWork";
  /** 可推广范围：全网发布=1，指定范围=2。 */
  pubScope: number;
  /** 建设主体选中数据的 key。 */
  constructionType: string | null;
  /** 所属领域选中数据的 id。 */
  businessTypeId: number | null;
  /** 所属领域选中数据的名称。 */
  businessTypeName: string | null;
  /** 使用组织选中的数据：{ orgPath, orgName }。 */
  assignOrgParamList: { orgPath: string; orgName: string }[];
  /** 使用人员选中的数据：{ userId, userName }。 */
  assignUserParamList: { userId: string; userName: string }[];
  /** 所属岗位选中的数据：{ postIdPath, postNamePath }，路径以 `/` 拼接。 */
  postList: { postIdPath: string; postNamePath: string }[] | null;
  iconPath: string | null;
  filePath: string | null;
  securityReportPath: string | null;
  versionNum: string | null;
  /** 卡片标签（以 `,` 拼接的字符串）；卡片无标签时省略该字段。 */
  tags?: string;
  /** 扩展字段（JSON 对象字符串，如专家团 `{"members":"笔澜 · 文案创作专家；…"}`）；
   *  仅团队上架必传，其余置 null。 */
  extra: string | null;
};

/**
 * 上架资产中心（POST /asset/api/v1/out/manager/register）。
 * 同 {@link listConstructionTypes} 路径族,响应信封为 `{ code, msg, data }`(`msg` 非 `message`)。
 *
 * 错误处理与 {@link uploadAssetResource} 一致：网络异常抛包装后的 Error, HTTP 非 2xx /
 * 业务 `code` 非成功码(0/200)均抛 {@link AssetApiError},调用方取 `msg` 直接展示给用户。
 */
/**
 * 注册上架申请（POST /asset/api/v1/out/manager/register）。
 * 返回完整响应信封 `{ code, msg, data }`：`msg` 供调用方在成功提示上优先展示接口返回信息。
 */
export async function registerAsset<T = unknown>(params: ExpertAssetRegisterParams): Promise<{
  code: number;
  msg: string;
  data: T;
}> {
  let response: Response;
  try {
    response = await assetsFetch("/asset/api/v1/out/manager/register", {
      method: "POST",
      body: JSON.stringify(params),
    });
  } catch (error) {
    // console.error("[registerAsset] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`资产上架提交失败：${message}`);
  }

  const payload = await readJsonResponse<{ code: number; msg: string; data: T }>(response);
  // console.log("[registerAsset] params=========", params);
  // console.log("[registerAsset] payload=========", payload);
  if (!response.ok) throw formatHttpError("资产上架提交失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.msg || "资产上架提交失败", payload.code);
  }
  return payload;
}

/**
 * 生成资产 ID（GET /asset/api/v1/out/manager/createAssetId）。
 * 入参带 assetType（expert=我的专家 / group=我的专家团）与 sourceChannel ('client_publish')。
 * 与 {@link listConstructionTypes} 同路径族,响应信封为 `{ code, msg, data }`(`msg` 非 `message`),
 * `data` 为生成的资产 ID 字符串。错误处理同 {@link uploadAssetResource}。
 */
export async function createAssetId(
  params: { assetType: "expert" | "group"; sourceChannel: "client_publish" },
): Promise<string | null> {
  const query = new URLSearchParams();
  query.set("assetType", params.assetType);
  query.set("sourceChannel", params.sourceChannel);
  let response: Response;
  try {
    response = await assetsFetch(`/asset/api/v1/out/manager/createAssetId?${query.toString()}`);
  } catch (error) {
    // console.error("[createAssetId] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`资产 ID 生成失败：${message}`);
  }

  const payload = await readJsonResponse<{ code: number; msg: string; data: string | null }>(response);
  // console.log("[createAssetId] payload=========", payload);
  if (!response.ok) throw formatHttpError("资产 ID 生成失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.msg || "资产 ID 生成失败", payload.code);
  }
  return payload.data;
}

/**
 * 岗位条目（树形结构，递归），字段与 {@link Domain} 同构：
 * `id` 岗位 ID、`parentId` 上级岗位 ID（根节点为 `0`）、`postName` 岗位名称、`children` 子岗位。
 */
export type Position = {
  id?: string | number;
  parentId?: string | number;
  postName?: string;
  children?: Position[];
};

/** 岗位列表响应信封，同 {@link ConstructionTypeListResponse}（`{ code, msg, data }`）。 */
export type PositionListResponse = {
  code: number;
  msg: string;
  data: Position[] | null;
};

/**
 * 获取岗位列表。
 * GET /asset/api/v1/out/manager/queryPositions
 *
 * 错误处理与 {@link listAssets} / {@link listConstructionTypes} 一致：网络异常抛包装后的 Error,
 * HTTP 非 2xx / 业务 `code` 非成功码(0/200)均抛 {@link AssetApiError},调用方取 `msg`
 * 直接展示给用户。
 */
export async function queryPositions(): Promise<PositionListResponse> {
  let response: Response;
  try {
    response = await assetsFetch("/asset/api/v1/out/manager/queryPositions");
  } catch (error) {
    // console.error("[queryPositions] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`岗位列表加载失败：${message}`);
  }

  const payload = await readJsonResponse<PositionListResponse>(response);
  // console.log("[queryPositions] payload=========", payload);
  if (!response.ok) throw formatHttpError("岗位列表加载失败", response, payload.msg);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.msg || "岗位列表加载失败", payload.code);
  }
  return payload;
}

/**
 * 上级组织（ORG 树 VO）条目（树形，递归）。
 * /web/org/vo 返回的 `data` 为数组：parentId 缺省（一级组织）时是平铺的组织列表；
 * 请求具体组织 parentId 时可能为「{ id: parentId, children: [...] }」的包裹形态或其子组织列表。
 */
export type SuperiorOrg = {
  id?: string | number;
  parentId?: string | number | null;
  orgType?: number;
  orgName?: string;
  orgPath?: string | null;
  orgPathName?: string | null;
  children?: SuperiorOrg[];
};

/**
 * 上级组织响应信封。
 * 与 {@link DomainListResponse} 一样属 `/mw2yunxi/rbacmgr/api/web/` 家族,
 * 故使用 `{ code, message, data }`（`message` 非 `msg`,注意与 {@link PositionListResponse} 区分）。
 */
export type SuperiorOrgListResponse = {
  code: number;
  message: string;
  data: SuperiorOrg[];
};

/**
 * 获取组织列表（ORG 树 VO，GET /mw2yunxi/rbacmgr/api/web/org/vo）。
 * 参数均非必填：`parentId` 缺省（即一级组织）返回第一级组织；`parentId={orgId}` 返回某组织子级（树懒加载）。
 *
 * 错误处理与 {@link listDomains} 一致：网络异常抛包装后的 Error, HTTP 非 2xx /
 * 业务 `code` 非成功码(0/200)均抛 {@link AssetApiError},调用方取 `message` 直接展示给用户。
 */
export async function listSuperiorOrgs(
  params: { parentId?: string | number } = {},
): Promise<SuperiorOrgListResponse> {
  // console.log("[listSuperiorOrgs] params=======", params);
  const query = new URLSearchParams();
  if (params.parentId !== undefined && String(params.parentId).trim()) {
    query.set("parentId", String(params.parentId).trim());
  }
  const suffix = query.toString();
  const requestPath = `/mw2yunxi/rbacmgr/api/web/org/vo${suffix ? `?${suffix}` : ""}`;
  let response: Response;
  try {
    response = await assetsFetch(requestPath);
  } catch (error) {
    // console.error("[listSuperiorOrgs] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`上级组织列表加载失败：${message}`);
  }

  const payload = await readJsonResponse<SuperiorOrgListResponse>(response);
  // console.log("[listSuperiorOrgs] payload=========", payload);
  if (!response.ok) throw formatHttpError("上级组织列表加载失败", response, payload.message);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.message || "上级组织列表加载失败", payload.code);
  }
  return payload;
}

/** 非敏感用户查询入参（GET /mw2yunxi/rbacmgr/api/web/user/nonsensitive）。 */
export type NonsensitiveUserQuery = {
  /** 用户名，精准查询。 */
  userName?: string;
  /** 用户姓名，精准查询。 */
  realName?: string;
  /** 组织 ID。 */
  orgId?: string;
  /** 组织名，模糊查询。 */
  orgName?: string;
  /** 模糊查询条件，可同时模糊查询用户名、用户姓名。 */
  vagueCondition?: string;
  /** 页码，默认 1。 */
  pageNum?: number;
  /** 每页条数，默认 10，上限 100。 */
  pageSize?: number;
};

/** 非敏感用户条目（orgName 仅列表展示用，不进入提交载荷）。 */
export type NonsensitiveUser = {
  userId: string;
  userName: string;
  realName?: string;
  orgId?: string;
  orgName?: string;
};

/** 非敏感用户分页结果；total=null 表示响应未提供总数（翻页按整页启发式判定）。 */
export type NonsensitiveUserPage = { users: NonsensitiveUser[]; total: number | null };

/** 非敏感用户分页 `data` 容错解析：行提取兼容数组 / { list|records|rows, total }，字段逐行收敛。 */
function parseNonsensitiveUserPage(data: unknown): NonsensitiveUserPage {
  let rows: readonly unknown[] = [];
  let total: number | null = null;
  if (Array.isArray(data)) {
    rows = data;
  } else if (typeof data === "object" && data !== null) {
    const rawTotal = Reflect.get(data, "total");
    if (typeof rawTotal === "number" && Number.isFinite(rawTotal)) total = rawTotal;
    else if (typeof rawTotal === "string" && rawTotal.trim() && Number.isFinite(Number(rawTotal))) {
      total = Number(rawTotal);
    }
    for (const key of ["list", "records", "rows"] as const) {
      const value = Reflect.get(data, key);
      if (Array.isArray(value)) {
        rows = value;
        break;
      }
    }
  }
  const users: NonsensitiveUser[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const rawId = Reflect.get(row, "userId") ?? Reflect.get(row, "id");
    const rawName = Reflect.get(row, "userName") ?? Reflect.get(row, "realName") ?? Reflect.get(row, "name");
    if ((typeof rawId !== "string" && typeof rawId !== "number") || typeof rawName !== "string") continue;
    const userId = String(rawId).trim();
    const userName = rawName.trim();
    if (!userId || !userName) continue;
    const orgId = Reflect.get(row, "orgId");
    const orgName = Reflect.get(row, "orgName");
    const realName = Reflect.get(row, "realName");
    users.push({
      userId,
      userName,
      ...(typeof realName === "string" && realName.trim() ? { realName: realName.trim() } : {}),
      ...(typeof orgId === "string" && orgId.trim() ? { orgId: orgId.trim() } : {}),
      ...(typeof orgName === "string" && orgName.trim() ? { orgName: orgName.trim() } : {}),
    });
  }
  return { users, total };
}

/**
 * 查询非敏感用户列表（分页）。
 * GET /mw2yunxi/rbacmgr/api/web/user/nonsensitive
 *
 * `userName` / `realName` 精准查询，`orgName` 模糊，`vagueCondition` 通吃用户名与姓名；
 * `pageNum` 默认 1，`pageSize` 默认 10、上限 100。
 *
 * 错误处理与 {@link listSuperiorOrgs} 一致：网络异常抛包装后的 Error，HTTP 非 2xx /
 * 业务 `code` 非成功码（0/200）均抛 {@link AssetApiError}，调用方取 `message` 直接展示给用户。
 */
export async function queryNonsensitiveUsers(
  params: NonsensitiveUserQuery,
): Promise<NonsensitiveUserPage> {
  // console.log("[queryNonsensitiveUsers] params=========", params);
  const query = new URLSearchParams();
  if (params.userName?.trim()) query.set("userName", params.userName.trim());
  if (params.realName?.trim()) query.set("realName", params.realName.trim());
  if (params.orgId?.trim()) query.set("orgId", params.orgId.trim());
  if (params.orgName?.trim()) query.set("orgName", params.orgName.trim());
  if (params.vagueCondition?.trim()) query.set("vagueCondition", params.vagueCondition.trim());
  query.set("pageNum", String(Math.max(1, params.pageNum ?? 1)));
  query.set("pageSize", String(Math.min(100, Math.max(1, params.pageSize ?? 10))));
  // console.log("[queryNonsensitiveUsers] query=========", query.toString());
  const requestPath = `/mw2yunxi/rbacmgr/api/web/user/nonsensitive?${query.toString()}`;
  let response: Response;
  try {
    response = await assetsFetch(requestPath);
  } catch (error) {
    // console.error("[queryNonsensitiveUsers] fetch failed:", error);
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new Error(`用户列表加载失败：${message}`);
  }

  const payload = await readJsonResponse<{ code: number; message: string; data: unknown }>(response);
  // console.log("[queryNonsensitiveUsers] payload=========", payload);
  if (!response.ok) throw formatHttpError("用户列表加载失败", response, payload.message);
  if (!isAssetApiSuccess(payload.code)) {
    throw new AssetApiError(payload.message || "用户列表加载失败", payload.code);
  }
  return parseNonsensitiveUserPage(payload.data);
}
