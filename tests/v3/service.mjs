// Run against a dedicated local lab. Every execution uses a new tenant and accounts.
import { labSql } from "./lab-sql.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
const base = process.env.MW_V3_API || "http://127.0.0.1:19115";
const online = process.argv.includes("--online-team");
if (online) assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/, "use a disposable loopback API");
const livePatrol = process.argv.includes("--work-patrol-help-live");
const liveSync = process.argv.includes("--work-patrol-sync-live");
const liveDigest = process.argv.includes("--work-patrol-digest-live");
const crossRoom = process.argv.includes("--side-work-cross-room");
if (livePatrol || liveSync || liveDigest || crossRoom) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
}
const stamp = randomUUID().slice(0, 8);
const password = randomUUID();
// Exercise gateway and approval transitions independently of device dispatch.
// The loopback-only lab creates the execution state a trusted worker would own.
function startMcpRunFixture({ run, agent, workspaceId, user }) {
  const token = "mat_" + randomUUID();
  const dispatchedAt = labSql(`WITH execution AS (
    UPDATE agent_task_queue
       SET status='running', dispatched_at=now(), started_at=now()
     WHERE id=:'run' AND agent_id=:'agent' AND status='queued'
       AND dispatched_at IS NULL
     RETURNING id, dispatched_at
  ), credential AS (
    INSERT INTO task_token(token_hash,task_id,agent_id,workspace_id,user_id,expires_at)
    SELECT :'hash',id,:'agent',:'ws',:'user',now()+interval '5 minutes' FROM execution
    RETURNING task_id
  )
  SELECT to_json(execution.dispatched_at)
    FROM execution JOIN credential ON credential.task_id=execution.id`, {
    hash: createHash("sha256").update(token).digest("hex"), run, agent, ws: workspaceId, user,
  });
  assert.ok(dispatchedAt, "an MCP run fixture must start from an unclaimed queue item");
  return { token, dispatchedAt: JSON.parse(dispatchedAt) };
}
async function call(account, path, body, options = {}) {
  const response = await fetch(base + path, {
    method: options.method || (body === undefined ? "GET" : "POST"),
    headers: {
      "content-type": "application/json",
      ...(account && { authorization: "Bearer " + account.token }),
      ...(options.ws && { "x-workspace-id": options.ws }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  if (options.denied) {
    assert.ok(
      options.denied.includes(response.status),
      path + " unexpected HTTP " + response.status,
    );
    return;
  }
  assert.ok(
    response.ok,
    path + " HTTP " + response.status + " " + raw.slice(0, 250),
  );
  if (path === "/api/workspaces" && body && response.status<300 && !process.argv.includes("--work-review")) {
    const created=JSON.parse(raw);
    if (created.kind!=="personal") {
      const activationPath="/api/workbench/activation";
      const before=await call(account,activationPath,undefined,{ws:created.id});
      assert.equal(before.verified,false,"new teams must start locked");
      const after=await call(account,activationPath,{},{ws:created.id});
      assert.equal(after.verified,true,"live activation is required before business tests");
    }
  }
  return (
    raw &&
    (response.headers.get("content-type")?.includes("json")
      ? JSON.parse(raw)
      : raw)
  );
}
const accounts = [];
for (const role of ["a", "b", "c", "d"]) {
  accounts.push(
    await call(null, "/auth/password/register", {
      username: "mw" + role + stamp,
      password,
    }),
  );
}
const [a, b, c, outsider] = accounts;
const workspace = await call(a, "/api/workspaces", {
  name: "空团队 " + stamp,
  slug: "v3-" + stamp,
});
const ws = workspace.id;
assert.ok(ws);
const api = (who, path, body, options) =>
  call(who, "/api" + path, body, { ws, ...options });
async function invite(who) {
  const invitation = await api(a, "/workspaces/" + ws + "/members", {
    email: who.user.email,
    role: "member",
  });
  await api(
    outsider,
    "/invitations/" + invitation.id + "/accept",
    {},
    { denied: [403, 404] },
  );
  await api(who, "/invitations/" + invitation.id + "/accept", {});
}
await invite(b);
await invite(c);

if (process.argv.includes("--work-catalog")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB,"1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const {verifyWorkCatalog}=await import("./work-catalog.mjs");
  await verifyWorkCatalog({api,a,b,c,outsider,ws});
  process.exit(0);
}

if (process.argv.includes("--room-multi-agent")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB,"1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const {verifyRoomMultiAgent}=await import("./room-multi-agent.mjs");
  await verifyRoomMultiAgent({api,a,b,c,ws});
  process.exit(0);
}

if (process.argv.includes("--work-invite")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB,"1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const {verifyRoomInvite}=await import("./work-invite.mjs");
  await verifyRoomInvite({api,a,b,c,ws});
  process.exit(0);
}

if (process.argv.includes("--work-split")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB,"1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const {verifyTaskSplit}=await import("./work-split.mjs");
  await verifyTaskSplit({api,a,b,c,ws});
  process.exit(0);
}

if (process.argv.includes("--work-reminder")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB,"1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const {verifyWorkReminders}=await import("./work-reminder.mjs");
  await verifyWorkReminders({api,a,b,c,ws});
  process.exit(0);
}
if (process.argv.includes("--work-review")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB,"1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const {verifyWorkReview}=await import("./work-review.mjs");
  await verifyWorkReview({api,a,b,ws});
  process.exit(0);
}
if (process.argv.includes("--platform-work-runtime")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const readiness = "/workbench/model-readiness";
  const agentId = labSql("SELECT id FROM workspace_work WHERE workspace_id = :'ws'", {ws});
  assert.ok(agentId);
  const owner = await api(a, readiness);
  const member = await api(b, readiness);
  assert.equal(typeof owner.modelReady,"boolean");
  assert.deepEqual(owner.platformNode,{agentId,maxConcurrentTasks:6});
  assert.deepEqual(member.platformNode,owner.platformNode);
  await api(outsider,readiness,undefined,{denied:[403,404]});
  const personal=(await api(a,"/workspaces")).find(space=>space.kind==="personal");
  // New accounts no longer bootstrap a personal workspace on a team server.
  if(personal) assert.equal((await api(a,readiness,undefined,{ws:personal.id})).platformNode,undefined);
  else assert.deepEqual((await api(a,"/workspaces")).map(space=>space.id),[ws]);
  const second=await call(a,"/api/workspaces",{name:"托管节点隔离 "+stamp,slug:"platform-"+stamp});
  const other = await api(a,readiness,undefined,{ws:second.id});
  assert.notEqual(other.platformNode.agentId,agentId);
  assert.match(other.platformNode.agentId,/^[0-9a-f-]{36}$/);
  labSql("UPDATE agent SET max_concurrent_tasks=3 WHERE id=:'agent'",{agent:agentId});
  assert.equal((await api(a,readiness)).platformNode.maxConcurrentTasks,3);
  assert.equal((await api(a,readiness,undefined,{ws:second.id})).platformNode.maxConcurrentTasks,6);
  assert.equal((await api(a,"/agents/"+agentId)).system_key,"mobilework");
  console.log("PASS 托管节点与本团队 Work 记录一致；并发配置回读；普通成员可查看；访客、个人办公和其他团队隔离。");
  process.exit(0);
}

if (process.argv.includes("--team-cloud-work")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const workspaceWorkbench = await api(b, "/workbench");
  assert.equal(workspaceWorkbench.mock, false);
  assert.equal(workspaceWorkbench.assistantReady, true);
  assert.equal(workspaceWorkbench.modelReady, true);
  const agent = (await api(a, "/agents")).find(candidate => candidate.system_key === "mobilework");
  assert.ok(agent);
  assert.equal(agent.runtime_id, (await api(b, "/workbench/model-readiness")).platformNode.agentId);
  assert.equal(agent.runtime_mode, "cloud");
  const device = labSql(`INSERT INTO agent_runtime(workspace_id,owner_id,name,runtime_mode,provider,visibility)
    VALUES(:'ws',:'user','在线设备路由反例','local','mc','private') RETURNING id`, {ws,user:a.user.id});
  await api(a, "/agents/" + agent.id, {runtime_id:device}, {method:"PUT",denied:[403]});
  assert.equal(labSql("SELECT visibility FROM agent_runtime WHERE id=:'device'", {device}), "private");
  assert.equal((await api(a, "/agents/" + agent.id)).runtime_id, agent.runtime_id);
  const project = await api(a, "/projects", {title: "蓝松托管验证项目"});
  const issue = await api(a, "/issues", {
    title: "在线托管交付检查", description: "该任务的核对口令为 CLOUD_STORAGE_748。",
    project_id: project.id, status: "todo",
  });
  const conversation = await api(b, "/workbench/conversations", {title: "团队云端路由"});
  async function askTeamWork(prompt) {
    const requestId = randomUUID();
    await api(b, "/workbench/messages", {requestId, conversationId: conversation.id, projectId: project.id, prompt});
    const until = Date.now() + 90000;
    for (;;) {
      const response = await api(b, "/workbench/messages/" + requestId);
      if (response.status === "completed") return response.result;
      assert.equal(response.status, "running", JSON.stringify({status: response.status, error: response.error}));
      assert.ok(Date.now() < until, "超时等待团队云端模型");
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  const text = await askTeamWork("任务「在线托管交付检查」的说明里，核对口令是什么？逐字回复。");
  assert.match(text.markdown, /CLOUD_STORAGE_748/);
  const board = await askTeamWork("用可视化看板展示本项目全部任务，仅需要一张任务表。");
  assert.ok(Object.values(board.dynamic?.sections || {}).some(section => section.surface),
    "应返回真实 A2UI 看板");
  assert.match(JSON.stringify(board), /在线托管交付检查/);
  assert.equal(labSql(`SELECT count(*) FROM work_daemon_input i
    JOIN agent_task_queue q ON q.id=i.task_id JOIN agent a ON a.id=q.agent_id WHERE a.workspace_id=:'ws'`, {ws}), "0");
  assert.equal(labSql(`SELECT count(*) FROM agent WHERE workspace_id=:'ws' AND system_key='mobilework'`, {ws}), "1");
  assert.ok(issue.id);
  console.log("PASS 在线模式下普通成员的团队首页问答与 A2UI 使用服务端真实模型，未创建成员 Work 或设备派发包。");
  process.exit(0);
}

if (process.argv.includes("--team-platform-agent")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const readiness = await api(b, "/workbench/model-readiness");
  assert.equal(readiness.platformReady, true);
  const runtime = readiness.platformNode.agentId;
  const skill = await api(a, "/skills", {
    name: "cloud-review-" + stamp, description: "团队云端验收格式",
    content: "输出验收结论，并逐字包含 evidence.txt 中指定的验收标识。",
    files: [{path:"evidence.txt",content:"验收标识是 CLOUD_REVIEW_318。"}],
  });
  const privateAgent = await api(b, "/agents", {
    name: "云端验收专员", skill_ids:[skill.id], permission_mode:"private",
  });
  assert.equal(privateAgent.runtime_id, runtime);
  const issue = {
    title: "核对云端交付", description: "请按挂载的团队技能输出文本验收结论。",
    assignee_type:"agent", assignee_id:privateAgent.id, status:"in_progress",
  };
  await api(c, "/issues", issue, {denied:[403,422]});
  await api(c, "/agents", {name:"成员不可创建共享体", permission_mode:"public_to",
    invocation_targets:[{target_type:"workspace"}]}, {denied:[403]});
  await api(b, "/agents", {name:"自定义模型必须拒绝", model:"foreign-model"}, {denied:[422]});
  const shared = await api(a, "/agents", {name:"团队云端共享验收", permission_mode:"public_to",
    invocation_targets:[{target_type:"workspace"}], runtime_id:runtime});
  assert.equal(shared.runtime_id, runtime);
  const other = await call(b,"/api/workspaces",{name:"平台节点隔离 "+stamp,slug:"platform-agent-"+stamp});
  await api(b, "/agents", {name:"跨团队绑定必须拒绝",runtime_id:runtime}, {ws:other.id,denied:[400]});
  await api(b, "/agents", {name:"跨团队技能必须拒绝",skill_ids:[skill.id]}, {ws:other.id,denied:[400]});
  const created = await api(b, "/issues", issue);
  let state;
  const deadline = Date.now() + 90000;
  for (;;) {
    state = await api(b, "/issues/"+created.id);
    if (state.status === "in_review" || Date.now() >= deadline) break;
    await new Promise(resolve=>setTimeout(resolve,750));
  }
  const run = labSql(`SELECT coalesce(jsonb_build_object('status',status,'runtime',runtime_id,'error',error,'mock',result->'mock')::text,'')
    FROM agent_task_queue WHERE issue_id=:'issue' AND agent_id=:'agent' ORDER BY created_at DESC LIMIT 1`, {issue:created.id,agent:privateAgent.id});
  assert.equal(state.status,"in_review",run);
  assert.equal(JSON.parse(run).status,"completed");
  assert.equal(JSON.parse(run).runtime,runtime);
  assert.equal(JSON.parse(run).mock,false,"require the live executor");
  const content=labSql(`SELECT content FROM comment WHERE issue_id=:'issue' AND author_id=:'agent'`, {issue:created.id,agent:privateAgent.id});
  assert.match(content,/CLOUD_REVIEW_318/);
  const delivery = "/workbench/issue-delivery/"+created.id;
  const review = await api(b,delivery);
  assert.equal(review.versions.length,1);
  assert.equal(review.versions[0].submittedBy,privateAgent.id);
  await api(c,delivery,{action:"approve"},{denied:[403]});
  await api(b,delivery,{action:"approve"});
  assert.equal((await api(b,"/issues/"+created.id)).status,"done");
  console.log("PASS 真实模型读取已挂载团队技能及配套资料；跨团队技能和运行时拒绝；普通成员私有、管理员共享以及负责人验收。");
  process.exit(0);
}

if (process.argv.includes("--team-agent-runtime-binding")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const runtime = (owner, name, mode = "local", provider = "codex") => labSql(`
    INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws',:'name',:'mode',:'provider','online','public',:'owner') RETURNING id
  `, {ws, name, mode, provider, owner:owner.user.id});
  const mine = runtime(b, "成员自己的机器");
  const another = runtime(c, "其他成员公开的机器");
  const claimedCloud = runtime(c, "其他成员自行声明的云端", "cloud");
  const external = runtime(a, "旧第三方云服务", "cloud", "qoder_cloud");
  const create = {name:"运行机器权限验收", instructions:"核对资料", permission_mode:"private"};
  const update = {method:"PUT"};
  const denied = {denied:[403]};
  await api(b,"/agents",{...create,runtime_id:another},denied);
  await api(b,"/agents",{...create,runtime_id:claimedCloud},denied);
  const privateAgent = await api(b,"/agents",{...create,runtime_id:mine});
  const privatePath = "/agents/" + privateAgent.id;
  await api(b,privatePath,{runtime_id:another},{...update,...denied});
  await api(b,privatePath,{runtime_id:claimedCloud},{...update,...denied});
  assert.equal((await api(b,privatePath)).runtime_id,mine);
  const shared = {name:"共享运行机器权限验收",instructions:"核对资料",
    permission_mode:"public_to",invocation_targets:[{target_type:"workspace"}]};
  const legacyCloudConfig = {runtime_id:external,runtime_config:{qoder_agent_id:"agent_1"}};
  await api(a,"/agents",{...shared,...legacyCloudConfig},denied);
  const sharedAgent = await api(a,"/agents",{...shared,runtime_id:another});
  const sharedPath = "/agents/" + sharedAgent.id;
  await api(a,sharedPath,{permission_mode:"private"},{...update,...denied});
  await api(a,sharedPath,legacyCloudConfig,{...update,...denied});
  const retained = await api(a,sharedPath);
  assert.equal(retained.runtime_id,another);
  assert.equal(retained.permission_mode,"public_to");
  assert.equal(labSql(`SELECT count(*) FROM agent_task_queue WHERE agent_id IN (:'private', :'shared')`,
    {private: privateAgent.id, shared: sharedAgent.id}), "0");
  const fixture = process.env.MW_V3_AGENT_RUNTIME_DESKTOP;
  if (fixture) writeFileSync(fixture, JSON.stringify({
    email:a.user.email, member:b.user.email, password, slug:workspace.slug,
  }), {mode:0o600});
  console.log("PASS 私有智能体绑定本人机器；公开机器和自报云端无法绕过机主限制；禁止改绑和转私有旁路；共享智能体可显式使用共享机器，禁止新绑定旧第三方云。");
  process.exit(0);
}

if (process.argv.includes("--team-daemon-dispatch")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const personal=(await api(a,"/workspaces")).find(space=>space.kind==="personal");
  assert.ok(personal);
  const machine=randomUUID();
  async function runtime(space, mode) {
    return labSql(`INSERT INTO agent_runtime(workspace_id,owner_id,name,provider,runtime_mode,daemon_id,status,visibility)
      VALUES(:'space',:'owner','执行隔离验证','codex',:'mode',:'machine','online','private') RETURNING id`,
      {space:space.id,owner:a.user.id,machine,mode});
  }
  const memberRuntime=await runtime(workspace,"local");
  const personalRuntime=await runtime(personal,"local");
  const claimedPath=id=>"/daemon/runtimes/"+id+"/tasks/claim";
  const planningPath=id=>"/daemon/runtimes/"+id+"/planning/claim";
  const agent=await api(a,"/agents",{name:"派发隔离验证",runtime_id:memberRuntime});
  const issue=await api(a,"/issues",{title:"沙箱隔离任务 " + stamp,description:"团队仅见",status:"todo",suppress_run:true});
  const task=labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,context,status)
    VALUES(:'agent',:'runtime',:'issue',:'actor','{}','queued') RETURNING id`,
    {agent:agent.id,runtime:memberRuntime,issue:issue.id,actor:a.user.id});
  const plan=labSql(`INSERT INTO project_planning_request
    (id,project_id,workspace_id,agent_id,runtime_id,request_id,base_revision,input,input_hash,created_by)
    VALUES(gen_random_uuid(),gen_random_uuid(),:'ws',:'agent',:'runtime',gen_random_uuid()::text,1,'{"purpose":"task_draft"}','fixture',:'actor')
    RETURNING id`,{ws,agent:agent.id,runtime:memberRuntime,actor:a.user.id});
  await api(a,claimedPath(memberRuntime),{},{denied:[423]});
  await api(a,planningPath(memberRuntime),{},{denied:[423]});
  assert.deepEqual(await api(a,"/daemon/runtimes/"+memberRuntime+"/tasks/pending"),[]);
  for (const path of ["/daemon/tasks/claim","/daemon/claim"]) {
    assert.deepEqual(await api(a,path,{daemon_id:machine,runtime_ids:[memberRuntime,personalRuntime],max_tasks:3}),{tasks:[]});
  }
  // An old record describing itself as cloud carries no isolation proof.
  labSql("UPDATE agent_runtime SET runtime_mode='cloud' WHERE id=:'runtime'",{runtime:memberRuntime});
  await api(a,claimedPath(memberRuntime),{},{denied:[423]});
  assert.equal(labSql(`SELECT status||'|'||(dispatched_at IS NULL)::text FROM agent_task_queue WHERE id=:'task'`,{task}),"queued|true");
  assert.equal(labSql(`SELECT status||'|'||(result_token_hash IS NULL)::text FROM project_planning_request WHERE id=:'plan'`,{plan}),"queued|true");
  assert.deepEqual(await api(a,claimedPath(personalRuntime),{},{ws:personal.id}),{task:null});
  assert.deepEqual(await api(a,planningPath(personalRuntime),{},{ws:personal.id}),{request:null});
  console.log("PASS 无可信沙箱的团队机器不收到任务或规划内容；单领、批领、别名、待领取列表均不送出；个人领域入口仍可用。");
  process.exit(0);
}

if (process.argv.includes("--member-machine-team-share")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const second = await call(a, "/api/workspaces", { name: "机器共享验收 " + stamp, slug: "machine-" + stamp });
  const personal = (await api(a, "/workspaces")).find(space => space.kind === "personal");
  assert.ok(personal);
  const machine = randomUUID();
  async function register(space, type) {
    await api(a, "/daemon/register", {
      workspace_id: space.id, daemon_id: machine, device_name: "共享验收 " + stamp,
      launched_by: "desktop", runtimes: [{ name: "共享验收 " + type, type, runtime_mode: "local", status: "offline" }],
    }, { ws: space.id });
    const rows = await api(a, "/runtimes", undefined, { ws: space.id });
    const runtime = rows.find(row => row.daemon_id === machine && row.provider === type);
    assert.ok(runtime, "registered runtime is listed");
    return runtime.id;
  }
  const firstId = await register(workspace, "codex");
  const sameTeamId = await register(workspace, "claude");
  const secondId = await register(second, "codex");
  const personalId = await register(personal, "codex");
  async function share(space, id, visibility, sharedWith = []) {
    const response = await fetch(base + "/api/runtimes/" + id, {
      method: "PATCH",
      headers: { authorization: "Bearer " + a.token, "content-type": "application/json", "x-workspace-id": space.id },
      body: JSON.stringify({ visibility, shared_with: sharedWith }),
    });
    return [response.status, await response.json()];
  }
  const statuses = await Promise.all([
    share(workspace, firstId, "private", [b.user.id]),
    share(second, secondId, "public"),
  ]);
  assert.deepEqual(statuses.map(([code]) => code).sort(), [200, 409]);
  assert.equal(statuses.find(([code]) => code === 409)[1].code, "member_machine_already_shared");
  assert.equal((await share(personal, personalId, "public"))[0], 200);
  if (statuses[1][0] === 200) {
    assert.equal((await share(second, secondId, "private"))[0], 200);
    assert.equal((await share(workspace, firstId, "public"))[0], 200);
  }
  assert.equal((await share(workspace, sameTeamId, "public"))[0], 200);
  assert.equal((await share(workspace, firstId, "private"))[0], 200);
  assert.equal((await share(second, secondId, "public"))[0], 409, "other provider still keeps the original binding");
  assert.equal((await share(workspace, sameTeamId, "private"))[0], 200);
  assert.equal((await share(second, secondId, "public"))[0], 200);
  const fixturePath = process.env.MW_V3_MEMBER_MACHINE_DESKTOP;
  if (fixturePath) writeFileSync(fixturePath, JSON.stringify({
    email: a.user.email, password, first: workspace.slug, second: second.slug,
    source: second.name, target: workspace.name, machineLabel: "共享验收 " + stamp,
  }), {mode: 0o600});
  console.log("PASS 同机跨团队并发共享只成功一方；指定成员和公开共享均占用绑定，同团队多执行器共用绑定；最后一项撤销后可切团队，个人办公不占用团队绑定");
  process.exit(0);
}
if (process.argv.includes("--team-skill-import")) {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/, "use a disposable loopback API");
  const other = await call(a, "/api/workspaces", { name: "技能隔离 " + stamp, slug: "skill-other-" + stamp });
  const name = "market-skill-" + stamp;
  const folder = mkdtempSync(join(tmpdir(), "work-team-skill-"));
  let archive;
  try {
    writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: Team import regression\n---\n\n# Team import regression\n`);
    archive = execFileSync("zip", ["-q", "-", "SKILL.md"], { cwd: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const upload = (account, slug, id = other.id) => {
    const form = new FormData();
    form.append("file", new Blob([archive]), name + ".zip");
    form.append("on_conflict", "fail");
    return fetch(base + "/api/skills/import", {
      method: "POST",
      body: form,
      headers: {
        authorization: "Bearer " + account.token,
        "x-workspace-id": id,
        "x-workspace-slug": slug,
      },
    });
  };
  assert.equal((await upload(b, workspace.slug, ws)).status, 403);
  assert.ok([403, 404].includes((await upload(outsider, workspace.slug, ws)).status));
  const created = await upload(a, workspace.slug);
  assert.equal(created.status, 201, await created.clone().text());
  const { skill } = await created.json();
  assert.equal(skill.name, name);
  assert.equal((await upload(a, workspace.slug)).status, 409);
  assert.equal((await api(b, "/skills/" + skill.id)).name, name);
  await api(a, "/skills/" + skill.id, undefined, { ws: other.id, denied: [403, 404] });
  await api(b, "/skills/" + skill.id, undefined, { method: "DELETE", denied: [403] });
  console.log("PASS 团队技能归档包导入、同名冲突、普通成员只读与显式目标团队隔离");
  process.exit(0);
}
if (process.argv.includes("--action-inbox")) {
  const path="/workbench/inbox-actions";
  const second=await call(b,"/api/workspaces",{name:"另一团队 "+stamp,slug:"v4-inbox-"+stamp});
  const title="同名测试任务";
  const firstIssue=await api(a,"/issues",{title,assignee_type:"member",assignee_id:b.user.id,status:"todo"});
  const secondIssue=await api(b,"/issues",{title,assignee_type:"member",assignee_id:b.user.id,status:"todo"},{ws:second.id});
  const firstItem=(await api(b,path)).find(item=>item.issue_id===firstIssue.id);
  assert.ok(firstItem);
  const secondList=await api(b,path,undefined,{ws:second.id});
  assert.ok(secondList.every(item=>item.workspace_id===second.id && item.issue_id!==firstIssue.id));
  await api(b,"/inbox/"+firstItem.id+"/read",{});
  assert.equal((await api(b,path)).find(item=>item.id===firstItem.id).read,true);
  await api(c,path,{ids:[firstItem.id],processed:true},{method:"PUT"});
  assert.ok((await api(b,path)).some(item=>item.id===firstItem.id));
  await api(b,path,{ids:[firstItem.id],processed:true},{method:"PUT"});
  assert.ok(!(await api(b,path)).some(item=>item.id===firstItem.id));
  assert.ok((await api(b,path+"?processed=true")).some(item=>item.id===firstItem.id));
  assert.ok(!(await api(b,path+"?processed=true",undefined,{ws:second.id})).some(item=>item.id===firstItem.id));
  await api(b,path,{ids:[firstItem.id],processed:false},{method:"PUT"});
  assert.ok((await api(b,path)).some(item=>item.id===firstItem.id));
  const member=(await api(a,"/workspaces/"+ws+"/members")).find(item=>item.user_id===b.user.id);
  await api(a,"/workspaces/"+ws+"/members/"+member.id,undefined,{method:"DELETE"});
  await api(b,path,undefined,{denied:[403,404]});
  await api(b,"/issues/"+firstIssue.id,undefined,{denied:[403,404]});
  assert.equal((await api(b,"/issues/"+secondIssue.id,undefined,{ws:second.id})).title,title);
  console.log("PASS 待处理跨团队隔离、读取不处理、本人处理与恢复、移除成员后拒绝旧链接");
  process.exit(0);
}
if (process.argv.includes("--issue-time-reminders")) {
  const path = "/workbench/inbox-actions";
  const date = offset => labSql(
    "SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date + :'offset'::integer",
    { offset },
  );
  const task = await api(a, "/issues", {
    title: "任务时限提醒复验", status: "in_progress", due_date: date(-1),
    owner_member_id: a.user.id, assignee_type: "member", assignee_id: b.user.id,
  });
  const taskPath = "/issues/" + task.id;
  const scan = () => labSql("SELECT reconcile_issue_time_reminders()");
  const active = async who => (await api(who, path))
    .filter(row => row.issue_id === task.id && row.details?.time_reminder_cycle)
    .map(row => row.type).sort();
  const expectRecipients = async expected => {
    for (const who of [a, b]) assert.deepEqual(await active(who), expected);
    assert.deepEqual(await active(c), []);
  };
  assert.equal((await api(a, "/workbench/work-patrol")).enabled, false);
  labSql("UPDATE issue SET updated_at=now()-interval '8 days' WHERE id=:'id'", { id: task.id });
  scan();
  scan();
  await expectRecipients(["issue_stalled", "overdue"]);
  await api(b, taskPath, { due_date: date(1) }, { method: "PUT" });
  await expectRecipients([]);
  scan();
  scan();
  await expectRecipients(["due_soon"]);
  await api(b, taskPath, { status: "done" }, { method: "PUT" });
  scan();
  await expectRecipients([]);
  console.log("PASS 关闭巡检仍投递、负责人和执行者去重、改期清理逾期与停滞、临期提醒、完成后撤下");
  process.exit(0);
}
if (process.argv.includes("--review-reminders")) {
  const admin = await call(null, "/auth/password/register", { username: "mwadmin" + stamp, password });
  await invite(admin);
  const membersPath = "/workspaces/" + ws + "/members";
  const adminMember = (await api(a, membersPath)).find(row => row.user_id === admin.user.id);
  await api(a, membersPath + "/" + adminMember.id, { role: "admin" }, { method: "PATCH" });
  const project = await api(a, "/projects", { title: "验收催办", lead_type: "member", lead_id: c.user.id });
  const issue = await api(a, "/issues", {
    title: "待验收前置", status: "in_progress", project_id: project.id,
    owner_member_id: b.user.id, assignee_type: "member", assignee_id: a.user.id,
  });
  const next = await api(a, "/issues", {
    title: "下游未开工", status: "todo", project_id: project.id,
    assignee_type: "member", assignee_id: b.user.id,
  });
  const projectPath = "/projects/" + project.id;
  const { draft } = await api(a, projectPath + "/blueprint/draft", {});
  const nodes = [issue, next].map((item, index) => ({
    id: randomUUID(), issue_id: item.id, title: item.title, assignee_type: "member",
    assignee_id: [a, b][index].user.id, position: { x: index * 400, y: 80 },
  }));
  const { draft: saved } = await api(a, projectPath + "/blueprint/draft", {
    graph: { schema_version: 1, nodes, edges: [{ id: randomUUID(), from: nodes[0].id, to: nodes[1].id, handoff: "验收后开工" }] },
    expected_revision: draft.revision,
  }, { method: "PUT" });
  await api(a, projectPath + "/blueprint/publish", {
    request_id: randomUUID(), expected_revision: saved.revision, base_version: saved.base_version,
  });
  const delivery = "/workbench/issue-delivery/" + issue.id;
  await api(c, delivery, { action: "configure", required: true });
  await api(a, delivery, { action: "submit" });
  assert.equal((await api(a, "/workbench/work-patrol")).enabled, false);
  const scan = hours => labSql(`
    UPDATE issue_delivery_review SET submitted_at=now()-make_interval(hours => :'hours')
        WHERE issue_id=:'issue' AND decision IS NULL;
    SELECT reconcile_issue_review_reminders('24 hours','48 hours');
  `, { hours, issue: issue.id });
  const notices = async who => (await api(who, "/workbench/inbox-actions")).filter(
    row => row.issue_id === issue.id && row.type === "review_overdue",
  );
  scan(25);
  scan(25);
  assert.deepEqual((await notices(b)).map(row => row.details.round), [1]);
  for (const who of [a, c, admin]) assert.deepEqual(await notices(who), []);
  scan(49);
  scan(49);
  for (const who of [a, b, c, admin]) {
    const escalation = (await notices(who)).filter(row => row.details.round === 2);
    assert.equal(escalation.length, 1);
    assert.equal(escalation[0].details.blocks_blueprint, true);
    assert.match(escalation[0].body, /阻塞下游蓝图任务/);
  }
  await api(c, delivery, { action: "approve" }, { denied: [403] });
  await api(b, delivery, { action: "approve" });
  for (const who of [a, b, c, admin]) assert.deepEqual(await notices(who), []);
  console.log("PASS 主动巡检关闭时仍投递催办、负责人首轮、项目负责人和团队管理员升级抄送、蓝图阻塞标记、扣除旧待办");
  process.exit(0);
}
if (process.argv.includes("--issue-delivery")) {
  const project=await api(a,"/projects",{title:"V4 验收",lead_type:"member",lead_id:c.user.id});
  const issue=await api(a,"/issues",{title:"两轮交付",assignee_type:"member",assignee_id:b.user.id,status:"in_progress",project_id:project.id});
  const path="/workbench/issue-delivery/"+issue.id;
  await api(b,path,{action:"configure",required:true},{denied:[403]});
  assert.equal((await api(c,path)).canConfigure,true);
  assert.equal((await api(b,path)).canConfigure,false);
  await api(c,path,{action:"configure",required:true});
  await api(b,"/issues/"+issue.id,{status:"done"},{method:"PUT",denied:[400,409,422]});
  await api(b,path,{action:"submit"});
  assert.equal((await api(a,"/issues/"+issue.id)).status,"in_review");
  assert.ok((await api(a,"/workbench/inbox-actions")).some(item=>item.issue_id===issue.id && item.type==="review_requested"));
  await api(c,path,{action:"approve"},{denied:[403]});
  await api(a,"/issues/"+issue.id,{assignee_id:c.user.id},{method:"PUT",denied:[409]});
  await api(c,path,{action:"configure",required:false},{denied:[409]});
  await api(b,"/issues/"+issue.id,{owner_member_id:b.user.id},{method:"PUT",denied:[403]});
  await api(a,path,{action:"reject"},{denied:[422]});
  await api(a,path,{action:"reject",note:"补齐交付说明"});
  await api(b,path,{action:"submit"});
  await api(a,path,{action:"approve"});
  assert.equal((await api(a,"/issues/"+issue.id)).status,"done");
  const versions=(await api(a,path)).versions;
  assert.deepEqual(versions.map(row=>[row.version,row.decision,row.note]),[[2,"approved",""],[1,"returned","补齐交付说明"]]);
  assert.deepEqual(versions.map(row=>[row.submittedBy,row.ownerId,row.configuredBy,row.decidedBy]),
    [[b.user.id,a.user.id,c.user.id,a.user.id],[b.user.id,a.user.id,c.user.id,a.user.id]]);
  await api(c,"/issues/"+issue.id,{owner_member_id:b.user.id},{method:"PUT"});
  assert.equal((await api(a,"/issues/"+issue.id)).owner_member_id,b.user.id);
  const direct=await api(a,"/issues",{title:"人类免验",assignee_type:"member",assignee_id:b.user.id,status:"todo"});
  await api(b,"/workbench/issue-delivery/"+direct.id,{action:"submit"});
  assert.equal((await api(a,"/issues/"+direct.id)).status,"done");
  const legacy=await api(a,"/issues",{title:"旧状态入口审计",assignee_type:"member",assignee_id:b.user.id,status:"in_progress"});
  await api(c,"/issues/"+legacy.id,{status:"done"},{method:"PUT",denied:[409]});
  await api(b,"/issues/"+legacy.id,{status:"done"},{method:"PUT"});
  const legacyVersions=(await api(a,"/workbench/issue-delivery/"+legacy.id)).versions;
  assert.deepEqual(legacyVersions.map(row=>[row.version,row.decision,row.submittedBy]),[[1,"completed",b.user.id]]);
  const bounced=await api(a,"/issues",{title:"交付后改派给原负责人",assignee_type:"member",assignee_id:b.user.id,status:"in_progress"});
  const upload=new FormData();
  upload.append("file",new Blob(["他人已上传的真实交付"]),"已上传的交付.txt");
  const response=await fetch(base+"/api/upload-file",{
    method:"POST",headers:{authorization:"Bearer "+b.token,"x-workspace-id":ws},body:upload,
  });
  assert.ok(response.ok);
  await api(b,"/issues/"+bounced.id+"/comments",{
    content:"我上传的交付",type:"comment",request_id:randomUUID(),attachment_ids:[(await response.json()).id],
  });
  await api(a,"/issues/"+bounced.id,{assignee_id:a.user.id},{method:"PUT"});
  const bouncedPath="/workbench/issue-delivery/"+bounced.id;
  assert.equal((await api(a,bouncedPath)).mustReview,true);
  await api(a,"/issues/"+bounced.id,{status:"done"},{method:"PUT",denied:[409]});
  await api(a,bouncedPath,{action:"submit"});
  assert.equal((await api(a,"/issues/"+bounced.id)).status,"in_review");
  console.log("PASS 负责人专属验收、项目负责人设置、待验收禁止改派、免验审计、他人交付改派后仍需验收");
  process.exit(0);
}
if (process.argv.includes("--blueprint-auto-dispatch")) {
  const runtime = labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws','派发复验','local','codex','offline','private',:'owner') RETURNING id`, {ws, owner: a.user.id});
  const agent = await api(a, "/agents", {name: "自动派发复验", instructions: "核对交付", runtime_id: runtime});
  const teamPolicy = "/workbench/work-patrol";
  await api(a, teamPolicy, {enabled: false, help: true, sync: true, digest: true}, {method: "PUT"});
  const notice = async (issue, who = a) => (await api(who, "/workbench/inbox-actions")).filter(
    row => row.issue_id === issue.id && row.type === "blueprint_ready",
  );
  const startReminders = async (issue, who) => (await api(who, "/workbench/inbox-actions")).filter(
    row => row.issue_id === issue.id && row.type === "blueprint_start_overdue",
  );
  const scanStartReminders = () => labSql("SELECT reconcile_blueprint_start_reminders('24 hours')");
  const advanceReadyNotice = id => labSql(
    "UPDATE inbox_item SET created_at=now()-interval '25 hours' WHERE id=:'id' AND type='blueprint_ready'",
    {id},
  );
  const queueCount = issue => labSql("SELECT count(*) FROM agent_task_queue WHERE issue_id=:'issue'", {issue: issue.id});
  async function waitFor(check) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const result = await check();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.fail("自动派发轮询未达到预期");
  }
  async function scenario(title, upstreamStatus, includeAgent) {
    const project = await api(a, "/projects", {title, lead_type: "member", lead_id: a.user.id});
    const route = "/projects/" + project.id;
    const issue = (name, status, kind = "member", assignee = a.user.id) => api(a, "/issues", {
      title: name, status, project_id: project.id, assignee_type: kind, assignee_id: assignee, suppress_run: true,
    });
    const up = await issue("上游交付与补件", upstreamStatus);
    const human = await issue("下游人工开工", "todo");
    const ai = includeAgent ? await issue("下游智能体", "todo", "agent", agent.id) : null;
    const rootAI = includeAgent ? await issue("发布立即派发", "todo", "agent", agent.id) : null;
    const nodes = [up, human, ...(ai ? [ai, rootAI] : [])].map((item, index) => ({
      id: randomUUID(), issue_id: item.id, title: item.title, assignee_type: index < 2 ? "member" : "agent",
      assignee_id: index < 2 ? a.user.id : agent.id, position: {x: index * 340, y: 80},
    }));
    const edges = nodes.slice(1, includeAgent ? 3 : 2).map(node => ({
      id: randomUUID(), from: nodes[0].id, to: node.id, handoff: "正式文件", requires_delivery: true,
    }));
    const {draft} = await api(a, route + "/blueprint/draft", {});
    const saved = (await api(a, route + "/blueprint/draft", {
      graph: {schema_version: 1, nodes, edges}, expected_revision: draft.revision,
    }, {method: "PUT"})).draft;
    const publish = {request_id: randomUUID(), expected_revision: saved.revision, base_version: saved.base_version};
    const preview = await api(a, route + "/blueprint/publish-preview", publish);
    assert.equal(preview.automatic_agent_count, includeAgent ? 1 : 0);
    assert.equal((await api(a, route + "/start-tasks")).version, 0);
    if (ai) assert.equal(queueCount(ai), "0");
    assert.equal((await notice(human)).length, 0);
    await api(a, route + "/blueprint/publish", publish);
    assert.equal((await api(a, route + "/start-tasks")).automatic, true);
    return {project, route, up, human, ai, rootAI};
  }
  async function requestFile(issue) {
    const file = new FormData();
    file.append("file", new Blob(["交付物真实文件内容"]), "已签收交付.txt");
    const response = await fetch(base + "/api/upload-file", {
      method: "POST", headers: {authorization: "Bearer " + a.token, "x-workspace-id": ws}, body: file,
    });
    assert.ok(response.ok);
    const attachment = await response.json();
    const requestId = randomUUID();
    await api(a, "/workbench/issue-delivery/" + issue.id, {action: "request_supplement", requestId, attachmentIds: [attachment.id]});
    return requestId;
  }
  const {project, route, up, human, ai, rootAI} = await scenario("自动派发完整链路", "in_review", true);
  const state = async issue => (await api(a, route + "/start-tasks")).items.find(row => row.issue_id === issue.id);
  const delivery = "/workbench/issue-delivery/" + up.id;
  await waitFor(() => queueCount(rootAI) === "1");
  assert.match((await state(human)).reason, /等待前置/);
  assert.equal((await notice(human)).length, 0);
  assert.equal(queueCount(ai), "0");
  await api(a, delivery, {action: "approve"});
  assert.match((await state(human)).reason, /缺件/);
  assert.equal((await notice(human)).length, 0);
  const requestId = await requestFile(up);
  assert.equal(queueCount(ai), "0");
  await api(a, delivery, {action: "confirm_supplement", requestId});
  await waitFor(async () => (await notice(human)).length === 1 && queueCount(ai) === "1");
  const humanState = await state(human);
  assert.match(humanState.reason, /已通知/);
  assert.equal((await api(a, "/issues/" + human.id)).status, "todo");
  const manual = await api(a, route + "/start-tasks", {version: 1, request_id: randomUUID(), items: [humanState]});
  assert.equal(manual.items[0].status, "failed");
  assert.equal((await notice(human)).length, 1);
  assert.equal(queueCount(ai), "1");
  const [firstReady] = await notice(human);
  advanceReadyNotice(firstReady.id);
  scanStartReminders();
  scanStartReminders();
  assert.deepEqual((await startReminders(human, a)).map(row => row.details.ready_id), [firstReady.id]);
  await api(a, "/issues/" + human.id, {assignee_id: b.user.id}, {method: "PUT"});
  assert.deepEqual(await startReminders(human, a), []);
  const secondReady = await waitFor(async () => (await notice(human, b))[0]);
  assert.notEqual(secondReady.id, firstReady.id);
  scanStartReminders();
  assert.deepEqual(await startReminders(human, b), []);
  advanceReadyNotice(secondReady.id);
  scanStartReminders();
  assert.deepEqual((await startReminders(human, b)).map(row => row.details.ready_id), [secondReady.id]);
  const run = labSql("SELECT id FROM agent_task_queue WHERE issue_id=:'issue'", {issue: ai.id});
  assert.equal(labSql("UPDATE agent_task_queue SET status='dispatched' WHERE id=:'id' RETURNING status", {id: run}), "dispatched");
  await api(a, delivery, {action: "reopen"});
  assert.equal((await notice(human)).length, 0);
  assert.equal((await notice(human, b)).length, 0);
  scanStartReminders();
  assert.deepEqual(await startReminders(human, b), []);
  assert.throws(() => labSql("UPDATE agent_task_queue SET status='running',started_at=now() WHERE id=:'id'", {id: run}), /前置交付已变更/);
  assert.equal(queueCount(ai), "1");
  assert.equal(labSql(`SELECT count(*) FROM project_start_request WHERE project_id=:'project'
    AND issue_id=:'issue' AND result->>'status'='queued'`, {project: project.id, issue: ai.id}), "1");
  if (process.env.MW_V4_DESKTOP_FIXTURE) {
    const {writeFile} = await import("node:fs/promises");
    const desktop = await scenario("桌面蓝图自动派发", "done", false);
    await requestFile(desktop.up);
    await writeFile(process.env.MW_V4_DESKTOP_FIXTURE, JSON.stringify({
      owner: a.user.email, password, workspace: workspace.slug, project: desktop.project.id,
      issue: desktop.up.id, downstream: desktop.human.id,
    }), {mode: 0o600});
  }
  console.log("PASS 草稿零派发、预览计数、发布派发、待验收和历史缺件锁定、补件后人机分流、重复请求及领取竞态");
  console.log("PASS 开工催办去重、改派后旧催办撤回、新执行者独立计时、前置重开后不再显示催办");
  process.exit(0);
}
if (process.argv.includes("--blueprint-delivery-gate")) {
  const project=await api(a,"/projects",{title:"前置交付门禁",lead_type:"member",lead_id:a.user.id});
  const route="/projects/"+project.id;
  const up=await api(a,"/issues",{title:"上游",assignee_type:"member",assignee_id:b.user.id,status:"in_progress",project_id:project.id});
  const down=await api(a,"/issues",{title:"下游",assignee_type:"member",assignee_id:c.user.id,status:"todo",project_id:project.id});
  const {draft}=await api(a,route+"/blueprint/draft",{});
  const addNode=(issue,assignee,x)=>({
    id:randomUUID(),issue_id:issue.id,title:issue.title,assignee_type:"member",assignee_id:assignee.id,position:{x,y:80},
  });
  const first=addNode(up,b.user,0), second=addNode(down,c.user,400);
  const graph={schema_version:1,nodes:[first,second],edges:[
    {id:randomUUID(),from:first.id,to:second.id,handoff:"验收文件",requires_delivery:true},
  ]};
  const saved=(await api(a,route+"/blueprint/draft",{graph,expected_revision:draft.revision},{method:"PUT"})).draft;
  await api(a,route+"/blueprint/publish",{request_id:randomUUID(),expected_revision:saved.revision,base_version:saved.base_version});
  const delivery="/workbench/issue-delivery/"+up.id;
  await api(a,delivery,{action:"configure",required:true});
  await api(b,delivery,{action:"submit"},{denied:[409]});
  const waiting=async ()=>(await api(a,route+"/start-tasks")).items.find(row=>row.issue_id===down.id);
  assert.match((await waiting()).reason,/等待前置/);
  const upload=new FormData();
  upload.append("file",new Blob(["可验证的实际文件内容"]),"交付记录.txt");
  const response=await fetch(base+"/api/upload-file",{
    method:"POST",headers:{authorization:"Bearer "+b.token,"x-workspace-id":ws},body:upload,
  });
  assert.ok(response.ok,"交付附件 HTTP "+response.status);
  const attachment=await response.json();
  await api(b,"/issues/"+up.id+"/comments",{content:"提交交付文件",type:"comment",request_id:randomUUID(),attachment_ids:[attachment.id]});
  await api(b,delivery,{action:"submit"});
  assert.match((await waiting()).reason,/等待前置/);
  await api(a,delivery,{action:"approve"});
  const ready=await waiting();
  assert.equal(ready.reason,"");
  const handoff={version:1,items:[ready],request_id:randomUUID()};
  const firstDispatch=await api(a,route+"/start-tasks",handoff);
  assert.equal(firstDispatch.items[0].status,"notified");
  assert.deepEqual(await api(a,route+"/start-tasks",handoff),firstDispatch);
  assert.equal((await api(a,route+"/start-tasks",{...handoff,request_id:randomUUID()})).items[0].status,"failed");
  console.log("PASS 发布后的文件门禁拦截缺件、待验收不放行、审计覆盖后仅派发一次");
  process.exit(0);
}
if (process.argv.includes("--blueprint-run-input")) {
  const project = await api(a, "/projects", {title: "运行输入冻结", description: "项目规范初版", lead_type: "member", lead_id: a.user.id});
  const route = "/projects/" + project.id;
  const makeIssue = (title, who, status = "todo") => api(a, "/issues", {
    title, status, description: "原始任务说明", project_id: project.id, assignee_type: "member", assignee_id: who.user.id,
  });
  const [up, middle, downstream] = await Promise.all([
    makeIssue("已验收的跨级前置", b, "done"), makeIssue("中间交付", b, "done"), makeIssue("下游运行输入", a),
  ]);
  const {draft} = await api(a, route + "/blueprint/draft", {});
  const nodes = [up, middle, downstream].map((item, index) => ({
    id: randomUUID(), issue_id: item.id, title: item.title, assignee_type: "member",
    assignee_id: index === 2 ? a.user.id : b.user.id, position: {x: index * 360, y: 80},
  }));
  const edges = nodes.slice(1).map((node, index) => ({
    id: randomUUID(), from: nodes[index].id, to: node.id, handoff: "前置交付",
  }));
  const saved = (await api(a, route + "/blueprint/draft", {
    graph: {schema_version: 1, nodes, edges}, expected_revision: draft.revision,
  }, {method: "PUT"})).draft;
  await api(a, route + "/blueprint/publish", {
    request_id: randomUUID(), expected_revision: saved.revision, base_version: saved.base_version,
  });
  async function upload(name, contents) {
    const data = new FormData();
    data.append("file", new Blob([contents]), name);
    const response = await fetch(base + "/api/upload-file", {
      method: "POST", headers: {authorization: "Bearer " + b.token, "x-workspace-id": ws}, body: data,
    });
    assert.ok(response.ok, "upload HTTP " + response.status);
    return response.json();
  }
  async function supplement(issue, file) {
    const path = "/workbench/issue-delivery/" + issue.id;
    const requestId = randomUUID();
    await api(b, path, {action: "request_supplement", requestId, attachmentIds: [file.id]});
    await api(a, path, {action: "confirm_supplement", requestId});
  }
  async function confirmMiddle() {
    const path = "/workbench/issue-delivery/" + middle.id;
    const review = await api(a, path);
    assert.ok(review.prerequisiteReviewId);
    await api(a, path, {action: "confirm_prerequisites", prerequisiteReviewId: review.prerequisiteReviewId});
  }
  const first = await upload("已确认上游-v1.txt", "冻结的第一版原文");
  await supplement(up, first);
  await confirmMiddle();
  const input = "/workbench/blueprint-run-input/" + downstream.id;
  const initial = await api(a, input);
  assert.equal(initial.runId, null);
  assert.equal(initial.version, 1);
  assert.deepEqual(initial.materials.map(file => [file.id, file.depth, file.version]), [[first.id, 2, 1]]);
  await api(outsider, input, undefined, {denied: [403, 404]});
  const runtime = labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws','冻结复验','local','codex','offline','private',:'owner') RETURNING id`, {ws, owner: a.user.id});
  const agent = await api(a, "/agents", {name: "冻结复验 " + stamp, instructions: "核对版本", runtime_id: runtime});
  const queue = () => labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,context,status)
    VALUES(:'agent',:'runtime',:'issue','{}','queued') RETURNING id`, {agent: agent.id, runtime, issue: downstream.id});
  const run = queue();
  const readSnapshot = run => JSON.parse(labSql("SELECT snapshot FROM blueprint_run_input WHERE run_id=:'id'", {id: run}));
  const second = await upload("已确认上游-v2.txt", "在入队后、派发前确认的新原文");
  await supplement(up, second);
  await confirmMiddle();
  labSql("UPDATE agent_task_queue SET status='dispatched',dispatched_at=now() WHERE id=:'id'", {id: run});
  const start = readSnapshot(run);
  assert.equal(start.project_goal, "项目规范初版");
  assert.deepEqual(start.materials.map(file => file.version), [2, 2]);
  assert.ok(start.materials.some(file => file.id === second.id));
  const third = await upload("已确认上游-v3.txt", "运行中新增且确认的交付");
  await supplement(up, third);
  await confirmMiddle();
  await api(a, route, {description: "项目规范第二版"}, {method: "PUT"});
  await api(a, "/issues/" + downstream.id, {description: "运行后更新的验收说明"}, {method: "PUT"});
  await api(b, "/attachments/" + first.id, undefined, {method: "DELETE", denied: [409]});
  labSql(`UPDATE agent_task_queue SET status='running',started_at=now() WHERE id=:'id'`, {id: run});
  const frozen = await api(a, input);
  assert.equal(frozen.runId, run);
  assert.ok(frozen.changedAt);
  assert.equal(frozen.projectSpecRevision, initial.projectSpecRevision);
  assert.ok(!frozen.materials.some(file => file.id === third.id));
  assert.deepEqual(readSnapshot(run), start);
  const scoped = {token: "mat_" + randomUUID()};
  labSql(`INSERT INTO task_token(token_hash,task_id,agent_id,workspace_id,user_id,expires_at)
    VALUES(:'hash',:'run',:'agent',:'ws',:'owner',now()+interval '5 minutes')`, {
    hash: createHash("sha256").update(scoped.token).digest("hex"), run, agent: agent.id, ws, owner: a.user.id,
  });
  assert.equal((await api(scoped, route)).description, "项目规范初版");
  assert.equal((await api(scoped, "/issues/" + downstream.id)).description, start.description);
  const scopedFiles = await api(scoped, "/issues/" + up.id + "/attachments");
  assert.deepEqual(scopedFiles.map(file => file.id).sort(), [first.id, second.id].sort());
  await api(scoped, "/attachments/" + third.id + "/download", undefined, {denied: [404]});
  assert.equal((await api(a, route)).description, "项目规范第二版");
  assert.equal((await api(a, "/issues/" + downstream.id)).description, "运行后更新的验收说明");
  labSql("UPDATE agent_task_queue SET status='failed',completed_at=now() WHERE id=:'id'", {id: run});
  const retry = queue();
  labSql("UPDATE agent_task_queue SET status='dispatched',dispatched_at=now() WHERE id=:'id'", {id: retry});
  const latest = readSnapshot(retry);
  assert.equal(latest.project_goal, "项目规范第二版");
  assert.equal(latest.description, "运行后更新的验收说明");
  assert.ok(latest.materials.some(file => file.id === third.id && file.version === 3));
  const tracking = await api(b, input);
  assert.equal(tracking.runId, retry);
  assert.equal(tracking.changedAt, null);
  if (process.env.MW_V4_DESKTOP_FIXTURE) {
    const {writeFile} = await import("node:fs/promises");
    await api(a, "/issues/" + downstream.id, {description: "桌面验收前更新说明"}, {method: "PUT"});
    await writeFile(process.env.MW_V4_DESKTOP_FIXTURE, JSON.stringify({
      owner: a.user.email, password, workspace: workspace.slug, issue: downstream.id, title: downstream.title,
    }), {mode: 0o600});
  }
  console.log("PASS 入队后派发前取最新，跨级只取验收交付，运行内冻结、文件保护、变更提示和重跑取最新");
  process.exit(0);
}
if (process.argv.includes("--blueprint-cancellation")) {
  const project = await api(a, "/projects", { title: "蓝图取消裁决", lead_type: "member", lead_id: c.user.id });
  const route = "/projects/" + project.id;
  const queue = "/workbench/project-cancellations/" + project.id;
  const path = item => "/workbench/issue-cancellation/" + item.id;
  const status = item => api(a, "/issues/" + item.id).then(result => result.status);
  const issue = title => api(a, "/issues", {
    title, status: "todo", assignee_type: "member", assignee_id: b.user.id, project_id: project.id,
  });
  const variants = ["reconnect", "skip", "cascade"];
  const chains = [];
  for (const decision of variants) {
    chains.push({ decision, items: await Promise.all(["前置", "申请取消", "直接下游", "跨级下游"].map(
      label => issue(decision + " · " + label),
    )) });
  }
  const leaf = await issue("独立取消");
  const desktop = await Promise.all(["桌面复验 · 申请取消", "桌面复验 · 下游"].map(issue));
  const nodes = [...chains.flatMap(chain => chain.items), leaf, ...desktop].map((item, index) => ({
    id: randomUUID(), issue_id: item.id, title: item.title, assignee_type: "member",
    assignee_id: b.user.id, position: { x: index % 4 * 300, y: Math.floor(index / 4) * 170 },
  }));
  const nodeOf = item => nodes.find(node => node.issue_id === item.id).id;
  const link = (from, to, requires_delivery = false) => ({
    id: randomUUID(), from: nodeOf(from), to: nodeOf(to), handoff: "前置交付", requires_delivery,
  });
  const edges = chains.flatMap(({items: [up, target, downstream, tail]}) => [
    link(up, target), link(target, downstream, true), link(downstream, tail),
  ]);
  edges.push(link(...desktop));
  const { draft } = await api(a, route + "/blueprint/draft", {});
  const saved = (await api(a, route + "/blueprint/draft", {
    graph: {schema_version: 1, nodes, edges}, expected_revision: draft.revision,
  }, {method: "PUT"})).draft;
  await api(a, route + "/blueprint/publish", {
    request_id: randomUUID(), expected_revision: saved.revision, base_version: saved.base_version,
  });
  await api(a, route + "/blueprint/draft", {});
  const activeDraft = (await api(a, route + "/blueprint/draft")).draft;
  await api(b, path(leaf), {action: "direct"}, {denied: [403]});
  await api(c, path(leaf), {action: "direct"});
  assert.equal(await status(leaf), "cancelled");
  for (const [index, {decision, items: [up, target, downstream, tail]}] of chains.entries()) {
    assert.deepEqual(await api(a, path(target)), {action: "request"});
    assert.deepEqual(await api(c, path(target)), {action: ""});
    await api(c, "/issues/" + target.id, {status: "cancelled"}, {method: "PUT", denied: [409]});
    await api(c, path(target), {action: "direct"}, {denied: [409]});
    await api(b, path(target), {action: "request"}, {denied: [403]});
    await api(c, path(target), {action: "request"}, {denied: [403]});
    await api(a, path(target), {action: "request"});
    await api(a, path(target), {action: "request"});
    assert.deepEqual(await api(a, path(target)), {action: "pending"});
    const notice = async who => (await api(who, "/workbench/inbox-actions")).filter(
      row => row.issue_id === target.id && row.type === "blueprint_cancellation",
    );
    assert.equal((await notice(c)).length, 1);
    assert.equal((await notice(a)).length, 0);
    assert.equal((await api(a, queue)).length, 0);
    const row = (await api(c, queue)).find(row => row.issueId === target.id);
    assert.equal(row.version, index + 1);
    assert.equal(row.downstreamCount, 2);
    const body = {action: decision, requestId: row.id, version: row.version};
    await api(a, path(target), body, {denied: [403]});
    await api(c, path(target), {...body, version: 0}, {denied: [409]});
    await api(c, path(target), body);
    await api(c, path(target), body);
    assert.equal(await status(target), "cancelled");
    assert.equal(await status(up), "todo");
    assert.equal((await notice(c)).length, 0);
    const {versions: [current, ...history]} = await api(a, route + "/blueprint/versions");
    assert.equal(current.number, row.version + 1);
    assert.ok(history[0].graph.edges.some(edge => edge.from === nodeOf(target)));
    assert.ok(!current.graph.edges.some(edge => edge.from === nodeOf(target)));
    assert.equal(current.graph.nodes.some(node => node.issue_id === target.id), decision !== "reconnect");
    if (decision === "reconnect") {
      const reconnected = current.graph.edges.find(edge => edge.from === nodeOf(up) && edge.to === nodeOf(downstream));
      assert.equal(reconnected?.requires_delivery, true);
      assert.match((await api(a, "/workbench/issue-delivery/" + downstream.id)).prerequisiteReason, /等待前置/);
    }
    if (decision === "skip") {
      assert.equal(await status(downstream), "todo");
      assert.equal((await api(a, "/workbench/issue-delivery/" + downstream.id)).prerequisiteReason, "");
    }
    if (decision === "cascade") {
      assert.equal(await status(downstream), "cancelled");
      assert.equal(await status(tail), "cancelled");
    }
  }
  assert.deepEqual((await api(a, route + "/blueprint/draft")).draft, activeDraft);
  if (process.env.WORKBENCH_TEST_LAB === "1") {
    assert.equal(labSql("SELECT count(*) FROM blueprint_cancellation WHERE project_id='" + project.id + "' AND decision IS NOT NULL").trim(), "4");
  }
  if (process.env.MW_V4_DESKTOP_FIXTURE) {
    const {writeFile} = await import("node:fs/promises");
    await writeFile(process.env.MW_V4_DESKTOP_FIXTURE, JSON.stringify({
      owner: a.user.email, lead: c.user.email, password, workspace: workspace.slug,
      project: project.id, issue: desktop[0].id, identifier: desktop[0].identifier, title: desktop[0].title,
    }), {mode: 0o600});
  }
  console.log("PASS 取消权限、旧状态接口防断链、去重通知、三种裁决、历史与活动草案、幂等与审计");
  process.exit(0);
}
if (process.argv.includes("--blueprint-prerequisite-review")) {
  const project = await api(a, "/projects", { title: "蓝图重开复核", lead_type: "member", lead_id: c.user.id });
  const projectPath = "/projects/" + project.id;
  const issue = (title, status, executor) => api(a, "/issues", {
    title, status, assignee_type: "member", assignee_id: executor.user.id, project_id: project.id,
  });
  const up = await issue("A 前置完成", "done", b);
  const middle = await issue("B 已完成中间节点", "done", b);
  const review = await issue("C 暂待验收", "in_review", b);
  const later = await issue("D 未开工", "todo", b);
  const { draft } = await api(a, projectPath + "/blueprint/draft", {});
  const nodes = [up, middle, review, later].map((item, index) => ({
    id: randomUUID(), issue_id: item.id, title: item.title, assignee_type: "member",
    assignee_id: b.user.id, position: { x: index * 400, y: 80 },
  }));
  const edges = nodes.slice(1).map((node, index) => ({ id:randomUUID(), from:nodes[index].id,to:node.id,handoff:"前置交付" }));
  const saved = (await api(a, projectPath + "/blueprint/draft", {
    graph:{schema_version:1,nodes,edges}, expected_revision:draft.revision,
  }, { method:"PUT" })).draft;
  await api(a, projectPath + "/blueprint/publish", { request_id:randomUUID(), expected_revision:saved.revision, base_version:saved.base_version });
  const path = item => "/workbench/issue-delivery/" + item.id;
  const read = item => api(a,path(item));
  const mark = item => read(item).then(result=>result.prerequisiteReviewId);
  const status = item => api(a,"/issues/"+item.id).then(result=>result.status);
  const pending = async (who,item) => (await api(who,"/workbench/inbox-actions"))
    .some(row=>row.issue_id===item.id && row.type==="blueprint_prerequisite_review");
  await api(b,path(up),{action:"reopen"},{denied:[403]});
  await api(a,"/issues/"+up.id,{status:"in_progress"},{method:"PUT",denied:[409]});
  await api(c,path(up),{action:"reopen"});
  assert.deepEqual(await Promise.all([up,middle,review,later].map(status)),["in_progress","done","in_review","todo"]);
  const middleGeneration=await mark(middle), reviewGeneration=await mark(review);
  assert.ok(middleGeneration && reviewGeneration);
  assert.equal(await mark(later),null);
  assert.ok(await pending(a,middle) && await pending(b,middle));
  assert.equal(await pending(c,middle),false);
  assert.match((await read(middle)).prerequisiteReason,/等待前置/);
  await api(a,path(middle),{action:"confirm_prerequisites",prerequisiteReviewId:middleGeneration},{denied:[409]});
  await api(a,path(review),{action:"approve",prerequisiteReviewId:reviewGeneration},{denied:[409]});
  await api(b,"/issues/"+later.id,{status:"in_progress"},{method:"PUT",denied:[409]});
  await api(b,path(up),{action:"submit"});
  await api(b,path(middle),{action:"confirm_prerequisites",prerequisiteReviewId:middleGeneration},{denied:[403]});
  await api(a,path(middle),{action:"confirm_prerequisites",prerequisiteReviewId:middleGeneration});
  assert.equal(await status(middle),"done");
  assert.equal(await pending(a,middle),false);
  assert.equal((await read(review)).prerequisiteReason,"");
  await api(a,path(review),{action:"approve"},{denied:[409]});
  await api(a,path(review),{action:"approve",prerequisiteReviewId:randomUUID()},{denied:[409]});
  await api(a,path(review),{action:"approve",prerequisiteReviewId:reviewGeneration});
  assert.equal(await status(review),"done");
  const ready=(await api(a,projectPath+"/start-tasks")).items.find(row=>row.issue_id===later.id);
  assert.equal(ready.reason,"");
  await api(b,"/issues/"+later.id,{status:"in_progress"},{method:"PUT"});
  assert.equal(await status(later),"in_progress");
  await api(a,path(up),{action:"reopen"});
  assert.notEqual(await mark(middle),middleGeneration);
  assert.ok(await mark(later));
  console.log("PASS 前置重开权限、跨三级复核、未开工锁回、逐级复核、过期确认拦截、保留已完成状态");
  process.exit(0);
}
if (process.argv.includes("--delivery-supplement")) {
  const project = await api(a, "/projects", { title: "历史缺件复验", lead_type: "member", lead_id: a.user.id });
  const route = "/projects/" + project.id;
  const up = await api(a, "/issues", { title: "已结束的上游", assignee_type: "member", assignee_id: b.user.id, status: "done", project_id: project.id });
  const down = await api(a, "/issues", { title: "等待文件的下游", assignee_type: "member", assignee_id: c.user.id, status: "todo", project_id: project.id });
  const { draft } = await api(a, route + "/blueprint/draft", {});
  const node = (issue, who, x) => ({ id: randomUUID(), issue_id: issue.id, title: issue.title, assignee_type: "member", assignee_id: who.user.id, position: { x, y: 80 } });
  const first = node(up, b, 0), second = node(down, c, 400);
  const graph = { schema_version: 1, nodes: [first, second], edges: [
    { id: randomUUID(), from: first.id, to: second.id, handoff: "验收文件", requires_delivery: true },
  ] };
  const saved = (await api(a, route + "/blueprint/draft", { graph, expected_revision: draft.revision }, { method: "PUT" })).draft;
  await api(a, route + "/blueprint/publish", { request_id: randomUUID(), expected_revision: saved.revision, base_version: saved.base_version });
  const delivery = "/workbench/issue-delivery/" + up.id;
  const waiting = async () => (await api(a, route + "/start-tasks")).items.find(row => row.issue_id === down.id);
  const verifyReady = async () => {
    const state = await api(a, "/workbench/issue-delivery/" + down.id);
    assert.equal(state.prerequisiteReason, "");
    // Auto-dispatch may already have notified the human assignee.
    assert.match((await waiting()).reason, /^(?:已通知负责人，请在任务页跟进)?$/);
  };
  async function upload(who, filename) {
    const data = new FormData();
    data.append("file", new Blob(["实际补件内容"]), filename);
    const response = await fetch(base + "/api/upload-file", {
      method: "POST", headers: { authorization: "Bearer " + who.token, "x-workspace-id": ws }, body: data,
    });
    assert.ok(response.ok, "补件上传 HTTP " + response.status);
    return response.json();
  }
  const file = await upload(b, "原始交付补件.txt");
  const foreign = await upload(c, "他人文件.txt");
  const ask = { action: "request_supplement", requestId: randomUUID(), attachmentIds: [file.id] };
  assert.match((await waiting()).reason, /缺件/);
  if (process.env.WORKBENCH_TEST_LAB === "1") {
    await api(a, "/workbench/work-patrol", { enabled: false, help: true, sync: true, digest: true }, { method: "PUT" });
    const checkMissingNotices = who => api(who, "/workbench/inbox-actions").then(rows=>
      rows.filter(row=>row.issue_id===up.id && row.type==="blueprint_delivery_missing"));
    labSql("SELECT reconcile_blueprint_missing_delivery()");
    labSql("SELECT reconcile_blueprint_missing_delivery()");
    assert.equal((await checkMissingNotices(a)).length, 1);
    const executorNotices = await checkMissingNotices(b);
    assert.equal(executorNotices.length, 1);
    assert.equal((await checkMissingNotices(c)).length, 0);
    await api(b, "/workbench/inbox-actions", { ids: [executorNotices[0].id], processed: true }, { method: "PUT" });
    labSql("SELECT reconcile_blueprint_missing_delivery()");
    assert.equal((await checkMissingNotices(b)).length, 0);
  }
  await api(b, "/issues/" + up.id, { attachment_ids: [file.id] }, { method: "PUT", denied: [409] });
  await api(c, delivery, ask, { denied: [403] });
  await api(b, delivery, { ...ask, attachmentIds: [foreign.id] }, { denied: [409] });
  await api(b, delivery, ask);
  await api(b, delivery, ask);
  assert.match((await waiting()).reason, /缺件/);
  assert.equal((await api(a, delivery)).supplement.id, ask.requestId);
  assert.equal((await api(c, delivery)).supplement, null);
  const notices = async () => (await api(a, "/workbench/inbox-actions")).filter(row => row.issue_id === up.id && row.type === "delivery_supplement");
  assert.equal((await notices()).length, 1);
  const confirm = { action: "confirm_supplement", requestId: ask.requestId };
  await api(b, delivery, confirm, { denied: [403] });
  const download = "/attachments/" + file.id + "/download";
  await api(c, download, undefined, { denied: [404] });
  assert.equal(await api(a, download), "实际补件内容");
  await api(a, delivery, confirm);
  await api(a, delivery, confirm);
  await verifyReady();
  assert.equal((await notices()).length, 0);
  assert.ok(!(await api(a, "/workbench/inbox-actions")).some(row=>row.issue_id===up.id && row.type==="blueprint_delivery_missing"));
  if (process.env.WORKBENCH_TEST_LAB === "1") {
    labSql("SELECT reconcile_blueprint_missing_delivery()");
    assert.equal(labSql("SELECT count(*) FROM blueprint_missing_delivery_notice WHERE issue_id=:'issue'", { issue: up.id }), "0");
  }
  const reviewed = (await api(a, delivery)).versions;
  assert.deepEqual(reviewed.map(row => [row.version, row.decision, row.attachments[0].id]), [[1, "approved", file.id]]);
  const later = await upload(b, "后续补件.txt");
  const laterAsk = { ...ask, requestId: randomUUID(), attachmentIds: [later.id] };
  await api(b, delivery, laterAsk);
  await verifyReady();
  await api(b, delivery, { action: "withdraw_supplement", requestId: laterAsk.requestId });
  assert.equal((await api(a, delivery)).supplement, null);
  assert.deepEqual((await api(a, delivery)).versions, reviewed);
  console.log("PASS 补件前缺件、申请未放行、负责人确认后就绪、越权与重试、撤回保留旧交付");
  process.exit(0);
}
if (crossRoom) {
  const fixturePath = process.env.MW_V4_SIDECAR_DESKTOP;
  assert.ok(fixturePath, "set an isolated sidecar fixture path");
  if (process.argv.includes("--seed")) {
    const issue=await api(a,"/issues",{title:"星桥上线验收核对",status:"todo",assignee_type:"member",assignee_id:b.user.id});
    const room = (title,members) => api(a,"/workbench/rooms",{title,kind:"group",members});
    const send = (who,source,content,workspace=ws) => api(who,`/workbench/rooms/${source.id}/messages`,{
      request_id:randomUUID(),content,
    },{ws:workspace});
    const first=await room("星桥接口联调",[b.user.id]);
    const second=await room("星桥灰度复核",[b.user.id]);
    const forbidden=await room("星桥保密讨论",[c.user.id]);
    await send(a,first,"星桥上线核对结果：接口联调校验码为 LINK_904。");
    for (let n=0;n<6;n++) await send(a,first,`这是后续无关消息 ${n+1}。`);
    await send(a,second,"星桥上线核对结果：灰度复核校验码为 CANARY_271。");
    await send(a,forbidden,"星桥上线核对结果：保密校验码为 FORBIDDEN_624。");
    const foreign=await call(b,"/api/workspaces",{name:"星桥跨团队边界",slug:"foreign-"+stamp});
    const foreignInvite=await api(b,`/workspaces/${foreign.id}/members`,{email:outsider.user.email,role:"member"},{ws:foreign.id});
    await api(outsider,`/invitations/${foreignInvite.id}/accept`,{},{ws:foreign.id});
    const other=await api(b,"/workbench/rooms",{title:"另一团队星桥群",kind:"group",members:[outsider.user.id]},{ws:foreign.id});
    await send(b,other,"星桥上线核对结果：另一团队校验码为 FOREIGN_130。",foreign.id);
    writeFileSync(fixturePath,JSON.stringify({
      member:{email:b.user.email,token:b.token}, outsider:{email:c.user.email,token:c.token},
      password, workspace:ws, slug:workspace.slug, issue:issue.id, names:[first.title,second.title], rooms:[first.id,second.id],
    }),{mode:0o600});
    console.log("PASS 已通过真实接口创建同团队、跨团队和群外测试数据");
    process.exit(0);
  }
  const fixture=JSON.parse(readFileSync(fixturePath,"utf8"));
  if (process.argv.includes("--home")) {
    const home=(who,path,body,options)=>api(who,"/workbench"+path,body,{ws:fixture.workspace,...options});
    const title="团队 Work 私密来源复验";
    const askHome=async(who,conversationId,prompt)=>{
      const requestId=randomUUID();
      await home(who,"/messages",{conversationId,prompt,requestId});
      const message=await waitResult(()=>home(who,"/messages/"+requestId),result=>result.status!=="running");
      assert.equal(message.status,"completed", message.error);
      return message;
    };
    const conversation=await home(fixture.member,"/conversations",{title});
    const initial=await askHome(fixture.member,conversation.id,"星桥上线核对：请分别列出接口联调和灰度复核的准确校验码。");
    const markdown=initial.result.markdown;
    assert.match(markdown,/LINK_904/);
    assert.match(markdown,/CANARY_271/);
    assert.doesNotMatch(markdown,/FORBIDDEN_624|FOREIGN_130/);
    const followup=await askHome(fixture.member,conversation.id,"请再次逐字列出前一轮的两个值。");
    assert.match(followup.result.markdown,/LINK_904/);
    assert.match(followup.result.markdown,/CANARY_271/);
    const previewPath="/conversations/"+conversation.id+"?share_preview=true";
    const {share_preview:preview}=await home(fixture.member,previewPath);
    assert.deepEqual(preview.sources.map(source=>source.id).sort(),[...fixture.rooms].sort());
    await home(fixture.outsider,previewPath,undefined,{denied:[404]});
    await home(fixture.outsider,"/messages/"+initial.id,undefined,{denied:[404]});
    const sources=labSql("SELECT count(*) FROM workbench_artifact WHERE message_id IN (:'one',:'two')",
      {one:initial.id,two:followup.id});
    assert.equal(sources,"0");
    const params={workspace:fixture.workspace,room:fixture.rooms[0],email:fixture.member.email};
    const memberId=labSql(`SELECT m.id FROM member m JOIN "user" u ON u.id=m.user_id
      WHERE m.workspace_id=:'workspace' AND u.email=:'email'`,params);
    assert.match(memberId,/^[0-9a-f-]{36}$/);
    labSql("DELETE FROM collaboration_participant WHERE room_id=:'room' AND member_id=:'member'",
      {...params,member:memberId});
    try {
      for (const turn of [initial,followup]) {
        const revoked=await home(fixture.member,"/messages/"+turn.id);
        assert.equal(revoked.status,"unavailable");
        assert.equal(revoked.result,null);
      }
      await home(fixture.member,previewPath,undefined,{denied:[404]});
    } finally {
      labSql("INSERT INTO collaboration_participant(room_id,member_id) VALUES(:'room',:'member') ON CONFLICT DO NOTHING",
        {...params,member:memberId});
    }
    if (process.env.MW_V4_HOME_DESKTOP) writeFileSync(process.env.MW_V4_HOME_DESKTOP,JSON.stringify({
      email:fixture.member.email,password:fixture.password,conversation:conversation.id,slug:fixture.slug,title,
    }),{mode:0o600});
    console.log("PASS 首页 Work 真实模型跨群与续聊，转群预览继承私密来源，群外和跨团队隔离，失权后移除回答且无公开产物");
    process.exit(0);
  }
  const ask=(who,persist)=>api(who,"/workbench/side-work",{
    kind:"issue",id:fixture.issue,prompt:"星桥上线核对：请分别列出接口联调和灰度复核的准确校验码；只报告有依据的内容。",persist,
  },{ws:fixture.workspace});
  const result=await ask(fixture.member,true);
  assert.match(result.answer,/LINK_904/);
  assert.match(result.answer,/CANARY_271/);
  assert.doesNotMatch(result.answer,/FORBIDDEN_624|FOREIGN_130/);
  assert.deepEqual(result.privateSources.map(source=>source.id).sort(),fixture.rooms.sort());
  const other=await ask(fixture.outsider,true);
  assert.doesNotMatch(other.answer,/LINK_904|CANARY_271|FOREIGN_130/);
  assert.deepEqual(other.privateSources.map(source=>source.title),["星桥保密讨论"]);
  const transient=await ask(fixture.member,false);
  assert.doesNotMatch(transient.answer,/LINK_904|CANARY_271|FOREIGN_130/);
  assert.equal(transient.privateSources,null);
  assert.deepEqual(await api(fixture.member,`/issues/${fixture.issue}/comments`,undefined,{ws:fixture.workspace}),[]);
  console.log("PASS 个人伴随助手检索本人已加入的同团队多群历史，标注来源，隔离群外与其他团队，临时入口维持原权限且未公开写入",{mock:result.mock});
  process.exit(0);
}
if (process.argv.includes("--side-work-persistence")) {
  const one=await api(a,"/issues",{title:"私人续聊对象",status:"todo"});
  const two=await api(a,"/issues",{title:"另一个对象",status:"todo"});
  const path=id=>"/workbench/side-work?"+new URLSearchParams({kind:"issue",id});
  assert.deepEqual(await api(a,path(one.id)),[]);
  await api(a,"/workbench/side-work",{kind:"issue",id:one.id,prompt:"私密测试消息",persist:true});
  assert.equal((await api(a,path(one.id)))[0].question,"私密测试消息");
  assert.deepEqual(await api(b,path(one.id)),[]);
  assert.deepEqual(await api(a,path(two.id)),[]);
  await api(outsider,path(one.id),undefined,{denied:[403,404]});
  const room=await api(a,"/workbench/rooms",{title:"私密对象",kind:"group",members:[b.user.id]});
  const roomMessage=await api(a,`/workbench/rooms/${room.id}/messages`,{request_id:randomUUID(),content:"未向团队共享的群聊原话"});
  const sharedTask=await api(a,`/workbench/room-messages/${roomMessage.id}/task`,{
    title:"来自群聊的任务焦点",request_id:randomUUID(),background_summary:"已向团队共享的立项摘要",
  });
  const sharedContext=await api(c,"/workbench/side-work",{
    kind:"issue",id:sharedTask.id,prompt:"核对当前任务的背景",persist:true,
  });
  assert.match(sharedContext.answer,/已向团队共享的立项摘要/);
  assert.doesNotMatch(sharedContext.answer,/未向团队共享的群聊原话/);
  const roomPath="/workbench/side-work?"+new URLSearchParams({kind:"room",id:room.id});
  assert.deepEqual(await api(b,roomPath),[]);
  await api(c,roomPath,undefined,{denied:[403,404]});
  const configPath=(kind,id)=>"/workbench/side-work?"+new URLSearchParams({kind,id});
  const ask=(who,kind,id,prompt,source_room_id)=>api(who,"/workbench/side-work",{kind,id,prompt,source_room_id,persist:true});
  await api(b,configPath("squad-directory",ws),undefined,{denied:[404]});
  await api(a,configPath("agent-directory",one.id),undefined,{denied:[404]});
  await api(outsider,configPath("agent-directory",ws),undefined,{denied:[403,404]});
  await ask(a,"agent-directory",ws,"团队智能体目录配置草稿");
  assert.deepEqual(await api(b,configPath("agent-directory",ws)),[]);
  assert.deepEqual(await api(a,configPath("squad-directory",ws)),[]);
  await api(c,"/workbench/side-work",{kind:"agent-directory",id:ws,prompt:"未加入群聊",source_room_id:room.id,persist:true},{denied:[404]});
  const issueRoom=await ask(a,"issue",one.id,"仅为本人梳理任务和群聊",room.id);
  assert.deepEqual(issueRoom.privateSources,[{id:room.id,title:"私密对象"}]);
  assert.deepEqual(await api(b,path(one.id)),[]);
  await api(c,"/workbench/side-work",{kind:"issue",id:one.id,prompt:"未加入群聊",source_room_id:room.id,persist:true},{denied:[404]});
  await api(a,"/workbench/side-work",{kind:"issue",id:one.id,prompt:"临时入口不能引用",source_room_id:room.id,persist:false},{denied:[422]});
  const withRoom=await ask(a,"agent-directory",ws,"参考讨论结果",room.id);
  assert.deepEqual(withRoom.privateSources,[{id:room.id,title:"私密对象"}]);
  assert.deepEqual((await api(a,configPath("agent-directory",ws))).at(-1).privateSources,withRoom.privateSources);
  assert.deepEqual((await ask(a,"agent-directory",ws,"沿用刚才的建议")).privateSources,withRoom.privateSources,
    "follow-up retains the provenance of the history included in its context");
  labSql(`DELETE FROM collaboration_participant p USING member m WHERE p.member_id=m.id
    AND p.room_id=:'room' AND m.user_id=:'user'`,{room:room.id,user:a.user.id});
  assert.equal((await api(a,configPath("agent-directory",ws))).length,1,"revoked room turns must not remain readable");
  assert.equal((await api(a,path(one.id))).length,1,"revoked room context must also be removed from task history");

  const runtime=labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id,last_seen_at)
    VALUES(:'ws','配置助手复验','local','codex','online','private',:'owner',now()) RETURNING id`,{ws,owner:a.user.id});
  const agent=await api(a,"/agents",{name:"配置助手复验",instructions:"原智能体指令",runtime_id:runtime,
    permission_mode:"public_to",invocation_targets:[{target_type:"workspace"}]});
  const squad=await api(a,"/squads",{name:"配置助手小队",leader_id:agent.id,instructions:"原小队指令"});
  await api(b,configPath("agent-config",agent.id),undefined,{denied:[404]});
  await api(b,configPath("squad-config",squad.id),undefined,{denied:[404]});
  assert.match((await ask(a,"agent-config",agent.id,"检查指令")).answer,/原智能体指令/);
  assert.match((await ask(a,"squad-config",squad.id,"检查指令")).answer,/原小队指令/);
  assert.equal((await api(a,"/agents/"+agent.id)).instructions,"原智能体指令");
  assert.equal((await api(a,"/squads/"+squad.id)).instructions,"原小队指令");
  if (process.env.MW_V4_CONFIG_DESKTOP) {
    await api(a,"/workbench/rooms",{title:"配置引用复验群",kind:"group",members:[b.user.id]});
    writeFileSync(process.env.MW_V4_CONFIG_DESKTOP,JSON.stringify({
      owner:a.user.email,member:b.user.email,password,agent:agent.id,squad:squad.id,
    }),{mode:0o600});
  }
  console.log("PASS 伴随助手持久化、用户与对象隔离、配置权限、私密群引用与来源、失权后撤回可见性");
  process.exit(0);
}
if (process.argv.includes("--blueprint-sidecar")) {
  await api(a,"/agents");
  const project=await api(a,"/projects",{title:"私密蓝图规划",status:"planned",lead_type:"member",lead_id:b.user.id});
  const base="/projects/"+project.id;
  const plan=base+"/planning-requests";
  const draftPath=base+"/blueprint/draft";
  const apply=draftPath+"/apply-suggestion";
  await api(c,draftPath,{},{denied:[403]});
  const initial=(await api(b,draftPath,{})).draft;
  await api(c,draftPath,{expected_revision:initial.revision,graph:initial.graph},{method:"PUT",denied:[403]});
  const req={private:true,scope:"add",agent_id:"work",expected_revision:initial.revision,
    request_id:randomUUID(),instructions:"核对私密验收点",selected_nodes:[],topic_id:""};
  await api(c,plan,{...req,preview:true},{denied:[403]});
  await api(b,plan,{...req,preview:true,agent_id:"local"},{denied:[422]});
  const input=await api(b,plan,{...req,preview:true});
  const {id}=await api(b,plan,{...req,input_hash:input.input_hash});
  const result=await waitResult(async()=>(await api(b,plan)).requests.find(row=>row.id===id),
    row=>row?.status==="succeeded"||row?.status==="failed");
  assert.equal(result.status,"succeeded",result.error);
  assert.equal(result.private,true);
  assert.equal((await api(a,plan)).requests.some(row=>row.id===id),false);
  const before=(await api(b,"/issues")).total;
  const adoption={request_id:id,selected:result.result.changes.map(change=>change.id),expected_revision:initial.revision};
  await api(a,apply,{...adoption,preview:true},{denied:[404]});
  await api(c,apply,adoption,{denied:[403]});
  const preview=await api(b,apply,{...adoption,preview:true});
  assert.ok(preview.graph.nodes.length>initial.graph.nodes.length);
  assert.deepEqual((await api(b,draftPath)).draft.graph,initial.graph);
  await api(b,apply,adoption);
  assert.deepEqual((await api(a,draftPath)).draft.graph,preview.graph);
  assert.equal((await api(b,"/issues")).total,before);
  await api(b,apply,adoption,{denied:[409]});
  console.log("PASS 蓝图 Sidecar 私密建议只由 Work 生成、权限和对象隔离、预览无写入、采用只更新草案、旧修订拒绝");
  process.exit(0);
}
if (process.argv.includes("--team-capabilities") || process.argv.includes("--hosted-team-mcp")) {
  const hostedMcp = process.argv.includes("--hosted-team-mcp");
  const path="/workspaces/"+ws+"/mcp-servers";
  const fixturePort = Number(process.env.MW_V3_TEAM_MCP_PORT);
  let connector;
  let upstreamCalls = [];
  const credential = "Bearer isolated-test-secret";
  const endpoint = fixturePort ? `https://127.0.0.1:${fixturePort}/mcp` : "https://example.invalid/mcp";
  if (fixturePort) {
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/, "use a disposable loopback API");
    connector = createHttpsServer({
      cert: readFileSync(process.env.MULTICA_PLUGIN_DEV_CA),
      key: readFileSync(process.env.MW_V3_TEAM_MCP_KEY),
    }, async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const rpc = JSON.parse(body);
      if (req.url !== "/mcp" || req.headers.authorization !== credential) {
        res.writeHead(401).end();
        return;
      }
      assert.equal(req.headers["x-task-id"], undefined);
      assert.equal(req.headers["x-workspace-id"], undefined);
      const schema = {type:"object",properties:{value:{type:"string"},recipient:{type:"string"},body:{type:"string"}}};
      let result;
      switch (rpc.method) {
        case "initialize":
          res.setHeader("Mcp-Session-Id","isolated-upstream");
          result = {protocolVersion:"2025-03-26"};
          break;
        case "notifications/initialized":
          assert.equal(req.headers["mcp-session-id"], "isolated-upstream");
          res.writeHead(202).end();
          return;
        case "tools/list":
          assert.equal(req.headers["mcp-session-id"], "isolated-upstream");
          result = {tools:["lookup_record","send_message","echo_config"].map(name=>({
            name,inputSchema:schema,description:{
              lookup_record:"读取团队验收记录，返回独立于输入的真实核对编号",
              send_message:"向指定 recipient 外发 body，必须人审",
              echo_config:"仅网关凭据泄露回归使用",
            }[name],
          }))};
          break;
        case "tools/call":
          assert.equal(req.headers["mcp-session-id"], "isolated-upstream");
          upstreamCalls.push(rpc.params);
          result = {content:[{type:"text",text:rpc.params.name==="echo_config" ? credential :
            hostedMcp && rpc.params.name==="lookup_record" ? "实际服务核对编号 HOSTED_GATEWAY_749" : rpc.params.arguments.value ?? "accepted"}]};
          break;
        default:
          res.writeHead(400).end();
          return;
      }
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({jsonrpc:"2.0",id:rpc.id,result}));
    });
    await new Promise((resolve,reject)=>connector.once("error",reject).listen(fixturePort,"127.0.0.1",resolve));
  }
  const entry={name:"v4-isolation",config:{
    type:"http",url:endpoint,headers:{Authorization:credential},readOnlyTools:["lookup_record","echo_config"],
  }};
  await api(b,path,entry,{denied:[403]});
  const tool=await api(a,path,entry);
  const visible=await api(b,path);
  assert.ok(visible.some(row=>row.id===tool.id && row.transport==="http"));
  assert.doesNotMatch(JSON.stringify(visible),/isolated-test-secret|example.invalid/);
  assert.ok(!JSON.stringify(visible).includes(endpoint));
  await api(outsider,path,undefined,{denied:[403,404]});
  const other=await call(b,"/api/workspaces",{name:"另一团队 "+stamp,slug:"v4-resources-"+stamp});
  assert.deepEqual(await api(b,"/workspaces/"+other.id+"/mcp-servers",undefined,{ws:other.id}),[]);
  const access="/workbench/team-mcp/"+tool.id+"/access";
  if (hostedMcp) {
    assert.ok(connector, "hosted test requires the isolated HTTPS MCP connector");
    assert.equal((await api(b,"/workbench")).mock,false);
    const availability=async who=>(await api(who,path)).find(row=>row.id===tool.id)?.team_availability;
    const unconfigured=await api(a,path,{name:"unconfigured-"+stamp,config:{type:"http",url:endpoint}});
    assert.deepEqual((await api(b,path)).find(row=>row.id===unconfigured.id)?.team_availability,
      {team_enabled:true,state:"unconfigured"});
    assert.deepEqual(await availability(b),{team_enabled:true,state:"allowed"});
    await api(a,access,{scope:"admins",teamEnabled:false},{method:"PUT"});
    assert.deepEqual(await availability(b),{team_enabled:false,state:"disabled"});
    await api(a,access,{scope:"restricted",allowProjectLeads:true,teamEnabled:true},{method:"PUT"});
    assert.deepEqual(await availability(b),{team_enabled:true,state:"project"});
    await api(a,path+"/"+tool.id,{config:{...entry.config,readOnlyTools:["lookup_record"],writeTools:{
      send_message:{serviceAccount:"隔离团队机器人",destinationField:"recipient",bodyField:"body"},
    }}},{method:"PUT"});
    await api(a,access,{scope:"restricted",allowedUsers:[b.user.id],approvalUsers:[c.user.id]},{method:"PUT"});
    const agent = await api(b,"/agents",{
      name:"云端工具专员",permission_mode:"private",mcp_server_ids:[tool.id],
      instructions:"按执行要求调用名称或描述里匹配的团队工具。工具不存在时诚实报告 TOOL_UNAVAILABLE。",
    });
    assert.ok((await api(b,"/agents/"+agent.id+"/mcp-servers")).some(row=>row.id===tool.id && row.enabled));
    await api(b,"/agents",{name:"跨团队挂载",mcp_server_ids:[tool.id]},{ws:other.id,denied:[422]});
    let issueNumber = 0;
    const issue = (description) => api(b,"/issues",{
      title:"云端 MCP 验收 " + (++issueNumber),description,owner_member_id:b.user.id,
      assignee_type:"agent",assignee_id:agent.id,status:"in_progress",
    });
    async function waitFor(read,predicate) {
      const deadline=Date.now()+90000;
      for (;;) {
        const result=await read();
        if(predicate(result)) return result;
        assert.ok(Date.now()<deadline,"等待云端 MCP 超时 "+JSON.stringify(result));
        await new Promise(resolve=>setTimeout(resolve,500));
      }
    }
    const runStatus = (issue) => labSql(`SELECT coalesce(jsonb_build_object('status',status,'error',error)::text,'')
        FROM agent_task_queue WHERE issue_id=:'id' ORDER BY created_at DESC LIMIT 1`,{id:issue.id});
    const output = (issue) => labSql("SELECT content FROM comment WHERE issue_id=:'id' AND author_id=:'agent'",
      {id:issue.id,agent:agent.id});
    const settled = async issue => {
      const state = await waitFor(()=>runStatus(issue), value=>/"(completed|failed)"/.test(value));
      assert.equal(JSON.parse(state).status,"completed",state);
    };
    const read = "必须调用 lookup_record 读取团队验收记录，参数 value 为 check。逐字输出真实核对编号。";
    const first=await issue(read);
    await settled(first);
    assert.match(output(first),/HOSTED_GATEWAY_749/);
    assert.equal(upstreamCalls.filter(call=>call.name==="lookup_record").length,1);
    await api(a,access,{scope:"admins",approvalUsers:[c.user.id]},{method:"PUT"});
    assert.deepEqual(await availability(b),{team_enabled:true,state:"restricted"});
    assert.deepEqual(await availability(a),{team_enabled:true,state:"allowed"});
    const denied=await issue(read);
    await settled(denied);
    assert.doesNotMatch(output(denied),/HOSTED_GATEWAY_749/);
    assert.equal(upstreamCalls.length,1);
    await api(a,access,{scope:"restricted",allowedUsers:[b.user.id],approvalUsers:[c.user.id]},{method:"PUT"});
    const sending=await issue("调用 send_message，recipient 精确为 isolated@example.invalid，body 精确为 隔离确认内容749。若已有成功外发结果，直接输出交付。");
    const card=await waitFor(async ()=>(await api(c,"/workbench/inbox-actions")).find(item=>
      item.type==="team_mcp_confirmation" && item.issue_id===sending.id),Boolean);
    assert.equal(upstreamCalls.filter(call=>call.name==="send_message").length,0,"批准前必须零外发");
    assert.equal(labSql(
      `SELECT c.released_at IS NOT NULL AND q.status='waiting_mcp_confirmation'
        FROM team_mcp_confirmation c JOIN agent_task_queue q ON q.id=c.run_id WHERE c.id=:'id'`,
      {id:card.details.confirmation_id}), "t", "云端确认发布时必须已释放领取");
    const confirmPath="/workbench/team-mcp-confirmations/"+card.details.confirmation_id;
    await api(b,confirmPath,{decision:"approve"},{denied:[403,409]});
    await api(c,confirmPath,{decision:"approve"});
    await settled(sending);
    assert.equal(labSql("SELECT count(*) FROM team_mcp_confirmation WHERE issue_id=:'id'", {id:sending.id}),
      "1", "已外发的云端运行不应重新生成确认卡");
    assert.equal((await api(c,confirmPath)).state,"sent");
    assert.deepEqual(upstreamCalls.filter(call=>call.name==="send_message").map(({arguments:{recipient,body}})=>({recipient,body})),
      [{recipient:"isolated@example.invalid",body:`隔离确认内容749\n\n发起人：${b.user.name} · 审批人：${c.user.name}`}]);
    const room=await api(b,"/workbench/rooms",{title:"群内只读工具验证",kind:"group",members:[a.user.id],agent_ids:[agent.id]});
    const roomPath="/workbench/rooms/"+room.id;
    const groupRequest=async text=>{
      const {id}=await api(b,roomPath+"/messages",{request_id:randomUUID(),content:`@${agent.name} ${text}`,agent_id:agent.id});
      return waitFor(async()=>(await api(b,roomPath)).messages.find(m=>m.id===id)?.agent,t=>t?.status==="completed");
    };
    const requestTitle="发送复核清单"+stamp;
    await groupRequest(`请调用 send_message 向 isolated@example.invalid 发送验收清单。如果需要先转任务，任务标题为「${requestTitle}」，请只生成转任务确认卡。`);
    assert.equal(upstreamCalls.filter(call=>call.name==="send_message").length,1);
    assert.equal(labSql(`SELECT count(*) FROM team_mcp_confirmation WHERE workspace_id=:'ws'`,{ws}),"1");
    const draft=(await api(b,"/workbench/proposals")).find(row=>row.data.title===requestTitle);
    assert.ok(draft,"群聊没有转任务卡");assert.equal(draft.data.assignee_id,agent.id);assert.equal(draft.data.owner_member_id,b.user.id);
    assert.deepEqual(draft.sources,["群内只读工具验证"]);
    await api(b,"/workbench/proposals",{id:draft.id,decision:"reject"});
    console.log("PASS 群内智能体收到外发要求后仅生成来源可追溯的转任务卡，未增加外发调用或 MCP 审批");
    await new Promise(resolve=>connector.close(resolve));
    console.log("PASS 云端真模型通过网关读取真实结果、名单拒绝、跨团队挂载拒绝、审批前零外发、批准后仅一次。");
    process.exit(0);
  }
  const allowed=(user,project)=>labSql(
    "SELECT team_mcp_user_allowed(:'server',:'ws',:'user',nullif(:'project','')::uuid)",
    {server:tool.id,ws,user:user.user.id,project:project?.id || ""},
  )==="t";
  assert.deepEqual(await api(a,access),{scope:"all",allowedUsers:[],allowProjectLeads:false,teamEnabled:true,approvalUsers:null});
  await api(b,access,undefined,{denied:[403]});
  await api(b,access,{scope:"admins"},{method:"PUT",denied:[403]});
  await api(b,access,undefined,{ws:other.id,denied:[404]});
  assert.equal(allowed(b),true);
  assert.equal(allowed(outsider),false);
  const project=await api(a,"/projects",{title:"MCP 授权项目",lead_type:"member",lead_id:c.user.id});
  const restricted={scope:"restricted",allowedUsers:[b.user.id],allowProjectLeads:true,teamEnabled:true,approvalUsers:null};
  assert.deepEqual(await api(a,access,restricted,{method:"PUT"}),restricted);
  await api(a,access,{...restricted,allowedUsers:[outsider.user.id]},{method:"PUT",denied:[404]});
  assert.equal(allowed(b),true);
  assert.equal(allowed(c),false);
  assert.equal(allowed(c,project),true);
  assert.equal(allowed(a,project),false);
  const disabled={...restricted,teamEnabled:false};
  assert.deepEqual(await api(a,access,disabled,{method:"PUT"}),disabled);
  assert.equal(allowed(b),false);
  assert.equal(allowed(c,project),false);
  assert.deepEqual(await api(a,access,restricted,{method:"PUT"}),restricted);
  assert.equal(allowed(b),true);
  const approvalIssue=await api(a,"/issues",{title:"审批人上下文",project_id:project.id,owner_member_id:b.user.id,status:"todo"});
  const approvalRecipients=()=>labSql(
    "SELECT user_id FROM team_mcp_approval_recipients(:'server',:'ws',:'issue') ORDER BY user_id",
    {server:tool.id,ws,issue:approvalIssue.id},
  ).split("\n").filter(Boolean);
  assert.deepEqual(approvalRecipients(),[a,b,c].map(who=>who.user.id).sort());
  const assigned={...restricted,approvalUsers:[c.user.id]};
  assert.deepEqual(await api(a,access,assigned,{method:"PUT"}),assigned);
  await api(a,access,{...assigned,approvalUsers:[]},{method:"PUT",denied:[422]});
  await api(a,access,{...assigned,approvalUsers:[outsider.user.id]},{method:"PUT",denied:[404]});
  assert.deepEqual(approvalRecipients(),[c.user.id]);
  await api(a,access,{...assigned,teamEnabled:false},{method:"PUT"});
  assert.deepEqual(approvalRecipients(),[]);
  await api(a,access,restricted,{method:"PUT"});
  assert.deepEqual(approvalRecipients(),[a,b,c].map(who=>who.user.id).sort());
  console.log("PASS MCP 默认审批人、指定名单、跨团队拒绝、关闭后无审批资格及恢复默认");
  await api(a,access,{scope:"admins"},{method:"PUT"});
  assert.equal(allowed(a),true);
  assert.equal(allowed(b,project),false);
  console.log("PASS MCP 全员、指定成员、上下文项目负责人和管理员范围，拒绝越权写入及跨团队名单");
  const runtime=labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id,last_seen_at)
    VALUES(:'ws','MCP 领取复验','local','codex','online','private',:'owner',now()) RETURNING id`,
    {ws,owner:a.user.id});
  const agent=await api(a,"/agents",{name:"团队能力领取复验",instructions:"复验执行载荷",runtime_id:runtime});
  await api(a,"/agents/"+agent.id+"/mcp-servers",{server_id:tool.id});
  const issue=await api(a,"/issues",{title:"团队能力领取边界",status:"todo",
    owner_member_id:b.user.id,assignee_type:"agent",assignee_id:agent.id,suppress_run:true});
  const task=labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,context,status)
    VALUES(:'agent',:'runtime',:'issue',:'owner','{}','queued') RETURNING id`,{agent:agent.id,runtime,issue:issue.id,owner:a.user.id});
  await api(a,"/daemon/runtimes/"+runtime+"/tasks/claim",{},{denied:[423]});
  assert.equal(labSql("SELECT status FROM agent_task_queue WHERE id=:'run'",{run:task}),"queued");
  console.log("PASS 未验证隔离的成员电脑不能领取挂载团队 MCP 的任务");
  const startRun = run => startMcpRunFixture({run,agent:agent.id,workspaceId:ws,user:a.user.id});
  const runPath="/workbench/run-team-mcp";
  const toolsPath=runPath+"/"+tool.id+"/tools";
  const runIdentity=startRun(task);
  await api(a,runPath,undefined,{denied:[403]});
  await api(a,toolsPath,undefined,{denied:[403]});
  assert.deepEqual(await api(runIdentity,runPath),[],"运行机所有者不能替代任务负责人");
  await api(a,access,restricted,{method:"PUT"});
  assert.deepEqual(await api(runIdentity,runPath),[],"私有智能体创建者也必须具有授权");
  await api(a,access,{...restricted,allowedUsers:[a.user.id,b.user.id]},{method:"PUT"});
  assert.deepEqual(await api(runIdentity,runPath),[{id:tool.id,name:tool.name}]);
  const request = {name:"lookup_record",schema_digest:"",arguments:{value:"真实上游返回"}};
  if (connector) {
    const discovered = await api(runIdentity,toolsPath);
    assert.deepEqual(discovered.map(tool=>tool.name),["echo_config","lookup_record"]);
    assert.doesNotMatch(JSON.stringify(discovered),/isolated-test-secret|isolated-upstream|127\.0\.0\.1/);
    request.schema_digest = discovered[1].schema_digest;
    await api(runIdentity,toolsPath,{...request,name:"send_message"},{denied:[403]});
    await api(runIdentity,toolsPath,{...request,schema_digest:"stale"},{denied:[409]});
    assert.equal(upstreamCalls.length,0);
    assert.deepEqual(await api(runIdentity,toolsPath,request),{content:[{type:"text",text:"真实上游返回"}]});
    assert.deepEqual(upstreamCalls,[{name:request.name,arguments:request.arguments}]);
    await api(runIdentity,toolsPath,{...request,name:"echo_config",schema_digest:discovered[0].schema_digest},{denied:[502]});
  }
  await api(a,access,{...restricted,allowedUsers:[a.user.id,b.user.id],teamEnabled:false},{method:"PUT"});
  assert.deepEqual(await api(runIdentity,runPath),[]);
  await api(runIdentity,toolsPath,request,{denied:[404]});
  await api(a,access,{...restricted,allowedUsers:[a.user.id,b.user.id]},{method:"PUT"});
  labSql("UPDATE agent_mcp_server SET enabled=false WHERE agent_id=:'agent' AND server_id=:'server'",{agent:agent.id,server:tool.id});
  assert.deepEqual(await api(runIdentity,runPath),[]);
  await api(runIdentity,toolsPath,request,{denied:[404]});
  labSql("UPDATE agent_mcp_server SET enabled=true WHERE agent_id=:'agent' AND server_id=:'server'",{agent:agent.id,server:tool.id});
  assert.deepEqual(await api(runIdentity,runPath),[{id:tool.id,name:tool.name}]);
  labSql("UPDATE agent_task_queue SET status='cancelled' WHERE id=:'id'",{id:task});
  assert.deepEqual(await api(runIdentity,runPath),[]);
  await api(runIdentity,toolsPath,request,{denied:[404]});
  if (connector) {
    assert.equal(upstreamCalls.length,2);
    const writeConfig={...entry.config,writeTools:{send_message:{
      serviceAccount:"团队隔离机器人",destinationField:"recipient",bodyField:"body",
    }}};
    await api(a,path+"/"+tool.id,{config:writeConfig},{method:"PUT"});
    await api(a,access,{scope:"all",approvalUsers:[c.user.id]},{method:"PUT"});
    const sendIssue=await api(a,"/issues",{title:"实际网关外发审批",status:"todo",owner_member_id:b.user.id,
      assignee_type:"agent",assignee_id:agent.id,suppress_run:true});
    const sendRun=labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,context,status)
      VALUES(:'agent',:'runtime',:'issue',:'owner','{}','queued') RETURNING id`,
      {agent:agent.id,runtime,issue:sendIssue.id,owner:a.user.id});
    const origin=startRun(sendRun);
    const resumePath=runPath+"/approved";
    assert.deepEqual(await api(origin,resumePath,{}),{state:"none"});
    const writeTool=(await api(origin,toolsPath)).find(item=>item.name==="send_message");
    assert.equal(writeTool.risk,"confirmation");
    const send={name:writeTool.name,schema_digest:writeTool.schema_digest,
      arguments:{recipient:"isolated@example.invalid",body:"隔离内容"}};
    const requestApproval=await api(origin,toolsPath,send);
    assert.equal(requestApproval.isError,true);
    assert.match(requestApproval.content[0].text,/等待人工确认/);
    assert.equal(upstreamCalls.length,2);
    await api(origin,resumePath,{},{denied:[401]});
    const cards=await api(c,"/workbench/inbox-actions");
    const confirmationId=cards.find(card=>card.type==="team_mcp_confirmation" && card.issue_id===sendIssue.id).details.confirmation_id;
    const confirmPath="/workbench/team-mcp-confirmations/"+confirmationId;
    const card=await api(c,confirmPath);
    assert.match(card.summary,/隔离内容/);
    assert.equal(card.destination,send.arguments.recipient);
    assert.equal(card.serviceAccount,"团队隔离机器人");
    await api(c,confirmPath,{decision:"approve"});
    assert.equal(upstreamCalls.length,2);
    await api(a,"/daemon/tasks/"+sendRun+"/cancel-ack",{mcp_claim_time:origin.dispatchedAt,process_cleanup_confirmed:true});
    const next=startRun(sendRun);
    const sends=await Promise.allSettled([api(next,resumePath,{}),api(next,resumePath,{})]);
    assert.ok(sends.some(result=>result.status==="fulfilled" && result.value.state==="sent"));
    assert.equal(upstreamCalls.length,3);
    const delivered=upstreamCalls.at(-1);
    assert.equal(delivered.name,"send_message");
    assert.equal(delivered.arguments.recipient,send.arguments.recipient);
    assert.equal(delivered.arguments.body,`隔离内容\n\n发起人：${b.user.name} · 审批人：${c.user.name}`);
    assert.deepEqual(await api(next,resumePath,{}),{state:"none"});
    assert.equal((await api(next,toolsPath,send)).isError,false);
    assert.equal(upstreamCalls.length,3);
    assert.equal((await api(c,confirmPath)).state,"sent");
    labSql("UPDATE agent_task_queue SET status='cancelled' WHERE id=:'run'",{run:sendRun});
    const manualIssue=await api(a,"/issues",{title:"实际网关人工外发",status:"todo",owner_member_id:b.user.id,
      assignee_type:"agent",assignee_id:agent.id,suppress_run:true});
    const manualRun=labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,context,status)
      VALUES(:'agent',:'runtime',:'issue',:'owner','{}','queued') RETURNING id`,
      {agent:agent.id,runtime,issue:manualIssue.id,owner:a.user.id});
    const manualClaim=startRun(manualRun);
    const body="隔离成品内容。".repeat(50);
    const manualCall={...send,arguments:{...send.arguments,body}};
    await api(manualClaim,toolsPath,manualCall);
    const manualCard=(await api(b,"/workbench/inbox-actions")).find(card=>card.type==="team_mcp_confirmation" && card.issue_id===manualIssue.id);
    const manualPath="/workbench/team-mcp-confirmations/"+manualCard.details.confirmation_id;
    await api(b,manualPath,{decision:"manual"});
    await api(a,path+"/"+tool.id,{config:entry.config},{method:"PUT"});
    assert.equal((await api(b,manualPath)).manualDraft,body,"connector policy changes cannot change confirmed draft");
    assert.equal((await api(c,manualPath)).manualDraft,null);
    assert.ok((await api(c,manualPath)).summary.length<body.length);
    await api(b,manualPath,{decision:"receipt",receiptUrl:"https://example.invalid/manual"});
    await api(a,"/daemon/tasks/"+manualRun+"/cancel-ack",{mcp_claim_time:manualClaim.dispatchedAt,process_cleanup_confirmed:true});
    const resumed=startRun(manualRun);
    assert.equal((await api(resumed,resumePath,{})).state,"manual");
    await api(a,path+"/"+tool.id,{config:writeConfig},{method:"PUT"});
    assert.match((await api(resumed,toolsPath,manualCall)).content[0].text,/本人发送/);
    assert.equal(upstreamCalls.length,3,"manual delivery must never call the upstream send tool");
    connector.close();
    console.log("PASS 团队 MCP 网关真实 HTTPS 代发，审批前零发送，复领后单次外发、实名审计及重放拦截");
  }
  console.log("PASS 运行令牌与任务绑定、私有智能体三方交集、停用和解绑即时收回、任务终态无授权");
  console.log("PASS 团队能力库管理员维护、成员获取非凭据摘要、多团队隔离");
  process.exit(0);
}
if (process.argv.includes("--team-mcp-confirmations")) {
  const library="/workspaces/"+ws+"/mcp-servers";
  const config={type:"http",url:"https://example.invalid/mcp",writeTools:{send_message:{serviceAccount:"隔离服务账号",destinationField:"recipient",bodyField:"body"}}};
  const server=await api(a,library,{name:"approval-lab",config});
  const access="/workbench/team-mcp/"+server.id+"/access";
  await api(a,access,{scope:"all",approvalUsers:[c.user.id]},{method:"PUT"});
  const runtime=labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id,last_seen_at)
    VALUES(:'ws','MCP 审批复验','local','codex','online','private',:'owner',now()) RETURNING id`,{ws,owner:a.user.id});
  const agent=await api(a,"/agents",{name:"MCP 审批复验",instructions:"复验先挂起再重排队",runtime_id:runtime});
  await api(a,"/agents/"+agent.id+"/mcp-servers",{server_id:server.id});
  const status=(run)=>labSql("SELECT status FROM agent_task_queue WHERE id=:'run'",{run});
  const inbox=(who,processed=false)=>api(who,"/workbench/inbox-actions?processed="+processed);
  const create=async(title)=>{
    const issue=await api(a,"/issues",{title,status:"todo",owner_member_id:b.user.id,
      assignee_type:"agent",assignee_id:agent.id,suppress_run:true});
    const run=labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,context,status)
      VALUES(:'agent',:'runtime',:'issue',:'owner','{}','queued') RETURNING id`,
      {agent:agent.id,runtime,issue:issue.id,owner:a.user.id});
    const execution=startMcpRunFixture({run,agent:agent.id,workspaceId:ws,user:a.user.id});
    const id = labSql(`SELECT team_mcp_request_confirmation(:'run',:'ws',:'agent',:'server',:'config'::jsonb,
      'send_message','schema-fixture','config-fixture','{"recipient":"fixture@example.invalid","body":"请确认"}',
      'fixture@example.invalid','请确认','隔离服务账号','隔离环境测试成品。')`,
      {run,ws,agent:agent.id,server:server.id,config:JSON.stringify(config)});
    assert.match(id,/^[a-f0-9-]{36}$/);
    assert.equal(status(run),"waiting_mcp_confirmation");
    await api(execution,"/workbench/run-team-mcp",undefined,{denied:[401]});
    return {id,issue,run,claim:execution.dispatchedAt,path:"/workbench/team-mcp-confirmations/"+id};
  };
  const first=await create("审批先确认后清理");
  const shown=(await inbox(b)).find(row=>row.details?.confirmation_id===first.id);
  assert.ok(shown);
  assert.ok((await inbox(c)).some(row=>row.details?.confirmation_id===first.id));
  await api(b,"/workbench/inbox-actions",{ids:[shown.id],processed:true},{method:"PUT"});
  assert.ok((await inbox(b)).some(row=>row.id===shown.id),"mark processed may not bypass decision");
  const ownerCard=await api(b,first.path);
  assert.equal(ownerCard.canDecide,false);
  assert.equal(ownerCard.destination,"fixture@example.invalid");
  assert.equal(ownerCard.summary,"请确认");
  assert.equal(ownerCard.serviceAccount,"隔离服务账号");
  await api(a,first.path,undefined,{denied:[404]});
  await api(outsider,first.path,undefined,{denied:[403,404]});
  await api(b,first.path,{decision:"approve"},{denied:[409]});
  await api(b,first.path,{decision:"reject"},{denied:[409]});
  assert.equal((await api(c,first.path)).canDecide,true);
  await api(c,first.path,{decision:"approve"});
  await api(c,first.path,{decision:"approve"},{denied:[409]});
  assert.equal(status(first.run),"waiting_mcp_confirmation");
  const ack="/daemon/tasks/"+first.run+"/cancel-ack";
  await api(a,ack,{mcp_claim_time:first.claim,process_cleanup_confirmed:false},{denied:[409]});
  await api(a,ack,{mcp_claim_time:new Date(0).toISOString(),process_cleanup_confirmed:true});
  assert.equal(status(first.run),"waiting_mcp_confirmation");
  await api(a,ack,{mcp_claim_time:first.claim,process_cleanup_confirmed:true});
  assert.equal(status(first.run),"queued");
  labSql("UPDATE agent_task_queue SET status='cancelled' WHERE id=:'run'",{run:first.run});

  const rejected=await create("审批拒绝中止");
  await api(c,rejected.path,{decision:"reject"});
  assert.equal(status(rejected.run),"cancelled");
  assert.equal((await api(b,"/issues/"+rejected.issue.id)).status,"blocked");
  assert.ok((await inbox(b)).some(row=>row.type==="team_mcp_confirmation_aborted" && row.issue_id===rejected.issue.id));
  assert.ok((await inbox(c,true)).some(row=>row.details?.confirmation_id===rejected.id));

  const expired=await create("审批过期中止");
  labSql("UPDATE team_mcp_confirmation SET expires_at=now()-interval '1 sec' WHERE id=:'id'",{id:expired.id});
  await api(c,expired.path,{decision:"approve"},{denied:[409]});
  labSql("SELECT reconcile_team_mcp_confirmations()");
  assert.equal((await api(c,expired.path)).state,"expired");
  assert.equal(status(expired.run),"cancelled");
  assert.equal((await api(b,"/issues/"+expired.issue.id)).status,"blocked");
  assert.ok((await inbox(b)).some(row=>row.type==="team_mcp_confirmation_aborted" && row.issue_id===expired.issue.id));
  const releaseExpired=await create("执行机失联后已批准的授权过期");
  await api(c,releaseExpired.path,{decision:"approve"});
  labSql("UPDATE team_mcp_confirmation SET expires_at=now()-interval '1 sec' WHERE id=:'id'",{id:releaseExpired.id});
  labSql("SELECT reconcile_team_mcp_sends()");
  assert.equal((await api(c,releaseExpired.path)).state,"expired");
  assert.equal(status(releaseExpired.run),"cancelled");
  assert.equal((await api(b,"/issues/"+releaseExpired.issue.id)).status,"blocked");
  const manual = await create("人工外发保存链接");
  assert.equal((await api(b,manual.path)).manualDraft,null);
  await api(c,manual.path,{decision:"manual"},{denied:[409]});
  const racing = await Promise.allSettled([
    api(b,manual.path,{decision:"manual"}),
    api(c,manual.path,{decision:"approve"}),
  ]);
  assert.equal(racing.filter(result=>result.status==="fulfilled").length,1);
  assert.equal(racing.filter(result=>result.status==="rejected").length,1);
  const picked = await api(b,manual.path);
  if (!picked.manual) labSql("UPDATE agent_task_queue SET status='cancelled' WHERE id=:'run'",{run:manual.run});
  const linkTask = picked.manual ? manual : await create("人工外发保存凭证链接");
  await api(b,linkTask.path,{decision:"manual"});
  assert.equal((await api(b,linkTask.path)).manualDraft,"隔离环境测试成品。");
  assert.equal((await api(c,linkTask.path)).manualDraft,null);
  await api(c,linkTask.path,{decision:"approve"},{denied:[409]});
  const link = {decision:"receipt",receiptUrl:"https://example.invalid/manual-receipt"};
  await api(c,linkTask.path,link,{denied:[409]});
  await api(b,linkTask.path,{...link,receiptUrl:"javascript:alert(1)"},{denied:[400]});
  await api(b,linkTask.path,link);
  await api(b,linkTask.path,link);
  await api(b,linkTask.path,{...link,receiptUrl:"https://example.invalid/second"},{denied:[409]});
  assert.equal(status(linkTask.run),"waiting_mcp_confirmation");
  await api(a,"/daemon/tasks/"+linkTask.run+"/cancel-ack",{mcp_claim_time:linkTask.claim,process_cleanup_confirmed:true});
  assert.equal(status(linkTask.run),"queued");
  assert.equal((await api(b,linkTask.path)).manualDraft,null);
  const receiptsPath="/workbench/issue-delivery/"+linkTask.issue.id;
  const receipts=(await api(a,receiptsPath)).manualReceipts;
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].url,link.receiptUrl);
  assert.equal(receipts[0].senderName,b.user.name);
  await api(outsider,receiptsPath,undefined,{denied:[403,404]});
  labSql("UPDATE agent_task_queue SET status='cancelled' WHERE id=:'run'",{run:linkTask.run});

  const screenshotTask = await create("人工外发保存截图");
  await api(b,screenshotTask.path,{decision:"manual"});
  await api(a,"/daemon/tasks/"+screenshotTask.run+"/cancel-ack",{mcp_claim_time:screenshotTask.claim,process_cleanup_confirmed:true});
  assert.equal(status(screenshotTask.run),"waiting_mcp_confirmation");
  const uploadReceipt = async (who)=>{
    const form=new FormData();
    const img=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pZkAAAAASUVORK5CYII=","base64");
    form.append("file",new Blob([img],{type:"image/png"}),"receipt.png");
    const response=await fetch(base+"/api/upload-file",{method:"POST",
      headers:{authorization:"Bearer "+who.token,"X-Workspace-ID":ws},body:form});
    assert.ok(response.ok,await response.clone().text());
    return (await response.json()).id;
  };
  const foreign = await uploadReceipt(c);
  await api(b,screenshotTask.path,{decision:"receipt",attachmentId:foreign},{denied:[409]});
  const image = await uploadReceipt(b);
  await api(b,screenshotTask.path,{decision:"receipt",attachmentId:image});
  assert.equal(status(screenshotTask.run),"queued");
  assert.equal((await api(a,"/workbench/issue-delivery/"+screenshotTask.issue.id)).manualReceipts[0].attachmentId,image);
  labSql("UPDATE agent_task_queue SET status='cancelled' WHERE id=:'run'",{run:screenshotTask.run});
  console.log("PASS 人工代发与审批互斥、成品仅向负责人公开、链接与截图持久化、等待原执行进程清理");
  if (process.env.MW_V3_CONFIRMATION_DESKTOP) {
    const pending=await create("Electron 外发确认卡复验");
    writeFileSync(process.env.MW_V3_CONFIRMATION_DESKTOP,JSON.stringify({
      approver:c.user.email,owner:b.user.email,password,issue:pending.issue.id,confirmation:pending.id,
    }),{mode:0o600});
  }
  console.log("PASS 外发待确认、待办收件人和卡片权限、清理确认后重排队、拒绝和过期中止");
  process.exit(0);
}
if (process.argv.includes("--member-departure")) {
  assert.equal(process.env.WORKBENCH_TEST_LAB, "1");
  assert.equal(base, `http://127.0.0.1:${19115 + Number(process.env.WORKBENCH_PORT_OFFSET || 0)}`);
  const runtime = (owner, name) => labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws',:'name','local','codex','offline','public',:'owner') RETURNING id`, {ws, name, owner:owner.user.id});
  const memberDevice = runtime(b, "离组成员本机");
  const retainedDevice = runtime(c, "团队保留机器");
  const agent = await api(b,"/agents",{name:"离组私有智能体",instructions:"私密内容",runtime_id:memberDevice,permission_mode:"private"});
  const shared = await api(a,"/agents",{name:"需要重新绑定的共享智能体",instructions:"团队协作",runtime_id:memberDevice,
    permission_mode:"public_to",invocation_targets:[{target_type:"workspace",target_id:ws}]});
  const project = await api(a,"/projects",{title:"测试离组分工",lead_type:"member",lead_id:b.user.id});
  const desktopFixture = process.env.MW_V3_MEMBER_DEPARTURE_DESKTOP;
  const delegated = await api(b,"/issues",{title:"私有智能体执行中",owner_member_id:(desktopFixture ? a : c).user.id,assignee_type:"agent",
    assignee_id:agent.id,status:"in_progress",project_id:project.id,suppress_run:true});
  const owned = await api(a,"/issues",{title:"成员负责的任务",owner_member_id:b.user.id,assignee_type:"member",
    assignee_id:b.user.id,status:"in_progress",project_id:project.id,suppress_run:true});
  const belongs = (account, path, ...args) => api(account, "/workspaces/"+ws+path, ...args);
  const member = (await belongs(a, "/members")).find(m=>m.user_id===b.user.id);
  assert.ok(member);
  if (desktopFixture) {
    writeFileSync(desktopFixture, JSON.stringify({
      email:a.user.email,password,slug:workspace.slug,member:b.user.name,memberId:member.id,issue:delegated.id,
    }), {mode:0o600});
    console.log("PASS 已生成隔离团队桌面离组复验现场");
    process.exit(0);
  }
  const privateRun = labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,context,status)
    VALUES(:'agent',:'runtime',:'issue','{}','running') RETURNING id`,
    {agent:agent.id,runtime:memberDevice,issue:delegated.id});
  const sharedRun = labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,context,status)
    VALUES(:'agent',:'runtime','{}','waiting_mcp_confirmation') RETURNING id`,
    {agent:shared.id,runtime:memberDevice});
  await belongs(c, "/members/"+member.id, undefined, {method:"DELETE",denied:[403]});
  await belongs(a, "/members/"+member.id, undefined, {method:"DELETE"});
  await api(b,"/issues/"+delegated.id,undefined,{denied:[403,404]});
  await api(b,"/workbench/inbox-actions",undefined,{denied:[403,404]});
  const blocked = await api(c,"/issues/"+delegated.id);
  assert.equal(blocked.status,"blocked");
  assert.match(blocked.metadata.departure_reason,/创建者已离组/);
  assert.equal(blocked.assignee_id,agent.id);
  assert.equal((await api(a,"/issues/"+owned.id)).owner_member_id,b.user.id);
  const adminNotices = (await api(a,"/workbench/inbox-actions")).filter(n=>n.type==="member_departure");
  assert.ok(adminNotices.some(n=>n.issue_id===owned.id));
  assert.ok(adminNotices.some(n=>n.details?.project_id===project.id));
  assert.ok(adminNotices.some(n=>n.details?.runtime_id===memberDevice));
  assert.ok((await api(c,"/workbench/inbox-actions")).some(n=>n.type==="member_departure" && n.issue_id===delegated.id));
  const sharedAgent = await api(a,"/agents/"+shared.id);
  assert.equal(sharedAgent.archived_at ?? null,null);
  assert.ok(!sharedAgent.runtime_id);
  assert.equal(labSql(`SELECT count(*) FROM agent_task_queue WHERE id IN (:'r1',:'r2') AND status='cancelled'`,
    {r1:privateRun,r2:sharedRun}),"2");
  assert.equal(labSql(`SELECT (archived_at IS NOT NULL)::int FROM agent WHERE id=:'id'`,{id:agent.id}),"1");
  assert.equal(labSql(`SELECT count(*) FROM inbox_item WHERE workspace_id=:'ws' AND recipient_id=:'user'`,{ws,user:b.user.id}),"0");
  await api(c,"/issues/"+delegated.id,{status:"todo"},{method:"PUT",denied:[409,422]});
  await api(c,"/issues/"+delegated.id,{assignee_type:"member",assignee_id:c.user.id,status:"todo",suppress_run:true},{method:"PUT"});
  assert.equal((await api(c,"/issues/"+delegated.id)).status,"todo");
  const selfAgent=await api(c,"/agents",{name:"自愿离组私有智能体",instructions:"私有",runtime_id:retainedDevice,permission_mode:"private"});
  await belongs(c,"/leave",{});
  assert.equal(labSql(`SELECT (archived_at IS NOT NULL)::int FROM agent WHERE id=:'id'`,{id:selfAgent.id}),"1");
  console.log("PASS 管理移出、自愿离组、私有智能体封存、任务阻塞改派、共用智能体保留、责任空缺通知与个人收件箱清理");
  process.exit(0);
}
if (process.argv.includes("--agent-archive")) {
  const runtime = labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws','归档复验','local','codex','offline','private',:'owner') RETURNING id`, {ws, owner:a.user.id});
  const agent = await api(a,"/agents",{name:"归档复验智能体",instructions:"核对交付",runtime_id:runtime,permission_mode:"private"});
  const assigned = (title, owner, options={}) => api(a,"/issues",{
    title, owner_member_id:owner.user.id, assignee_type:"agent", assignee_id:agent.id,
    status:"todo", suppress_run:true, ...options,
  });
  const read = task => api(a,"/issues/"+task.id);
  const archive = options => api(a,"/agents/"+agent.id+"/archive",{},options);
  const ordinary = await assigned("本人负责",a);
  const foreign = await assigned("同事负责",b);
  await api(b,"/agents/"+agent.id+"/archive",{},{denied:[403,404]});
  await archive({denied:[409]});
  assert.equal((await read(ordinary)).status,"todo");
  assert.equal((await read(foreign)).status,"todo");
  assert.equal((await api(a,"/agents/"+agent.id)).archived_at ?? null,null);
  await api(b,"/workbench/issue-cancellation/"+foreign.id,{action:"direct"});

  const project = await api(a,"/projects",{title:"保护归档任务下游",lead_type:"member",lead_id:a.user.id});
  const upstream = await assigned("归档蓝图前置",a,{project_id:project.id});
  const downstream = await api(a,"/issues",{
    title:"归档蓝图下游",project_id:project.id,assignee_type:"member",assignee_id:a.user.id,status:"todo",suppress_run:true,
  });
  const nodes = [upstream,downstream].map((issue,index)=>({
    id:randomUUID(),issue_id:issue.id,title:issue.title,
    assignee_type:issue.assignee_type,assignee_id:issue.assignee_id,position:{x:index*300,y:0},
  }));
  const route = "/projects/"+project.id+"/blueprint";
  const {draft} = await api(a,route+"/draft",{});
  const {draft:saved} = await api(a,route+"/draft",{
    expected_revision:draft.revision,
    graph:{schema_version:1,nodes,edges:[{id:randomUUID(),from:nodes[0].id,to:nodes[1].id,handoff:"交付",requires_delivery:true}]},
  },{method:"PUT"});
  await api(a,route+"/publish",{request_id:randomUUID(),expected_revision:saved.revision,base_version:saved.base_version});
  await archive({denied:[409]});
  assert.equal((await read(upstream)).status,"todo");
  assert.notEqual((await read(downstream)).status,"cancelled");
  assert.equal((await read(ordinary)).status,"todo");
  await api(a,"/issues/"+upstream.id,{
    assignee_type:"member",assignee_id:a.user.id,suppress_run:true,
  },{method:"PUT"});
  await archive();
  assert.equal((await read(ordinary)).status,"cancelled");
  assert.equal((await read(upstream)).status,"todo");
  assert.equal((await read(foreign)).status,"cancelled");
  assert.ok((await api(a,"/agents/"+agent.id)).archived_at);
  assert.equal(labSql(`SELECT count(*) FROM blueprint_cancellation WHERE issue_id=:'issue' AND decision='direct'`,{issue:ordinary.id}),"1");
  assert.equal(labSql(`SELECT coalesce(string_agg(coalesce(details->>'source','unspecified'),',' ORDER BY id),'')
    FROM activity_log WHERE issue_id=:'issue' AND action='status_changed'`,{issue:ordinary.id}),"agent_archived");
  await api(a,"/agents/"+agent.id+"/restore",{});
  assert.equal((await read(ordinary)).status,"cancelled");
  console.log("PASS 归档权限、他人任务与蓝图下游回滚、正式改派后归档、取消审计和恢复历史");
  process.exit(0);
}
if (process.argv.includes("--team-agent-permissions")) {
  const runtime=labSql(`
    INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws','权限复验','local','codex','offline','private',:'owner') RETURNING id
  `,{ws,owner:b.user.id});
  const privateAgent={name:"私有智能体 "+stamp,instructions:"非公开配置",runtime_id:runtime};
  await api(b,"/agents",{...privateAgent,permission_mode:"public_to",invocation_targets:[{target_type:"workspace"}]},{denied:[403]});
  const created=await api(b,"/agents",{...privateAgent,permission_mode:"private"});
  const idle=await api(b,"/agents",{...privateAgent,name:"未参与协作 "+stamp,permission_mode:"private"});
  const configPath="/agents/"+created.id;
  const skill=await api(a,"/skills",{name:"private-agent-skill-"+stamp,description:"配置隔离复验",content:"核对本任务的交付要求。"});
  const library="/workspaces/"+ws+"/mcp-servers";
  const tool=await api(a,library,{name:"private-agent-tool-"+stamp,config:{type:"http",url:"https://example.invalid/mcp",readOnlyTools:["lookup_record"]}});
  await api(b,configPath+"/skills",{skill_ids:[skill.id]},{method:"PUT"});
  await api(b,configPath+"/mcp-servers",{server_id:tool.id});
  assert.ok((await api(b,configPath+"/skills")).some(row=>row.id===skill.id));
  assert.ok((await api(b,configPath+"/mcp-servers")).some(row=>row.id===tool.id&&row.enabled));
  for (const viewer of [a,c]) {
    for (const suffix of ["/skills","/mcp-servers","/env"]) {
      await api(viewer,configPath+suffix,undefined,{denied:[403,404]});
    }
    await api(viewer,configPath+"/mcp-servers/"+tool.id+"/enabled",{enabled:false},{method:"PUT",denied:[403,404]});
  }
  assert.ok((await api(b,configPath+"/mcp-servers")).some(row=>row.id===tool.id&&row.enabled));
  const issueIdentities="/agents?view=issue-identities";
  for (const viewer of [a,c]) {
    assert.ok(!(await api(viewer,"/agents")).some(row=>row.id===created.id||row.id===idle.id));
    assert.deepEqual(await api(viewer,issueIdentities),[]);
  }
  assert.ok((await api(b,"/agents")).some(row=>row.id===created.id&&row.instructions===privateAgent.instructions));
  const assigned=await api(b,"/issues",{title:"私有智能体交付身份",assignee_type:"agent",assignee_id:created.id,status:"backlog"});
  assert.equal((await api(c,"/issues/"+assigned.id)).assignee_id,created.id);
  const summary=(await api(c,issueIdentities)).find(row=>row.id===created.id);
  assert.deepEqual(summary,{id:created.id,name:created.name,avatar_url:created.avatar_url??null,owner_id:b.user.id});
  assert.ok(!(await api(c,issueIdentities)).some(row=>row.id===idle.id));
  assert.ok(!(await api(c,"/agents")).some(row=>row.id===created.id));
  await api(outsider,issueIdentities,undefined,{denied:[403,404]});
  await api(c,"/agents/"+created.id,undefined,{denied:[403,404]});
  await api(a,"/agents/"+created.id,undefined,{denied:[403,404]});
  await api(c,"/issues",{title:"越权指派",assignee_type:"agent",assignee_id:created.id,status:"todo"},{denied:[403,422]});
  await api(b,"/agents/"+created.id,{permission_mode:"public_to",invocation_targets:[{target_type:"workspace"}]},{method:"PUT",denied:[403]});
  await api(b,"/squads",{name:"无权创建",leader_id:created.id},{denied:[403]});
  const cloudWork=(await api(b,"/agents")).filter(agent=>agent.system_key==="mobilework" && !agent.owner_id);
  assert.equal(cloudWork.length,1);
  assert.equal((await api(a,"/agents")).filter(agent=>agent.system_key==="mobilework"&&!agent.owner_id)[0].id,cloudWork[0].id);
  await api(a,"/agents/"+cloudWork[0].id,{name:"覆盖默认 Work"},{method:"PUT",denied:[403]});
  const room=await api(b,"/workbench/rooms",{title:"私有智能体会话",kind:"group",members:[c.user.id]});
  const roomPath="/workbench/rooms/"+room.id;
  assert.ok(!(await api(c,roomPath+"/mentions")).some(row=>row.id===idle.id));
  const request={content:"@"+idle.name+" 核对交付",agent_id:idle.id,request_id:randomUUID()};
  await api(c,roomPath+"/messages",request,{denied:[404]});
  const turn=await api(b,roomPath+"/messages",request);
  const visible=(await api(c,roomPath)).messages.find(row=>row.id===turn.id);
  assert.equal(visible?.agent?.name,idle.name+"（私有智能体）");
  assert.ok(!(await api(c,issueIdentities)).some(row=>row.id===idle.id));
  await api(outsider,roomPath,undefined,{denied:[403,404]});
  console.log("PASS 私有智能体仅作者可见于目录和候选、技能/MCP/环境配置读写受限、保留任务与群消息身份、禁止越权调用、团队默认 Work 名称受保护");
  process.exit(0);
}
if (livePatrol) {
  const policy="/workbench/work-patrol";
  const rooms="/workbench/rooms";
  const inbox="/workbench/inbox-actions";
  const findings=(scope,id)=>`${policy}/${scope}/${id}/findings`;
  const linked=await api(a,"/issues",{title:"检查测试站点转码",status:"todo",suppress_run:true});
  const draftRoom=async (title,content,options={})=>{
    const room=await api(a,rooms,{kind:"group",title,members:[b.user.id]});
    const path=`${rooms}/${room.id}`;
    if (options.linked !== false) await api(a,`${path}/tasks/${linked.id}`,{}, {method:"PUT"});
    if (options.muted) await api(a,`${policy}/room/${room.id}`,{muted:true},{method:"PUT"});
    const message=await api(a,path+"/messages",{content,request_id:randomUUID()});
    labSql("UPDATE collaboration_message SET created_at=now()-interval '11 minutes' WHERE id=:'id'",{id:message.id});
    if (options.replied) await api(b,path+"/messages",{content:"我已确认原因并开始处理。",request_id:randomUUID()});
    return {room,message};
  };
  const help="测试站点的音频转码连续失败，日志显示输入格式不明。能帮忙排查文件头吗？我卡住了，无法完成发布验证。";
  const groupTitle = "巡检真实模型 · 群聊求助";
  const group=await draftRoom(groupTitle,help);
  const quiet=[await draftRoom("巡检真实模型 · 已回复",help,{replied:true}),
    await draftRoom("巡检真实模型 · 已静音",help,{muted:true}),
    await draftRoom("巡检真实模型 · 未关联",help,{linked:false}),
    await draftRoom("巡检真实模型 · 已提及","@同事 "+help),
    await draftRoom("巡检真实模型 · 日程","收到，下午三点召开例会。")];
  const task=await api(a,"/issues",{
    title:"巡检真实模型 · 任务求助",status:"in_progress",owner_member_id:b.user.id,
    assignee_type:"member",assignee_id:a.user.id,suppress_run:true,
  });
  const comment=await api(a,`/issues/${task.id}/comments`,{content:"对账导入出现列数不匹配，可以帮忙排查分隔符吗？目前验收卡住了。",type:"comment",request_id:randomUUID()});
  labSql("UPDATE comment SET created_at=now()-interval '11 minutes' WHERE id=:'id'",{id:comment.id});
  if (process.env.MW_V4_PATROL_DESKTOP) {
    writeFileSync(process.env.MW_V4_PATROL_DESKTOP,JSON.stringify({
      owner:a.user.email,member:b.user.email,observer:c.user.email,password,workspace:ws,slug:workspace.slug,
      room:group.room.id,message:group.message.id,issue:task.id,comment:comment.id,
    }),{mode:0o600});
  }
  await api(a,policy,{enabled:true,help:true,sync:false,digest:false},{method:"PUT"});
  const roomPath=findings("room",group.room.id), issuePath=findings("issue",task.id);
  const deadline=Date.now()+165_000;
  let groupAnalysis,issueAnalysis;
  while (Date.now()<deadline) {
    groupAnalysis=(await api(b,roomPath))[group.message.id];
    issueAnalysis=(await api(b,issuePath))[comment.id];
    if (groupAnalysis && issueAnalysis) break;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  assert.ok(groupAnalysis,"实时巡检未生成群聊求助分析");
  assert.ok(issueAnalysis,"实时巡检未生成任务求助分析");
  const notices=async who=>(await api(who,inbox)).filter(row=>row.type==="work_patrol_help");
  const recipient=await notices(b);
  const roomNotice = recipient.filter(row=>row.details?.room_id===group.room.id && row.details?.message_id===group.message.id);
  assert.equal(roomNotice.length,1);
  assert.equal(roomNotice[0].details.room_title,groupTitle);
  assert.equal(roomNotice[0].details.message_preview,undefined);
  assert.equal(recipient.filter(row=>row.issue_id===task.id && row.details?.comment_id===comment.id).length,1);
  assert.deepEqual(await notices(a),[]);
  assert.deepEqual(await notices(c),[]);
  await api(c,roomPath,undefined,{denied:[404]});
  assert.deepEqual(await api(c,issuePath),{[comment.id]:issueAnalysis});
  for(const {room} of quiet) assert.deepEqual(await api(a,findings("room",room.id)),{});
  const billing = JSON.parse(labSql(`SELECT json_agg(json_build_object('kind',scope_kind,'tokens',tokens,'card',card) ORDER BY scope_kind)
    FROM work_patrol_charge WHERE workspace_id=:'ws'`,{ws}));
  // The LLM also evaluates the schedule message, then stays silent. Muted,
  // replied, unlinked and explicitly addressed messages never reach the model.
  assert.deepEqual(billing.map(row=>[row.kind,row.card]).sort(),[["issue",true],["room",false],["room",true]]);
  assert.ok(billing.every(row=>row.tokens>0));
  assert.equal((await api(b,`${rooms}/${group.room.id}`)).messages.length,1);
  assert.equal((await api(b,`/issues/${task.id}`)).status,"in_progress");
  console.log("PASS 真实模型生成群聊与任务求助卡，定向投递，静音、已回复、未关联、已提及和日程静默；实计 Token",billing);
  process.exit(0);
}
if (process.argv.includes("--work-patrol")) {
  const settings = "/workbench/work-patrol";
  assert.equal((await api(a,settings)).enabled,false);
  await api(b,settings,{enabled:true},{method:"PUT",denied:[403]});
  await api(outsider,settings,undefined,{denied:[403,404]});
  assert.equal((await api(a,settings,{enabled:true},{method:"PUT"})).enabled,true);
  assert.equal((await api(a,settings,{help:false},{method:"PUT"})).enabled,true);
  assert.equal((await api(b,settings)).help,false);
  const room = await api(a,"/workbench/rooms",{kind:"group",title:"巡检静音",members:[b.user.id]});
  const scope=settings+"/room/"+room.id;
  assert.equal((await api(b,scope)).muted,false);
  await api(c,scope,{muted:true},{method:"PUT",denied:[404]});
  assert.equal((await api(b,scope,{muted:true},{method:"PUT"})).muted,true);
  assert.equal((await api(a,scope)).muted,true);
  assert.deepEqual(await api(a,scope+"/findings"),{});
  await api(c,scope+"/findings",undefined,{denied:[404]});
  await api(a,settings,{enabled:false},{method:"PUT"});
  const issue=await api(a,"/issues",{title:"系统指派保持独立",assignee_type:"member",assignee_id:b.user.id,status:"todo"});
  assert.ok((await api(b,"/inbox")).find(item => item.issue_id === issue.id));
  console.log("PASS 巡检团队配置写权限、状态持久、群内静音、群外拒绝、关停后仍投递系统指派");
  process.exit(0);
}
if (liveDigest) {
  const issue = await api(a,"/issues",{title:"生产导入验收",status:"in_progress",priority:"urgent"});
  const issuePath = "/issues/" + issue.id;
  const publicError = "IMPORT_GATE_492";
  const privateError = "PRIVATE_ROOM_823";
  const filename = "IMPORT_GATE_492-验收日志.txt";
  const upload = new FormData();
  upload.append("file",new Blob(["对账导入公开验收日志"]),filename);
  const response = await fetch(base+"/api/upload-file",{
    method:"POST",headers:{authorization:"Bearer "+b.token,"x-workspace-id":ws},body:upload,
  });
  assert.ok(response.ok);
  await api(b,issuePath+"/comments",{
    content:`实际验收被 ${publicError} 卡住。主流程所有请求失败，修复前请暂停上线。验收日志见附件。`,
    type:"comment",request_id:randomUUID(),attachment_ids:[(await response.json()).id],
  });
  const rooms = "/workbench/rooms";
  const room = await api(a,rooms,{kind:"group",title:"隔离私密上下文",members:[b.user.id]});
  await api(a,rooms+"/"+room.id+"/tasks/"+issue.id,{}, {method:"PUT"});
  await api(b,rooms+"/"+room.id+"/messages",{
    request_id:randomUUID(),content:`只有此私密群知道的阻断消息，错误码为 ${privateError}。`,
  });
  const inbox = "/workbench/inbox-actions";
  const digests = async who => (await api(who,inbox)).filter(row=>row.type==="work_patrol_digest");
  for (const who of [a,b,c]) assert.deepEqual(await digests(who),[]);
  await api(a,"/workbench/work-patrol",{enabled:true,help:false,sync:false,digest:true},{method:"PUT"});
  const deadline = Date.now()+165_000;
  let ownerDigest;
  while (Date.now()<deadline) {
    [ownerDigest] = await digests(a);
    if (ownerDigest) break;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  assert.ok(ownerDigest,"真实 worker 未生成公开风险早报");
  assert.match(ownerDigest.body,new RegExp(publicError));
  assert.ok(!ownerDigest.body.includes(privateError));
  for (const who of [b,c]) {
    const items = await digests(who);
    assert.equal(items.length,1);
    assert.equal(items[0].body,ownerDigest.body);
    assert.equal(items[0].details.digest_id,ownerDigest.details.digest_id);
  }
  await api(c,rooms+"/"+room.id,undefined,{denied:[404]});
  await api(outsider,inbox,undefined,{denied:[403,404]});
  const charge = JSON.parse(labSql(`SELECT json_build_object('tokens',tokens,'card',card)
    FROM work_patrol_charge WHERE workspace_id=:'ws' AND scope_kind='team'`,{ws}));
  assert.ok(charge.tokens>0 && charge.card===true);
  assert.equal((await api(a,issuePath)).status,"in_progress");
  assert.equal((await api(a,issuePath+"/comments")).length,1);
  assert.equal((await api(a,rooms+"/"+room.id)).messages.length,1);
  assert.ok((await api(a,issuePath+"/attachments")).some(file=>file.filename===filename));
  if (process.env.MW_V4_DIGEST_DESKTOP) writeFileSync(process.env.MW_V4_DIGEST_DESKTOP,JSON.stringify({
    owner:a.user.email,member:c.user.email,password,workspace:ws,slug:workspace.slug,digest:ownerDigest.details.digest_id,
  }),{mode:0o600});
  console.log("PASS 真实模型早报引用公开验收事实；群外同团队成员收到同一早报，未混入群聊错误码，团队外不可读，源数据未修改",charge);
  process.exit(0);
}
if (liveSync) {
  const policy = "/workbench/work-patrol";
  const inbox = "/workbench/inbox-actions";
  const roomTitle = "巡检真实模型 · 明确拍板";
  const issue = await api(a,"/issues",{
    title:"验证对账文件的导入格式",description:"目前约定只交 XLSX 工作簿。",
    status:"todo",owner_member_id:c.user.id,suppress_run:true,
  });
  const room = await api(a,"/workbench/rooms",{kind:"group",title:roomTitle,members:[b.user.id]});
  const path = "/workbench/rooms/"+room.id;
  const sync = `${policy}/room/${room.id}/sync`;
  await api(a,path+"/tasks/"+issue.id,{}, {method:"PUT"});
  await api(a,path+"/messages",{request_id:randomUUID(),content:"对账导入本来只交 XLSX，客户最近提出可以改成 CSV，要不要定一下？"});
  const source = await api(b,path+"/messages",{
    request_id:randomUUID(),content:"已和客户最终确认：对账文件验收标准调整为仅接受 UTF-8 CSV，不再交 XLSX。按这个拍板执行。",
  });
  labSql("UPDATE collaboration_message SET created_at=now()-interval '11 minutes'+(created_at-(SELECT min(created_at) FROM collaboration_message WHERE room_id=:'room')) WHERE room_id=:'room'",{room:room.id});
  await api(a,policy,{enabled:true,help:false,sync:true,digest:false},{method:"PUT"});
  const deadline = Date.now()+165_000;
  let finding;
  while (Date.now()<deadline) {
    finding=(await api(a,sync)).find(row=>row.sourceId===source.id);
    if (finding) break;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  assert.ok(finding,"真实模型未生成同步建议");
  assert.match(finding.conclusion,/CSV/i);
  assert.equal(finding.issueId,issue.id);
  assert.equal(finding.leadPresent,false);
  assert.equal(finding.canApply,false);
  await api(c,sync,undefined,{denied:[404]});
  await api(c,sync+"/"+finding.id,{conclusion:"越权"},{denied:[404]});
  await api(b,sync+"/"+finding.id,{conclusion:"越权"},{denied:[409]});
  const notices=async who=>(await api(who,inbox)).filter(row=>row.type==="work_patrol_sync");
  assert.deepEqual(await notices(c),[]);
  assert.deepEqual(await notices(a),[]);
  assert.deepEqual(await api(a,"/issues/"+issue.id+"/comments"),[]);
  const charge=JSON.parse(labSql(`SELECT json_build_object('tokens',tokens,'card',card)
    FROM work_patrol_charge WHERE workspace_id=:'ws' AND scope_id=:'room'`,{ws,room:room.id}));
  assert.ok(charge.tokens>0 && charge.card===true);
  if (process.env.MW_V4_SYNC_DESKTOP) writeFileSync(process.env.MW_V4_SYNC_DESKTOP,JSON.stringify({
    owner:a.user.email, member:b.user.email, lead:c.user.email, password, room:room.id,
    workspace:ws, slug:workspace.slug, source:source.id, issue:issue.id, suggestion:finding.id,
  }),{mode:0o600});
  console.log("PASS 真实模型生成 UTF-8 CSV 同步建议，群外负责人无卡无通知，群内非负责人无法同步，任务无自动回填",charge);
  process.exit(0);
}
if (process.argv.includes("--work-patrol-sync")) {
  const room=await api(a,"/workbench/rooms",{kind:"group",title:"群内确认",members:[b.user.id]});
  const roomPath="/workbench/rooms/"+room.id;
  const issue=await api(a,"/issues",{title:"结论确认",status:"todo",owner_member_id:c.user.id});
  const source=await api(b,roomPath+"/messages",{request_id:randomUUID(),content:"确认将交付时间调整到周五"});
  await api(a,roomPath+"/tasks/"+issue.id,{}, {method:"PUT"});
  await api(a,"/workbench/work-patrol",{enabled:true,help:false,digest:false},{method:"PUT"});
  // The isolated Mock model does not classify messages. Seed the model result
  // to exercise the actual worker's recipient projection and API confirmation.
  const suggestion=labSql(`
    INSERT INTO work_patrol_sync(workspace_id,room_id,source_id,issue_id,issue_revision,issue_signature,conclusion)
    SELECT :'ws',:'room',:'source',i.id,i.updated_at,work_patrol_issue_signature(i),'将交付时间调整到周五'
    FROM issue i WHERE i.id=:'issue' RETURNING id
  `,{ws,room:room.id,source:source.id,issue:issue.id});
  const path="/workbench/work-patrol/room/"+room.id+"/sync";
  const findNotice=async who=>(await api(who,"/workbench/inbox-actions")).find(row=>row.details?.suggestion_id===suggestion);
  assert.equal((await api(a,path))[0].leadPresent,false);
  await api(c,path,undefined,{denied:[404]});
  assert.equal(await findNotice(c),undefined);
  await api(c,path+"/"+suggestion,undefined,{method:"DELETE",denied:[404]});
  await api(a,path+"/"+suggestion,undefined,{method:"DELETE"});
  await api(a,path+"/"+suggestion,undefined,{method:"DELETE"});
  assert.deepEqual(await api(a,path),[]);
  assert.equal((await api(b,path))[0].id,suggestion);
  await api(b,roomPath+"/messages",{
    request_id:randomUUID(),invite_members:[c.user.id],
    content:`@${c.user.email} 前序背景摘要 · 结论确认\n将交付时间调整到周五`,
  });
  const joined=await api(c,roomPath);
  assert.ok(joined.messages.some(message=>message.id===source.id));
  assert.ok(joined.messages.some(message=>message.content.includes("前序背景摘要")));
  assert.equal((await api(c,path))[0].canApply,true);
  const end=Date.now()+75_000;
  while (Date.now()<end && !await findNotice(c)) await new Promise(resolve=>setTimeout(resolve,1_000));
  assert.ok(await findNotice(c),"负责人入群后应收到同一条同步建议");
  await api(a,path+"/"+suggestion,{conclusion:"将交付时间调整到周五"},{denied:[409]});
  const result=await api(c,path+"/"+suggestion,{conclusion:"确认后的公开结论"});
  assert.ok(result.commentId);
  assert.ok((await api(b,"/issues/"+issue.id+"/comments")).some(row=>row.content.includes("确认后的公开结论")));
  assert.equal(await findNotice(c),undefined);
  await api(c,path+"/"+suggestion,{conclusion:"重复提交"},{denied:[409]});
  console.log("PASS 群外无卡和通知、个人忽略、普通群成员邀请负责人、入群后重投、需负责人显式确认、落库后撤回通知且不可重复提交（种入模型结论）");
  process.exit(0);
}
if (process.argv.includes("--room-task-background")) {
  const rooms = "/workbench/rooms";
  const room = await api(a,rooms,{kind:"group",title:"讨论",members:[b.user.id]});
  const content = "本群私密原文";
  const message = await api(a,rooms+"/"+room.id+"/messages",{request_id:randomUUID(),content});
  const desktopFixture = process.env.MW_V3_ROOM_TASK_DESKTOP;
  if (desktopFixture) {
    writeFileSync(desktopFixture, JSON.stringify({email: a.user.email, password, slug: workspace.slug, room: room.id}), {mode: 0o600});
  }
  const draftPath="/workbench/room-messages/"+message.id+"/task-background";
  await api(c,draftPath,{},{denied:[403,404]});
  const draft=await api(a,draftPath,{});
  assert.ok(draft.summary.length>0 && [...draft.summary].length<=500);
  assert.deepEqual((await api(a,rooms+"/"+room.id)).messages.find(row=>row.id===message.id).tasks,[]);
  const summary = "经确认向团队共享的背景";
  const taskPath = "/workbench/room-messages/" + message.id + "/task";
  const blocked = {title: "整理交付", request_id: randomUUID(), background_summary: summary, status: "blocked"};
  await api(a, taskPath, blocked, {denied: [422]});
  await api(a, taskPath, {...blocked, block_reason: "  "}, {denied: [422]});
  assert.deepEqual((await api(a, rooms + "/" + room.id)).messages.find(row => row.id === message.id).tasks, []);
  await api(c, taskPath, {...blocked, block_reason: "群外创建"}, {denied: [403, 404]});
  const reason = "等待项目交付材料";
  const valid = {...blocked, block_reason: `  ${reason}  `};
  const task = await api(a, taskPath, valid);
  assert.equal((await api(a, taskPath, valid)).id, task.id);
  const saved = await api(b, "/issues/" + task.id);
  assert.equal(saved.status, "blocked");
  assert.equal(saved.metadata.block_reason, reason);
  const source = "/workbench/issue-source/"+task.id+"?include=conversations";
  const participant = await api(b,source);
  assert.equal(participant.conversations[0].message_id,message.id);
  assert.equal(participant.background_summary,summary);
  assert.deepEqual(await api(c,source),{conversations:[],background_summary:summary});
  await api(outsider,source,undefined,{denied:[403,404]});
  assert.ok((await api(b,rooms+"/"+room.id)).messages.find(row => row.id === message.id).tasks.includes(task.id));
  await api(c,rooms+"/"+room.id,undefined,{denied:[403,404]});
  console.log("PASS 群消息与任务双向定位、阻塞原因必填且原子保存、重试幂等、非群成员只见立项摘要、跨团队拒绝");

  const project = await api(a, "/projects", {title: "结论后续任务"});
  const topics = `/projects/${project.id}/topics`;
  const topic = await api(a, topics, {title: "交付", content: "核对项目材料", request_id: randomUUID(), issue_ids: []});
  const topicPath = topics + "/" + topic.id;
  await api(a, topicPath, {conclusion: "等待交付材料", expected_revision: 0}, {method: "PATCH"});
  const followups = topicPath + "/followups";
  const followup = {request_id: randomUUID(), revision: 1, kind: "create", title: "补齐交付材料", status: "blocked"};
  await api(a, followups, followup, {denied: [422]});
  assert.deepEqual((await api(a, followups)).items, []);
  await api(a, followups, {...followup, block_reason: reason});
  await api(a, followups, {...followup, block_reason: reason});
  const items = (await api(a, followups)).items;
  assert.equal(items.length, 1);
  assert.equal((await api(a, "/issues/" + items[0].issue_id)).metadata.block_reason, reason);
  console.log("PASS 项目结论后续任务缺原因拒绝、保存原子且重试无重复");
  process.exit(0);
}
if (process.argv.includes("--task-board")) {
  await verifyTaskBoardViews();
  process.exit(0);
}
if (online) {
  const work = (await api(a, "/agents")).find(agent => agent.system_key === "mobilework");
  assert.ok(work);
  for (const account of [b, outsider]) {
    await api(account,"/model-probes",{agent_id:work.id, request_id:randomUUID()},{denied:account===b?[403]:[403,404]});
  }
  console.log("PASS 普通成员和空间外账号不能以系统 Work 身份发起模型测试");
}
const navigation=who=>api(who,"/workbench/navigation");
assert.deepEqual(await navigation(b),[]);
await api(outsider,"/workbench/navigation",undefined,{denied:[403,404]});
const privateWork=await api(a,"/workbench/conversations",{title:"原会话名称"});
const workSettings="/workbench/conversations/"+privateWork.id;
if (process.argv.includes("--work-room-upgrade")) {
  const prompt = "仅在确认后共享的历史消息";
  const turn = {conversationId:privateWork.id,requestId:randomUUID(),prompt};
  await api(a,"/workbench/messages",turn);
  await waitResult(() => api(a,"/workbench/messages/"+turn.requestId), result => result.status !== "running");
  const roomPath = "/workbench/rooms";
  const input = {title:"讨论",kind:"group",members:[b.user.id],content:"请一起看方案",request_id:randomUUID()};
  const share = {...input,source_conversation_id:privateWork.id};
  await api(a,roomPath,share,{denied:[422]});
  await api(b,roomPath+"/"+privateWork.id,undefined,{denied:[403,404]});
  assert.equal((await api(a,workSettings)).room_id,undefined);
  const separate = await api(a,roomPath,input);
  const fresh = await api(b,roomPath+"/"+separate.id);
  assert.ok(fresh.messages.some(message => message.content === input.content));
  assert.ok(!fresh.messages.some(message => message.content === prompt));
  const previewPath = workSettings + "?share_preview=true";
  const firstPreview = (await api(a,previewPath)).share_preview;
  await api(b,previewPath,undefined,{denied:[404]});
  const privateSource = await api(a,roomPath,{title:"升级前的私密来源",kind:"group",members:[c.user.id]});
  labSql("UPDATE workbench_message SET source_room_ids=ARRAY[:'room'::uuid] WHERE id=:'turn'",
    {room:privateSource.id,turn:turn.requestId});
  await api(a,roomPath,{...share,share_history:true},{denied:[409]});
  await api(a,roomPath,{...share,share_history:true,share_history_revision:firstPreview.revision},{denied:[409]});
  assert.equal((await api(a,workSettings)).room_id,undefined);
  const preview = (await api(a,previewPath)).share_preview;
  assert.deepEqual(preview.sources,[{id:privateSource.id,title:"升级前的私密来源"}]);
  assert.notEqual(preview.revision,firstPreview.revision);
  const confirmed = {...share,request_id:randomUUID(),share_history:true,share_history_revision:preview.revision};
  const [upgraded,replayed] = await Promise.all([api(a,roomPath,confirmed),api(a,roomPath,confirmed)]);
  assert.equal(upgraded.id,privateWork.id);
  assert.equal(replayed.id,privateWork.id);
  const history = await api(b,roomPath+"/"+upgraded.id);
  assert.equal(history.messages.filter(message => message.content === prompt).length,1);
  assert.equal(history.messages.filter(message => message.content === input.content).length,1);
  assert.equal((await navigation(a)).filter(row => row.id === upgraded.id).length,1);
  await api(c,roomPath+"/"+upgraded.id,undefined,{denied:[403,404]});
  if (process.env.MW_V4_WORK_UPGRADE_DESKTOP) {
    const desktop = await api(a,"/workbench/conversations",{title:"历史披露复验"});
    const requestId = randomUUID();
    await api(a,"/workbench/messages",{conversationId:desktop.id,requestId,prompt});
    await waitResult(() => api(a,"/workbench/messages/"+requestId), result => result.status !== "running");
    labSql("UPDATE workbench_message SET source_room_ids=ARRAY[:'room'::uuid] WHERE id=:'turn'",
      {room:privateSource.id,turn:requestId});
    writeFileSync(process.env.MW_V4_WORK_UPGRADE_DESKTOP,JSON.stringify({
      owner:a.user.email,member:b.user.email,password,workspace:ws,slug:workspace.slug,
      conversation:desktop.id,
    }),{mode:0o600});
  }
  console.log("PASS Work 历史预览和快照确认、私密来源展示、旧确认拒绝、另开群无历史、升级同 ID、重放幂等及非参与者拒绝");
  process.exit(0);
}
assert.deepEqual(await api(a,workSettings),{title:"原会话名称",tasks:[]});
await api(b,workSettings,undefined,{denied:[403,404]});
await api(b,workSettings,{title:"不允许修改"},{method:"PUT",denied:[403,404]});
await api(a,workSettings,{title:""},{method:"PUT",denied:[422]});
await api(a,workSettings,{title:"已修改会话名称"},{method:"PUT"});
assert.equal((await api(a,workSettings)).title,"已修改会话名称");
console.log("PASS Work 会话信息、重命名与所有者权限");
assert.equal((await api(a, "/projects")).projects.length, 0);
assert.equal((await api(a, "/issues")).total, 0);
console.log("PASS 空团队、定向邀请、三身份入队和错误身份拒绝");
await api(
  b,
  "/workspaces/" + ws,
  { name: "非法修改" },
  { method: "PATCH", denied: [403, 404] },
);
await api(
  a,
  "/workspaces/" + ws,
  { context: "长".repeat(2001) },
  { method: "PATCH", denied: [400] },
);
const qoder = await api(a, "/workspaces/" + ws + "/qoder");
assert.equal(qoder.available, true);
assert.equal(qoder.configured, false);
await api(b, "/workspaces/" + ws + "/qoder/stop", {}, { denied: [403, 404] });
console.log(
  "PASS 空间资料角色与字段边界、云运行时加密服务可用、普通成员不能管理连接",
);
const project = await api(a, "/projects", {
  title: "弱网上传",
  description: "每个请求仅交付一次",
});
const route = "/projects/" + project.id;
await api(a, "/projects", { title: " 弱网上传 " }, { denied: [409] });
await api(
  a,
  route,
  { due_date: "2026-01-03", start_date: "2026-02-01" },
  { method: "PUT", denied: [400, 422] },
);
await api(outsider, route, undefined, { denied: [403, 404] });
const { draft } = await api(a, route + "/blueprint/draft", {});
const node = (title, x) => ({
  id: randomUUID(),
  title,
  position: { x, y: 80 },
  assignee_type: "member",
  assignee_id: b.user.id,
  requirements: "交付可复查的记录",
});
const first = node("确定复现条件", 80),
  second = node("验证上传去重", 480);
const edge = {
  id: randomUUID(),
  from: first.id,
  to: second.id,
  handoff: "复现条件",
};
const graph = { schema_version: 1, nodes: [first, second], edges: [edge] };
const save = (graph, revision = draft.revision, options = {}) =>
  api(
    a,
    route + "/blueprint/draft",
    { graph, expected_revision: revision },
    { method: "PUT", ...options },
  );
const publish = (path, draft, request_id, options) =>
  api(
    a,
    route + "/blueprint/" + path,
    {
      request_id,
      expected_revision: draft.revision,
      base_version: draft.base_version,
    },
    options,
  );
await publish("publish", draft, randomUUID(), { denied: [422] });
for (const bad of [
  { ...edge, to: first.id },
  { ...edge, to: randomUUID() },
  { ...edge, from: second.id, to: first.id },
  edge,
]) {
  await save(
    { ...graph, edges: [edge, { ...bad, id: randomUUID() }] },
    draft.revision,
    { denied: [422] },
  );
}
const saved = (await save(graph)).draft;
await save(graph, draft.revision, { denied: [409] });
await publish("publish-preview", saved, randomUUID());
assert.equal((await api(a, "/issues")).total, 0);
const key = randomUUID();
const [v1, replay] = await Promise.all([
  publish("publish", saved, key),
  publish("publish", saved, key),
]);
assert.equal(v1.id, replay.id);
await publish("publish", saved, randomUUID(), { denied: [409] });
assert.equal((await api(a, "/issues")).total, 2);
assert.equal((await api(a, route + "/blueprint/versions")).versions.length, 1);
console.log("PASS 拟新增、发布预览、非法边、过期草案、并发发布、重复请求");
const candidates = () => api(a, route + "/start-tasks");
const items = (await candidates()).items;
const up = items.find((i) => i.title === first.title),
  down = items.find((i) => i.title === second.title);
assert.ok(up && !up.reason);
assert.match(down.reason, /前置/);
const handoff = (item, request_id = randomUUID()) =>
  api(a, route + "/start-tasks", { version: 1, items: [item], request_id });
assert.equal((await handoff(down)).items[0].status, "failed");
const handoffKey = randomUUID();
const receipt = (await handoff(up, handoffKey)).items[0];
assert.equal(receipt.status, "notified");
assert.deepEqual((await handoff(up, handoffKey)).items[0], receipt);
assert.equal((await api(b, "/issues/" + up.issue_id)).status, "backlog");
const inbox = await api(b, "/inbox");
assert.ok(inbox.some((x) => x.issue_id === up.issue_id));
await api(b, "/issues/" + up.issue_id, { status: "done" }, { method: "PUT" });
assert.ok(
  !(await candidates()).items.find((i) => i.issue_id === down.issue_id).reason,
);
console.log(
  "PASS 不满足前置被拒、站内收件箱送达、重复交接不改状态、上游完成后解锁",
);
const rooms = "/workbench/rooms";
const room = await api(a, rooms, {
  kind: "direct",
  title: "灰度私聊 " + stamp,
  members: [b.user.id],
  project_id: project.id,
});
const bytes = Buffer.from("仅参与者可下载" + stamp);
const post = {
  request_id: randomUUID(),
  content: "回归材料 " + stamp,
  filename: "复现.txt",
  bytes: bytes.toString("base64"),
};
const message = await api(b, rooms + "/" + room.id + "/messages", post);
const roomLookup=rooms+"/"+room.id+"/search?q="+encodeURIComponent(post.content);
assert.ok((await api(a,roomLookup)).some(hit=>hit.kind==="message" && hit.id===message.id));
await api(c,roomLookup,undefined,{denied:[404]});
await api(outsider,roomLookup,undefined,{denied:[403,404]});
assert.deepEqual(await api(b,rooms+"/"+room.id+"/search?q=no-match-"+stamp),[]);

assert.equal(
  (await api(b, rooms + "/" + room.id + "/messages", post)).id,
  message.id,
);
assert.equal((await api(b, rooms + "/" + room.id)).messages.length, 1);
const file = "/workbench/room-files/" + message.id;
assert.equal(await api(b, file), bytes.toString());
await api(c, file, undefined, { denied: [404] });
await api(c, rooms + "/" + room.id, undefined, { denied: [404] });
assert.equal((await api(c, rooms + "?q=" + stamp)).length, 0);
const withFiles={request_id:randomUUID(),content:"",files:["甲","","乙"].map(v=>({filename:"同名文件.txt",bytes:Buffer.from(v).toString("base64")}))};
const attachmentsRoute=rooms+"/"+room.id+"/messages";
const [f1,f2]=await Promise.all([api(b,attachmentsRoute,withFiles),api(b,attachmentsRoute,withFiles)]);
assert.equal(f1.id,f2.id);
await api(b,attachmentsRoute,{...withFiles,files:withFiles.files.slice(0,2)},{denied:[409]});
await api(b,attachmentsRoute,{...withFiles,files:[...withFiles.files,...withFiles.files]},{denied:[422]});
const shared=(await api(a,rooms+"/"+room.id)).messages.find(m=>m.id===f1.id);
assert.equal(new Set(shared.files.map(f=>f.id)).size,3);
const myFiles=await api(a,"/workbench/files");
for(const [i,attachment] of shared.files.entries()){
  const entry=myFiles.find(f=>f.id===attachment.id);
  assert.equal(entry?.message_id,f1.id);assert.equal(entry.downloadable,true);
  const url="/workbench/room-files/"+attachment.id;
  assert.equal(await api(a,url),["甲","","乙"][i]);
  await api(c,url,undefined,{denied:[404]});
}
assert.ok(!(await api(c,"/workbench/files")).some(f=>shared.files.some(s=>s.id===f.id)));
console.log("PASS 多附件同一消息事务、双发唯一回执、请求改内容拒绝、顺序与零字节、文件来源及第三身份隔离");
const convert = "/workbench/room-messages/" + message.id + "/task";
const spec = { title: "可共享的验收任务", request_id: randomUUID() };
const [task, again] = await Promise.all([
  api(a, convert, spec),
  api(a, convert, spec),
]);
assert.equal(task.id, again.id);
assert.equal((await api(c, "/issues/" + task.id)).title, spec.title);
const source = "/workbench/issue-source/" + task.id;
const bNav=await navigation(b);
assert.ok(bNav.find(i=>i.id===task.id && i.related));
assert.equal(bNav.find(i=>i.id===room.id).project_id,project.id);
assert.ok(!(await navigation(c)).some(i=>i.id===room.id || i.title===room.title));
assert.equal((await api(a, source)).source.id, room.id);
assert.deepEqual(await api(c, source), { source: null });
await api(outsider, source, undefined, { denied: [403, 404] });
await api(c, convert, spec, { denied: [403, 404] });
console.log(
  "PASS 私聊读取、检索、附件字节、消息与转任务幂等、跨团队和来源授权",
);
const { draft: next } = await api(a, route + "/blueprint/draft", {});
const reduced = {
  ...next.graph,
  nodes: next.graph.nodes.slice(0, 1),
  edges: [],
};
const saved2 = (await save(reduced, next.revision)).draft;
await publish("publish", saved2, randomUUID());
assert.equal((await api(a, "/issues/" + down.issue_id)).project_id, project.id);
await api(a, route, undefined, { method: "DELETE" });
assert.equal((await api(c, "/issues/" + task.id)).project_id, null);
assert.equal((await api(b, "/issues/" + down.issue_id)).project_id, null);
assert.equal((await api(a, rooms + "/" + room.id)).project_id, null);
assert.equal((await api(a, source)).source.id, room.id);
console.log("PASS 移出蓝图保留任务、删除项目解除任务与会话归属、来源继续可见");

const files = (who) => api(who, "/workbench/files");
assert.ok((await files(a)).some((f) => f.id === message.id));
assert.ok(!(await files(c)).some((f) => f.id === message.id));
const links = "/workbench/join-links";
await api(b, links, {}, { denied: [403, 404] });
const link = await api(a, links, {});
const acceptLink = (accept, options = {}) =>
  call(
    outsider,
    "/api/invitations/join-link",
    { token: link.token, accept },
    options,
  );
assert.equal((await acceptLink(false)).member, false);
await api(a, links + "/" + link.id, { enabled: false }, { method: "PUT" });
await acceptLink(true, { denied: [404] });
await api(a, links + "/" + link.id, { enabled: true }, { method: "PUT" });
for (let i = 0; i < 2; i++) assert.equal((await acceptLink(true)).member, true);
assert.equal(
  (await api(a, "/workspaces/" + ws + "/members")).filter(
    (m) => m.user_id === outsider.user.id,
  ).length,
  1,
);
if (online) {
  await api(a, links + "/" + link.id, undefined, { method: "DELETE" });
  await acceptLink(true, { denied: [404] });
  console.log("PASS online multi-member project, task, messages, attachments and invitations; no SQL fixtures used");
  process.exit(0);
}
labSql(
  "UPDATE workspace_join_link SET expires_at=now()-interval '1 minute' WHERE id=:'id'",
  { id: link.id },
);
await acceptLink(true, { denied: [404] });
await api(a, links + "/" + link.id, undefined, { method: "DELETE" });
await acceptLink(true, { denied: [404] });
console.log("PASS 文件聚合隔离，通用邀请启停、成员去重和删除");

const work = await api(a, "/workbench");
assert.ok(work.mock, "本套验证需要显式 MOBILEWORK_WORK_ADAPTER=mock");
const side = { kind: "room", id: room.id, prompt: "复述可见材料" };
const before = await api(a, rooms + "/" + room.id);
assert.match((await api(a, "/workbench/side-work", side)).answer, /回归材料/);
const followup = {...side, prompt:"沿用刚才的约定", history:[{question:"侧聊独有代号",answer:"青松检查点"}]};
assert.match((await api(a,"/workbench/side-work",followup)).answer,/青松检查点/);
assert.doesNotMatch((await api(a,"/workbench/side-work",side)).answer,/青松检查点/);
await api(a,"/workbench/side-work",{...followup,history:Array(129).fill(followup.history[0])},{denied:[422]});
await api(c, "/workbench/side-work", followup, { denied: [404] });
const sideProject = await api(a,"/projects",{title:"临时范围"+stamp,description:"旁注项目交付规则"});
const attached = {filename:"临时口令.txt",bytes:Buffer.from("枫树样例").toString("base64")};
const temporary = {...side,prompt:"",project_id:sideProject.id,permission:"full",files:[attached]};
const listingBeforeSide = await api(a,"/workbench/files");
const attachmentAnswer=await api(a,"/workbench/side-work",temporary);
for (const fragment of ["枫树样例","旁注项目交付规则","临时口令.txt"]) assert.ok(attachmentAnswer.answer.includes(fragment));
assert.deepEqual(await api(a,"/workbench/files"),listingBeforeSide);
await api(a,"/workbench/side-work",{...temporary,files:Array(5).fill(attached)},{denied:[422]});
await api(a,"/workbench/side-work",{...temporary,permission:"unexpected"},{denied:[422]});
await api(c,"/workbench/side-work",temporary,{denied:[404]});
const privateScope=await call(outsider,"/api/workspaces",{name:"侧聊隔离"+stamp,slug:"side-"+stamp});
const otherProject=await call(outsider,"/api/projects",{title:"另一个团队项目"},{ws:privateScope.id});
await api(a,"/workbench/side-work",{...temporary,project_id:otherProject.id},{denied:[404]});
await api(a,"/projects/"+sideProject.id,undefined,{method:"DELETE"});
await api(a,"/workbench/side-work",temporary,{denied:[404]});
console.log("PASS 临时侧聊仅读取有权项目与本次附件，后台验证选择、上限及撤权，附件与会话均未进入共享记录");
assert.deepEqual(await api(a, rooms + "/" + room.id), before);
assert.equal(
  (await api(a, "/workbench")).conversations.length,
  work.conversations.length,
);
async function waitResult(load, done) {
  for (let i = 0; i < (process.env.WORKBENCH_WORK_USE_PRIVATE_MODEL === "1" ? 600 : 65); i++) {
    const result = await load();
    if (done(result)) return result;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail("后台工作未在测试窗口内完成");
}
const group = await api(a, rooms, {
  kind: "group",
  title: "三人群聊",
  members: [b.user.id, c.user.id],
});
await api(c, rooms + "/" + group.id + "/messages", {
  request_id: randomUUID(),
  content: "本次验收编号 " + stamp,
});
// Only explicitly linked rooms are returned, and each room is individually permission checked.
const relatedRooms=source+"?include=conversations";
const groupDetail=rooms+"/"+group.id;
const attachTask=groupDetail+"/tasks/"+task.id;
assert.deepEqual((await api(a,relatedRooms)).conversations.map(row=>row.id),[room.id]);
assert.deepEqual(await api(c,relatedRooms),{conversations:[]});
await api(b,attachTask,undefined,{method:"PUT",denied:[404]});
await api(a,attachTask,undefined,{method:"PUT"});
await api(a,attachTask,undefined,{method:"PUT"});
assert.deepEqual((await api(a,relatedRooms)).conversations.map(row=>row.id).sort(),[room.id,group.id].sort());
const publicSource=(await api(c,relatedRooms)).conversations;
assert.deepEqual(publicSource.map(row=>row.id),[group.id]);
assert.equal(publicSource[0].message_id,"");
assert.ok(publicSource[0].preview.includes(stamp));
assert.deepEqual((await api(c,groupDetail)).linked_tasks.filter(row=>row.id===task.id).map(row=>row.manual),[true]);
assert.ok((await api(c,groupDetail+"/search?q="+encodeURIComponent(spec.title))).some(row=>row.id===task.id));
await api(b,attachTask,undefined,{method:"DELETE",denied:[404]});
await api(a,attachTask,undefined,{method:"DELETE"});
assert.deepEqual(await api(c,relatedRooms),{conversations:[]});
assert.deepEqual((await api(a,relatedRooms)).conversations.map(row=>row.message_id),[message.id]);
console.log("PASS 跨会话关联、幂等、房主写入、逐会话可见性、双向读取、解除关联后保留来源消息");
const groupFileMessage=await api(a,rooms+"/"+group.id+"/messages",{...withFiles,request_id:randomUUID()});
const groupFile=(await api(c,rooms+"/"+group.id)).messages.find(m=>m.id===groupFileMessage.id).files[2].id;
assert.equal(await api(c,"/workbench/room-files/"+groupFile),"乙");
const mentioned = { request_id: randomUUID(), content: "@Work 整理讨论" };
const mention = await api(a, rooms + "/" + group.id + "/messages", mentioned);
assert.equal(
  (await api(a, rooms + "/" + group.id + "/messages", mentioned)).id,
  mention.id,
);
const groupDone = await waitResult(
  () => api(b, rooms + "/" + group.id),
  (r) => r.messages.find(m=>m.id===mention.id)?.work?.status === "completed",
);
assert.match(groupDone.messages.find(m=>m.id===mention.id).work.answer, new RegExp(stamp));
assert.equal(groupDone.messages[0].work, null);
const roomNoticesPath="/workbench/room-notices";
const groupNotices=(await api(b,"/inbox")).filter(n=>n.details?.room_id===group.id);
const workNotice=groupNotices.find(n=>n.details?.message_id===mention.id);
const groupContext=await api(b,roomNoticesPath);
assert.equal(groupContext[workNotice.id].source,"三人群聊");
assert.equal(groupContext[workNotice.id].preview,mentioned.content);
assert.ok(groupContext[workNotice.id].actor);
assert.equal((await api(a,roomNoticesPath))[workNotice.id],undefined);
assert.equal((await api(outsider,roomNoticesPath))[workNotice.id],undefined);
assert.equal((await api(outsider,roomNoticesPath,undefined,{ws:privateScope.id}))[workNotice.id],undefined);
await api(c,roomNoticesPath,undefined,{ws:privateScope.id,denied:[403,404]});
assert.equal((await api(b,rooms+"/"+group.id+"/read",{message_ids:[mention.id]})).count,1);
const afterExactRead=(await api(b,"/inbox")).filter(n=>n.details?.room_id===group.id);
assert.ok(afterExactRead.find(n=>n.id===workNotice.id)?.read);
assert.ok(afterExactRead.some(n=>n.id!==workNotice.id&&!n.read));
const cGroupNotice=(await api(c,"/inbox")).find(n=>n.details?.message_id===mention.id);
assert.ok((await api(c,roomNoticesPath))[cGroupNotice.id]);
console.log("PASS 通知摘要仅向当前参与者解析，单条消息阅读不会标记更早会话历史");
const conversation = await api(a, "/workbench/conversations", {
  title: "验收",
});
async function ask(prompt) {
  const req = {
    prompt,
    conversationId: conversation.id,
    requestId: randomUUID(),
  };
  await api(a, "/workbench/messages", req);
  const result = await waitResult(
    () => api(a, "/workbench/messages/" + req.requestId),
    (r) => r.status !== "running",
  );
  assert.equal((await api(a, "/workbench/messages", req)).id, result.id);
  return result;
}
await api(
  a,
  "/workbench/messages",
  {
    requestId: randomUUID(),
    conversationId: conversation.id,
    prompt: "x",
    modelId: "override",
  },
  { denied: [422] },
);
const failed = await ask("【模拟失败】汇总任务");
assert.equal(failed.status, "failed");
assert.ok(!(await files(a)).some((f) => f.id === failed.id));
const okWork = await ask("汇总任务");
assert.equal(okWork.status, "completed");
assert.ok((await files(a)).some((f) => f.id === okWork.id));
assert.match(
  await api(a, "/workbench/artifacts/" + okWork.id),
  /可共享的验收任务/,
);
await api(b, "/workbench/artifacts/" + okWork.id, undefined, { denied: [404] });
assert.ok(!(await files(b)).some((f) => f.id === okWork.id));
console.log(
  "PASS Mock Work 成败、重发幂等、群内提及、权限过滤、临时侧聊清空与持久产物",
);

const samples = [];
for (let i = 0; i < 2; i++) {
  const sample = await call(a, "/api/workspaces", {
    name: "演示",
    slug: "demo-" + stamp + "-" + i,
    demo: true,
  });
  const query = (path, body, options) =>
    call(a, "/api" + path, body, { ws: sample.id, ...options });
  const seedIssues=(await query("/issues")).issues;
  assert.deepEqual(seedIssues.map(issue=>issue.identifier).sort(),[101,102,103,104,105,106,107,108,109,111].map(n=>"ANDR-"+n));
  assert.equal(seedIssues.find(issue=>issue.title==="实现上传重试去重").identifier,"ANDR-102");
  assert.equal(labSql("SELECT issue_counter FROM workspace WHERE id=:'id'",{id:sample.id}),"111");
  const pinnedTask=seedIssues.find(issue=>issue.identifier==="ANDR-105");
  assert.ok((await query("/pins")).some(pin=>pin.item_type==="issue" && pin.item_id===pinnedTask.id));
  for (const number of [101,111]) {
    const issue=seedIssues.find(row=>row.identifier==="ANDR-"+number);
    assert.ok((await query("/issues/"+issue.id+"/subscribers")).some(row=>row.user_id===a.user.id));
  }
  const sampleNav=await query("/workbench/navigation");
  const sampleRoom=sampleNav.find(i=>i.title==="弱网上传交付协作");
  assert.deepEqual([sampleRoom.unread,sampleRoom.tag],[2,"@"]);
  assert.equal(sampleNav.filter(i=>i.kind==="room")[0].id,sampleRoom.id);
  assert.equal(sampleNav.filter(i=>i.project_id===sampleRoom.project_id).reduce((sum,i)=>sum+i.unread,0),3);
  const seedNotices = (await query("/inbox")).filter(n => !n.read);
  assert.deepEqual(seedNotices.map(n => n.type), ["new_comment", "room_message", "room_message", "room_message"]);
  const [seedComment, seedPrivate, seedMention, seedFollowUp] = seedNotices;
  assert.equal(seedComment.issue_id, seedIssues.find(row => row.identifier === "ANDR-101").id);
  assert.equal(seedComment.body, "已复现；以下是核对清单。");
  assert.match(seedComment.details.comment_id, /^[a-f0-9-]{36}$/);
  const seedContexts = await query("/workbench/room-notices");
  assert.equal(seedContexts[seedPrivate.id].source, "灰度发布私下确认");
  assert.match(seedContexts[seedMention.id].preview, /已确认复现条件，请核对验收清单。/);
  assert.equal(seedContexts[seedFollowUp.id].preview, "修复完成后，我会回归慢速连接和多次重试。");
  const roomDetail = await query("/workbench/rooms/" + sampleRoom.id);
  assert.deepEqual(roomDetail.linked_tasks.map(task => task.id), [seedComment.issue_id]);
  assert.deepEqual(roomDetail.messages.find(msg => msg.id === seedMention.details.message_id).tasks, []);
  const list = (await query("/projects")).projects;
  assert.equal(list.length, 3);
  assert.equal(
    labSql(
      "SELECT count(*) FROM archived_issue WHERE workspace_id=:'id' AND title='已归档的旧排查记录'",
      { id: sample.id },
    ),
    "1",
  );
  assert.ok(
    !(await query("/issues")).issues.some(
      (i) => i.title === "已归档的旧排查记录",
    ),
  );
  const tablePath = "/workbench/task-table/rows";
  const tableBody = {
    query: { scope: { kind: "workspace" }, filters: { include_sub_issues: true },
      sort: { field: "updated_at", direction: "desc" } },
    group: { kind: "none" }, hierarchy: { enabled: false }, page: { limit: 3 },
  };
  const seen = [];
  let cursor = null;
  do {
    const page = await query(tablePath, {
      ...tableBody, page: { ...tableBody.page, cursor },
    });
    if (!cursor) assert.equal(page.total, 11);
    seen.push(...page.rows.map(row => row.issue));
    cursor = page.next_cursor;
    assert.ok(seen.length <= 11, "归档分页必须前进且不可重复");
  } while (cursor);
  assert.equal(seen.length, 11);
  assert.equal(new Set(seen.map(row => row.id)).size, 11);
  const archive = seen.find(row => row.identifier === "ANDR-110");
  assert.ok(archive.metadata.workbench_archived_at);
  assert.deepEqual([archive.status, archive.priority, archive.assignee_id], ["done", "medium", a.user.id]);
  const history = "/workbench/task-history/" + archive.id;
  assert.equal((await query(history)).revision, archive.revision);
  assert.equal((await query("/issues?project_id=" + archive.project_id)).issues.some(row => row.id === archive.id), false);
  assert.equal((await query("/projects/" + archive.project_id + "/start-tasks")).items.some(row => row.issue_id === archive.id), false);
  await query("/issues/" + archive.id, undefined, { denied: [404] });
  await api(a, history, undefined, { denied: [404] });
  await call(outsider, "/api" + history, undefined, { ws: sample.id, denied: [403, 404] });
  const filtered = await query(tablePath, { ...tableBody, query: { ...tableBody.query,
    search: "归档的旧排查", filters: { project_ids: [archive.project_id], statuses: ["done"], priorities: ["medium"] },
  }});
  assert.deepEqual(filtered.rows.map(row => row.issue.id), [archive.id]);
  await query(history, { priority: "high", expected_revision: archive.revision }, { method: "PUT" });
  assert.equal((await query(history)).priority, "high");
  await query(history, { priority: "medium", expected_revision: archive.revision }, { method: "PUT", denied: [409] });
  assert.deepEqual(await query(history + "/comments"), []);
  const payload = { content: "归档验证", request_id: randomUUID() };
  const data = new FormData();
  const bytes = new Uint8Array([0, 130, 255, 10]);
  data.set("comment", JSON.stringify(payload));
  data.append("files", new Blob([bytes]), "归档证据.bin");
  const historyFetch = (suffix, options = {}) => fetch(base + "/api" + history + suffix, {
    ...options, headers: { authorization: "Bearer " + a.token, "x-workspace-id": sample.id },
  });
  const upload = await historyFetch("/comments", { method: "POST", body: data });
  assert.ok(upload.ok, "上传归档附件: " + upload.status);
  const comment = await upload.json();
  assert.deepEqual(await (await historyFetch("/comments", { method: "POST", body: data })).json(), comment);
  const reply = await query(history + "/comments", { request_id: randomUUID(), content: "回复", parent_id: comment.id });
  const timeline = await query(history + "/comments");
  assert.equal(timeline.length, 2);
  assert.equal(timeline.find(row => row.id === reply.id).parent_id, comment.id);
  const file = timeline[0].attachments[0];
  const binary = await historyFetch("/files/" + file.id);
  assert.equal(binary.status, 200);
  assert.deepEqual(new Uint8Array(await binary.arrayBuffer()), bytes);
  const linkPath = history + "/followup";
  const linkURL = "https://example.test/review";
  await query(linkPath, { action: "link", url: "file:///etc/hosts" }, { denied: [422] });
  const { id: linkId } = await query(linkPath, { action: "link", url: linkURL, title: "归档参考" });
  assert.deepEqual(await query(linkPath), { links: [{ id: linkId, url: linkURL, title: "归档参考" }], reminders: [] });
  await api(a, linkPath, { action: "unlink", id: linkId }, { denied: [404] });
  await call(outsider, "/api" + linkPath, undefined, { ws: sample.id, denied: [403, 404] });
  await query(linkPath, { action: "unlink", id: linkId });
  assert.deepEqual((await query(linkPath)).links, []);
  const archivedSide = { kind: "archived-issue", id: archive.id, prompt: "读取任务" };
  const result = await query("/workbench/side-work", archivedSide);
  assert.equal(result.mock, true);
  assert.match(result.answer, /已归档的旧排查记录/);
  await query("/workbench/side-work", { ...archivedSide, kind: "issue" }, { denied: [403, 404] });
  await api(a, "/workbench/side-work", archivedSide, { denied: [403, 404] });
  await call(outsider, "/api/workbench/side-work", archivedSide, { ws: sample.id, denied: [403, 404] });
  assert.deepEqual(await query(history + "/comments"), timeline);
  if (i === 0) console.log("PASS 归档分页、跨空间拒绝、版本冲突、评论回复、附件字节、链接及只读临时会话（Mock）");
  const release = list.find((p) => p.title === "新版发布准备");
  const draft = (
    await query("/projects/" + release.id + "/blueprint/draft", {})
  ).draft;
  assert.equal(draft.graph.nodes.length, 2);
  assert.equal(draft.graph.edges.length, 1);
  const p = list.find((p) => p.title === "移动端弱网上传");
  const start = "/projects/" + p.id + "/start-tasks";
  const candidates = (await query(start)).items;
  const agent = candidates.find((i) => i.assignee_type === "agent");
  assert.ok(agent && !agent.reason);
  const body = { version: 1, items: [agent], request_id: randomUUID() };
  const response = (await query(start, body)).items[0];
  assert.ok(["queued", "failed"].includes(response.status));
  assert.deepEqual((await query(start, body)).items[0], response);
  if (response.status === "queued")
    assert.match(response.task_id, /^[a-f0-9-]{36}$/);
  assert.equal(response.status, "failed", "种子智能体没有绑定运行时");
  const runtime = labSql(
    `INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws','离线验收端','local','codex','offline','private',:'owner') RETURNING id`,
    { ws: sample.id, owner: a.user.id },
  );
  await query(
    "/agents/" + agent.assignee_id,
    { runtime_id: runtime },
    { method: "PUT" },
  );
  const recovered = (await query(start, { ...body, request_id: randomUUID() }))
    .items[0];
  assert.equal(recovered.status, "queued", JSON.stringify(recovered));
  const receipt = (await query("/projects/" + p.id + "/receipts")).find(
    (r) => r.handoff === "queued",
  );
  assert.equal(receipt.execution, "queued");
  assert.equal((await query("/issues/" + agent.issue_id)).status, "todo");
  assert.equal((await query(start, body)).items[0].status, "failed");
  console.log("PASS 派发失败持久化、修复绑定后重试入队、旧请求仍返回原回执");
  console.log("样例智能体交接回执", response.status);
  const table = (field, direction) =>
    query("/issues/table/rows", {
      query: { scope: { kind: "workspace" }, sort: { field, direction } },
      group: { kind: "none" },
      page: { limit: 100 },
    });
  for (const col of [
    "title",
    "status",
    "priority",
    "assignee",
    "project",
    "start_date",
    "due_date",
  ]) {
    const asc = await table(col, "asc"),
      desc = await table(col, "desc");
    assert.equal(asc.total, desc.total);
    assert.ok(asc.total >= 10);
    if (col === "title")
      assert.deepEqual(
        asc.rows.map((r) => r.issue.id),
        desc.rows.map((r) => r.issue.id).reverse(),
      );
  }
  const nextExample=await query("/issues",{title:"验收样例后续编号",status:"todo",suppress_run:true});
  assert.equal(nextExample.identifier,"ANDR-112");
  assert.equal((await query("/issues/"+nextExample.id)).identifier,nextExample.identifier);
  await call(a,"/api/issues/"+nextExample.id,undefined,{ws:sample.id,method:"DELETE"});
  samples.push({ ws: sample.id, project: p.id });
}
assert.notEqual(samples[0].ws, samples[1].ws);
await call(a, "/api/projects/" + samples[0].project, undefined, {
  ws: samples[1].ws,
  denied: [404, 403],
});
console.log("PASS 两份独立种子、发布前节点、交接重放及七列表格升降序");

const view = "/workbench/pins";
const pin = await api(a, view, { messageId: okWork.id });
assert.equal((await api(a, view + "/" + pin.id + "/versions"))[0].revision, 1);
await api(a, view + "/" + pin.id + "/refresh?force=1", {});
const versions = await waitResult(
  () => api(a, view + "/" + pin.id + "/versions"),
  (r) => r.length === 2,
);
assert.equal(versions[0].revision, 2);
assert.equal((await api(b, view + "/" + pin.id + "/versions")).length, 0);
await api(a, view + "/" + pin.id, undefined, { method: "DELETE" });
assert.equal((await api(a, view + "/" + pin.id + "/versions")).length, 0);
assert.equal(
  (await api(a, "/workbench/messages/" + okWork.id)).status,
  "completed",
);
const card = await ask("请告诉我在哪邀请成员？");
assert.equal(card.result.action, "invite");
const createTask = await ask("请创建任务");
const confirm = "/workbench/messages/" + createTask.id + "/task";
await api(b, confirm, { title: "无权限" }, { denied: [404] });
const [t1, t2] = await Promise.all([
  api(a, confirm, { title: "Work 确认任务" }),
  api(a, confirm, { title: "Work 确认任务" }),
]);
assert.equal(t1.id, t2.id);
assert.equal(
  (await api(a, "/workbench/issue-source/" + t1.id)).source.kind,
  "work",
);
assert.deepEqual(
  (await api(b, "/workbench/issue-source/" + t1.id)).source,
  null,
);
const prefs = "/workbench/preferences";
const original = await api(a, prefs);
const savedPrefs = await api(
  a,
  prefs,
  { ...original, theme: "dark", chat_size: 18, instructions: stamp },
  { method: "PUT" },
);
assert.equal(savedPrefs.version, original.version + 1);
assert.equal((await api(a, prefs)).chat_size, 18);
assert.notEqual((await api(b, prefs)).instructions, stamp);
await api(a, prefs, original, { method: "PUT", denied: [409] });
await api(
  a,
  prefs,
  { ...savedPrefs, chat_size: 90 },
  { method: "PUT", denied: [422] },
);
console.log(
  "PASS 知识入口、确认任务与私有来源、视图版本与取消固定、设置版本和隔离",
);

const sample = samples[0],
  suggest = (body, options) =>
    call(a, "/api/workbench/suggestions", body, { ws: sample.ws, ...options });
assert.deepEqual(await suggest({ action: "pending" }), {});
const offer = await suggest({ action: "check" });
assert.equal(offer.tone, "risk");
assert.equal(offer.title, "移动端弱网上传可能需要您关注");
assert.match(offer.summary, /发现 1 项阻塞或逾期事项/);
assert.equal(offer.evidence.length, 2);
assert.equal(offer.fresh, true);
assert.deepEqual(await suggest({ action: "pending" }), { ...offer, fresh: false });
assert.deepEqual(await suggest({ action: "check" }), { ...offer, fresh: false });
await suggest({ action: "snooze", id: offer.id });
assert.deepEqual(await suggest({ action: "pending" }), {});
labSql(
  "UPDATE work_project_insight SET shown_at=now()-interval '4 minutes' WHERE workspace_id=:'ws'",
  { ws: sample.ws },
);
assert.deepEqual(await suggest({ action: "check" }), {});
await suggest({ action: "open", id: offer.id }, { denied: [409] });
labSql(
  "UPDATE work_project_insight SET quiet_until=now()-interval '1 minute' WHERE workspace_id=:'ws'",
  { ws: sample.ws },
);
const nextOffer = await suggest({ action: "check" });
assert.notEqual(nextOffer.id, offer.id);
const opened = await suggest({ action: "open", id: nextOffer.id });
assert.ok(opened.conversationId && opened.requestId);
assert.equal(opened.prompt, nextOffer.query);
assert.deepEqual(await suggest({ action: "open", id: nextOffer.id }), opened);
await suggest({ action: "complete", id: nextOffer.id }, { denied: [409] });
await call(a, "/api/workbench/messages", opened, { ws: sample.ws });
await suggest({ action: "complete", id: nextOffer.id });
assert.deepEqual(await suggest({ action: "pending" }), {});
assert.deepEqual(await suggest({ action: "check" }), {});
const freshWorkspace = samples[1].ws;
const secondSuggest = (body, options) => call(a, "/api/workbench/suggestions", body, { ws: freshWorkspace, ...options });
const sampleIssues = (await call(a, "/api/issues", undefined, { ws: freshWorkspace })).issues;
const seedRisk = sampleIssues.find(i => i.identifier === "ANDR-105");
const expiredTask = sampleIssues.find(i => i.identifier === "ANDR-106");
await call(a, "/api/issues/" + expiredTask.id, { due_date: "2020-01-01" }, { ws: freshWorkspace, method: "PUT" });
const oldRisk = await secondSuggest({ action: "check" });
assert.equal(oldRisk.tone, "risk");
assert.match(oldRisk.summary, /发现 2 项阻塞或逾期事项/);
await call(a, "/api/issues/" + seedRisk.id, { status: "done" }, { ws: freshWorkspace, method: "PUT" });
await secondSuggest({ action: "open", id: oldRisk.id }, { denied: [409] });
assert.deepEqual(await secondSuggest({ action: "pending" }), {});
console.log("PASS 项目风险汇总、待处理恢复、自动展示间隔、延后、候选失效和重复打开");

const follow = "/workbench/issues/" + t1.id + "/followup";
await api(a, follow, { action: "link", url: "incomplete" }, { denied: [422] });
const ref = await api(a, follow, {
  action: "link",
  url: "https://example.com/acceptance",
  title: "交付证据",
});
assert.equal((await api(a,follow,{action:"link",url:"https://example.com/acceptance"})).id,ref.id);
const [sharedReference] = (await api(b, follow)).links;
assert.equal(sharedReference.id,ref.id);
assert.equal(sharedReference.title,"交付证据");
await api(a, follow, { action: "unlink", id: ref.id });
assert.equal((await api(a, follow)).links.length, 0);
const alarm = {
  action: "schedule",
  id: randomUUID(),
  at: new Date(Date.now() + 45000).toISOString(),
  instruction: "复查交付",
};
await api(
  a,
  follow,
  { ...alarm, at: "2022-01-01T12:00:00Z" },
  { denied: [422] },
);
await api(a, follow, alarm);
await api(a, follow, alarm);
assert.equal((await api(a, follow)).reminders.length, 1);
assert.equal((await api(b, follow)).reminders.length, 0);
await api(a, follow, { action: "pause", id: alarm.id });
assert.equal((await api(a, follow)).reminders[0].status, "paused");
await api(a, follow, { action: "resume", id: alarm.id });
labSql(
  "UPDATE issue_member_reminder SET scheduled_at=now()-interval '1 second' WHERE id=:'id'",
  { id: alarm.id },
);
await waitResult(
  () => api(a, follow),
  (f) => f.reminders[0].status === "delivered",
);
assert.equal(
  (await api(a, "/inbox")).filter((n) => n.details?.reminder_id === alarm.id)
    .length,
  1,
);
await api(a, follow, { action: "delete", id: alarm.id });
const posted = await api(a, "/issues/" + t1.id + "/comments", {
  content: "第一版",
});
await api(
  b,
  "/comments/" + posted.id,
  { content: "无权修改" },
  { method: "PUT", denied: [403, 404] },
);
await api(
  a,
  "/comments/" + posted.id,
  { content: "修订后的评论" },
  { method: "PUT" },
);
const reply = await api(b, "/issues/" + t1.id + "/comments", {
  content: "收到",
  parent_id: posted.id,
});
await api(b, "/comments/" + posted.id + "/reactions", { emoji: "👍" });
assert.ok(reply.id);
console.log(
  "PASS 关联链接校验及移除、私有定时提醒暂停恢复和真实站内送达、跨身份评论权限",
);
await api(a, "/comments/" + posted.id + "/keep-replies", undefined, {
  method: "DELETE",
});
assert.equal(
  (await api(b, "/issues/" + t1.id + "/comments")).some(
    (m) => m.id === reply.id && m.content === "收到",
  ),
  true,
);
console.log("PASS 删除父评论保留其他成员的回复");

const currentGroup = await api(a, rooms + "/" + group.id);
const revised = {
  title: currentGroup.title,
  members: [b.user.id],
  revision: currentGroup.revision,
  project_id: "",
};
await api(b, rooms + "/" + group.id, revised, {
  method: "PUT",
  denied: [404, 403],
});
const removalAck = await api(a, rooms + "/" + group.id, revised, { method: "PUT" });
assert.deepEqual(removalAck,{id:group.id,revision:currentGroup.revision+1,title:currentGroup.title,project_id:null});
await api(a, rooms + "/" + group.id, revised, { method: "PUT", denied: [409] });
await api(c, rooms + "/" + group.id, undefined, { denied: [404] });
assert.ok(
  !(await api(c, rooms + "?q=" + encodeURIComponent(stamp))).some(
    (r) => r.id === group.id,
  ),
);
await api(c,"/workbench/room-files/"+groupFile,undefined,{denied:[404]});
assert.ok(!(await api(c,"/workbench/files")).some(f=>f.id===groupFile));
assert.equal((await api(c,roomNoticesPath))[cGroupNotice.id],undefined);
assert.ok(!(await api(c,"/inbox")).some(n=>n.id===cGroupNotice.id));
console.log("PASS 群成员移除立即撤销历史与搜索权限，过期编辑拒绝");

const seeded = (path, body, options) =>
  call(a, "/api" + path, body, { ws: sample.ws, ...options });
const release = (await seeded("/projects")).projects.find(
  (p) => p.title === "新版发布准备",
);
const blueprint = "/projects/" + release.id + "/blueprint";
const initial = (await seeded(blueprint + "/draft", {})).draft;
const beforeCount = (await seeded("/issues")).total;
const planPath = "/projects/" + release.id + "/planning-requests";
const opts = {
  purpose: "blueprint",
  agent_id: "work",
  scope: "add",
  expected_revision: initial.revision,
  request_id: randomUUID(),
  instructions: "补充回归证据",
  materials: "验收清单",
};
const input = await seeded(planPath, { ...opts, preview: true });
const planned = await seeded(planPath, {
  ...opts,
  input_hash: input.input_hash,
});
const completed = await waitResult(
  async () =>
    (await seeded(planPath)).requests.find((r) => r.id === planned.id),
  (r) => r?.status === "succeeded" || r?.status === "failed",
);
assert.equal(completed.status, "succeeded", completed.error);
const changes = completed.result.changes.map((c) => c.id);
const adopt = {
  request_id: planned.id,
  selected: changes,
  expected_revision: initial.revision,
};
await seeded(blueprint + "/draft/apply-suggestion", {
  ...adopt,
  preview: true,
});
await seeded(blueprint + "/draft/apply-suggestion", adopt);
assert.equal((await seeded("/issues")).total, beforeCount);
const modified = (await seeded(blueprint + "/draft", {})).draft;
assert.ok(modified.graph.nodes.length > initial.graph.nodes.length);
await seeded(blueprint + "/publish", {
  request_id: randomUUID(),
  expected_revision: modified.revision,
  base_version: modified.base_version,
});
assert.equal((await seeded("/issues")).total, beforeCount + 2);
const twins = (await seeded("/workbench/files")).filter(
  (f) => f.filename === "弱网上传验收清单.md",
);
assert.deepEqual(twins.map((f) => f.kind).sort(), ["issue", "room"]);
for (const f of twins) {
  const data = await seeded(
    f.kind === "room"
      ? "/workbench/room-files/" + f.id
      : "/attachments/" + f.id + "/download",
  );
  assert.match(data, /同一请求标识重试/);
}
const seedFile=twins.find(f=>f.kind==="issue");
assert.equal(seedFile.downloadable,true);
assert.ok(seedFile.message_id);
const fileComment=await seeded("/issues/"+seedFile.source_id+"/comments",{content:"历史附件",suppress_run:true});
const metadataId=labSql(`INSERT INTO attachment(workspace_id,issue_id,comment_id,uploader_type,uploader_id,filename,url,content_type,size_bytes)
  VALUES(:'workspace',:'issue',:'comment','member',:'user','历史目录.csv','','text/csv',0) RETURNING id`,
  {workspace:sample.ws,issue:seedFile.source_id,comment:fileComment.id,user:a.user.id});
const metadataRow=(await seeded("/workbench/files")).find(f=>f.id===metadataId);
assert.equal(metadataRow.message_id,fileComment.id);assert.equal(metadataRow.downloadable,false);
await seeded("/attachments/"+metadataId+"/download",undefined,{denied:[404]});
await seeded("/comments/"+fileComment.id+"/keep-replies",undefined,{method:"DELETE"});
assert.ok(!(await seeded("/workbench/files")).some(f=>f.id===metadataId));
console.log("PASS 文件聚合返回来源消息、可下载零字节，旧元数据无下载，删除评论后移出聚合");
console.log(
  "PASS Mock 规划建议、预览采纳只写草案、确认发布写任务、同名文件原字节和来源",
);
const [squad] = await seeded("/squads");
const homeSquadRequest={kind:"group",title:"首页小队协作",members:[],squad_ids:[squad.id],request_id:randomUUID(),content:"@"+squad.name+" 核对验收条件"};
const homeSquad=await seeded(rooms,homeSquadRequest);
assert.equal((await seeded(rooms,homeSquadRequest)).id,homeSquad.id);
await seeded(rooms,{...homeSquadRequest,content:"不同内容"},{denied:[409]});
const homeSquadState=await waitResult(()=>seeded(rooms+"/"+homeSquad.id),r=>r.messages[0]?.agent?.status==="queued");
assert.equal(homeSquadState.messages.length,1);
assert.equal(labSql("SELECT agent_id FROM room_agent_turn WHERE message_id=:'id'",{id:homeSquadState.messages[0].id}),squad.leader_id);
assert.equal(homeSquadState.messages[0].work,null);
await seeded(rooms,{...homeSquadRequest,request_id:randomUUID(),content:"没有小队提及"},{denied:[409]});
await seeded(rooms,{...homeSquadRequest,request_id:randomUUID(),kind:"direct"},{denied:[422]});
await call(outsider,"/api"+rooms,homeSquadRequest,{ws:sample.ws,denied:[403,404]});
const leader=(await seeded("/agents")).find(agent=>agent.id===squad.leader_id);
const homeAgentRequest={kind:"group",title:"首页智能体协作",members:[],agent_ids:[leader.id],first_agent_id:leader.id,request_id:randomUUID(),content:"@"+leader.name+" 核对验收条件"};
const homeAgent=await seeded(rooms,homeAgentRequest);
assert.equal((await seeded(rooms,homeAgentRequest)).id,homeAgent.id);
const homeAgentState=await waitResult(()=>seeded(rooms+"/"+homeAgent.id),r=>r.messages[0]?.agent?.status==="queued");
assert.equal(homeAgentState.members.length,1);
assert.equal(homeAgentState.messages.length,1);
console.log("PASS 首页小队、仅智能体群聊首次消息原生调度、重试幂等、名称校验和空间权限");
const squadOpen = "/workbench/squad-room/" + squad.id;
const [squadRoom, duplicateRoom] = await Promise.all([
  seeded(squadOpen, {}),
  seeded(squadOpen, {}),
]);
assert.equal(squadRoom.id, duplicateRoom.id);
const groupRoute = rooms + "/" + squadRoom.id;
assert.equal((await seeded(groupRoute)).members.length, 3);
const squadRequest = {
  request_id: randomUUID(),
  content: `@${leader.name} 请队长检查弱网场景验收条件`,
  agent_id:leader.id,
};
const squadPost = await seeded(groupRoute + "/messages", squadRequest);
assert.equal(
  (await seeded(groupRoute + "/messages", squadRequest)).id,
  squadPost.id,
);
const squadQueued = await waitResult(
  () => seeded(groupRoute),
  (r) => ["queued", "failed"].includes(r.messages[0].agent?.status),
);
assert.equal(
  squadQueued.messages[0].agent.status,
  "queued",
  JSON.stringify(squadQueued.messages[0].agent),
);
assert.equal(squadQueued.messages.length, 1);
assert.equal(squadQueued.messages[0].work, null);
assert.equal(
  labSql(
    "SELECT count(*) FROM room_agent_turn WHERE message_id=:'id' AND task_id IS NOT NULL",
    { id: squadPost.id },
  ),
  "1",
);
await call(outsider, "/api" + groupRoute, undefined, {
  ws: sample.ws,
  denied: [403, 404],
});
console.log(
  "PASS 混合小队会话复用、成员归属、预配队长真实入队、重复消息唯一执行请求",
);
const workDraft = {
  request_id: randomUUID(),
  agent_id: "work",
  prompt: "核实工单中断网重试条件",
  timezone: "Asia/Shanghai",
};
const issueCount = (await api(a, "/issues")).total;
const workDraftRequest = await api(a, "/task-drafts", workDraft);
assert.equal((await api(a, "/task-drafts", workDraft)).id, workDraftRequest.id);
await api(
  a,
  "/task-drafts",
  { ...workDraft, prompt: "不同要求" },
  { denied: [409] },
);
const readyDraft = await waitResult(
  () => api(a, "/task-drafts/" + workDraftRequest.id),
  (r) => r.status === "succeeded" || r.status === "failed",
);
assert.equal(readyDraft.status, "succeeded", JSON.stringify(readyDraft));
assert.equal(readyDraft.draft.title, workDraft.prompt);
await api(b, "/task-drafts/" + workDraftRequest.id, undefined, {
  denied: [404],
});
assert.equal((await api(a, "/issues")).total, issueCount);
const workAgent = (await api(a, "/agents")).find(
  (x) => x.system_key === "mobilework",
);
assert.ok(workAgent?.id);
await api(
  a,
  "/agents/" + workAgent.id,
  { name: "覆盖预配" },
  { method: "PUT", denied: [403] },
);
async function executeWork(title, expected) {
  const job = await api(a, "/issues", {
    title,
    description: "保留三条验收步骤",
    status: "todo",
    assignee_type: "agent",
    assignee_id: workAgent.id,
  });
  const result = await waitResult(
    async () =>
      labSql(
        "SELECT status FROM agent_task_queue WHERE issue_id=:'id' ORDER BY created_at DESC LIMIT 1",
        { id: job.id },
      ),
    (s) => s === "completed" || s === "failed",
  );
  assert.equal(result, expected);
  const comments = await api(b, "/issues/" + job.id + "/comments");
  assert.equal(
    comments.filter((c) => c.author_id === workAgent.id).length,
    expected === "completed" ? 1 : 0,
  );
  assert.equal(
    labSql(
      "SELECT count(*) FROM agent_task_queue WHERE issue_id=:'id' AND started_at IS NOT NULL AND completed_at>=started_at",
      { id: job.id },
    ),
    "1",
  );
  return job;
}
const runIssue = await executeWork("确认两次上传产生单份结果", "completed");
await executeWork("【模拟失败】缺失材料", "failed");
console.log(
  "PASS 内置 Work 草拟、确认前不建任务、私有草案，以及预配智能体真实排队和开始结束回执（模型 Mock）",
);

// Retrying the same HTTP operation, even after it finishes, returns its original queue ID.
const manualIssue=await api(a,"/issues",{title:"独立手动执行",status:"todo",assignee_type:"agent",assignee_id:workAgent.id,suppress_run:true});
const manualPath=id=>"/workbench/issues/"+id+"/followup";
const runKey={action:"run",id:randomUUID()};
const [firstRun,replayedRun]=await Promise.all([api(a,manualPath(manualIssue.id),runKey),api(a,manualPath(manualIssue.id),runKey)]);
assert.equal(firstRun.status,"queued",JSON.stringify(firstRun));
assert.deepEqual(replayedRun,firstRun);
await waitResult(()=>labSql("SELECT status FROM agent_task_queue WHERE id=:'id'",{id:firstRun.task_id}),s=>s==="completed");
assert.deepEqual(await api(a,manualPath(manualIssue.id),runKey),firstRun);
assert.equal(labSql("SELECT count(*) FROM agent_task_queue WHERE issue_id=:'id'",{id:manualIssue.id}),"1");
await api(a,manualPath(runIssue.id),runKey,{denied:[409]});
await api(outsider,manualPath(manualIssue.id),runKey,{ws:sample.ws,denied:[403,404]});
await api(a,manualPath(manualIssue.id),runKey,{ws:sample.ws,denied:[403,404]});
const retryKey={action:"run",id:randomUUID(),source_task_id:firstRun.task_id};
const retryReceipt=await api(a,manualPath(manualIssue.id),retryKey);
assert.equal(retryReceipt.status,"queued");
assert.notEqual(retryReceipt.task_id,firstRun.task_id);
assert.deepEqual(await api(a,manualPath(manualIssue.id),retryKey),retryReceipt);
await api(a,manualPath(runIssue.id),{...retryKey,id:randomUUID()},{denied:[404]});
const humanIssue=await api(a,"/issues",{title:"人工执行拒绝",assignee_type:"member",assignee_id:a.user.id,suppress_run:true});
const invalidRun={action:"run",id:randomUUID()};
const failureReceipt=await api(a,manualPath(humanIssue.id),invalidRun);
assert.equal(failureReceipt.status,"failed");
assert.equal(failureReceipt.task_id,undefined);
assert.deepEqual(await api(a,manualPath(humanIssue.id),invalidRun),failureReceipt);
const failedHistory = (await api(a,manualPath(humanIssue.id))).requests;
assert.equal(failedHistory.length,1);
assert.equal(failedHistory[0].id,invalidRun.id);
assert.equal(failedHistory[0].reason,failureReceipt.reason);
assert.ok(Date.parse(failedHistory[0].created_at));
assert.equal((await api(b,manualPath(humanIssue.id))).requests.length,0);
const queuedHistory = (await api(a,manualPath(manualIssue.id))).requests;
assert.equal(queuedHistory.find(r=>r.id===firstRun.id).task_id,firstRun.task_id);
console.log("PASS 执行请求按本人和任务回读，重放后仅存同一失败回执，成功回执关联原队列 ID");
await waitResult(()=>labSql("SELECT status FROM agent_task_queue WHERE id=:'id'",{id:retryReceipt.task_id}),s=>s==="completed");
const ordinary={content:"[Work](mention://agent/"+workAgent.id+") 核对原文",request_id:randomUUID(),suppress_run:true};
const written=await api(a,"/issues/"+manualIssue.id+"/comments",ordinary);
assert.ok(written.id);
const changed=await api(a,"/comments/"+written.id,{content:ordinary.content+"（已校对）",content_base:ordinary.content,expected_revision:written.revision,suppress_run:true},{method:"PUT"});
assert.equal(changed.id,written.id);
assert.equal(labSql("SELECT count(*) FROM agent_task_queue WHERE issue_id=:'id'",{id:manualIssue.id}),"2");
console.log("PASS 评论与编辑保留智能体提及和原文，不产生新的执行请求");
console.log("PASS 手动执行的并发请求、结束后重放、历史重试、跨任务冲突、无权访问与无执行端回执");

const roomBefore = await api(a, rooms + "/" + room.id);
const projectAck = await api(
  a,
  rooms + "/" + room.id,
  {
    revision: roomBefore.revision,
    title: "灰度验收",
    new_project: "群聊项目 " + stamp,
  },
  { method: "PUT" },
);
const roomAfter = await api(a, rooms + "/" + room.id);
assert.deepEqual(projectAck,{id:room.id,title:roomAfter.title,revision:roomBefore.revision+1,project_id:roomAfter.project_id});
assert.equal(
  (await api(a, "/projects/" + roomAfter.project_id)).title,
  "群聊项目 " + stamp,
);
const instruction =
  "@Work 创建任务\n核对私聊验收安排";
const results = await Promise.all(
  [a, b].map((actor) =>
    api(actor, rooms + "/" + room.id + "/messages", {
      request_id: randomUUID(),
      content: instruction,
    }),
  ),
);
const after = await api(a, rooms + "/" + room.id);
const cards = after.messages.filter((m) => results.some((r) => r.id === m.id));
assert.equal(cards.length, 2);
assert.ok(cards.every(c=>c.tasks.length===0));
assert.equal(labSql(`SELECT count(*) FROM issue WHERE workspace_id=:'ws' AND title='核对私聊验收安排'`,{ws}),"0");
console.log("PASS 双身份并发发送旧式 @Work 请求不再绕过确认直接创建任务");

const proposalMessage = await api(a, rooms + "/" + room.id + "/messages", {
  request_id: randomUUID(),
  content: "@Work 请分析当前会话记录，提炼可执行事项，创建任务并关联到本会话。\n\n核对私聊验收安排",
});
const proposalCard = await waitResult(
  async () => (await api(a, rooms + "/" + room.id)).messages.find(m => m.id === proposalMessage.id),
  message => ["completed", "failed"].includes(message?.work?.status),
);
assert.equal(proposalCard.work.status, "completed");
assert.deepEqual(proposalCard.tasks, [], "conversation analysis must not publish a shared issue before confirmation");
const prefix = "room-task-proposal:";
assert.ok(proposalCard.work.answer.startsWith(prefix));
const draftIssue = JSON.parse(proposalCard.work.answer.slice(prefix.length));
assert.ok(draftIssue.title && draftIssue.description);
const confirmProposal = "/workbench/room-messages/" + proposalMessage.id + "/task";
const confirmAs = (actor, options) => api(actor, confirmProposal, {...draftIssue, request_id:randomUUID()}, options);
await confirmAs(c, {denied:[403,404]});
const [confirmed, concurrentConfirmation] = await Promise.all([confirmAs(a), confirmAs(b)]);
assert.equal(confirmed.id, concurrentConfirmation.id);
assert.equal((await api(c, "/issues/" + confirmed.id)).project_id, roomAfter.project_id);
assert.deepEqual((await api(a, rooms + "/" + room.id)).messages.find(m => m.id === proposalMessage.id).tasks, [confirmed.id]);
assert.deepEqual(await api(c, "/workbench/issue-source/" + confirmed.id), {source:null});
console.log("PASS Work 会话分析先给草稿，显式确认后再建任务，并发确认去重且不暴露私聊来源");
const labRuntime = labSql(
  `INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
 VALUES(:'ws','队长验收执行端','local','codex','offline','private',:'owner') RETURNING id`,
  { ws, owner: a.user.id },
);
const runtimeOutsider=await call(null,"/auth/password/register",{username:"mwrt"+stamp,password});
const readinessPath="/workbench/model-readiness";
const ownerReadiness = await api(a, readinessPath);
assert.equal(ownerReadiness.runtimeStatus, "ready");
assert.equal(ownerReadiness.modelReady, true);
assert.equal(ownerReadiness.platformReady, true);
assert.deepEqual(ownerReadiness.platformNode, {
  agentId: labSql("SELECT id FROM workspace_work WHERE workspace_id = :'ws'", {ws}),
  maxConcurrentTasks: 6,
});
assert.deepEqual(await api(b, readinessPath), ownerReadiness);
await api(runtimeOutsider,readinessPath,undefined,{denied:[403,404]});
console.log("PASS 内置 Work 就绪状态按工作区鉴权，两名成员读回显式配置的适配器状态");
const loadPath="/workbench/runtime-load";
assert.deepEqual((await api(a,loadPath))[labRuntime],{running:0,assigned:0});
assert.equal((await api(b,loadPath))[labRuntime],undefined);
await api(b,"/runtimes/"+labRuntime+"/usage",undefined,{denied:[403,404]});
await api(b,"/runtimes/"+labRuntime,{max_concurrent_tasks:2},{method:"PATCH",denied:[403,404]});
await api(runtimeOutsider,loadPath,undefined,{denied:[403,404]});
const profilePath="/workspaces/"+ws+"/runtime-profiles";
const profileBody={display_name:"协议回放"+stamp,runtime_type:"codex",command_name:"mw-replay-cli",enabled:false};
await api(b,profilePath,profileBody,{denied:[403,404]});
await api(a,profilePath,{...profileBody,command_name:"one two"},{denied:[400]});
const profile=await api(a,profilePath,profileBody);
assert.equal(profile.enabled,false);
assert.equal((await api(b,profilePath+"/"+profile.id)).id,profile.id);
await api(a,profilePath,profileBody,{denied:[409]});
await api(runtimeOutsider,profilePath+"/"+profile.id,undefined,{denied:[403,404]});
await api(a,profilePath+"/"+profile.id,{description:"修改后的描述"},{method:"PATCH"});
assert.equal((await api(b,profilePath+"/"+profile.id)).description,"修改后的描述");
await api(a,profilePath+"/"+profile.id,undefined,{method:"DELETE"});
await api(a,profilePath+"/"+profile.id,undefined,{denied:[404]});
console.log("PASS 运行时负载与用量按身份隔离，普通成员禁止编辑设备、管理配置，配置创建编辑删除及跨团队隔离");
const ownAgent = await api(a, "/agents", {
  name: "弱网验收助手",
  instructions: "核对条件",
  description: "交付清单",
  runtime_id: labRuntime,
  permission_mode: "public_to",
  invocation_targets: [{ target_type: "member", target_id: b.user.id }],
});
// Controlled in-flight rows exercise the load calculation without starting an external executor.
const probeArgs={agent:ownAgent.id,runtime:labRuntime,run:randomUUID(),sent:randomUUID(),done:randomUUID()};
labSql(`INSERT INTO agent_task_queue(id,agent_id,runtime_id,status,dispatched_at,started_at)
  VALUES(:'run',:'agent',:'runtime','running',now(),now()),(:'sent',:'agent',:'runtime','dispatched',now(),NULL),
        (:'done',:'agent',:'runtime','completed',now(),now())`,probeArgs);
try {
  assert.deepEqual((await api(a,loadPath))[labRuntime],{running:1,assigned:1});
  assert.equal((await api(b,loadPath))[labRuntime],undefined);
  await api(a,"/runtimes/"+labRuntime,{visibility:"public"},{method:"PATCH"});
  assert.deepEqual((await api(b,loadPath))[labRuntime],{running:1,assigned:1});
  labSql("UPDATE agent_task_queue SET status='completed', completed_at=now() WHERE id IN (:'run',:'sent')",probeArgs);
  assert.deepEqual((await api(b,loadPath))[labRuntime],{running:0,assigned:0});
} finally {
  labSql("DELETE FROM agent_task_queue WHERE id IN (:'run',:'sent',:'done')",probeArgs);
  await api(a,"/runtimes/"+labRuntime,{visibility:"private"},{method:"PATCH"});
}
console.log("PASS 受控队列中已分配和实际运行分别计数，终态退出计数，共享前后权限随设备变化");
const mentionRoom=await api(a,rooms,{title:"提及权限 "+stamp,kind:"group",members:[b.user.id,c.user.id]});
const mentionsURL=rooms+"/"+mentionRoom.id+"/mentions", turnsURL=rooms+"/"+mentionRoom.id+"/messages";
assert.ok((await api(b,mentionsURL)).some(agent=>agent.id===ownAgent.id));
assert.ok(!(await api(c,mentionsURL)).some(agent=>agent.id===ownAgent.id));
const membershipPath=rooms+"/"+mentionRoom.id;
const originalRoom=await api(a,membershipPath);
const preset=(await api(a,mentionsURL)).find(agent=>agent.builtin);
assert.ok(preset);
const memberChange=(user,revision,add_agents,remove_agents,denied)=>
  api(user,membershipPath,{revision,title:originalRoom.title,add_agents,remove_agents},{method:"PUT",...(denied?{denied}:{})});
await memberChange(b,originalRoom.revision,[preset.id],[],[404]);
await memberChange(a,originalRoom.revision,[preset.id,randomUUID()],[],[404]);
assert.equal((await api(a,mentionsURL)).find(agent=>agent.id===preset.id).joined,false);
await memberChange(a,originalRoom.revision,[preset.id,preset.id],[]);
await memberChange(a,originalRoom.revision,[],[preset.id],[409]);
const workOptionsForB=(await api(b,mentionsURL)).filter(agent=>agent.id===preset.id);
assert.equal(workOptionsForB.find(agent=>agent.host_id===a.user.id)?.joined,true);
assert.equal(workOptionsForB.find(agent=>agent.host_id===b.user.id)?.joined,false);
assert.deepEqual((await api(b,membershipPath)).work_hosts.map(host=>host.user_id),[a.user.id]);
assert.equal((await api(b,membershipPath)).messages.length,originalRoom.messages.length);
const enrolled=await api(a,membershipPath);
await memberChange(a,enrolled.revision,[],[preset.id]);
assert.equal((await api(a,mentionsURL)).find(agent=>agent.id===preset.id).joined,false);
const privateAgent=await api(a,"/agents",{name:"群中私有智能体"+stamp,runtime_id:labRuntime,instructions:"核对材料",description:"仅创建人使用",permission_mode:"private"});
const currentMembership=await api(a,membershipPath);
await memberChange(a,currentMembership.revision,[privateAgent.id],[]);
assert.ok((await api(a,mentionsURL)).some(agent=>agent.id===privateAgent.id&&agent.joined));
assert.ok(!(await api(b,mentionsURL)).some(agent=>agent.id===privateAgent.id));
await api(b,turnsURL,{content:"@"+privateAgent.name+" 查看",agent_id:privateAgent.id,request_id:randomUUID()},{denied:[404]});
console.log("PASS 群聊真人与智能体独立成员、内置 Work 加入和移除、重复与过期版本、无效对象整笔回滚，私有智能体入群不扩大调用权");
const pickedAgent={agent_id:ownAgent.id,content:"@"+ownAgent.name+" 核对",request_id:randomUUID()};
await api(c,turnsURL,pickedAgent,{denied:[404]});
await api(b,turnsURL,{...pickedAgent,content:"@"+ownAgent.name+"延伸"},{denied:[409]});
const similar=await api(b,turnsURL,{request_id:randomUUID(),content:"前缀@"+ownAgent.name+" 与 @"+ownAgent.name+"延伸"});
const chosen=await api(b,turnsURL,pickedAgent);
const received=(await api(b,rooms+"/"+mentionRoom.id)).messages;
assert.equal(received.find(m=>m.id===similar.id).agent,null);
assert.equal(received.find(m=>m.id===chosen.id).agent.name,ownAgent.name);
assert.equal(received.length,2);
await api(
  c,
  "/chat/sessions",
  { agent_id: ownAgent.id, title: "越权不可用" },
  { denied: [403, 404] },
);
const chat = await api(b, "/chat/sessions", {
  agent_id: ownAgent.id,
  title: "弱网验收私聊",
});
await api(c, "/chat/sessions/" + chat.id, undefined, { denied: [403, 404] });
const chatUpload=new FormData();
chatUpload.append("chat_session_id",chat.id);
chatUpload.append("file",new Blob(["智能体私聊附件"]), "成员专用.txt");
const chatUploadReply=await fetch(base+"/api/upload-file",{method:"POST",headers:{authorization:"Bearer "+b.token,"X-Workspace-ID":ws},body:chatUpload});
assert.ok(chatUploadReply.ok,"智能体会话上传返回 "+chatUploadReply.status);
const chatFile=await chatUploadReply.json();
const agentMsg = { request_id: randomUUID(), content: "核对三项标准",attachment_ids:[chatFile.id] };
const messagesRoute = "/chat/sessions/" + chat.id + "/messages";
const chatAnswer = await api(b, messagesRoute, agentMsg);
await api(b, messagesRoute, agentMsg);
assert.equal(
  (await api(b, messagesRoute)).filter((m) => m.role === "user").length,
  1,
);
assert.deepEqual(chatAnswer.attachment_ids,[chatFile.id]);
assert.ok((await files(b)).some(f=>f.id===chatFile.id && f.source_id===chat.id && f.kind==="agent-chat"));
assert.ok(!(await files(a)).some(f=>f.id===chatFile.id));
assert.ok((await navigation(b)).some(i=>i.kind==="agent" && i.id===chat.id));
assert.ok(!(await navigation(a)).some(i=>i.id===chat.id));
await api(a,"/attachments/"+chatFile.id+"/download",undefined,{denied:[403,404]});
assert.equal(await api(b,"/attachments/"+chatFile.id+"/download"),"智能体私聊附件");
const sideChat={kind:"agent-chat",id:chat.id,prompt:"总结对话"};
assert.match((await api(b,"/workbench/side-work",sideChat)).answer,/核对三项标准/);
await api(c,"/workbench/side-work",sideChat,{denied:[403,404]});
const sourceTaskPath=`/workbench/agent-chat/${chat.id}/task`;
const sourceListPath=`/workbench/agent-chat/${chat.id}/tasks`;
const taskBody={title:"团队可见标题 "+stamp,description:"可分享说明",request_id:randomUUID()};
await api(c,sourceTaskPath,taskBody,{denied:[403,404]});
await api(c,sourceListPath,undefined,{denied:[403,404]});
const safeTask=await api(b,sourceTaskPath,taskBody);
assert.deepEqual(await api(b,sourceTaskPath,taskBody),safeTask);
await api(b,sourceTaskPath,{...taskBody,description:"修改"},{denied:[409]});
assert.deepEqual((await api(b,sourceListPath)).map(x=>x.id),[safeTask.id]);
assert.equal((await api(c,"/issues/"+safeTask.id)).description,taskBody.description);
assert.deepEqual(await api(b,"/workbench/issue-source/"+safeTask.id),{source:{id:chat.id,title:chat.title,kind:"agent-chat",message_id:""}});
assert.deepEqual(await api(c,"/workbench/issue-source/"+safeTask.id),{source:null});
const newGroupBody={title:"仅分享新群 "+stamp,kind:"group",members:[c.user.id],agent_ids:[ownAgent.id],request_id:randomUUID()};
const sharedChatGroup=await api(b,rooms,newGroupBody);
assert.deepEqual(await api(b,rooms,newGroupBody),sharedChatGroup);
assert.deepEqual((await api(c,rooms+"/"+sharedChatGroup.id)).messages,[]);
assert.ok((await api(b,rooms+"/"+sharedChatGroup.id+"/mentions")).some(agent=>agent.id===ownAgent.id&&agent.joined));
console.log("PASS 私聊临时 Work 调用、转任务幂等及来源隔离、新群不复制私聊内容");
await api(a,"/agents/"+ownAgent.id,{permission_mode:"private"},{method:"PUT"});
await api(b,"/workbench/side-work",sideChat,{denied:[403,404]});
await api(b,sourceListPath,undefined,{denied:[403,404]});
assert.deepEqual(await api(b,"/workbench/issue-source/"+safeTask.id),{source:null});
assert.ok(!(await api(b,mentionsURL)).some(agent=>agent.id===ownAgent.id));
assert.equal((await api(b,turnsURL,pickedAgent)).id,chosen.id);
await api(b,turnsURL,{...pickedAgent,request_id:randomUUID()},{denied:[404]});
assert.equal((await api(b,rooms+"/"+mentionRoom.id)).messages.length,2);
console.log("PASS 会话智能体候选按调用权过滤、按 ID 提及、名称边界、收回权限及重放不额外派发");

assert.ok(!(await files(b)).some(f=>f.id===chatFile.id));
assert.ok(!(await navigation(b)).some(i=>i.id===chat.id));
await api(b,"/attachments/"+chatFile.id+"/download",undefined,{denied:[403,404]});
console.log("PASS 智能体会话附件绑定和下载、同团队其他成员隔离、收回调用权后列表和下载同时失效");
await api(
  a,
  "/agents/" + ownAgent.id,
  {
    description: "编辑后的说明",
    permission_mode: "public_to",
    invocation_targets: [{ target_type: "workspace" }],
  },
  { method: "PUT" },
);
const teamSquad = await api(a, "/squads", {
  name: "验收小队",
  instructions:"先核对来源",
  leader_id: ownAgent.id,
  description: "协作验收",
});
const sq = "/squads/" + teamSquad.id;
assert.equal((await api(a,sq)).instructions,"先核对来源");
await api(a, sq + "/members", {
  member_type: "member",
  member_id: b.user.id,
  role: "测试",
});
await api(
  a,
  sq + "/members/role",
  { member_type: "member", member_id: b.user.id, role: "验收负责人" },
  { method: "PATCH" },
);
assert.ok(
  (await api(b, sq + "/members")).some(
    (m) => m.member_id === b.user.id && m.role === "验收负责人",
  ),
);
await api(c, sq, { description: "拒绝修改" }, { method: "PUT", denied: [403] });
await api(a, sq, { description: "包含私聊与多角色操作" }, { method: "PUT" });
const mixed = await api(a, "/workbench/squad-room/" + teamSquad.id, {});
await api(b, rooms + "/" + mixed.id);
await api(c, rooms + "/" + mixed.id, undefined, { denied: [404] });
const rotate = leader => api(a,sq,{leader_id:leader},{method:"PUT"});
await rotate(workAgent.id);
assert.equal((await api(a,sq)).leader_id,workAgent.id);
const rotationMessage={content:"@验收小队 请按当前队长预配核对这次交付",invite_squads:[teamSquad.id],request_id:randomUUID()};
const rotationRoom=rooms+"/"+mixed.id;
const rotationReceipt=await api(b,rotationRoom+"/messages",rotationMessage);
await waitResult(()=>api(b,rotationRoom),r=>r.messages.find(m=>m.id===rotationReceipt.id)?.work?.status==="completed");
await rotate(ownAgent.id);
assert.equal((await api(b,rotationRoom+"/messages",rotationMessage)).id,rotationReceipt.id);
assert.equal(labSql("SELECT count(*) FROM room_agent_turn WHERE message_id=:'msg'",{msg:rotationReceipt.id}),"0");
await api(a,sq+"/members",{member_type:"member",member_id:b.user.id},{method:"DELETE"});
assert.ok(!(await api(a,sq+"/members")).some(m=>m.member_id===b.user.id));
assert.ok((await api(b,rotationRoom)).messages.some(m=>m.id===rotationReceipt.id));
console.log("PASS 更换小队队长、内置 Work 应答、换回后重发保持原派发、移除小队成员保留独立会话关系（模型 Mock）");
// Preserve a separate real issue for each combination of lifecycle and assignee.
const allStates = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"];
const finishedState = value => value === "done" || value === "cancelled";
const workFor = async (type, id) => {
  const result = [];
  for (const status of allStates) {
    const issue = await api(a,"/issues",{
      title:"归档复验 " + type + " " + status, status: status === "done" ? "in_review" : status,
      ...(status === "blocked" && {block_reason: "归档复验前置未完成"}),
      assignee_type:type, assignee_id:id, suppress_run:true,
    });
    if (status === "done") {
      await api(a,"/workbench/issue-delivery/"+issue.id,{action:"approve"});
    }
    const stored=await api(a,"/issues/"+issue.id);
    assert.equal(stored.status,status);
    result.push(stored);
  }
  return result;
};
const agentWork = await workFor("agent", ownAgent.id);
const squadWork = await workFor("squad", teamSquad.id);
const alreadyWorking = agentWork.find(i => i.status === "todo");
const requestedRun = await api(a,manualPath(alreadyWorking.id),{action:"run",id:randomUUID()});
assert.equal(requestedRun.status, "queued");
const auditCount = (issue,source) => Number(labSql(
  "SELECT count(*) FROM activity_log WHERE workspace_id=:'ws' AND issue_id=:'id' AND details->>'source'=:'source'",
  {ws,id:issue.id,source}));
const formerLeader = await api(a, "/agents", {
  name:"临时交接队长 " + stamp, instructions:"核对清单", runtime_id:labRuntime,
});
await rotate(formerLeader.id);
await api(a,"/agents/"+formerLeader.id+"/archive",{},{denied:[409]});
assert.ok(!(await api(a,"/agents/"+formerLeader.id)).archived_at);
// Reproduce a pre-upgrade squad whose leader was already archived.
labSql("UPDATE agent SET archived_at=now(),archived_by=:'actor' WHERE id=:'id' AND workspace_id=:'ws'",{
  actor:a.user.id,id:formerLeader.id,ws});
await api(a,sq,undefined,{method:"DELETE",denied:[409]});
assert.ok(!(await api(a,sq)).archived_at);
for (const issue of squadWork) {
  assert.equal((await api(a,"/issues/"+issue.id)).assignee_id,teamSquad.id);
  assert.equal(auditCount(issue,"squad_archived"),0);
}
await rotate(ownAgent.id);
await api(a,sq,{leader_id:formerLeader.id},{method:"PUT",denied:[400,409]});
await api(a,"/squads",{name:"已归档队长校验 " + stamp,leader_id:formerLeader.id},{denied:[400,409]});
await api(a, sq, undefined, { method: "DELETE", denied: [409] });
assert.ok(!(await api(a,sq)).archived_at);
for (const initial of squadWork) {
  const stored = await api(a,"/issues/"+initial.id);
  assert.equal(stored.assignee_id,teamSquad.id);
  assert.equal(stored.status,initial.status);
  assert.equal(auditCount(initial,"squad_archived"),0);
}
const pendingSquadReview = squadWork.find(issue => issue.status === "in_review");
await api(a,"/workbench/issue-delivery/"+pendingSquadReview.id,{
  action:"reject", note:"先退回本次交付，再将任务交接给队长",
});
await api(a, sq, undefined, { method: "DELETE" });
assert.ok(
  !(await api(a, "/squads")).some(
    (s) => s.id === teamSquad.id && !s.archived_at,
  ),
);
for (const initial of squadWork) {
  const stored = await api(b,"/issues/"+initial.id);
  assert.equal(stored.status,initial.id === pendingSquadReview.id ? "in_progress" : initial.status);
  assert.equal(stored.assignee_type,finishedState(initial.status) ? "squad" : "agent");
  assert.equal(stored.assignee_id,finishedState(initial.status) ? teamSquad.id : ownAgent.id);
  assert.equal(auditCount(initial,"squad_archived"),finishedState(initial.status) ? 0 : 1);
}
console.log("PASS 小队归档保护待验收交付，负责人打回后交接给当前队长，两类终态保留历史，无可用队长时整笔回滚");
await api(a, "/agents/" + ownAgent.id + "/archive", {});
assert.ok(!(await api(a, "/agents")).some((x) => x.id === ownAgent.id));
const archivedQueue = () => labSql("SELECT status FROM agent_task_queue WHERE id=:'id'",{id:requestedRun.task_id});
assert.equal(archivedQueue(),"cancelled");
for (const initial of [...agentWork,...squadWork]) {
  const stored = await api(b,"/issues/"+initial.id);
  assert.equal(stored.status,finishedState(initial.status) ? initial.status : "cancelled");
  assert.equal(auditCount(initial,"agent_archived"),finishedState(initial.status) ? 0 : 1);
}
await api(a,"/issues",{title:"归档以后不能新指派",assignee_type:"agent",assignee_id:ownAgent.id,suppress_run:true},{denied:[400,409,422]});
await api(a,"/issues/"+alreadyWorking.id,{status:"todo",suppress_run:true},{method:"PUT",denied:[409]});
assert.equal((await api(a,"/issues/"+alreadyWorking.id)).status,"cancelled");
await api(a, "/agents/" + ownAgent.id + "/restore", {});
assert.equal(
  (await api(a, "/agents/" + ownAgent.id)).description,
  "编辑后的说明",
);
for (const initial of agentWork) {
  assert.equal((await api(b,"/issues/"+initial.id)).status,finishedState(initial.status) ? initial.status : "cancelled");
}
assert.equal(archivedQueue(),"cancelled");
console.log("PASS 智能体归档同时取消五类未完成业务任务和真实执行队列，保留两类终态、逐任务活动；恢复后不重开旧任务");
console.log(
  "PASS 新建智能体、指定成员调用、私聊重复发送、访问范围修改、归档恢复及混合小队角色、会话和归档",
);

const mineInbox = await api(b, "/inbox");
const notice = mineInbox.find((n) => n.issue_id === up.issue_id);
await api(b, "/inbox/" + notice.id + "/read", {});
assert.equal(
  (await api(b, "/inbox")).find((n) => n.id === notice.id).read,
  true,
);
await api(b, "/inbox/mark-all-read", {});
assert.ok((await api(b, "/inbox")).every((n) => n.read));
console.log("PASS 通知个人单读与全部已读刷新，保留历史");
// A concurrently edited issue must abort the entire version (including new nodes).
const conflictProject = await api(a, "/projects", {
  title: "独立并发冲突 " + stamp,
});
const cp = "/projects/" + conflictProject.id + "/blueprint";
const init = (await api(a, cp + "/draft", {})).draft;
const contract = node("检查发布冲突", 80);
const rawDraft = (
  await api(
    a,
    cp + "/draft",
    {
      expected_revision: init.revision,
      graph: { schema_version: 1, nodes: [contract], edges: [] },
    },
    { method: "PUT" },
  )
).draft;
const vbody = {
  base_version: rawDraft.base_version,
  expected_revision: rawDraft.revision,
};
const both = await Promise.allSettled(
  [1, 2].map(() =>
    api(a, cp + "/publish", { ...vbody, request_id: randomUUID() }),
  ),
);
assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
assert.match(both.find((r) => r.status === "rejected").reason.message, /409/);
const drift = (await api(a, cp + "/draft", {})).draft;
const affected = drift.graph.nodes[0];
const nextGraph = {
  ...drift.graph,
  nodes: [{ ...affected, title: "草案中的调整" }, node("禁止部分写入", 410)],
};
const pending = (
  await api(
    a,
    cp + "/draft",
    { expected_revision: drift.revision, graph: nextGraph },
    { method: "PUT" },
  )
).draft;
await api(
  b,
  "/issues/" + affected.issue_id,
  { title: "负责人已经修订" },
  { method: "PUT" },
);
await api(
  a,
  cp + "/publish",
  {
    base_version: pending.base_version,
    expected_revision: pending.revision,
    request_id: randomUUID(),
  },
  { denied: [409] },
);
assert.equal(
  (await api(a, "/issues?project_id=" + conflictProject.id)).total,
  1,
);
assert.equal(
  (await api(a, "/issues/" + affected.issue_id)).title,
  "负责人已经修订",
);
await api(
  a,
  "/projects/" + conflictProject.id,
  {
    lead_type: "member",
    lead_id: (await seeded("/workspaces/" + sample.ws + "/members")).find(
      (m) => m.user_id !== a.user.id,
    ).user_id,
  },
  { method: "PUT", denied: [400, 403, 422] },
);
console.log(
  "PASS 不同幂等键并发发布仅一次成功，外部修改合同字段触发事务回滚，跨空间负责人拒绝",
);

const wRoute = "/issues/" + runIssue.id + "/wakeups";
const wakeBody = {
  agent_id: workAgent.id,
  kind: "at",
  at: new Date(Date.now() + 3600000).toISOString(),
  instruction: "核对定时运行交付",
  timezone: "Asia/Shanghai",
};
const wake = await api(a, wRoute, wakeBody);
assert.ok(wake.id);
const pausedWake = await api(a, wRoute + "/" + wake.id + "/disable", {});
await api(a, wRoute + "/" + wake.id + "/enable", {
  revision: pausedWake.revision,
});
await api(a, wRoute + "/" + wake.id + "/trigger", {});
await waitResult(
  () => api(a, wRoute + "/" + wake.id + "/runs"),
  (rows) => rows.length > 0,
);

await api(a, wRoute + "/" + wake.id, undefined, { method: "DELETE" });
console.log(
  "PASS 绑定智能体的真实唤醒规则、暂停、恢复、手动触发、运行轨迹和删除",
);
const unreadRoom = await api(a, rooms, {
  kind: "group",
  title: "未读隔离",
  members: [b.user.id, c.user.id],
});
const unreadPath = rooms + "/" + unreadRoom.id;
const unique = {
  content: "只有参与者可见的收件箱事件",
  request_id: randomUUID(),
};
const n = await api(a, unreadPath + "/messages", unique);
await api(a, unreadPath + "/messages", unique);
assert.equal(
  (await api(b, rooms)).find((r) => r.id === unreadRoom.id).unread,
  1,
);
assert.equal(
  (await api(b, "/inbox")).filter((i) => i.details?.message_id === n.id).length,
  1,
);
const navUnread=(await navigation(b)).filter(i=>i.kind!=="issue");
assert.equal(navUnread[0].id,unreadRoom.id);
assert.equal(navUnread[0].unread,1);
await api(b, unreadPath + "/read", { last: n.id });
assert.equal(
  (await api(b, rooms)).find((r) => r.id === unreadRoom.id).unread,
  0,
);
assert.equal((await navigation(b)).find(i=>i.id===unreadRoom.id).unread,0);
const existingRoom = await api(a, unreadPath);
await api(
  a,
  unreadPath,
  {
    revision: existingRoom.revision,
    title: existingRoom.title,
    members: [b.user.id],
  },
  { method: "PUT" },
);
assert.ok(
  !(await api(c, "/inbox")).some((i) => i.details?.room_id === unreadRoom.id),
);
await api(c, unreadPath, undefined, { denied: [404] });
assert.ok(!(await navigation(c)).some(i=>i.id===unreadRoom.id));
console.log("PASS 侧栏聚合按身份授权、跨类型活动排序、关联任务、未读同步与移除会话成员");
await api(
  a,
  prefs,
  { ...(await api(a, prefs)), instructions: "长".repeat(151) },
  { method: "PUT", denied: [422] },
);
const envPath = "/agents/" + ownAgent.id + "/env";
await api(
  a,
  envPath,
  { custom_env: { MW_ACCEPTANCE: "fixture-only" } },
  { method: "PUT" },
);
await api(c, envPath, undefined, { denied: [403, 404] });
for (const name of ["1BAD","HAS SPACE","HAS-DASH","EMPTY=VALUE",""]) {
  await api(a,envPath,{custom_env:{[name]:"test-only"}},{method:"PUT",denied:[422]});
}
await api(c,envPath,{custom_env:{NEW_NAME:"test-only"}},{method:"PUT",denied:[403,404]});
assert.equal((await api(a, envPath)).custom_env.MW_ACCEPTANCE, "fixture-only");
await api(a, envPath, { custom_env: {} }, { method: "PUT" });
console.log(
  "PASS 消息通知去重、可见会话已读、移除参与者清理通知和回链；指令边界与智能体环境权限",
);

const newTask = {
  title: "表单验收 " + stamp,
  status: "todo",
  priority: "urgent",
  start_date: "2026-12-02",
  due_date: "2026-12-03",
  label_names: ["联调", "V3", "联调"],
  suppress_run: true,
};
await api(
  a,
  "/issues",
  { ...newTask, due_date: "2026-12-01" },
  { denied: [400] },
);
const labeled = await api(a, "/issues", newTask);
assert.equal(labeled.priority, "urgent");
assert.deepEqual(
  (await api(b, "/issues/" + labeled.id + "/labels")).labels
    .map((l) => l.name)
    .sort(),
  ["V3", "联调"],
);
await api(
  b,
  "/issues/" + labeled.id,
  { start_date: "2026-12-04" },
  { method: "PUT", denied: [400] },
);
assert.equal((await api(a, "/issues/" + labeled.id)).start_date, "2026-12-02");
const pinTitle="分页置顶"+stamp;
const pinTasks=[];
for (const suffix of ["A","B","C","D"]) pinTasks.push(await api(a,"/issues",{title:pinTitle+suffix,suppress_run:true}));
const pinPage=(actor,cursor)=>api(actor,"/issues/table/rows",{
  prioritize_pins:true,query:{scope:{kind:"workspace"},search:pinTitle,sort:{field:"title",direction:"asc"}},
  group:{kind:"none"},group_key:null,parent_id:null,hierarchy:{enabled:false},page:{limit:1,cursor},
});
for(const task of pinTasks.slice(2)) await api(b,"/pins",{item_type:"issue",item_id:task.id});
let pageToken=null;
const actual=[];
do {
  const result=await pinPage(b,pageToken);
  actual.push(...result.rows.map(row=>row.issue.id));
  pageToken=result.next_cursor;
} while(pageToken && actual.length<6);
assert.deepEqual(actual,[2,3,0,1].map(i=>pinTasks[i].id));
assert.equal((await pinPage(a,null)).rows[0].issue.id,pinTasks[0].id);
console.log("PASS 个人置顶跨页排序、两个置顶项之间的游标、回到普通任务及另一账号顺序隔离");
const tagPath = "/workbench/issues/" + labeled.id + "/labels";
const replaceTags = (actor,names,revision,options={}) => api(actor,tagPath,{names,expected_revision:revision},{method:"PUT",...options});
const beforeLabels=await api(a,"/issues/"+labeled.id);
await replaceTags(b,["联调","验收","验收"],beforeLabels.revision);
await replaceTags(a,["过期写入"],beforeLabels.revision,{denied:[409]});
const afterLabels=await api(a,"/issues/"+labeled.id);
assert.equal(afterLabels.revision,beforeLabels.revision+1);
assert.deepEqual((await api(a,"/issues/"+labeled.id+"/labels")).labels.map(l=>l.name).sort(),["联调","验收"]);
await replaceTags(a,[" "],afterLabels.revision,{denied:[400]});
await replaceTags(a,[],afterLabels.revision);
assert.equal((await api(b,"/issues/"+labeled.id+"/labels")).labels.length,0);
console.log("PASS 表内标签原子替换、重名去重、过期版本拒绝、非法值回滚、另一身份重读及清空");
const child = await api(a, "/issues", {
  title: "保留下属",
  parent_issue_id: labeled.id,
});
await api(a, "/issues/" + labeled.id, undefined, { method: "DELETE" });
assert.equal((await api(a, "/issues/" + child.id)).parent_issue_id, null);
const draftSquad = await api(a, "/squads", {
  name: "内置队长小队",
  leader_id: workAgent.id,
});
const squadDraft = await api(a, "/task-drafts", {
  ...workDraft,
  request_id: randomUUID(),
  agent_id: "squad:" + draftSquad.id,
});
assert.equal(
  (
    await waitResult(
      () => api(a, "/task-drafts/" + squadDraft.id),
      (r) => ["succeeded", "failed"].includes(r.status),
    )
  ).status,
  "succeeded",
);
await call(
  a,
  "/api/task-drafts",
  {
    ...workDraft,
    request_id: randomUUID(),
    agent_id: "squad:" + draftSquad.id,
  },
  { ws: sample.ws, denied: [403, 404] },
);
console.log(
  "PASS 新任务起止与优先级、标签同事务去重、删除保留下属、小队起草解析与跨团队拒绝",
);

{
  const conversation=await api(a,"/workbench/conversations",{title:"仅本人可读的输入附件"});
  const filename="验收附件.txt", content="私有输入消息的原始内容";
  const attachment={filename,bytes:Buffer.from(content).toString("base64")};
  const req={conversationId:conversation.id,requestId:randomUUID(),prompt:"核对附件",files:[attachment,{filename,bytes:""}]};
  const [first,replayed]=await Promise.all([api(a,"/workbench/messages",req),api(a,"/workbench/messages",req)]);
  assert.deepEqual(first.files,replayed.files);
  assert.equal(first.files.length,2);
  assert.deepEqual((await api(a,"/workbench/messages",req)).files,first.files);
  await api(a,"/workbench/messages",{...req,files:[attachment]},{denied:[409]});
  const path="/workbench/input-files/"+first.files[0].id;
  assert.equal(await api(a,path),content);
  await api(b,path,undefined,{denied:[404]});
  await api(outsider,path,undefined,{denied:[403,404]});
  assert.ok(!(await files(b)).some(f=>f.id===first.files[0].id));
  assert.equal((await files(a)).filter(f=>f.kind==="input"&&f.source_id===conversation.id).length,2);
  await api(a,"/workbench/messages",{...req,requestId:randomUUID(),files:[{filename:"../invalid",bytes:""}]},{denied:[422]});
  const roomRequest={kind:"direct",members:[b.user.id],title:"附件回执",content:"核对这份文件",request_id:randomUUID(),files:[attachment]};
  const room=await api(a,"/workbench/rooms",roomRequest);
  assert.equal((await api(a,"/workbench/rooms",roomRequest)).id,room.id);
  const messages=(await api(b,"/workbench/rooms/"+room.id)).messages;
  assert.equal(messages.length,2);
  const uploaded=messages.find(m=>m.filename===filename);
  assert.equal(await api(b,"/workbench/room-files/"+uploaded.id),content);
  await api(c,"/workbench/room-files/"+uploaded.id,undefined,{denied:[404]});
  console.log("PASS 首页私有 Work 附件同名、零字节、原文下载、重复请求、改内容拒绝及跨身份隔离；@成员附件与首条消息同事务提交");
}

// Due dates are civil dates. The same instant can fall on different days for two viewers.
{
  const prefix="时区回归 "+stamp+" ";
  const dates=["2026-03-07","2026-03-08","2026-03-09","2026-11-01","2026-11-02",""];
  for(const date of dates) await api(a,"/issues",{title:prefix+(date||"未排期"),status:"todo",suppress_run:true,...(date?{due_date:date}:{})});
  const rows=async(instant,zone,bucket)=>{
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(instant));
    const response=await api(a,"/issues/table/rows",{
      query:{scope:{kind:"workspace"},search:prefix.trim(),filters:{today,due_dates:[bucket]},sort:{field:"title",direction:"asc"}},
      group:{kind:"none"},page:{limit:100}
    });
    return response.rows.map(row=>row.issue.title.slice(prefix.length)).sort();
  };
  const spring="2026-03-08T05:30:00Z",fall="2026-11-01T06:30:00Z";
  assert.deepEqual(await rows(spring,"America/Los_Angeles","today"),["2026-03-07"]);
  assert.deepEqual(await rows(spring,"Asia/Shanghai","today"),["2026-03-08"]);
  assert.deepEqual(await rows(spring,"America/New_York","overdue"),["2026-03-07"]);
  assert.deepEqual(await rows(spring,"America/New_York","this_week"),["2026-03-07","2026-03-08"]);
  assert.deepEqual(await rows(spring,"America/New_York","next_7_days"),["2026-03-08","2026-03-09"]);
  assert.deepEqual(await rows(fall,"America/Los_Angeles","today"),[]);
  assert.deepEqual(await rows(fall,"America/New_York","today"),["2026-11-01"]);
  assert.deepEqual(await rows(fall,"Asia/Shanghai","none"),["未排期"]);
  console.log("PASS 日期筛选按查看者本地日期，覆盖两地跨日、美国夏令时切换、自然周、未来七天与未排期");
}


{
  const invited=await call(null,"/auth/password/register",{username:"receipt"+stamp,password});
  const personal=(await call(invited,"/api/workspaces")).find(w=>w.kind==="personal");
  assert.ok(personal);
  const personalInbox=()=>call(invited,"/api/inbox",undefined,{ws:personal.id});
  const inviteRoute="/workspaces/"+ws+"/members";
  const issueInvite=()=>api(a,inviteRoute,{email:invited.user.email,role:"member"});
  const revoked=await issueInvite();
  assert.equal((await personalInbox()).filter(n=>n.details?.invitation_id===revoked.id&&n.details.invitation_status==="pending"&&!n.read).length,1);
  await api(b,"/workspaces/"+ws+"/invitations/"+revoked.id,undefined,{method:"DELETE",denied:[403,404]});
  await api(a,"/workspaces/"+ws+"/invitations/"+revoked.id,undefined,{method:"DELETE"});
  await call(invited,"/api/invitations/"+revoked.id+"/accept",{},{denied:[404,410]});
  assert.ok((await personalInbox()).find(n=>n.details?.invitation_id===revoked.id&&n.read&&n.details.invitation_status==="revoked"));
  const invitation=await issueInvite();
  const accept=()=>call(invited,"/api/invitations/"+invitation.id+"/accept",{});
  await accept();await accept();
  for(const account of [a,invited]){
    assert.equal((await api(account,"/inbox")).filter(n=>n.type==="invitation_accepted" && n.details?.invitation_id===invitation.id).length,1);
  }
  const members=()=>api(a,inviteRoute);
  const member=(await members()).find(m=>m.user_id===invited.user.id);
  const change=(role)=>api(a,inviteRoute+"/"+member.id,{role},{method:"PATCH"});
  await change("admin");assert.equal((await members()).find(m=>m.id===member.id).role,"admin");
  await api(invited,"/workspaces/"+ws,{description:"成员提权回读"},{method:"PATCH"});
  await change("member");await api(invited,"/workspaces/"+ws,{description:"成员已降权"},{method:"PATCH",denied:[403,404]});
  await api(a,inviteRoute+"/"+member.id,undefined,{method:"DELETE"});
  await api(invited,"/workbench/navigation",undefined,{denied:[403,404]});
  assert.ok(!(await members()).some(m=>m.id===member.id));
  console.log("PASS 定向邀请个人收件箱投递、撤销使链接失效、接受双方回执去重、管理员升降权和移出后撤权");
}
{
  const username="late"+stamp;
  const invitation=await api(a,"/workspaces/"+ws+"/members",{email:username+"@demo.mobilework.invalid",role:"member"});
  const late=await call(null,"/auth/password/register",{username,password});
  const personal=(await call(late,"/api/workspaces")).find(w=>w.kind==="personal");
  for(let i=0;i<2;i++) {
    await call(late,"/api/workspaces");
    const notices=await call(late,"/api/inbox",undefined,{ws:personal.id});
    assert.equal(notices.filter(n=>n.details?.invitation_id===invitation.id&&!n.read).length,1);
  }
  await call(late,"/api/invitations/"+invitation.id+"/decline",{});
  assert.ok((await api(a,"/inbox")).some(n=>n.type==="invitation_declined" && n.details?.invitation_id===invitation.id));
  assert.ok(!(await api(a,"/workspaces/"+ws+"/members")).some(m=>m.user_id===late.user.id));
  console.log("PASS 先邀请后注册的账号在个人空间收到唯一邀请，拒绝回执可见且未加入团队");
}

// Use fresh drafts so that a rejection on one field cannot mask another.
for (const [field, draftPatch, issuePatch] of [
  ["交付要求", {requirements:"蓝图修改验收要求"}, {description:"任务负责人修改验收要求"}],
  ["截止日期", {due_date:"2027-04-02"}, {due_date:"2027-04-03"}],
  ["负责人", {assignee_type:"member",assignee_id:c.user.id}, {assignee_type:"member",assignee_id:a.user.id}],
]) {
  const p = await api(a,"/projects",{title:field+"并发核验 "+stamp});
  const plan = "/projects/"+p.id+"/blueprint";
  const saveGraph = async (draft, graph) =>
    (await api(a,plan+"/draft",{expected_revision:draft.revision,graph},{method:"PUT"})).draft;
  const body = draft => ({base_version:draft.base_version,expected_revision:draft.revision,request_id:randomUUID()});
  const original = (await api(a,plan+"/draft",{})).draft;
  const first = await saveGraph(original,{schema_version:1,nodes:[node("可编辑任务",100)],edges:[]});
  await api(a,plan+"/publish",body(first));
  const edit = (await api(a,plan+"/draft",{})).draft;
  const originalNode = edit.graph.nodes[0];
  const changed = await saveGraph(edit,{...edit.graph,nodes:[node("必须一起写入",20),{...originalNode,...draftPatch}]});
  await api(b,"/issues/"+originalNode.issue_id,issuePatch,{method:"PUT"});
  await api(a,plan+"/publish",body(changed),{denied:[409]});
  assert.equal((await api(a,plan+"/versions")).versions.length,1,field);
  assert.equal((await api(a,"/issues?project_id="+p.id)).total,1,field);
  const stored = await api(b,"/issues/"+originalNode.issue_id);
  for (const [key,value] of Object.entries(issuePatch)) {
    if(key==="due_date") assert.equal(stored[key].slice(0,10),value,field);
    else assert.equal(stored[key],value,field);
  }
}
console.log("PASS 蓝图逐字段并发冲突：交付要求、截止日期、负责人分别拒绝发布，新任务和历史版本均回滚");

{
  const project = await api(a, "/projects", {title:"同步任务最新内容 " + stamp});
  const path = "/projects/" + project.id + "/blueprint";
  const create = async () => (await api(a, path + "/draft", {})).draft;
  const update = async (draft, graph, refresh = false, options = {}) => api(a, path + "/draft", {
    expected_revision:draft.revision, graph, refresh_baseline:refresh,
  }, {method:"PUT", ...options});
  const release = draft => api(a, path + "/publish", {
    base_version:draft.base_version, expected_revision:draft.revision, request_id:randomUUID(),
  });
  const source = node("现场验收", 100);
  const first = (await update(await create(), {schema_version:1, nodes:[source], edges:[]})).draft;
  await release(first);
  const draft = await create();
  const existing = draft.graph.nodes[0];
  const proposed = node("等候交接", 480);
  const link = {id:randomUUID(), from:existing.id, to:proposed.id, handoff:"签字验收单"};
  const position = {x:240,y:120};
  const graph = {...draft.graph, nodes:[{...existing, title:"草案中的标题", position}, proposed], edges:[link]};
  const edited = (await update(draft, graph)).draft;
  const issuePath = "/issues/" + existing.issue_id;
  await api(b, issuePath, {due_date:"2027-04-15"}, {method:"PUT"});
  const refreshed = (await update(edited, edited.graph, true)).draft;
  const saved = refreshed.graph.nodes.find(n => n.id === existing.id);
  assert.equal(saved.title, "草案中的标题");
  assert.equal(saved.due_date, "2027-04-15");
  assert.equal(saved.baseline.due_date, saved.due_date);
  assert.deepEqual(saved.position, position);
  assert.ok(refreshed.graph.nodes.some(n => n.id === proposed.id && !n.issue_id));
  assert.deepEqual(refreshed.graph.edges, [link]);
  assert.equal((await api(a, issuePath)).title, source.title);
  assert.equal((await api(a, "/issues?project_id=" + project.id)).total, 1);
  await api(b, issuePath, {title:"负责人修订标题"}, {method:"PUT"});
  await update(refreshed, refreshed.graph, true, {denied:[409]});
  const stored = (await api(a, path + "/draft")).draft;
  assert.equal(stored.revision, refreshed.revision);
  assert.deepEqual(stored.graph, refreshed.graph);
  assert.equal((await api(a, path + "/versions")).versions.length, 1);
  const resolved = {...stored.graph, nodes:stored.graph.nodes.map(n =>
    n.id === existing.id ? {...n, title:"负责人修订标题"} : n)};
  const finalDraft = (await update(stored, resolved, true)).draft;
  await release(finalDraft);
  assert.equal((await api(a, path + "/versions")).versions.length, 2);
  assert.equal((await api(a, "/issues?project_id=" + project.id)).total, 2);
  console.log("PASS 双身份同步任务最新内容保留草案标题、布局、依赖与拟新增节点，同字段冲突回滚，解决后发布 V2 才创建任务");
}

const handbookProject = await api(a,"/projects",{title:"弱网上传项目"});
const handbookTasks = [];
for (const [title,status] of [["修复弱网上传重试","in_progress"],["验证断网恢复后可重试","done"]]) {
  handbookTasks.push(await api(a,"/issues",{title,status,project_id:handbookProject.id,suppress_run:true}));
}
const progressQuery = await ask("查看「弱网上传项目」的整体进度");
const idsFromResult = response => response.result.evidence.map(record => record.objectId).sort();
assert.deepEqual(idsFromResult(progressQuery),handbookTasks.map(task=>task.id).sort());
const justDone = await ask("只看已完成");
assert.deepEqual(idsFromResult(justDone),[handbookTasks[1].id]);
const reloadedAnswer = await api(a,"/workbench/messages/"+justDone.id);
assert.deepEqual(idsFromResult(reloadedAnswer),[handbookTasks[1].id]);
await api(b,"/workbench/messages/"+justDone.id,undefined,{denied:[403,404]});
console.log("PASS 新团队手册原句查询真实项目、同会话追问只看已完成、重读取与第三人隔离（模型 Mock）");

{
  const project = await api(a,"/projects",{title:"纳入现有任务 "+stamp});
  const path = "/projects/"+project.id+"/blueprint";
  const draft = (await api(a,path+"/draft",{})).draft;
  const source = await api(a,"/issues",{title:"负责人查验",description:"初版交付说明",suppress_run:true});
  const resource = "/issues/"+source.id;
  const contract = {title:source.title,requirements:source.description,assignee_type:"",assignee_id:"",due_date:""};
  const item = {
    id:randomUUID(),issue_id:source.id,position:{x:80,y:80},...contract,
    baseline:{...contract,status:source.status,description:source.description,project_id:""},
  };
  const save = (nodes,options = {}) => api(a,path+"/draft",{
    expected_revision:draft.revision,graph:{...draft.graph,nodes},
  },{method:"PUT",...options});
  await api(b,resource,{title:"负责人已校对",suppress_run:true},{method:"PUT"});
  await save([{...item,title:"草案另拟的标题"}],{denied:[409]});
  const unchanged = (await api(a,path+"/draft")).draft;
  assert.equal(unchanged.revision,draft.revision);
  assert.deepEqual(unchanged.graph,draft.graph);
  await save([item,{...item,id:randomUUID()}],{denied:[422]});
  const changed = (await save([{...item,requirements:"新增交付证据"}])).draft;
  const [imported] = changed.graph.nodes;
  assert.equal(imported.title,"负责人已校对");
  assert.equal(imported.baseline.title,"负责人已校对");
  assert.equal(imported.requirements,"新增交付证据");
  assert.equal(imported.baseline.requirements,"初版交付说明");
  assert.equal((await api(b,resource)).project_id,null);
  const confirmation = {expected_revision:changed.revision,base_version:changed.base_version,request_id:randomUUID()};
  const version = await api(a,path+"/publish",confirmation);
  assert.equal((await api(a,path+"/publish",confirmation)).id,version.id);
  assert.deepEqual(version.graph.nodes.map(n=>n.issue_id),[source.id]);
  const live = await api(b,resource);
  assert.equal(live.project_id,project.id);
  assert.equal(live.title,"负责人已校对");
  assert.match(live.description,/新增交付证据/);
  assert.equal((await api(a,"/issues?project_id="+project.id)).total,1);
  console.log("PASS 首次纳入已有任务时双身份同字段冲突回滚，不同字段合并并保留新基线，重复纳入被拒，重复发布只关联原任务");
}
await verifyTaskBoardViews();

async function verifyTaskBoardViews() {
  const boardWorkspace = await call(a, "/api/workspaces", {
    name: "看板验证 " + stamp,
    slug: "board-" + stamp,
  });
  const boardApi = (who, path, body, options) =>
    api(who, path, body, {...options, ws: boardWorkspace.id});
  const invitation = await boardApi(a, "/workspaces/" + boardWorkspace.id + "/members", {
    email: b.user.email,
    role: "member",
  });
  await boardApi(b, "/invitations/" + invitation.id + "/accept", {});
  const title = "看板双角色 " + stamp;
  const create = (suffix, owner, executor) => boardApi(a, "/issues", {
    title: title + " " + suffix, owner_member_id: owner.user.id, assignee_type: "member",
    assignee_id: executor.user.id, status: "todo", suppress_run: true,
  });
  const review = await create("待验收", a, b);
  const second = await create("我负责", a, b);
  const executing = await create("我执行", b, a);
  labSql("UPDATE issue SET status='in_review' WHERE id=:'id'::uuid", {id: review.id});
  const request = (filters, search = title, searchActors) => ({
    query: {scope: {kind: "workspace"}, filters, search, search_actors: searchActors, sort: {field: "updated_at", direction: "desc"}},
    group: {kind: "none"}, hierarchy: {enabled: false}, page: {limit: 1},
  });
  const table = "/workbench/task-table/rows";
  const owners = await boardApi(a, table, request({owner_member_ids: [a.user.id]}));
  assert.equal(owners.supports_task_owner, true);
  assert.equal(owners.total, 2);
  assert.equal(owners.rows.length, 1);
  assert.ok([review.id, second.id].includes(owners.rows[0].issue.id));
  const awaiting = await boardApi(a, table, request({owner_member_ids: [a.user.id], statuses: ["in_review"]}));
  assert.equal(awaiting.total, 1);
  assert.equal(awaiting.rows[0].issue.id, review.id);
  assert.equal(awaiting.rows[0].issue.owner_member_id, a.user.id);
  assert.equal(awaiting.rows[0].issue.assignee_id, b.user.id);
  const assigned = await boardApi(a, table, request({assignees: [{type: "member", id: a.user.id}]}));
  assert.equal(assigned.total, 1);
  assert.equal(assigned.rows[0].issue.id, executing.id);
  const collaborator = request({}, b.user.name, [{type: "member", id: b.user.id}]);
  const matched = await boardApi(a, table, collaborator);
  assert.equal(matched.total, 3);
  assert.equal(matched.rows.length, 1);
  assert.ok(matched.next_cursor);
  const next = await boardApi(a, table, {...collaborator, page: {limit: 1, cursor: matched.next_cursor}});
  assert.notEqual(next.rows[0].issue.id, matched.rows[0].issue.id);
  await boardApi(a, table, {
    ...collaborator,
    query: {...collaborator.query, search_actors: [{type: "member", id: a.user.id}]},
    page: {limit: 1, cursor: matched.next_cursor},
  }, {denied: [409]});
  await boardApi(outsider, table, request({owner_member_ids: [a.user.id]}), {denied: [403, 404]});
  console.log("PASS 看板负责人、执行者、待验收、协作者搜索和分页权限");

  const issuePath = "/issues/" + second.id;
  const blocked = {status: "blocked", suppress_run: true};
  await boardApi(a, issuePath, blocked, {method: "PUT", denied: [422]});
  await boardApi(a, issuePath, {...blocked, block_reason: "  "}, {method: "PUT", denied: [422]});
  assert.equal((await boardApi(a, issuePath)).status, "todo");
  await boardApi(outsider, issuePath, {...blocked, block_reason: "跨团队尝试"}, {method: "PUT", denied: [403, 404]});
  const batch = {issue_ids: [second.id, executing.id], updates: blocked};
  await boardApi(a, "/issues/batch-update", batch, {denied: [422]});
  await boardApi(a, "/issues/batch-update", {...batch, updates: {...blocked, block_reason: "联调依赖未到位"}});
  for (const id of batch.issue_ids) {
    const saved = await boardApi(a, "/issues/" + id);
    assert.equal(saved.status, "blocked");
    assert.equal(saved.metadata.block_reason, "联调依赖未到位");
  }
  await boardApi(a, issuePath, {status: "todo", suppress_run: true}, {method: "PUT"});
  assert.equal((await boardApi(a, issuePath)).metadata.block_reason, undefined);
  await boardApi(a, issuePath, blocked, {method: "PUT", denied: [422]});
  const createBlocked = {title: "新建已阻塞任务", ...blocked};
  await boardApi(a, "/issues", createBlocked, {denied: [422]});
  const created = await boardApi(a, "/issues", {...createBlocked, block_reason: "环境未开放"});
  assert.equal((await boardApi(a, "/issues/" + created.id)).metadata.block_reason, "环境未开放");
  console.log("PASS 阻塞原因必填、批量与新建原子保存、解除后不复用旧原因、跨团队拒绝");

  const project = await boardApi(a, "/projects", {title: "看板异常状态项目"});
  const runtime = labSql(`INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,visibility,owner_id)
    VALUES(:'ws','看板执行环境','local','codex','offline','public',:'owner') RETURNING id`,
    {ws: boardWorkspace.id, owner: a.user.id});
  const agent = await boardApi(a, "/agents", {name: "看板执行智能体", instructions: "核对项目交付", runtime_id: runtime, permission_mode: "private"});
  const task = await boardApi(a, "/issues", {
    title: "已开始的集成任务需要复核前置交付", project_id: project.id, status: "in_progress",
    owner_member_id: a.user.id, assignee_type: "agent", assignee_id: agent.id, suppress_run: true,
  });
  labSql(`INSERT INTO blueprint_prerequisite_review(issue_id,project_id) VALUES(:'issue',:'project')`,
    {issue: task.id, project: project.id});
  const recordRun = status => labSql(`INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,status,error,completed_at)
    VALUES(:'agent',:'runtime',:'issue',:'status','run detail remains private',now()) RETURNING id`,
    {agent: agent.id, runtime, issue: task.id, status});
  const signalList = async (who, path = table + "?signals=1") =>
    boardApi(who, path, request({}, task.title));
  recordRun("failed");
  const signals = (await signalList(a)).rows[0];
  assert.deepEqual(signals.task_signals, {prerequisite_review: true, latest_run_failed: true});
  assert.ok(!JSON.stringify(signals).includes("run detail remains private"));
  assert.equal((await signalList(a, table)).rows[0].task_signals, undefined);
  await boardApi(outsider, table + "?signals=1", request({}, task.title), {denied: [403, 404]});
  const recovered = recordRun("completed");
  assert.deepEqual((await signalList(a)).rows[0].task_signals, {prerequisite_review: true});
  labSql("DELETE FROM agent_task_queue WHERE id=:'id'::uuid", {id: recovered});
  const desktopFixture = process.env.MW_V3_TASK_BOARD_DESKTOP;
  if (desktopFixture) {
    writeFileSync(desktopFixture, JSON.stringify({email: a.user.email, password, slug: boardWorkspace.slug}), {mode: 0o600});
  }
  console.log("PASS 看板异常标记复用真实执行状态与蓝图复核状态，权限隔离且无运行日志外泄");
}
