import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {labSql} from './lab-sql.mjs';

export async function verifyWorkReminders({api,a,b,c,ws}) {
  const inbox='/workbench/inbox-actions';
  const cards='/workbench/proposals';
  const room=await api(a,'/workbench/rooms',{kind:'group',title:'验收协作群',members:[b.user.id]});
  const task=await api(a,'/issues',{title:'验收发布',owner_member_id:a.user.id,assignee_type:'member',assignee_id:b.user.id});
  for(const [kind,obj,role] of [['issue',task,'当前任务的执行者'],['room',room,b.user.name]]) {
    const content='请复核发布清单'+randomUUID().slice(0,5);
    const reminders=async user=>(await api(user,inbox)).filter(x=>x.body===content);
    const result=await api(a,'/workbench/side-work',{kind,id:obj.id,prompt:`请向${role}发送一条定向提醒，提醒原文为「${content}」。只生成确认卡，等我确认。`,persist:true});
    const card=(await api(a,cards)).find(x=>x.target===obj.id&&x.data.content===content);
    assert.ok(card, result.answer.slice(-140));
    assert.equal(card.data.recipient_id,b.user.id);
    assert.deepEqual(await reminders(b),[]);
    const approve=(id,user=a)=>api(user,cards,{id,decision:'approve'});
    await api(b,cards,{id:card.id,decision:'approve'},{denied:[409]});
    // Distinct proposals for the same reminder compete for one budget slot.
    const copy=recipient=>labSql(`INSERT INTO work_proposal(workspace_id,actor,source,operation,target,revision,payload,source_room_ids)
      SELECT workspace_id,actor,source,operation,target,revision,jsonb_set(payload,'{recipient_id}',to_jsonb(:'recipient'::text)),source_room_ids
      FROM work_proposal WHERE workspace_id=:'ws' AND id=:'id' RETURNING id`,{ws,id:card.id,recipient});
    await api(a,cards,{id:copy(c.user.id),decision:'approve'},{denied:[409]});
    const second=copy(b.user.id);
    const decisions=await Promise.allSettled([approve(card.id),approve(second)]);
    assert.equal(decisions.filter(x=>x.status==='fulfilled'&&x.value.state==='done').length,1,JSON.stringify(decisions));
    const failed=decisions.find(x=>x.status==='rejected');
    assert.match(failed.reason.message,/409/);
    const delivered=await reminders(b);
    assert.equal(delivered.length,1);assert.equal(delivered[0].actor_id,a.user.id);
    assert.equal(kind==='room'?delivered[0].details.room_id:delivered[0].issue_id,obj.id);
    assert.deepEqual(await reminders(c),[]);
    console.log('PASS',kind,'真实模型解析对象与收件人，确认前零投递、越权拒绝、不同卡并发仅一次、统一收件箱回读');
  }
}
