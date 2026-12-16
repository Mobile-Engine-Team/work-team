import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { prompt } from './sign-mac-package.mjs';

function terminal(t) {
  const previousTerm = process.env.TERM;
  process.env.TERM = 'xterm-256color';
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = value => { input.isRaw = value; };
  let screen = '';
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  output.columns = 120;
  t.after(() => {
    input.destroy(); output.destroy();
    if (previousTerm === undefined) delete process.env.TERM;
    else process.env.TERM = previousTerm;
  });
  return { input, output, screen: () => screen };
}

test('问题独占一行，编辑行保持短提示并支持中文空格路径', async t => {
  const tty = terminal(t);
  const answer = prompt('未签名包目录', tty);
  const screen = tty.screen();
  const promptVisible = screen.startsWith('未签名包目录：\n') && screen.slice(screen.lastIndexOf('\x1b[0J')).includes('> ');
  tty.input.write('/Users/example/未签名 包\r');
  assert.equal(await answer, '/Users/example/未签名 包');
  assert.equal(promptVisible, true, '问题不能在绘制后被 readline 的清屏序列擦除');
});

test('默认值可见，回车采用默认配置名', async t => {
  const tty = terminal(t);
  const answer = prompt('公证配置名', { ...tty, fallback: 'mobilework-notary' });
  assert.match(tty.screen(), /公证配置名 \[mobilework-notary\]：/);
  tty.input.write('\r');
  assert.equal(await answer, 'mobilework-notary');
});

test('密码问题可见，密码及退格操作不回显，后续问题恢复正常显示', async t => {
  const tty = terminal(t);
  const password = prompt('证书密码', { ...tty, secret: true });
  assert.match(tty.screen(), /证书密码：/);
  tty.input.write('fake-secretX\x7f\r');
  assert.equal(await password, 'fake-secret');
  assert.doesNotMatch(tty.screen(), /fake-secret/);
  const next = prompt('下一个参数', tty);
  tty.input.write('继续\r');
  assert.equal(await next, '继续');
  assert.match(tty.screen(), /下一个参数：/);
  assert.equal(tty.input.isRaw, false);
});

test('密码允许为空，Ctrl+C 取消时恢复终端状态', async t => {
  const tty = terminal(t);
  const empty = prompt('证书密码', { ...tty, secret: true });
  tty.input.write('\r');
  assert.equal(await empty, '');
  const cancelled = prompt('未签名包目录', tty);
  const rejection = assert.rejects(cancelled, { name: 'AbortError' });
  tty.input.write('\x03');
  await rejection;
  assert.equal(tty.input.isRaw, false);
});


test('粘贴跨行长路径后继续编辑并调整窗口，真实输出流接收 resize 事件', async t => {
  const tty = terminal(t);
  const answer = prompt('证书路径', tty);
  const path = '/Users/noah/' + '中文路径/带空格的目录 '.repeat(20);
  assert.equal(tty.output.listenerCount('resize'), 1);
  tty.input.write('\x1b[200~' + path + '\x1b[201~');
  tty.output.columns = 80;
  tty.output.emit('resize');
  tty.input.write('cert.p12X\x7f\r');
  assert.equal(await answer, path + 'cert.p12');
  assert.equal(tty.screen().split('证书路径：').length - 1, 1);
  assert.equal(tty.output.listenerCount('resize'), 0);
  assert.equal(tty.input.isRaw, false);
});
