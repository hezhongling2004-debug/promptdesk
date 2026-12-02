'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createStore } = require('./store.cjs');

function library(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '提示词 Store '));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'data');
  const env = { ...process.env, CODEX_HOME: path.join(tmp, '.codex'), DSH_HOME: path.join(tmp, '.dsh') };
  delete env.PROMPTDESK_CODEX_SKILLS;
  const opts = { env, home: tmp };
  return { tmp, dir, env, opts, store: createStore(dir, opts) };
}

test('create, edit, favorite and delete preserve UUID and markdown across reloads', t => {
  const { dir, store } = library(t);
  const originals = store.state().prompts;
  assert.equal(originals.length, 4);
  const body = '## 测试\r\n\r\n  - 缩进与 🕸\r\n';
  const p = store.savePrompt({ title: '跨平台', body, category: '  ' });
  assert.equal(p.category, '未分类');
  assert.equal(store.savePrompt({ id: p.id.toUpperCase(), title: '新名字' }).body, body);
  assert.equal(store.favorite(p.id).favorite, true);
  const reopened = createStore(dir);
  assert.deepEqual(reopened.state().prompts[0], { ...p, title: '新名字', favorite: true });
  assert.throws(() => store.savePrompt({ id: p.id, title: ' ', body: 'x' }));
  for (const row of reopened.state().prompts) reopened.deletePrompt(row.id);
  assert.deepEqual(createStore(dir).state().prompts, []);
});

test('category order persists and validates stale drag operations', t => {
  const { store, dir } = library(t);
  const ordered = store.state().categories.reverse();
  store.reorderCategories(ordered);
  assert.deepEqual(createStore(dir).state().categories, ordered);
  store.savePrompt({ title: '新', body: '内容', category: '新分类' });
  assert.throws(() => store.reorderCategories(ordered));
  assert.deepEqual(store.state().categories, [...ordered, '新分类']);
  const orderFile = path.join(dir, 'category-order.json');
  fs.writeFileSync(orderFile, '{broken');
  assert.match(store.state().storageWarning, /分类顺序/);
  assert.throws(() => store.reorderCategories(store.state().categories));
  assert.equal(fs.readFileSync(orderFile, 'utf8'), '{broken');
});

test('Mac-style backups merge by UUID or exact title/body, with atomic validation', t => {
  const { tmp, dir, store } = library(t);
  const backup = path.join(tmp, '备份.json');
  const first = store.state().prompts[0];
  const incoming = { id: randomUUID().toUpperCase(), title: '资料 🌍', category: '工作',
    tool: 'Codex', body: '\n## 标题\n正文\n', favorite: true };
  fs.writeFileSync(backup, '\uFEFF' + JSON.stringify([
    { ...first, id: first.id.toUpperCase(), title: '不要覆盖' }, incoming,
    { ...incoming, id: randomUUID() },
  ]));
  assert.deepEqual(store.restore(backup), { added: 1, skipped: 2 });
  assert.equal(store.state().prompts.at(-1).id, incoming.id.toLowerCase());
  assert.equal(store.state().prompts[0].title, first.title);
  const libraryFile = path.join(dir, 'prompts.json');
  const prior = fs.readFileSync(libraryFile);
  fs.writeFileSync(backup, JSON.stringify([{ ...incoming, id: randomUUID() }, { ...incoming, id: '../x' }]));
  assert.throws(() => store.restore(backup), /UUID/);
  assert.deepEqual(fs.readFileSync(libraryFile), prior);
  assert.equal(store.backup(backup).count, 5);
  const exported = JSON.parse(fs.readFileSync(backup, 'utf8'));
  assert.deepEqual(exported[4], { ...incoming, id: incoming.id.toLowerCase() });
  assert.deepEqual(Object.keys(exported[4]).sort(), ['body','category','favorite','id','title','tool']);
});

