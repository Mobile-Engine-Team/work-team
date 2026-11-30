import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const mobileCoderConfigPath = directory => join(directory, 'mobile-coder', 'config', 'mobile-coder', 'mobile-coder.json')

// Each signed-in device has its own HOME. The CLI cannot see the product's
// model settings there unless we explicitly provision its native config.
export async function configureMobileCoder(directory, runtime) {
  const target = mobileCoderConfigPath(directory)
  let model
  try { model = JSON.parse(await readFile(join(runtime, 'model.private.json'), 'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Mobile Coder 模型配置无效，请重新配置模型服务。')
    await rm(target, { force: true })
    return false
  }
  if (![model.baseUrl, model.model, model.apiKey].every(value => typeof value === 'string' && value.trim()) || model.apiKey.startsWith('!')) {
    throw new Error('Mobile Coder 模型配置无效，请重新配置模型服务。')
  }
  const config = {
    autoupdate: false, share: 'disabled', enabled_providers: ['workbench'],
    model: `workbench/${model.model}`, small_model: `workbench/${model.model}`,
    agent: { title: { disable: true }, summary: { disable: true } },
    memory: { auto_extract: false, auto_recall: false, auto_dream: false, session_memory: false },
    provider: { workbench: {
      name: 'Work', npm: '@ai-sdk/openai-compatible',
      options: { baseURL: model.baseUrl, apiKey: model.apiKey },
      models: { [model.model]: { name: model.model } },
    } },
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const temp = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
    await rename(temp, target)
  } finally { await rm(temp, { force: true }) }
  return true
}
