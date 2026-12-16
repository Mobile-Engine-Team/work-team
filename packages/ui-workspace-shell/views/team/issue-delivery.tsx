import { useRef, useState, type ReactNode } from "react";
import { Ban, Bot, ClipboardCheck } from "lucide-react";
import { z } from "zod";
import { request } from "../workbench/api";
import { useTeam, useTeamAction, useTeamQuery } from "./client";
import type { Attachment } from "@multica/core/types";
import { FileButton, UploadFiles } from "./task-files";
import { Action, Failure, Modal, Textarea } from "./ui";
import { useBlueprintRunInput } from "./blueprint-run-input";

const deliveryFile = z.object({id:z.string(),name:z.string()});
const reviewSchema = z.object({
  canAcceptAgentOutput:z.boolean().default(false),required:z.boolean(),mustReview:z.boolean(),owner:z.boolean(),canConfigure:z.boolean(),executor:z.boolean(),
  canReopen:z.boolean(),prerequisiteReviewId:z.string().nullable(),prerequisiteReason:z.string(),
  supplement:z.object({id:z.string(),attachments:z.array(deliveryFile),mine:z.boolean()}).nullable(),
  manualReceipts:z.array(z.object({
    id:z.string(),url:z.string().nullable(),attachmentId:z.string().nullable(),filename:z.string().nullable(),
    sentAt:z.string(),senderName:z.string(),
  })).default([]),
  versions:z.array(z.object({
    version:z.number(),attachments:z.array(deliveryFile),
    decision:z.enum(["approved","returned","completed"]).nullable(),
    note:z.string(),submittedAt:z.string(),decidedAt:z.string().nullable(),
    submittedBy:z.string().nullable(),decidedBy:z.string().nullable(),ownerId:z.string().nullable(),configuredBy:z.string().nullable(),
  })),
});

const decisions = {approved:"验收通过",returned:"已打回",completed:"免验收完成"};
type ReviewDecision = "approve" | "confirm_prerequisites" | "reopen";
type ReviewAction = {action:"configure"|"submit"|"reject"|"accept_agent_output";note?:string;required?:boolean}
  | {action:ReviewDecision;prerequisiteReviewId?:string}
  | {action:"request_supplement";requestId:string;attachmentIds:string[]}
  | {action:"confirm_supplement"|"withdraw_supplement";requestId:string};

export function useIssueDelivery(id:string, enabled=true) {
  const {workspace} = useTeam();
  return useTeamQuery(["issue-delivery",id],
    ()=>request(workspace.id,"/issue-delivery/"+id,reviewSchema), enabled);
}

export function IssueReviewSetting({id,status,automated}: {id:string;status:string;automated:boolean}) {
  const {workspace} = useTeam();
  const review = useIssueDelivery(id);
  const change = useTeamAction((required:boolean) =>
    request(workspace.id,"/issue-delivery/"+id,z.object({ok:z.literal(true)}),{action:"configure",required}));
  const locked = automated || !!(review.data?.mustReview && !review.data.required);
  if (!locked && !review.data?.canConfigure) return null;
  return <div className="v4-task-review-setting">
    <label><input type="checkbox" checked={locked || !!review.data?.mustReview}
      disabled={locked || change.isPending || ["in_review","done","cancelled"].includes(status)}
      onChange={event=>change.mutate(event.target.checked)}/>
      {automated ? "AI 执行需负责人验收（不可关闭）" : "需要负责人验收"}
    </label>
    <Failure error={change.error}/>
  </div>;
}

