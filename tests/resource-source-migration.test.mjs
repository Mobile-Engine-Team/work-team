import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

test('resource sources match the upstream snapshot and explicit desktop overrides', async () => {
  const root = resolve('desktop/resource-pages')
  const manifest = JSON.parse(await readFile(resolve(root, 'source-manifest.json'), 'utf8'))
  assert.equal(Object.keys(manifest.files).length, 48)
  for (const name of Object.keys(manifest.desktopOverrides)) {
    assert.ok(Object.hasOwn(manifest.files, name), name)
  }
  for (const [name, hash] of Object.entries(manifest.files)) {
    const source = await readFile(resolve(root, 'domains', name))
    assert.equal(
      createHash('sha256').update(source).digest('hex'),
      manifest.desktopOverrides[name] ?? hash,
      name,
    )
  }
})
