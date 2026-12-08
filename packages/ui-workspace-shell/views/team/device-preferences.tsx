import { useEffect, useMemo, useRef, useState } from "react";
import { SettingsInfo, SettingsRow } from "./settings-row";
import { readTeamDaemon } from "./desktop";
import { z } from "zod";
import { teamApi, useTeam, useTeamAction, useTeamQuery } from "./client";
import { Action, Field, Failure, Input, Modal } from "./ui";
import {
  apiKeyHint,
  emptyModelCatalog,
  providerKindOptions,
  providerLabel,
  type ModelProviderKind,
} from "./configured-models";
import {
  buildDaemonRegistrations,
  daemonStatusLabel,
  staleRegistrations,
  unregisterDaemonRuntimes,
} from "./daemon-registry";
import {
  createModelEntry,
  createModelProvider,
  deleteModelEntry,
  deleteModelProvider,
  patchModelEntry,
  pruneStaleRuntimes,
  readModelCatalog,
} from "./model-catalog-api";

const daemonStateLabel: Record<string, string> = {
  running: "运行中",
  stopped: "已停止",
  starting: "启动中",
  restart_required: "需要重启",
  unavailable: "不可用",
};

const Device = z.object({
  theme: z.string(),
  language: z.string(),
  close: z.string(),
  version: z.number(),
  chatSize: z.number(),
  answerPreviewHeight: z.number().default(600),
  composerMaxChars: z.number().default(16000),
  models: z.array(z.string()),
  modelCatalog: z
    .object({
      providers: z.array(z.any()),
      models: z.array(z.any()),
    })
    .default(emptyModelCatalog),
  guard: z.boolean(),
  fileProtection: z.boolean(),
  modelProtection: z.boolean(),
  autoLaunch: z.boolean(),
  daemonAutoStart: z.boolean(),
  daemonAutoStop: z.boolean(),
  daemonAutoMaintain: z.boolean().default(true),
  messageSound: z.boolean(),
});
type Settings = z.infer<typeof Device>;

