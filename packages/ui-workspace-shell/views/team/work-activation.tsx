import type {ReactNode} from "react";
import {useQuery,useMutation} from "@tanstack/react-query";
import {Bot,CheckCircle2,Circle} from "lucide-react";
import {z} from "zod";
import {request} from "../workbench/api";
import {useTeam} from "./client";
import {Action,Failure} from "./ui";

const status=z.object({executor:z.boolean(),model:z.boolean(),manage:z.boolean(),bound:z.boolean(),ready:z.boolean(),verified:z.boolean()});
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
        [state?.executor,"安装执行器",state?.executor?"已检测到可执行的 Mobile Coder。":"请部署管理员在 API 所在机器登记可信任的 Mobile Coder。"],
        [state?.model,"连接托管模型",state?.model?"托管模型已配置，下一步将检查真实响应。":"需要服务端模型配置。不要将密钥发到聊天或粘贴到此页面。"],
        [false,"验证真实对话",verify.isPending?"正在等待 Work 返回一次性校验码…":"只发送随机校验码，不读取团队内容。"]].map(([done,title,description])=><article key={String(title)}>{done?<CheckCircle2 size={18}/>:<Circle size={18}/>}<div><strong>{title}</strong><p>{description}</p></div></article>)}
    </div>
    {state?.manage && !state.ready && <details className="activation-guide" open>
      <summary>部署与绑定指南</summary>
      {!state.bound && <p>未检测到团队专属节点。请部署管理员确认团队数据库已迁移、内置 Work 未归档；不要将个人设备当作托管节点。</p>}
      <p>源码部署时，在服务主机的项目根目录运行缺少的步骤。已内置执行器的安装包可跳过登记。仅使用与主机架构匹配的官方构建。</p>
      {!state.executor && <pre>./scripts/deploy executor /绝对路径/mobile-coder</pre>}
      {!state.model && <><pre>./scripts/deploy model</pre><p>在终端按提示输入密钥，不要把密钥写进命令行。</p></>}
      <p>在维护窗口重启对应的 API 服务，然后点击「重新检测」。系统将自动核对当前团队的绑定，无需关联个人机器。</p>
    </details>}
    <Failure error={read.error||verify.error}/>
    <div className="team-actions"><Action onClick={()=>void read.refetch()}>重新检测</Action>{state?.manage&&<Action primary disabled={!state.ready||verify.isPending} onClick={()=>verify.mutate()}>{verify.isPending?"验证中…":"验证并进入团队"}</Action>}</div>
  </section></div>;
}
