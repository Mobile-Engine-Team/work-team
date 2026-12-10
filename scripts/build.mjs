import { resourceSources } from './resource-source-resolver.mjs'
import { execFileSync } from 'node:child_process'
import { rendererNotices } from './renderer-notices.mjs'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const app = resolve(root, 'desktop/renderer')
const shell = '@team-workbench/ui-workspace-shell/client'
const shellDir = resolve(root, 'packages/ui-workspace-shell')
const workAppSrc = resolve(root, '..', 'work', 'apps', 'app', 'src')
const nativeResources = resourceSources({ native: true })
const shared = new Set(['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'])

if (process.env.WORKBENCH_SKIP_PERSONAL_BUILD !== '1') execFileSync(process.execPath, [resolve(root, 'scripts/build-personal-office.mjs')], { stdio: 'inherit', env: process.env })

// DSH injects shared React instances; page plugins use the workspace shell context.
function sources(pagePlugin) {
  return {
    name: 'workbench-renderer-sources',
    enforce: 'pre',
    transform(code, id) { return nativeResources.transform(code, id) },
    async resolveId(id, importer, options) {
      if (pagePlugin && (
        ['@tanstack/react-query', 'react-router-dom', '@multica/core/api'].includes(id)
        || (id.startsWith('.') && importer && resolve(dirname(importer), id) === resolve(app, 'vendor/multica-core/api'))
        || (importer && /(?:^|\/)(?:client|ui)$/.test(id) && id.startsWith('.') &&
          [resolve(shellDir, 'views/team/client'), resolve(shellDir, 'views/team/ui')].includes(resolve(dirname(importer), id)))
      )) return { id: shell, external: true }
      if (id === '@pg' || id.startsWith('@pg/')) {
        const rest = id === '@pg' ? '' : id.slice(4)
        return this.resolve(resolve(shellDir, 'playground-a2ui', rest), importer, { skipSelf: true })
      }
      // Personal office can import MobileWork app modules from the sibling work checkout.
      if (id === '@mobilework/app' || id.startsWith('@mobilework/app/')) {
        const rest = id === '@mobilework/app' ? 'index.react.tsx' : id.slice('@mobilework/app/'.length)
        return this.resolve(resolve(workAppSrc, rest), importer, { skipSelf: true })
      }
      const resource = await nativeResources.resolveId.call(this, id, importer, options)
      if (resource) return resource
      if (id.startsWith('@/')) return this.resolve(resolve(app, 'src', id.slice(2)), importer, { skipSelf: true })
      return null
    },
  }
}

for (const name of (await readdir(resolve(root, 'packages'))).filter(name => name.startsWith('ui-'))) {
  const dir = resolve(root, 'packages', name)
  const pagePlugin = name !== 'ui-workspace-shell'
  const modules = new Set()
  const recordModules = () => ({
    name: 'workbench-package-notices',
    moduleParsed(module) { modules.add(module.id) },
  })
  const config = {
    root: app, configFile: false, envFile: false, publicDir: false, logLevel: 'warn',
    plugins: [sources(pagePlugin), recordModules(), ...(!pagePlugin ? [tailwindcss()] : [])],
    esbuild: { jsx: 'automatic' },
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.VITE_MOBILEWORK_PRODUCT_NAME': '"MobileWork"',
      'import.meta.env.VITE_MOBILEWORK_PRODUCT_VERSION': '"MW-V1.0.1"',
      'import.meta.env.VITE_MW_DEMO_PASSWORD_AUTH': '"1"',
    },
    worker: { format: 'es', plugins: () => [sources(false), recordModules()], rollupOptions: { output: { inlineDynamicImports: true } } },
    build: {
      write: false, target: 'es2022', minify: 'esbuild', assetsInlineLimit: () => true,
      // Let the DSH loader inject its own React singletons.
      lib: { entry: resolve(dir, 'client.jsx'), formats: ['cjs'], fileName: 'client' },
      rollupOptions: {
        external: id => shared.has(id) || (pagePlugin && id === shell),
        output: { exports: 'named', inlineDynamicImports: true },
        onwarn(warning, warn) {
          if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning)
        },
      },
    },
  }
  const outputs = await build(config)
  const chunk = outputs[0].output.find(file => file.type === 'chunk' && file.isEntry)
  await mkdir(resolve(dir, 'dist'), { recursive: true })
  await writeFile(resolve(dir, 'dist/client.js'), `window.__ModuleLoader__.load({
  id: ${JSON.stringify('@team-workbench/' + name)},
  factory(require) {
    const exports = {};
    ${chunk.code}
    return exports;
  }
})\n`)
  await writeFile(resolve(dir, 'dist/THIRD-PARTY-NOTICES.txt'), rendererNotices(modules, resolve(shellDir, 'assets')))
  console.log('Built ' + name)
}
