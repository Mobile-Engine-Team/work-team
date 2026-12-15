import { useRef, useState } from "react";
import { Check, ChevronDown, Folder, Search, UserRoundCheck } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useProjectWorkdir } from "../team/project-workdir";
import type { ComposerScope } from "./schemas";

const permissions = [
  { value: "default", label: "默认权限" },
  { value: "full", label: "完全访问" },
] as const;

export function WorkScopePicker({ value, onChange, projects, loading, error, unavailable, teamHome }: {
  value: ComposerScope;
  onChange: (value: ComposerScope) => void;
  projects: readonly { id: string; title: string }[];
  loading: boolean;
  error: Error | null;
  unavailable: boolean;
  teamHome?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const selected = projects.find(p => p.id === value.projectId);
  const workdir = useProjectWorkdir(value.projectId || undefined);
  const path = workdir.data?.path || "";
  const keyword = query.trim().toLocaleLowerCase();
  const defaultTitle = teamHome ? "全部项目" : "当前协作空间";
  const rows = [{ id: "", title: defaultTitle }, ...projects].filter(p => p.title.toLocaleLowerCase().includes(keyword));
  const handleKeys = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(list.current?.querySelectorAll("button") ?? []);
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) :
      (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  };
  return <div className="wb-composer-scope">
    <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setQuery(""); }}>
      <PopoverTrigger type="button" aria-label="工作空间" title={path || selected?.title} data-unavailable={unavailable || undefined} data-guide-target="scope-project">
        <Folder size={14}/><span>{selected?.title || (unavailable ? "范围不可用" : value.projectId ? "正在加载项目…" : defaultTitle)}</span><ChevronDown size={12}/>
      </PopoverTrigger>
      <PopoverContent className="wb-scope-popup" side="top" align="start" sideOffset={8} initialFocus={search}
        aria-label="选择工作空间" onKeyDown={handleKeys}>
        <label className="wb-scope-search"><Search size={14}/><input ref={search} aria-label="搜索项目" value={query}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/></label>
        <div ref={list} className="wb-scope-options">
          {rows.map(p => <button type="button" key={p.id} aria-pressed={!unavailable && p.id === value.projectId}
            onClick={() => { onChange({ projectId: p.id, permission: value.permission }); setOpen(false); }}>
            <Folder size={14}/><span>{p.title}</span>{!unavailable && p.id === value.projectId && <Check size={14}/>}
          </button>)}
          {error ? <p role="status">项目暂时无法加载</p> : loading ? <p role="status">正在加载项目…</p> : !rows.length ? <p>无匹配项目</p> : null}
        </div>
      </PopoverContent>
    </Popover>
    {!teamHome && <Popover open={permissionOpen} onOpenChange={setPermissionOpen}>
      <PopoverTrigger type="button" aria-label="执行权限" data-guide-target="scope-permission"><UserRoundCheck size={14}/><span>{permissions.find(p => p.value === value.permission)?.label}</span><ChevronDown size={12}/></PopoverTrigger>
      <PopoverContent className="wb-scope-popup wb-permission-popup" side="top" align="start" sideOffset={8} aria-label="选择执行权限">
        <div className="wb-scope-options">{permissions.map(p => <button type="button" key={p.value}
          aria-pressed={p.value === value.permission} disabled={unavailable}
          onClick={() => { onChange({ projectId: value.projectId, permission: p.value }); setPermissionOpen(false); }}>
          <span>{p.label}</span>{p.value === value.permission && <Check size={14}/>}
        </button>)}</div>
        <p>仅保存 Work 请求的选项，不授予额外的团队、工具或设备权限。</p>
      </PopoverContent>
    </Popover>}
    {!teamHome && value.projectId ? <span className="wb-composer-workdir" title={path || "未设置本机工作目录"}>
      {path || "临时目录"}
    </span> : null}
  </div>;
}
