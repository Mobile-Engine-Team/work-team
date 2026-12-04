#!/usr/bin/env node
/** Watch UI sources, rebuild plugins, restart Host, and reload the desktop window. */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const profile = resolveProfile()
const debounceMs = 800
const cooldownMs = 1500
const ignoreDir = new Set(['dist', 'node_modules', '.git', 'Cache', 'Code Cache', 'GPUCache'])
const watchRoots = [
  join(root, 'desktop/renderer/src'),
  ...(await listUiPackages()),
]
const fingerprints = new Map()

let timer
let busy = false
let queued = false
let coolUntil = 0

function resolveProfile() {
  const eq = process.argv.find(arg => arg.startsWith('--profile='))
  if (eq) return eq.slice('--profile='.length) === 'b' ? 'b' : 'a'
  const index = process.argv.indexOf('--profile')
  if (index >= 0) return process.argv[index + 1] === 'b' ? 'b' : 'a'
  return process.argv[2] === 'b' ? 'b' : 'a'
}

async function listUiPackages() {
  const packages = join(root, 'packages')
  const names = await readdir(packages)
  return names
    .filter(name => name.startsWith('ui-'))
    .map(name => join(packages, name))
}

function interesting(path) {
  const rel = relative(root, path)
  if (!rel || rel.startsWith('..')) return false
  const parts = rel.split(/[/\\]/)
  if (parts.some(part => ignoreDir.has(part))) return false
  if (parts.includes('dist')) return false
  return /\.(jsx?|tsx?|css|mjs|cjs|json|svg)$/.test(parts.at(-1) || '')
}

async function contentChanged(path) {
  try {
    const hash = createHash('sha1').update(await readFile(path)).digest('hex')
    if (fingerprints.get(path) === hash) return false
    fingerprints.set(path, hash)
    return true
  } catch {
    fingerprints.delete(path)
    return true
  }
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
    })
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${command} ${args.join(' ')} exited ${code}`))
    })
  })
}

async function rebuildAndReload() {
  if (busy) {
    queued = true
    return
  }
  busy = true
  queued = false
  const started = Date.now()
  try {
    console.log(`[watch] 构建插件…`)
    await run(process.execPath, [join(root, 'scripts/build.mjs')])
    console.log(`[watch] 重启 Host ${profile}…`)
    await run(join(root, 'scripts/local'), ['restart', profile])
    const bundle = join(root, '.local/standalone/desktop/Team Workbench.app')
    try {
      await stat(bundle)
      console.log(`[watch] 重载桌面窗口…`)
      await run('/usr/bin/open', ['-n', '-a', bundle, '--args', `--workbench-profile=${profile}`, '--workbench-reload'])
    } catch {
      console.log(`[watch] 未找到桌面 .app；Host 已更新，可用 ./scripts/deploy desktop 打开。`)
    }
    console.log(`[watch] 完成（${Date.now() - started}ms）。继续监听…`)
  } catch (error) {
    console.error(`[watch] 失败：${error.message || error}`)
  } finally {
    coolUntil = Date.now() + cooldownMs
    busy = false
    if (queued) schedule()
  }
}

function schedule() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    void rebuildAndReload()
  }, debounceMs)
}

async function onChange(full) {
  if (!interesting(full)) return
  if (Date.now() < coolUntil) return
  if (!(await contentChanged(full))) return
  console.log(`[watch] 变更 ${relative(root, full)}`)
  schedule()
}

async function watchTree(dir) {
  try {
    await stat(dir)
  } catch {
    return
  }
  watch(dir, { recursive: true }, (_event, filename) => {
    if (!filename) return
    void onChange(join(dir, filename))
  })
}

console.log(`[watch] 监听 UI 源码 → 构建 → 重启 Host ${profile} → 重载窗口`)
console.log(`[watch] 目录：${watchRoots.map(path => relative(root, path)).join(', ')}`)
console.log(`[watch] Ctrl+C 结束。首次先完整构建一次。`)
for (const dir of watchRoots) await watchTree(dir)
await rebuildAndReload()
