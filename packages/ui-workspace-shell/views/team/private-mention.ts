import {teamApi, teamServer} from "./client";
import {teamFetch} from "./request-transport";
import {request, IDSchema} from "../workbench/api";
import type {MentionTarget} from "../workbench/mention-targets";
import type {InputAttachment} from "../workbench/composer-files";
import {z} from "zod";

export async function privateMention(workspace: {id:string;slug:string}, target:MentionTarget,
  content:string, files:InputAttachment[], project:string, requestId:string): Promise<Record<string,string>> {
  const title = (target.aliases?.[0] || target.label).slice(0,100);
  if (target.kind === "member") {
    const room = await request(workspace.id,"/rooms",IDSchema,{
      kind:"direct", members:[target.id], title, content, files, project_id:project, request_id:requestId,
    });
    return {view:"rooms",room:room.id} as const;
  }
  if (target.kind !== "agent") throw Error("小队需要群聊");
  // Keep the same session and attachment IDs across retries after a lost receipt.
  const key = `mw-private:${workspace.id}:${target.id}:${requestId}`;
  const cached = z.object({id:z.uuid(),attachments:z.array(z.uuid())}).safeParse(JSON.parse(sessionStorage.getItem(key)||"null"));
  const state = cached.success ? cached.data : {
    id:(await teamApi.createChatSession({agent_id:target.id,title,project_id:project||null},workspace.slug)).id,
    attachments:[] as string[],
  };
  sessionStorage.setItem(key,JSON.stringify(state));
  for (const file of files.slice(state.attachments.length)) {
    const blob = new File([Uint8Array.from(atob(file.bytes),c=>c.charCodeAt(0))],file.filename);
    const attachment = await teamApi.uploadFile(blob,{workspaceId:workspace.id,chatSessionId:state.id});
    state.attachments.push(attachment.id);
    sessionStorage.setItem(key,JSON.stringify(state));
  }
  const response = await teamFetch(`${teamServer}/api/chat/sessions/${state.id}/messages`,{
    method:"POST",headers:{"X-Workspace-ID":workspace.id,"Content-Type":"application/json"},
    body:JSON.stringify({content,request_id:requestId,attachment_ids:state.attachments}),
  });
  const message = await response.json();
  if (!response.ok) throw Error(message.error || "私聊发送失败");
  if (state.attachments.some(id=>!message.attachment_ids?.includes(id))) throw Error("部分附件未关联，请重试");
  sessionStorage.removeItem(key);
  return {view:"agent-chat",chat:state.id} as const;
}

// Explicit @Work from another private chat starts a fresh owner-only thread.
// The prior chat history and its participants never enter the request.
export async function privateWorkMention(workspaceId:string,userId:string,prompt:string,files:InputAttachment[],projectId:string,requestId:string){
  const key=`mw-private-work:${userId}:${workspaceId}:${requestId}`;
  const previous=z.uuid().safeParse(sessionStorage.getItem(key));
  const title=Array.from(prompt.replace(/^@(?:work|团队助手)\s*/iu,"").trim()||"Work").slice(0,80).join("");
  const conversationId=previous.success?previous.data:(await request(workspaceId,"/conversations",IDSchema,{title})).id;
  sessionStorage.setItem(key,conversationId);
  const scope={projectId,permission:"default"};
  await request(workspaceId,"/messages",IDSchema,{requestId,conversationId,prompt,files,...scope});
  sessionStorage.setItem(`mobilework.workbench.scope:${userId}:${workspaceId}:${conversationId}`,JSON.stringify(scope));
  sessionStorage.removeItem(key);
  return {view:"workbench",conversation:conversationId};
}
