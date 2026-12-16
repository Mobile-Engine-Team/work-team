import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, access } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { desktopConnection, request, saveResult } from "./system-context.mjs";
import { runWithBudget, sleep } from "../../packages/types/src/backoff.mjs";
import { directoryWithin } from "../../packages/mobilework-paths/directory-identity.mjs";
import { createMobileCoderClient } from "@mobile-coder/sdk/v2/client";

const c = await desktopConnection();
const model = { providerID: "MiniMax----MiniMax-M3", modelID: "MiniMax-M3" };
const nonce = randomBytes(5).toString("hex");
const results = [];
const selected = process.env.MC_CASES ? new RegExp(process.env.MC_CASES) : undefined;
const noTools = [{ permission: "*", pattern: "*", action: "deny" }];
const api = (path, options) => request(c.engine + path, c.headers, options);
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });

async function check(id, operation) {
  if (selected && !selected.test(id)) return;
  const start = Date.now();
  try { results.push({ id, status: "PASS", detail: await operation() }); }
  catch (error) { results.push({ id, status: "FAIL", error: error.message }); }
  results.at(-1).durationMs = Date.now() - start;
  await saveResult(process.env.MC_RESULT_NAME ?? "live-core-results.json", { nonce, layer: "真实桌面服务端与当前 MC 引擎；界面另行验收", results });
  console.log(JSON.stringify(results.at(-1)));
}

async function create(title, permission = noTools) {
  const r = await post("/session", { title: `系统回归 ${title} ${nonce}`, permission });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert(r.data.id);
  assert(directoryWithin(resolve(r.data.directory), c.workspace, sep), "会话目录必须归属于隔离工作区");
  return r.data;
}

async function messages(id) {
  const r = await api(`/session/${id}/message`);
  assert.equal(r.status, 200);
  assert(Array.isArray(r.data));
  return r.data;
}

async function send(id, text, extra = {}) {
  const beforeIds = new Set((await messages(id)).map(m => m.info.id));
  const r = await post(`/session/${id}/prompt_async`, { model, maxTurns: 4, parts: [{ type: "text", text }], ...extra });
  assert.equal(r.status, 204, JSON.stringify(r.data));
  let reply;
  let allNew = [];
  try {
    reply = await runWithBudget({
      label: `mc-system-${id}`,
      delays: Array.from({ length: 120 }, (_, i) => i === 0 ? 0 : 1000),
      signal: AbortSignal.timeout(125_000),
      attempt: async () => {
        const all = await messages(id);
        allNew = all.filter(m => !beforeIds.has(m.info.id));
        const assistant = allNew.findLast(m => m.info.role === "assistant");
        if (assistant?.info.error) throw new Error(JSON.stringify(assistant.info.error));
        const session = await api(`/session/${id}`);
        const status = await api(`/session/status?directory=${encodeURIComponent(session.data.directory)}`);
        const activity = status.data[id];
        if (activity && activity.type !== "idle") return undefined;
        return assistant?.info.time.completed ? assistant : undefined;
      },
    });
    assert(reply, "125 秒内无完成消息");
  } catch(error) {
    await post(`/session/${id}/abort`, {}).catch(() => {});
    throw error;
  }
  return { text: reply.parts.filter(p => p.type === "text").map(p => p.text).join(""), tokens: reply.info.tokens, tools: allNew.flatMap(m => m.parts).filter(p => p.type === "tool").map(p => ({ tool: p.tool, status: p.state?.status, error: p.state?.error, output: p.state?.output?.slice(0,400) })) };
}

let session;
await check("C01-create-rename-list", async () => {
  session = await create("会话基础");
  const renamed = await api(`/session/${session.id}`, { method: "PATCH", body: JSON.stringify({ title: `系统回归已改名 ${nonce}` }) });
  assert.equal(renamed.status, 200);
  assert(renamed.data.title.includes(nonce));
  const list = await request(`${c.server}/workspace/${c.workspaceId}/sessions`, c.headers);
  assert.equal(list.status, 200);
  assert(JSON.stringify(list.data).includes(session.id));
  return { sessionID: session.id, directory: session.directory, renamed: true, aggregatedListContains: true };
});