export function IssueDeliveryActions({id,status,hasProject,execution}: {
  id:string;status:string;hasProject:boolean;
  execution?: {executor:string;owner:string;hasRun:boolean;stopping:boolean;error:unknown;onStop?:()=>void};
}) {
  const {workspace} = useTeam();
  const path = "/issue-delivery/"+id;
  const review = useIssueDelivery(id);
  const runInput = useBlueprintRunInput(id, hasProject);
  const [reject,setReject] = useState(false);
  const [decision,setDecision] = useState<{action:ReviewDecision;generation?:string} | null>(null);
  const [note,setNote] = useState("");
  const [supplementOpen,setSupplementOpen] = useState(false);
  const [files,setFiles] = useState<Attachment[]>([]);
  const [uploading,setUploading] = useState(false);
  const [uploadFailed,setUploadFailed] = useState(false);
  const requestId = useRef("");
  const updateFiles = (next:Attachment[]) => {
    setFiles(next);
    requestId.current = crypto.randomUUID();
  };
  const change = useTeamAction(async (input:ReviewAction)=>{
    await request(workspace.id,path,z.object({ok:z.literal(true)}),input);
    setReject(false);
    setDecision(null);
    setNote("");
    if (input.action === "request_supplement") {
      setSupplementOpen(false);
      setFiles([]);
    }
  });
  const data = review.data;
  const supplement = data?.supplement;
  const pending = status==="in_review";
  const generation = data?.prerequisiteReviewId ?? undefined;
  const prerequisiteReason = data?.prerequisiteReason;
  const reviewIntent = (action:ReviewDecision) => {
    change.reset();
    if (action === "approve" && !generation) change.mutate({action});
    else setDecision({action,generation});
  };
  const decisionTitle = decision?.action === "approve" ? "复核前置并验收"
    : decision?.action === "confirm_prerequisites" ? "确认原交付仍有效" : generation ? "重开返工" : "重开任务";
  const canSubmit = data?.executor && (status==="todo" || status==="in_progress");
  const showGeneral = canSubmit || (data?.canReopen && !generation) || (status==="done" && data?.executor && !supplement);
  let stage: ReactNode = null;
  if (execution) stage = <div className="v4-task-execution-card" data-stage="executing">
    <p><Bot size={15}/><span>当前由 <strong>{execution.executor}</strong> 执行中（提交产出后将进入「待验收」，由负责人 <strong>{execution.owner}</strong> 确认）</span></p>
    <div className="v4-task-stage-actions">
      <Action disabled={!data?.canAcceptAgentOutput || change.isPending}
        title={!data?.owner ? "仅任务负责人可接收交付" : execution.hasRun ? "请等待本轮运行结束，或先中止运行" : !data?.canAcceptAgentOutput ? "暂无可接收的最新智能体产出，或前置条件未就绪" : undefined}
        onClick={()=>change.mutate({action:"accept_agent_output"})}>接收最新产出并进入待验收</Action>
      <Action disabled={!execution.onStop || execution.stopping} title={!execution.hasRun ? "当前没有可中止的运行" : undefined}
        onClick={execution.onStop}><Ban size={14}/>中止运行</Action>
    </div>
    <Failure error={execution.error}/>
  </div>;
  return <section className="v4-issue-review" data-pending={pending} aria-label="任务交付与验收">
    {stage}
    {(pending || showGeneral) && <div className="v4-issue-review-actions">
      <strong><ClipboardCheck size={15}/>{pending ? data?.mustReview && !data.required ? "智能体交付物待验收（AI 执行需负责人验收）" : "交付物待验收" : "交付与验收"}</strong>
      {pending && <p>执行者已提交交付物，等待负责人验收确认。</p>}
      {data?.executor && (status==="todo" || status==="in_progress") && <Action primary disabled={change.isPending}
        onClick={()=>change.mutate({action:"submit"})}>{data.mustReview || generation ? "提交待验收" : "提交完成"}</Action>}
      {data?.canReopen && !generation && <Action disabled={change.isPending} onClick={()=>reviewIntent("reopen")}>重开任务</Action>}
      {status==="done" && data?.executor && !supplement && <Action disabled={change.isPending}
        onClick={()=>{change.reset();setSupplementOpen(true);}}>申请补件</Action>}
      {data?.owner && pending && <>
        <Action disabled={change.isPending} onClick={()=>{change.reset();setNote("");setReject(true);}}>打回</Action>
        <Action primary disabled={change.isPending || !!prerequisiteReason} onClick={()=>reviewIntent("approve")}>{generation ? "复核并验收" : "验收通过"}</Action>
      </>}
    </div>}
    {runInput.data?.changedAt && <div className="v4-issue-review-actions" role="status">
      <strong>任务说明已变更</strong>
      <span>本轮运行使用锁定的说明与交付标准。验收前请核对变更。</span>
    </div>}
    {(generation || prerequisiteReason) && <div className="v4-issue-review-actions">
      {generation && <strong>前置已变更待复核</strong>}
      {prerequisiteReason && <span>{prerequisiteReason}</span>}
      {status==="done" && data?.owner && generation && <>
        <Action disabled={change.isPending || !!prerequisiteReason} onClick={()=>reviewIntent("confirm_prerequisites")}>确认原交付仍有效</Action>
        <Action disabled={change.isPending || !!prerequisiteReason} onClick={()=>reviewIntent("reopen")}>重开返工</Action>
      </>}
    </div>}
    <Failure error={review.error || change.error} retry={()=>void review.refetch()}/>
    {supplement && <div className="v4-issue-review-actions">
      <span>交付补件待确认</span>
      {supplement.attachments.map(file=><FileButton key={file.id} file={{id:file.id,filename:file.name}}/>)}
      {supplement.mine && <Action disabled={change.isPending} onClick={()=>change.mutate({
        action:"withdraw_supplement",requestId:supplement.id,
      })}>撤回申请</Action>}
      {data?.owner && <Action primary disabled={change.isPending} onClick={()=>change.mutate({
        action:"confirm_supplement",requestId:supplement.id,
      })}>确认补件</Action>}
    </div>}
    {decision && <Modal title={decisionTitle} onClose={()=>!change.isPending && setDecision(null)}>
      <p>{decision.action === "reopen" ? "任务将回到进行中，已有交付与验收记录会保留。"
        : "核对前置最新交付，确认本任务的交付仍然有效。"}</p>
      <Failure error={change.error}/>
      <div className="team-actions">
        <Action disabled={change.isPending} onClick={()=>setDecision(null)}>取消</Action>
        <Action primary disabled={change.isPending || decision.generation !== generation}
          onClick={()=>change.mutate({action:decision.action,prerequisiteReviewId:decision.generation})}>{decisionTitle}</Action>
      </div>
    </Modal>}
    {reject && <Modal title="打回交付" onClose={()=>!change.isPending && setReject(false)}>
      <Textarea value={note} aria-label="打回意见" maxLength={2000} onChange={event=>setNote(event.target.value)}/>
      <Failure error={change.error}/>
      <div className="team-actions">
        <Action disabled={change.isPending} onClick={()=>setReject(false)}>取消</Action>
        <Action primary disabled={change.isPending || !note.trim()} onClick={()=>change.mutate({action:"reject",note})}>确认打回</Action>
      </div>
    </Modal>}
    {supplementOpen && <Modal title="申请补件" onClose={()=>!change.isPending && setSupplementOpen(false)}>
      <UploadFiles presentation="task-composer" buttonLabel="上传补件" files={files} onChange={updateFiles}
        maxFiles={12} onPendingChange={setUploading} onFailureChange={setUploadFailed} disabled={change.isPending}/>
      <Failure error={change.error}/>
      <div className="team-actions">
        <Action disabled={change.isPending} onClick={()=>setSupplementOpen(false)}>取消</Action>
        <Action primary disabled={change.isPending || uploading || uploadFailed || !files.length}
          onClick={()=>change.mutate({action:"request_supplement",requestId:requestId.current,attachmentIds:files.map(file=>file.id)})}>
          提交补件申请
        </Action>
      </div>
    </Modal>}
  </section>;
}

