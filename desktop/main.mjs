import { app, nativeTheme, BrowserWindow, dialog, Menu, nativeImage, session, shell, Tray } from 'electron'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { accessSync, constants, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { windowsHost } from './windows-host.mjs'
import { promisify } from 'node:util'
import { installMenu } from './menu.mjs'
import { shouldKeepWindow } from './window-close.mjs'
import { createPersonalWorkController } from './personal-work.mjs'

// Personal MobileWork defaults to prod (same as historical `MOBILEWORK_ENV=prod pnpm
// dev`). `open -a` does not inherit shell env, so pin the default here; explicit
// MOBILEWORK_ENV=uat|prod|prd still wins when the process was launched with it.
{
  const raw = String(process.env.MOBILEWORK_ENV || '').trim().toLowerCase()
  if (raw === 'uat' || raw === 'test') process.env.MOBILEWORK_ENV = 'uat'
  else if (raw === 'prod' || raw === 'prd' || raw === 'production') process.env.MOBILEWORK_ENV = 'prod'
  else process.env.MOBILEWORK_ENV = 'prod'
}

nativeTheme.themeSource = 'light'
const exec = promisify(execFile)
const profile = process.argv.includes('--workbench-profile=b') ? 'b' : 'a'
const product = join(process.resourcesPath, 'product')
const installation = JSON.parse(readFileSync(!app.isPackaged && process.env.WORKBENCH_DEV_INSTALLATION || join(process.resourcesPath, 'installation.json'), 'utf8'))
const replay = process.argv.includes('--workbench-isolated-replay')
const checkout = installation.checkout
let base = join(app.getPath('appData'), 'DSH Team Workbench')
try {
  accessSync(installation.runtime, constants.W_OK | constants.X_OK)
  base = installation.runtime
} catch { /* A copied app on another account creates its own writable data. */ }
// An explicit replay can smoke-test a relocated release without sharing the
// installed app's data, sockets or ports. Production launches ignore these.
const replayRoot = !checkout && replay ? process.env.WORKBENCH_REPLAY_ROOT : undefined
const replayOffset = !checkout && replay ? process.env.WORKBENCH_PORT_OFFSET : undefined
if (replayRoot && !isAbsolute(replayRoot)) throw new Error('Replay data path must be absolute')
if (replayOffset && !/^[0-9]{1,4}$/.test(replayOffset)) throw new Error('Invalid replay port offset')
const runtime = checkout ? base : replay ? replayRoot || join(base, 'isolated-replay') : base
const profileDir = join(runtime, profile)
const data = join(profileDir, 'desktop')
const serverFile = join(data, 'server.json')
const FIXED_REMOTE_API = (process.env.WORKBENCH_REMOTE_API || 'https://api.multica.xymtop.com').trim().replace(/\/$/, '')
const testLab = replay || Boolean(installation.testLab)
const portOffset = installation.portOffset ?? Number(replayOffset || 0)
const origin = 'http://127.0.0.1:' + ((testLab ? 19116 : 19016) + (profile === 'a' ? 0 : 1) + portOffset)
if(process.platform!=='win32') process.umask(0o077)
await mkdir(data, { recursive: true })
app.setPath('userData', data)
app.commandLine.appendSwitch('lang', 'en-US')
app.setName('团队工作台')
app.setAboutPanelOptions({applicationName: 'MobileWork_公众版_DEV'})
let win, tray, broker, socketDir
let quitting = false
let ownedHost
let loading = false
let saveTimer
const boundsFile = join(data, 'window-state.json')
const personalWork = createPersonalWorkController({ getWindow: () => win, checkout })

function reveal() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

async function readRemoteApi() {
  // Always use the fixed collaboration API outside isolated test/replay (local Docker by default).
  if (!(testLab || replay)) return FIXED_REMOTE_API
  try {
    const value = JSON.parse(await readFile(serverFile, 'utf8')).apiUrl
    return typeof value === 'string' ? value.trim().replace(/\/$/, '') : FIXED_REMOTE_API
  } catch {
    return FIXED_REMOTE_API
  }
}

function validateRemoteApi(value) {
  if (!value) return ''
  let parsed
  try { parsed = new URL(value) } catch { throw new Error('invalid') }
  if (parsed.pathname !== '/' || !(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port)) || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('invalid')
  }
  return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, ''))
}

