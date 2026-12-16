import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import test from 'node:test';
import { certificateIdentity, createCertificateTrust, isForbiddenCertificateCommand } from './certificate-trust.mjs';

const certificate = { data: readFileSync(new URL('./fixtures/office-cert.pem', import.meta.url), 'utf8') };
const replacement = { data: readFileSync(new URL('./fixtures/replacement-cert.pem', import.meta.url), 'utf8') };
const url = 'https://office.example/login?ticket=synthetic';

function fixture() {
    const app = new EventEmitter();
    const targetSession = { setCertificateVerifyProc(proc) { assert.equal(proc, null); } };
    const notifications = [];
    const policy = createCertificateTrust({ app, targetSession,
        onStateChanged(id, state) { notifications.push({ id, state }); } });
    class Guest extends EventEmitter {
        id = 1;
        session = targetSession;
        destroyed = false;
        url = 'about:blank';
        navigations = [];
        isDestroyed() { return this.destroyed; }
        getURL() { return this.url; }
        async loadURL(value) {
            this.navigations.push(value);
            this.emit('did-start-navigation', {}, value, false, true);
            this.url = value;
            this.emit('did-navigate', {}, value, 200);
            this.emit('did-finish-load');
        }
    }
    const page = new Guest();
    policy.registerGuest(page);
    function fail(cert = certificate, address = url, error = 'net::ERR_CERT_AUTHORITY_INVALID', main = true) {
        let decision;
        app.emit('certificate-error', { preventDefault() {} }, page, address, error, cert, allowed => { decision = allowed; });
        if (!decision) page.emit('did-fail-load', {}, -202, error, address, main);
        return decision;
    }
    return { app, page, policy, fail, notifications };
}

test('首次拒绝，网页确认后仅接受同主机的同一证书', async () => {
    const f = fixture();
    assert.equal(f.fail(), false);
    assert.equal(f.policy.getState(1).canTrust, true);
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    assert.equal(prompt.hostname, 'office.example');
    assert.equal(prompt.fingerprint, new X509Certificate(certificate.data).fingerprint256);
    assert.ok(!JSON.stringify(prompt).includes('synthetic'));
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), true);
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), false);
    assert.deepEqual(f.page.navigations, [url]);
    assert.equal(f.policy.getState(1).kind, 'certificate-exception');
    assert.equal(f.fail(certificate, 'https://office.example/other'), true);
    assert.equal(f.fail(replacement), false);
    assert.equal(f.fail(certificate, 'https://other.example/'), false);
    assert.equal(fixture().fail(), false, '其他会话不能继承例外');
    f.policy.dispose();
    assert.equal(f.app.listenerCount('certificate-error'), 0);
});

test('取消、错误域名、撤销和解析失败都不能添加例外', async () => {
    const f = fixture();
    f.fail();
    const revision = f.policy.getState(1).revision;
    assert.ok(f.policy.prepare(1, revision));
    assert.equal(await f.policy.approve(1, revision, 'unissued-confirmation'), false);
    assert.deepEqual(f.page.navigations, []);
    assert.equal(f.fail(), false);
    for (const error of ['net::ERR_CERT_DATE_INVALID', 'net::ERR_CERT_COMMON_NAME_INVALID', 'net::ERR_CERT_REVOKED']) {
        assert.equal(f.fail(certificate, url, error), false);
        assert.equal(f.policy.getState(1).canTrust, false);
        assert.equal(f.policy.prepare(1, f.policy.getState(1).revision), null);
    }
    f.fail(certificate, 'https://other.example/');
    assert.equal(f.policy.getState(1).canTrust, false);
    f.fail({ data: 'invalid' });
    assert.equal(f.policy.getState(1).canTrust, false);
});

test('证书错误页完成加载后仍保留拦截和确认入口', async () => {
    const f = fixture();
    f.page.url = url;
    f.fail();
    const blocked = f.policy.getState(1);
    f.page.emit('did-finish-load');
    assert.deepEqual(f.policy.getState(1), blocked);
    const prompt = f.policy.prepare(1, blocked.revision);
    assert.ok(prompt);
    assert.equal(await f.policy.approve(1, blocked.revision, prompt.confirmationId), true);
    assert.equal(f.policy.getState(1).kind, 'certificate-exception');
    f.fail(certificate, url, 'net::ERR_CERT_DATE_INVALID');
    f.page.emit('did-finish-load');
    assert.equal(f.policy.getState(1).kind, 'certificate-error');
    assert.equal(f.policy.getState(1).canTrust, false);
});

test('已过期或尚未生效的证书不能确认', t => {
    const cert = new X509Certificate(certificate.data);
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(cert.validTo) + 1000 });
    assert.equal(certificateIdentity(certificate, url), null);
    const f = fixture();
    f.fail();
    assert.equal(f.policy.getState(1).canTrust, false);
    t.mock.timers.setTime(Date.parse(cert.validFrom) - 1000);
    assert.equal(certificateIdentity(certificate, url), null);
});

