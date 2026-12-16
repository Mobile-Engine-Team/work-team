import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {dirname,resolve,join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectLegacyConfig,configureRuntimeLogDirectory} from './compat-config.mjs';

test('本地文件与目录入口保留选项，MCP投影保留鉴权与原输入',async()=>{
 const base=resolve(dirname(fileURLToPath(import.meta.url)),'../../outputs/windows-engine-r2-config');
 await mkdir(base,{recursive:true});
 const root=await mkdtemp(join(base,'fixture-'));
 try{
  const file=join(root,'中文 插件.mjs'),pkg=join(root,'pkg');
  await writeFile(file,'export default async()=>({});');await mkdir(pkg);
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'fixture',main:'entry.mjs'}));
  await writeFile(join(pkg,'entry.mjs'),'export default async()=>({});');
  const input={plugin:[[file,{enabled:true}],pkg,'fixture-package@1.0.0','file:///existing/entry.mjs'],
    model:'fixture/model',mcp:{legacy:{type:'remote',transport:'streamable-http',url:'http://localhost/mcp',headers:{'x-fixture':'keep'}},
    sse:{type:'remote',transport:'sse'},local:{type:'local',command:['fixture']}}};
  const original=structuredClone(input),out=await projectLegacyConfig(input);
  assert.deepEqual(input,original);
  assert.match(out.config.plugin[0][0],/^file:\/\//);assert.deepEqual(out.config.plugin[0][1],{enabled:true});
  assert(out.config.plugin[1].endsWith('/pkg/entry.mjs'));
  assert.equal(out.config.plugin[2],input.plugin[2]);assert.equal(out.config.plugin[3],input.plugin[3]);
  assert.equal(out.config.mcp.legacy.transport,'http');assert.deepEqual(out.config.mcp.legacy.headers,input.mcp.legacy.headers);
  assert.deepEqual(out.config.mcp.sse,input.mcp.sse);assert.deepEqual(out.config.mcp.local,input.mcp.local);
  assert.equal(out.config.model,input.model);assert.equal(out.changes.length,3);
 }finally{
  assert(resolve(root).startsWith(base+sep));await rm(root,{recursive:true});
 }
});
test('缺失文件与非法规格不伪装成功',async()=>{
 await assert.rejects(projectLegacyConfig({plugin:[resolve('outputs/windows-engine-r2-config/missing-plugin.mjs')]}));
 await assert.rejects(projectLegacyConfig({plugin:'fixture'}),/数组/);
 await assert.rejects(projectLegacyConfig({plugin:[null]}),/规格/);
 const input={model:'fixture/model'};assert.deepEqual((await projectLegacyConfig(input)).config,input);
});
test('宿主shell保留到入口转换并记录来源',async()=>{
 const input={shell:' C:/managed/powershell.exe '};
 const out=await projectLegacyConfig(input);
 assert.equal(out.config.shell,'C:/managed/powershell.exe');
 assert.deepEqual(out.changes,[{kind:'shell',original:input.shell}]);
});

test('目录声明了入口但文件不存在时不伪装成功',async()=>{
 const base=resolve(dirname(fileURLToPath(import.meta.url)),'../../outputs/windows-engine-r2-config');
 await mkdir(base,{recursive:true});
 const root=await mkdtemp(join(base,'fixture-'));
 try{
  const pkg=join(root,'pkg');
  await mkdir(pkg);
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'fixture',exports:{'.':'./dist/missing.js'}}));
  await assert.rejects(projectLegacyConfig({plugin:[pkg]}),/缺少可用入口/);
 }finally{
  assert(resolve(root).startsWith(base+sep));await rm(root,{recursive:true});
 }
});

test('编译后的宿主按 package.json 解析插件目录',async()=>{
 const base=resolve(dirname(fileURLToPath(import.meta.url)),'../../outputs/windows-engine-r2-config');
 await mkdir(base,{recursive:true});
 const root=await mkdtemp(join(base,'compiled-'));
 try{
  const exportsPkg=join(root,'exports-pkg'),mainPkg=join(root,'main-pkg');
  await mkdir(join(exportsPkg,'dist'),{recursive:true});
  await mkdir(mainPkg);
  await writeFile(join(exportsPkg,'package.json'),JSON.stringify({name:'exports-fixture',type:'module',exports:{'.':'./dist/index.js'}}));
  await writeFile(join(exportsPkg,'dist','index.js'),'export default async()=>({});');
  await writeFile(join(mainPkg,'package.json'),JSON.stringify({name:'main-fixture',main:'entry.mjs'}));
  await writeFile(join(mainPkg,'entry.mjs'),'export default async()=>({});');
  const compat=fileURLToPath(new URL('./compat-config.mjs',import.meta.url));
  const probe=join(root,'probe.mjs');
  await writeFile(probe,`import {projectLegacyConfig} from ${JSON.stringify(compat)};
const out=await projectLegacyConfig({plugin:[process.argv[2],process.argv[3]]});
console.log(out.config.plugin.join("\\n"));
`);
  const exe=join(root,'probe.exe');
  const build=spawnSync('bun',['build',probe,'--compile','--outfile',exe],{encoding:'utf8'});
  assert.equal(build.status,0,build.stderr||build.stdout);
  const run=spawnSync(exe,[exportsPkg,mainPkg],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr||run.stdout);
  assert.match(run.stdout,/exports-pkg\/dist\/index\.js/);
  assert.match(run.stdout,/main-pkg\/entry\.mjs/);
 }finally{
  assert(resolve(root).startsWith(base+sep));await rm(root,{recursive:true,force:true});
 }
});

test('账号级 MOBILE_CODER_LOG_ROOT 优先于共享 MAF_LOG_DIR',()=>{
 const account='/home/alice/.mobilework/users/abc/engine-logs';
 const env={MOBILE_CODER_LOG_ROOT:account,MAF_LOG_DIR:'/home/alice/.config/MobileWork/logs/engine'};
 configureRuntimeLogDirectory(env);
 assert.equal(env.MOBILE_CODER_LOG_ROOT,account);
});

test('仅 MAF_LOG_DIR 时回落到共享引擎日志根',()=>{
 const env={MAF_LOG_DIR:'/home/alice/.config/MobileWork/logs/engine'};
 configureRuntimeLogDirectory(env);
 assert.equal(env.MOBILE_CODER_LOG_ROOT,'/home/alice/.config/MobileWork/logs/engine');
});

test('MAF_LOG_DIR 必须是绝对路径',()=>{
 assert.throws(()=>configureRuntimeLogDirectory({MAF_LOG_DIR:'relative/logs'}),/绝对路径/);
});
