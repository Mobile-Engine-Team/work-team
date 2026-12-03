// One frozen-code acceptance batch. Never rebuild while desktop clients run.
// All desktop/daemon/MC processes run on this Windows host, not in Docker.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';

assert.equal(process.platform,'win32','native Windows acceptance entry point');
const root=resolve('.');
const api=process.env.MW_V3_API||'http://127.0.0.1:19882';
assert.match(api,/^http:\/\/127\.0\.0\.1:\d+$/,'isolated local deployment only');
const install=process.env.MW_TEST_WINDOWS_INSTALL||join(process.env.LOCALAPPDATA,'work-team','installation.json');
const config=JSON.parse(await readFile(install,'utf8'));
const electron=process.env.MW_TEST_ELECTRON||resolve('.local/online/electron/electron.exe');
const mc=process.env.MULTICA_MC_PATH||join(process.env.LOCALAPPDATA,'mobile-coder','mobile-coder.exe');
const model=process.env.MW_V3_LIVE_MODEL||'joinai/GLM5.2-W4A8-Server2_sort20260710115751348';
const out=resolve(process.env.MW_ACCEPTANCE_EVIDENCE||'.local/online/batch-'+new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(out,{recursive:true});
const ready=await(await fetch(api+'/readyz',{signal:AbortSignal.timeout(10000)})).json();
assert.equal(ready.status,'ok');
const env={...process.env,MW_TEST_WINDOWS_INSTALL:install,MW_TEST_ELECTRON:electron,MULTICA_MC_PATH:mc,MW_V3_API:api,MW_V3_LIVE_MODEL:model};
const stages=[
  ['unit',['--test',...(await readdir('tests')).filter(n=>n.endsWith('.test.mjs')).map(n=>'tests/'+n)]],
  ['contract-types',['node_modules/typescript/bin/tsc','--noEmit','--strict','--module','esnext','--moduleResolution','bundler','--target','ES2022','tests/contracts.types.ts']],
  ['renderer-types',['scripts/check-renderer-types.mjs']],
  ['build',['scripts/build.mjs']],
  ['service',['tests/v3/service.mjs','--online-team']],
  ['native-features',['tests/v3/native-features.mjs','--all']],
  ['desktop-full',['tests/v3/browser.mjs']],
  ['live-work',['tests/online-native.mjs',api,config.workteam,mc,electron,config.tools]],
];
async function sourceFingerprint(){
  const paths=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z','--','backend','desktop','packages','scripts','tests','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','deploy/docker'],{cwd:root,encoding:'utf8',windowsHide:true})
    .split('\0').filter(path=>/\.(?:[cm]?jsx?|tsx?|css|json|go|patch|py|sh|ps1|yaml|yml)$|(?:^|\/)Dockerfile$/.test(path)).sort();
  const hash=createHash('sha256');
  for(const path of paths){hash.update(path+'\0');hash.update(await readFile(resolve(root,path)));hash.update('\0');}
  return hash.digest('hex');
}
const report={startedAt:new Date().toISOString(),api,model,sourceFingerprint:await sourceFingerprint(),stages:[],passed:false};
async function save(){await writeFile(join(out,'report.json'),JSON.stringify(report,null,2));}
await save();
async function runStage([name,args]){
  const evidence=join(out,name);await mkdir(evidence,{recursive:true});
  console.log('START '+name+' '+new Date().toISOString());
  const start=Date.now(),log=createWriteStream(join(out,name+'.log'));
  const stage={name,status:'running',startedAt:new Date().toISOString()};report.stages.push(stage);await save();
  const code=await new Promise(resolveCode=>{
    const child=spawn(process.execPath,args,{cwd:root,windowsHide:true,env:{...env,MW_V3_EVIDENCE:evidence,WORKBENCH_TEST_EVIDENCE:evidence,WORKBENCH_TEST_LIVE_MODEL:model,MULTICA_WORKBENCH_DIAGNOSTICS_DIR:join(evidence,'rejected-events')}});
    child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
    child.once('error',error=>{log.write(String(error));resolveCode(-1)});child.once('close',code=>resolveCode(code??-1));
  });
  await new Promise(resolveDone=>log.end(resolveDone));
  Object.assign(stage,{status:code===0?'passed':'failed',exitCode:code,elapsedMs:Date.now()-start});await save();
  console.log((code===0?'PASS ':'FAIL ')+name+' '+Math.round((Date.now()-start)/1000)+'s');
  // Do not run an old or partially generated renderer if a prerequisite fails.
  return code===0;
}
// Keep native suites serial: concurrent Electron/MC processes can exhaust a
// developer machine even when their accounts and ports are correctly isolated.
for(let index=0;index<stages.length;index++){
  const ok=await runStage(stages[index]);
  if(!ok&&['unit','contract-types','renderer-types','build'].includes(stages[index][0]))break;
}
report.finishedAt=new Date().toISOString();report.sourceUnchanged=report.sourceFingerprint===await sourceFingerprint();
report.passed=report.sourceUnchanged&&report.stages.length===stages.length&&report.stages.every(s=>s.exitCode===0);await save();
console.log(report.passed?'PASS complete Windows online acceptance batch':'FAIL acceptance batch; inspect per-stage evidence');
process.exitCode=report.passed?0:1;