test('旧状态及导航期间迟到的确认不能授权，新弹框替换旧确认标识', async () => {
    const f = fixture();
    f.fail();
    const revision = f.policy.getState(1).revision;
    assert.equal(f.policy.prepare(1, revision - 1), null);
    const first = f.policy.prepare(1, revision);
    const second = f.policy.prepare(1, revision);
    assert.ok(first && second);
    assert.notEqual(first.confirmationId, second.confirmationId);
    assert.equal(await f.policy.approve(1, revision - 1, second.confirmationId), false);
    assert.equal(await f.policy.approve(1, revision, first.confirmationId), false);
    f.page.emit('did-start-navigation', {}, 'https://other.example/', false, true);
    assert.equal(await f.policy.approve(1, revision, second.confirmationId), false);
    assert.deepEqual(f.page.navigations, []);
    assert.equal(f.fail(), false);
});

test('子资源失败不开放整页信任，地址状态来自实际完成的导航', async () => {
    const f = fixture();
    f.fail(certificate, url, 'net::ERR_CERT_AUTHORITY_INVALID', false);
    assert.equal(f.policy.getState(1).canTrust, false);
    await f.page.loadURL('http://office.example/');
    assert.equal(f.policy.getState(1).kind, 'http');
    await f.page.loadURL('https://public.example/');
    assert.equal(f.policy.getState(1).kind, 'https');
    assert.ok(!JSON.stringify(f.notifications).includes('synthetic'));
    f.page.emit('destroyed');
    assert.equal(f.policy.getState(1).kind, 'unverified');
});

test('页内路由和未提交的新地址保留连接类型，子框架不改变连接类型', async () => {
    const f = fixture();
    for (const address of ['http://office.example/', 'https://public.example/']) {
        await f.page.loadURL(address);
        const before = f.policy.getState(1);
        f.page.emit('did-start-navigation', {}, `${address}#/login`, true, true);
        assert.equal(f.policy.getState(1).kind, before.kind);
        assert.ok(f.policy.getState(1).revision > before.revision);
        const routed = f.policy.getState(1);
        f.page.emit('did-start-navigation', {}, 'https://child.example/', false, false);
        assert.deepEqual(f.policy.getState(1), routed);
        f.page.emit('did-start-navigation', {}, `${address}other`, false, true);
        assert.equal(f.policy.getState(1).kind, before.kind);
        assert.ok(f.policy.getState(1).revision > routed.revision);
    }
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), true);
    f.page.emit('did-start-navigation', {}, `${url}#/login`, true, true);
    assert.equal(f.policy.getState(1).kind, 'certificate-exception');
});

test('证书错误页的页内路由仍拦截，并使旧证书确认失效', async () => {
    const f = fixture();
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    f.page.emit('did-start-navigation', {}, `${url}#changed`, true, true);
    const after = f.policy.getState(1);
    assert.equal(after.kind, 'certificate-error');
    assert.equal(after.canTrust, false);
    assert.ok(after.revision > revision);
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), false);
    assert.equal(f.policy.prepare(1, after.revision), null);
    assert.deepEqual(f.page.navigations, []);
});

test('同址刷新保留 HTTP、HTTPS、证书例外图标，成功提交时立即更新', async () => {
    const f = fixture();
    for (const address of ['http://office.example/', 'https://public.example/']) {
        await f.page.loadURL(address);
        const before = f.policy.getState(1);
        f.page.emit('did-start-navigation', {}, address, false, true);
        assert.equal(f.policy.getState(1).kind, before.kind);
        assert.ok(f.policy.getState(1).revision > before.revision);
        f.page.emit('did-navigate', {}, address, 200);
        assert.equal(f.policy.getState(1).kind, before.kind);
    }
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    await f.policy.approve(1, revision, prompt.confirmationId);
    f.page.emit('did-start-navigation', {}, url, false, true);
    assert.equal(f.policy.getState(1).kind, 'certificate-exception');
    f.page.emit('did-navigate', {}, url, 200);
    assert.equal(f.policy.getState(1).kind, 'certificate-exception');
});

test('不等待整页资源结束，新主框架成功提交即可显示连接图标', () => {
    const f = fixture();
    f.page.emit('did-start-navigation', {}, 'http://office.example/', false, true);
    f.page.url = 'http://office.example/';
    f.page.emit('did-navigate', {}, f.page.url, 200);
    assert.equal(f.policy.getState(1).kind, 'http');
    f.page.emit('did-start-navigation', {}, 'https://public.example/', false, true);
    assert.equal(f.policy.getState(1).kind, 'http');
    f.page.url = 'https://public.example/';
    f.page.emit('did-navigate', {}, f.page.url, 200);
    assert.equal(f.policy.getState(1).kind, 'https');
});

