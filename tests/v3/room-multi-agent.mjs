import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {labSql} from './lab-sql.mjs';

export async function verifyRoomMultiAgent({api,a,b,c,ws}) {
  const make=async(name,code)=>api(a,'/agents',{name,instructions:`只回复本职标识 ${code}，不要代其他角色答复。`,permission_mode:'public_to',invocation_targets:[{target_type:'workspace'}]});
  const x=await make('核对甲','ALPHA'),y=await make('核对乙','BETA');
  const rooms='/workbench/rooms';
  const content='@核对甲 @核对乙 请各自按角色指令回复本职标识。';
  const input={kind:'group',title:'多智能体调度',members:[b.user.id],agent_ids:[x.id,y.id],first_agent_id:x.id,request_id:randomUUID(),content};
  const room=await api(a,rooms,input);
  assert.equal((await api(a,rooms,input)).id,room.id);
  const path=rooms+'/'+room.id;
  const detail=()=>api(b,path);
  const first=(await detail()).messages[0];
  assert.equal(first.agent_replies.length,2);
  const say=body=>api(b,path+'/messages',body);
  const simple=await say({request_id:randomUUID(),content:'普通讨论，不应唤醒智能体。'});
  const second={request_id:randomUUID(),content:'@核对乙 @核对甲 @核对乙 再次各自回复本职标识',agent_id:y.id,mentioned_agents:[x.id,y.id,y.id]};
  const sent=await say(second);assert.equal((await say(second)).id,sent.id);
  await api(b,path+'/messages',{...second,request_id:randomUUID(),content:'@核对乙 名称不匹配'},{denied:[409]});
  const current=await detail();assert.equal(current.messages.length,3);
  assert.deepEqual(current.messages.find(z=>z.id===simple.id).agent_replies,[]);
  const again=current.messages.find(z=>z.id===sent.id);assert.equal(again.agent_replies.length,2);assert.equal(again.agent.id,y.id);
  console.log('PASS 创建首条双 @，群内重复提及按身份去重，普通消息静默，重发不重复，伪配对回滚');
  const deadline=Date.now()+180000;
  for(;;){
    const turns=(await detail()).messages.flatMap(z=>z.agent_replies);
    assert.equal(turns.length,4);
    if(turns.every(t=>t.status==='completed')){
      for(const t of turns)assert.ok(t.answer.includes(t.id===x.id?'ALPHA':'BETA'),t.name+' 未按角色回复');
      break;
    }
    assert.ok(!turns.some(t=>t.status==='failed')&&Date.now()<deadline,JSON.stringify(turns.map(t=>[t.name,t.status,t.error])));
    await new Promise(r=>setTimeout(r,1800));
  }
  assert.equal(labSql(`SELECT count(DISTINCT t.session_id)||':'||count(DISTINCT t.task_id) FROM room_agent_turn t JOIN collaboration_message m ON m.id=t.message_id WHERE m.room_id=:'id'`,{id:room.id}),'4:4');
  console.log('PASS 两条人类消息独立产生四个会话及任务，真实模型按角色各自给出完整答复');
  const title='核对发布清单'+randomUUID().slice(0,8);
  const legacy=await say({request_id:randomUUID(),content:'@Work 创建任务，任务标题为下一行原文，我负责和执行。\n'+title});
  const noWrite=()=>assert.equal(labSql(`SELECT count(*) FROM issue WHERE workspace_id=:'ws' AND title=:'title'`,{ws,title}),'0');
  noWrite();const until=Date.now()+120000;
  for(;;){
    const msg=(await detail()).messages.find(z=>z.id===legacy.id);
    assert.deepEqual(msg.tasks,[]);
    if(msg.work?.status==='completed')break;
    assert.ok(Date.now()<until&&msg.work?.status!=='failed');await new Promise(r=>setTimeout(r,1600));
  }
  noWrite();const cards=await api(b,'/workbench/proposals');const card=cards.find(c=>c.data.title===title);assert.ok(card);
  await api(b,'/workbench/proposals',{id:card.id,decision:'reject'});noWrite();
  console.log('PASS 旧式 @Work 创建任务换行命令也须人工确认，拒绝后零业务写入');
  const request=await say({request_id:randomUUID(),content:'@Work 创建任务，标题严格使用「确认发布校验」，我负责和执行，描述为「内部复验」；生成待确认卡。'});
  const pathCards='/workbench/proposals';
  const end=Date.now()+100000;let proposal;
  while(!proposal){
    proposal=(await api(b,pathCards)).find(x=>x.data.source_message_id===request.id);
    assert.ok(Date.now()<end,'没有关联原消息的草稿');
    if(!proposal)await new Promise(r=>setTimeout(r,1300));
  }
  assert.equal(proposal.taskDraft,true);
  assert.equal(proposal.data.owner_member_id,b.user.id);assert.equal(proposal.data.assignee_id,b.user.id);
  const approve={id:proposal.id,decision:'approve'};
  for(const edits of [{status:'done'},{source_message_id:legacy.id},{owner_member_id:a.user.id},{title:'  '},{background_summary:' '}]){
    await api(b,pathCards,{...approve,edits},{denied:[422]});
  }
  const edits={title:'修订后的标题',description:'修订后的描述',background_summary:'经复核的公开摘要'};
  assert.equal((await api(b,pathCards,{...approve,edits})).state,'done');
  await api(b,pathCards,{...approve,edits},{denied:[409]});
  const message=(await detail()).messages.find(x=>x.id===request.id);
  assert.equal(message.tasks.length,1);
  const issue=await api(c,'/issues/'+message.tasks[0]);
  assert.equal(issue.title,edits.title);assert.equal(issue.description,edits.description);
  const source='/workbench/issue-source/'+message.tasks[0]+'?include=conversations';
  assert.equal((await api(b,source)).conversations[0].message_id,request.id);
  assert.deepEqual(await api(c,source),{conversations:[],background_summary:edits.background_summary});
  console.log('PASS 转任务确认可修订标题、说明和公开摘要，禁止改写身份与来源；双向回链、群外仅见公开摘要，重放拒绝');
  const makeSquad=(name,leader_id)=>api(a,'/squads',{name,leader_id,instructions:'仅由队长答复'});
  const left=await makeSquad('文案组',x.id),right=await makeSquad('核验组',y.id);
  const advisor=await make('清单顾问','GAMMA');
  await api(a,'/squads/'+left.id+'/members',{member_type:'agent',member_id:advisor.id,role:'清单复核'});
  const invite={content:'@文案组 @核验组 @核对甲 请各组长只回复本职标识',invite_squads:[left.id,right.id],agent_id:x.id,request_id:randomUUID()};
  const receipt=await say(invite);
  assert.equal((await say(invite)).id,receipt.id);
  const timeout=Date.now()+120000;
  for(;;){
    const answer=(await detail()).messages.find(m=>m.id===receipt.id);
    assert.equal(answer.agent_replies.length,2);
    if(answer.agent_replies.every(t=>t.status==='completed')){
      const receipt=answer.agent_replies.find(t=>t.id===x.id).consultation;
      assert.equal(receipt.length,1);assert.equal(receipt[0].name,'清单顾问');assert.equal(receipt[0].status,'已参与');assert.ok(receipt[0].tokens>0);
      assert.deepEqual(answer.agent_replies.find(t=>t.id===y.id).consultation,[]);
      console.log('PASS 小队内部顾问真实限额调用，回执按队长隔离，不额外发群消息');break;
    }
    assert.ok(Date.now()<timeout&&!answer.agent_replies.some(t=>t.status==='failed'));await new Promise(r=>setTimeout(r,1500));
  }
  console.log('PASS 同时提及两个小队和其中一位队长，两位队长各回复一次，不产生额外接力');
}
