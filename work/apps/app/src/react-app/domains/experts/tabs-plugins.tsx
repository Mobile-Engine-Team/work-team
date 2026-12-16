/** @jsxImportSource react */
import { useMemo, useState } from "react";

import { cn } from "@/lib/utils";
import { CardButton, SectionHeading, StatusBadge, WorkspaceSearch, WSToggle, type StatusTone } from "./workspace-ui";
import { CardGrid } from "../shared/card-grid";

/**
 * 插件 tab — prototype-only surface (mock-first). 我的插件 lists installed
 * plugins with health status + enable toggle; 插件中心 recommends installable
 * plugins. No live backend yet; state is local to the session.
 */

type MyPlugin = {
  id: string;
  name: string;
  subtitle: string;
  status: { tone: StatusTone; label: string };
  enabled: boolean;
};

const INITIAL_PLUGINS: MyPlugin[] = [
  { id: "pm-pack", name: "产品经理能力包", subtitle: "已启用 · 个人本地空间 + 团队共享空间", status: { tone: "running", label: "运行中" }, enabled: true },
  { id: "skill-hub", name: "Skill Hub 扩展包", subtitle: "插件市场来源 · 统一技能索引", status: { tone: "installed", label: "已安装" }, enabled: true },
  { id: "policy-check", name: "策略巡检插件", subtitle: "策略巡检插件 · 最近失败 1 次", status: { tone: "error", label: "异常" }, enabled: false },
  { id: "figma-bridge", name: "设计协同插件", subtitle: "需要重新授权 · Figma / 云盘连接", status: { tone: "reconnect", label: "待重连" }, enabled: false },
];

type RecommendPlugin = { id: string; name: string; description: string; gradient: string };

const RECOMMENDED: RecommendPlugin[] = [
  { id: "space-publish", name: "空间发布助手", description: "管理多空间发布、策略同步、调用统计与资源配额。", gradient: "linear-gradient(135deg, #1890FF 0%, #45A6FF 100%)" },
  { id: "knowledge-inspect", name: "知识同步巡检器", description: "自动巡检知识中心、连接器状态和专家调用日志。", gradient: "linear-gradient(135deg, #995DFF 0%, #D6C2FF 100%)" },
  { id: "office-config", name: "办公系统配置包", description: "统一配置企业内办公系统、第三方办公系统和开放 MCP 服务。", gradient: "linear-gradient(135deg, #2BD7A1 0%, #6EFDD1 100%)" },
];

export function PluginsTabContent() {
  const [plugins, setPlugins] = useState<MyPlugin[]>(INITIAL_PLUGINS);
  const [installed, setInstalled] = useState<string[]>([]);
  const [query, setQuery] = useState("");

  const installedCount = plugins.filter((p) => p.enabled).length + 10;

  const toggle = (id: string, next: boolean) =>
    setPlugins((prev) => prev.map((p) => (p.id === id ? { ...p, enabled: next } : p)));

  const q = query.trim().toLowerCase();
  const recommended = useMemo(
    () => RECOMMENDED.filter((r) => !q || `${r.name}${r.description}`.toLowerCase().includes(q)),
    [q],
  );

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4">
        <SectionHeading title="我的插件" hint={`${installedCount} 已安装`} />
        <CardGrid>
          {plugins.map((p) => (
            <div key={p.id} className="flex flex-col gap-3 rounded-lg border border-[var(--mw-gray-7)] bg-[var(--mw-workspace-card)] p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]">{p.name}</span>
                  <StatusBadge tone={p.status.tone}>{p.status.label}</StatusBadge>
                </div>
                <WSToggle checked={p.enabled} onChange={(v) => toggle(p.id, v)} />
              </div>
              <p className="line-clamp-1 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{p.subtitle}</p>
            </div>
          ))}
        </CardGrid>
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SectionHeading title="插件中心" hint={`推荐 ${RECOMMENDED.length} · 支持搜索后添加`} />
          <WorkspaceSearch value={query} onChange={setQuery} />
        </div>
        <CardGrid>
          {recommended.map((r) => {
            const isInstalled = installed.includes(r.id);
            return (
              <div key={r.id} className="flex flex-col overflow-hidden rounded-lg border border-[var(--mw-gray-7)] bg-[var(--mw-workspace-card)]">
                <div className="h-[72px] w-full opacity-90" style={{ background: r.gradient }} />
                <div className="flex flex-1 flex-col gap-3 p-5">
                  <div className="text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]">{r.name}</div>
                  <p className="line-clamp-2 min-h-[44px] text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{r.description}</p>
                  <div>
                    <CardButton
                      tone={isInstalled ? "muted" : "brand"}
                      onClick={() => setInstalled((prev) => (isInstalled ? prev.filter((x) => x !== r.id) : [...prev, r.id]))}
                    >
                      {isInstalled ? "已安装" : "安装"}
                    </CardButton>
                  </div>
                </div>
              </div>
            );
          })}
          {recommended.length === 0 ? (
            <div className={cn("col-span-full flex min-h-[120px] items-center justify-center text-[14px] text-[var(--mw-gray-3)]")}>
              插件中心暂无匹配结果
            </div>
          ) : null}
        </CardGrid>
      </section>
    </div>
  );
}
