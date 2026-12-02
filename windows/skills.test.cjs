'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { createSkillService } = require('./skills.cjs');

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'promptdesk-skills-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const config = { dataDir: path.join(tmp, '提示词'), codexRoot: path.join(tmp, 'codex', 'skills'), harnessRoot: path.join(tmp, 'harness', 'skills') };
  const svc = createSkillService(config);
  function write(relative, body) {
    const file = path.join(tmp, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    return file;
  }
  function workflow(name = 'meeting-draft', relative = 'imports/' + name) {
    write(relative + '/SKILL.md', '\ufeff---\r\nname: "' + name + '" # stable\r\ndescription: >-\r\n  起草会议摘要，\r\n  列出负责人。\r\nuser-invocable: false\r\n---\r\n\r\n# 工作流\r\n');
    write(relative + '/agents/openai.yaml', 'policy:\n  allow_implicit_invocation: false\ninterface:\n  display_name: "初版" # 菜单名称\n  default_prompt: "使用 $' + name + '，另有 $' + name + '-long"\n  icon_small: ./assets/mark.png\n');
    write(relative + '/assets/mark.png', Buffer.from([255, 0, 1, 200]));
    fs.mkdirSync(path.join(tmp, relative, 'scripts', 'empty'), { recursive: true });
    return path.join(tmp, relative);
  }
  return { tmp, config, svc, write, workflow };
}

test('prompt install, sync, ownership checks, backup and removal', t => {
  const { config, svc } = fixture(t);
  const prompt = { id: randomUUID(), title: '中文："摘要"', category: '整理', body: '第一版\r\n😀' };
  const slug = 'promptdesk-' + prompt.id;
  assert.deepEqual(svc.status('prompt', prompt), { codex: 'missing', harness: 'missing' });
  svc.install('prompt', prompt, 'codex');
  const codex = path.join(config.codexRoot, slug);
  assert.match(fs.readFileSync(path.join(codex, 'SKILL.md'), 'utf8'), new RegExp('name: "' + slug + '"'));
  assert.match(fs.readFileSync(path.join(codex, 'agents', 'openai.yaml'), 'utf8'), /display_name: "中文：\\"摘要\\""/);
  svc.install('prompt', prompt, 'codex');
  assert.equal(fs.existsSync(path.join(config.dataDir, 'RemovedSkills')), false);
  prompt.body = '第二版';
  assert.deepEqual(svc.status('prompt', prompt), { codex: 'outdated', harness: 'missing' });
  assert.deepEqual(svc.sync('prompt', prompt), []);
  assert.deepEqual(svc.status('prompt', prompt), { codex: 'installed', harness: 'missing' });
  svc.install('prompt', prompt, 'harness');
  const harness = path.join(config.harnessRoot, slug);
  assert.match(fs.readFileSync(path.join(harness, 'SKILL.md'), 'utf8'), new RegExp('name: "' + slug + '"'));
  fs.writeFileSync(path.join(harness, 'notes'), '外部修改');
  assert.equal(svc.status('prompt', prompt).harness, 'changed');
  assert.equal(svc.sync('prompt', prompt).length, 1);
  assert.throws(() => svc.removeEverywhere('prompt', prompt), /外部修改|工作台外修改/);
  assert.ok(fs.existsSync(codex));
  assert.equal(fs.readFileSync(path.join(harness, 'notes'), 'utf8'), '外部修改');
  fs.unlinkSync(path.join(harness, 'notes'));
  svc.removeEverywhere('prompt', prompt);
  assert.deepEqual(svc.status('prompt', prompt), { codex: 'missing', harness: 'missing' });
  const backup = path.join(config.dataDir, 'RemovedSkills');
  const manifests = fs.readdirSync(backup, { recursive: true }).filter(file => path.basename(file) === 'SKILL.md');
  assert.equal(manifests.length, 3);
});

