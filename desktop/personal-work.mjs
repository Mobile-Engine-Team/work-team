import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BrowserView, ipcMain, shell } from 'electron'

const DIAG_CONSOLE = '/tmp/mw-embed-console.log'
const DIAG_JSON = '/tmp/mw-embed-diag.json'

async function appendDiagConsole(line) {
  try {
    await appendFile(DIAG_CONSOLE, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    /* ignore */
  }
}

async function dumpBrowserViewDiag(view, extra = {}) {
  if (!view || view.webContents.isDestroyed()) {
    await writeFile(DIAG_JSON, JSON.stringify({ ok: false, error: 'no view', ...extra }, null, 2), 'utf8')
    return { ok: false, error: 'no view' }
  }
  const wc = view.webContents
  let page
  try {
    page = await wc.executeJavaScript(`(() => {
      const root = document.getElementById('root');
      const text = (document.body?.innerText || '').slice(0, 4000);
      const overlay = document.querySelector('[class*="Startup"],[class*="startup"],[data-testid*="startup"],[class*="ProgressOverlay"],[class*="boot"]');
      const ls = {};
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          if (/openwork|mobilework|token|auth|session|identity|runtime/i.test(k)) {
            const v = localStorage.getItem(k);
            ls[k] = v && v.length > 200 ? v.slice(0, 200) + '…' : v;
          }
        }
      } catch (e) { ls.__error = String(e); }
      const marks = (performance.getEntriesByType('mark') || []).map((m) => m.name);
      const measures = (performance.getEntriesByType('measure') || []).map((m) => m.name);
      const scripts = [...document.scripts].map((s) => ({
        src: s.src || '',
        type: s.type || '',
        defer: s.defer,
        async: s.async,
      }));
      const bodyChildren = [...(document.body?.children || [])].map((el) => ({
        tag: el.tagName,
        id: el.id,
        className: String(el.className || '').slice(0, 120),
        childCount: el.childElementCount,
      }));
      return {
        href: location.href,
        title: document.title,
        readyState: document.readyState,
        rootChildCount: root ? root.childElementCount : -1,
        rootHTML: root ? root.innerHTML.slice(0, 3000) : null,
        rootDataset: root ? { ...root.dataset } : null,
        bodyChildren,
        bodyHTML: (document.body?.innerHTML || '').slice(0, 2000),
        bodyText: text,
        overlayHTML: overlay ? overlay.outerHTML.slice(0, 1500) : null,
        hasMobilework: typeof window.__MOBILEWORK__ !== 'undefined',
        hasElectron: typeof window.__MOBILEWORK_ELECTRON__ !== 'undefined',
        mobileworkKeys: window.__MOBILEWORK__ ? Object.keys(window.__MOBILEWORK__) : [],
        localStorage: ls,
        errors: window.__mwEmbedErrors || [],
        marks,
        measures,
        scripts,
        visibility: document.visibilityState,
        bootProbe: (() => {
          try {
            const overlay = document.body?.innerText || '';
            return {
              hasPreparing: overlay.includes('正在准备'),
              hasEngineStep: overlay.includes('启动引擎'),
              hasFailed: overlay.includes('未能启动'),
              openworkOverride: localStorage.getItem('openwork.server.urlOverride'),
              openworkTokenPresent: Boolean(localStorage.getItem('openwork.server.token')),
            };
          } catch (e) {
            return { error: String(e) };
          }
        })(),
      };
    })()`)
  } catch (error) {
    page = { executeError: String(error?.message || error) }
  }
  const payload = {
    ok: true,
    at: new Date().toISOString(),
    url: wc.getURL(),
    title: wc.getTitle(),
    isLoading: wc.isLoading(),
    bounds: typeof view.getBounds === 'function' ? view.getBounds() : null,
    page,
    ...extra,
  }
  await writeFile(DIAG_JSON, JSON.stringify(payload, null, 2), 'utf8')
  return payload
}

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

/** BrowserView maps `vh` to the BrowserWindow, not the view — login min-h-screen
 *  then paints taller than the pane and content sinks to the lower half. */
const EMBED_LAYOUT_CSS = `
html[data-mw-personal-embed="1"],
html[data-mw-personal-embed="1"] body,
html[data-mw-personal-embed="1"] #root {
  height: 100% !important;
  min-height: 100% !important;
  max-height: 100% !important;
  overflow: hidden !important;
  padding-top: 0 !important;
  margin: 0 !important;
}
html[data-mw-personal-embed="1"] .min-h-screen,
html[data-mw-personal-embed="1"] .min-h-dvh {
  min-height: 100% !important;
  height: 100% !important;
}
html[data-mw-personal-embed="1"] .h-screen,
html[data-mw-personal-embed="1"] .h-dvh {
  height: 100% !important;
}
html[data-mw-personal-embed="1"] .mw-mac-top-base,
html[data-mw-personal-embed="1"] .mw-window-caption-controls {
  display: none !important;
}
`

/** 能力库内容区：只露出 work 主内容，隐藏 MobileWork 左侧会话栏。 */
const LIBRARY_EMBED_CSS = `
${EMBED_LAYOUT_CSS}
html[data-mw-library-embed="1"] {
  --sidebar-width: 0px !important;
  --mw-sidebar-width: 0px !important;
}
html[data-mw-library-embed="1"] [data-slot="sidebar"],
html[data-mw-library-embed="1"] [data-slot="sidebar-gap"],
html[data-mw-library-embed="1"] [data-slot="sidebar-container"],
html[data-mw-library-embed="1"] [data-slot="sidebar-inner"],
html[data-mw-library-embed="1"] [data-sidebar="sidebar"],
html[data-mw-library-embed="1"] .mw-app-sidebar,
html[data-mw-library-embed="1"] .group.peer[data-slot="sidebar"] {
  display: none !important;
  width: 0 !important;
  min-width: 0 !important;
  max-width: 0 !important;
  height: 0 !important;
  overflow: hidden !important;
  visibility: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  position: fixed !important;
  left: -100vw !important;
  border: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
}
html[data-mw-library-embed="1"] [data-slot="sidebar-wrapper"] {
  --sidebar-width: 0px !important;
}
html[data-mw-library-embed="1"] [data-slot="sidebar-inset"] {
  margin: 0 !important;
  padding: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
  flex: 1 1 auto !important;
}
`

const EMBED_HEAD_SNIPPET = `<script>
document.documentElement.setAttribute("data-mw-personal-embed","1");
window.__mwEmbedErrors = [];
window.addEventListener("error", (e) => {
  window.__mwEmbedErrors.push({
    type: "error",
    message: String(e.message || e.error || ""),
    source: e.filename || "",
    line: e.lineno || 0,
    col: e.colno || 0,
    stack: e.error && e.error.stack ? String(e.error.stack).slice(0, 2000) : "",
  });
});
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason;
  window.__mwEmbedErrors.push({
    type: "unhandledrejection",
    message: r && r.message ? String(r.message) : String(r),
    stack: r && r.stack ? String(r.stack).slice(0, 2000) : "",
  });
});
</script><style id="mw-personal-embed-layout">${EMBED_LAYOUT_CSS}</style>`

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
      let body = await readFile(target)
      const type = MIME[extname(target)] || 'application/octet-stream'
      if (extname(target) === '.html') {
        let html = body.toString('utf8')
        if (!html.includes('data-mw-personal-embed')) {
          html = html.includes('<head>')
            ? html.replace('<head>', `<head>${EMBED_HEAD_SNIPPET}`)
            : `${EMBED_HEAD_SNIPPET}${html}`
        }
        body = Buffer.from(html, 'utf8')
      }
      res.writeHead(200, {
        'content-type': type,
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

function injectEmbedLayoutScript(chrome = 'personal', path = '') {
  const library = chrome === 'library'
  const css = JSON.stringify(library ? LIBRARY_EMBED_CSS : EMBED_LAYOUT_CSS)
  const route = normalizeEmbedPath(path)
  const targetHash = JSON.stringify(`#${route}`)
  return `(() => {
    try {
      const root = document.documentElement;
      root.setAttribute('data-mw-personal-embed', '1');
      if (${library ? 'true' : 'false'}) {
        root.setAttribute('data-mw-library-embed', '1');
      } else {
        root.removeAttribute('data-mw-library-embed');
      }
      let style = document.getElementById('mw-personal-embed-layout');
      if (!style) {
        style = document.createElement('style');
        style.id = 'mw-personal-embed-layout';
        root.appendChild(style);
      }
      style.textContent = ${css};

      // 能力库只靠 CSS/DOM 藏侧栏，绝不写 openwork.shell-config.sidebar=false——
      // 那是持久配置，会把个人办公侧栏永久关掉。个人办公发现被关掉时强制改回并 reload。
      let forceShellReload = false;
      try {
        const key = 'openwork.shell-config';
        const prev = JSON.parse(localStorage.getItem(key) || '{}');
        sessionStorage.removeItem('mw-library-forced-sidebar-off');
        sessionStorage.removeItem('mw-library-sidebar-reloaded');
        if (!${library ? 'true' : 'false'} && prev.sidebar === false) {
          localStorage.setItem(key, JSON.stringify({ ...prev, sidebar: true }));
          forceShellReload = true;
        }
      } catch {}

      const sidebarSel = [
        '[data-slot="sidebar"]',
        '[data-slot="sidebar-gap"]',
        '[data-slot="sidebar-container"]',
        '[data-slot="sidebar-inner"]',
        '[data-sidebar="sidebar"]',
        '.mw-app-sidebar',
        '[data-testid="module-function-nav"]',
      ].join(',');

      const hideSidebar = () => {
        if (root.getAttribute('data-mw-library-embed') !== '1') return;
        root.style.setProperty('--sidebar-width', '0px');
        root.style.setProperty('--mw-sidebar-width', '0px');
        document.querySelectorAll(sidebarSel).forEach((el) => {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('width', '0', 'important');
          el.style.setProperty('min-width', '0', 'important');
          el.style.setProperty('max-width', '0', 'important');
          el.style.setProperty('visibility', 'hidden', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
          el.style.setProperty('left', '-100vw', 'important');
        });
      };

      const restoreSidebar = () => {
        root.style.removeProperty('--sidebar-width');
        root.style.removeProperty('--mw-sidebar-width');
        document.querySelectorAll(sidebarSel).forEach((el) => {
          [
            'display', 'width', 'min-width', 'max-width',
            'visibility', 'pointer-events', 'left',
            'height', 'overflow', 'opacity', 'position',
            'border', 'padding', 'margin',
          ].forEach((prop) => el.style.removeProperty(prop));
        });
      };

      // 能力库与个人办公共用同一 BrowserView：切 chrome/path 时都必须改 hash，
      // 否则从 /experts/skills 回个人办公会卡在技能市场。
      if (${targetHash} && location.hash !== ${targetHash}) {
        location.hash = ${targetHash};
      }

      if (${library ? 'true' : 'false'}) {
        hideSidebar();
        if (!window.__mwLibrarySidebarGuard) {
          window.__mwLibrarySidebarGuard = new MutationObserver(() => hideSidebar());
          window.__mwLibrarySidebarGuard.observe(document.documentElement, {
            childList: true,
            subtree: true,
          });
        }
      } else {
        if (window.__mwLibrarySidebarGuard) {
          window.__mwLibrarySidebarGuard.disconnect();
          window.__mwLibrarySidebarGuard = null;
        }
        restoreSidebar();
      }

      if (forceShellReload) {
        location.reload();
      }
    } catch {}
  })()`
}

function normalizeEmbedPath(path) {
  const raw = String(path || '/session').trim() || '/session'
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`
  return withSlash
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
  /** hide() 之后禁止迟到的 show/bounds 再把 BrowserView 贴回窗口（能力库竞态）。 */
  let allowShow = false
  let showGeneration = 0
  let connection = null
  let embedApi = null
  let invokeBound = false
  let runtimeSnapshotVersion = 0
  let serverConnectionRevision = 0
  let engineConnectionRevision = 0
  let serverInstanceId = null

  function deliverOidcResult(result) {
    if (!view || view.webContents.isDestroyed()) return
    try {
      // Standalone MobileWork preload listens on mobilework:oidc:result.
      view.webContents.send('mobilework:oidc:result', result)
      view.webContents.send('personal-work:oidc-result', result)
      if (result?.ok && result.account) {
        serverConnectionRevision += 1
        engineConnectionRevision += 1
        publishRuntimeState()
      }
    } catch (error) {
      console.warn('[personal-work] oidc result send failed', error)
    }
  }

  function deliverIdentityState(state) {
    if (!view || view.webContents.isDestroyed()) return
    try {
      view.webContents.send('mobilework:identity-state', state)
      view.webContents.send('personal-work:identity-state', state)
    } catch (error) {
      console.warn('[personal-work] identity state send failed', error)
    }
  }

  function deliverRuntimeState(state) {
    if (!view || view.webContents.isDestroyed()) return
    try {
      view.webContents.send('mobilework:runtime-state', state)
      view.webContents.send('personal-work:runtime-state', state)
    } catch (error) {
      console.warn('[personal-work] runtime state send failed', error)
    }
  }

  function liveConnection() {
    return embedApi?.getPersonalConnection?.() || connection
  }

  function readCommittedIdentity() {
    try {
      const snap = embedApi?.getPersonalIdentitySnapshot?.()
      if (snap?.identity) return snap.identity
    } catch {
      /* ignore */
    }
    return null
  }

  /** Shape matches mobilework-public runtimeManager.openworkServerInfo / runtimeStatus. */
  function buildRuntimeSnapshot({ bump = true } = {}) {
    const live = liveConnection()
    const identity = readCommittedIdentity()
    if (live?.running && !serverInstanceId) {
      serverInstanceId = `embed-${live.pid || randomUUID()}`
      serverConnectionRevision += 1
      engineConnectionRevision += 1
    }
    // Read paths (openworkServerInfo / runtimeStatus) must NOT bump — each bump
    // is pushed to the renderer and aborts in-flight boot fetches.
    if (bump) runtimeSnapshotVersion += 1
    const openworkServer = live?.running
      ? {
          running: true,
          remoteAccessEnabled: false,
          host: live.host,
          port: live.port,
          baseUrl: live.baseUrl,
          connectUrl: live.connectUrl || live.baseUrl,
          mdnsUrl: null,
          lanUrl: null,
          clientToken: live.clientToken,
          hostToken: live.hostToken,
          ownerToken: live.ownerToken || live.clientToken,
          managedOpencodeBinPath: null,
          managedOpencodeBinSource: null,
          pid: live.pid,
          lastStdout: null,
          lastStderr: null,
          managedOpencodeExecution: null,
        }
      : {
          running: false,
          remoteAccessEnabled: false,
          host: null,
          port: null,
          baseUrl: null,
          connectUrl: null,
          mdnsUrl: null,
          lanUrl: null,
          clientToken: null,
          hostToken: null,
          ownerToken: null,
          managedOpencodeBinPath: null,
          managedOpencodeBinSource: null,
          pid: null,
          lastStdout: null,
          lastStderr: null,
          managedOpencodeExecution: null,
        }
    const engineAvailability = live?.running ? 'ready' : 'down'
    return {
      snapshotVersion: runtimeSnapshotVersion,
      // Embed openwork-server has no desktop identity gate. Publishing identity
      // here makes the renderer install localRuntimeAuthority and attach
      // X-MobileWork-Execution-Context → server 409 → boot stuck on 启动引擎.
      // Account identity still arrives via mobilework:identity-state.
      identity: null,
      serverInstanceId,
      engineInstanceId: serverInstanceId,
      serverConnectionRevision,
      engineConnectionRevision,
      engineAvailability,
      openworkServer,
      engine: {
        running: Boolean(live?.running),
        availability: engineAvailability,
        baseUrl: null,
        projectDir: live?.workspace || null,
        hostname: null,
        port: null,
        opencodeUsername: null,
        opencodePassword: null,
        opencodeBinPath: null,
        opencodeBinSource: null,
        pid: null,
        lastStdout: null,
        lastStderr: null,
        execution: null,
      },
      embedded: true,
    }
  }

  function publishRuntimeState({ bump = true } = {}) {
    const snap = buildRuntimeSnapshot({ bump })
    deliverRuntimeState(snap)
    return snap
  }

  /** Point-in-time read for IPC; does not notify or bump snapshotVersion. */
  function readRuntimeState() {
    return buildRuntimeSnapshot({ bump: false })
  }

  function openworkServerInfoFromSnap(snap) {
    // Intentionally omit `identity` here. The renderer only attaches
    // X-MobileWork-Execution-Context when localRuntimeAuthority is established,
    // which requires identity on this payload. The embed's openwork-server is a
    // plain CLI child without the desktop identity gate — sending the header
    // makes /workspaces/bootstrap return 409 executionIdentityStale and boot
    // dies on「启动引擎」. Standalone in-process server shares the store; embed
    // does not. Identity still flows via mobilework:identity-state.
    return {
      ...snap.openworkServer,
      snapshotVersion: snap.snapshotVersion,
      serverInstanceId: snap.serverInstanceId,
      engineInstanceId: snap.engineInstanceId,
      serverConnectionRevision: snap.serverConnectionRevision,
      engineConnectionRevision: snap.engineConnectionRevision,
      engineAvailability: snap.engineAvailability,
    }
  }

  function wireEmbedSinks() {
    if (!embedApi) return
    if (typeof embedApi.setPersonalLoginResultSink === 'function') {
      embedApi.setPersonalLoginResultSink(deliverOidcResult)
    }
    if (typeof embedApi.setPersonalIdentitySink === 'function') {
      embedApi.setPersonalIdentitySink(deliverIdentityState)
    }
    if (typeof embedApi.ensurePersonalIdentityBridge === 'function') {
      void embedApi.ensurePersonalIdentityBridge().catch((error) => {
        console.warn('[personal-work] identity bridge failed', error)
      })
    }
  }

  async function dispatchMobilework(action, payload = {}, context) {
    if (!embedApi) {
      return { ok: false, error: '个人办公运行时尚未就绪' }
    }
    wireEmbedSinks()
    if (typeof embedApi.personalMobileworkInvoke !== 'function') {
      return { ok: false, error: '个人办公鉴权桥未加载' }
    }
    return await embedApi.personalMobileworkInvoke(action, payload || {}, context)
  }

  async function handleDesktopCommand(action, list = []) {
    void appendDiagConsole(`IPC desktop:${action}`)
    if (action === 'shellOpenExternal') {
      const url = String(list[0] || '')
      if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
      return { ok: true }
    }
    if (action === '__executionScoped') {
      const request = list[0] && typeof list[0] === 'object' ? list[0] : {}
      const inner = String(request.command || '')
      const innerArgs = Array.isArray(request.args) ? request.args : []
      return handleDesktopCommand(inner, innerArgs)
    }
    if (action === 'runtimeStatus') {
      return readRuntimeState()
    }
    if (action === 'openworkServerInfo') {
      return openworkServerInfoFromSnap(readRuntimeState())
    }
    if (action === 'runtimeBootstrap' || action === 'prepareFreshRuntime' || action === 'engineRestart') {
      // openwork-server is already attached by ensureRuntime; republish so the
      // renderer can pass sameExecutionIdentity / revision checks.
      const workRoot = roots?.root || resolveWorkRoots()?.root
      const wasRunning = Boolean(liveConnection()?.running)
      const forceRestart = action === 'engineRestart' || action === 'prepareFreshRuntime'
      if (forceRestart && typeof embedApi?.stopPersonalRuntime === 'function') {
        try { embedApi.stopPersonalRuntime() } catch { /* ignore */ }
        connection = null
      }
      if ((!wasRunning || forceRestart) && workRoot && typeof embedApi?.attachPersonalRuntime === 'function') {
        const result = await embedApi.attachPersonalRuntime({ workRoot })
        connection = result?.connection || embedApi.getPersonalConnection?.() || connection
      }
      // Only bump revisions when the connection actually changes. Bumping on
      // every bootstrap makes the renderer treat the server as "already updated"
      // mid-boot and abort with executionIdentityStale / workspace-changed.
      if (!wasRunning || forceRestart) {
        serverConnectionRevision += 1
        engineConnectionRevision += 1
      }
      const snap = publishRuntimeState()
      return { ok: true, embedded: true, snapshotVersion: snap.snapshotVersion }
    }
    if (action === 'engineInfo') {
      return buildRuntimeSnapshot().engine
    }
    if (action === 'runtimeEndpoints') {
      const live = liveConnection()
      const endpoints = typeof embedApi?.personalRuntimeEndpoints === 'function'
        ? embedApi.personalRuntimeEndpoints()
        : {}
      return {
        ...endpoints,
        ...(live?.baseUrl
          ? { openworkServer: { baseUrl: live.baseUrl, token: live.clientToken } }
          : {}),
      }
    }
    if (action === '__pathRoots') {
      const dirName = process.env.MOBILEWORK_DIR_NAME || 'cmcc/.mobilework_team_embed'
      return {
        homeDir: process.env.HOME || '',
        dataDirName: dirName,
        dataRootDir: join(process.env.HOME || '', dirName),
        defaultWorkspaceDir: connection?.workspace || join(process.env.HOME || '', 'cmcc', 'MobileWork_embed', 'workspace'),
        defaultWorkspaceName: 'cmcc/MobileWork_embed',
      }
    }
    if (action === '__homeDir') return process.env.HOME || ''
    if (action === '__joinPath') return join(...list.map(String))
    if (action === '__pathExists') return existsSync(String(list[0] || ''))
    if (action === '__setZoomFactor') return true
    if (action === 'workspaceTakeNotices') return []
    if (action === 'workspaceBootstrap') {
      const empty = { workspaces: [], notices: [], selectedId: '', watchedId: null, activeId: null }
      const live = liveConnection()
      if (!live?.running || !live.baseUrl || !live.clientToken) return empty
      try {
        const res = await fetch(`${live.baseUrl}/workspaces`, {
          headers: {
            Authorization: `Bearer ${live.clientToken}`,
            Accept: 'application/json',
          },
        })
        if (!res.ok) return empty
        const data = await res.json()
        const items = Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.workspaces)
            ? data.workspaces
            : []
        const workspaces = items
          .map((entry) => ({
            id: String(entry?.id || ''),
            name: String(entry?.name || entry?.path || 'Workspace'),
            path: typeof entry?.path === 'string' ? entry.path : null,
            workspaceType: entry?.workspaceType || 'local',
            ...(entry?.isDefault === true ? { isDefault: true } : {}),
          }))
          .filter((entry) => entry.id)
        return {
          workspaces,
          notices: [],
          selectedId: '',
          watchedId: null,
          activeId: data?.activeId || workspaces[0]?.id || null,
        }
      } catch (error) {
        void appendDiagConsole(`workspaceBootstrap failed ${error?.message || error}`)
        return empty
      }
    }
    if (action === 'getWindowClosePref') return { closeBehavior: 'hide' }
    if (action === 'setWindowClosePref') return list[0] || { closeBehavior: 'hide' }
    if (action === 'setActiveSessionCount') return true
    if (action === 'presetModel') return null
    if (action === 'notifyAutoUpdateCheckReady' || action === 'autoUpdateCheckReady') {
      return { ok: true, skipped: true }
    }
    if (action === 'portalBaseUrl') {
      return typeof embedApi?.personalPortalBaseUrl === 'function'
        ? embedApi.personalPortalBaseUrl()
        : null
    }
    if (action === 'officeNetworkCheck') {
      if (typeof embedApi?.personalOfficeNetworkCheck === 'function') {
        return embedApi.personalOfficeNetworkCheck()
      }
      return { reachable: true, skipped: true, target: null }
    }
    return { ok: true, embedded: true, action, args: list }
  }

  function bindInvoke() {
    if (invokeBound) return
    invokeBound = true
    // Same channel as mobilework-public (`window.__MOBILEWORK__.invoke`).
    ipcMain.handle('mobilework:invoke', async (_event, action, payload = {}, context) => {
      try {
        return await dispatchMobilework(action, payload, context)
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'mobilework invoke failed',
        }
      }
    })
    ipcMain.handle('personal-work:mobilework', async (_event, action, payload = {}, context) => {
      try {
        return await dispatchMobilework(action, payload, context)
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'personal-work mobilework invoke failed',
        }
      }
    })
    ipcMain.handle('personal-work:invoke', async (_event, action, args = []) => {
      const list = Array.isArray(args) ? args : [args]
      try {
        return await handleDesktopCommand(action, list)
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

  function defaultBounds(railWidth = 64) {
    const win = getWindow()
    if (!win || win.isDestroyed()) return null
    const { width, height } = win.getContentBounds()
    const rail = Math.max(0, Number(railWidth) || 64)
    return {
      x: rail,
      y: 0,
      width: Math.max(1, width - rail),
      height: Math.max(1, height),
    }
  }

  function applyBounds(bounds) {
    if (!view || !allowShow) return
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    const content = win.getContentBounds()
    // Host module rail is always 64px; never let BrowserView paint over it
    // (bad first layout used to report left=0 and swallow 个人办公/团队协作).
    const rail = Math.max(64, Number(bounds?.railWidth) || 64)
    const fallback = defaultBounds(rail)
    let x = Number(bounds?.x ?? fallback?.x) || rail
    let y = Math.max(0, Number(bounds?.y ?? fallback?.y) || 0)
    let width = Math.max(1, Number(bounds?.width ?? fallback?.width) || 1)
    let height = Math.max(1, Number(bounds?.height ?? fallback?.height) || 1)
    // Guard against a mid-window park (bad first layout / scrolled host).
    if (y > content.height * 0.2 || height < content.height * 0.55) {
      y = 0
      height = Math.max(1, content.height)
    }
    // Hard floor: content pane starts at the rail's right edge.
    x = Math.max(rail, Math.min(x, content.width - 1))
    width = Math.max(1, content.width - x)
    height = Math.min(height, Math.max(1, content.height - y))
    view.setBounds({ x, y, width, height })
  }

  async function ensureRuntime(checkout) {
    const workRoot = resolveWorkRoots(checkout)?.root
    if (!workRoot) return
    const embed = join(workRoot, 'apps', 'desktop', 'electron', 'personal-embed.mjs')
    if (!existsSync(embed)) return
    try {
      embedApi = await import(pathToFileURL(embed).href)
      // Match historical `MOBILEWORK_ENV=prod pnpm dev` — default prod unless uat is set.
      if (typeof embedApi.applyPersonalDesktopEnv === 'function') {
        embedApi.applyPersonalDesktopEnv()
      }
      wireEmbedSinks()
      if (typeof embedApi.attachPersonalRuntime === 'function') {
        const result = await embedApi.attachPersonalRuntime({ workRoot })
        connection = result?.connection || embedApi.getPersonalConnection?.() || null
      }
      publishRuntimeState()
    } catch (error) {
      console.warn('[personal-work] runtime attach failed', error)
    }
  }

  let embedChrome = 'personal'
  let embedRoute = '/session'

  async function show({ checkout, bounds, path = '/session', chrome = 'personal' }) {
    const generation = ++showGeneration
    allowShow = true
    bindInvoke()
    const win = getWindow()
    const shell = await ensureOrigin(checkout)
    if (generation !== showGeneration || !allowShow) return { ok: true, mode: 'hidden', suppressed: true }
    await ensureRuntime(checkout)
    if (generation !== showGeneration || !allowShow) return { ok: true, mode: 'hidden', suppressed: true }
    // 能力库已改为本地静态页，不再走 library chrome；个人办公始终会话首页。
    const route = normalizeEmbedPath(chrome === 'library' ? '/session' : path)
    const url = `${shell}/#${route}`
    const prevChrome = embedChrome
    const prevRoute = embedRoute
    embedChrome = 'personal'
    embedRoute = route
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
          // UI is served from 127.0.0.1:<static> while openwork is
          // 127.0.0.1:<api>. Server CORS defaults to `*` which browsers reject
          // for credentialed fetches — same-machine embed only.
          webSecurity: false,
        },
      })
      // Manual bounds only — autoResize keeps a bad initial y/height forever.
      view.setAutoResize({ width: false, height: false, horizontal: false, vertical: false })
      view.webContents.on('console-message', (...args) => {
        // Electron 28+: ConsoleMessageEvent; older: (event, level, message, line, sourceId)
        const first = args[0]
        const level = first?.level ?? args[1]
        const message = first?.message ?? args[2]
        const line = first?.line ?? args[3]
        const sourceId = first?.sourceId ?? args[4]
        void appendDiagConsole(`L${level} ${sourceId}:${line} ${message}`)
      })
      view.webContents.on('did-fail-load', (_e, code, desc, validatedURL, isMainFrame) => {
        void appendDiagConsole(`FAIL code=${code} main=${isMainFrame} ${desc} ${validatedURL}`)
      })
      view.webContents.on('did-finish-load', () => {
        if (!allowShow) {
          hide()
          return
        }
        void view.webContents.executeJavaScript(injectEmbedLayoutScript(embedChrome, embedRoute)).catch(() => undefined)
        const script = injectConnectionScript(connection || embedApi?.getPersonalConnection?.())
        if (script !== 'void 0') {
          void view.webContents.executeJavaScript(script).catch(() => undefined)
        }
        publishRuntimeState()
        // Capture page state after React has a beat to paint.
        setTimeout(() => {
          if (!allowShow) return
          void dumpBrowserViewDiag(view, { phase: 'did-finish-load+1.5s', connection })
        }, 1500)
        setTimeout(() => {
          if (!allowShow) return
          void dumpBrowserViewDiag(view, { phase: 'did-finish-load+4s', connection })
        }, 4000)
      })
    }
    if (generation !== showGeneration || !allowShow) return { ok: true, mode: 'hidden', suppressed: true }
    if (!visible) {
      win.setBrowserView(view)
      visible = true
    }
    applyBounds(bounds || defaultBounds(bounds?.railWidth))
    const currentUrl = view.webContents.getURL?.() || ''
    const alreadyLoaded = currentUrl.startsWith(shell)
    const hash = (() => {
      try {
        return new URL(currentUrl).hash || ''
      } catch {
        return ''
      }
    })()
    const onWrongRoute = alreadyLoaded && hash !== `#${route}`
    const leavingLibrary = prevChrome === 'library' || prevRoute !== route
    // 个人办公必须回到会话首页+侧栏：路由不对或刚离开能力库时硬加载，避免卡在技能市场。
    if (!alreadyLoaded || onWrongRoute || leavingLibrary) {
      await view.webContents.loadURL(url)
    } else {
      await view.webContents.executeJavaScript(injectEmbedLayoutScript('personal', route)).catch(() => undefined)
      publishRuntimeState()
    }
    if (generation !== showGeneration || !allowShow) {
      hide()
      return { ok: true, mode: 'hidden', suppressed: true }
    }
    setTimeout(() => {
      if (!allowShow || generation !== showGeneration || !view || view.webContents.isDestroyed()) return
      void view.webContents.executeJavaScript(injectEmbedLayoutScript('personal', embedRoute)).catch(() => undefined)
    }, 300)
    setTimeout(() => {
      if (!allowShow || generation !== showGeneration || !view || view.webContents.isDestroyed()) return
      void view.webContents.executeJavaScript(injectEmbedLayoutScript('personal', embedRoute)).catch(() => undefined)
    }, 1200)
    return { ok: true, mode: 'browser-view', url, connection, reused: alreadyLoaded && !onWrongRoute && !leavingLibrary }
  }

  async function diag() {
    let modelsList = null
    let mcpList = null
    let pageFetch = null
    try {
      modelsList = await dispatchMobilework('models:list', {})
    } catch (error) {
      modelsList = { threw: String(error?.message || error) }
    }
    try {
      mcpList = await dispatchMobilework('mcp:list', {})
    } catch (error) {
      mcpList = { threw: String(error?.message || error) }
    }
    try {
      if (view && !view.webContents.isDestroyed()) {
        const live = liveConnection()
        const base = JSON.stringify(live?.baseUrl || '')
        const token = JSON.stringify(live?.clientToken || '')
        const host = JSON.stringify(live?.hostToken || '')
        pageFetch = await view.webContents.executeJavaScript(`(async () => {
          const base = ${base};
          const token = ${token};
          const host = ${host};
          if (!base || !token) return { ok: false, error: 'no-connection' };
          const headers = {
            Authorization: 'Bearer ' + token,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-OpenWork-Host-Token': host,
          };
          const out = {};
          for (const [name, path, init] of [
            ['health', '/health', {}],
            ['workspaces', '/workspaces', {}],
            ['bootstrap', '/workspaces/bootstrap', { method: 'POST', body: '{}' }],
          ]) {
            try {
              const res = await fetch(base + path, { ...init, headers });
              out[name] = { status: res.status, body: (await res.text()).slice(0, 300) };
            } catch (e) {
              out[name] = { error: String(e && e.message || e) };
            }
          }
          return out;
        })()`)
      }
    } catch (error) {
      pageFetch = { threw: String(error?.message || error) }
    }
    return dumpBrowserViewDiag(view, {
      phase: 'manual-diag',
      visible,
      connection: liveConnection(),
      runtime: readRuntimeState(),
      modelsList,
      mcpList,
      pageFetch,
      openworkServerInfo: openworkServerInfoFromSnap(readRuntimeState()),
    })
  }

  function bounds(next) {
    if (!allowShow) return { ok: true, skipped: true }
    applyBounds(next)
    return { ok: true }
  }

  function hide() {
    showGeneration += 1
    allowShow = false
    const win = getWindow()
    if (view) {
      try {
        view.setBounds({ x: -10000, y: 0, width: 1, height: 1 })
      } catch { /* ignore */ }
    }
    if (win && !win.isDestroyed() && view) {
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

  /** 能力库知识页：只拉起 personal openwork，不展示 BrowserView。 */
  async function openwork({ checkout } = {}) {
    bindInvoke()
    await ensureRuntime(checkout)
    const info = openworkServerInfoFromSnap(readRuntimeState())
    if (!info?.running || !info?.baseUrl) {
      return {
        ok: false,
        error: '个人办公引擎未就绪，请先打开一次个人办公后再试',
        openwork: info,
      }
    }
    return {
      ok: true,
      baseUrl: info.baseUrl,
      token: info.clientToken || info.ownerToken || null,
      hostToken: info.hostToken || null,
      openwork: info,
    }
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

  return { show, hide, bounds, diag, openwork, dispose, resolveWorkRoots: () => resolveWorkRoots() }
}

export function isPersonalWorkAction(type) {
  return (
    type === 'personal-show' ||
    type === 'personal-hide' ||
    type === 'personal-bounds' ||
    type === 'personal-openwork'
  )
}