export function IssueDeliveryHistory({data,pending,memberName}: {
  data: z.infer<typeof reviewSchema> | undefined;
  pending: boolean;
  memberName: (id: string) => string;
}) {
  if (!data?.versions.length) return null;
  return <details className="v4-task-deliverables" open={pending}>
      <summary>版本与验收记录（{data.versions.length}）</summary>
      <ol className="v4-issue-versions">
        {data.versions.map(row=><li key={row.version}>
          <strong>v{row.version} · {row.decision ? decisions[row.decision] : "待验收"}</strong>
          <time dateTime={row.submittedAt}>{new Date(row.submittedAt).toLocaleString("zh-CN")}</time>
          {!!row.attachments.length && <p>{row.attachments.map(file=>file.name).join("、")}</p>}
          {(row.submittedBy || row.ownerId || row.configuredBy || row.decidedBy) && <p>
            {[
              row.submittedBy && `提交人：${memberName(row.submittedBy)}`,
              row.ownerId && `负责人：${memberName(row.ownerId)}`,
              row.configuredBy && `验收设置人：${memberName(row.configuredBy)}`,
              row.decidedBy && row.decision !== "completed" && `确认人：${memberName(row.decidedBy)}`,
            ].filter(Boolean).join(" · ")}
          </p>}
          {row.note && <p>{row.note}</p>}
        </li>)}
      </ol>
    </details>;
}
