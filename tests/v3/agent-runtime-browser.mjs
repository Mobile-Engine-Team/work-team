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
        assert.ok(JSON.stringify(body.messages).includes(query));
        requests++;
        res.writeHead(200, {'Content-Type':'text/event-stream'});
        const output = `**${answer}**\n\n- 通过 Multica 本机执行端返回。`;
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
  const page = await browser.newPage({viewport:{width:1440,height:900}});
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
  await button('创建智能体',dialog).click();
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
    assert.equal(await markdown.locator('li').getByText('通过 Multica 本机执行端返回。',{exact:true}).count(),1);
    assert.equal(requests,1);
  }
  await page.reload();
  await reply.waitFor();
  await page.screenshot({path:resolve(out,mobile ? 'conversation-agent-mobile-coder.png' : 'conversation-agent-codex-fixture.png')});
  console.log(mobile
    ? 'PASS Mobile Coder 原生注册、创建智能体、真实 CLI 私聊 Markdown 回执、重载持久化（回环模型）'
    : 'PASS Multica 注册本机 Codex、私聊 Markdown、CLI 协议进程回传、重载持久化（执行器 Fixture）');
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