test('complete folders, metadata and command aliases survive rename, reimport and restart', t => {
  const { svc, config, workflow, write } = fixture(t);
  const folder = workflow();
  const [original] = svc.importWorkflow(folder);
  assert.deepEqual(original.files, ['SKILL.md', 'agents/openai.yaml', 'assets/mark.png']);
  assert.equal(original.description, '起草会议摘要， 列出负责人。');
  assert.equal(original.title, '初版');
  assert.equal(original.userInvocable, false);
  for (const target of ['codex', 'harness']) svc.install('workflow', original, target);
  const updated = svc.renameWorkflow(original.id, { title: '教学“设计”', name: 'lesson-plan' });
  assert.equal(updated.id, original.id);
  for (const root of [config.codexRoot, config.harnessRoot]) {
    assert.equal(fs.existsSync(path.join(root, original.name)), false);
    const dest = path.join(root, 'lesson-plan');
    assert.ok(fs.statSync(path.join(dest, 'scripts', 'empty')).isDirectory());
    assert.deepEqual(fs.readFileSync(path.join(dest, 'assets', 'mark.png')), Buffer.from([255, 0, 1, 200]));
    assert.match(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8'), /^\ufeff---\r\nname: "lesson-plan" # stable\r\n/);
    const ui = fs.readFileSync(path.join(dest, 'agents', 'openai.yaml'), 'utf8');
    assert.match(ui, /"教学“设计”" # 菜单名称/);
    assert.match(ui, /使用 \$lesson-plan，另有 \$meeting-draft-long/);
    assert.match(ui, /allow_implicit_invocation: false/);
  }
  assert.equal(fs.readFileSync(path.join(folder, 'agents', 'openai.yaml'), 'utf8').includes('初版'), true);
  const reopened = createSkillService(config);
  write('imports/meeting-draft/references/new.md', 'update');
  const [reimported] = reopened.importWorkflow(folder);
  assert.equal(reimported.name, 'lesson-plan');
  assert.equal(reimported.title, '教学“设计”');
  assert.deepEqual(reopened.status('workflow', reimported), { codex: 'installed', harness: 'installed' });
  assert.ok(fs.existsSync(path.join(config.harnessRoot, 'lesson-plan', 'references', 'new.md')));
  reopened.remove('workflow', reimported, 'codex');
  reopened.renameWorkflow(reimported.id, { name: 'lesson-plan', title: '只改显示名' });
  assert.equal(reopened.status('workflow', reimported).codex, 'missing');
  reopened.deleteWorkflow(original.id);
  assert.deepEqual(reopened.listWorkflows(), []);
  assert.equal(fs.existsSync(path.join(config.harnessRoot, 'lesson-plan')), false);
});

test('confirmed removal of an externally edited skill archives the exact tree of one managed target', t => {
  const { config, svc, workflow } = fixture(t);
  const [item] = svc.importWorkflow(workflow());
  for (const target of ['codex', 'harness']) svc.install('workflow', item, target);
  const dest = path.join(config.codexRoot, item.name);
  const externalBytes = Buffer.from([255, 13, 10, 0, 98]);
  fs.writeFileSync(path.join(dest, 'assets', 'mark.png'), externalBytes);
  fs.writeFileSync(path.join(dest, '笔记.md'), '从目标工具里追加');
  assert.throws(() => svc.removeEverywhere('workflow', item), /工作台外修改/);
  assert.throws(() => svc.renameWorkflow(item.id, { title: '新名字', name: 'new-slug' }), /工作台外修改/);
  svc.remove('workflow', item, 'codex');
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(svc.status('workflow', item), { codex: 'missing', harness: 'installed' });
  const backup = path.join(config.dataDir, 'RemovedSkills');
  const archived = fs.readdirSync(backup, { recursive: true }).find(file => path.basename(file) === '笔记.md');
  assert.ok(archived);
  const copy = path.dirname(path.join(backup, archived));
  assert.equal(fs.readFileSync(path.join(copy, '笔记.md'), 'utf8'), '从目标工具里追加');
  assert.deepEqual(fs.readFileSync(path.join(copy, 'assets', 'mark.png')), externalBytes);
  assert.ok(fs.statSync(path.join(copy, 'scripts', 'empty')).isDirectory());
});

test('explicit removal rejects a linked resource and a corrupted receipt', t => {
  const { tmp, config, svc, workflow } = fixture(t);
  const [item] = svc.importWorkflow(workflow());
  svc.install('workflow', item, 'harness');
  const dest = path.join(config.harnessRoot, item.name);
  const external = path.join(tmp, 'outside');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'original'), 'untouched');
  const link = path.join(dest, 'link');
  fs.symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => svc.remove('workflow', item, 'harness'), /链接/);
  assert.equal(fs.readFileSync(path.join(external, 'original'), 'utf8'), 'untouched');
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(dest, '.promptdesk-windows-install.json'), 'broken');
  assert.throws(() => svc.remove('workflow', item, 'harness'), /来源无法确认/);
  assert.ok(fs.existsSync(dest));
});

