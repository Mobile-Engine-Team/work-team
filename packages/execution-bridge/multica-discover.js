import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { productHome } from './product-runtime-env.js'

function pushUnique(list, value) {
  if (value && !list.includes(value)) list.push(value)
}

function walkFiles(root, depth, visit) {
  if (!root || depth < 0 || !existsSync(root)) return
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) }
  catch { return }
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) walkFiles(path, depth - 1, visit)
    else if (entry.isFile()) visit(path, entry.name)
  }
}

/** Multica Desktop / off-PATH layouts, keyed by MULTICA_*_PATH env name. */
export function desktopExecutorCandidates({
  platform = process.platform,
  home = productHome(),
  env = process.env,
} = {}) {
  const out = {
    MULTICA_CODEX_PATH: [],
    MULTICA_DSH_PATH: [],
    MULTICA_ZCODE_PATH: [],
    MULTICA_CODEARTS_PATH: [],
  }
  if (!home) return out

  if (platform === 'win32') {
    out.MULTICA_CODEX_PATH.push(
      join(home, '.codex', '.sandbox-bin', 'codex.exe'),
      join(home, '.codex', 'plugins', '.plugin-appserver', 'codex.exe'),
      join(home, '.codex', 'packages', 'standalone', 'current', 'bin', 'codex.exe'),
    )
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming')
    for (const tier of ['host-commands', 'cli']) {
      walkFiles(join(appData, 'DSH Desktop', tier), 4, (path, name) => {
        if (/^dsh\.(exe|cmd|bat)$/i.test(name)) pushUnique(out.MULTICA_DSH_PATH, path)
      })
    }
    out.MULTICA_CODEARTS_PATH.push(
      join(home, '.codeartsdoer', 'installers', 'codearts.cmd'),
      join(home, '.codeartsdoer', 'installers', 'codearts'),
    )
    return out
  }

  out.MULTICA_CODEX_PATH.push(
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    join(home, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
    join(home, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex'),
    join(home, 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex'),
  )
  out.MULTICA_ZCODE_PATH.push(
    '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs',
    join(home, 'Applications', 'ZCode.app', 'Contents', 'Resources', 'glm', 'zcode.cjs'),
  )
  if (platform === 'darwin') {
    const support = join(home, 'Library', 'Application Support', 'DSH Desktop')
    for (const tier of ['host-commands', 'cli']) {
      walkFiles(join(support, tier), 4, (path, name) => {
        if (name === 'dsh') pushUnique(out.MULTICA_DSH_PATH, path)
      })
    }
    const bundle = 'DSH Desktop.app/Contents/Resources/app.asar.unpacked/node_modules/@deepseek-ai/dsh/lib/bin.js'
    out.MULTICA_DSH_PATH.push(join('/Applications', bundle), join(home, 'Applications', bundle))
  }
  out.MULTICA_CODEARTS_PATH.push(join(home, '.codeartsdoer', 'installers', 'codearts'))
  return out
}

export function productPathDirs(home = productHome(), platform = process.platform, env = process.env) {
  const dirs = [
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.npm-global', 'bin'),
  ]
  if (platform === 'win32') {
    dirs.push(
      join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'),
      join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs', 'cursor-agent'),
      join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'cursor-agent'),
      join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'mobile-coder'),
      join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'hermes', 'bin'),
    )
  }
  return dirs.filter((dir) => {
    try {
      return statSync(dir).isDirectory()
    } catch {
      return false
    }
  })
}

function usable(path, platform = process.platform) {
  if (!path || !existsSync(path)) return false
  if (platform === 'win32') return /\.(exe|cmd|bat)$/i.test(path) || !/\.[^./\\]+$/.test(path)
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    // Node scripts (zcode.cjs / dsh bin.js) are still launchable via Multica.
    return /\.(c?js)$/i.test(path)
  }
}

/**
 * Pin Multica Desktop layouts from the real user home into MULTICA_*_PATH.
 * Needed because the daemon runs with an isolated HOME/USERPROFILE, which
 * would otherwise hide Multica's own home-relative Desktop discovery.
 */
export function discoverMulticaExecutorEnv({
  platform = process.platform,
  home = productHome(),
  env = process.env,
} = {}) {
  const found = {}
  const candidates = desktopExecutorCandidates({ platform, home, env })
  for (const [key, paths] of Object.entries(candidates)) {
    if (env[key]?.trim()) {
      found[key] = env[key].trim()
      continue
    }
    const hit = paths.find((path) => usable(path, platform))
    if (hit) found[key] = hit
  }
  return found
}

export function mergeProductPath(basePath, home = productHome(), platform = process.platform, env = process.env) {
  const extras = productPathDirs(home, platform, env)
  return [...extras, ...(basePath || '').split(delimiter).filter(Boolean)].join(delimiter)
}