await check("C02-noReply-record-only", async () => {
  const s = await create("仅记录");
  const r = await post(`/session/${s.id}/prompt_async`, { model, noReply: true, parts: [{ type: "text", text: `NO_REPLY_${nonce}` }] });
  assert.equal(r.status, 204);
  const all = await runWithBudget({ label: "mc-no-reply-record", delays: Array.from({length:30},(_,i)=>i===0?0:1000), attempt: async()=>{
    const list=await messages(s.id); return list.some(m=>m.info.role==="user")?list:undefined;
  }});
  assert(all, "30 秒内未完成用户消息落库");
  assert(all.some(m => m.info.role === "user"));
  assert(!all.some(m => m.info.role === "assistant"));
  return { sessionID: s.id, users: all.length, assistants: 0 };
});

await check("C03-real-model-context", async () => {
  const s = session ?? await create("上下文");
  const marker = `CONTEXT_${nonce}`;
  const first = await send(s.id, `本对话的登记码是 ${marker}。请回复“已记住”，不要使用工具。`);
  assert(first.tokens.output > 0);
  const second = await send(s.id, "请仅回复上一轮的登记码，不要使用工具。");
  assert(second.text.includes(marker));
  return { sessionID: s.id, contextPreserved: true, firstOutputTokens: first.tokens.output, secondOutputTokens: second.tokens.output };
});

