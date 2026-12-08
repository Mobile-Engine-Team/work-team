import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BrowserView, ipcMain } from 'electron'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.ico': 'image/x-icon',
}

function resolveWorkRoots(checkout) {
  const candidates = [
    process.env.MOBILEWORK_PERSONAL_ROOT,
    checkout ? join(checkout, '..', 'work') : '',
    resolve(__dirname, '..', '..', 'work'),
    resolve(__dirname, '..', '..', '..', 'work'),
  ].filter(Boolean)
  for (const root of candidates) {
    const dist = join(root, 'apps', 'app', 'dist')
    if (existsSync(join(dist, 'index.html'))) {
      return {
        root,
        dist,
        preload: join(root, 'apps', 'desktop', 'electron', 'preload.mjs'),
        embed: join(root, 'apps', 'desktop', 'electron', 'personal-embed.mjs'),
      }
    }
  }
  return null
}

async function startStaticServer(dist) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      let pathname = decodeURIComponent(url.pathname)
      if (pathname.endsWith('/')) pathname += 'index.html'
      if (pathname === '/') pathname = '/index.html'
      const file = normalize(join(dist, pathname.replace(/^\//, '')))
      if (!file.startsWith(dist + sep) && file !== dist) {
        res.writeHead(403).end()
        return
      }
      let target = file
      try {
        const info = await stat(target)
        if (info.isDirectory()) target = join(target, 'index.html')
      } catch {
        target = join(dist, 'index.html')
      }
      const body = await readFile(target)
      res.writeHead(200, {
        'content-type': MIME[extname(target)] || 'application/octet-stream',
        'cache-control': 'no-cache',
      })
      res.end(body)
    } catch {
      res.writeHead(404).end('not found')
    }
  })
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  return { server, origin: `http://127.0.0.1:${address.port}` }
}

function injectConnectionScript(connection) {
  if (!connection?.baseUrl || !connection?.clientToken) return 'void 0'
  const url = JSON.stringify(connection.baseUrl)
  const token = JSON.stringify(connection.clientToken)
  const hostToken = JSON.stringify(connection.hostToken || '')
  const port = JSON.stringify(String(connection.port || ''))
  return `(() => {
    try {
      localStorage.setItem('openwork.server.urlOverride', ${url});
      localStorage.setItem('openwork.server.token', ${token});
      if (${hostToken}) localStorage.setItem('openwork.server.hostToken', ${hostToken});
      if (${port}) localStorage.setItem('openwork.server.port', ${port});
    } catch {}
  })()`
}

/**
 * Same-window personal MobileWork surface: BrowserView over the content area
 * (module rail stays in the host page). Falls back to iframe URL when BrowserView
 * cannot be attached.
 */
