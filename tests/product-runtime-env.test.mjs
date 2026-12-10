import assert from 'node:assert/strict'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { productHome, productPiAgentDir, productShellEnv, productXdgEnv } from '../packages/execution-bridge/product-runtime-env.js'

test('productHome ignores isolated HOME and uses the login home', () => {
  const previous = process.env.HOME
  process.env.HOME = '/tmp/workbench-isolated-home'
  try {
    assert.equal(productHome(), os.userInfo().homedir)
  } finally {
    if (previous === undefined) delete process.env.HOME
    else process.env.HOME = previous
  }
})

test('product XDG and Pi dirs stay on the real user product paths', () => {
  const home = '/Users/example'
  assert.deepEqual(productXdgEnv(home), {
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache'),
  })
  assert.equal(productPiAgentDir(home), join(home, '.pi', 'agent'))
})

test('Windows executors discover their native shell instead of spawning /bin/sh', () => {
  assert.deepEqual(productShellEnv('win32', {SHELL:'/bin/zsh'}), {})
  assert.deepEqual(productShellEnv('darwin', {SHELL:'/bin/zsh'}), { SHELL: '/bin/zsh' })
  assert.deepEqual(productShellEnv('linux', {SHELL:'/bin/bash'}), { SHELL: '/bin/bash' })
  assert.deepEqual(productShellEnv('linux', {}), {})
  assert.deepEqual(productShellEnv('darwin', {SHELL:'  /bin/zsh  '}), {SHELL:'/bin/zsh'})
})
