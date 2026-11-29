import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The Host writes this setting atomically for the active device profile.
// A native quit (menu, tray, or OS) must always be able to exit.
export function shouldKeepWindow(profileDir, { quitting, hasTray }) {
  if (quitting || !hasTray) return false
  try {
    return JSON.parse(readFileSync(join(profileDir, 'device-preferences.json'), 'utf8'))?.close === '保留窗口'
  } catch {
    return false
  }
}
