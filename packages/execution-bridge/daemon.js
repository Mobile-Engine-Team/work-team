import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join, dirname, delimiter } from 'node:path'
import { createTeamModelAuth } from './team-model-auth.js'
import { createTeamPersonal } from './team-personal.js'
import { productHome, productPiAgentDir, productShellEnv, productXdgEnv } from './product-runtime-env.js'
import { discoverMulticaExecutorEnv, mergeProductPath } from './multica-discover.js'
import { nativeDialog } from './dialogs.js'
import { promisify } from 'node:util'
import { WorkbenchError, id, upstream } from '@team-workbench/multica-host/service'

const exec = promisify(execFile)
const inactive = 'disabled-executor'
const blocked = ['ANTIGRAVITY', 'CLAUDE', 'CODEARTS', 'CODEBUDDY', 'COPILOT', 'CURSOR', 'DEVECO',
  'DEVIN', 'DIM', 'DSH', 'GROK', 'HERMES', 'KIMI', 'KIRO', 'MCODE', 'MC', 'MUSE', 'OPENCLAW',
  'OPENCODE', 'OMP', 'PI', 'QODERCLICN', 'QODER', 'QWENPAW', 'QWEN', 'REASONIX', 'TRAECLI', 'ZCODE', 'ZEROCLAW']
const identityPath = directory => join(directory, 'identity.json')
const profileName = identity => identity.profile || 'workbench'
const configPath = (directory, identity) => join(directory, '.multica', 'profiles', profileName(identity), 'config.json')
const credentialPath = directory => join(directory, 'credential.json')
const binary = () => process.env.WORKBENCH_WORKTEAM_BIN || process.env.WORKBENCH_MULTICA_BIN
const fixture = () => process.env.WORKBENCH_FIXTURE
const origin = () => process.env.WORKBENCH_API
const managedPi = () => process.env.WORKBENCH_MANAGED_PI

async function read(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function remove(file) {
  await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error })
}

async function save(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp'
  await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  await rename(temp, file)
}

function cliEnv(directory, identity) {
  const replay = process.env.WORKBENCH_ENROLL_FIXTURE === '1'
  const cliBin = binary()
  const home = productHome()
  const pathDirs = replay
    ? '/usr/bin:/bin:/usr/sbin:/sbin'
    : mergeProductPath([cliBin ? dirname(cliBin) : '', process.env.PATH].filter(Boolean).join(delimiter), home)
  const env = {
    HOME: directory, USERPROFILE: directory, MULTICA_CONFIG_HOME: directory,
    ...(process.platform === 'win32' ? Object.fromEntries(['SystemRoot','ComSpec','PATHEXT','TEMP','TMP','LOCALAPPDATA','APPDATA'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])) : {}),
    PATH: pathDirs,
    ...productShellEnv(), TMPDIR: process.env.TMPDIR,
    // Prefer the signed-in Codex Desktop home so auth/skills match Multica.
    CODEX_HOME: join(home, '.codex'),
    MULTICA_DAEMON_ID: identity.daemonId, MULTICA_LAUNCHED_BY: 'team-workbench',
    MULTICA_DAEMON_AUTO_UPDATE: 'false', MULTICA_DAEMON_AUTO_RELOAD: 'false', DO_NOT_TRACK: '1',
  }
  if (replay) {
    env.CODEX_HOME = join(directory, '.codex')
    for (const provider of blocked) env['MULTICA_' + provider + '_PATH'] = join(directory, inactive)
    for (const provider of ['CLAUDE','OPENCODE','PI']) {
      env['MULTICA_' + provider + '_PATH'] = join(dirname(fixture()), 'fixture-cli')
    }
    Object.assign(env, {
      MULTICA_CODEX_PATH: fixture(), MULTICA_CODEX_MODEL: 'workbench-fixture',
      MULTICA_AGENT_RUNTIME_NAME: 'Workbench Fixture', MULTICA_DAEMON_DEVICE_NAME: 'Workbench Fixture',
    })
  } else {
    // Keep daemon state under the isolated HOME, but discover Multica executors
    // from the real user home/PATH the same way Multica's Desktop fallbacks do.
    Object.assign(env, productXdgEnv(home), { WORKBENCH_PRODUCT_HOME: home, WORKBENCH_WORKTEAM_PATH: cliBin, WORKBENCH_WORK_SESSIONS: process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || home, 'WorkTeam', 'sessions', createHash('sha256').update(directory).digest('hex').slice(0, 24))
      : join(directory, 'work-sessions') })
    for (const [key, value] of Object.entries(process.env)) {
      if (!value?.trim()) continue
      if (/^MULTICA_[A-Z0-9]+_(PATH|MODEL)$/.test(key) || key === 'MOBILE_CODER_CONFIG') env[key] = value.trim()
    }
    Object.assign(env, discoverMulticaExecutorEnv({ home, env: process.env }))
    for (const key of ['WORKBENCH_WORK_USE_PRIVATE_MODEL','MULTICA_WORKBENCH_PI_SCRIPT','MULTICA_LLM_API_KEY','MULTICA_LLM_BASE_URL','MULTICA_LLM_DEFAULT_MODEL','MULTICA_WORKBENCH_DIAGNOSTICS_DIR','WORKBENCH_PROJECT_WORKDIRS']) if (process.env[key]) env[key]=process.env[key]
    if (env.MULTICA_MC_PATH) env.WORKBENCH_WORK_MC_PATH = env.MULTICA_MC_PATH
    env.MOBILE_CODER_DISABLE_AUTOUPDATE = '1'
    if (managedPi()) Object.assign(env, {
      MULTICA_PI_PATH: managedPi(),
      PI_CODING_AGENT_DIR: productPiAgentDir(home),
    })
  }
  return env
}