async function writeRemoteApi(apiUrl) {
  const tmp = serverFile + '.tmp'
  if (!apiUrl) {
    await rm(serverFile, { force: true })
    return
  }
  await writeFile(tmp, JSON.stringify({ apiUrl }, null, 2), { mode: 0o600 })
  await rename(tmp, serverFile)
}

async function promptRemoteApi(current) {
  if(process.platform==='win32') return new Promise(resolve=>{
    const form=new BrowserWindow({parent:win,modal:true,width:530,height:210,autoHideMenuBar:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}})
    let value=null;form.on('closed',()=>resolve(value));form.webContents.setWindowOpenHandler(()=>({action:'deny'}));form.webContents.on('will-navigate',(e,url)=>{e.preventDefault();const dest=new URL(url);if(dest.origin==='https://settings.invalid'){value=dest.searchParams.get('api');form.close()}})
    const safe=current.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');void form.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(`<meta charset="utf-8"><title>服务器地址</title><form action="https://settings.invalid" style="font:16px system-ui;padding:20px"><label>协作 API 根地址<input style="display:block;width:95%;margin:12px 0" autofocus name="api" placeholder="https://work.example.com" value="${safe}"></label><button>保存</button></form>`))
  })
  const script = [
    'try',
    `  set r to display dialog "请输入协作 API 根地址。留空则使用本机服务。" & return & "例如 https://work.example.com" default answer ${JSON.stringify(current || '')} buttons {"取消", "保存"} default button "保存" with title "服务器地址"`,
    '  return text returned of r',
    'on error number -128',
    '  return "__cancel__"',
    'end try',
  ].join('\n')
  const { stdout } = await exec('/usr/bin/osascript', ['-e', script])
  const text = stdout.trim()
  if (text === '__cancel__') return null
  return text
}

