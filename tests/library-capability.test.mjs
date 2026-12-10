import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('module rail opens library with skills section', async () => {
  const rail = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/module-rail.tsx'), 'utf8')
  assert.match(rail, /view=library&section=skills/)
  assert.match(rail, /view === "library"/)
  assert.doesNotMatch(rail, /view=agents/)
})

test('resource page selects original work surfaces and local management pages', async () => {
  const page = await readFile(join(root, 'packages/ui-workspace-shell/views/library/library-page.tsx'), 'utf8')
  assert.match(page, /LibrarySkillsPage/)
  assert.match(page, /LibraryToolsPage/)
  assert.match(page, /LibraryKnowledgePage/)
  assert.match(page, /LibraryModelsPage/)
  assert.match(page, /LibraryMemoryPage/)
  assert.match(page, /team:personalHide/)
  assert.doesNotMatch(page, /LibraryEmbed/)
  assert.doesNotMatch(page, /libraryEmbedPath/)
})

test('library view keeps nav open and hides personal BrowserView', async () => {
  const workbench = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/workbench.tsx'), 'utf8')
  assert.match(workbench, /view!=="inbox"&&\(!collapsed\|\|isLibrary\)/)
  assert.match(workbench, /setCollapsed\(false\)/)
  assert.match(workbench, /view!=="library"/)
  const rail = await readFile(join(root, 'packages/ui-workspace-shell/views/workbench/module-rail.tsx'), 'utf8')
  assert.match(rail, /team:personalHide/)
  assert.match(rail, /finally\(\(\) => open\(`\/team\/\$\{resourceBase\}\?view=library/)
  const personalWork = await readFile(join(root, 'desktop/personal-work.mjs'), 'utf8')
  assert.match(personalWork, /allowShow/)
  assert.match(personalWork, /showGeneration/)
  assert.match(personalWork, /suppressed: true/)
})

test('library sections are local (no embedPath)', async () => {
  const sections = await readFile(join(root, 'packages/ui-workspace-shell/views/library/sections.ts'), 'utf8')
  assert.match(sections, /id: "skills"/)
  assert.match(sections, /id: "tools"/)
  assert.match(sections, /id: "knowledge"/)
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
