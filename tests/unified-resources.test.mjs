import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import ts from 'typescript'

async function importTypeScript(path) {
  const source=await readFile(new URL('../'+path,import.meta.url),'utf8')
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}})
  return import('data:text/javascript;base64,'+Buffer.from(outputText).toString('base64'))
}

test('default desktop personal pane at 1116px can expand in overlay mode',async()=>{
  const sidebar=await importTypeScript('desktop/personal-shell/sidebar-responsive.ts')
  const viewportMode=sidebar.resolveSidebarViewportMode({width:1116,height:810,desktop:true,previouslyConstrained:false})
  const presentation=sidebar.resolveSidebarPresentation({viewportMode,sidebarOpen:true,forceDockedOpen:false})
  assert.equal(presentation.open,false)
  assert.equal(presentation.overlayMode,true)
  const wide=sidebar.resolveSidebarViewportMode({width:1300,height:810,desktop:true,previouslyConstrained:true})
  assert.deepEqual(sidebar.resolveSidebarPresentation({viewportMode:wide,sidebarOpen:true,forceDockedOpen:false}),{open:true,forceCollapsed:false,overlayMode:false})
})

test('theme APIs always resolve to light, including requests for dark or system',async()=>{
  const theme=await importTypeScript('desktop/personal-shell/theme.ts')
  let notifications=0
  const stop=theme.subscribeToTheme(()=>notifications++)
  for(const value of ['dark','system','light']){
    theme.setThemeMode(value)
    assert.equal(theme.getInitialThemeMode(),'light')
    assert.equal(theme.getResolvedThemeMode(),'light')
  }
  stop();assert.equal(notifications,3)
})

test('resources render native page components and cannot manipulate the personal sidebar',async()=>{
  const page=await readFile(new URL('../desktop/resource-pages/native-page.tsx',import.meta.url),'utf8')
  assert.match(page,/<SkillsTabContent/)
  assert.match(page,/<ConnectorsTabContent/)
  assert.doesNotMatch(page,/<iframe|ResourceSurface|ExpertWorkspacePage|AppRoot|TopTabs|ModuleCollapsedHeaderActions|personalShow/)
  const personal=await readFile(new URL('../desktop/personal-work.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(personal,/LIBRARY_EMBED_CSS|const hideSidebar|new MutationObserver/)
  assert.match(personal,/work-resources:prepare/)
  const header=await readFile(new URL('../desktop/resource-pages/adapters/module-layout.tsx',import.meta.url),'utf8')
  assert.doesNotMatch(header,/useShellConfig|useModuleShellOutlet|SessionCollapsedHeaderActions/)
  const store=await readFile(new URL('../desktop/personal-shell/ui-state-store.ts',import.meta.url),'utf8')
  assert.match(store,/__MOBILEWORK_PERSONAL_EMBED__/)
})
