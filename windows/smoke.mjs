// Launch the real executable with a disposable user profile and tool directories.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

const [exe, ...appArgs] = process.argv.slice(2);
assert.ok(exe, '需要 PromptDesk.exe 的路径，或 Electron 及应用目录');
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'PromptDesk-验收 '));
const profile = path.join(root, '用户资料'), codex = path.join(root, '个人技能'), harness = path.join(root, 'Harness');
fs.mkdirSync(profile);
const server = net.createServer();
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const { port } = server.address();
await new Promise(resolve => server.close(resolve));
const proc = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=' + port, ...appArgs], {
  env: { ...process.env, PROMPTDESK_CODEX_SKILLS: codex, DSH_HOME: harness, CODEX_HOME: path.join(root, 'logs') },
  stdio: ['ignore', 'ignore', 'pipe']
});
let errors = '', ws, next = 0, spawnError;
const pending = new Map();
proc.once('error', e => { spawnError = e; });
proc.stderr.on('data', data => { errors = (errors + data).slice(-6000); });
async function until(get, label) {
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    if (spawnError) throw spawnError;
    if (proc.exitCode !== null || proc.signalCode) throw new Error('工作台提前退出：' + errors);
    const result = await get();
    if (result) return result;
    await delay(150);
  }
  throw new Error(label + ' 等待超时\n' + errors);
}
async function evaluate(fn, ...args) {
  const id = ++next;
  const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
  const response = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('页面执行超时')), 15_000);
    pending.set(id, msg => {
      clearTimeout(timeout);
      if (msg.error || msg.result.exceptionDetails) reject(new Error(JSON.stringify(msg)));
      else resolve(msg.result.result.value);
    });
  });
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  return response;
}

try {
  const target = await until(async () => {
    try {
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      return pages.find(p => p.type === 'page' && p.url.endsWith('/ui/index.html'));
    } catch { return false; }
  }, '桌面窗口');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', e => {
    const msg = JSON.parse(e.data);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  assert.ok(fs.existsSync(path.join(profile, 'prompts.json')), '程序必须使用隔离资料目录');
  await until(() => evaluate(() => document.readyState === 'complete'), '桌面窗口资源');
  const ready = await evaluate(async () => ({
    count: (await window.desk.state()).prompts.length,
    image: document.querySelector('.brand img')?.naturalWidth,
    entries: document.getElementById('list')?.childElementCount,
    message: document.getElementById('notice')?.textContent
  }));
  assert.ok(ready.count > 0 && ready.image > 0, JSON.stringify(ready));
  await until(() => evaluate(() => document.getElementById('list')?.childElementCount > 0), '提示词列表');
  assert.equal(await evaluate(() => typeof window.require), 'undefined');
  assert.ok(await evaluate(() => document.getElementById('detail').textContent.includes('你的提示词，随手可用')));
  const id = randomUUID();
  await evaluate(async id => {
    await window.desk.savePrompt({ id, title: '跨平台验收', category: '验收', body: '## 标题\n\n**内容**' });
    await window.desk.favorite(id);
    await window.desk.install('prompt', id, 'codex');
    await window.desk.install('prompt', id, 'harness');
    await window.desk.savePrompt({ id, title: '跨平台验收 · 改名', body: '# 新版本' });
  }, id);
  assert.deepEqual(await evaluate(id => window.desk.status('prompt', id), id), { codex: 'installed', harness: 'installed' });
  assert.ok(await evaluate(async id => (await window.desk.state()).prompts.find(p => p.id === id).favorite, id));
  assert.equal(await evaluate(id => window.desk.callName('prompt', id, 'codex'), id), '$promptdesk-' + id);
  for (const dir of [codex, path.join(harness, 'skills')]) {
    assert.ok(fs.readFileSync(path.join(dir, 'promptdesk-' + id, 'SKILL.md'), 'utf8').includes('# 新版本'));
  }
  await evaluate(id => window.desk.deletePrompt(id), id);
  for (const dir of [codex, path.join(harness, 'skills')]) assert.ok(!fs.existsSync(path.join(dir, 'promptdesk-' + id)));
  assert.equal(await evaluate(async id => (await window.desk.state()).prompts.some(p => p.id === id), id), false);
  console.log('桌面窗口、图标、隔离 IPC、收藏、双端导入、同步改名及移除均通过。');
} finally {
  ws?.close();
  if (proc.exitCode === null && !spawnError) {
    const ended = new Promise(resolve => proc.once('exit', resolve));
    proc.kill();
    await Promise.race([ended, delay(2500)]);
    if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL');
  }
  fs.rmSync(root, { force: true, recursive: true, maxRetries: 15, retryDelay: 150 });
}
