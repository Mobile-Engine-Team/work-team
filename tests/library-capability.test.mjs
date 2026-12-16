import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('module rail opens shared tools for teams and personal skills without a team', async () => {
  const rail = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/module-rail.tsx'), 'utf8')
  assert.match(rail, /view=library&section=tools/)
  assert.match(rail, /view=library&section=skills&scope=personal/)
  assert.match(rail, /view === "library"/)
  assert.doesNotMatch(rail, /view=agents/)
})

test('resource page selects separate personal and team capability sources', async () => {
  const page = await readFile(join(root, 'packages/ui-workspace-shell/views/library/library-page.tsx'), 'utf8')
  assert.match(page, /LibrarySkillsPage/)
  assert.match(page, /LibraryToolsPage/)
  assert.doesNotMatch(page, /LibraryKnowledgePage/)
  assert.doesNotMatch(page, /LibraryModelsPage/)
  assert.doesNotMatch(page, /LibraryMemoryPage/)
  assert.match(page, /listWorkspaceMcpServers\(workspace.id\)/)
  assert.match(page, /team:personalHide/)
  assert.doesNotMatch(page, /LibraryEmbed/)
  assert.doesNotMatch(page, /libraryEmbedPath/)
})

test('library view uses a single rail and hides personal BrowserView', async () => {
  const workbench = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/workbench.tsx'), 'utf8')
  assert.match(workbench, /view!=="inbox"&&!isLibrary&&!collapsed&&<aside/)
  const rail = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/module-rail.tsx'), 'utf8')
  assert.match(rail, /team:personalHide/)
  assert.match(rail, /finally\(\(\) => open\(teamBase \? `\/team\/\$\{teamBase\}\?view=library/)
  const personalWork = await readFile(join(root, 'desktop/personal-work.mjs'), 'utf8')
  assert.match(personalWork, /allowShow/)
  assert.match(personalWork, /showGeneration/)
  assert.match(personalWork, /suppressed: true/)
})

test('library sections are local (no embedPath)', async () => {
  const sections = await readFile(join(root, 'packages/ui-workspace-shell/views/library/sections.ts'), 'utf8')
  assert.match(sections, /id: "skills"/)
  assert.match(sections, /id: "tools"/)
  assert.match(sections, /id: "providers"/)
  assert.doesNotMatch(sections, /id: "(knowledge|models|memory)"/)
  assert.doesNotMatch(sections, /embedPath/)
  assert.doesNotMatch(sections, /\/experts\/skills/)
  assert.doesNotMatch(sections, /\/knowledge/)
})

test('skills and tools use native resource components', async () => {
  for (const page of ['skills', 'tools']) {
    const source = await readFile(join(root, `packages/ui-workspace-shell/views/library/pages/${page}.tsx`), 'utf8')
    assert.match(source, /NativeResourcePage/)
    assert.ok(source.includes(`section="${page}"`))
    assert.doesNotMatch(source, /ResourceSurface|iframe|LIBRARY_SKILLS|LIBRARY_TOOLS/)
  }
})

test('personal office hard-resets to session and never stays on library routes', async () => {
  const personal = await readFile(join(root, 'desktop/personal-work.mjs'), 'utf8')
  assert.match(personal, /onWrongRoute/)
  assert.match(personal, /leavingLibrary/)
  assert.match(personal, /loadURL\(url\)/)
  assert.match(personal, /sidebar: true/)
  assert.doesNotMatch(personal, /sidebar: false/)
  const page = await readFile(join(root, 'packages/ui-workspace-shell/views/personal/personal-office.tsx'), 'utf8')
  assert.match(page, /path: "\/session"/)
  assert.match(page, /chrome: "personal"/)
})
