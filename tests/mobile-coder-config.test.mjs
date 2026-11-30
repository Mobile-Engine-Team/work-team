import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { configureMobileCoder, mobileCoderConfigPath } from '../packages/execution-bridge/mobile-coder-config.js'

test('Mobile Coder 在执行端独立 HOME 获得原生模型配置，更新模型时替换旧凭据', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-mc-config-'))
  const home = join(root, 'device')
  try {
    await mkdir(home)
    const settings = { baseUrl: 'https://models.example.test/v1', model: 'first-model', apiKey: 'test-secret-first' }
    const path = mobileCoderConfigPath(home)
    await writeFile(join(root, 'model.private.json'), JSON.stringify(settings))
    assert.equal(await configureMobileCoder(home, root), true)
    let config = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(config.model, 'workbench/first-model')
    assert.equal(config.provider.workbench.options.apiKey, settings.apiKey)
    assert.equal(config.provider.workbench.options.baseURL, settings.baseUrl)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    await writeFile(join(root, 'model.private.json'), JSON.stringify({ ...settings, model: 'second-model', apiKey: 'test-secret-second' }))
    await configureMobileCoder(home, root)
    const raw = await readFile(path, 'utf8')
    config = JSON.parse(raw)
    assert.equal(config.model, 'workbench/second-model')
    assert.equal(raw.includes('test-secret-first'), false)
    assert.deepEqual(Object.keys(config.provider.workbench.models), ['second-model'])
    await rm(join(root, 'model.private.json'))
    assert.equal(await configureMobileCoder(home, root), false)
    await assert.rejects(stat(path), { code: 'ENOENT' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('无效模型配置在启动前返回可读错误，不回显配置或凭据', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-mc-invalid-'))
  try {
    for (const raw of ['{', JSON.stringify({ model: 'model', apiKey: '!missing', baseUrl: 'https://example.test' })]) {
      await writeFile(join(root, 'model.private.json'), raw)
      await assert.rejects(configureMobileCoder(join(root, 'home'), root), /^Error: Mobile Coder 模型配置无效，请重新配置模型服务。$/)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})