export function createPersonalWorkController({ getWindow }) {
  let roots = null
  let staticServer = null
  let origin = ''
  let view = null
  let visible = false
  let connection = null
  let embedApi = null
  let invokeBound = false

  function bindInvoke() {
    if (invokeBound) return
    invokeBound = true
    ipcMain.handle('personal-work:invoke', async (_event, action, args = []) => {
      const list = Array.isArray(args) ? args : [args]
      try {
        if (action === 'runtimeStatus') {
          const live = embedApi?.getPersonalConnection?.() || connection
          return {
            engine: { availability: live?.running ? 'ready' : 'unavailable' },
            openworkServer: live
              ? {
                  running: true,
                  remoteAccessEnabled: false,
                  host: live.host,
                  port: live.port,
                  baseUrl: live.baseUrl,
                  connectUrl: live.connectUrl || live.baseUrl,
                  clientToken: live.clientToken,
                  hostToken: live.hostToken,
                  ownerToken: live.ownerToken,
                  pid: live.pid,
                }
              : { running: false },
            embedded: true,
          }
        }
        if (action === 'runtimeEndpoints') {
          const live = embedApi?.getPersonalConnection?.() || connection
          return live?.baseUrl
            ? { openworkServer: { baseUrl: live.baseUrl, token: live.clientToken } }
            : null
        }
        if (action === '__pathRoots') {
          return {
            dataDirName: 'cmcc/.mobilework_embed',
            dataRootDir: join(process.env.HOME || '', 'cmcc', '.mobilework_embed'),
            defaultWorkspaceDir: connection?.workspace || join(process.env.HOME || '', 'cmcc', 'MobileWork_embed', 'workspace'),
            defaultWorkspaceName: 'cmcc/MobileWork_embed',
          }
        }
        if (action === '__joinPath') return join(...list.map(String))
        if (action === '__pathExists') return existsSync(String(list[0] || ''))
        if (action === '__setZoomFactor') return true
        if (action === 'workspaceTakeNotices') return []
        if (action === 'getWindowClosePref') return { closeBehavior: 'hide' }
        if (action === 'setWindowClosePref') return list[0] || { closeBehavior: 'hide' }
        if (action === 'setActiveSessionCount') return true
        if (action === 'presetModel') return null
        if (action === 'portalBaseUrl') return null
        if (action === 'officeNetworkCheck') return { ok: true, office: false }
        return { ok: true, embedded: true, action, args: list }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'personal-work invoke failed' }
      }
    })
  }

  async function ensureOrigin(checkout) {
    if (origin) return origin
    roots = resolveWorkRoots(checkout)
    if (!roots) throw new Error('未找到 MobileWork 个人办公构建（work/apps/app/dist）。')
    staticServer = await startStaticServer(roots.dist)
    origin = staticServer.origin
    return origin
  }

  function applyBounds(bounds) {
    if (!view || !bounds) return
    const x = Math.max(0, Number(bounds.x) || 0)
    const y = Math.max(0, Number(bounds.y) || 0)
    const width = Math.max(1, Number(bounds.width) || 1)
    const height = Math.max(1, Number(bounds.height) || 1)
    view.setBounds({ x, y, width, height })
  }

  async function ensureRuntime(checkout) {
    const workRoot = resolveWorkRoots(checkout)?.root
    if (!workRoot) return
    const embed = join(workRoot, 'apps', 'desktop', 'electron', 'personal-embed.mjs')
    if (!existsSync(embed)) return
    try {
      embedApi = await import(pathToFileURL(embed).href)
      if (typeof embedApi.attachPersonalRuntime === 'function') {
        const result = await embedApi.attachPersonalRuntime({ workRoot })
        connection = result?.connection || embedApi.getPersonalConnection?.() || null
      }
    } catch (error) {
      console.warn('[personal-work] runtime attach failed', error)
    }
  }

  async function show({ checkout, bounds }) {
    bindInvoke()
    const win = getWindow()
    const shell = await ensureOrigin(checkout)
    await ensureRuntime(checkout)
    const url = shell + '/#/session'
    if (!win || win.isDestroyed()) {
      return { ok: true, mode: 'iframe', url, connection }
    }
    if (!view) {
      const embedPreload = join(__dirname, 'personal-preload.cjs')
      view = new BrowserView({
        webPreferences: {
          preload: existsSync(embedPreload) ? embedPreload : undefined,
          sandbox: false,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      })
      view.setAutoResize({ width: true, height: true })
      view.webContents.on('did-finish-load', () => {
        const script = injectConnectionScript(connection || embedApi?.getPersonalConnection?.())
        if (script !== 'void 0') {
          void view.webContents.executeJavaScript(script).catch(() => undefined)
        }
      })
      await view.webContents.loadURL(url)
    }
    if (!visible) {
      win.setBrowserView(view)
      visible = true
    }
    applyBounds(bounds)
    return { ok: true, mode: 'browser-view', url, connection }
  }

  function bounds(next) {
    applyBounds(next)
    return { ok: true }
  }

  function hide() {
    const win = getWindow()
    if (win && !win.isDestroyed() && view && visible) {
      try {
        if (typeof win.removeBrowserView === 'function') win.removeBrowserView(view)
        else win.setBrowserView(null)
      } catch {
        try { win.setBrowserView(null) } catch { /* ignore */ }
      }
    }
    visible = false
    return { ok: true }
  }

  async function dispose() {
    hide()
    if (view) {
      try { view.webContents.destroy() } catch { /* ignore */ }
      view = null
    }
    if (staticServer) {
      await new Promise(resolveClose => staticServer.close(() => resolveClose()))
      staticServer = null
      origin = ''
    }
    try { embedApi?.stopPersonalRuntime?.() } catch { /* ignore */ }
  }

  return { show, hide, bounds, dispose, resolveWorkRoots: () => resolveWorkRoots() }
}

export function isPersonalWorkAction(type) {
  return type === 'personal-show' || type === 'personal-hide' || type === 'personal-bounds'
}
