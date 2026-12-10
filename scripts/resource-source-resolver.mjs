import { existsSync } from 'node:fs'
import { dirname, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = resolve(root, '..', 'work/apps/app/src')
const local = resolve(root, 'desktop/resource-pages')
const personal = resolve(root, 'desktop/personal-shell')
const overrides = new Map([
  [resolve(work,'app/theme.ts'),resolve(personal,'theme.ts')],
  [resolve(work,'react-app/shell/ui-state-store.ts'),resolve(personal,'ui-state-store.ts')],
  [resolve(work,'react-app/shell/sidebar-responsive.ts'),resolve(personal,'sidebar-responsive.ts')],
  [resolve(work,'react-app/domains/settings/mobilework/pages/system.tsx'),resolve(personal,'system.tsx')],
])
export function resourceSources({ native = false } = {}) {
  const mapped = new Map(overrides)
  if(native) mapped.set(resolve(work,'react-app/domains/auth/auth-provider.tsx'),resolve(local,'adapters/auth-provider.tsx'))
  if(native) mapped.set(resolve(work,'react-app/shell/module-layout.tsx'),resolve(local,'adapters/module-layout.tsx'))
  const reverse = new Map([...mapped].map(([a,b])=>[b,a]))
  return {
    name: 'workbench-resource-source-boundary', enforce: 'pre',
    transform(code, id) {
      if (!native || !(id.startsWith(work + sep) || id.startsWith(local + sep))) return null
      const next = code.replace(/\b__MOBILEWORK_ELECTRON__\b/g, '__WORK_RESOURCES_DESKTOP__').replace(/\b__MOBILEWORK__\b/g, '__WORK_RESOURCES_BRIDGE__')
      return next === code ? null : {code:next,map:null}
    },
    async resolveId(id, importer, options) {
      if(id.startsWith('@composer-icons/')) return resolve(work, '../../desktop/resources/icons', id.slice('@composer-icons/'.length))
      if(id==='@resources/native') return resolve(local,'native-page.tsx')
      if(id==='@workbench/router') return this.resolve('react-router-dom', resolve(root,'packages/ui-workspace-shell/client.jsx'), {...options,skipSelf:true})
      const scoped=importer && (importer.startsWith(work+sep)||importer.startsWith(local+sep)||importer.startsWith(personal+sep))
      if(!scoped && !id.startsWith(work+sep)) return null
      if(native && scoped && id==='react-router-dom' && !importer.endsWith('router.tsx')) return resolve(local,'adapters/router.tsx')
      if(native && scoped && ['react-router-dom','@tanstack/react-query'].includes(id)) return this.resolve(id, resolve(root,'packages/ui-workspace-shell/client.jsx'), {...options,skipSelf:true})
      let originalImporter=reverse.get(importer)||importer
      if(importer?.startsWith(resolve(local,'domains')+sep)) originalImporter=resolve(work,'react-app/domains',relative(resolve(local,'domains'),importer))
      const target=id.startsWith('@/')?resolve(work,id.slice(2)):id
      const resolved=await this.resolve(target,originalImporter,{...options,skipSelf:true})
      if(!resolved) return null
      if(mapped.has(resolved.id)) return {...resolved,id:mapped.get(resolved.id)}
      if(native && resolved.id.startsWith(resolve(work,'react-app/domains')+sep)) {
        const migrated=resolve(local,'domains',relative(resolve(work,'react-app/domains'),resolved.id))
        if(existsSync(migrated)) return {...resolved,id:migrated}
      }
      return resolved
    },
  }
}