test('下载导航取消保留原页面连接状态，空白标签下载不会变成安全连接', async () => {
    const f = fixture();
    const downloadUrl = 'https://office.example/export?id=123';
    for (const address of ['http://office.example/', 'https://public.example/', 'about:blank']) {
        await f.page.loadURL(address);
        const before = f.policy.getState(1);
        f.page.emit('did-start-navigation', {}, downloadUrl, false, true);
        assert.equal(f.policy.getState(1).kind, before.kind);
        f.page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', downloadUrl, true);
        f.page.emit('did-stop-loading');
        assert.equal(f.page.getURL(), address);
        assert.equal(f.policy.getState(1).kind, before.kind);
        assert.equal(f.policy.getState(1).canTrust, false);
    }
});

test('已确认的证书例外在下载导航取消后仍保留例外标志', async () => {
    const f = fixture();
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), true);
    f.page.emit('did-start-navigation', {}, 'https://office.example/export', false, true);
    f.page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://office.example/export', true);
    assert.equal(f.policy.getState(1).kind, 'certificate-exception');
    assert.equal(f.policy.getState(1).canTrust, false);
});

test('HTTPS 页面提交为空白页或数据页后清除原连接状态', async () => {
    const f = fixture();
    for (const address of ['about:blank', 'data:text/html,hello']) {
        await f.page.loadURL('https://public.example/');
        f.page.emit('did-start-navigation', {}, address, false, true);
        f.page.url = address;
        f.page.emit('did-navigate', {}, address, -1);
        assert.equal(f.policy.getState(1).kind, 'unverified');
        assert.equal(f.policy.getState(1).canTrust, false);
    }
});

test('空白页和真实加载失败保持尚未验证，不因刷新或内部错误页变成绿锁', () => {
    const f = fixture();
    f.page.emit('did-start-navigation', {}, 'about:blank', false, true);
    f.page.emit('did-navigate', {}, 'about:blank', -1);
    assert.equal(f.policy.getState(1).kind, 'unverified');
    f.page.emit('did-navigate', {}, 'https://public.example/', 200);
    assert.equal(f.policy.getState(1).kind, 'https');
    f.page.emit('did-start-navigation', {}, url, false, true);
    f.page.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', url, true);
    f.page.emit('did-navigate', {}, url, -1);
    f.page.emit('did-finish-load');
    assert.equal(f.policy.getState(1).kind, 'unverified');
});

test('证书错误刷新保留拦截，新证书失败保持红盾，验证成功后才能恢复绿锁', async () => {
    const f = fixture();
    f.page.url = url;
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    f.page.emit('did-start-navigation', {}, url, false, true);
    assert.equal(f.policy.getState(1).kind, 'certificate-error');
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), false);
    f.fail(replacement);
    f.page.emit('did-navigate', {}, url, -1);
    f.page.emit('did-finish-load');
    assert.equal(f.policy.getState(1).kind, 'certificate-error');
    f.page.emit('did-start-navigation', {}, url, false, true);
    f.page.emit('did-navigate', {}, url, 200);
    assert.equal(f.policy.getState(1).kind, 'https');
});

test('销毁会话时等待中的确认不能生效', async () => {
    const f = fixture();
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    f.policy.dispose();
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), false);
    assert.equal(f.policy.prepare(1, revision), null);
    assert.deepEqual(f.page.navigations, []);
});

test('证书变化、页面销毁及确认期间证书过期均拒绝旧确认', async t => {
    const f = fixture();
    f.fail();
    const revision = f.policy.getState(1).revision;
    const prompt = f.policy.prepare(1, revision);
    assert.ok(prompt);
    f.fail(replacement);
    assert.equal(await f.policy.approve(1, revision, prompt.confirmationId), false);
    const changedRevision = f.policy.getState(1).revision;
    const changed = f.policy.prepare(1, changedRevision);
    assert.ok(changed);
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(new X509Certificate(replacement.data).validTo) + 1000 });
    assert.equal(await f.policy.approve(1, changedRevision, changed.confirmationId), false);
    assert.equal(f.policy.prepare(1, changedRevision), null);
    t.mock.timers.reset();
    f.page.destroyed = true;
    f.page.emit('destroyed');
    assert.equal(await f.policy.approve(1, changedRevision, changed.confirmationId), false);
    assert.deepEqual(f.page.navigations, []);
});

test('证书身份拒绝 URL 凭据和非安全协议，CDP 不能重开豁免', () => {
    assert.equal(certificateIdentity(certificate, 'http://office.example/'), null);
    assert.equal(certificateIdentity(certificate, 'https://user:password@office.example/'), null);
    for (const method of ['Security.setIgnoreCertificateErrors', 'Security.setOverrideCertificateErrors', 'Security.handleCertificateError', 'Browser.setIgnoreCertificateErrors', 'Target.exposeDevToolsProtocol']) {
        assert.equal(isForbiddenCertificateCommand(method), true);
    }
    for (const method of ['Page.navigate', 'Runtime.evaluate', 'Page.captureScreenshot']) {
        assert.equal(isForbiddenCertificateCommand(method), false);
    }
    for (const params of [undefined, {}, { message: '{' }, { message: 'null' }]) {
        assert.equal(isForbiddenCertificateCommand('Target.sendMessageToTarget', params), true);
    }
});