async function cli(directory, identity, args) {
  const env = cliEnv(directory, identity)
  try {
    const { stdout } = await exec(binary(), ['daemon', ...args, '--profile', profileName(identity)],
      { env, cwd: directory, timeout: 65_000, maxBuffer: 1024 * 1024 })
    return stdout
  } catch {
    throw new WorkbenchError(503, '本机执行端命令未能完成。请检查本产品的执行端日志后刷新。')
  }
}

async function state(directory, identity, includeDiagnostics = false) {
  const cliAvailable = includeDiagnostics && !!binary() && await access(binary(), constants.X_OK).then(() => true, () => false)
  const diagnostics = includeDiagnostics ? { cliAvailable, serverUrl: origin() ? new URL(origin()).origin : undefined } : undefined
  if (!identity) return { state: 'stopped', diagnostics }
  if (includeDiagnostics && !cliAvailable) return { state: 'unavailable', daemonId: identity.daemonId, diagnostics }
  const health = JSON.parse(await cli(directory, identity, ['status', '--output', 'json']))
  // A stopped profile may report another profile on its assigned health port.
  // Never stop that process; only active identities must match this profile.
  if (['running', 'starting'].includes(health.status) && (health.port_conflict ||
      (health.daemon_id !== identity.daemonId || health.launched_by !== 'team-workbench' ||
       health.server_url !== identity.origin || health.profile !== profileName(identity)))) {
    throw new WorkbenchError(409, '本机执行端身份或端口冲突。')
  }
  return {
    state: health.status, daemonId: identity.daemonId,
    diagnostics: diagnostics && {
      ...diagnostics, profile: profileName(identity),
      cliVersion: typeof health.cli_version === 'string' ? health.cli_version : undefined,
      deviceName: typeof health.device_name === 'string' ? health.device_name : undefined,
      uptime: typeof health.uptime === 'string' ? health.uptime : undefined,
      pid: Number.isSafeInteger(health.pid) && health.pid > 0 ? health.pid : undefined,
      workspaceCount: Array.isArray(health.workspaces) ? health.workspaces.length : undefined,
    },
  }
}

// The same device log can include commands and conversation payloads. Expose
// only exact daemon lifecycle event names, without their free-form attributes.
const lifecycleMessages = new Map([
  ['starting daemon','启动守护进程'], ['daemon config resolved','已读取执行端配置'],
  ['authenticated','身份验证成功'], ['health server listening','健康检查服务已启动'],
  ['register response','收到注册回执'], ['registered runtimes','运行时注册完成'],
  ['heartbeat: pending actions','收到心跳响应'], ['deregistering runtimes on shutdown','正在注销运行时'],
  ['deregistered runtimes','运行时注销完成'], ['daemon main loop returning','守护进程退出'],
])

