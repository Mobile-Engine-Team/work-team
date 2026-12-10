/** @jsxImportSource react */
import { useState } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { normalizeMcpSlug } from "../../../app/mcp";
import type { ConnectorPreset } from "../shared/builtin-presets";
import { JsonEditor } from "../shared/json-editor";
import {
  draftsToMcpServersJson,
  mcpServersToDrafts,
  type ConnectorMcp,
  type McpDraft,
} from "../connectors/mcp-json";
import { USER_CREATED_CONNECTOR_ID_PREFIX } from "../connectors/use-connector-registry";

const fieldLabel = "text-[16px] leading-6 text-[var(--mw-gray-1)]";
const fieldInput =
  "h-8 w-full rounded-[6px] border border-[var(--mw-dialog-field-border)] bg-[var(--mw-dialog-field-bg)] px-2 py-1 text-[14px] leading-6 text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)]";

type Transport = "sse" | "streamable-http" | "stdio";
type KV = { k: string; v: string };

const TRANSPORTS: { value: Transport; label: string }[] = [
  { value: "sse", label: "HTTP+SSE" },
  { value: "streamable-http", label: "Streamable HTTP" },
  { value: "stdio", label: "Stdio" },
];

function kvFromRecord(rec?: Record<string, string>): KV[] {
  return rec ? Object.entries(rec).map(([k, v]) => ({ k, v })) : [];
}
function recordFromKV(rows: KV[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const { k, v } of rows) {
    const key = k.trim();
    if (key) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** 从已有工具反推接入方式：local→Stdio(JSON)，remote→按 transport 表单。 */
function transportFromMcp(mcp: ConnectorMcp): Transport {
  return mcp.type === "local" ? "stdio" : mcp.transport ?? "sse";
}

/** 单条草稿的一句话描述（批量导入 / 未填描述时用）。 */
function summarizeMcp(mcp: ConnectorMcp): string {
  return mcp.type === "local" ? (mcp.command ?? []).join(" ") : mcp.url ?? "";
}

/** Stdio 的 JSON 骨架（切到 Stdio 且当前为空时注入）。 */
function stdioTemplate(name: string): string {
  const key = name.trim() || "my-server";
  return draftsToMcpServersJson([
    { name: key, mcp: { type: "local", command: ["npx", "-y", "<package>"] } },
  ]);
}

export function CustomToolModal({
  initial,
  onClose,
  onCreate,
}: {
  /** 编辑已有工具时传入；保存时保持 id 不变。 */
  initial?: ConnectorPreset;
  onClose: () => void;
  /** 创建可返回多个（Stdio JSON 批量导入）；编辑恒为 1 个。 */
  onCreate: (connectors: ConnectorPreset[]) => void;
}) {
  const isEdit = Boolean(initial);
  const initialMcp = initial?.mcp;

  const [name, setName] = useState(initial?.name ?? "");
  const [transport, setTransport] = useState<Transport>(initialMcp ? transportFromMcp(initialMcp) : "sse");
  // remote（HTTP+SSE / Streamable HTTP）表单字段
  const [url, setUrl] = useState(initialMcp?.type === "remote" ? initialMcp.url ?? "" : "");
  const [headers, setHeaders] = useState<KV[]>(kvFromRecord(initialMcp?.type === "remote" ? initialMcp.headers : undefined));
  const [timeoutMs, setTimeoutMs] = useState(initialMcp?.timeout != null ? String(initialMcp.timeout) : "");
  const initialOauth = initialMcp?.type === "remote" ? initialMcp.oauth : undefined;
  const [oauthClientId, setOauthClientId] = useState(initialOauth?.clientId ?? "");
  const [oauthClientSecret, setOauthClientSecret] = useState(initialOauth?.clientSecret ?? "");
  const [oauthScope, setOauthScope] = useState(initialOauth?.scope ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  // stdio（本地）走 JSON
  const [jsonText, setJsonText] = useState(() =>
    initialMcp?.type === "local"
      ? draftsToMcpServersJson([{ name: initial?.name ?? "server", mcp: initialMcp }])
      : stdioTemplate(initial?.name ?? ""),
  );

  const isStdio = transport === "stdio";

  /** remote 表单 → 单条草稿（字段不全时返回 null）。 */
  const buildFormDraft = (): McpDraft | null => {
    const nm = name.trim();
    if (!nm) return null;
    const u = url.trim();
    if (!u) return null;
    const t = timeoutMs.trim() ? Number(timeoutMs) : undefined;
    const timeout = typeof t === "number" && Number.isFinite(t) && t > 0 ? t : undefined;
    const hs = recordFromKV(headers);
    const oauth: { clientId?: string; clientSecret?: string; scope?: string } = {};
    if (oauthClientId.trim()) oauth.clientId = oauthClientId.trim();
    if (oauthClientSecret.trim()) oauth.clientSecret = oauthClientSecret.trim();
    if (oauthScope.trim()) oauth.scope = oauthScope.trim();
    return {
      name: nm,
      mcp: {
        type: "remote",
        url: u,
        transport: transport === "stdio" ? "sse" : transport,
        ...(hs ? { headers: hs } : {}),
        ...(timeout ? { timeout } : {}),
        ...(Object.keys(oauth).length ? { oauth } : {}),
      },
    };
  };

  // 当前可提交的草稿预览：Stdio 解析 JSON（可批量），remote 取表单单条。
  const preview: { drafts: McpDraft[]; error?: string } = isStdio
    ? mcpServersToDrafts(jsonText)
    : (() => {
        const d = buildFormDraft();
        return { drafts: d ? [d] : [] };
      })();

  const editTooMany = isEdit && preview.drafts.length > 1;
  const canCreate = preview.drafts.length > 0 && !preview.error && !editTooMany;

  const pickTransport = (t: Transport) => {
    if (t === transport) return;
    setTransport(t);
    // 进入 Stdio 时，若 JSON 还没有有效内容，注入骨架，避免空手起步。
    if (t === "stdio" && mcpServersToDrafts(jsonText).drafts.length === 0) {
      setJsonText(stdioTemplate(name));
    }
  };

  const buildConnector = (d: McpDraft, index: number): ConnectorPreset => {
    const slug = normalizeMcpSlug(d.name) || "tool";
    // 前缀是「用户自建工具」的唯一标识（见 isUserCreatedConnectorId），改动需同步那里。
    const id = initial?.id ?? `${USER_CREATED_CONNECTOR_ID_PREFIX}${slug}-${Date.now().toString(36)}${index}`;
    const { mcp: _prev, ...base } = initial ?? {
      id: "",
      name: "",
      category: "自定义",
      icon: "🔌",
      description: "",
      authType: "none" as const,
      defaultConnected: false,
    };
    // 单条：用描述框（仅 remote 有）；批量：用配置摘要（一个描述框覆盖不了多个 server）。
    const desc = !isStdio && preview.drafts.length === 1 ? description.trim() || summarizeMcp(d.mcp) : summarizeMcp(d.mcp);
    return { ...base, id, name: d.name, description: desc || "我的工具。", mcp: d.mcp };
  };

  const submit = () => {
    if (!canCreate) return;
    onCreate(preview.drafts.map(buildConnector));
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-[var(--mw-dialog-overlay)]">
      <div
        className="flex min-h-[min(610px,92vh)] max-h-[92vh] w-[576px] max-w-[92vw] flex-col rounded-[8px] bg-[var(--mw-dialog-surface)] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[20px] leading-7 font-semibold text-[var(--mw-gray-1)]">{isEdit ? "修改工具" : "自定义工具"}</h2>
            <p className="mt-2 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
              支持接入内部遗留系统、第三方 SaaS 或标准化开放 API
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex size-6 shrink-0 items-center justify-center text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
          >
            <X className="size-3" />
          </button>
        </div>

        <div className="mt-6 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto">
          {/* Stdio 由 JSON 的 server 键作为名称，不需要顶部名称输入。 */}
          {!isStdio ? (
            <label className="flex flex-col gap-2">
              <span className={fieldLabel}>连接器名称</span>
              <input
                className={fieldInput}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：企业内部 ERP"
              />
            </label>
          ) : null}

          <div className="flex flex-col gap-2">
            <span className={fieldLabel}>接入方式</span>
            <div className="flex h-[34px] w-[420px] max-w-full overflow-hidden rounded-[3px]">
              {TRANSPORTS.map((t, i) => (
                <div key={t.value} className="flex min-w-0 flex-1 items-stretch">
                  <button
                    type="button"
                    onClick={() => pickTransport(t.value)}
                    className={cn(
                      "h-[34px] min-w-0 flex-1 border bg-[var(--mw-dialog-field-bg)] px-2 text-center text-[14px] leading-[22px] transition-colors",
                      i > 0 && "-ml-px",
                      transport === t.value
                        ? "relative z-10 border-[var(--mw-brand)] text-[var(--mw-brand)]"
                        : "border-[var(--mw-dialog-field-border)] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)]",
                    )}
                  >
                    {t.label}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {isStdio ? (
            <div className="flex flex-col gap-2">
              <span className={fieldLabel}>MCP 配置（mcpServers）</span>
              <div className="h-[220px] overflow-hidden rounded-[6px] border border-[var(--mw-dialog-field-border)] focus-within:border-[var(--mw-brand)]">
                <JsonEditor value={jsonText} onChange={setJsonText} />
              </div>
              {preview.error ? (
                <p className="text-[13px] leading-5 text-[#F5483B]">{preview.error}</p>
              ) : preview.drafts.length > 1 ? (
                <p className="text-[13px] leading-5 text-[var(--mw-gray-3)]">将创建 {preview.drafts.length} 个工具（批量导入）。</p>
              ) : (
                <p className="text-[13px] leading-5 text-[var(--mw-gray-4)]">
                  以 command / args / env 定义本地 MCP，可从任意 MCP README 直接粘贴，支持一次定义多个。
                </p>
              )}
              {editTooMany ? <p className="text-[13px] leading-5 text-[#F5483B]">编辑模式只能保留一个工具。</p> : null}
            </div>
          ) : (
            <RemoteFields
              url={url}
              setUrl={setUrl}
              headers={headers}
              setHeaders={setHeaders}
              timeoutMs={timeoutMs}
              setTimeoutMs={setTimeoutMs}
              oauthClientId={oauthClientId}
              setOauthClientId={setOauthClientId}
              oauthClientSecret={oauthClientSecret}
              setOauthClientSecret={setOauthClientSecret}
              oauthScope={oauthScope}
              setOauthScope={setOauthScope}
              description={description}
              setDescription={setDescription}
            />
          )}
        </div>

        <div className="mt-6 flex items-center justify-center gap-6">
          <button
            type="button"
            onClick={onClose}
            className="h-10 min-w-[88px] rounded-[4px] border border-[var(--mw-dialog-cancel-border)] bg-[var(--mw-dialog-cancel-bg)] px-4 text-[16px] leading-6 text-[var(--mw-dialog-cancel-fg)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canCreate}
            className={cn(
              "h-10 min-w-[88px] rounded-[4px] px-4 text-[16px] leading-6 text-white transition-colors",
              canCreate ? "bg-[var(--mw-brand)] hover:bg-[var(--mw-brand-dark)]" : "cursor-not-allowed bg-[var(--mw-brand-100)]",
            )}
          >
            {isEdit ? "保存" : "提交"}
          </button>
        </div>
      </div>
    </div>
  );
}

function RemoteFields({
  url,
  setUrl,
  headers,
  setHeaders,
  timeoutMs,
  setTimeoutMs,
  oauthClientId,
  setOauthClientId,
  oauthClientSecret,
  setOauthClientSecret,
  oauthScope,
  setOauthScope,
  description,
  setDescription,
}: {
  url: string;
  setUrl: (v: string) => void;
  headers: KV[];
  setHeaders: (v: KV[]) => void;
  timeoutMs: string;
  setTimeoutMs: (v: string) => void;
  oauthClientId: string;
  setOauthClientId: (v: string) => void;
  oauthClientSecret: string;
  setOauthClientSecret: (v: string) => void;
  oauthScope: string;
  setOauthScope: (v: string) => void;
  description: string;
  setDescription: (v: string) => void;
}) {
  // 有任一 OAuth 字段时默认展开，方便编辑态回填后可见。
  const [oauthOpen, setOauthOpen] = useState(Boolean(oauthClientId || oauthClientSecret || oauthScope));
  return (
    <>
      <label className="flex flex-col gap-2">
        <span className={fieldLabel}>API 地址</span>
        <input
          className={fieldInput}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://api.example.com/mcp"
        />
      </label>
      <KVRows label="请求头" rows={headers} onChange={setHeaders} keyPlaceholder="Header 名" valuePlaceholder="值" />
      <label className="flex flex-col gap-2">
        <span className={fieldLabel}>超时（毫秒，可选）</span>
        <input
          className={fieldInput}
          value={timeoutMs}
          onChange={(e) => setTimeoutMs(e.target.value.replace(/[^\d]/g, ""))}
          inputMode="numeric"
          placeholder="默认 30000"
        />
      </label>

      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => setOauthOpen((v) => !v)}
          className="flex w-fit items-center gap-1 text-[14px] leading-6 text-[var(--mw-gray-2)] transition hover:text-[var(--mw-gray-1)]"
        >
          {oauthOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          OAuth 凭据（可选）
        </button>
        {oauthOpen ? (
          <div className="flex flex-col gap-3">
            <p className="text-[12px] leading-5 text-[var(--mw-gray-4)]">
              仅当服务方禁用动态注册（授权报 403 Forbidden，如 Figma）时才需要，填服务方提供的预注册 OAuth 客户端。留空则走自动注册。
            </p>
            <label className="flex flex-col gap-2">
              <span className={fieldLabel}>Client ID</span>
              <input className={fieldInput} value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} placeholder="OAuth client id" />
            </label>
            <label className="flex flex-col gap-2">
              <span className={fieldLabel}>Client Secret</span>
              <input
                className={fieldInput}
                type="password"
                value={oauthClientSecret}
                onChange={(e) => setOauthClientSecret(e.target.value)}
                placeholder="OAuth client secret（公共客户端可留空）"
              />
            </label>
            <label className="flex flex-col gap-2">
              <span className={fieldLabel}>Scope</span>
              <input className={fieldInput} value={oauthScope} onChange={(e) => setOauthScope(e.target.value)} placeholder="如 files:read（多个空格分隔，可留空）" />
            </label>
          </div>
        ) : null}
      </div>

      <label className="flex flex-col gap-2">
        <span className={fieldLabel}>描述</span>
        <textarea
          className={`${fieldInput} min-h-[118px] resize-y`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="描述该工具的功能和使用场景"
        />
      </label>
    </>
  );
}

function KVRows({
  label,
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
}: {
  label: string;
  rows: KV[];
  onChange: (rows: KV[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
}) {
  const update = (i: number, patch: Partial<KV>) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const remove = (i: number) => onChange(rows.filter((_, idx) => idx !== i));
  const add = () => onChange([...rows, { k: "", v: "" }]);
  return (
    <div className="flex flex-col gap-2">
      <span className={fieldLabel}>{label}（可选）</span>
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2">
          <input
            className={`${fieldInput} flex-1`}
            value={row.k}
            onChange={(e) => update(i, { k: e.target.value })}
            placeholder={keyPlaceholder}
          />
          <input
            className={`${fieldInput} flex-1`}
            value={row.v}
            onChange={(e) => update(i, { v: e.target.value })}
            placeholder={valuePlaceholder}
          />
          <button
            type="button"
            onClick={() => remove(i)}
            aria-label="删除该行"
            className="flex size-8 shrink-0 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] transition hover:bg-[var(--mw-error-surface)] hover:text-[#F5483B]"
          >
            <Trash2 className="size-4" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={add}
        className="flex w-fit items-center gap-1 text-[13px] leading-5 text-[var(--mw-brand)] transition hover:text-[var(--mw-brand-dark)]"
      >
        <Plus className="size-4" /> 添加一行
      </button>
    </div>
  );
}
