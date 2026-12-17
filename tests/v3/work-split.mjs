import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {labSql} from './lab-sql.mjs';

export async function verifyTaskSplit({api,a,b,ws}) {
  const issue=await api(a,'/issues',{title:'发布前准备'});
  const suffix=randomUUID().slice(0,6);
  const first='核对清单'+suffix,second='复核文案'+suffix;
  const path='/workbench/proposals';
  const result=await api(a,'/workbench/side-work',{kind:'issue',id:issue.id,persist:true,
    prompt:`请将当前工作拆解并新建两个独立任务，标题分别严格为「${first}」和「${second}」。均由我负责和执行，不关联项目，不改原任务。请一次生成两张待确认卡。`});
  const cards=await api(a,path);
  assert.equal(cards.length,2,result.answer.slice(-120));
  for(const card of cards){
    assert.equal(card.data.owner_member_id,a.user.id);
    assert.equal(card.data.assignee_id,a.user.id);
    assert.equal(card.data.assignee_type,'member');
  }
  assert.deepEqual(await api(b,path),[]);
  const count=title=>labSql(`SELECT count(*) FROM issue WHERE workspace_id=:'ws' AND title=:'title'`,{ws,title});
  assert.equal(count(first),'0');assert.equal(count(second),'0');
  const approve=cards.find(c=>c.data.title===first).id;
  const reject=cards.find(c=>c.data.title===second).id;
  await api(a,path,{id:reject,decision:'reject'});
  await api(a,path,{id:approve,decision:'approve'});
  await api(a,path,{id:reject,decision:'approve'},{denied:[409]});
  assert.equal(count(first),'1');assert.equal(count(second),'0');
  assert.equal((await api(a,'/issues/'+issue.id)).title,issue.title);
  assert.deepEqual(await api(a,path),[]);
  console.log('PASS 真实模型拆解为两张私有确认卡，默认本人负责和执行，批准一项拒绝一项，仅创建一个任务，旧任务不变');
}
