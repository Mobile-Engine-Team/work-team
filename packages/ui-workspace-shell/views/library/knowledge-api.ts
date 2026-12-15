import {z} from "zod";
import {hostFetch,teamFetch} from "../team/request-transport";
import {ApiError} from "@multica/core/api";

export const KnowledgeDocument=z.object({id:z.string(),name:z.string(),content:z.string(),updatedAt:z.string()});
export const KnowledgeCollection=z.object({id:z.string(),name:z.string(),description:z.string(),updatedAt:z.string(),documents:KnowledgeDocument.array()});
export const KnowledgeState=z.object({collections:KnowledgeCollection.array(),version:z.number(),storage:z.enum(["server","local"]).default("server")});
export type KnowledgeState=z.infer<typeof KnowledgeState>;
async function readResponse(response:Response){
  const body=await response.json().catch(()=>({error:"知识库响应无效"}));
  if(!response.ok)throw new ApiError(typeof body.error==="string"?body.error:"知识库请求失败",response.status,response.statusText);
  return body;
}
async function local(workspaceId:string,operation:"read"|"write",state?:KnowledgeState){
  return readResponse(await fetch("/api/workbench/knowledge-local",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({workspaceId,operation,state})}));
}
export async function readKnowledge(workspaceId:string):Promise<KnowledgeState>{
  const saved=await local(workspaceId,"read");
  if(saved.exists)return KnowledgeState.parse({...saved,storage:"local"});
  const remote=await teamFetch(location.origin+"/api/workbench/resource-knowledge",{headers:{"X-Workspace-ID":workspaceId}});
  if(remote.status===404)return KnowledgeState.parse({...saved,storage:"local"});
  return KnowledgeState.parse(await readResponse(remote));
}
export async function saveKnowledge(workspaceId:string,state:KnowledgeState):Promise<KnowledgeState>{
  if(state.storage==="local")return KnowledgeState.parse({...await local(workspaceId,"write",state),storage:"local"});
  const response=await hostFetch(location.origin+"/api/workbench/resource-knowledge",{method:"PUT",headers:{"content-type":"application/json","X-Workspace-ID":workspaceId},body:JSON.stringify({collections:state.collections,version:state.version})});
  return KnowledgeState.parse(await readResponse(response));
}
