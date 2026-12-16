import { vendorRelease } from "./vendor-release.mjs";
import { compileCoderPatch } from './compile-coder-patch.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, readdir, lstat, cp, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '../..');
export const output = path.join(root, 'outputs/venusguard-validation');
export const source = path.join(output, 'vendor-official/venusguard');
const requireDesktop = createRequire(path.join(root, 'apps/desktop/package.json'));
const tar = requireDesktop('tar-stream');
const allowlist = ['dashboard-dist', 'dist', 'node_modules', 'package.json', 'package-lock.json', 'venusguard.json'];

async function extract(archive) {
  const unpack = tar.extract();
  unpack.on('entry', (header, stream, next) => {
    void (async () => {
      const segments = header.name.split('/').filter(Boolean);
      assert.equal(segments.shift(), 'venusguard');
      assert(segments.every(s => s !== '..' && s !== '.' && !s.includes('\\') && !s.includes(':')));
      const destination = path.join(source, ...segments);
      assert(destination === source || destination.startsWith(source + path.sep));
      if (header.type === 'directory') {
        await mkdir(destination, { recursive: true });
        stream.resume();
      } else {
        assert.equal(header.type, 'file', '验证包不接受链接或特殊文件');
        await mkdir(path.dirname(destination), { recursive: true });
        await pipeline(stream, createWriteStream(destination));
      }
      next();
    })().catch(error => unpack.destroy(error));
  });
  await pipeline(createReadStream(archive), createGunzip(), unpack);
}

async function pack(directory, archive, entries = allowlist) {
  const stream = tar.pack();
  const writing = pipeline(stream, createGzip(), createWriteStream(archive));
  async function add(relative) {
    const absolute = path.join(directory, relative);
    const stat = await lstat(absolute);
    assert(!stat.isSymbolicLink(), '开发依赖链接不得进入运行包');
    if (stat.isDirectory()) {
      for (const name of (await readdir(absolute)).sort()) await add(path.join(relative, name));
    } else {
      const data = await readFile(absolute);
      await new Promise((resolve, reject) => stream.entry({
        name: `venusguard/${relative.split(path.sep).join('/')}`, size: data.length,
        mode: 0o644, mtime: new Date(0),
      }, data, error => error ? reject(error) : resolve()));
    }
  }
  for (const name of entries) await add(name);
  stream.finalize();
  await writing;
}

await mkdir(output, { recursive: true });
// 只清理本脚本生成的目录；不跟随根目录链接，不触及厂商原包和正式资源。
for (const directory of [source, ...['runtime', 'bundle'].map(name => path.join(output, name))]) {
  assert(directory.startsWith(output + path.sep));
  try {
    assert.equal(await realpath(directory), directory);
    await rm(directory, { recursive: true, force: true });
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const upstream = path.join(root, vendorRelease.archive);
assert.equal(createHash('sha256').update(await readFile(upstream)).digest('hex'), vendorRelease.sha256, '厂商包不匹配');
await extract(upstream);
assert.equal(JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')).version, vendorRelease.version);
await compileCoderPatch(source);
const runtime = path.join(output, 'runtime');
await mkdir(runtime, { recursive: true });
for (const name of allowlist) await cp(path.join(source, name), path.join(runtime, name), { recursive: true });
const bundle = path.join(output, 'bundle');
await mkdir(bundle, { recursive: true });
const archive = path.join(bundle, 'venusguard.tgz');
await pack(runtime, archive);
const sha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
await writeFile(path.join(bundle, 'venusguard.manifest.json'), JSON.stringify({
  schemaVersion: 1, pluginId: 'venusguard', version: vendorRelease.patchedVersion, archive: 'venusguard.tgz', sha256,
}, null, 2) + '\n');
// 独立回读运行 tgz，逐文件确认白名单内容与编译后的源码目录完全一致。
let files = 0;
const verify = tar.extract();
verify.on('entry', (header, stream, next) => {
  void (async () => {
    const relative = header.name.replace(/^venusguard\//, '');
    assert.equal(header.type, 'file');
    assert(allowlist.includes(relative.split('/')[0]));
    const chunks = []; for await (const chunk of stream) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), await readFile(path.join(source, relative)), relative);
    files++; next();
  })().catch(error => verify.destroy(error));
});
await pipeline(createReadStream(archive), createGunzip(), verify);
if (process.argv.includes('--source-review')) {
  const review = path.join(root, 'out/xuqiu/security', `venusguard-${vendorRelease.patchedVersion}-source-review.tgz`);
  await pack(source, review, [...allowlist, 'src', 'tsconfig.json']);
  console.log(JSON.stringify({ sourceReview: review }));
}
if (process.argv.includes('--replace-resource')) await cp(bundle, path.join(root, 'apps/desktop/resources/plugins'), { recursive: true });
await writeFile(path.join(output, 'vendor-package-result.json'), JSON.stringify({ version: vendorRelease.patchedVersion, upstreamSha256: vendorRelease.sha256, sha256, files, vendorContentsUnchanged: false }, null, 2));
console.log(JSON.stringify({ archive, version: vendorRelease.patchedVersion, sha256, files, vendorContentsUnchanged: false }));
