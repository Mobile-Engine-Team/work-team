/** @jsxImportSource react */
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FolderOpen, Search } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatBytes } from "@/app/utils";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { ArtifactIcon } from "../session/artifacts/artifact-icon";
import { ArtifactPanelView } from "../session/artifacts/artifact-panel";
import type { OpenTarget, OpenTargetPreview } from "../session/artifacts/open-target";
import { useAllFiles, type FileWorkspaceGroup } from "./use-all-files";

const SECONDARY = "rgba(54,59,100,0.60)";

const PREVIEW_TYPE_LABEL: Record<string, string> = {
  html: "网站",
  markdown: "文档",
  text: "文本",
  sheet: "表格",
  slides: "演示",
  document: "文档",
  image: "图片",
  pdf: "PDF",
};

function typeLabel(p: OpenTargetPreview): string {
  return PREVIEW_TYPE_LABEL[p] ?? "文件";
}

function relativeTime(ts?: number): string {
  if (!ts) return "—";
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m}分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

type ActiveFile = {
  target: OpenTarget;
  workspaceId: string;
  serverWorkspaceId: string;
  workspaceRoot: string;
  sessionId: string;
  client: OpenworkServerClient;
  isRemote: boolean;
};

export function FilesPage() {
  const { groups, loading } = useAllFiles();
  const [tab, setTab] = useState<"results" | "cloud">("results");
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | OpenTargetPreview>("all");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<ActiveFile | null>(null);

  const availableTypes = useMemo(() => {
    const set = new Set<OpenTargetPreview>();
    for (const g of groups) for (const s of g.sessions) for (const f of s.files) set.add(f.preview);
    return Array.from(set);
  }, [groups]);

  const totalFiles = useMemo(
    () => groups.reduce((n, g) => n + g.sessions.reduce((m, s) => m + s.files.length, 0), 0),
    [groups],
  );

  const matchFile = (f: OpenTarget, sessionTitle: string, wsName: string) => {
    if (typeFilter !== "all" && f.preview !== typeFilter) return false;
    if (!query.trim()) return true;
    const hay = `${f.name}${sessionTitle}${wsName}`.toLowerCase();
    return hay.includes(query.toLowerCase());
  };

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openFile = (g: FileWorkspaceGroup, f: OpenTarget, sessionId: string) =>
    setActive({
      target: f,
      workspaceId: g.workspaceId,
      serverWorkspaceId: g.serverWorkspaceId,
      workspaceRoot: g.workspaceRoot,
      sessionId,
      client: g.client,
      isRemote: g.isRemote,
    });

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div className="relative flex h-full w-full overflow-hidden bg-white dark:bg-dls-surface">
        <div className="min-w-0 flex-1 overflow-y-auto px-10 pb-16 pt-[30px]">
          {/* Header */}
          <div className="mb-5">
            <h1 className="text-[24px] font-bold leading-8 text-[#363B64] dark:text-dls-text">我的文件</h1>
            <p className="mt-1 text-[14px] leading-5" style={{ color: SECONDARY }}>
              快捷查看任务成果，上传到云端网盘开启跨端同步。
            </p>
          </div>

          {/* Tabs */}
          <div className="mb-4 flex items-center gap-6 border-b border-[#EBEDF0] dark:border-dls-border">
            {([
              ["results", "任务成果"],
              ["cloud", "云端网盘"],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={cn(
                  "relative -mb-px border-b-2 px-1 pb-2.5 text-sm font-medium transition-colors",
                  tab === k ? "border-[#363B64] text-[#363B64] dark:text-dls-text" : "border-transparent text-[#86909C] dark:text-dls-secondary hover:text-[#363B64]",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "cloud" ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center gap-2 text-center text-sm" style={{ color: SECONDARY }}>
              <FolderOpen className="size-8 text-[#C9CDD4]" />
              <p>云端网盘未接入。任务成果在「任务成果」标签下查看。</p>
            </div>
          ) : (
            <>
              {/* Filters */}
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
                  className="rounded-lg border border-[#E5E6EB] dark:border-dls-border bg-white dark:bg-dls-surface px-3 py-2 text-sm text-[#363B64] dark:text-dls-text outline-none"
                >
                  <option value="all">全部类型</option>
                  {availableTypes.map((p) => (
                    <option key={p} value={p}>
                      {typeLabel(p)}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-2 rounded-lg border border-[#E5E6EB] dark:border-dls-border bg-white dark:bg-dls-surface px-3 py-2">
                  <Search className="size-4 text-[#C9CDD4]" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索文件、任务或工作空间"
                    className="w-64 bg-transparent text-sm text-[#363B64] dark:text-dls-text outline-none placeholder:text-[#C9CDD4]"
                  />
                </div>
              </div>

              {/* Table header */}
              <div className="grid grid-cols-[minmax(0,1fr)_100px_140px_120px_90px] gap-3 border-b border-[#EBEDF0] dark:border-dls-border px-3 py-2 text-xs font-medium" style={{ color: SECONDARY }}>
                <span>名称</span>
                <span>类型</span>
                <span>更新人</span>
                <span>更新时间</span>
                <span className="text-right">大小</span>
              </div>

              {loading && groups.length === 0 ? (
                <div className="py-16 text-center text-sm" style={{ color: SECONDARY }}>加载中…</div>
              ) : totalFiles === 0 ? (
                <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 text-center text-sm" style={{ color: SECONDARY }}>
                  <FolderOpen className="size-8 text-[#C9CDD4]" />
                  <p>还没有任务产物。完成一个任务后，生成的文件会出现在这里。</p>
                </div>
              ) : (
                <div className="mt-1">
                  {groups.map((g) => {
                    const wsName = g.workspace.name || g.workspaceId;
                    const wsCollapsed = collapsed.has(`ws:${g.workspaceId}`);
                    const visibleSessions = g.sessions
                      .map((s) => ({ s, files: s.files.filter((f) => matchFile(f, s.title, wsName)) }))
                      .filter((x) => x.files.length > 0);
                    if (visibleSessions.length === 0) return null;
                    const wsFileCount = visibleSessions.reduce((n, x) => n + x.files.length, 0);
                    return (
                      <div key={g.workspaceId} className="mb-1">
                        <button
                          type="button"
                          onClick={() => toggle(`ws:${g.workspaceId}`)}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
                        >
                          {wsCollapsed ? <ChevronRight className="size-4 text-[#86909C] dark:text-dls-secondary" /> : <ChevronDown className="size-4 text-[#86909C] dark:text-dls-secondary" />}
                          <span className="font-medium text-[#363B64] dark:text-dls-text">{wsName}</span>
                          <span className="rounded bg-[#F2F3F5] px-2 py-0.5 text-xs text-[#86909C] dark:text-dls-secondary">{visibleSessions.length} 个任务</span>
                          <span className="text-xs text-[#C9CDD4]">· {wsFileCount} 个文件</span>
                        </button>
                        {!wsCollapsed
                          ? visibleSessions.map(({ s, files }) => (
                              <div key={s.sessionId} className="ml-2">
                                <div className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-[#1D2129] dark:text-dls-text">
                                  <span className="text-base">🗂️</span>
                                  {s.title}
                                </div>
                                {files.map((f) => (
                                  <button
                                    key={f.id}
                                    type="button"
                                    onClick={() => openFile(g, f, s.sessionId)}
                                    className="grid w-full grid-cols-[minmax(0,1fr)_100px_140px_120px_90px] items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-[#F7F8FA] dark:hover:bg-dls-hover"
                                  >
                                    <span className="flex min-w-0 items-center gap-2.5 pl-6">
                                      <ArtifactIcon type={f.preview} className="size-4 shrink-0 text-[#0052D9]" />
                                      <span className="truncate text-[#1D2129] dark:text-dls-text">{f.name}</span>
                                    </span>
                                    <span className="text-[#86909C] dark:text-dls-secondary">{typeLabel(f.preview)}</span>
                                    <span className="truncate text-[#86909C] dark:text-dls-secondary">—</span>
                                    <span className="text-[#86909C] dark:text-dls-secondary">{relativeTime(f.updatedAt ?? s.updatedAt)}</span>
                                    <span className="text-right text-[#86909C] dark:text-dls-secondary">{typeof f.size === "number" ? formatBytes(f.size) : "—"}</span>
                                  </button>
                                ))}
                              </div>
                            ))
                          : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Right drawer: workbench panel rendering the file content */}
        {active ? (
          <>
            <div className="absolute inset-0 z-40 bg-black/30" onClick={() => setActive(null)} />
            <div className="absolute right-0 top-0 z-50 flex h-full w-[min(560px,90vw)] flex-col border-l border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface shadow-[-8px_0_24px_rgba(0,0,0,0.08)]">
              <FileDrawerContent active={active} onClose={() => setActive(null)} />
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function FileDrawerContent({ active, onClose }: { active: ActiveFile; onClose: () => void }) {
  return (
    <ArtifactPanelView
      client={active.client}
      workspaceId={active.workspaceId}
      serverWorkspaceId={active.serverWorkspaceId}
      workspaceRoot={active.workspaceRoot}
      isRemoteWorkspace={active.isRemote}
      sessionId={active.sessionId}
      target={active.target}
      onClose={onClose}
    />
  );
}
