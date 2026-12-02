// Native desktop Host: the child is owned by this Electron instance. No db,
// API, container, shell command, or remotely supplied executable is started.
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile, symlink, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
const exec = promisify(execFile)
export async function windowsHost({
  checkout,
  installation,
  state,
  profile,
  origin,
  api,
}) {
  if (!api) throw Error('请先设置协作服务器地址')
  const server = createHash('sha256').update(api).digest('hex')
  const home = join(state, 'servers', server),
    dshHome = join(home, 'dsh'),
    manifestDir = join(dshHome, 'profiles', 'workbench')
  const node = installation.node,
    bin = join(
      installation.tools,
      'node_modules',
      '@deepseek-ai',
      'dsh',
      'lib',
      'bin.js',
    )
  await mkdir(home, { recursive: true })
  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    WORKBENCH_API: api,
    WORKBENCH_STATE: home,
    WORKBENCH_DEVICE_DIR: state,
    WORKBENCH_CLIENT: profile,
    WORKBENCH_WORKTEAM_BIN: installation.workteam,
    WORKBENCH_DIALOG_FILE: join(state, 'desktop', 'dialog-socket'),
  }
  try {
    await lstat(join(manifestDir, 'package.json'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    await exec(
      node,
      [
        bin,
        '--profile',
        'workbench',
        '--from-default-profile',
        'web',
        '--dump-default-config',
      ],
      { env, cwd: home, windowsHide: true },
    )
  }
  const pkg = '@team-workbench/product-bundle',
    target = join(checkout, 'packages', 'product-bundle'),
    scope = join(manifestDir, 'node_modules', '@team-workbench')
  await mkdir(scope, { recursive: true })
  try {
    await symlink(target, join(scope, 'product-bundle'), 'junction')
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const file = join(manifestDir, 'package.json'),
    m = JSON.parse(await readFile(file, 'utf8'))
  ;(m.dependencies ??= {})[pkg] = 'link:' + target.replaceAll('\\', '/')
  if (!m.dsh.profile.bundles.includes(pkg)) m.dsh.profile.bundles.push(pkg)
  await writeFile(file, JSON.stringify(m))
  const child = spawn(
    node,
    [
      bin,
      '--profile',
      'workbench',
      '--host',
      '127.0.0.1',
      '--port',
      new URL(origin).port,
      '--no-open',
    ],
    { env, cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  child.stderr.resume()
  try {
    const entry = await new Promise((resolve, reject) => {
      let buffer = ''
      const timer = setTimeout(() => reject(Error('本机 Host 启动超时')), 60000)
      function fail(e) {
        clearTimeout(timer)
        reject(e)
      }
      child.once('error', fail)
      child.once('exit', (code) => fail(Error('本机 Host 已退出：' + code)))
      child.stdout.on('data', (chunk) => {
        buffer = (buffer + chunk).slice(-8192)
        const match = buffer.match(
          /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+(?=\s|\x1b)/,
        )
        if (match) {
          clearTimeout(timer)
          resolve(match[0])
          buffer = ''
        }
      })
    })
    if (new URL(entry).origin !== origin) throw Error('Host 地址不匹配')
    return {
      entry,
      stop: async () => {
        if (child.exitCode === null && !child.killed) {
          const done = new Promise((r) => child.once('exit', r))
          child.kill()
          await done
        }
      },
      stopDaemons: () =>
        exec(
          node,
          [join(checkout, 'packages', 'execution-bridge', 'stop.js')],
          { env, cwd: home, windowsHide: true },
        ),
    }
  } catch (e) {
    child.kill()
    throw e
  }
}