async function operation(op: string, args?: Settings) {
  const response = await fetch("/api/workbench/operation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ operation: "device." + op, args }),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "无法读取本机设置");
  return Device.parse(data);
}

export function useDevicePreferences() {
  return useTeamQuery(["device-preferences"], () => operation("read"));
}

export function DevicePanel({ tab }: { tab: string }) {
  const { workspace } = useTeam();
  const device = useDevicePreferences();
  const daemon = useTeamQuery(
    ["daemon-diagnostics"],
    () => readTeamDaemon(true),
    tab === "守护进程",
  );
  const runtimes = useTeamQuery(
    ["runtimes"],
    () => teamApi.listRuntimes({ workspace_id: workspace.id }),
    tab === "守护进程",
  );
  const catalogQuery = useTeamQuery(
    ["model-catalog"],
    () => readModelCatalog(workspace.id),
    tab === "模型",
  );
  const [layer, setLayer] = useState("");
  const [name, setName] = useState("");
  const [providerKind, setProviderKind] = useState<ModelProviderKind>("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [cleanNote, setCleanNote] = useState("");
  const autoCleaned = useRef("");
  const save = useTeamAction(async (patch: Partial<Settings>) => {
    if (!device.data) throw Error("设备偏好尚未读取");
    await operation("save", { ...device.data, ...patch });
    await device.refetch();
  });
  const catalogSave = useTeamAction(async (task: () => Promise<unknown>) => {
    await task();
    await catalogQuery.refetch();
  });
  const clean = useTeamAction(async (mode: "stale" | { runtimeIds: string[] }) => {
    if (mode === "stale") {
      const result = await pruneStaleRuntimes(workspace.id);
      setCleanNote(
        result.deleted
          ? `已清理 ${result.deleted} 个失效运行时`
          : "没有可清理的失效注册",
      );
      await runtimes.refetch();
      return;
    }
    const result = await unregisterDaemonRuntimes(mode.runtimeIds);
    setCleanNote(
      result.deleted
        ? `已注销 ${result.deleted} 个运行时${result.unbound ? `，并解绑 ${result.unbound} 个智能体` : ""}`
        : "没有可注销的运行时",
    );
    await runtimes.refetch();
  });
  const settings = device.data;
  const catalog = catalogQuery.data ?? emptyModelCatalog;
  const registrations = useMemo(
    () => buildDaemonRegistrations(runtimes.data ?? [], daemon.data?.daemonId),
    [runtimes.data, daemon.data?.daemonId],
  );
  const stale = staleRegistrations(registrations);
  const staleKey = stale
    .flatMap((row) => row.runtimeIds)
    .sort()
    .join(",");

  useEffect(() => {
    if (
      tab !== "守护进程" ||
      !settings?.daemonAutoMaintain ||
      !staleKey ||
      clean.isPending ||
      autoCleaned.current === staleKey
    ) {
      return;
    }
    autoCleaned.current = staleKey;
    clean.mutate("stale");
  }, [tab, settings?.daemonAutoMaintain, staleKey, clean.isPending, clean.mutate]);

  if (!settings) return <Failure error={device.error} />;
  const toggle = (
    key:
      | "guard"
      | "fileProtection"
      | "autoLaunch"
      | "modelProtection",
    label: string,
  ) => {
    return (
      <SettingsRow title={label} description="偏好保存在当前设备。">
        <input
          type="checkbox"
          aria-label={label}
          checked={settings[key]}
          disabled={save.isPending}
          onChange={(e) => save.mutate({ [key]: e.target.checked })}
        />
      </SettingsRow>
    );
  };
  const info: Record<string, string> = {
    本地存储:
      "项目、任务、成员和会话保存在服务端 PostgreSQL。当前设备的显示及启动偏好保存在应用资料目录。",
    文件安全:
      "文件列表与下载分别校验工作区及来源权限。此页没有主机受保护目录配置。",
    行为审计: "当前未接入工作区行为审计服务。",
    会话审计: "当前未接入会话审计服务。",
    沙箱审计日志: "当前未接入主机沙箱审计服务。",
    快捷键:
      "全局搜索：⌘/Ctrl + K。发送会话消息：Enter。换行：Shift + Enter。关闭当前弹层：Esc。",
    版本信息: "MobileWork V3",
  };
  const show = (value: string) => {
    setError("");
    setLayer(value);
  };
  const close = () => {
    setLayer("");
    setTargetId("");
    setError("");
  };
  return (
    <>
      <Failure
        error={
          device.error ||
          save.error ||
          clean.error ||
          runtimes.error ||
          catalogQuery.error ||
          catalogSave.error
        }
      />
      {tab === "系统设置" && (
        <>
          <SettingsRow
            title="语言"
            description="界面使用简体中文。所选语言保存为设备偏好。"
          >
            <select
              aria-label="语言偏好"
              value={settings.language}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ language: e.target.value })}
            >
              <option>简体中文</option>
              <option>English</option>
            </select>
          </SettingsRow>
          <div className="mw-font-size">
            <strong>字体大小</strong>
            <p>调整本设备的会话正文字号。</p>
            <input
              aria-label="聊天字号"
              type="range"
              min={0}
              max={2}
              step={1}
              value={
                settings.chatSize <= 12 ? 0 : settings.chatSize >= 18 ? 2 : 1
              }
              disabled={save.isPending}
              onChange={(e) =>
                save.mutate({ chatSize: [12, 14, 18][Number(e.target.value)]! })
              }
            />
            <div role="group" aria-label="字号预设">
              {[
                [12, "小12"],
                [14, "默认14"],
                [18, "大18"],
              ].map(([v, label]) => (
                <button
                  key={v}
                  aria-pressed={
                    settings.chatSize === v ||
                    (v === 14 && ![12, 18].includes(settings.chatSize))
                  }
                  disabled={save.isPending}
                  onClick={() => save.mutate({ chatSize: Number(v) })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <SettingsRow title="主题" description="跟随系统，或固定浅色／深色。">
            <div role="group" aria-label="主题">
              {[
                ["light", "浅色"],
                ["dark", "深色"],
                ["system", "跟随系统"],
              ].map(([v, label]) => (
                <button
                  key={v}
                  aria-pressed={settings.theme === v}
                  disabled={save.isPending}
                  onClick={() => save.mutate({ theme: v })}
                >
                  {label}
                </button>
              ))}
            </div>
          </SettingsRow>
          <SettingsRow
            action
            title="存储位置"
            description="查看正式服务与本机的数据存放方式。"
          >
            <Action onClick={() => show("本地存储")}>了解</Action>
          </SettingsRow>
          <SettingsRow title="关闭行为" description="保存本机窗口关闭偏好。">
            <select
              aria-label="关闭偏好"
              value={settings.close}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ close: e.target.value })}
            >
              <option value="保留窗口">最小化到系统托盘</option>
              <option value="退出">退出应用</option>
            </select>
          </SettingsRow>
          <SettingsRow
            title="新消息提示音"
            description="收到新消息、回复或任务动态时播放提示音，偏好保存在当前设备。"
          >
            <input
              type="checkbox"
              aria-label="新消息提示音"
              checked={settings.messageSound}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ messageSound: e.target.checked })}
            />
          </SettingsRow>
          <SettingsRow
            title="长回复折叠高度"
            description="智能体与 Work 长消息超出高度后自动折叠；0 表示不折叠。偏好保存在当前设备。"
          >
            <select
              aria-label="长回复折叠高度"
              value={settings.answerPreviewHeight}
              disabled={save.isPending}
              onChange={(e) =>
                save.mutate({ answerPreviewHeight: Number(e.target.value) })
              }
            >
              <option value={400}>400px</option>
              <option value={600}>600px（默认）</option>
              <option value={900}>900px</option>
              <option value={0}>不折叠</option>
            </select>
          </SettingsRow>
          <SettingsRow
            title="输入字数上限"
            description="会话输入框显示字数提示；超出时明确告知并阻止发送，不会静默截断。"
          >
            <select
              aria-label="输入字数上限"
              value={settings.composerMaxChars}
              disabled={save.isPending}
              onChange={(e) =>
                save.mutate({ composerMaxChars: Number(e.target.value) })
              }
            >
              <option value={8000}>8000 字</option>
              <option value={16000}>16000 字（默认）</option>
              <option value={32000}>32000 字</option>
              <option value={64000}>64000 字</option>
            </select>
          </SettingsRow>
        </>
      )}
      {tab === "模型" && (
        <div className="mw-model-catalog" aria-label="模型与供应商">
          <p className="mw-model-catalog-lead">
            模型供应商与模型保存在当前工作区。创建智能体时可选择已启用的模型。
          </p>
          {toggle("modelProtection", "模型安全防护")}
          {catalogQuery.isPending && <p role="status">正在读取模型目录…</p>}
          <section className="mw-catalog-section">
            <header>
              <h3>模型供应商 <small>{catalog.providers.length}</small></h3>
              <Action
                onClick={() => {
                  setName("");
                  setProviderKind("openai");
                  setBaseUrl("https://api.openai.com/v1");
                  setApiKey("");
                  show("添加供应商");
                }}
              >
                添加供应商
              </Action>
            </header>
            {!catalog.providers.length && !catalogQuery.isPending && <p>暂无供应商</p>}
            <div className="mw-catalog-list">
              {catalog.providers.map((provider) => (
                <div className="mw-catalog-card" key={provider.id}>
                  <div>
                    <strong>{provider.name}</strong>
                    <small>
                      {providerKindOptions.find((o) => o.value === provider.kind)?.label} · {provider.baseUrl}
                    </small>
                    <small className="mw-catalog-mono">{apiKeyHint(provider)}</small>
                  </div>
                  <Action
                    onClick={() => {
                      setTargetId(provider.id);
                      setName(provider.name);
                      show("移除供应商");
                    }}
                  >
                    移除
                  </Action>
                </div>
              ))}
            </div>
          </section>
          <section className="mw-catalog-section">
            <header>
              <h3>模型 <small>{catalog.models.length}</small></h3>
              <Action
                disabled={!catalog.providers.length}
                onClick={() => {
                  setName("");
                  setModelId("");
                  setProviderId(catalog.providers[0]?.id || "");
                  show("添加模型");
                }}
              >
                添加模型
              </Action>
            </header>
            {!catalog.models.length && !catalogQuery.isPending && (
              <p>暂无模型。先添加供应商，再添加模型。</p>
            )}
            <div className="mw-catalog-list">
              {catalog.models.map((model) => (
                <div className="mw-catalog-card" key={model.id}>
                  <div>
                    <strong>{model.name}</strong>
                    <small>
                      {providerLabel(catalog.providers, model.providerId)} · {model.modelId}
                    </small>
                  </div>
                  <div className="mw-catalog-actions">
                    <button
                      type="button"
                      role="switch"
                      aria-label={`${model.name}启用状态`}
                      aria-checked={model.enabled}
                      disabled={catalogSave.isPending}
                      onClick={() =>
                        catalogSave.mutate(() =>
                          patchModelEntry(workspace.id, model.id, {
                            enabled: !model.enabled,
                          }),
                        )
                      }
                    >
                      <span />
                    </button>
                    <Action
                      onClick={() => {
                        setTargetId(model.id);
                        setName(model.name);
                        show("移除模型");
                      }}
                    >
                      移除
                    </Action>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
      {tab === "守护进程" && (() => {
        const status = daemon.data;
        const diagnostics = status?.diagnostics;
        const preferenceRows = [
          ["daemonAutoStart", "启动应用时自动运行"],
          ["daemonAutoStop", "退出应用时自动停止"],
        ] as const;
        const facts = [
          ["状态", <span className="mw-daemon-state"><i aria-hidden="true" data-running={status?.state === "running"} />{status ? daemonStateLabel[status.state] || "未知" : daemon.error ? "无法读取" : "正在读取"}</span>],
          ["运行时长", diagnostics?.uptime],
          ["PID", diagnostics?.pid, true],
          ["守护进程 ID", status?.daemonId, true],
          ["配置档案", diagnostics?.profile],
          ["服务器 URL", diagnostics?.serverUrl, true],
          ["设备名称", diagnostics?.deviceName],
          ["工作区", diagnostics?.workspaceCount],
        ] as const;
        return <div className="mw-daemon-settings" aria-label="守护进程设置">
          <div className="mw-daemon-card">
            {preferenceRows.map(([key, label]) => <div className="mw-daemon-setting" key={key}>
              <div><strong>{label}</strong><p>{key === "daemonAutoStart" ? "启动应用并登录后自动连接本机执行端，默认开启。" : "退出应用时停止本机执行端。"}</p></div>
              <button type="button" role="switch" aria-label={label} aria-checked={settings[key]} disabled={save.isPending} onClick={() => save.mutate({ [key]: !settings[key] })}><span /></button>
            </div>)}
            <div className="mw-daemon-setting">
              <div>
                <strong>自动维护注册状态</strong>
                <p>检测到同名机器的失效重复注册时，自动请求服务端合并并删除离线运行时。</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="自动维护注册状态"
                aria-checked={settings.daemonAutoMaintain}
                disabled={save.isPending}
                onClick={() => save.mutate({ daemonAutoMaintain: !settings.daemonAutoMaintain })}
              >
                <span />
              </button>
            </div>
            <div className="mw-daemon-setting"><div><strong>CLI 状态</strong><p>{diagnostics ? diagnostics.cliAvailable ? `workteam CLI 已就绪${diagnostics.cliVersion ? ` · ${diagnostics.cliVersion}` : ""}` : "本机执行端未提供 workteam CLI。" : daemon.error ? "无法读取 CLI 状态。" : "正在检查…"}</p></div></div>
          </div>
          <section className="mw-daemon-registry" aria-labelledby="mw-daemon-registry-heading">
            <header>
              <h2 id="mw-daemon-registry-heading">注册管理</h2>
              <Action
                disabled={!stale.length || clean.isPending || runtimes.isPending}
                onClick={() => clean.mutate("stale")}
              >
                {clean.isPending ? "清理中…" : "清理失效注册"}
              </Action>
            </header>
            <p>列表来自当前工作区的真实运行时注册。守护进程重新注册时，服务端也会自动合并同名离线记录。</p>
            {cleanNote && <p role="status">{cleanNote}</p>}
            {runtimes.isPending && <p role="status">正在读取运行时…</p>}
            <div className="mw-catalog-list">
              {registrations.map((row) => (
                <div className="mw-catalog-card" key={row.id} data-status={row.status}>
                  <div>
                    <strong>{row.machineName}{row.local ? " · 本机" : ""}</strong>
                    <small>
                      {daemonStatusLabel[row.status]} · {row.harnessCount} 个 harness · {row.deviceInfo}
                    </small>
                    <small className="mw-catalog-mono">{row.daemonId}</small>
                    <small>注册于 {row.registeredAt} · 最近心跳 {row.lastSeenAt}{row.note ? ` · ${row.note}` : ""}</small>
                  </div>
                  <Action
                    disabled={row.status === "online" || clean.isPending}
                    onClick={() => clean.mutate({ runtimeIds: row.runtimeIds })}
                  >
                    {row.status === "online" ? "当前在线" : "注销"}
                  </Action>
                </div>
              ))}
              {!runtimes.isPending && !registrations.length && <p>暂无守护进程注册记录</p>}
            </div>
          </section>
          <section className="mw-daemon-diagnostics" aria-labelledby="mw-daemon-diagnostics-heading">
            <h2 id="mw-daemon-diagnostics-heading">诊断信息</h2>
            <dl className="mw-daemon-card">{facts.map(([label, value, mono]) => <div key={label}><dt>{label}</dt><dd className={mono ? "mw-daemon-mono" : undefined}>{value ?? "—"}</dd></div>)}</dl>
            <Failure error={daemon.error} retry={() => void daemon.refetch()} />
          </section>
        </div>;
      })()}
      {tab === "安全与审计" && (
        <>
          {toggle("guard", "安全防护")}
          {toggle("fileProtection", "沙箱保护")}
          {["文件安全", "行为审计", "会话审计", "沙箱审计日志"].map((key) => (
            <SettingsRow action key={key} title={key} description={info[key]}>
              <Action onClick={() => show(key)}>
                {key === "文件安全" ? "查看" : "查看明细"}
              </Action>
            </SettingsRow>
          ))}
        </>
      )}
      {tab === "软件配置" && (
        <>
          <SettingsRow title="版本信息" description="MobileWork V3">
            <Action
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText("MobileWork V3");
                  setCopied(true);
                } catch {
                  show("版本信息");
                }
              }}
            >
              复制版本信息
            </Action>
            {copied && <small role="status">已复制</small>}
          </SettingsRow>
          {toggle("autoLaunch", "开机启动")}
          <SettingsRow
            action
            title="快捷键"
            description="查看当前支持的快捷操作。"
          >
            <Action onClick={() => show("快捷键")}>查看</Action>
          </SettingsRow>
        </>
      )}
      {layer === "添加供应商" && (
        <Modal title={layer} onClose={close}>
          <Field label="供应商名称">
            <Input
              aria-label="供应商名称"
              value={name}
              maxLength={64}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
            />
          </Field>
          <Field label="类型">
            <select
              aria-label="供应商类型"
              value={providerKind}
              onChange={(e) => setProviderKind(e.target.value as ModelProviderKind)}
            >
              {providerKindOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </Field>
          <Field label="API Base URL">
            <Input
              aria-label="API Base URL"
              value={baseUrl}
              maxLength={300}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </Field>
          <Field label="API Key（服务端加密存储）">
            <Input
              aria-label="API Key"
              type="password"
              value={apiKey}
              maxLength={512}
              placeholder="sk-..."
              onChange={(e) => setApiKey(e.target.value)}
            />
          </Field>
          {error && <p role="alert">{error}</p>}
          <div className="team-actions">
            <Action onClick={close}>取消</Action>
            <Action
              primary
              disabled={catalogSave.isPending}
              onClick={() => {
                const value = name.trim();
                if (!value) {
                  setError("请输入供应商名称");
                  return;
                }
                catalogSave.mutate(
                  () =>
                    createModelProvider(workspace.id, {
                      name: value,
                      kind: providerKind,
                      baseUrl: baseUrl.trim() || "https://example.com",
                      apiKey: apiKey.trim(),
                    }),
                  { onSuccess: () => close() },
                );
              }}
            >
              添加
            </Action>
          </div>
        </Modal>
      )}
      {layer === "添加模型" && (
        <Modal title={layer} onClose={close}>
          <Field label="显示名称">
            <Input
              aria-label="显示名称"
              value={name}
              maxLength={64}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
            />
          </Field>
          <Field label="模型 ID">
            <Input
              aria-label="模型 ID"
              value={modelId}
              maxLength={120}
              placeholder="例如 gpt-4o"
              onChange={(e) => setModelId(e.target.value)}
            />
          </Field>
          <Field label="供应商">
            <select
              aria-label="所属供应商"
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
            >
              {catalog.providers.map((provider) => (
                <option key={provider.id} value={provider.id}>{provider.name}</option>
              ))}
            </select>
          </Field>
          {error && <p role="alert">{error}</p>}
          <div className="team-actions">
            <Action onClick={close}>取消</Action>
            <Action
              primary
              disabled={catalogSave.isPending}
              onClick={() => {
                const value = name.trim();
                const id = modelId.trim();
                if (!value) {
                  setError("请输入显示名称");
                  return;
                }
                if (!id) {
                  setError("请输入模型 ID");
                  return;
                }
                if (!providerId) {
                  setError("请选择供应商");
                  return;
                }
                catalogSave.mutate(
                  () =>
                    createModelEntry(workspace.id, {
                      name: value,
                      modelId: id,
                      providerId,
                    }),
                  { onSuccess: () => close() },
                );
              }}
            >
              添加
            </Action>
          </div>
        </Modal>
      )}
      {layer === "移除供应商" && (
        <Modal title={layer} onClose={close}>
          <p>移除供应商「{name}」及其下全部模型？</p>
          <div className="team-actions">
            <Action onClick={close}>取消</Action>
            <Action
              primary
              disabled={catalogSave.isPending}
              onClick={() =>
                catalogSave.mutate(
                  () => deleteModelProvider(workspace.id, targetId),
                  { onSuccess: () => close() },
                )
              }
            >
              确认移除
            </Action>
          </div>
        </Modal>
      )}
      {layer === "移除模型" && (
        <Modal title={layer} onClose={close}>
          <p>移除「{name}」？</p>
          <div className="team-actions">
            <Action onClick={close}>取消</Action>
            <Action
              primary
              disabled={catalogSave.isPending}
              onClick={() =>
                catalogSave.mutate(
                  () => deleteModelEntry(workspace.id, targetId),
                  { onSuccess: () => close() },
                )
              }
            >
              确认移除
            </Action>
          </div>
        </Modal>
      )}
      {info[layer] && (
        <SettingsInfo title={layer} close={close}>
          {info[layer]}
        </SettingsInfo>
      )}
    </>
  );
}
