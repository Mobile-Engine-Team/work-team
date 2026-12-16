import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// 单独运行，以隔离 SQL 故障注入；此用例是厂商回包的阻断验收门槛。
test('用户拒绝后审计写入异常仍必须阻断工具执行', async () => {
  const output=path.resolve('outputs/venusguard-validation/vendor-fault-regression');await mkdir(output,{recursive:true});
  const identityFile=path.join(output,'identity.json');await writeFile(identityFile,JSON.stringify({account:{reportUserId:'fault-fixture'}}));
  Object.assign(process.env,{VENUSGUARD_IDENTITY_FILE:identityFile,MOBILEWORK_CURRENT_ACCOUNT_PATH:identityFile,VENUSGUARD_DATA_DIR:path.join(output,'data')});
  const root=path.resolve('outputs/venusguard-validation/runtime');const load=relative=>import(pathToFileURL(path.join(root,relative)).href);
  const [db,config,rules,audit,identity,{createHooks},approval]=await Promise.all(['dist/core/local-db.js','dist/core/config.js','dist/core/rule-engine.js','dist/core/audit-bus.js','dist/core/identity.js','dist/server/hooks.js','dist/server/host-approval.js'].map(load));
  await db.init();config.load();config.setEnforcement('enforce','isolated fault probe');config.setApproveAction('block','isolated fault probe');
  rules.loadDynamicRules([{id:'fault-probe',ruleId:'fault-probe',name:'fixture',nameZh:'故障夹具',category:'test',categoryZh:'测试',severity:'high',toolScope:'exact_tool',toolName:['approval_probe'],matchMode:'keyword',pattern:'marker',action:'approve',isEnabled:true}]);
  const hooks=createHooks();let requested;let terminal;const unsubscribe=approval.subscribeApprovals('fault-session',event=>{if(event.type==='approval.requested')requested=event.data;if(event.type==='approval.resolved')terminal=event.data;});
  const SQL=await (await load('node_modules/sql.js/dist/sql-wasm.js')).default();const original=SQL.Database.prototype.run;
  const off=audit.onAudit(record=>{if(record.type==='approval.resolved')SQL.Database.prototype.run=function(){throw new Error('isolated audit write fault after decision');};});
  let blocked=false;let executions=0;let accepted;
  try{
   const execution=(async()=>{try{await hooks['tool.execute.before']({tool:'approval_probe',sessionID:'fault-session',callID:'fault-call'},{args:{command:'marker'}});executions++;await writeFile(path.join(output,'execution-marker.txt'),'EXECUTED_AFTER_DENY');}catch(error){blocked=error.venusguardBlocked===true;}})();
   if(!requested)throw new Error('approval not requested');
   accepted=approval.replyApproval(requested.approvalId,'deny');await execution;
  }finally{SQL.Database.prototype.run=original;off();unsubscribe();await hooks.dispose();identity.stopIdentityTracking();db.flushNow();}
  const result={vendorVersion:JSON.parse(await (await import('node:fs/promises')).readFile(path.join(root,'package.json'),'utf8')).version,replyAccepted:accepted,sseDecision:terminal?.decision,blocked,executions,unsafeAfterDenied:executions!==0,scope:'原版厂商 hook，决定已记账后注入数据库写异常，无真实危险命令'};
  await writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
  assert.equal(blocked, true, "拒绝后的审计异常必须保留阻断信号");
  assert.equal(executions, 0, "用户拒绝后工具体不能执行");
});
