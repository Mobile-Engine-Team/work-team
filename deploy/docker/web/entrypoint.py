#!/usr/bin/env python3
"""Start DSH Host against a remote/container API (Docker web service)."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path('/opt/workbench')
STATE = Path(os.environ.get('WORKBENCH_STATE', '/var/lib/workbench/web'))
API = os.environ.get('WORKBENCH_API', 'http://api:8080').rstrip('/')
HOST = os.environ.get('WORKBENCH_HOST', '0.0.0.0')
PORT = os.environ.get('WORKBENCH_WEB_PORT', '19016')
DSH = ROOT / 'tools/node_modules/.bin/dsh'
BUNDLE = ROOT / 'packages/product-bundle'


def wait_api():
    for _ in range(120):
        try:
            with urllib.request.urlopen(API + '/health', timeout=2) as response:
                if response.status == 200:
                    return
        except (OSError, urllib.error.URLError, urllib.error.HTTPError):
            time.sleep(1)
    raise SystemExit('API not ready: ' + API + '/health')


def setup_profile():
    STATE.mkdir(parents=True, exist_ok=True)
    (STATE / 'tmp').mkdir(exist_ok=True)
    dsh_home = STATE / 'dsh'
    profile = dsh_home / 'profiles/workbench/package.json'
    env = os.environ | {
        'HOME': str(STATE),
        'DSH_HOME': str(dsh_home),
        'TMPDIR': str(STATE / 'tmp') + '/',
        'WORKBENCH_STATE': str(STATE),
        'WORKBENCH_API': API,
        'WORKBENCH_CLIENT': 'a',
        'PATH': str(ROOT / 'tools/node_modules/.bin') + os.pathsep + os.environ.get('PATH', ''),
    }
    if not profile.exists():
        subprocess.run(
            [str(DSH), '--profile', 'workbench', '--from-default-profile', 'web', '--dump-default-config'],
            cwd=STATE, env=env, check=True,
        )
    manifest = json.loads(profile.read_text())
    scope = profile.parent / 'node_modules/@team-workbench'
    scope.mkdir(parents=True, exist_ok=True)
    link = scope / 'product-bundle'
    if link.exists() or link.is_symlink():
        link.unlink()
    link.symlink_to(BUNDLE, target_is_directory=True)
    deps = manifest.setdefault('dependencies', {})
    deps['@team-workbench/product-bundle'] = 'link:' + str(BUNDLE)
    bundles = manifest['dsh']['profile']['bundles']
    if '@team-workbench/product-bundle' not in bundles:
        bundles.append('@team-workbench/product-bundle')
    profile.write_text(json.dumps(manifest, indent=2) + '\n')
    return env


def main():
    if not DSH.is_file():
        raise SystemExit('dsh missing; rebuild the web image')
    if not BUNDLE.is_dir():
        raise SystemExit('product-bundle missing; rebuild the web image')
    wait_api()
    env = setup_profile()
    command = [str(DSH), '--profile', 'workbench', '--host', HOST, '--port', str(PORT), '--no-open']
    os.execvpe(command[0], command, env)


if __name__ == '__main__':
    sys.exit(main())
