import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUploadTracker } from './mac-signing-upload.mjs';
import { createRequire } from 'node:module';
import { createArchiveSync, extractArchiveSync } from '../apps/desktop/electron/mobilework/archive-7z.mjs';
import { archiveFormat, createDmg, preparePackage, repackArchives, run, signPrepared, signingInventory, writeArtifactMetadata } from './mac-signing-artifacts.mjs';
const { notarizeMacAppBundle } = createRequire(import.meta.url)('../apps/desktop/scripts/electron-after-sign.cjs');

// 每个包一个独立进程：同步解包、签名校验、压缩不会阻塞父进程的面板或其他公证。
export async function processPackage({ sourceItem, index, options, output, workRoot, signing, preprepared }, controller, emit) {
  const record = { source: sourceItem.source, status: 'preparing', startedAt: new Date().toISOString(), timings: {} };
  let stageStart = performance.now();
  const update = () => emit({ type: 'record', value: record });
  const stage = status => {
    if (record.status === status) return;
    const now = performance.now();
    record.timings[record.status] = (record.timings[record.status] ?? 0) + Math.round(now - stageStart);
    stageStart = now; record.status = status; record.stageStartedAt = new Date().toISOString(); update();
  };
  const notarize = async (file, targets, key) => {
    const submission = { label: `${sourceItem.arch} ${key}`, status: 'queued', bytes: statSync(file).size, startedAt: new Date().toISOString(), timings: {} };
    const upload = createUploadTracker(submission.bytes);
    let phaseStart = performance.now();
    const publish = () => emit({ type: 'notary', key, value: submission });
    const phase = status => {
      const now = performance.now();
      if (submission.status !== 'queued') submission.timings[submission.status] = Math.round(now - phaseStart);
      phaseStart = now; submission.status = status; submission.phaseStartedAt = new Date().toISOString();
      if (status === 'complete' || status === 'failed') submission.finishedAt = submission.phaseStartedAt;
      publish();
    };
    try {
      const result = await notarizeMacAppBundle({
        notaryZipPath: file, keychainProfile: options.profile, credentialsKeychain: options.notaryKeychain,
        stapleTargets: targets, timeout: '60m', signal: controller.signal,
        onPhase: phase,
        onUploadProgress: ({ percent }) => { submission.upload = upload(percent); publish(); },
        onSubmitted: id => { submission.id = id; publish(); },
        onCommandOutput: (step, result) => console.log(`[${key}/${step}] ${result.stdout ?? ''}${result.stderr ?? ''}`),
        log: line => console.log(`[${key}] ${line}`),
      });
      submission.appleStatus = result.status; publish();
      return result;
    } catch (error) { submission.error = error.message; phase('failed'); throw error; }
  };
  update();
  try {
    const prepared = preprepared ?? preparePackage(sourceItem, join(workRoot, String(index)));
    const item = prepared.item;
    Object.assign(record, { architecture: prepared.arch, codeFiles: prepared.code.files.length, archives: prepared.archives.map(archive => ({ name: basename(archive.archive), codeFiles: archive.code.files.length })), inventory: signingInventory(prepared) });
    update();
    controller.signal.throwIfAborted();
    console.log(`实际架构 ${prepared.arch}；应用代码 ${record.codeFiles} 项；归档代码 ${record.archives.reduce((sum, archive) => sum + archive.codeFiles, 0)} 项`);
    if (options.inspect) { stage('inspected'); return; }
    const resultDir = join(output, `.partial-${index}`);
    mkdirSync(resultDir);
    stage('signing');
    const reseal = await signPrepared(prepared, signing);
    controller.signal.throwIfAborted();
    stage('runtime');
    const archiveCode = prepared.archives.filter(archive => archive.code.files.length > 0);
    if (archiveCode.length) {
      const payloadZip = join(prepared.work, 'runtime-notary.zip');
      run('/usr/bin/ditto', ['-c', '-k', '--keepParent', prepared.payloadRoot, payloadZip]);
      await notarize(payloadZip, archiveCode.flatMap(archive => archive.code.bundles.filter(path => path.endsWith('.app'))), 'runtime');
      repackArchives(prepared);
      reseal();
    }
    if (!archiveCode.length) emit({ type: 'notary', key: 'runtime', value: { status: 'skipped' } });
    stage('app');
    const appZip = join(prepared.work, 'app-notary.zip');
    run('/usr/bin/ditto', ['-c', '-k', '--keepParent', prepared.app, appZip]);
    await notarize(appZip, [prepared.app], 'app');
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', prepared.app]);
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', prepared.app]);
    stage('packaging');
    const artifacts = [];
    if (item.kind === 'component') {
      const archive = join(resultDir, item.name);
      const format = archiveFormat(item.source);
      createArchiveSync(format === 'xz' ? '7z' : format, archive, prepared.unpack, { cleanBytecodeCaches: false, ...(format === 'xz' ? { params: ['-txz', '-mx=9'] } : {}) });
      const meta = join(resultDir, basename(item.meta));
      writeFileSync(meta, readFileSync(item.meta));
      artifacts.push(archive, meta);
      const roundtrip = join(prepared.work, 'component-roundtrip'); mkdirSync(roundtrip);
      extractArchiveSync(format, archive, roundtrip);
      const distributedApp = join(roundtrip, basename(prepared.app));
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', distributedApp]);
      run('/usr/bin/xcrun', ['stapler', 'validate', distributedApp]);
    } else {
      if (options.zip) {
        const zip = join(resultDir, `${item.name}.zip`);
        run('/usr/bin/ditto', ['-c', '-k', '--keepParent', prepared.app, zip]);
        const roundtrip = join(prepared.work, 'zip-roundtrip'); mkdirSync(roundtrip);
        run('/usr/bin/ditto', ['-x', '-k', zip, roundtrip]);
        const distributedApp = join(roundtrip, basename(prepared.app));
        run('/usr/bin/codesign', ['--verify', '--deep', '--strict', distributedApp]);
        run('/usr/bin/xcrun', ['stapler', 'validate', distributedApp]);
        artifacts.push(zip);
      }
      const dmg = join(resultDir, `${item.name}.dmg`);
      await createDmg(prepared, dmg);
      run('/usr/bin/codesign', ['--force', '--sign', signing.identities[0], '--keychain', signing.keychainFile, '--timestamp', dmg]);
      stage('dmg');
      await notarize(dmg, [dmg], 'dmg');
      stage('verifying');
      run('/usr/bin/codesign', ['--verify', '--strict', dmg]);
      run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg]);
      run('/usr/bin/hdiutil', ['verify', dmg]);
      artifacts.push(dmg);
    }
    stage('verifying');
    const buildInfo = join(dirname(item.source), 'build-info.json');
    if (existsSync(buildInfo)) {
      const dest = join(resultDir, 'build-info.json');
      writeFileSync(dest, readFileSync(buildInfo)); artifacts.push(dest);
    }
    const version = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(prepared.app, 'Contents/Info.plist')]).trim();
    record.artifacts = await writeArtifactMetadata(resultDir, artifacts, version);
    record.directory = `${prepared.arch}-${index + 1}`;
    renameSync(resultDir, join(output, record.directory));
    stage('complete');
  } catch (error) {
    record.error = error.message; stage('failed'); throw error;
  } finally {
    record.finishedAt = new Date().toISOString(); update();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.send) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  process.on('message', async message => {
    if (message.type === 'abort') { abort(); return; }
    if (message.type !== 'start') return;
    try { await processPackage(message.job, controller, value => process.send(value)); }
    catch (error) { process.send({ type: 'error', message: error.message }); process.exitCode = 1; }
    finally {
      process.removeAllListeners('message');
      process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort);
      process.disconnect();
    }
  });
}
