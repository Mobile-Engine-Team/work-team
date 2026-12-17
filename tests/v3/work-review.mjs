// Isolated integration test. The live model proposes a task comment. SQL is
// only used to simulate revocation and a competing writer, not model output.
import assert from 'node:assert/strict';
import {labSql} from './lab-sql.mjs';

export async function verifyWorkReview({api,a,b,ws}) {
  const cards='/workbench/proposals';
  const activation='/workbench/activation';
  assert.equal((await api(a,activation)).verified,false);
  await api(b,activation,{},{denied:[403]});
  for(const actor of [a,b]){
    assert.deepEqual(await api(actor,"/workbench/inbox-actions"),[]);
    for(const path of ["/issues","/projects","/workbench/rooms","/agents","/workbench/proposals","/workbench/relay/automations"]){
      await api(actor,path,undefined,{denied:[409]});
    }
    await api(actor,"/issues",{title:"未激活不应写入"},{denied:[409]});
  }
  assert.equal(labSql(`SELECT count(*) FROM issue WHERE workspace_id=:'ws' AND title='未激活不应写入'`,{ws}),"0");
  console.log('PASS 团队未激活时，管理员与成员的任务、项目、群、智能体、审批、自动任务 API 均拒绝；零任务写入');
  assert.equal((await api(a,activation,{})).verified,true);
  const issue=await api(a,'/issues',{title:'验收确认卡'});
  const ask=async content=>{
    await api(a,'/workbench/side-work',{
      kind:'issue',id:issue.id,persist:true,
      prompt:`请在当前任务追加一条评论，原文为「${content}」，生成 task.comment 操作，等待本人确认。`,
    });
    const card=(await api(a,cards)).find(c=>c.target===issue.id && c.data.content===content);
    assert.ok(card,'未收到当前任务的准确操作草稿');
    return {id:card.id,decision:'approve'};
  };
  const comments=async()=>JSON.stringify(await api(a,`/issues/${issue.id}/comments`));
  const first=await ask('已核对接口');
  assert.doesNotMatch(await comments(),/已核对接口/);
  assert.deepEqual(await api(b,cards),[]);
  await api(b,cards,first,{denied:[409]});
  assert.equal((await api(a,cards,first)).state,'done');
  await api(a,cards,first,{denied:[409]});
  assert.equal((await comments()).split('已核对接口').length,2);
  const stale=await ask('确认后发布');
  labSql(`UPDATE issue SET title='另一个用户修改了标题' WHERE id=:'issue' AND workspace_id=:'ws'`,{issue:issue.id,ws});
  await api(a,cards,stale,{denied:[409]});
  const revoked=await ask('检查引用来源');
  labSql(`UPDATE work_proposal SET source_room_ids=ARRAY[gen_random_uuid()] WHERE id=:'id' AND workspace_id=:'ws'`,{id:revoked.id,ws});
  assert.deepEqual(await api(a,cards),[]);
  await api(a,cards,revoked,{denied:[409]});
  assert.doesNotMatch(await comments(),/确认后发布|检查引用来源/);
  console.log('PASS 真实模型生成评论卡、激活权限、确认前无写、本人一次性确认、版本冲突与来源失权拦截');
  const shared=await api(a,'/issues',{title:'协作任务',description:'原说明',owner_member_id:a.user.id,assignee_type:'member',assignee_id:b.user.id});
  const result=await api(b,'/workbench/side-work',{kind:'issue',id:shared.id,persist:true,
    prompt:'请把当前任务的说明修改为「超时重试三次」。只提交 task.update 的 description 字段，等我确认。'});
  const suggestion=(await api(b,cards)).find(c=>c.target===shared.id);
  assert.ok(suggestion,result.answer.slice(-120));
  assert.equal(suggestion.label,'追加任务评论');
  assert.ok(suggestion.data.content.includes(`mention://member/${a.user.id}`));
  assert.ok(suggestion.data.content.includes('超时重试三次'));
  assert.equal((await api(b,cards,{id:suggestion.id,decision:'approve'})).state,'done');
  assert.equal((await api(a,'/issues/'+shared.id)).description,'原说明');
  assert.match(JSON.stringify(await api(a,`/issues/${shared.id}/comments`)),/超时重试三次/);
  console.log('PASS 协作者调整说明降级为提及负责人评论，确认后原说明不变');
}
