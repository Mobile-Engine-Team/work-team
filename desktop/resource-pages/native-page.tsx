import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { Plus, Upload, AlertCircle } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { PlatformProvider, createDefaultPlatform } from "@/react-app/kernel/platform";
import { MobileWorkAuthProvider, useAuth } from "@/react-app/domains/auth/auth-provider";
import { LocalProvider } from "@/react-app/kernel/local-provider";
import { ServerProvider } from "@/react-app/kernel/server-provider";
import { BootStateProvider } from "@/react-app/shell/boot-state";
import { ReloadCoordinatorProvider } from "@/react-app/shell/reload-coordinator";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { acceptRuntimeConnectionSnapshot } from "@/app/lib/execution-identity";
import { workspaceBootstrap } from "@/app/lib/desktop";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { SkillsTabContent } from "./domains/experts/tabs-skills";
import { ConnectorsTabContent, type ConnectorsView } from "./domains/experts/tabs-connectors";
import {
  downloadAssetInstallPackage,
  downloadConnectorInstallPackage,
  resolveAssetInstallPackageVersion,
} from "@/react-app/domains/shared/assets-api";
import type { ConnectorAssetEntry } from "./domains/connectors/use-connector-assets";
import { resourceAssets } from "./adapters/assets";
import { initLocale } from "@/i18n";
import type { ResourcePageProps } from "./native-page.d.ts";

initLocale();
const platform = createDefaultPlatform();
const noop = async () => {};
const WorkspaceSnapshot = z.object({workspaces:z.array(z.object({id:z.string(),name:z.string(),path:z.string().nullable().transform(value=>value || ""),preset:z.string().default(""),workspaceType:z.enum(["local","remote"]).default("local")})),activeId:z.string().nullable().optional()});

declare global {
  interface Window {
    __WORK_RESOURCES__?: {
      prepare: () => Promise<{ snapshot: unknown }>;
      handoff: (drafts: Record<string, string | null>) => Promise<unknown>;
    };
  }
}

function ResourceProviders({ children }: { children: ReactNode }) {
  return <PlatformProvider value={platform}><TooltipProvider><BootStateProvider><ServerProvider defaultUrl="http://127.0.0.1:4096"><MobileWorkAuthProvider prepareModels={noop}><LocalProvider><ReloadCoordinatorProvider>{children}<Toaster theme="light"/></ReloadCoordinatorProvider></LocalProvider></MobileWorkAuthProvider></ServerProvider></BootStateProvider></TooltipProvider></PlatformProvider>;
}

export function NativeResourcePage(props: ResourcePageProps) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    const start = async () => {
      if (!window.__WORK_RESOURCES__) throw new Error("请从桌面客户端打开资源页面");
      const result = await window.__WORK_RESOURCES__.prepare();
      if (!active) return;
      acceptRuntimeConnectionSnapshot(result.snapshot);
      const snapshot = WorkspaceSnapshot.parse(await workspaceBootstrap());
      if (!active) return;
      const store = useOpenworkStore.getState();
      store.setWorkspaces(snapshot.workspaces);
      store.setActiveWorkspaceId(snapshot.activeId || snapshot.workspaces[0]?.id || null);
      store.setBootstrapping(false);
      setReady(true);
    };
    void start().catch(err => { if (active) setError(err instanceof Error ? err.message : "资源加载失败"); });
    return () => { active = false; };
  }, [attempt]);
  if (error) return <div className="lib-page"><div className="lib-empty"><AlertCircle size={28}/><strong>{error}</strong><button className="lib-primary" onClick={() => setAttempt(n => n + 1)}>重新加载</button></div></div>;
  if (!ready) return <div className="lib-page"><div className="lib-empty" role="status">正在读取资源…</div></div>;
  return <ResourceProviders><ResourceContent key={props.scope + ":" + props.section} {...props}/></ResourceProviders>;
}

