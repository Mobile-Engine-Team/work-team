import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('shell routes personal office and bounces host /session back to team', async () => {
  const client = await readFile(join(root, 'packages/ui-workspace-shell/client.jsx'), 'utf8')
  assert.match(client, /path="\/personal"/)
  assert.match(client, /PersonalOfficePage/)
  assert.match(client, /takeRememberedTeamRoute/)
  assert.match(client, /\/\(session/)
})

test('module rail opens /personal for 个人办公', async () => {
  const rail = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/module-rail.tsx'), 'utf8')
  assert.match(rail, /open\("\/personal"\)/)
  assert.match(rail, /mode === "personal"/)
  assert.doesNotMatch(rail, /open\(`\/team\/\$\{personal\.slug\}`\)/)
})

test('desktop personal work controller exists', async () => {
  const personal = await readFile(join(root, 'desktop/personal-work.mjs'), 'utf8')
  assert.match(personal, /createPersonalWorkController/)
  assert.match(personal, /BrowserView/)
  const main = await readFile(join(root, 'desktop/main.mjs'), 'utf8')
  assert.match(main, /personal-show/)
  assert.match(main, /createPersonalWorkController/)
})

test('execution bridge exposes personal desktop actions', async () => {
  const bridge = await readFile(join(root, 'packages/execution-bridge/index.js'), 'utf8')
  assert.match(bridge, /team:personalShow/)
  assert.match(bridge, /personal-show/)
})

test('team default landing prefers team workspaces over Multica personal', async () => {
  const page = await readFile(join(root, 'packages/ui-workspace-shell/views/team/team-page.tsx'), 'utf8')
  assert.match(page, /spaces\.data\.filter\(w => w\.kind !== "personal"\)/)
  assert.match(page, /navigate\("\/personal"/)
})

test('join team hides personal BrowserView and stays on team hash', async () => {
  const page = await readFile(join(root, 'packages/ui-workspace-shell/views/team/team-page.tsx'), 'utf8')
  assert.match(page, /hidePersonalOffice/)
  assert.match(page, /rememberTeamRoute\(`\/team\/\$\{/)
  assert.match(page, /navigate\(`\/team\/\$\{joinedSlug\}`, \{ replace: true \}\)/)
  assert.doesNotMatch(page, /navigate\(`\/team\/\$\{joinedSlug\}\?view=settings`/)
})

test('personal embed runtime and preload exist for same-window work', async () => {
  const embed = await readFile(join(root, 'work/apps/desktop/electron/personal-embed.mjs'), 'utf8')
  assert.match(embed, /attachPersonalRuntime/)
  assert.match(embed, /openwork-server|cli\.ts/)
  const preload = await readFile(join(root, 'desktop/personal-preload.cjs'), 'utf8')
  assert.match(preload, /__MOBILEWORK_ELECTRON__/)
  const personal = await readFile(join(root, 'desktop/personal-work.mjs'), 'utf8')
  assert.match(personal, /openwork\.server\.urlOverride/)
  assert.match(personal, /runtimeStatus/)
})
