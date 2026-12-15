import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { z } from "zod";
import { request } from "../workbench/api";
import { actionInboxKey } from "./action-inbox";
import { teamApi } from "./client";
import { Failure } from "./ui";

const confirmationSchema = z.object({
  issueId: z.string().nullable(),
  destination: z.string(),
  summary: z.string(),
  serviceAccount: z.string(),
  expiresAt: z.string(),
  state: z.enum(["pending", "approved", "rejected", "expired", "withdrawn", "executing", "sent", "failed"]),
  canDecide: z.boolean(),
  canSendManually: z.boolean(),
  manual: z.boolean(),
  manualDraft: z.string().nullable(),
  receiptUrl: z.string().nullable(),
  receiptAttachmentId: z.string().nullable(),
});
const decisionSchema = z.object({ ok: z.literal(true) });
const labels = {
  pending: "等待人工确认", approved: "已确认", rejected: "已拒绝", expired: "已过期",
  withdrawn: "已撤回", executing: "正在外发", sent: "已外发", failed: "外发未确认",
};
const screenshotTypes = ["image/png", "image/jpeg", "image/webp"];

export function TeamMcpConfirmationCard({ workspaceId, userId, confirmationId }: {
  workspaceId: string;
  userId: string;
  confirmationId: string;
}) {
  const client = useQueryClient();
  const [receiptUrl, setReceiptUrl] = useState("");
  const [screenshot, setScreenshot] = useState<File>();
  const [copyStatus, setCopyStatus] = useState("");
  const staged = useRef<{ file: File; id: string }>(null);
  const path = "/team-mcp-confirmations/" + confirmationId;
  const key = ["team", "team-mcp-confirmation", workspaceId, userId, confirmationId] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: () => request(workspaceId, path, confirmationSchema),
    refetchInterval: 5000,
    gcTime: 0,
    retry: false,
  });
  const decide = useMutation({
    mutationFn: async (decision: "approve" | "reject" | "manual" | "receipt") => {
      if (decision !== "receipt") return request(workspaceId, path, decisionSchema, { decision }, "POST");
      if (!screenshot) return request(workspaceId, path, decisionSchema, { decision, receiptUrl: receiptUrl.trim() }, "POST");
      if (!screenshotTypes.includes(screenshot.type)) throw new Error("请选择 PNG、JPEG 或 WebP 截图");
      if (staged.current?.file !== screenshot) {
        const { id } = await teamApi.uploadFile(screenshot, { workspaceId });
        staged.current = { file: screenshot, id };
      }
      return request(workspaceId, path, decisionSchema, { decision, attachmentId: staged.current.id }, "POST");
    },
    onSettled: async (_, __, decision) => {
      const issueId = query.data?.issueId;
      const refreshTask = decision === "receipt" && issueId
        ? ["attachments", "issue-delivery", "runs", "issue"].map(part =>
          client.invalidateQueries({ queryKey: ["team", workspaceId, part, issueId] }))
        : [];
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: actionInboxKey(userId, workspaceId, false) }),
        client.invalidateQueries({ queryKey: actionInboxKey(userId, workspaceId, true) }),
        ...refreshTask,
      ]);
    },
  });
  const card = query.isError ? undefined : query.data;
  if (!card) return <Failure error={query.error} />;
  const copyDraft = async (draft: string) => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopyStatus("已复制成品");
    } catch {
      setCopyStatus("复制失败，请手动选中成品正文复制。");
    }
  };
  return <section className="mw-inbox-mcp-confirmation" aria-label="高危二次确认">
    <strong>{card.manual
      ? card.state === "pending" ? "等待本人发送并回填凭证" : card.state === "sent" ? "已由本人发送" : labels[card.state]
      : labels[card.state]}</strong>
    <dl>
      <dt>外发目标</dt><dd>{card.destination}</dd>
      <dt>内容摘要</dt><dd>{card.summary}</dd>
      <dt>团队共享服务账号</dt><dd>{card.serviceAccount}</dd>
      {card.state === "pending" && <><dt>确认期限</dt><dd>{new Date(card.expiresAt).toLocaleString("zh-CN")}</dd></>}
      {(card.receiptUrl || card.receiptAttachmentId) && <><dt>外发凭证</dt><dd>已保存到任务交付物</dd></>}
    </dl>
    {card.state === "pending" && !card.manual && <div className="mw-inbox-item-actions">
      {card.canSendManually && <button disabled={decide.isPending} onClick={() => decide.mutate("manual")}>导出/复制成品，由我本人发送</button>}
      <button disabled={!card.canDecide || decide.isPending} onClick={() => decide.mutate("reject")}>拒绝外发</button>
      <button className="mw-inbox-go" disabled={!card.canDecide || decide.isPending} onClick={() => decide.mutate("approve")}>确认外发</button>
    </div>}
    {card.manualDraft !== null && <form className="mw-inbox-manual-receipt" onSubmit={event => {
      event.preventDefault();
      decide.mutate("receipt");
    }}>
      <label>成品正文<textarea rows={4} readOnly value={card.manualDraft}/></label>
      <div className="mw-inbox-item-actions">
        <span role="status">{copyStatus}</span>
        <button type="button" onClick={() => void copyDraft(card.manualDraft!)}>复制成品</button>
      </div>
      <p>使用个人账号发送后，回填链接或截图。凭证会保存到任务交付物，原运行将重新排队。</p>
      <label>HTTPS 凭证链接<input type="url" value={receiptUrl} disabled={!!screenshot || decide.isPending}
        onChange={event => setReceiptUrl(event.target.value)} placeholder="https://"/></label>
      <label>或上传截图<input type="file" accept={screenshotTypes.join(",")} disabled={!!receiptUrl.trim() || decide.isPending}
        onChange={event => setScreenshot(event.target.files?.[0])}/></label>
      <div className="mw-inbox-item-actions">
        <button className="mw-inbox-go" disabled={decide.isPending || (!receiptUrl.trim() && !screenshot)}>提交外发凭证</button>
      </div>
    </form>}
    <Failure error={decide.error} message={decide.error?.message}/>
  </section>;
}
