// Launch the real executable with a disposable user profile and tool directories.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSkillService } = require('./skills.cjs');

const [exe, ...appArgs] = process.argv.slice(2);
assert.ok(exe, '需要 PromptDesk.exe 的路径，或 Electron 及应用目录');
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'PromptDesk-验收 '));
const profile = path.join(root, '用户资料');
const cwd = path.join(root, '工作区 示例');
const harnessCwd = path.join(root, 'Harness 工作区');
const codex = path.join(cwd, '.agents', 'skills');
const harness = path.join(root, 'Harness');
const harnessSkills = path.join(harness, 'skills');
const env = { ...process.env, PROMPTDESK_CODEX_SKILLS: codex, DSH_HOME: harness, CODEX_HOME: path.join(root, 'logs') };
fs.mkdirSync(profile);
fs.mkdirSync(cwd);
fs.mkdirSync(harnessCwd);
const bodyMarker = 'PromptDesk-验收-' + randomUUID();
const fixture = path.join(root, '技能源');
fs.mkdirSync(fixture);
fs.mkdirSync(path.join(fixture, 'assets'));
fs.writeFileSync(path.join(fixture, 'assets', 'template.md'), '# 输出模板\n');
fs.writeFileSync(path.join(fixture, 'SKILL.md'),
  '---\nname: native-validation\ndescription: 校验本机工作流技能加载。\n---\n\n请阅读 assets/template.md。\n' + bodyMarker + '\n');
const seed = createSkillService({ dataDir: profile, codexRoot: codex, harnessRoot: harnessSkills });
const [workflow] = seed.importWorkflow(fixture);
const server = net.createServer();
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const { port } = server.address();
await new Promise(resolve => server.close(resolve));
const proc = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=' + port, ...appArgs], {
  env,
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

async function verifyClientCalls(name, title, marker) {
  if (env.PROMPTDESK_VERIFY_CODEX_BIN) {
    const { verifyCodex } = await import('./verify-codex.mjs');
    const result = await verifyCodex({ cwd, name, skillPath: path.join(codex, name, 'SKILL.md'), env, bodyMarker: marker });
    assert.equal(result.displayName, title, 'Codex 技能列表没有使用工作台标题');
    console.log('Codex 已通过 $' + name + ' 和技能选择器加载正文，显示名为 ' + title);
  }
  if (env.PROMPTDESK_VERIFY_HARNESS_CLI) {
    const { verifyHarness } = await import('./verify-harness.mjs');
    // Harness can also read a project's .agents/skills. Verify its own installed copy.
    await verifyHarness({ cwd: harnessCwd, name, skillPath: path.join(harnessSkills, name, 'SKILL.md'), env, bodyMarker: marker });
  }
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
  const promptMarker = 'PromptDesk-提示词-' + randomUUID();
  await evaluate(async (id, marker) => {
    await window.desk.savePrompt({ id, title: '跨平台验收', category: '验收', body: '## 标题\n\n**内容**' });
    await window.desk.favorite(id);
    await window.desk.install('prompt', id, 'codex');
    await window.desk.install('prompt', id, 'harness');
    await window.desk.savePrompt({ id, title: '跨平台验收 · 改名', body: '# 新版本\n\n' + marker });
  }, id, promptMarker);
  assert.deepEqual(await evaluate(id => window.desk.status('prompt', id), id), { codex: 'installed', harness: 'installed' });
  assert.ok(await evaluate(async id => (await window.desk.state()).prompts.find(p => p.id === id).favorite, id));
  assert.equal(await evaluate(id => window.desk.callName('prompt', id, 'codex'), id), '$promptdesk-' + id);
  for (const dir of [codex, harnessSkills]) {
    assert.ok(fs.readFileSync(path.join(dir, 'promptdesk-' + id, 'SKILL.md'), 'utf8').includes('# 新版本'));
  }
  await verifyClientCalls('promptdesk-' + id, '跨平台验收 · 改名', promptMarker);
  await evaluate(id => window.desk.deletePrompt(id), id);
  for (const dir of [codex, harnessSkills]) assert.ok(!fs.existsSync(path.join(dir, 'promptdesk-' + id)));
  assert.equal(await evaluate(async id => (await window.desk.state()).prompts.some(p => p.id === id), id), false);
  const name = 'native-validation-renamed';
  await evaluate(async (id, name) => {
    await window.desk.install('workflow', id, 'codex');
    await window.desk.install('workflow', id, 'harness');
    await window.desk.renameWorkflow(id, { title: '原生验收技能', name });
  }, workflow.id, name);
  assert.deepEqual(await evaluate(id => window.desk.status('workflow', id), workflow.id), { codex: 'installed', harness: 'installed' });
  assert.equal(await evaluate(id => window.desk.callName('workflow', id, 'codex'), workflow.id), '$' + name);
  assert.equal(await evaluate(id => window.desk.callName('workflow', id, 'harness'), workflow.id), '/' + name);
  const codexSkill = path.join(codex, name, 'SKILL.md');
  const harnessSkill = path.join(harnessSkills, name, 'SKILL.md');
  for (const dir of [codex, harnessSkills]) {
    assert.ok(!fs.existsSync(path.join(dir, workflow.name)));
    assert.equal(fs.readFileSync(path.join(dir, name, 'assets', 'template.md'), 'utf8'), '# 输出模板\n');
  }
  await verifyClientCalls(name, '原生验收技能', bodyMarker);
  await evaluate(id => window.desk.deleteWorkflow(id), workflow.id);
  assert.ok(!fs.existsSync(codexSkill) && !fs.existsSync(harnessSkill));
  console.log('桌面窗口、图标、提示词和多文件技能的双端导入、同步改名及移除均通过。');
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