test('corrupt local data cannot be silently replaced', t => {
  const { dir, store } = library(t);
  const file = path.join(dir, 'prompts.json');
  fs.writeFileSync(file, '{malformed');
  assert.equal(store.state().readOnly, true);
  assert.throws(() => store.savePrompt({ title: '新', body: '内容' }), /原文件已保留/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{malformed');
});

test('usage reports unavailable when Python cannot run', async t => {
  const { dir, opts } = library(t);
  const store = createStore(dir, { ...opts, env: { ...opts.env, Path: '', PATH: '' } });
  const status = await store.scanUsage();
  assert.equal(status.usageAvailable, false);
  assert.match(status.usageStatus.Codex, /Python/);
  assert.equal(Object.values(status.counts).reduce((a, b) => a + b, 0), 0);
});

test('Windows path, PowerShell and Harness events deduplicate and survive log removal', async t => {
  const candidates = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []]];
  if (!candidates.some(([command, args]) => spawnSync(command, [...args, '--version'], { windowsHide: true }).status === 0)) {
    t.skip('test host does not have a Python 3 interpreter');
    return;
  }
  const { tmp, dir, env, opts, store } = library(t);
  const p = store.savePrompt({ title: '课程工作流', body: '内容' });
  const name = 'promptdesk-' + p.id;
  const customRoot = path.join(tmp, '共享 技能');
  env.PROMPTDESK_CODEX_SKILLS = customRoot;
  const installed = path.join(customRoot, name, 'SKILL.md');
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  const marker = '---\nname: "' + name + '"\n---\n内容';
  const winPath = installed.replaceAll('/', '\\');
  fs.writeFileSync(installed, marker);

  const folder = path.join(env.CODEX_HOME, 'sessions');
  fs.mkdirSync(folder, { recursive: true });
  const harnessLogs = path.join(env.DSH_HOME, 'sessions', 'id');
  fs.mkdirSync(harnessLogs, { recursive: true });
  const empty = await store.scanUsage();
  assert.equal(empty.usageAvailable, false);

  function turn(id) { return { type: 'turn_context', payload: { turn_id: id } }; }
  function user(entry) { return { type: 'response_item', payload: { role: 'user', type: 'message', content: [entry] } }; }
  function response(payload) { return { type: 'response_item', payload }; }
  function shellRead(file) {
    return [response({ type: 'function_call', name: 'shell_command', call_id: 'p',
      arguments: { command: "Get-Content -LiteralPath '" + file + "' -Raw" } }),
    response({ type: 'function_call_output', call_id: 'p', output: marker })];
  }
  function log(file, rows) {
    fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  const codexLog = path.join(folder, 'skill-test.jsonl');
  log(codexLog, [turn('1'), ...shellRead(winPath),
    user({ type: 'skill', path: winPath }), turn('2'),
    user({ type: 'input_text', text: '<skill>\n<path>' + winPath + '</path>\n</skill>' }),
    turn('3'), ...shellRead(winPath.replace('共享 技能', '其他技能')),
    user({ type: 'input_text', text: 'listed skill: ' + winPath })]);
  const harnessLog = path.join(harnessLogs, 'session.jsonl');
  log(harnessLog, [{ type: 'turn/start', data: { turn: 'h1' } }, { type: 'user/message', time: 123,
    data: { source: { kind: 'skill-invocation', name }, content: [{ text: '<skill_content name="' + name + '">内容</skill_content>' }] } }]);
  const result = await store.scanUsage();
  assert.equal(result.usageAvailable, true);
  assert.equal(result.counts[p.id], 3, JSON.stringify(result));
  assert.equal((await store.scanUsage()).counts[p.id], 3);
  fs.unlinkSync(codexLog);
  fs.unlinkSync(harnessLog);
  const reopened = createStore(dir, opts);
  assert.equal(reopened.state().counts[p.id], 3);
  assert.equal((await reopened.scanUsage()).counts[p.id], 3);
  assert.equal(reopened.state().usageAvailable, false);
});
