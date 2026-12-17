import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {labSql} from './lab-sql.mjs';

// Real model, real business handlers. SQL only observes persisted state.
export async function verifyWorkCatalog({api,a,b,c,outsider,ws}) {
  const sql=(q,args={})=>labSql(q,{ws,...args});
  const cards='/workbench/proposals';
  const ask=async(kind,id,prompt,op,before)=>{
    const response=await api(a,'/workbench/side-work',{kind,id,prompt:prompt+' 请生成操作确认卡，等待我本人确认。'});
    const pending=await api(a,cards);assert.equal(pending.length,1,op+': '+response.answer.slice(-130));
    const [card]=pending;
    assert.equal(sql(`SELECT operation FROM work_proposal WHERE workspace_id=:'ws' AND id=:'id'`,{id:card.id}),op);
    await before(card);
    assert.deepEqual(await api(c,cards),[]);
    const decision={id:card.id,decision:'approve'};
    await api(b,cards,decision,{denied:[409]});
    assert.equal((await api(a,cards,decision)).state,'done');
    await api(a,cards,decision,{denied:[409]});
  };
  const byTitle=(entity,title)=>sql(`SELECT id FROM ${entity} WHERE workspace_id=:'ws' AND title=:'title'`,{title});
  const byName=(entity,name)=>sql(`SELECT id FROM ${entity} WHERE workspace_id=:'ws' AND name=:'name'`,{name});
  const issue=await api(a,'/issues',{title:'发布准备',owner_member_id:a.user.id,assignee_type:'member',assignee_id:b.user.id,status:'in_progress'});
  const task=(prompt,op,before)=>ask('issue',issue.id,prompt,op,before);
  if(!process.argv.includes('--directory-only')){
  const read=()=>api(a,'/issues/'+issue.id);
  await ask('issue',issue.id,'把当前任务的优先级改为高。','task.update',async card=>{assert.equal(card.data.priority,'high');assert.notEqual((await read()).priority,'high')});
  assert.equal((await read()).priority,'high');console.log('PASS task.update');
  const delivery='/workbench/issue-delivery/'+issue.id;
  await api(a,delivery,{action:'configure',required:true});
  for(const [op,prompt,status] of [['reject','请打回当前任务的交付验收，理由是缺少回归记录。','in_progress'],['approve','请通过当前任务的交付验收，验收意见是材料完整。','done']]){
    await api(b,delivery,{action:'submit'});
    await ask('issue',issue.id,prompt,'task.'+op,async()=>assert.equal((await read()).status,'in_review'));
    assert.equal((await read()).status,status);console.log('PASS task.'+op);
  }
  if(process.argv.includes('--delivery-only'))return;
  const title='星桥发布';
  await task(`新建项目「${title}」，暂不建任务。`,'project.create',()=>assert.equal(byTitle('project',title),''));
  const project=byTitle('project',title);assert.ok(project);
  await task(`把刚建的项目（编号 ${project}）标题改为「星桥试点」。`,'project.update',()=>assert.equal(byTitle('project',title),project));
  assert.equal(byTitle('project','星桥试点'),project);console.log('PASS project.create + project.update');
  const draftPath=`/projects/${project}/blueprint/draft`;
  const initial=(await api(a,draftPath,{})).draft;
  const node={id:randomUUID(),title:'校对发布范围',position:{x:60,y:40}};
  await ask('blueprint',project,`请在当前施工蓝图草稿里添加一个节点，节点数据是 ${JSON.stringify(node)}，保存草稿但不发布。graph 用 schema_version 1，nodes 数组和 edges 空数组。`,'blueprint.save',async card=>{assert.deepEqual(card.baseGraph,initial.graph);assert.equal((await api(a,draftPath,{})).draft.revision,initial.revision)});
  const saved=(await api(a,draftPath,{})).draft;
  assert.ok(saved.revision>initial.revision);assert.ok(saved.graph.nodes.some(n=>n.title===node.title));assert.equal(byTitle('issue',node.title),'');console.log('PASS blueprint.save');
  }
  await task('新建团队共享智能体「发布校对员」，角色指令为「逐项核对发布清单」。','agent.create',card=>{assert.equal(card.data.visibility,'workspace');assert.equal(byName('agent','发布校对员'),'')});
  const agent=byName('agent','发布校对员');assert.ok(agent);
  await ask('agent-config',agent,'把该智能体的角色指令改为「核对排期与负责人」。','agent.update',async()=>assert.match((await api(a,'/agents/'+agent)).instructions,/发布清单/));
  assert.match((await api(a,'/agents/'+agent)).instructions,/排期与负责人/);console.log('PASS agent.create + agent.update');
  await task(`创建智能体小队「星桥组」，由发布校对员（编号 ${agent}）担任队长。`,'squad.create',()=>assert.equal(byName('squad','星桥组'),''));
  const squad=byName('squad','星桥组');assert.ok(squad);
  await ask('squad-config',squad,'把当前智能体小队的名称改为「星桥发布组」。','squad.update',()=>assert.equal(byName('squad','星桥组'),squad));
  assert.equal(byName('squad','星桥发布组'),squad);console.log('PASS squad.create + squad.update');
  await task(`请和团队成员 ${b.user.name}、${c.user.name} 新建协作群「星桥对齐」。`,'room.create',()=>assert.equal(byTitle('collaboration_room','星桥对齐'),''));
  const room=byTitle('collaboration_room','星桥对齐');assert.ok(room);assert.deepEqual(new Set((await api(b,'/workbench/rooms/'+room)).members),new Set([a.user.id,b.user.id,c.user.id]));console.log('PASS room.create');
  const invitations=()=>sql(`SELECT role FROM workspace_invitation WHERE workspace_id=:'ws' AND invitee_email=:'email' AND status='pending'`,{email:outsider.user.email});
  await task(`邀请已注册用户 ${outsider.user.email} 作为普通成员加入当前团队。`,'member.invite',()=>assert.equal(invitations(),''));
  assert.equal(invitations(),'member');console.log('PASS member.invite');
}
