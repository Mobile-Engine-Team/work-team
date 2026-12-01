"""Stage the release runtime from prepared, explicitly selected build inputs.

Never copy a runtime's containing state directory into the app.
"""
import json
import os
import platform
from pathlib import Path
import re
import shutil
import subprocess as sp


ROOT = Path(__file__).resolve().parents[1]
SYSTEM = ('/usr/lib/', '/System/Library/')
PRIVATE = {'.env', 'entry.private', 'Cookies', 'Login Data', 'Local State',
           'api-signing-key', 'db-password', 'model.private.json', 'credential.json',
           'team-daemon.json', 'team-ssh-hosts.json', 'PG_VERSION', 'auth.json', '.pgpass'}


def copy(src, dst):
    src = src.resolve(strict=True)
    dst.parent.mkdir(parents=True, exist_ok=True)
    sp.run(['/bin/cp', '-Rc', src, dst], check=True)


def dependencies(path):
    result = sp.run(['otool', '-L', path], text=True, capture_output=True, check=True)
    return [line.strip().split(' (compatibility version', 1)[0] for line in result.stdout.splitlines() if line.startswith('\t')]


def package_mobile_coder(tools):
    selected = os.environ.get('WORKBENCH_PACKAGE_MC_BINARY', '').strip()
    if not selected:
        return
    source = Path(selected).expanduser()
    if not source.is_absolute() or not source.is_file() or not os.access(source, os.X_OK):
        raise SystemExit('WORKBENCH_PACKAGE_MC_BINARY must point to an absolute executable path.')
    source = source.resolve(strict=True)
    architectures = sp.run(['/usr/bin/lipo', '-archs', source], text=True, capture_output=True)
    if architectures.returncode != 0 or platform.machine() not in architectures.stdout.split():
        raise SystemExit('WORKBENCH_PACKAGE_MC_BINARY must be a macOS executable matching the package architecture.')
    if any(not dependency.startswith(SYSTEM) for dependency in dependencies(source)):
        raise SystemExit('Mobile Coder for standalone packaging must not depend on non-system dynamic libraries.')
    copy(source, tools/'bin/mobile-coder')


def make_pg(target, pg_bin):
    def config(option):
        return Path(sp.check_output([pg_bin/'pg_config', option], text=True).strip())
    original = config('--bindir')
    # Homebrew computes its lib/share paths relative to this Cellar depth.
    if original.parent.parent.parent.name != 'Cellar':
        raise SystemExit('独立构建需要 Homebrew PostgreSQL 18 与同版本 pgvector。')
    relative_bin = Path(*original.parts[-4:])
    lib = config('--pkglibdir')
    share = config('--sharedir')
    # Homebrew's share tree is a farm of relative links to separate kegs.
    shutil.copytree(share, target/'share'/share.name, symlinks=False)
    for program in ('postgres', 'pg_ctl', 'initdb', 'psql', 'pg_config'):
        copy(original/program, target/relative_bin/program)
    (target/'bin').symlink_to(relative_bin)
    modules = ('dict_snowball', 'plpgsql', 'pgcrypto', 'pg_trgm', 'vector')
    for extension in modules:
        copy(lib/(extension + '.dylib'), target/'lib'/lib.name/(extension + '.dylib'))
    libdir = target/'dylibs'
    relocated = {}

    def patch(f, source, dylib=False):
        changes = []
        if dylib:
            changes += ['-id', '@loader_path/' + f.name]
        deps = dependencies(source)
        for dep in deps[1:] if dylib else deps:
            if dep.startswith(SYSTEM):
                continue
            if dep.startswith('@loader_path/'):
                dependency = source.parent / dep.removeprefix('@loader_path/')
            elif dep.startswith('@executable_path/'):
                dependency = original / dep.removeprefix('@executable_path/')
            elif dep.startswith('@rpath/'):
                dependency = next((candidate for base in (source.parent, original.parent/'lib', lib)
                                   if (candidate := base/dep.removeprefix('@rpath/')).is_file()), None)
            else:
                dependency = Path(dep) if Path(dep).is_absolute() else None
            if dependency is None or not dependency.is_file():
                raise SystemExit(f'无法解析动态库：{source.name} -> {dep}')
            name = dependency.name
            real = dependency.resolve(strict=True)
            if name in relocated and relocated[name] != real:
                raise SystemExit(f'动态库重名：{name}')
            if name not in relocated:
                relocated[name] = real
                copy(real, libdir/name)
                patch(libdir/name, real, True)
            changes += ['-change', dep, '@loader_path/' + os.path.relpath(libdir/name, f.parent)]
        if changes:
            sp.run(['install_name_tool', *changes, f], check=True)
            sp.run(['/usr/bin/codesign', '--force', '--sign', '-', f], check=True, stdout=sp.DEVNULL)

    for program in ('postgres', 'pg_ctl', 'initdb', 'psql', 'pg_config'):
        patch(target/relative_bin/program, original/program)
    for ext in modules:
        # PostgreSQL modules are Mach-O bundles, not dylibs with an install ID.
        patch(target/'lib'/lib.name/(ext+'.dylib'), lib/(ext+'.dylib'))
    # Verify the Homebrew path lookup really resolves inside the moved payload.
    for flag in ('--pkglibdir', '--sharedir'):
        value = Path(sp.check_output([target/'bin/pg_config', flag], text=True).strip())
        if not value.resolve().is_relative_to(target.resolve()) or not value.is_dir():
            raise SystemExit(f'PostgreSQL {flag} 没有解析到包内。')


