import type {ReactNode} from "react";
import {useQuery,useMutation} from "@tanstack/react-query";
import {Bot,CheckCircle2,Circle} from "lucide-react";
import {z} from "zod";
import {request} from "../workbench/api";
import {useTeam} from "./client";
import {Action,Failure} from "./ui";

const status=z.object({
  executor:z.boolean(),
  model:z.boolean(),
  manage:z.boolean(),
  bound:z.boolean(),
  ready:z.boolean(),
  verified:z.boolean(),
  executor_detail:z.string().optional().default(""),
});

function executorHint(state:{executor:boolean;executor_detail:string}|undefined){
  if(!state) return "正在检测 Mobile Coder…";
  if(state.executor) return "已检测到与当前 API 架构匹配的 Mobile Coder。";
  if(state.executor_detail) return state.executor_detail;
  return "请在 API 所在机器登记与容器/主机架构一致的 Mobile Coder。";
}

export function WorkActivation({children}:{children:ReactNode}) {
  const {workspace,user}=useTeam();
  const read=useQuery({queryKey:["team",workspace.id,user.id,"activation"],queryFn:()=>request(workspace.id,"/activation",status),
    refetchInterval:q=>q.state.data?.verified?60000:5000});
  const verify=useMutation({mutationFn:()=>request(workspace.id,"/activation",status,{}),onSuccess:()=>read.refetch()});
  const state=read.data;
  if(state?.verified) return children;
  return <div className="team-content"><section className="team-welcome work-activation">
    <Bot size={32}/><h1>连接团队助手 Work</h1>
    <p>{workspace.name} · {state ? state.manage?"完成运行验证后，团队成员即可进入工作区。":"等待团队管理员完成验证，完成后将自动进入。":"正在检查团队运行环境…"}</p>
    <div className="work-activation-steps">
      {[[state?.bound,"绑定团队运行时","创建团队时自动绑定专属托管节点，无需使用个人设备。"],
        [state?.executor,"安装执行器",executorHint(state)],
        [state?.model,"连接托管模型",state?.model?"托管模型已配置，下一步将检查真实响应。":"需要服务端模型配置。不要将密钥发到聊天或粘贴到此页面。"],
        [false,"验证真实对话",verify.isPending?"正在等待 Work 返回一次性校验码…":"只发送随机校验码，不读取团队内容。"]].map(([done,title,description])=><article key={String(title)}>{done?<CheckCircle2 size={18}/>:<Circle size={18}/>}<div><strong>{title}</strong><p>{description}</p></div></article>)}
    </div>
    {state?.manage && !state.ready && <details className="activation-guide" open>
      <summary>部署与绑定指南</summary>
      {!state.bound && <p>未检测到团队专属节点。请部署管理员确认团队数据库已迁移、内置 Work 未归档；不要将个人设备当作托管节点。</p>}
      <p>团队 Work 跑在服务端 API 进程内。执行器必须是与 API/Docker 相同 CPU 架构的 Linux Mobile Coder；仅存在、可执行不够，架构不对会在检测阶段直接标红，而不会假绿后验证 503。</p>
      {!state.executor && <>
        <p>在仓库根目录登记匹配架构的执行器（脚本会核对 Docker/主机架构）：</p>
        <pre>./scripts/prepare-hosted-runner /绝对路径/linux-匹配架构-mobile-coder</pre>
        <p>也可显式指定目标架构，例如 Apple Silicon 本机 Docker：</p>
        <pre>./scripts/prepare-hosted-runner --arch arm64 /绝对路径/mobile-coder-linux-arm64</pre>
      </>}
      {!state.model && <><pre>./scripts/deploy model</pre><p>在终端按提示输入密钥，不要把密钥写进命令行。</p></>}
      <p>私有环境文件设置 <code>WORKTEAM_HOSTED_RUNNER_DIR</code> 后，用 <code>team-work.compose.yaml</code> 重启 API，再点「重新检测」。系统会自动核对当前团队绑定，无需关联个人机器。</p>
    </details>}
    <Failure error={read.error||verify.error}/>
    <div className="team-actions"><Action onClick={()=>void read.refetch()}>重新检测</Action>{state?.manage&&<Action primary disabled={!state.ready||verify.isPending} onClick={()=>verify.mutate()}>{verify.isPending?"验证中…":"验证并进入团队"}</Action>}</div>
  </section></div>;
}