test('folder collisions, Harness flat files, and externally changed files are preserved', t => {
  const { svc, config, workflow, write } = fixture(t);
  const [item] = svc.importWorkflow(workflow());
  write('codex/skills/meeting-draft/notes.md', 'foreign');
  write('harness/skills/meeting-draft.md', 'flat');
  assert.deepEqual(svc.status('workflow', item), { codex: 'conflict', harness: 'conflict' });
  assert.throws(() => svc.install('workflow', item, 'codex'));
  assert.throws(() => svc.remove('workflow', item, 'harness'));
  assert.deepEqual(svc.sync('workflow', item), []);
  fs.unlinkSync(path.join(config.harnessRoot, 'meeting-draft.md'));
  svc.install('workflow', item, 'harness');
  write('harness/skills/new-name.md', 'another');
  assert.throws(() => svc.renameWorkflow(item.id, { title: '新名称', name: 'new-name' }), /占用/);
  assert.equal(svc.listWorkflows()[0].name, 'meeting-draft');
  assert.equal(svc.status('workflow', item).harness, 'installed');
  write('harness/skills/meeting-draft/assets/mark.png', 'changed');
  assert.throws(() => svc.deleteWorkflow(item.id), /工作台外修改/);
  assert.ok(fs.existsSync(path.join(config.codexRoot, 'meeting-draft', 'notes.md')));
  assert.equal(svc.listWorkflows().length, 1);
});

test('a set imports together, duplicate names and Windows devices fail without a partial import', t => {
  const { tmp, svc, workflow } = fixture(t);
  workflow('one', 'batch/a');
  workflow('one', 'batch/b');
  assert.throws(() => svc.importWorkflow(path.join(tmp, 'batch')), /同一调用名/);
  assert.deepEqual(svc.listWorkflows(), []);
  workflow('con', 'batch/b');
  assert.throws(() => svc.importWorkflow(path.join(tmp, 'batch')), /保留文件名/);
  workflow('two', 'batch/b');
  assert.deepEqual(svc.importWorkflow(path.join(tmp, 'batch')).map(x => x.name), ['one', 'two']);
  assert.throws(() => svc.renameWorkflow(svc.listWorkflows()[0].id, { title: '逃逸', name: '../else' }));
  assert.throws(() => svc.status('workflow', { id: '../../..' }), /ID/);
});

test('directory junctions or symlinks are rejected on import and deployment', t => {
  const { tmp, svc, config, workflow } = fixture(t);
  const folder = workflow();
  const external = path.join(tmp, 'outside');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'untouched'), '外部');
  const link = path.join(folder, 'assets', 'outside');
  fs.symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => svc.importWorkflow(folder), /链接/);
  fs.unlinkSync(link);
  const [item] = svc.importWorkflow(folder);
  fs.mkdirSync(config.codexRoot, { recursive: true });
  fs.symlinkSync(external, path.join(config.codexRoot, item.name), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(svc.status('workflow', item).codex, 'conflict');
  assert.throws(() => svc.install('workflow', item, 'codex'));
  fs.mkdirSync(path.dirname(config.harnessRoot), { recursive: true });
  fs.symlinkSync(external, config.harnessRoot, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => svc.install('workflow', item, 'harness'), /链接/);
  assert.deepEqual(fs.readdirSync(external), ['untouched']);
});

test('blocked second destination rolls back prior target and keeps the library entry', t => {
  const { svc, config, workflow } = fixture(t);
  const [item] = svc.importWorkflow(workflow());
  for (const target of ['codex', 'harness']) svc.install('workflow', item, target);
  const oldRename = fs.renameSync;
  let injected = false;
  fs.renameSync = function (from, to) {
    if (!injected && to === path.join(config.harnessRoot, 'new-name')) {
      injected = true;
      throw new Error('test: occupied');
    }
    return oldRename(from, to);
  };
  try { assert.throws(() => svc.renameWorkflow(item.id, { name: 'new-name', title: '新名' }), /occupied/); }
  finally { fs.renameSync = oldRename; }
  assert.equal(injected, true);
  assert.deepEqual(svc.status('workflow', item), { codex: 'installed', harness: 'installed' });
  assert.equal(svc.listWorkflows()[0].name, item.name);
  assert.equal(fs.existsSync(path.join(config.codexRoot, 'new-name')), false);
  assert.equal(svc.renameWorkflow(item.id, { name: 'new-name', title: '新名' }).name, 'new-name');
});