async function configureRemoteApi() {
  reveal()
  const current = await readRemoteApi()
  const next = await promptRemoteApi(current)
  if (next === null) return
  let apiUrl = ''
  try {
    apiUrl = validateRemoteApi(next.trim())
  } catch {
    await dialog.showMessageBox(win, {
      type: 'warning', title: '团队工作台', message: '服务器地址无效',
      detail: '请使用 http(s)://主机[:端口] 形式，例如 https://work.example.com。留空表示本机服务。',
      buttons: ['好'],
    })
    return
  }
  if (apiUrl) {
    try {
      const response = await fetch(apiUrl + '/health', { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error('health')
    } catch {
      const result = await dialog.showMessageBox(win, {
        type: 'warning', title: '团队工作台', message: '无法访问该 API 的 /health',
        detail: apiUrl + '\n仍要保存并尝试连接吗？',
        buttons: ['取消', '仍要保存'], defaultId: 0, cancelId: 0,
      })
      if (result.response !== 1) return
    }
  }
  if(process.platform==='win32'){if(ownedHost){await ownedHost.stopDaemons();await ownedHost.stop();ownedHost=null}await writeRemoteApi(apiUrl);await connect();return}
  // Restart local Host against the new target without touching business pages.
  try {
    await exec(installation.standalone ? join(product, 'libexec/python/bin/python3') : installation.python || '/usr/bin/python3',
      [join(checkout || product, 'scripts/local'), 'stop', profile], {
        env: launchEnv(current),
        timeout: 60000,
      })
    await exec(installation.standalone ? join(product, 'libexec/python/bin/python3') : installation.python || '/usr/bin/python3', [join(checkout || product, 'scripts/local'), 'stop', 'daemon-' + profile], {env: launchEnv(current), timeout: 60000})
  } catch { await dialog.showMessageBox(win, {message: '停止当前连接失败，未更改服务器地址。'}); return }
  await writeRemoteApi(apiUrl)
  await connect()
}

function launchEnv(remoteApi) {
  // Keep the user's interactive PATH so Multica can discover CLIs the same way
  // a terminal-launched daemon would (nvm/fnm/Homebrew prefixes included).
  const path = [installation.nodeDir, process.env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin'].filter(Boolean).join(':')
  return {
    HOME: app.getPath('home'),
    PATH: path,
    ...(process.env.SHELL ? { SHELL: process.env.SHELL } : {}),
    ...(checkout ? { WORKBENCH_NODE_DIR: installation.nodeDir, WORKBENCH_PG_BIN: installation.pgBin } : {}),
    WORKBENCH_RUNTIME: runtime,
    WORKBENCH_TEST_LAB: testLab ? '1' : '0',
    WORKBENCH_PORT_OFFSET: String(portOffset),
    ...(remoteApi ? { WORKBENCH_REMOTE_API: remoteApi } : {}),
    ...(!replay ? Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value?.trim() && (/^MULTICA_[A-Z0-9]+_(PATH|MODEL)$/.test(key) || key === 'MOBILE_CODER_CONFIG' || key === 'MULTICA_WORKBENCH_PI_SCRIPT')).map(([key, value]) => [key, value.trim()])) : {}),
    ...(replay && process.argv.includes('--workbench-work-mock') ? { MOBILEWORK_WORK_ADAPTER: 'mock' } : {}),
  }
}

async function connect() {
  if (loading) return
  loading = true
  try {
    const remoteApi = await readRemoteApi()
    if(process.platform==='win32'){if(!ownedHost)ownedHost=await windowsHost({checkout,installation,state:profileDir,profile,origin,api:validateRemoteApi(remoteApi)});await win.loadURL(ownedHost.entry);return}
    const args = [join(checkout || product, 'scripts/local'), 'start', profile]
    if (process.argv.includes('--workbench-fixture')) args.push('--fixture')
    await exec(installation.standalone ? join(product, 'libexec/python/bin/python3') : installation.python || '/usr/bin/python3', args, {
      env: launchEnv(remoteApi),
      timeout: 140000,
    })
    const entry = new URL((await readFile(join(profileDir, 'entry.private'), 'utf8')).trim())
    if (entry.origin !== origin || entry.pathname !== '/' || !entry.searchParams.has('token')) throw Error('entry')
    await win.loadURL(entry.href)
  } catch {
    const result = await dialog.showMessageBox(win, { type: 'error', title: '团队工作台',
      message: '无法连接工作台', detail: '请检查本机 Host、远程 API 地址与端口，或在菜单中重新设置服务器地址。\n' + join(runtime, 'logs'),
      buttons: ['重新连接', '服务器地址…', '退出'], defaultId: 0, cancelId: 2 })
    if (result.response === 0) setImmediate(connect)
    else if (result.response === 1) setImmediate(() => { void configureRemoteApi() })
    else app.quit()
  } finally { loading = false }
}

// Only this profile's Host can reach the socket in its private directory. The page never sees file paths.
async function startDialogBroker() {
  if(process.platform!=='win32') socketDir = await mkdtemp('/tmp/team-workbench-')
  const address = socketDir ? join(socketDir, 'dialogs.sock') : '\\\\.\\pipe\\work-team-'+randomUUID()
  broker = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/dialog') throw Error()
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 65536) throw Error()
      }
      const payload = JSON.parse(body)
      const { type, host, fingerprint } = payload
      let value
      if (type === 'personal-show') {
        value = await personalWork.show({
          checkout,
          bounds: payload.bounds,
          path: payload.path,
          chrome: payload.chrome,
          owner: payload.owner,
        })
        res.end(JSON.stringify(value))
        return
      }
      if (type === 'personal-hide') {
        value = personalWork.hide(payload.owner)
        res.end(JSON.stringify(value))
        return
      }
      if (type === 'personal-bounds') {
        value = personalWork.bounds(payload.bounds, payload.owner)
        res.end(JSON.stringify(value))
        return
      }
      if (type === 'personal-openwork') {
        value = await personalWork.openwork({ checkout })
        res.end(JSON.stringify(value))
        return
      }
      if (type === 'personal-diag') {
        value = await personalWork.diag()
        res.end(JSON.stringify(value))
        return
      }
      reveal()
      if (type === 'key' || type === 'model-auth') {
        const result = await dialog.showOpenDialog(win, type === 'key'
          ? { title: '选择 SSH 私钥', properties: ['openFile','showHiddenFiles'] }
          : { properties: ['openFile','showHiddenFiles'], filters: [{ name: 'Codex auth.json', extensions: ['json'] }] })
        value = result.canceled ? null : result.filePaths[0]
      } else if (type === 'directory') {
        const result = await dialog.showOpenDialog(win, {
          title: '选择项目工作目录',
          properties: ['openDirectory', 'createDirectory'],
        })
        value = result.canceled ? null : result.filePaths[0]
      } else if (type === 'trust' && typeof host === 'string' && typeof fingerprint === 'string') {
        const result = await dialog.showMessageBox(win, { type: 'question', title: '连接远程主机', message: '确认连接 ' + host + '？',
          detail: '请核对主机指纹：\n' + fingerprint + '\n确认后保存此指纹；指纹变化时将拒绝连接。',
          buttons: ['取消','信任并连接'], defaultId: 0, cancelId: 0 })
        value = result.response === 1
      } else throw Error()
      res.end(JSON.stringify(value))
    } catch { res.writeHead(400).end() }
  })
  await new Promise((resolve,reject) => broker.once('error',reject).listen(address,resolve))
  const tmp = join(data,'dialog-socket.tmp')
  await writeFile(tmp,address,{ mode: 0o600 })
  await rename(tmp,join(data,'dialog-socket'))
}
async function open() {
  let bounds = { width: 1180, height: 810 }
  try {
    const saved = JSON.parse(await readFile(boundsFile,'utf8'))
    if (Number.isFinite(saved.width) && Number.isFinite(saved.height) && saved.width >= 700 && saved.height >= 520) bounds = saved
  } catch {}
  win = new BrowserWindow({ ...bounds, minWidth: 700, minHeight: 520, useContentSize: true,
    title: '团队工作台' + (profile === 'b' ? ' B' : ''), titleBarStyle: process.platform==='win32'?'default':'hidden', show: true,
    webPreferences: { preload: join(app.getAppPath(), 'resources-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  win.on('page-title-updated', event => event.preventDefault())
  const persist = () => {
    if (quitting || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return
    clearTimeout(saveTimer)
    const bounds = win.getContentBounds()
    saveTimer = setTimeout(() => writeFile(boundsFile,JSON.stringify(bounds)).catch(() => {}),200)
  }
  win.on('resize',persist).on('move',persist)
  win.on('close', event => {
    if (shouldKeepWindow(profileDir, { quitting, hasTray: Boolean(tray) })) {
      event.preventDefault()
      win.hide()
    }
  })
  win.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault() })
  win.webContents.setWindowOpenHandler(({ url }) => {
    try { if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) void shell.openExternal(url) } catch {}
    return {action:'deny'}
  })
  const icon = nativeImage.createFromPath(join(process.resourcesPath,'tray.png')).resize({width:18,height:18})
  if (!icon.isEmpty()) {
    tray = new Tray(icon)
    tray.setToolTip('团队工作台')
    tray.setContextMenu(Menu.buildFromTemplate([{label:'显示主窗口', click:reveal},{type:'separator'},{label:'退出',click:() => app.quit()}]))
    tray.on('click',reveal)
  }
  installMenu(reveal, command => {
    if (command === 'server') {
      void configureRemoteApi()
      return
    }
    win.webContents.send('workbench:native-menu', command)
  })
  await startDialogBroker()
  // Isolated replay/test starts must not reuse a prior login cookie.
  if (testLab || replay) {
    await session.defaultSession.cookies.remove(origin + '/api/workbench', 'team_workbench_' + profile)
  }
  await connect()
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, argv) => {
    reveal()
    // Dev watch rebuilds Host plugins, then re-opens this app with --workbench-reload.
    if (argv.includes('--workbench-reload')) void connect()
  })
  app.on('activate',reveal)
  app.on('before-quit',() => { quitting = true; broker?.close();void ownedHost?.stop();void personalWork.dispose() })
  app.on('will-quit',() => { if (socketDir) void rm(socketDir,{recursive:true,force:true}) })
  app.on('window-all-closed',() => app.quit())
  app.whenReady().then(open).catch(() => {
    dialog.showErrorBox('团队工作台','无法打开本机工作台，请检查客户端资料目录。')
    app.quit()
  })
}
