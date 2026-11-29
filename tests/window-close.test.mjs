import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {shouldKeepWindow} from '../desktop/window-close.mjs'

test('window close follows only the current profile and never traps native Quit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wb-close-'))
  t.after(() => rm(directory, {recursive:true,force:true}))
  const file = join(directory, 'device-preferences.json')
  const normal = {quitting:false,hasTray:true}
  assert.equal(shouldKeepWindow(directory,normal),false)
  await writeFile(file,JSON.stringify({close:'保留窗口'}))
  assert.equal(shouldKeepWindow(directory,normal),true)
  assert.equal(shouldKeepWindow(directory,{...normal,quitting:true}),false)
  assert.equal(shouldKeepWindow(directory,{...normal,hasTray:false}),false)
  await writeFile(file,JSON.stringify({close:'退出'}))
  assert.equal(shouldKeepWindow(directory,normal),false)
  await writeFile(file,'broken')
  assert.equal(shouldKeepWindow(directory,normal),false)
})