async function loadTeamSkill(assetId: string) {
  const version = await resolveAssetInstallPackageVersion(assetId);
  const asset = await downloadAssetInstallPackage(assetId, { version });
  return new File([Uint8Array.from(asset.zipBytes)], asset.filename, { type: "application/zip" });
}

async function loadTeamTool(entry: ConnectorAssetEntry) {
  const version = await resolveAssetInstallPackageVersion(entry.assetId);
  const { server } = await downloadConnectorInstallPackage(entry.assetId, { version });
  const transport = (server?.transport ?? server?.type)?.trim().toLowerCase();
  if (!server?.url || server.command || transport === "sse" || /\/sse(?:[/?#]|$)/i.test(server.url)) {
    throw new Error("此模板未提供团队支持的 HTTPS MCP 连接。");
  }
  // Only carry a literal service address into the team form. Team administrators
  // supply all credentials and choose which operations they intend to allow.
  const url = URL.canParse(server.url) ? new URL(server.url) : undefined;
  const usableUrl = url?.protocol === "https:" && !url.username && !url.password
    && !url.search && !url.hash && !/[{}]/.test(server.url);
  return { name: /^[A-Za-z0-9_-]{1,80}$/.test(entry.preset.id) ? entry.preset.id : "", url: usableUrl ? server.url : "" };
}

function ResourceContent({ section, scope, query, teamInstall }: ResourcePageProps) {
  const personal = scope === "personal";
  const [view, setView] = useState<ConnectorsView>("market");
  const [detailOpen, setDetailOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const create = useRef<((mode?: "create" | "upload") => void) | null>(null);
  const registerCreate = useCallback((open: (mode?: "create" | "upload") => void, state?: { busy: boolean }) => {
    create.current = open;
    setBusy(state?.busy ?? false);
  }, []);
  const auth = useAuth();
  const navigate = useNavigate();
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const replaceIcons = () => {
      for (const image of surface.current?.querySelectorAll("img") || []) {
        const url = new URL(image.getAttribute("src") || "", location.href);
        const asset = url.origin === location.origin ? resourceAssets.get(decodeURIComponent(url.pathname)) : undefined;
        if (asset && image.src !== new URL(asset, location.href).href) image.src = asset;
      }
    };
    replaceIcons();
    const observer = new MutationObserver(replaceIcons);
    observer.observe(surface.current!, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    return () => observer.disconnect();
  }, []);
  return <div ref={surface} className="lib-page resource-native" data-resource-page={section}>
    {personal && !detailOpen && view !== "my-tools" && <div className="v4-library-personal-actions">
      {section === "tools" ? <button className="res-outline" onClick={() => setView("my-tools")}>管理自建工具</button> : <>
        <button className="res-outline" disabled={busy} onClick={() => create.current?.("upload")}><Upload size={14}/>导入技能</button>
        <button className="lib-primary" disabled={busy} onClick={() => create.current?.("create")}><Plus size={14}/>{busy ? "准备中…" : "添加技能"}</button>
      </>}
    </div>}
    {auth.status === "signed-out" && <div className="resource-auth-note">技能与工具和个人办公共用账号。<button onClick={() => navigate("/personal")}>前往个人办公登录</button></div>}
    <div className="resource-native-body" data-mw-module-scroll>
      {section === "skills" ? <SkillsTabContent query={query} fixedView={personal ? "installed" : "market"}
        registerCreate={registerCreate} onDetailOpenChange={setDetailOpen}
        marketActions={teamInstall && (assetId => <button type="button" className="res-outline"
          disabled={teamInstall.pending} onClick={() => teamInstall.skill(() => loadTeamSkill(assetId))}>安装到本团队</button>)}/> :
        <ConnectorsTabContent scope={scope} query={query} view={view} onViewChange={setView}
          marketActions={teamInstall && (entry => <button type="button" className="res-outline"
            disabled={teamInstall.pending} onClick={() => teamInstall.tool(() => loadTeamTool(entry))}>安装到本团队</button>)}/>}
    </div>
  </div>;
}
