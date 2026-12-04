import { useState } from "react";
import { SettingsInfo, SettingsRow } from "./settings-row";
import { readTeamDaemon } from "./desktop";
import { z } from "zod";
import { useTeamAction, useTeamQuery } from "./client";
import { Action, Field, Failure, Input, Modal } from "./ui";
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
  guard: z.boolean(),
  fileProtection: z.boolean(),
  modelProtection: z.boolean(),
  autoLaunch: z.boolean(),
  daemonAutoStart: z.boolean(),
  daemonAutoStop: z.boolean(),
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
  const device = useDevicePreferences();
  const daemon = useTeamQuery(["daemon-diagnostics"], () => readTeamDaemon(true), tab === "守护进程");
  const [layer, setLayer] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const save = useTeamAction(async (patch: Partial<Settings>) => {
    if (!device.data) throw Error("设备偏好尚未读取");
    await operation("save", { ...device.data, ...patch });
    await device.refetch();
    if (patch.models) setLayer("");
  });
  const settings = device.data;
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
  const close = () => setLayer("");
  return (
    <>
      <Failure error={device.error || save.error} />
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
        <>
          <SettingsRow
            title="本地模型样例"
            description="管理显示名称。内置 Work 可在智能体设置中选择运行时和模型。"
          >
            <Action
              onClick={() => {
                setName("");
                show("添加模型");
              }}
            >
              添加模型
            </Action>
          </SettingsRow>
          {toggle("modelProtection", "模型安全防护")}
          <h3>已保存样例</h3>
          {!settings.models.length && <p>暂无模型样例</p>}
          {settings.models.map((value) => (
            <SettingsRow key={value} title={value} description="本地样例">
              <Action
                onClick={() => {
                  setName(value);
                  show("移除模型");
                }}
              >
                移除 {value}
              </Action>
            </SettingsRow>
          ))}
        </>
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
            <div className="mw-daemon-setting"><div><strong>CLI 状态</strong><p>{diagnostics ? diagnostics.cliAvailable ? `workteam CLI 已就绪${diagnostics.cliVersion ? ` · ${diagnostics.cliVersion}` : ""}` : "本机执行端未提供 workteam CLI。" : daemon.error ? "无法读取 CLI 状态。" : "正在检查…"}</p></div></div>
          </div>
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
      {layer === "添加模型" && (
        <Modal title={layer} onClose={close}>
          <Field label="样例名称">
            <Input
              aria-label="样例名称"
              value={name}
              maxLength={64}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
            />
          </Field>
          {error && <p role="alert">{error}</p>}
          <Failure error={save.error} />
          <div className="team-actions">
            <Action onClick={close}>取消</Action>
            <Action
              primary
              disabled={save.isPending}
              onClick={() => {
                const value = name.trim();
                if (!value) {
                  setError("请输入模型样例名称");
                  return;
                }
                if (
                  settings.models.some(
                    (m) => m.toLowerCase() === value.toLowerCase(),
                  )
                ) {
                  setError("模型样例名称重复");
                  return;
                }
                save.mutate({ models: [...settings.models, value] });
              }}
            >
              添加
            </Action>
          </div>
        </Modal>
      )}
      {layer === "移除模型" && (
        <Modal title={layer} onClose={close}>
          <p>移除「{name}」？</p>
          <Failure error={save.error} />
          <div className="team-actions">
            <Action onClick={close}>取消</Action>
            <Action
              primary
              disabled={save.isPending}
              onClick={() =>
                save.mutate({
                  models: settings.models.filter((m) => m !== name),
                })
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
