import { build, loadConfigFromFile, mergeConfig } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resourceSources } from './resource-source-resolver.mjs'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = resolve(root, '../work/apps/app')
const mode = process.env.MOBILEWORK_ENV === 'uat' ? 'uat' : 'prod'
process.env.MOBILEWORK_ENV = mode
const loaded = await loadConfigFromFile({ command: 'build', mode }, resolve(work, 'vite.config.ts'))
if (!loaded) throw new Error('无法读取个人办公构建配置')
const previousDirectory = process.cwd()
process.chdir(work)
try {
  await build(mergeConfig(loaded.config, {
    configFile: false, root: work, mode, logLevel: 'warn', plugins: [resourceSources()],
    build: { outDir: resolve(root, '.local/personal-office'), emptyOutDir: true, reportCompressedSize: false },
  }))
} finally { process.chdir(previousDirectory) }
console.log('Built personal office with light theme and responsive sidebar')