def stage(resources, state, node, pg_bin):
    product = resources/'product'
    tools = product/'libexec'
    package_mobile_coder(tools)
    for file in ('api', 'migrate', 'workteam'):
        copy(state/'bin'/file, tools/'bin'/file)
    (tools/'bin/multica').symlink_to('workteam')
    copy(node/'node', tools/'bin/node')
    copy(state/'migrations', tools/'migrations')
    dsh = tools/'dsh-cli'
    copy(state/'tools/node_modules', dsh/'node_modules')
    (dsh/'bin').mkdir()
    (dsh/'bin/dsh').symlink_to('../node_modules/.bin/dsh')
    for name in ('main.mjs', 'request-policy.mjs', 'package.json', 'node_modules'):
        copy(state/'workbench-pi'/name, tools/'workbench-pi'/name)
    copy(ROOT/'scripts/local', product/'scripts/local')
    copy(ROOT/'profiles', product/'profiles')
    make_pg(tools/'pg-tools', pg_bin)
    # Use a relocatable Python distribution so launch does not prompt to install CLT.
    python = Path(os.environ['WORKBENCH_STANDALONE_PYTHON']).resolve(strict=True)
    version = sp.check_output([python, '-c', 'import sys;print(f"python{sys.version_info.major}.{sys.version_info.minor}")'], text=True).strip()
    if not re.fullmatch(r'python3\.\d+', version):
        raise SystemExit('Invalid Python runtime')
    lib = Path(sp.check_output([python, '-c', 'import sysconfig;print(sysconfig.get_path("stdlib"))'], text=True).strip())
    bundled_python = tools/'python/bin/python3'
    copy(python, bundled_python)
    # python-build-standalone's executable and extension modules resolve these
    # libraries next to the bundled stdlib via their existing relative rpaths.
    for dylib in lib.parent.glob('*.dylib'):
        copy(dylib, tools/'python/lib'/dylib.name)
    shutil.copytree(lib, tools/'python/lib'/version,
                    ignore=shutil.ignore_patterns('site-packages', '__pycache__', 'test', 'tests'), symlinks=True)
    sp.run([bundled_python, '-I', '-c', 'import sqlite3, ssl, subprocess, sys'], check=True)
    for pkg in sorted((ROOT/'packages').iterdir()):
        if not (pkg/'package.json').is_file():
            continue
        dest = product/'packages'/pkg.name
        for src in pkg.iterdir():
            if src.name == 'dist' or (src.is_file() and src.suffix in {'.js', '.json', '.mjs', '.yml'}):
                copy(src, dest/src.name)
        link = product/'node_modules/@team-workbench'/pkg.name
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to('../../packages/'+pkg.name)
    seen = set()
    def vendor(name, source):
        if name in seen:
            return
        seen.add(name)
        source = source.resolve(strict=True)
        shutil.copytree(source, product/'node_modules'/name, symlinks=True,
                        ignore=shutil.ignore_patterns('test', 'tests', 'examples'))
        for child in json.loads((source/'package.json').read_text()).get('dependencies', {}):
            vendor(child, source.parent/child)
    vendor('ssh2', ROOT/'packages/execution-bridge/node_modules/ssh2')
    for folder, dirs, files in os.walk(product):
        for name in dirs + files:
            f = Path(folder)/name
            if f.name in PRIVATE or f.suffix in {'.pem', '.key', '.p12', '.pfx'}:
                raise SystemExit(f'包中发现私有数据候选：{f.relative_to(product)}')
            if f.is_symlink() and (not f.exists() or not f.resolve().is_relative_to(product)):
                raise SystemExit(f'包中发现损坏或外部链接：{f.relative_to(product)}')
    (resources/'payload-audit.json').write_text(json.dumps({'privateStateMatches': [], 'externalDependencyLinks': []}))
