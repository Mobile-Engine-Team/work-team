import {useQuery,useMutation,useQueryClient} from "@tanstack/react-query";
import {z} from "zod";
import {useTeam} from "./client";
import {request} from "../workbench/api";
import { Radar } from "lucide-react";

const ResponseMode = z.object({active:z.boolean()});

/** Shared server state: failed writes never masquerade as enabled mode. */
export function useActiveMode(scope: string) {
  const {workspace,user}=useTeam();
  const [kind,id]=scope.split(":");
  const client=useQueryClient();
  const key=["team",workspace.id,"response-mode",user.id,kind,id];
  const query=useQuery({queryKey:key,queryFn:()=>request(workspace.id,`/response-mode/${kind}/${id}`,ResponseMode),enabled:!!id,refetchInterval:5000,retry:false});
  const write=useMutation({mutationFn:()=>request(workspace.id,`/response-mode/${kind}/${id}`,ResponseMode,{active:!query.data?.active},"PUT"),onSuccess:value=>client.setQueryData(key,value),onError:error=>window.alert(error instanceof Error?error.message:"响应模式未保存，请重试")});
  const toggle=()=>{if(query.isError){void query.refetch();window.alert("响应模式尚未读取，请稍后重试");return;}if(!query.isPending&&!write.isPending)write.mutate();};
  return [query.data?.active??false,toggle] as const;
}

export function activeModeHint(active: boolean) {
  return active
    ? "主动模式已开：智能体按消息内容自行判断是否回复，无需 @"
    : "主动模式已关：仅 @ 智能体，或回复该智能体消息时才会触发";
}

export function ActiveModeToggle({
  active,
  onToggle,
  compact = false,
  disabled = false,
}: {
  active: boolean;
  onToggle: () => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className={"mw-active-mode" + (compact ? " is-compact" : "") + (active ? " is-on" : "")}
      aria-checked={active}
      aria-label={active ? "关闭主动模式" : "开启主动模式"}
      title={activeModeHint(active)}
      data-guide-target="active-mode"
      disabled={disabled}
      onClick={onToggle}
    >
      <span className="mw-active-mode-glyph" aria-hidden="true">
        <Radar size={compact ? 13 : 14} strokeWidth={2.2} />
        {active && <i className="mw-active-mode-pulse" />}
      </span>
      <span className="mw-active-mode-copy">
        <strong>主动模式</strong>
        {!compact && (
          <small>{active ? "智能体自主判断回复" : "需 @ 或回复才触发"}</small>
        )}
      </span>
      <span className="mw-active-mode-track" aria-hidden="true">
        <i />
      </span>
    </button>
  );
}
