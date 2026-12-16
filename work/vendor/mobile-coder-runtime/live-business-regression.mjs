import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { desktopConnection, request, saveResult, repo } from "./system-context.mjs";
import { runWithBudget } from "../../packages/types/src/backoff.mjs";

const c=await desktopConnection();const nonce=randomBytes(5).toString("hex");const results=[];
const req=(path,method="GET",body)=>request(c.server+path,c.headers,{method,...(body?{body:JSON.stringify(body)}:{})});
async function check(id,operation){const start=Date.now();try{results.push({id,status:"PASS",detail:await operation()});}catch(error){results.push({id,status:"FAIL",error:error.message});}results.at(-1).durationMs=Date.now()-start;await saveResult("live-business-results.json",{nonce,layer:"实际 MobileWork 服务端；不包含界面验收",results});console.log(JSON.stringify(results.at(-1)));}

const require=createRequire(new URL("../../apps/server/package.json",import.meta.url));
const {Client}=await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const {StreamableHTTPClientTransport}=await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/streamableHttp.js")).href);
for(const name of ["connector","blueprint"]){
  await check(`B01-${name}-mcp-direct`,async()=>{
    const client=new Client({name:"mc-functional-regression",version:"1"});
    try{await client.connect(new StreamableHTTPClientTransport(new URL(`${c.server}/${name}/mcp`),{requestInit:{headers:{...c.headers,"x-mobilework-workspace":c.workspaceId}}}));const tools=await client.listTools();assert(tools.tools.length>0);return {service:name,toolNames:tools.tools.map(t=>t.name),meaning:"业务 MCP 服务本身可用；不代表引擎已经接入"};}finally{await client.close();}
  });
}

let automation;
await check("B02-python-automation-create-run",async()=>{
  const schema={type:"object",properties:{summary:{type:"string"}},required:["summary"]};
  const create=await req("/blueprint/automations","POST",{title:`接口测试 Python ${nonce}`,description:"只返回固定测试数据，不调用外部业务",enabled:true,trigger:{kind:"manual"},input:{kind:"none"},execution:{kind:"code",runtime:"python",entryRef:{kind:"path",base:"automation",path:"automation.py"},timeoutMs:20000},result:{kind:"artifact",schema}});
  assert.equal(create.status,200,JSON.stringify(create.data));automation=create.data.automation;
  const code=await req(`/blueprint/automations/${automation.automationId}/code`,"PUT",{content:`def run(ctx):\n    return {"artifact": {"summary": "PYTHON_${nonce}"}}\n`});assert.equal(code.status,200);
  const run=await req(`/blueprint/automations/${automation.automationId}/run`,"POST",{});assert.equal(run.status,200,JSON.stringify(run.data));
  let final=run.data;if(final.status==="running")final=await runWithBudget({label:"python-automation",delays:Array(30).fill(1000),attempt:async()=>{const r=await req(`/blueprint/automations/${automation.automationId}/runs/${run.data.runId}`);return r.data.status!=="running"?r.data:undefined;}});
  assert.equal(final?.status,"succeeded",JSON.stringify(final));
  const artifact=await req(`/blueprint/automations/${automation.automationId}/runs/${final.runId}/artifact`);assert.equal(artifact.status,200);assert(artifact.data.content.includes(`PYTHON_${nonce}`));
  const history=await req(`/blueprint/automations/${automation.automationId}/runs`);assert(JSON.stringify(history.data).includes(final.runId));
  return {automationId:automation.automationId,runId:final.runId,artifactVerified:true,historyVerified:true};
});

await check("B03-canvas-widget-binding",async()=>{
  assert(automation,"Python automation 创建未完成");
  const canvas=await req("/blueprint/canvases","POST",{title:`测试画布 ${nonce}`});assert.equal(canvas.status,200,JSON.stringify(canvas.data));
  const widget=await req("/blueprint/widgets","POST",{title:`测试组件 ${nonce}`,slots:{main:{kind:"json",schema:automation.result.schema}}});assert.equal(widget.status,200,JSON.stringify(widget.data));
  const root=widget.data.workspaceRoot;assert(root);assert(resolve(root).includes("mc-sdk-desktop"),"组件产物必须位于隔离 profile");
  await mkdir(root,{recursive:true});await writeFile(resolve(root,"index.html"),"<!doctype html><html><body>FUNCTIONAL_WIDGET_FIXTURE</body></html>");
  const validation=await req(`/blueprint/widgets/${widget.data.widgetId}/validate`,"POST",{});assert.equal(validation.status,200,JSON.stringify(validation.data));
  const binding=await req("/blueprint/bindings","POST",{automationId:automation.automationId,widgetId:widget.data.widgetId});assert.equal(binding.status,200,JSON.stringify(binding.data));
  return {canvasId:canvas.data.canvasId,widgetId:widget.data.widgetId,bindingId:binding.data.bindingId,validation:validation.data};
});

await check("B04-local-agent-automation",async()=>{
  const created=await req("/blueprint/automations","POST",{title:`会话自动化 ${nonce}`,description:"只生成固定测试文本",enabled:true,trigger:{kind:"manual"},input:{kind:"none"},execution:{kind:"agent",mode:"local_conversation",workspace:{kind:"path",path:c.workspace},prompt:`不要使用任何工具，仅回复 AGENT_${nonce}`,timeoutMs:45000},result:{kind:"conversation"}});assert.equal(created.status,200,JSON.stringify(created.data));
  const id=created.data.automation.automationId;const started=await req(`/blueprint/automations/${id}/run`,"POST",{});assert.equal(started.status,200,JSON.stringify(started.data));
  let final=started.data;if(final.status==="running")final=await runWithBudget({label:"agent-automation",delays:Array(45).fill(1000),attempt:async()=>{const r=await req(`/blueprint/automations/${id}/runs/${started.data.runId}`);return r.data.status!=="running"?r.data:undefined;}});
  assert.equal(final?.status,"succeeded",JSON.stringify(final));const transcript=await req(`/blueprint/automations/${id}/runs/${final.runId}/transcript`);assert(transcript.data.content.includes(`AGENT_${nonce}`));
  return {automationId:id,runId:final.runId,sessionId:final.sessionId,transcriptVerified:true};
});

await check("B05-blueprint-file-preview",async()=>{
  const uploaded=await req("/blueprint/files","POST",{name:`fixture-${nonce}.txt`,mime:"text/plain",dataBase64:Buffer.from(`PREVIEW_${nonce}`).toString("base64")});assert.equal(uploaded.status,200,JSON.stringify(uploaded.data));
  const ref=uploaded.data.file??uploaded.data;const id=ref.fileId??ref.id;assert(id,"上传未返回文件ID");const preview=await req(`/blueprint/files/${id}/preview-url`,"POST",{});assert.equal(preview.status,200,JSON.stringify(preview.data));
  return {fileId:id,previewMetadata:preview.data};
});