test('a process exit in the middle of a multi-target rename is recovered at next start', t => {
  const { spawnSync } = require('node:child_process');
  const { svc, config, workflow } = fixture(t);
  const [item] = svc.importWorkflow(workflow());
  for (const target of ['codex', 'harness']) svc.install('workflow', item, target);
  const child = spawnSync(process.execPath, [
    '-e', [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const config = JSON.parse(process.argv[2]);",
      "const svc = require(process.argv[1]).createSkillService(config);",
      "const rename = fs.renameSync;",
      "fs.renameSync = (a, b) => { rename(a, b); if (b === path.join(config.harnessRoot, 'after-crash')) process.exit(86); };",
      "svc.renameWorkflow(process.argv[3], { title: '重命名', name: 'after-crash' });"
    ].join('\n'), require.resolve('./skills.cjs'), JSON.stringify(config), item.id
  ], { encoding: 'utf8' });
  assert.equal(child.status, 86, child.stderr);
  assert.ok(fs.existsSync(path.join(config.dataDir, 'skill-operation.pending.json')));
  const recovered = createSkillService(config);
  assert.deepEqual(recovered.status('workflow', item), { codex: 'installed', harness: 'installed' });
  assert.equal(recovered.listWorkflows()[0].name, item.name);
  assert.equal(fs.existsSync(path.join(config.harnessRoot, 'after-crash')), false);
  assert.equal(fs.existsSync(path.join(config.dataDir, 'skill-operation.pending.json')), false);
});

test('a prompt-store write error restores its skills; foreign same-name folders do not block deletion', t => {
  const { config, write } = fixture(t);
  const store = require('./store.cjs').createStore(config.dataDir);
  const hasPrompt = id => store.state().prompts.some(p => p.id === id);
  const svc = createSkillService({ ...config, hasPrompt });
  const prompt = store.state().prompts[0];
  const slug = 'promptdesk-' + prompt.id;
  write('harness/skills/' + slug + '/private.md', '外部');
  svc.install('prompt', prompt, 'codex');
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => {
    if (b === path.join(config.dataDir, 'prompts.json')) throw new Error('test: disk full');
    return rename(a, b);
  };
  try { assert.throws(() => svc.deletePrompt(prompt, () => store.deletePrompt(prompt.id)), /disk full/); }
  finally { fs.renameSync = rename; }
  assert.ok(hasPrompt(prompt.id));
  assert.deepEqual(svc.status('prompt', prompt), { codex: 'installed', harness: 'conflict' });
  svc.deletePrompt(prompt, () => store.deletePrompt(prompt.id));
  assert.equal(hasPrompt(prompt.id), false);
  assert.equal(svc.status('prompt', prompt).codex, 'missing');
  assert.equal(fs.readFileSync(path.join(config.harnessRoot, slug, 'private.md'), 'utf8'), '外部');
});

test('a crash after the prompt-store commit keeps both prompt and skill removed', t => {
  const { spawnSync } = require('node:child_process');
  const { config } = fixture(t);
  const store = require('./store.cjs').createStore(config.dataDir);
  const hasPrompt = id => store.state().prompts.some(p => p.id === id);
  const svc = createSkillService({ ...config, hasPrompt });
  const prompt = store.state().prompts[0];
  for (const target of ['codex', 'harness']) svc.install('prompt', prompt, target);
  const child = spawnSync(process.execPath, [
    '-e', [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const config = JSON.parse(process.argv[3]);",
      "const store = require(process.argv[2]).createStore(config.dataDir);",
      "const hasPrompt = id => store.state().prompts.some(p => p.id === id);",
      "const svc = require(process.argv[1]).createSkillService({ ...config, hasPrompt });",
      "const item = store.state().prompts.find(p => p.id === process.argv[4]);",
      "const rename = fs.renameSync;",
      "fs.renameSync = (a, b) => { rename(a, b); if (b === path.join(config.dataDir, 'prompts.json')) process.exit(87); };",
      "svc.deletePrompt(item, () => store.deletePrompt(item.id));"
    ].join('\n'), require.resolve('./skills.cjs'), require.resolve('./store.cjs'), JSON.stringify(config), prompt.id
  ], { encoding: 'utf8' });
  assert.equal(child.status, 87, child.stderr);
  assert.ok(fs.existsSync(path.join(config.dataDir, 'skill-operation.pending.json')));
  const recovered = createSkillService({ ...config, hasPrompt });
  assert.equal(hasPrompt(prompt.id), false);
  assert.deepEqual(recovered.status('prompt', prompt), { codex: 'missing', harness: 'missing' });
  assert.equal(fs.existsSync(path.join(config.dataDir, 'skill-operation.pending.json')), false);
});
