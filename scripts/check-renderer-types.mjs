// Type-check the renderer, including its local shared components and SDK.
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const app = resolve(root, 'desktop/renderer')
const shell = resolve(root, 'packages/ui-workspace-shell')
const fromApp = createRequire(resolve(root, 'package.json'))
const options = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX, strict: true, noEmit: true, skipLibCheck: true, allowJs: true,
  baseUrl: app,
  paths: {
    // Match the build's shared React instance and playground aliases.
    'react': [fromApp.resolve('@types/react/package.json').replace(/package\.json$/, 'index.d.ts')],
    'react/*': [resolve(dirname(fromApp.resolve('@types/react/package.json')), '*')],
    '@pg/*': [resolve(shell, 'playground-a2ui/*')],
    '@resources/native': [resolve(root, 'desktop/resource-pages/native-page.d.ts')],
    '@/*': ['./src/*'],
    '@team-workbench/ui-workspace-shell/client': [resolve(shell, 'client.jsx')],
  },
  types: [], resolveJsonModule: true, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
}
const entries = [resolve(app, 'globals.d.ts'), fromApp.resolve('@types/node/package.json').replace(/package\.json$/, 'index.d.ts'), resolve(dirname(fromApp.resolve('vite/package.json')), 'client.d.ts'),
  ...['workspace-shell','inbox','members','squads','tasks'].map(n=>resolve(root, 'packages/ui-' + n + '/client.jsx'))]
const program = ts.createProgram(entries, options)
const diagnostics = ts.getPreEmitDiagnostics(program)
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }))
  process.exitCode = 1
}
