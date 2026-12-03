import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  desktopExecutorCandidates,
  discoverMulticaExecutorEnv,
  mergeProductPath,
} from '../packages/execution-bridge/multica-discover.js'

test('Windows Codex Desktop layouts match Multica defaults', () => {
  const home = String.raw`C:\Users\demo`
  const got = desktopExecutorCandidates({ platform: 'win32', home, env: {} })
  assert.equal(got.MULTICA_CODEX_PATH[0], join(home, '.codex', '.sandbox-bin', 'codex.exe'))
  assert.ok(got.MULTICA_CODEX_PATH.some((p) => p.endsWith(join('packages', 'standalone', 'current', 'bin', 'codex.exe'))))
})

test('macOS Codex Desktop layouts keep ChatGPT before Codex.app', () => {
  const home = '/Users/demo'
  const got = desktopExecutorCandidates({ platform: 'darwin', home, env: {} })
  assert.equal(got.MULTICA_CODEX_PATH[0], '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')
  assert.ok(got.MULTICA_ZCODE_PATH[0].includes('ZCode.app'))
})

test('discover pins real-home Codex when MULTICA_CODEX_PATH is unset', () => {
  const home = mkdtempSync(join(tmpdir(), 'wt-codex-'))
  const binary = join(home, '.codex', '.sandbox-bin', 'codex.exe')
  mkdirSync(join(home, '.codex', '.sandbox-bin'), { recursive: true })
  writeFileSync(binary, '')
  const found = discoverMulticaExecutorEnv({ platform: 'win32', home, env: {} })
  assert.equal(found.MULTICA_CODEX_PATH, binary)
})

test('mergeProductPath prepends existing user bin dirs', () => {
  const home = mkdtempSync(join(tmpdir(), 'wt-path-'))
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  const merged = mergeProductPath('/usr/bin', home, 'linux', {})
  assert.ok(merged.startsWith(bin))
})
