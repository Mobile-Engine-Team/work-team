// Run on the executor computer against a disposable loopback API, never in Compose.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {observeNativeProcesses} from './v3/windows-online.mjs'

const [base, cliPath, mcPath, electronPath, toolsPath] = process.argv.slice(2)
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(
  cliPath && mcPath,
  'usage: node tests/online-native.mjs API WORKTEAM MC',
)
const live = process.env.WORKBENCH_TEST_LIVE_MODEL
const password = randomUUID()
const stamp = randomUUID().slice(0, 8),
  receipt = 'native-receipt-' + stamp
const home = await mkdtemp(join(tmpdir(), 'workteam-online-'))
let token,
  ws,
  pat,
  proc,
  app,
  page,
  hold = false,
  requests = 0
async function api(path, body, method = body ? 'POST' : 'GET', expected) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(90_000),
    method,
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: 'Bearer ' + token }),
      ...(ws && { 'x-workspace-id': ws }),
    },
    body: body && JSON.stringify(body),
  })
  if (expected) {
    assert.equal(response.status, expected, path)
    return
  }
  assert.ok(response.ok, `${method} ${path}: ${response.status}`)
  const text = await response.text()
  return text && JSON.parse(text)
}
const model = createServer(async (req, res) => {
  let src = ''
  for await (const chunk of req) src += chunk // synthetic prompts only; never log
  if (req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  requests++
  if (hold) return
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const body = JSON.parse(src)
  const skillTest = src.includes('skill-check-' + stamp)
  const bash = body.tools?.find((t) => t.function?.name === 'bash')
  if (skillTest && bash && !body.messages.some((m) => m.role === 'tool')) {
    const command = `workteam project create --title native-project-${stamp} && workteam issue create --title native-issue-${stamp}`
    for (const choice of [
      {
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'cli1',
              type: 'function',
              function: {
                name: 'bash',
                arguments: JSON.stringify({
                  command,
                  description: 'Create disposable project and issue',
                }),
              },
            },
          ],
        },
        finish_reason: null,
      },
      { delta: {}, finish_reason: 'tool_calls' },
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'cli',
            object: 'chat.completion.chunk',
            model: 'fixture',
            choices: [{ index: 0, ...choice }],
          }) +
          '\n\n',
      )
    res.end('data: [DONE]\n\n')
    return
  }
  const content = skillTest
    ? bash
      ? receipt
      : JSON.stringify({ kind: 'work', markdown: '' })
    : src.includes('native-view-test')
      ? JSON.stringify({ kind: 'view', markdown: '' })
      : src.includes('补充回归证据')
        ? JSON.stringify({
            schema_version: 1,
            changes: [
              {
                id: 'c1',
                kind: 'add',
                reason: 'test',
                node: {
                  id: 'new1',
                  title: 'review',
                  requirements: receipt,
                  position: { x: 360, y: 180 },
                },
              },
            ],
            questions: [],
          })
        : src.includes('Sidechat')
          ? 'side-' + receipt
          : JSON.stringify({ kind: 'chat', markdown: receipt })
  if (
    src.includes('native-view-test') &&
    src.includes('query_business') &&
    !src.includes('返回 {"kind"')
  ) {
    if (!JSON.parse(src).messages.some((m) => m.role === 'tool')) {
      const delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call1',
            type: 'function',
            function: {
              name: 'query_business',
              arguments: '{"source":"project"}',
            },
          },
        ],
      }
      for (const choice of [
        { delta, finish_reason: null },
        { delta: {}, finish_reason: 'tool_calls' },
      ])
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'pi',
              object: 'chat.completion.chunk',
              model: 'fixture',
              choices: [{ index: 0, ...choice }],
            }) +
            '\n\n',
        )
      res.end('data: [DONE]\n\n')
      return
    }
    const lines = [
      {
        type: 'plan',
        plan: {
          title: 'Native view',
          intent: 'native-view-test',
          layout: 'stack',
          sections: [{ id: 'reply', role: 'primary', surface: 'plain' }],
        },
      },
      {
        type: 'section',
        section: {
          id: 'reply',
          dataRefs: ['d1'],
          facts: [],
          surface: {
            catalogId: 'https://mobilework.local/catalog/answer/v1',
            components: [
              {
                id: 'root',
                component: 'RecordList',
                rows: { '@path': '/collections/d1' },
              },
            ],
          },
        },
      },
      { type: 'final', sections: ['reply'], limitations: [], followUps: [] },
    ]
    for (const line of lines) {
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'pi',
            object: 'chat.completion.chunk',
            model: 'fixture',
            choices: [
              {
                index: 0,
                delta: { content: JSON.stringify(line) + '\n' },
                finish_reason: null,
              },
            ],
          }) +
          '\n\n',
      )
      await sleep(900)
    }
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'pi',
          model: 'fixture',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        }) +
        '\n\n',
    )
    res.end('data: [DONE]\n\n')
    return
  }
  for (const choice of [
    { delta: { role: 'assistant', content } },
    { delta: {}, finish_reason: 'stop' },
  ]) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'test',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, ...choice }],
        }) +
        '\n\n',
    )
  }
  res.end('data: [DONE]\n\n')
})
try {
  await new Promise((ok) => model.listen(0, '127.0.0.1', ok))
  const executorModelEnv = live
    ? {
        WORKBENCH_WORK_USE_PRIVATE_MODEL: '0',
        MULTICA_LLM_DEFAULT_MODEL: '',
        MULTICA_LLM_API_KEY: '',
        MULTICA_LLM_BASE_URL: '',
      }
    : {
        WORKBENCH_WORK_USE_PRIVATE_MODEL: '1',
        MULTICA_LLM_DEFAULT_MODEL: 'fixture',
        MULTICA_LLM_API_KEY: 'fixture',
        MULTICA_LLM_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`,
      }
  const ready = await api('/readyz')
  assert.deepEqual(
    [ready.checks.db, ready.checks.migrations],
    ['ok', 'ok'],
    'database and migrations must be ready',
  )
  token = (
    await api('/auth/password/register', {
      username: 'native' + stamp,
      password,
    })
  ).token
  ws =
    (await api('/api/workspaces/'))[0]?.id ??
    (
      await api('/api/workspaces', {
        name: 'Native ' + stamp,
        slug: 'native-' + stamp,
      })
    ).id
  const work = (await api('/api/agents/')).find(
    (x) => x.system_key === 'mobilework',
  )
  assert.ok(
    work && !work.runtime_id,
    'fresh workspace must not invent an executor',
  )
  const chat = await api('/api/workbench/conversations', {
    title: 'Native acceptance',
  })
  const send = (id) => ({
    prompt: 'hello',
    requestId: id,
    conversationId: chat.id,
  })
  await api('/api/workbench/messages', send(randomUUID()), 'POST', 503)
  pat = await api('/api/tokens/', {
    name: 'Native acceptance',
    expires_in_days: 1,
  })
  const cfg = join(home, '.multica/profiles/accept')
  await mkdir(cfg, { recursive: true })
  await writeFile(
    join(cfg, 'config.json'),
    JSON.stringify({
      server_url: base,
      token: pat.token,
      workspaces_root: join(home, 'workspaces'),
    }),
    { mode: 0o600 },
  )
  const mc = resolve(mcPath)
  if (electronPath) {
    const { _electron } = await import('playwright')
    const manifest = join(home, 'installation.json'),
      desktop = join(home, 'a', 'desktop')
    await mkdir(desktop, { recursive: true })
    await writeFile(
      join(desktop, 'server.json'),
      JSON.stringify({ apiUrl: base }),
    )
    await writeFile(
      manifest,
      JSON.stringify({
        checkout: resolve('.'),
        node: process.execPath,
        runtime: home,
        portOffset: Number(process.env.WORKBENCH_TEST_PORT_OFFSET || 650),
        workteam: resolve(cliPath),
        tools: resolve(toolsPath),
      }),
    )
    app = await _electron.launch({
      executablePath: resolve(electronPath),
      args: [resolve('desktop')],
      env: {
        ...process.env,
        WORKBENCH_DEV_INSTALLATION: manifest,
        MULTICA_MC_PATH: mc,
        ...executorModelEnv,
      },
    })
    if(process.env.WORKBENCH_TEST_EVIDENCE)await observeNativeProcesses(app,process.env.WORKBENCH_TEST_EVIDENCE)
    page = await app.firstWindow()
    await page.getByPlaceholder('请输入账号').fill('native' + stamp)
    await page.getByPlaceholder('请输入密码').fill(password)
    await page.getByRole('button', { name: '账号密码登录' }).click()
  } else {
    proc = spawn(
      resolve(cliPath),
      [
        'daemon',
        'start',
        '--profile',
        'accept',
        '--foreground',
        '--no-auto-reload',
        '--no-auto-update',
        '--poll-interval',
        '1s',
      ],
      {
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          MULTICA_CONFIG_HOME: home,
          MULTICA_DAEMON_ID: randomUUID(),
          MULTICA_MC_PATH: mc,
          WORKBENCH_WORK_MC_PATH: mc,
          WORKBENCH_WORK_SESSIONS: join(home, 'sessions'),
          WORKBENCH_PRODUCT_HOME: home,
          ...executorModelEnv,
        },
      },
    )
  }
  let rt
  for (let i = 0; i < 120 && !rt; i++) {
    rt = (await api('/api/runtimes/')).find(
      (x) => x.provider === 'mc' && x.status === 'online',
    )
    if (!rt) await sleep(500)
  }
  assert.ok(rt, 'native mc runtime did not register')
  if (page && live) {
    const button = (scope, name) => scope.getByRole('button', {name, exact:true})
    const evidence = process.env.WORKBENCH_TEST_EVIDENCE
    const shot = async name => {
      if (!evidence) return
      await mkdir(evidence, {recursive:true})
      const output = join(evidence, name + '.png')
      try {
        await page.bringToFront()
        await page.screenshot({path:output, timeout:15000})
      } catch (error) {
        console.error('desktop evidence screenshot fallback:', name, error.message)
        await app.evaluate(async ({BrowserWindow}, path) => {
          const {writeFile} = await import('node:fs/promises')
          const window = BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
          if (!window) throw Error('no live BrowserWindow for screenshot')
          const image = await window.webContents.capturePage()
          await writeFile(path, image.toPNG())
        }, output)
      }
    }
    await button(page,'智能体').click()
    await page.locator('.directory-card').filter({has:page.getByRole('heading',{name:'Work',exact:true})}).click()
    await button(page,'设置').click()
    const dialog = page.getByRole('dialog').last()
    await dialog.getByRole('combobox',{name:'选择执行端'}).click()
    await page.getByRole('option',{name:/Mobile Coder/i}).first().click()
    await dialog.locator('.team-model-trigger').click()
    await page.locator('.team-model-options button').filter({hasText:live}).click()
    await button(dialog,'保存').click()
    await dialog.getByRole('alert').filter({hasText:'请先确认'}).waitFor()
    assert.equal((await api('/api/runtimes/')).find(x=>x.id===rt.id).visibility,'private')
    await shot('01-private-before-consent')
    await dialog.getByRole('checkbox',{name:/共享给整个工作区/}).check()
    await button(dialog,'保存').click()
    await dialog.waitFor({state:'hidden'})
    const saved=(await api('/api/agents/')).find(a=>a.id===work.id)
    assert.equal(saved.runtime_id,rt.id);assert.equal(saved.model,live)
    await button(page,'设置').click()
    for(const tab of ['环境变量','自定义参数','通用']) await button(dialog,tab).click()
    await shot('02-saved-settings');
    await button(dialog,'测试模型调用').click();await button(dialog,'测试模型调用').click()
    try {await dialog.getByText('模型调用通过',{exact:true}).waitFor({timeout:100000})}
    finally {await shot('02-work-model-probe');console.log('probe:',await dialog.locator('.team-probe-result').allTextContents())}
    await button(dialog,'完成').click();await button(dialog,'取消更改').click()
    await button(page,'发起对话').click()
    console.log('PASS: desktop Work settings, private binding consent, explicit model persisted, actual model probe')
  } else {
    await api('/api/runtimes/' + rt.id + '/', { visibility: 'public' }, 'PATCH')
    await api('/api/agents/' + work.id, { runtime_id: rt.id, runtime_mode: 'local' }, 'PUT')
  }
  if (page) {
    await page.reload()
    const input = page.locator('.wb-composer textarea')
    await input.fill(
      live ? `只回复 ${receipt}，不需要调用工具。` : 'hello from desktop',
    )
    await input.press('Enter')
    await page
      .getByText(receipt, { exact: true })
      .first()
      .waitFor({ timeout: 120000 })
    await page.reload()
    await page.getByText(receipt, { exact: true }).first().waitFor()
    console.log(
      'PASS: native desktop sign-in, automatic daemon registration, send, reload',
    )
  }
  if (live) {
    const liveTurn = async (prompt) => {
      if(page){
        await page.bringToFront();
        const input=page.locator('.wb-composer textarea');await input.fill(prompt);
        await page.waitForFunction(()=>{const button=document.querySelector('.wb-composer .wb-send');return button && !button.disabled});
        const submitted=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).searchParams.get('path')==='/api/workbench/messages');
        await input.press('Enter');const response=await submitted;assert.ok(response.ok());const {id:requestId}=await response.json();assert.ok(requestId);
        for(let n=0;n<240;n++){
          const row=await api('/api/workbench/messages/'+requestId);
          if(row.status!=='running'){assert.equal(row.status,'completed',row.error);return row}
          await sleep(1000)
        }
        throw Error('desktop Work turn did not complete')
      }
      const id = randomUUID()
      const conversation = await api('/api/workbench/conversations', {
        title: 'Live ' + stamp,
      })
      await api('/api/workbench/messages', {
        requestId: id,
        conversationId: conversation.id,
        prompt,
      })
      for (let n = 0; n < 230; n++) {
        const row = await api('/api/workbench/messages/' + id)
        if (row.status !== 'running') {
          assert.equal(row.status, 'completed', row.error)
          return row
        }
        await sleep(1000)
      }
      throw Error('live Work timed out')
    }
    const objectTitle = 'live-' + stamp
    await liveTurn(
      `请实际用 workteam CLI 创建一个项目和一项任务，两者标题都是 ${objectTitle}。不要只给方案。`,
    )
    const projects = await api('/api/projects/'),
      issues = await api('/api/issues/?q=' + objectTitle)
    assert.ok(
      (projects.projects ?? projects).some((p) => p.title === objectTitle),
    )
    assert.ok((issues.issues ?? issues).some((i) => i.title === objectTitle))
    console.log(
      'PASS: live signed-in MC created project and issue; independently read from API',
    )
    const v = await liveTurn(
      `请生成 A2UI 任务列表看板，展示任务 ${objectTitle}。`,
    )
    assert.equal(v.result.runtime, 'mc-a2ui')
    assert.equal(v.result.model, live)
    assert.ok(v.result.dynamic.complete)
    assert.ok(v.result.evidence.some((e) => e.title === objectTitle))
    let pin
    if(page){
      const preview=page.locator('#wb-view-preview');
      if(!await preview.isVisible()) await page.getByRole('button',{name:'在侧栏查看',exact:true}).last().click();
      await preview.getByRole('button',{name:'固定视图',exact:true}).click();
      await page.locator('.wb-pin-toolbar').waitFor();await page.reload();await page.locator('.wb-pin-toolbar').waitFor();
      pin=(await api('/api/workbench')).pins[0];assert.ok(pin);
      if(process.env.WORKBENCH_TEST_EVIDENCE)await page.screenshot({path:join(process.env.WORKBENCH_TEST_EVIDENCE,'03-live-board.png')});
    } else pin=await api('/api/workbench/pins', {messageId:v.id})
    const read = async () =>
      (await api('/api/workbench')).pins.find((p) => p.id === pin.id)
    const first = await read()
    if(page)await page.locator('.wb-pin-toolbar').getByRole('button',{name:'刷新',exact:true}).click();
    else await api('/api/workbench/pins/'+pin.id+'/refresh?force=1',{})
    let last
    for (let n = 0; n < 160; n++) {
      last = await read()
      if (last.status !== 'refreshing' && (last.revision>first.revision || last.error)) break
      await sleep(1000)
    }
    assert.equal(last.status, 'ready', last.error)
    assert.ok(last.revision > first.revision)
    assert.equal(last.result.runtime, 'mc-a2ui')
    assert.equal(last.result.model, live)
    assert.equal(requests, 0)
    console.log(
      'PASS: live A2UI bound persisted task, pin reopened and refreshed without fixture',
    )
  } else {
    for (let turn = 1; turn <= 2; turn++) {
      const id = randomUUID()
      await api('/api/workbench/messages', send(id))
      let row
      for (let i = 0; i < 150; i++) {
        row = await api('/api/workbench/messages/' + id)
        if (row.status !== 'running') break
        await sleep(900)
      }
      assert.equal(row.status, 'completed')
      assert.equal(row.result.markdown, receipt)
      assert.ok(requests >= turn)
      assert.equal(
        (await api('/api/workbench/messages/' + id)).result.markdown,
        receipt,
      )
    }
    const detail = '/api/workbench?conversation=' + chat.id
    const snapshot = (await api(detail)).messages
    const side = await api('/api/workbench/side-work', {
      kind: 'workbench',
      id: chat.id,
      prompt: 'side question',
    })
    assert.match(side.answer, new RegExp(receipt))
    assert.deepEqual((await api(detail)).messages, snapshot)
    console.log('PASS: private sidechat did not modify main history')
    const project = await api('/api/projects', {
        title: 'Online ' + stamp,
        description: 'acceptance',
      }),
      root = '/api/projects/' + project.id
    const { draft } = await api(root + '/blueprint/draft', {})
    const plan = root + '/planning-requests'
    const opts = {
      purpose: 'blueprint',
      agent_id: 'work',
      scope: 'add',
      expected_revision: draft.revision,
      request_id: randomUUID(),
      instructions: '补充回归证据',
      materials: 'acceptance',
    }
    const preview = await api(plan, { ...opts, preview: true })
    const submitted = await api(plan, {
      ...opts,
      input_hash: preview.input_hash,
    })
    let row
    for (let i = 0; i < 90; i++) {
      row = (await api(plan)).requests.find((r) => r.id === submitted.id)
      if (['succeeded', 'failed'].includes(row?.status)) break
      await sleep(900)
    }
    assert.equal(row.status, 'succeeded', row.error)
    console.log('PASS: Work blueprint suggestion')
    const room = await api('/api/workbench/rooms', {
      kind: 'group',
      title: 'Native room',
      agent_ids: [work.id],
    })
    const roomPath = '/api/workbench/rooms/' + room.id
    const mention = await api(roomPath + '/messages', {
      request_id: randomUUID(),
      content: '@Work native room test',
    })
    let reply
    for (let i = 0; i < 90; i++) {
      reply = (await api(roomPath)).messages.find(
        (m) => m.id === mention.id,
      )?.work
      if (['completed', 'failed'].includes(reply?.status)) break
      await sleep(900)
    }
    assert.equal(reply?.status, 'completed')
    assert.match(reply.answer, new RegExp(receipt))
    console.log('PASS: group @Work reply')
    if (process.env.MULTICA_WORKBENCH_PI_SCRIPT) {
      const id = randomUUID()
      await api('/api/workbench/messages', {
        ...send(id),
        prompt: 'native-view-test',
      })
      let partial = false,
        v
      for (let i = 0; i < 440; i++) {
        v = await api('/api/workbench/messages/' + id)
        if (v.status !== 'running') break
        if (v.result?.dynamic?.plan?.title === 'Native view') partial = true
        await sleep(400)
      }
      assert.equal(v.status, 'completed')
      assert.equal(v.result.runtime, 'pi@0.84.2')
      assert.equal(v.result.view.title, 'Native view')
      assert.ok(partial, 'missing streamed partial')
      const pin = await api('/api/workbench/pins', { messageId: id })
      const readPin = async () =>
        (await api('/api/workbench')).pins.find((p) => p.id === pin.id)
      const initial = await readPin()
      assert.equal(initial.result.view.title, 'Native view')
      await api('/api/workbench/pins/' + pin.id + '/refresh?force=1', {})
      let refreshed
      for (let i = 0; i < 240; i++) {
        refreshed = await readPin()
        if (refreshed.status !== 'refreshing') break
        await sleep(500)
      }
      assert.equal(refreshed.status, 'ready', refreshed.error)
      assert.ok(refreshed.revision > initial.revision)
      assert.equal(refreshed.result.runtime, 'pi@0.84.2')
      console.log(
        'PASS: saved board reopened and force-refreshed via native Pi',
      )
      console.log(
        'PASS: native Pi streamed and persisted a validated dynamic view',
      )
    }
    const skillChat = await api('/api/workbench/conversations', {
      title: 'CLI acceptance',
    })
    const skillId = randomUUID()
    await api('/api/workbench/messages', {
      conversationId: skillChat.id,
      requestId: skillId,
      prompt: 'skill-check-' + stamp,
    })
    let skillResult
    for (let i = 0; i < 140; i++) {
      skillResult = await api('/api/workbench/messages/' + skillId)
      if (skillResult.status !== 'running') break
      await sleep(900)
    }
    assert.equal(skillResult.status, 'completed', skillResult.error)
    const projects = await api('/api/projects/')
    const issues = await api('/api/issues/?q=native-issue-' + stamp)
    assert.ok(
      (projects.projects ?? projects).some(
        (p) => p.title === 'native-project-' + stamp,
      ),
      'Work tool did not persist project',
    )
    assert.ok(
      (issues.issues ?? issues).some(
        (i) => i.title === 'native-issue-' + stamp,
      ),
      'Work tool did not persist issue',
    )
    console.log(
      'PASS: Work -> native MC bash -> workteam CLI created project and issue, independently read back',
    )
    const before = requests
    hold = true
    const pending = randomUUID()
    await api('/api/workbench/messages', send(pending))
    for (let i = 0; i < 120 && before === requests; i++) await sleep(500)
    assert.ok(requests > before)
    await api('/api/workbench/messages/' + pending + '/cancel', {})
    assert.equal(
      (await api('/api/workbench/messages/' + pending)).status,
      'cancelled',
    )
    hold = false
    const oldToken = token
    token = (
      await api('/auth/password/register', {
        username: 'other' + stamp,
        password: randomUUID(),
      })
    ).token
    try {
      const denied = await fetch(base + '/api/workbench/messages/' + pending, {
        headers: { authorization: 'Bearer ' + token, 'x-workspace-id': ws },
      })
      assert.ok(
        [403, 404].includes(denied.status),
        'cross-workspace read must fail',
      )
    } finally {
      token = oldToken
    }
    console.log('PASS: cancellation, cross-workspace denial')
    console.log(
      'PASS: unbound Work refused, native daemon + MC, persisted reply and follow-up',
    )
  }
} finally {
  if (app) {
    await app.close()
    const { createHash } = await import('node:crypto')
    const server = createHash('sha256').update(base).digest('hex')
    const state = join(home, 'a/servers', server)
    const { execFileSync } = await import('node:child_process')
    execFileSync(process.execPath, ['packages/execution-bridge/stop.js'], {
      windowsHide: true,
      env: {
        ...process.env,
        WORKBENCH_STATE: state,
        WORKBENCH_WORKTEAM_BIN: resolve(cliPath),
        WORKBENCH_API: base,
      },
    })
  }
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const stopped = new Promise((r) => proc.once('exit', r))
    proc.kill()
    await stopped
  }
  model.closeAllConnections()
  model.close()
  try {
    if (pat) await api('/api/tokens/' + pat.id, undefined, 'DELETE')
  } finally {
    await rm(home, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 300,
    })
  }
}
