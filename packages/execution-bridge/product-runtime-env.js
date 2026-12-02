import os from 'node:os'
import { join } from 'node:path'

/** Real login home, ignoring the daemon's isolated HOME override. */
export function productHome() {
  try { return os.userInfo().homedir }
  catch { return os.homedir() }
}

/** Point CLIs at the user's product XDG dirs while the daemon keeps an isolated HOME. */
export function productXdgEnv(home = productHome()) {
  return {
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache'),
  }
}

export function productPiAgentDir(home = productHome()) {
  return join(home, '.pi', 'agent')
}

/** Do not override Windows CLIs' native shell discovery with a POSIX path. */
export function productShellEnv(platform = process.platform) {
  return platform === 'win32' ? {} : { SHELL: '/bin/sh' }
}
