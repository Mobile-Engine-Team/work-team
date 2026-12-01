// Use disposable scripts/local Host B with --fixture for Codex, or
// MW_V3_VERIFY_MOBILE_CODER=1 with Host B stopped, API in normal mode, and
// WORKBENCH_TEST_MC_BINARY pointing to a trusted native Mobile Coder binary.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, resolve } from 'node:path';
import { chromium } from 'playwright';

assert.equal(process.env.WORKBENCH_TEST_LAB, '1');
const runtime = process.env.WORKBENCH_RUNTIME;
assert.ok(runtime);
const mobile = process.env.MW_V3_VERIFY_MOBILE_CODER === '1';
const engine = mobile ? /Mobile Coder/i : /Codex/i;
assert.equal(JSON.parse(await readFile(resolve(runtime,'api-model-mode.json'),'utf8')).replay,!mobile);
const out = resolve(process.env.MW_V3_EVIDENCE || '.local/v3-agent-runtime');
await mkdir(out, {recursive:true});
const stamp = randomUUID().slice(0,8);
const model = 'native-agent-e2e';
const provider = 'loopback';
const query = `核对 ${mobile ? 'Mobile Coder' : 'Codex'} 私聊回执`;
const answer = 'Mobile Coder 原生执行回执';
let modelServer;
let modelDir;
let browser;
let page;
let stopHost;
let requests = 0;
let stopDaemon;
try {
  if (mobile) {
    const binary = process.env.WORKBENCH_TEST_MC_BINARY;
    assert.ok(isAbsolute(runtime));
    assert.ok(binary && isAbsolute(binary), 'set WORKBENCH_TEST_MC_BINARY to the native binary');
    const local = (args, env = process.env) => execFileSync('./scripts/local', args, { env, encoding:'utf8' });
    assert.match(local(['status']), /^b +\d+ stopped$/m, 'uses disposable Host B and must start it itself');
    modelServer = createServer(async (req,res) => {
      try {
        assert.equal(req.url,'/v1/chat/completions');
        assert.equal(req.headers.authorization, 'Bearer isolated-loopback-key');
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw);
        assert.equal(body.model,model);
        if(!JSON.stringify(body.messages).includes(query))await writeFile(resolve(out,'unexpected-model-request.json'),JSON.stringify(body.messages,null,2));
        assert.ok(JSON.stringify(body.messages).includes(query));
        requests++;
        res.writeHead(200, {'Content-Type':'text/event-stream'});
        const output = `**${answer}**\n\n- 通过 work team 本机执行端返回。`;
        for (const [delta, finish_reason] of [[{role:'assistant'},null],[{content:output},null],[{},'stop']]) {
          res.write('data: '+JSON.stringify({id:'agent-e2e',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
        }
        res.end('data: [DONE]\n\n');
      } catch (error) {
        console.error(error);
        res.writeHead(400).end();
      }
    });
    await new Promise((done,reject) => {
      modelServer.once('error',reject);
      modelServer.listen(0,'127.0.0.1',done);
    });
    modelDir = await mkdtemp(resolve(runtime,'mobile-agent-e2e-'));
    const config = resolve(modelDir,'mobile-coder.json');
    await writeFile(config,JSON.stringify({
      autoupdate:false,share:'disabled', model:`${provider}/${model}`, small_model:`${provider}/${model}`,
      enabled_providers:[provider],
      agent:{title:{disable:true},summary:{disable:true}},
      memory:{auto_extract:false,auto_recall:false,auto_dream:false,session_memory:false},
      provider:{[provider]:{ name:'Local agent test', npm:'@ai-sdk/openai-compatible',
        options:{baseURL:`http://127.0.0.1:${modelServer.address().port}/v1`,apiKey:'isolated-loopback-key'},
        models:{[model]:{name:model}} }}
    }),{mode:0o600,flag:'wx'});
    stopHost = () => local(['stop','b']);
    local(['start','b'],{...process.env, MULTICA_MC_PATH:binary, MULTICA_MC_MODEL:`${provider}/${model}`, MOBILE_CODER_CONFIG:config});
  }
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {channel:'chrome'});
  page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(18000);
  const button = (name, root = page) => root.getByRole('button', {name, exact:true});
  const directory = page.getByRole('region',{name:'运行时目录'});
  const addRuntime = directory.locator('summary[aria-label="添加运行时"]');
  const stop = button('停用本机执行端');
  const openRuntime = () => button('协作空间',page.locator('.wb-sidebar')).click();
  const machine = directory.locator('.rt-machine-row').filter({has:page.locator('.rt-local-tag')});
  await page.goto((await readFile(resolve(runtime,'b/entry.private'),'utf8')).trim());
  await button('没有账号？注册账号').click();
  await page.getByRole('textbox',{name:'账号',exact:true}).fill((mobile ? 'mobileqa' : 'codexqa')+stamp);
  const password = randomUUID();
  await page.getByLabel('密码',{exact:true}).fill(password);
  await page.getByLabel('确认密码',{exact:true}).fill(password);
  await button('注册并登录').click();
  await page.getByRole('combobox',{name:'工作区',exact:true}).click();
  await button('新建演示工作区').click();
  await page.getByRole('heading',{name:'移动端弱网上传',exact:true}).waitFor();
  await openRuntime();
  assert.equal(await directory.getByText('演示文本模型',{exact:true}).count(),0);
  await addRuntime.click();
  await button('启用本机执行端').click();
  stopDaemon = async () => {
    if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
    if (!(await stop.isVisible())) {
      await openRuntime();
      if (await machine.isVisible()) await machine.click();
      else if (await addRuntime.isVisible()) await addRuntime.click();
    }
    if (await stop.isVisible()) {
      const pending = page.waitForResponse(r => r.url().endsWith('/api/workbench/desktop') && r.request().postDataJSON()?.action === 'team:stopDaemon');
      await stop.click();
      assert.equal((await (await pending).json()).state,'stopped');
    }
  };
  await machine.click({timeout:60000});
  await stop.waitFor({timeout:45000});
  await directory.locator('.team-cli-row').filter({hasText:engine}).first().waitFor({timeout:45000});
  await page.screenshot({path:resolve(out,mobile ? 'runtime-mobile-coder.png' : 'runtime-codex-fixture.png')});
  await button('智能体',page.locator('.wb-sidebar')).click();
  await button('创建智能体').first().click();
  const dialog = page.getByRole('dialog').last();
  await dialog.getByRole('radio',{name:engine}).first().check();
  if (mobile) await page.screenshot({path:resolve(out,'agent-runtime-mobile-coder.png')});
  await button('下一步',dialog).click();
  const name = '私聊执行验收 '+stamp;
  await dialog.getByRole('textbox',{name:'名称',exact:true}).fill(name);
  const createdResponse=page.waitForResponse(r=>new URL(r.url()).searchParams.get('path')==='/api/agents' && r.request().method()==='POST');
  await button('创建智能体',dialog).click();
  const created=await createdResponse;
  const agent=await created.json();
  const workspace=agent.workspace_id || created.request().postDataJSON()?.workspace_id || (await created.request().allHeaders())['x-workspace-id'];
  assert.ok(agent.id && workspace);
  const call=async(path,body)=>page.evaluate(async({workspace,path,body})=>{
    const response=await fetch('/api/workbench/transport?path='+encodeURIComponent('/api'+path),{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Workspace-ID':workspace},body:body===undefined?undefined:JSON.stringify(body)});
    if(!response.ok)throw Error(path+': '+response.status+' '+await response.text());
    return response.json();
  },{workspace,path,body});
  await button('查看智能体',dialog).click();
  await button('发起对话').click();
  const chat = page.locator('.v3-agent-chat');
  const input = chat.getByRole('textbox',{name:'会话消息'});
  await input.fill(`**${query}**\n\n- 保留列表格式`);
  await button('发送消息',chat).click();
  const markdown = chat.locator('.v3-chat-message .team-prose');
  const reply = mobile ? markdown.locator('strong').getByText(answer,{exact:true}) : chat.getByText('WORKBENCH_FIXTURE_OK',{exact:true});
  try {
    await reply.waitFor({timeout:90000});
  } catch (error) {
    if (await chat.isVisible()) console.error((await chat.innerText()).slice(-2000));
    throw error;
  }
  assert.equal(await markdown.locator('strong').getByText(query,{exact:true}).count(),1);
  assert.equal(await markdown.locator('li').getByText('保留列表格式',{exact:true}).count(),1);
  if (mobile) {
    assert.equal(await markdown.locator('li').getByText('通过 work team 本机执行端返回。',{exact:true}).count(),1);
    assert.equal(requests,1);
  }
  await page.reload();
  await reply.waitFor();
  await page.screenshot({path:resolve(out,mobile ? 'conversation-agent-mobile-coder.png' : 'conversation-agent-codex-fixture.png')});
  if(mobile){
    // Picking a target only edits the home draft; sending creates the private
    // session and delivers its first message through the native daemon.
    await button('新建').click();
    const home=page.locator('.wb-composer textarea');
    const homeURL=page.url();
    let creations=0;
    let dropped=false;
    const attempts=[];
    const loseReceipt=async route=>{
      const request=route.request(),path=new URL(request.url()).searchParams.get('path')||'';
      if(request.method()==='POST' && /^\/api\/chat\/sessions\/[^/]+\/messages$/.test(path)){
        attempts.push(request.postDataJSON());
        if(!dropped){dropped=true;await route.fetch();await route.abort('failed');return;}
      }
      await route.continue();
    };
    const track=request=>{if(request.method()==='POST' && /\/api\/(chat\/sessions|workbench\/rooms)$/.test(new URL(request.url()).searchParams.get('path')||''))creations++;};
    page.on('request',track);
    await home.fill('@私聊执行');
    await page.getByRole('option',{name:name+' · 智能体',exact:true}).waitFor();
    await home.press('Enter');
    assert.equal(page.url(),homeURL);
    assert.equal(creations,0);
    assert.equal(await home.inputValue(),'@'+name+' ');
    await home.pressSequentially(query);
    assert.equal(await page.getByRole('listbox',{name:'选择伙伴'}).count(),0);
    await page.locator('.wb-composer input[type=file]').setInputFiles({name:'原生验收.txt',mimeType:'text/plain',buffer:Buffer.from('验证重试保留附件关联')});
    await page.route('**/api/workbench/transport?*',loseReceipt);
    await home.press('Enter');
    await page.getByRole('alert').first().waitFor();
    assert.equal(page.url(),homeURL);
    assert.equal(await home.inputValue(),'@'+name+' '+query);
    await page.waitForFunction(()=>!document.querySelector('.wb-send')?.disabled);
    await home.press('Enter');
    await reply.waitFor({timeout:90000});
    await page.unroute('**/api/workbench/transport?*',loseReceipt);
    assert.equal(creations,1);
    assert.equal(attempts.length,2);
    assert.deepEqual(attempts[0],attempts[1],'lost receipts must reuse the same message key and attachment IDs');
    assert.equal(attempts[0].attachment_ids.length,1);
    page.off('request',track);
    assert.equal(requests,2);

    const squad=await call('/squads',{name:'原生验收小队 '+stamp,leader_id:agent.id,description:'原生任务和会话调度验收'});
    const issue=await call('/issues',{title:query+' · 任务提及',description:'核对任务里的原生智能体及小队调用。',status:'todo'});
    const team=page.url().split('#')[0]+'#/team/';
    const workspaces=await call('/workspaces');
    const list=Array.isArray(workspaces)?workspaces:workspaces.workspaces;
    const slug=list.find(w=>w.id===workspace).slug;
    await page.goto(team+slug+'/issue/'+issue.id);
    const tabs=page.getByRole('navigation',{name:'任务内容'});
    await tabs.getByRole('button',{name:/^子任务/}).click();
    await button('添加子任务').click();
    const childDialog=page.getByRole('dialog').last();
    await childDialog.locator('.team-draft-fields input').first().fill('子任务关联验收 '+stamp);
    const childResponse=page.waitForResponse(r=>new URL(r.url()).searchParams.get('path')==='/api/issues' && r.request().method()==='POST');
    await button('创建任务',childDialog).click();
    const child=await (await childResponse).json();
    assert.equal((await call('/issues/'+child.id)).parent_issue_id,issue.id);
    await page.locator('.v3-task-children').getByRole('button',{name:'子任务关联验收 '+stamp,exact:true}).waitFor();
    await tabs.getByRole('button',{name:/^动态/}).click();
    const comment=page.locator('.v3-fixed-comment');
    const editor=comment.locator('[contenteditable=true]');
    const history=page.locator('.v3-issue-scroll');
    const submitMention=async(label,type)=>{
      await editor.fill('@'+label.slice(0,4));
      const option=page.getByRole('option').filter({hasText:label});
      await option.waitFor();
      await editor.press('Enter');
      assert.equal(await comment.locator('.team-mention').innerText(),'@'+label);
      assert.equal(await page.getByRole('option').count(),0);
      await editor.pressSequentially(' '+query+' · '+type);
      const pending=page.waitForResponse(r=>(new URL(r.url()).searchParams.get('path')||'').endsWith('/issues/'+issue.id+'/comments') && r.request().method()==='POST');
      await editor.press('ControlOrMeta+Enter');
      const response=await pending;
      assert.equal(response.status(),201);
      const body=await response.json();
      assert.ok(body.trigger_outcomes.some(outcome=>outcome.status==='queued'),JSON.stringify(body.trigger_outcomes));
      await page.waitForFunction(expected=>document.querySelectorAll('.v3-issue-scroll .team-prose strong').length>=expected,type==='智能体'?1:2,{timeout:90000});
      await history.locator('.team-comment-entry').filter({hasText:answer}).nth(type==='智能体'?0:1).waitFor({timeout:90000});
      const comments=await call('/issues/'+issue.id+'/comments');
      assert.equal(comments.filter(c=>c.author_id===agent.id).length,type==='智能体'?1:2);
    };
    await submitMention(name,'智能体');
    await submitMention(squad.name,'小队');
    assert.equal(requests,4);
    await page.reload();
    const delivered=history.locator('.team-comment-entry').filter({hasText:answer}).last();
    await delivered.waitFor();
    const trace=delivered.locator('.v3-comment-execution');
    await trace.locator('summary').click();
    assert.equal(await trace.locator('li').count(),3);
    await trace.getByText('开始执行',{exact:true}).waitFor();
    await delivered.scrollIntoViewIfNeeded();
    await page.screenshot({path:resolve(out,'task-native-agent-and-squad.png')});

    await button('新建').click();
    const squadHomeURL=page.url();
    await home.fill('@原生验收小队');
    await page.getByRole('option',{name:squad.name+' · 小队',exact:true}).click();
    assert.equal(page.url(),squadHomeURL);
    await home.pressSequentially(query);
    assert.equal(await home.inputValue(),'@'+squad.name+' '+query);
    await home.press('Enter');
    await page.locator('.room-history .team-prose strong').getByText(answer,{exact:true}).waitFor({timeout:90000});
    assert.equal(requests,5);
    const ownMessage=page.locator('.room-mine').last();
    const agentReply=page.locator('.room-agent-reply').last();
    assert.ok((await agentReply.boundingBox()).x<(await ownMessage.locator('.room-message-payload').boundingBox()).x);
    await page.screenshot({path:resolve(out,'home-squad-native-response.png')});
    // The original demo agents have no runtime binding. A sole owned online
    // Mobile Coder endpoint should be bound on Send, then execute normally.
    const demo=(await call('/agents?workspace_id='+workspace)).find(a=>a.name==='交付整理助手');
    assert.ok(!demo.runtime_id);
    await button('新建').click();
    await home.fill('@交付整理');
    await page.getByRole('option',{name:'交付整理助手 · 智能体',exact:true}).click();
    assert.ok(!(await call('/agents/'+demo.id)).runtime_id);
    await home.pressSequentially(query);
    await home.press('Enter');
    await reply.waitFor({timeout:90000});
    assert.ok((await call('/agents/'+demo.id)).runtime_id);
    assert.equal(requests,6);
    const seededPrivateURL=page.url();
    const agentDraft=page.getByRole('textbox',{name:'会话消息',exact:true});
    await agentDraft.fill('@原生验收小队');
    await page.getByRole('option',{name:squad.name+' · 小队',exact:true}).click();
    assert.equal(page.url(),seededPrivateURL,'selection in an agent chat only edits its draft');
    await page.locator('.v3-agent-chat input[type=file]').setInputFiles({name:'协作附件.txt',mimeType:'text/plain',buffer:Buffer.from('新建协作时只转交本次草稿附件')});
    await page.locator('.team-draft-files .team-file-chip').filter({hasText:'协作附件.txt'}).waitFor();
    await agentDraft.pressSequentially(query);
    await page.waitForFunction(()=>!document.querySelector('.agent-chat-send')?.disabled);
    const collaboration=page.waitForResponse(r=>new URL(r.url()).searchParams.get('path')==='/api/workbench/rooms'&&r.request().method()==='POST');
    await agentDraft.press('Enter');
    const collaborationResult=await collaboration;
    assert.equal(collaborationResult.status(),201,await collaborationResult.text());
    await page.locator('.room-history .team-prose strong').getByText(answer,{exact:true}).waitFor({timeout:90000});
    assert.notEqual(page.url(),seededPrivateURL);
    assert.equal(await page.locator('.room-mine .team-prose').count(),1,'new collaboration does not expose prior private messages');
    await page.locator('.room-mine .room-file').filter({hasText:'协作附件.txt'}).waitFor();
    assert.equal(requests,7);
    await page.screenshot({path:resolve(out,'private-agent-mention-squad.png')});

    console.log('PASS 首页选择智能体/小队只改草稿，发送后创建会话；任务 @智能体/@小队真实 CLI 回执、评论持久化（回环模型）');
  }
  console.log(mobile
    ? 'PASS Mobile Coder 原生注册、创建智能体、真实 CLI 私聊 Markdown 回执、重载持久化（回环模型）'
    : 'PASS work team 注册本机 Codex、私聊 Markdown、CLI 协议进程回传、重载持久化（执行器 Fixture）');
} catch(error) {
  if(page&&!page.isClosed()){
    await page.screenshot({path:resolve(out,'failure.png')}).catch(()=>{});
    console.error('Current UI:',(await page.locator('main').innerText().catch(()=>'' )).slice(-2500));
  }
  throw error;
} finally {
  try { await stopDaemon?.(); } catch (error) { console.warn('隔离执行端未从页面停止：',error.message); }
  try { await browser?.close(); } finally {
    try { stopHost?.(); } finally {
      modelServer?.closeAllConnections();
      modelServer?.close();
      if (modelDir) await rm(modelDir,{recursive:true,force:true});
    }
  }
}
