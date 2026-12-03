// Real MC and two native desktop processes. Never launch a client in Docker.
import assert from 'node:assert/strict';
import {_electron} from 'playwright';
import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {configureOnlineWork,onlineModel,nativeDownload,observeNativeProcesses} from './windows-online.mjs';
import {verifyNativePlanning,verifyAgentTask} from './native-planning.mjs';
import {verifyNativeRuntime} from './native-runtime.mjs';
import {verifyNativeRoomWork} from './native-room-work.mjs';

const evidence=resolve(process.env.MW_V3_EVIDENCE||'.local/online/native-features');
await mkdir(evidence,{recursive:true});
const base=process.env.MW_V3_API;
assert.match(base||'',/^http:\/\/127\.0\.0\.1:\d+$/);
const cfg=JSON.parse(await readFile(process.env.MW_TEST_WINDOWS_INSTALL,'utf8'));
const clients=[], stamp=randomUUID().slice(0,8);
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});
const heading=(scope,name)=>scope.getByRole('heading',{name,exact:true});
let page;
async function shot(name){await page.screenshot({path:resolve(evidence,name+'.png')});}
async function main(){
 const home=await mkdtemp(resolve(tmpdir(),'workteam-features-'));
 const manifest=resolve(home,'installation.json');
 await writeFile(manifest,JSON.stringify({...cfg,runtime:home,portOffset:950}));
 await mkdir(resolve(home,'a/desktop'),{recursive:true});
 await writeFile(resolve(home,'a/desktop/server.json'),JSON.stringify({apiUrl:base}));
 const app=await _electron.launch({executablePath:process.env.MW_TEST_ELECTRON,args:[resolve('desktop')],env:{...process.env,WORKBENCH_DEV_INSTALLATION:manifest}});
 clients.push({app,home});await observeNativeProcesses(app,evidence);page=await app.firstWindow();page.setDefaultTimeout(30000);
 await page.getByPlaceholder('请输入账号').waitFor({timeout:60000});
 await page.setViewportSize({width:1440,height:900});
 await btn(page,'没有账号？注册账号').click();
 await page.getByRole('textbox',{name:'账号',exact:true}).fill('feature'+stamp);
 const password=randomUUID();for(const p of await page.locator('input[type=password]').all())await p.fill(password);
 await page.locator('form button').click();
 await page.getByRole('combobox',{name:'工作区'}).click();await btn(page,'创建团队').click();
 let dialog=page.getByRole('dialog').last();await dialog.getByRole('textbox').first().fill('功能全验'+stamp);
 await btn(dialog,'创建团队').click();await btn(page.getByRole('dialog').last(),'进入团队').click();
 await heading(page,'还没有项目').waitFor();
 await configureOnlineWork(page);
 const all=process.argv.includes('--all');
 if(all||process.argv.includes('--planning')){await verifyNativePlanning(page,stamp);await shot('planning-published');if(!all)return;}
 if(all||process.argv.includes('--runtime')){await verifyNativeRuntime(page,stamp);await shot('runtime-verified');if(!all)return;}
 if(all||process.argv.includes('--room-work')){await verifyNativeRoomWork(page,stamp);await shot('room-work-verified');if(!all)return;}
 await btn(page.getByLabel('空间导航'),'智能体').click();await btn(page,'创建智能体').first().click();
 dialog=page.getByRole('dialog').last();
 await dialog.getByRole('radio',{name:/Mobile Coder/i}).first().check();
 await btn(dialog,'下一步').click();
 const agentName='MC验收员'+stamp;
 await dialog.getByRole('textbox',{name:'名称',exact:true}).fill(agentName);
 await dialog.getByLabel('对话开场建议（可选）').fill('请核对实际运行回执');
 await dialog.getByLabel('指令',{exact:true}).fill('简洁回复，严格遵循用户请求。');
 await dialog.getByRole('combobox',{name:'访问权限'}).selectOption('workspace');
 await dialog.locator('.team-model-trigger').click();await page.locator('.team-model-options button').filter({hasText:onlineModel}).click();
 await btn(dialog,'创建智能体').click();await heading(dialog,'智能体已准备就绪').waitFor();await btn(dialog,'查看智能体').click();
 await heading(page,agentName).waitFor();await shot('01-created-agent');
 console.log('PASS 普通 MC 智能体通过向导创建、选择真实模型、设置工作区权限');
 await btn(page,'设置').click();dialog=page.getByRole('dialog',{name:'设置',exact:true});
 await btn(dialog,'环境变量').click();await btn(dialog,'解锁环境变量').click();await btn(dialog,'添加变量').click();
 await dialog.getByLabel('变量名',{exact:true}).fill('1INVALID');await btn(dialog,'保存').click();
 await dialog.getByText('变量名只能使用字母、数字和下划线，且不能以数字开头').waitFor();
 await dialog.getByLabel('变量名',{exact:true}).fill('MW_ACCEPTANCE');await dialog.getByLabel('变量值',{exact:true}).fill('native-only');await btn(dialog,'保存').click();await dialog.waitFor({state:'hidden'});
 await btn(page,'设置').click();dialog=page.getByRole('dialog',{name:'设置',exact:true});await btn(dialog,'环境变量').click();await btn(dialog,'解锁环境变量').click();
 assert.equal(await dialog.getByLabel('变量值',{exact:true}).inputValue(),'native-only');
 await btn(dialog,'移除').click();await btn(dialog,'保存').click();await dialog.waitFor({state:'hidden'});
 console.log('PASS 普通智能体环境变量非法名称拦截、保存、重开回读与移除');
 await btn(page,'更多操作').click();await page.getByRole('menuitem',{name:'归档智能体',exact:true}).click();
 let archive=page.getByRole('dialog',{name:'归档智能体',exact:true});await btn(archive,'取消').click();
 await btn(page,'更多操作').click();await page.getByRole('menuitem',{name:'归档智能体',exact:true}).click();await btn(archive,'确认归档').click();
 let card=page.locator('.directory-card').filter({hasText:agentName});await card.waitFor();await page.reload();await card.click();await btn(page,'恢复').click();await card.click();
 await btn(page,'发起对话').click();const input=page.getByRole('textbox',{name:'会话消息',exact:true});await input.waitFor();
 const receipt='MC_NATIVE_'+stamp;
 await input.fill('请只回复以下回执，不执行工具：'+receipt);
 assert.equal(await page.getByRole('complementary',{name:'Work 主动建议'}).isVisible(),false,'输入消息时主动建议不得遮挡发送按钮');
 await btn(page,'发送消息').click();
 await page.locator('.v3-chat-message:not(.agent-chat-mine) .team-prose').filter({hasText:receipt}).waitFor({timeout:180000});
 assert.equal(await page.locator('.v3-chat-message [role=alert]').count(),0);await page.reload();await page.locator('.v3-chat-message:not(.agent-chat-mine) .team-prose').filter({hasText:receipt}).waitFor();
 await shot('02-real-agent-reply');console.log('PASS 普通智能体取消归档、归档刷新、恢复；真实 MC 对话回执刷新仍在');
 if(all||process.argv.includes('--task')){await verifyAgentTask(page,agentName,stamp);await shot('task-completed');if(!all)return;}
 await btn(page,'智能体小队').click();await btn(page,'创建小队').first().click();dialog=page.getByRole('dialog').last();
 const squad='验收小队'+stamp;await dialog.getByLabel('小队名称').fill(squad);await dialog.getByRole('combobox',{name:'队长智能体'}).selectOption({label:agentName});
 await dialog.getByRole('textbox',{name:'搜索智能体或成员'}).fill('Work');await dialog.getByRole('checkbox',{name:/^Work/}).check();
 await btn(dialog,'创建小队').click();await heading(page,squad).waitFor();await btn(page,'编辑小队指引').click();dialog=page.getByRole('dialog',{name:'编辑小队指引'});
 await dialog.getByLabel('指令').fill('先核对执行回执，再交接。');await btn(dialog,'保存指令').click();await dialog.waitFor({state:'hidden'});await page.reload();await page.getByText('先核对执行回执，再交接。',{exact:true}).waitFor();
 await btn(page,'用小队开聊').click();await page.getByRole('textbox',{name:'会话消息',exact:true}).fill('@'+agentName+' 请只回复小队回执 SQUAD_'+stamp);await btn(page,'发送消息').click();
 await page.locator('.room-agent-reply .team-prose').filter({hasText:'SQUAD_'+stamp}).waitFor({timeout:180000});await shot('03-squad-reply');
 console.log('PASS 小队成员与指引持久化，真实 MC 队长回复小队请求');
 await page.getByLabel('添加附件',{exact:true}).setInputFiles([
   {name:'同名验收.txt',mimeType:'text/plain',buffer:Buffer.from('甲')},
   {name:'同名验收.txt',mimeType:'text/plain',buffer:Buffer.from('乙')},
 ]);
 await btn(page,'发送消息').click();await btn(page,'同名验收.txt').nth(1).waitFor();
 assert.equal(await page.getByRole('complementary',{name:'Work 主动建议'}).isVisible(),false,'新建议不得自动展开并遮挡附件');
 for(const [i,value]of ['甲','乙'].entries()){
   const path=await nativeDownload(app,resolve(evidence,'download-'+i+'.txt'),()=>btn(page,'同名验收.txt').nth(i).click());
   assert.equal(await readFile(path,'utf8'),value);
 }
 console.log('PASS 实际桌面上传两个同名附件、原生下载完成，磁盘字节分别为甲和乙');
 await btn(page.getByLabel('空间导航'),'智能体').click();await page.locator('.directory-card').filter({hasText:agentName}).click();await btn(page,'更多操作').click();await page.getByRole('menuitem',{name:'归档智能体',exact:true}).click();
 const guard=page.getByRole('dialog',{name:'请先更换小队队长'});await guard.waitFor();assert.equal(await btn(guard,'确认归档').count(),0);await btn(guard,squad).click();await heading(page,squad).waitFor();
 await btn(page,'更多操作').click();await page.getByRole('menuitem',{name:'归档小队',exact:true}).click();archive=page.getByRole('dialog',{name:'归档小队'});await btn(archive,'取消').click();
 await btn(page,'更多操作').click();await page.getByRole('menuitem',{name:'归档小队',exact:true}).click();await btn(archive,'确认归档').click();await heading(page,'智能体小队').waitFor();await page.reload();assert.equal(await page.locator('.directory-card').filter({hasText:squad}).count(),0);
 console.log('PASS 小队成员与指引、真实队长执行回执、在任队长归档保护、小队取消归档和归档持久化');
}
try{await main()}catch(error){if(page){await shot('failed').catch(()=>{});console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-2600))}throw error}
finally{for(const {app,home} of clients){await app.close();execFileSync(process.execPath,['packages/execution-bridge/stop.js'],{windowsHide:true,env:{...process.env,WORKBENCH_WORKTEAM_BIN:cfg.workteam,WORKBENCH_API:base,WORKBENCH_STATE:resolve(home,'a/servers',createHash('sha256').update(base).digest('hex'))}})}}