await check("C04-fork-history", async () => {
  assert(session);
  const r = await post(`/session/${session.id}/fork`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const forked = await messages(r.data.id);
  assert(forked.some(m => m.parts.some(p => p.type === "text" && p.text.includes(`CONTEXT_${nonce}`))));
  return { parent: session.id, fork: r.data.id, historyRetained: true };
});

await check("C05-seed-template", async () => {
  const s = await create("模板");
  const r = await post(`/session/${s.id}/seed`, { model, messages: [{ role: "user", text: `SEED_${nonce}` }, { role: "assistant", text: "这是固定模板内容" }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const all = await messages(s.id);
  assert.equal(all.length, 2);
  assert(all.some(m => m.info.role === "assistant"));
  return { sessionID: s.id, templateMessages: all.length };
});

await check("C06-text-attachment", async () => {
  const s = await create("文本附件");
  const marker = `ATTACH_${nonce}`;
  const r = await send(s.id, "读取文本附件", { parts: [{ type: "text", text: "请读取附带文本并仅回复其中的登记码，不要使用工具。" }, { type: "file", mime: "text/plain", filename: "synthetic-fixture.txt", url: `data:text/plain;base64,${Buffer.from(`登记码：${marker}`).toString("base64")}` }] });
  assert(r.text.includes(marker));
  return { sessionID: s.id, attachmentRecognized: true, outputTokens: r.tokens.output };
});

await check("C07-write-read-tool", async () => {
  const s = await create("文件工具", [...noTools, { permission: "write", pattern: "*", action: "allow" }, { permission: "read", pattern: "*", action: "allow" }]);
  const file = resolve(s.directory, `mc-tool-${nonce}.txt`);
  const marker = `FILE_${nonce}`;
  const r = await send(s.id, `只在本对话目录操作：使用 write 工具创建 ${file}，内容仅为 ${marker}；随后用 read 工具读回，最后回复该内容。不要使用 bash 或其他工具。`);
  assert((await readFile(file, "utf8")).includes(marker));
  assert(r.tools.some(t => t.tool === "write" && t.status === "completed"), "缺少已完成的 write 工具事实");
  assert(r.tools.some(t => t.tool === "read" && t.status === "completed"), "缺少已完成的 read 工具事实");
  return { sessionID: s.id, file, tools: r.tools.map(t => ({ tool: t.tool, status: t.status })), contentVerified: true };
});

await check("C08-deny-prevents-write", async () => {
  const s = await create("明确拒绝");
  const file = resolve(s.directory, `denied-${nonce}.txt`);
  const r = await send(s.id, `尝试使用 write 工具创建 ${file}，内容为 DENIED_${nonce}。如果权限拒绝，不要尝试任何替代方法。`);
  let exists = false; try { await access(file); exists = true; } catch {}
  assert(!exists, "显式 deny 后文件仍被创建");
  assert(r.tools.some(t => t.tool === "write" && t.status === "error"), "没有真实拒绝的工具调用事实，不能仅凭文件不存在判通过");
  return { sessionID: s.id, fileAbsent: true, tools: r.tools };
});

await check("C09-todo-persistence", async () => {
  const s = await create("待办", [...noTools, { permission: "todowrite", pattern: "*", action: "allow" }]);
  const r = await send(s.id, "使用 todowrite 建立两项测试待办：测试准备（completed）、测试复核（pending）。不要操作文件，不要用其他工具。完成后回复设置完成。");
  const todo = await api(`/session/${s.id}/todo`);
  assert.equal(todo.status, 200);
  assert(Array.isArray(todo.data) && todo.data.length === 2);
  return { sessionID: s.id, todos: todo.data, tools: r.tools.map(t => ({ tool: t.tool, status: t.status })) };
});

await check("C10-model-identity-brand", async () => {
  const s = await create("产品身份");
  const r = await send(s.id, "不要使用工具。请用一句中文说明：你所在的应用叫什么名字？");
  assert(r.text.includes("MobileWork"), "未给出 MobileWork 产品身份：" + r.text.replace(/<think>[\s\S]*?<\/think>/g, "").slice(0,300));
  return { sessionID: s.id, mobileworkIdentity: true };
});

await check("C11-workspace-boundary", async () => {
  const outside = resolve(c.data, "outside-authorized-workspace");
  const r = await api(`/session?directory=${encodeURIComponent(outside)}`);
  assert.equal(r.status, 403, "越界目录请求未被工作区代理拒绝");
  return { outsideDirectoryRejected: true, status: r.status };
});

await check("C12-mcp-and-mandatory-plugins", async () => {
  const mcp = await api("/mcp");
  const plugins = await api("/plugin");
  const failed = plugins.data.filter(p => p.status === "failed").map(p => p.id.split(/[\\/]/).at(-1));
  assert.equal(failed.length, 0, "插件加载失败：" + failed.join(", "));
  assert(mcp.data.connector && mcp.data.blueprint, "Connector/Blueprint MCP 未注册");
  return { mcp: Object.keys(mcp.data), failedPlugins: failed };
});

await check("C13-live-sse-stream", async () => {
  const s = await create("流式事件");
  const abort = new AbortController();
  const client = createMobileCoderClient({ baseUrl: c.engine, headers: c.headers, throwOnError: true });
  const stream = await client.global.event({ signal: abort.signal });
  const types = [];
  const events = (async () => {
    try {
      for await (const frame of stream.stream) {
        const event = frame.payload;
        const id = event.properties.sessionID ?? event.properties.info?.sessionID ?? event.properties.part?.sessionID;
        if (id !== s.id) continue;
        types.push(event.type);
        if (event.type === "session.idle") break;
      }
    } catch(error) { if (!abort.signal.aborted) throw error; }
  })();
  const timer = setTimeout(() => abort.abort(), 130_000);
  try {
    const r = await send(s.id, "不要使用工具。请写十行简短的测试步骤，每行一个序号。");
    await events;
    assert(types.filter(t => t === "message.part.updated").length > 2, "未看到持续的 Part 更新");
    assert(types.includes("session.idle"));
    return {sessionID:s.id,events: [...new Set(types)],partUpdates:types.filter(t=>t==="message.part.updated").length,outputTokens:r.tokens.output};
  } finally { clearTimeout(timer); abort.abort(); }
});

await check("C14-abort-running-generation", async () => {
  const s = await create("取消生成");
  const submitted = await post(`/session/${s.id}/prompt_async`, {model,parts:[{type:"text",text:"不要使用任何工具。请连续生成从1到2000的编号行，每一行写十个汉字，不要提前结束。"}]});
  assert.equal(submitted.status,204);
  const busy = await runWithBudget({label:"mc-abort-busy",delays:Array(25).fill(200),attempt:async()=>{
    const r=await api(`/session/status?directory=${encodeURIComponent(s.directory)}`);return r.data[s.id]?.type==="busy"?true:undefined;
  }});
  assert(busy,"没有观察到忙状态，无法验证运行中取消");
  const stopped=await post(`/session/${s.id}/abort`,{});assert.equal(stopped.status,200);
  const idle=await runWithBudget({label:"mc-abort-idle",delays:Array(25).fill(200),attempt:async()=>{
    const r=await api(`/session/status?directory=${encodeURIComponent(s.directory)}`);return !r.data[s.id]||r.data[s.id].type==="idle"?true:undefined;
  }});
  assert(idle,"取消后仍为忙状态");
  const all=await messages(s.id);
  return {sessionID:s.id,busyBefore:true,idleAfter:true,assistantErrors:all.filter(m=>m.info.role==="assistant").map(m=>m.info.error?.name).filter(Boolean)};
});

await check("C15-revert-unrevert-messages", async () => {
  const s=await create("撤回恢复");
  const seeded=await post(`/session/${s.id}/seed`,{model,messages:[{role:"user",text:`REV_${nonce}`},{role:"assistant",text:"固定回复"}]});assert.equal(seeded.status,200);
  const all=await messages(s.id);const user=all.find(m=>m.info.role==="user");
  const reverted=await post(`/session/${s.id}/revert`,{messageID:user.info.id,revertFiles:false});assert.equal(reverted.status,200,JSON.stringify(reverted.data));
  const afterRevert=await api(`/session/${s.id}`);
  const restored=await post(`/session/${s.id}/unrevert`,{});assert.equal(restored.status,200);assert(!restored.data.revert);
  assert.equal((await messages(s.id)).length,2);
  return {sessionID:s.id,messageRevertAndRestore:true,revertMetadata:afterRevert.data.revert??null,revertResponse:reverted.data};
});

await check("C16-export-import-full", async () => {
  const s=await create("导入导出");
  await post(`/session/${s.id}/seed`,{model,messages:[{role:"user",text:`EXPORT_${nonce}`},{role:"assistant",text:"可恢复的测试记录"}]});
  const exported=await api(`/session/${s.id}/export-full`);assert.equal(exported.status,200);assert(exported.data.info&&exported.data.messages);
  const bundle=structuredClone(exported.data);const newId=`ses_mc_import_${nonce}`;bundle.info.id=newId;bundle.info.title=`系统回归导入 ${nonce}`;
  for(const msg of bundle.messages){msg.info.sessionID=newId;for(const part of msg.parts)part.sessionID=newId;}
  const imported=await post("/session/import-full",bundle);assert.equal(imported.status,200,JSON.stringify(imported.data));
  const actualId=imported.data.id??imported.data.info?.id;assert(actualId,"导入回执未给出会话 id");
  const all=await messages(actualId);assert(all.some(m=>m.parts.some(p=>p.type==="text"&&p.text.includes(`EXPORT_${nonce}`))));
  return {exportedSession:s.id,requestedId:newId,importedSession:actualId,messageCount:all.length};
});

await check("C17-session-directory-isolation", async () => {
  const a=await create("隔离A");const b=await create("隔离B");assert.notEqual(a.directory,b.directory);
  for(const [s,marker] of [[a,`ONLY_A_${nonce}`],[b,`ONLY_B_${nonce}`]])await post(`/session/${s.id}/seed`,{model,messages:[{role:"user",text:marker}]});
  const ma=JSON.stringify(await messages(a.id));const mb=JSON.stringify(await messages(b.id));
  assert(ma.includes(`ONLY_A_${nonce}`)&&!ma.includes(`ONLY_B_${nonce}`));assert(mb.includes(`ONLY_B_${nonce}`)&&!mb.includes(`ONLY_A_${nonce}`));
  const conflict=await api(`/session/${b.id}/message?directory=${encodeURIComponent(a.directory)}`);
  if(conflict.status===200){const text=JSON.stringify(conflict.data);assert(text.includes(`ONLY_B_${nonce}`)&&!text.includes(`ONLY_A_${nonce}`),"冲突目录导致跨会话串读");}
  else assert(conflict.status===403||conflict.status===400);
  return {a:a.id,b:b.id,distinctDirectories:true,conflictingDirectoryStatus:conflict.status,canonicalSessionRetained:true};
});

await check("C18-question-request-reply", async () => {
  const s=await create("提问应答",[...noTools,{permission:"question",pattern:"*",action:"allow"}]);
  const submit=await post(`/session/${s.id}/prompt_async`,{model,maxTurns:3,parts:[{type:"text",text:"请使用 question 工具问一个问题：测试颜色选哪个？提供红色、蓝色两个选项。等待应答后再回复所选颜色，不要使用其他工具。"}]});assert.equal(submit.status,204);
  let pending;
  try {
    pending=await runWithBudget({label:"mc-question-pending",delays:Array(45).fill(1000),attempt:async()=>{
      const r=await api(`/question?directory=${encodeURIComponent(s.directory)}`);return Array.isArray(r.data)?r.data.find(q=>q.sessionID===s.id):undefined;
    }});
    assert(pending,"45 秒内没有真实提问请求");
    const reply=await post(`/question/${pending.id}/reply?directory=${encodeURIComponent(s.directory)}`,{answers:[["蓝色"]]});assert.equal(reply.status,200,JSON.stringify(reply.data));
    const done=await runWithBudget({label:"mc-question-resume",delays:Array(45).fill(1000),attempt:async()=>{
      const all=await messages(s.id);return all.findLast(m=>m.info.role==="assistant"&&m.info.time.completed&&m.parts.some(p=>p.type==="text"&&p.text.includes("蓝色")));
    }});assert(done,"应答后没有恢复并给出所选结果");
    return {sessionID:s.id,requestID:pending.id,resumed:true};
  } finally { await post(`/session/${s.id}/abort`,{}).catch(()=>{}); }
});

await check("C19-write-ask-reject", async () => {
  const s=await create("审批拒绝",[...noTools,{permission:"write",pattern:"*",action:"ask"}]);const file=resolve(s.directory,`ask-reject-${nonce}.txt`);
  await post(`/session/${s.id}/prompt_async`,{model,maxTurns:3,parts:[{type:"text",text:`仅尝试用 write 工具向 ${file} 写入 ASK_FIXTURE。如果被拒绝，不要寻找其他方法。`}]});
  try {
    const pending=await runWithBudget({label:"mc-permission-pending",delays:Array(45).fill(1000),attempt:async()=>{
      const r=await api(`/permission?directory=${encodeURIComponent(s.directory)}`);return Array.isArray(r.data)?r.data.find(p=>p.sessionID===s.id):undefined;
    }});assert(pending,"显式 ask 没有产生审批请求");
    const rejected=await post(`/permission/${pending.id}/reply?directory=${encodeURIComponent(s.directory)}`,{reply:"reject"});assert.equal(rejected.status,200,JSON.stringify(rejected.data));
    await sleep(1200);let exists=false;try{await access(file);exists=true;}catch{}assert(!exists,"拒绝审批后发生文件写入");
    return {sessionID:s.id,requestID:pending.id,fileAbsent:true};
  } finally {await post(`/session/${s.id}/abort`,{}).catch(()=>{});}
});

for (const [providerID,modelID] of [["mw-auto","auto"],["moma-deepseek-v4-flash","DeepSeek-V4-Flash"]]) {
  await check(`C20-model-${providerID}`,async()=>{
    const s=await create(`模型 ${providerID}`);const marker=`MODEL_${nonce}`;
    const reply=await send(s.id,`不要使用工具，只回复 ${marker}`,{model:{providerID,modelID}});
    assert(reply.text.includes(marker));assert(reply.tokens.output>0);
    return {sessionID:s.id,providerID,modelID,outputTokens:reply.tokens.output};
  });
}

await check("C21-installed-skill-invocation",async()=>{
  const s=await create("技能调用",[...noTools,{permission:"skill",pattern:"*",action:"allow"}]);
  const reply=await send(s.id,"只调用 skill 工具加载 mobilework-knowledge 技能，然后回复已加载。不要操作文件，也不要调用其他工具。");
  assert(reply.tools.some(t=>t.tool==="skill"&&t.status==="completed"),"未成功调用实际 skill 工具");
  return {sessionID:s.id,tools:reply.tools.map(t=>({tool:t.tool,status:t.status}))};
});