async function lifecycleLog(directory, identity, daemonId) {
  if (!identity || identity.daemonId !== daemonId) throw new WorkbenchError(404, '执行端不可用。')
  const raw = await cli(directory, identity, ['logs', '--lines', '200'])
  const entries = []
  for (const line of raw.split('\n')) {
    const match = /^(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s+(DBG|INF|WRN|ERR)\s+(.+?)\s+component=/.exec(line)
    const event = match && lifecycleMessages.get(match[3])
    if (event) entries.push({time: match[1], level: match[2], event})
  }
  return {entries}
}

async function verify(directory, userId) {
  const identity = await read(identityPath(directory))
  if (identity && (identity.owner !== userId || identity.origin !== origin() ||
      typeof identity.daemonId !== 'string' ||
      (identity.profile !== undefined && !/^wb-[a-f0-9]{16}$/.test(identity.profile)))) throw new WorkbenchError(409, '执行端登记与当前账号不匹配。')
  return identity
}

async function revokeCredential(directory, identity, call) {
  const file = configPath(directory, identity)
  const config = await read(file)
  const credential = await read(credentialPath(directory))
  const tokenId = credential?.id || config?.token_id
  if (tokenId) {
    if (call) await call('DELETE', '/api/tokens/' + id(tokenId)).catch(error => {
      if (error.status !== 404) throw error
    })
    else await upstream(origin())('DELETE', '/api/tokens/' + id(tokenId), { token: config?.token })
      .catch(error => { if (![401, 404].includes(error.status)) throw error })
  }
  await remove(credentialPath(directory))
  await remove(file)
}

async function stop(directory, identity, call) {
  const current = await state(directory, identity)
  if (!identity) return current
  if (current.state !== 'stopped') await cli(directory, identity, ['stop'])
  await revokeCredential(directory, identity, call)
  return { state: 'stopped', daemonId: identity.daemonId }
}

export async function stopOwnedDaemons(root) {
  let users
  try { users = await readdir(root, { withFileTypes: true }) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  const conflicts = []
  const failures = []
  async function stopUser(userId) {
    const directory = join(root, id(userId))
    await stop(directory, await verify(directory, userId))
  }
  for (const user of users.filter(entry => entry.isDirectory())) {
    try {
      await stopUser(user.name)
    } catch (error) {
      if (error.status === 409) conflicts.push(user.name)
      else failures.push(error)
    }
  }
  // A stopped profile can share its assigned port with another owned profile.
  // Recheck its identity after all independently verified processes have stopped.
  for (const userId of conflicts) {
    try { await stopUser(userId) }
    catch (error) { failures.push(error) }
  }
  if (failures.length) throw failures[0]
}

async function testAgent(auth, args, directory, identity) {
  const userId = auth.user.id
  if (!identity || (await state(directory,identity)).state !== 'running') throw Error('TEAM_ENDPOINT_OFFLINE')
  const workspaces = await auth.call('GET','/api/workspaces/')
  const workspace = workspaces.find(space => space.slug === args.workspaceSlug)
  if (!workspace) throw Error('Cannot verify agent access')
  const scoped = {workspaceId:workspace.id}
  const agent = (await auth.call('GET', '/api/agents/', scoped)).find(item => item.id === args.agentId)
  if (!agent || agent.owner_id !== userId) throw Error("Cannot test another owner's agent")
  const runtime = (await auth.call('GET', '/api/runtimes/', scoped)).find(item => item.id === agent.runtime_id)
  if (!runtime || runtime.owner_id !== userId || runtime.daemon_id !== identity.daemonId) throw Error('TEAM_PROBE_REMOTE')
  if (runtime.status !== 'online') throw Error('TEAM_ENDPOINT_OFFLINE')
  if (agent.status !== 'idle') throw Error('TEAM_AGENT_BUSY')
  const result = JSON.parse(await cli(directory,identity,['test-connection','--provider',runtime.provider,
    '--model',agent.model || '', '--directory',join(directory,'diagnostics')]))
  return {ok:true, passed:result.passed === true, reason:String(result.reason || ''),
    provider:runtime.provider, model:agent.model || '', checkedAt:new Date().toISOString()}
}

async function connectRemote(auth, args, directory) {
  const userId = auth.user.id
  const { createTeamRemote, validateRemoteHost } = await import('./team-remote.js')
  validateRemoteHost(args)
  await mkdir(directory,{recursive:true,mode:0o700})
  const remote = createTeamRemote({userDataDir:directory,serverUrl:origin(),
    confirmHost:(host,fingerprint) => nativeDialog('trust',{host,fingerprint}),
    chooseKey:async () => {
      const file = await nativeDialog('key')
      return file ? readFile(file) : null
    },
  })
  const credential = await auth.call('POST','/api/tokens/',{body:{name:'Workbench remote daemon',expires_in_days:1}})
  try {
    return await remote.connect({...args, serverUrl:origin(),userId,token:credential.token})
  } catch (error) {
    await auth.call('DELETE','/api/tokens/' + id(credential.id))
    throw error
  }
}

export function daemonController(root) {
  const locks = new Map()
  const agents = new Map()
  const personal = new Map()
  return async function control(operation, auth, args = {}) {
    const userId = id(auth.user.id)
    const directory = join(root, userId)
    const previous = locks.get(userId) || Promise.resolve()
    const job = previous.catch(() => {}).then(async () => {
      let identity = await verify(directory, userId)
      if (operation === 'daemon.status') return state(directory, identity, args.includeDiagnostics === true)
      if (operation === 'daemon.logs') return lifecycleLog(directory, identity, args.daemonId)
      if (operation === 'daemon.stop') {
        agents.get(userId)?.cancel()
        return stop(directory, identity, auth.call)
      }
      if (operation === 'team:personalLinks' || operation === 'team:savePersonalLink') {
        if (!personal.has(userId)) personal.set(userId,createTeamPersonal({accountRoot: () => directory}))
        return personal.get(userId).handle(operation, { ...args, teamUserId: userId, serverUrl: origin() })
      }
      if (['team:modelAuthStatus','team:loginModel','team:importModelAuth'].includes(operation)) {
        const status = await state(directory,identity)
        const inactive = { configured:false, signingIn:false, loginError:false }
        if (status.state !== 'running') return { ok:true, ...status, daemonId:identity?.daemonId || null, ...inactive }
        if (!agents.has(userId)) agents.set(userId,createTeamModelAuth({chooseAuthFile: () => nativeDialog('model-auth')}))
        const env = cliEnv(directory,identity)
        return {ok:true, ...status, ...await agents.get(userId).handle(operation,{home:env.CODEX_HOME,env})}
      }
      if (operation === 'team:testAgent') return testAgent(auth, args, directory, identity)
      if (operation === 'team:connectRemote') return connectRemote(auth, args, directory)
      if (operation !== 'daemon.start') throw new WorkbenchError(404, '未知执行端操作。')
      if ((await auth.call('GET', '/api/me')).id !== userId) throw new WorkbenchError(403, '执行端登记身份有误。')
      await access(binary())
      if (process.env.WORKBENCH_ENROLL_FIXTURE === '1') await access(fixture())
      const current = await state(directory, identity)
      if (current.state === 'running' || current.state === 'starting') return current
      if (!identity) {
        identity = { owner: userId, daemonId: randomUUID(), origin: origin(),
          profile: 'wb-' + randomUUID().replaceAll('-', '').slice(0, 16) }
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await save(identityPath(directory), identity)
      }
      await mkdir(join(directory, '.multica', 'profiles', profileName(identity)), { recursive: true, mode: 0o700 })
      await revokeCredential(directory, identity, auth.call)
      const credential = await auth.call('POST', '/api/tokens/', {
        body: { name: 'Workbench daemon ' + identity.daemonId.slice(0, 8), expires_in_days: 1 },
      })
      const config = { server_url: origin(), token: credential.token,
        workspaces_root: join(directory, 'workspaces') }
      try {
        await save(credentialPath(directory), { id: credential.id })
        await save(configPath(directory, identity), config)
      } catch {
        await auth.call('DELETE', '/api/tokens/' + id(credential.id))
        await remove(credentialPath(directory))
        throw new WorkbenchError(503, '无法保存本机执行端登记资料。')
      }
      const start = ['start', '--no-auto-update', '--no-auto-reload']
      if (process.env.WORKBENCH_ENROLL_FIXTURE === '1') {
        start.push('--poll-interval', '1s', '--heartbeat-interval', '3s', '--agent-timeout', '45s')
      } else {
        // Keep live daemons from stampeding the API when many members are online.
        start.push('--poll-interval', process.env.WORKBENCH_DAEMON_POLL || '3s',
          '--heartbeat-interval', process.env.WORKBENCH_DAEMON_HEARTBEAT || '10s')
      }
      await cli(directory, identity, start)
      const status = await state(directory, identity)
      if (status.state !== 'running') throw new WorkbenchError(503, '执行端尚未启动，请刷新状态。')
      return status
    })
    locks.set(userId, job)
    try { return await job }
    finally { if (locks.get(userId) === job) locks.delete(userId) }
  }
}
