'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { TextDecoder } = require('node:util');

const marker = '.promptdesk-windows-install.json';
const targets = ['codex', 'harness'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const invalidComponent = /[<>:"/\\|?*\x00-\x1f]|[. ]$/u;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function safeSlug(value) {
  requireValue(typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && !reserved.test(value),
    '调用名限 1–64 个小写英文字母、数字和短横线，且需避开 Windows 保留文件名。');
  return value;
}

function validId(id) {
  requireValue(typeof id === 'string' && uuid.test(id), '项目 ID 无效。');
  return id.toLowerCase();
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

// Check every directory below the volume root, including junctions. macOS
// /var and /tmp are OS aliases; tests on that platform use canonical temp paths.
function plainParents(folder, create = false) {
  const absolute = path.resolve(folder);
  const root = path.parse(absolute).root;
  let current = root;
  for (const component of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const entry = stat(current);
    if (!entry && !create) return false;
    if (!entry) fs.mkdirSync(current);
    else requireValue(entry.isDirectory() && !entry.isSymbolicLink(), '目录是链接或特殊文件：' + current);
  }
  return true;
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function assertDisjoint(a, b) {
  requireValue(!inside(a, b) && !inside(b, a), '技能来源、工作台数据和安装目录不能相互包含。');
}

function readText(file) {
  requireValue(stat(file)?.isFile(), '缺少普通文件：' + file);
  return utf8.decode(fs.readFileSync(file));
}

// Content fingerprints include directories (including empty ones), names, and
// file bytes. On NTFS, POSIX execute bits are not portable package metadata.
function fileDigest(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(128 * 1024);
  try {
    let size;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function tree(folder, { installed = false, copy, metadata = false, listOnly = false } = {}) {
  const entries = [];
  function walk(source, relative) {
    requireValue(stat(source)?.isDirectory(), '技能包包含链接或特殊目录：' + source);
    if (copy) fs.mkdirSync(path.join(copy, relative));
    const seen = new Set();
    for (const name of fs.readdirSync(source).sort()) {
      const local = relative ? relative + '/' + name : name;
      const file = path.join(source, name);
      const entry = stat(file);
      const key = name.normalize('NFC').toLowerCase();
      requireValue(!invalidComponent.test(name) && !reserved.test(name) && !seen.has(key), 'Windows 无法区分或保存此文件名：' + local);
      seen.add(key);
      if (!relative && key === marker && !metadata) {
        requireValue(installed && entry?.isFile() && name === marker, '请选择技能原始文件夹，当前目录包含安装凭证。');
        continue;
      }
      if (!metadata && !relative && ['.promptdesk-owner.json', '.promptdesk-workflow-install.json'].includes(key)) {
        throw new Error('请选择技能原始文件夹，当前目录包含其他版本的安装凭证。');
      }
      if (entry?.isDirectory()) {
        entries.push(['d', local]);
        walk(file, local);
      } else {
        requireValue(entry?.isFile(), '技能包包含链接或特殊文件：' + local);
        entries.push(listOnly ? ['f', local] : ['f', local, fileDigest(file)]);
        if (copy) fs.copyFileSync(file, path.join(copy, local), fs.constants.COPYFILE_EXCL);
      }
    }
  }
  walk(folder, '');
  return { digest: listOnly ? null : digestEntries(entries), files: entries.filter(e => e[0] === 'f').map(e => e[1]) };
}

function digestEntries(entries) {
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

function document(file) {
  const text = readText(file);
  const bom = text.startsWith('\ufeff') ? '\ufeff' : '';
  return { rows: text.slice(bom.length).split(/\r\n|\n|\r/), newline: text.match(/\r\n|\n|\r/)?.[0] || '\n', bom };
}

function writeDocument(file, doc) {
  fs.writeFileSync(file, doc.bom + doc.rows.join(doc.newline));
}

function findField(rows, regex, start, end) {
  let result;
  for (let i = start; i < end; i++) {
    if (!regex.test(rows[i])) continue;
    requireValue(!result, '技能配置有重复的字段：' + rows[i].trim());
    const indent = rows[i].match(/^ */)[0].length;
    let stop = i + 1;
    while (stop < end && (!rows[stop].trim() || rows[stop].trimStart().startsWith('#') || rows[stop].match(/^ */)[0].length > indent)) stop++;
    const colon = rows[i].indexOf(':');
    result = { index: i, stop, prefix: rows[i].slice(0, colon + 1), value: rows[i].slice(colon + 1).trim() };
  }
  return result;
}

function withoutComment(value) {
  if (value.startsWith('"')) return value.replace(/^("(?:[^"\\]|\\.)*")\s+#.*$/, '$1');
  if (value.startsWith("'")) return value.replace(/^('(?:[^']|'')*')\s+#.*$/, '$1');
  return value.replace(/(?:^|\s+)#.*$/, '').trimEnd();
}

function scalar(rows, field) {
  if (!field) return '';
  const head = withoutComment(field.value);
  const rest = rows.slice(field.index + 1, field.stop).map(s => s.trim());
  if (/^[>|][+-]?[1-9]?[+-]?$/.test(head)) return rest.join(head[0] === '>' ? ' ' : '\n').trim();
  const value = [head, ...rest.filter(s => s && !s.startsWith('#'))].join(' ').trim();
  if (value.startsWith('"')) return JSON.parse(value);
  if (value.startsWith("'")) {
    requireValue(/^'(?:[^']|'')*'$/.test(value), '技能配置中的引号不匹配。');
    return value.slice(1, -1).replace(/''/g, "'");
  }
  requireValue(!/^[\[{!&*]/.test(value), '技能名称和描述需要使用文本字段。');
  return value;
}

function setField(doc, field, value) {
  const original = field.value;
  const comment = original.slice(withoutComment(original).length).trim();
  const block = /^[>|]/.test(original);
  const padding = doc.rows.slice(field.index + 1, field.stop).filter(line => !line.trim() || (!block && line.trimStart().startsWith('#')));
  doc.rows.splice(field.index, field.stop - field.index, field.prefix + ' ' + JSON.stringify(value) + (comment ? ' ' + comment : ''), ...padding);
}

function uiSection(doc) {
  const rows = doc.rows;
  const section = findField(rows, /^interface\s*:/, 0, rows.length);
  if (!section) return null;
  requireValue(!withoutComment(section.value), 'interface 需要使用分行的 YAML 映射。');
  const children = rows.slice(section.index + 1, section.stop).filter(line => line.trim() && !line.trimStart().startsWith('#'));
  const indent = children.length ? Math.min(...children.map(line => line.match(/^ */)[0].length)) : 2;
  const get = key => findField(rows, new RegExp('^ {' + indent + '}' + key + '\\s*:'), section.index + 1, section.stop);
  return { section, indent, get };
}

function inspectPackage(folder) {
  const file = path.join(folder, 'SKILL.md');
  const doc = document(file);
  const end = doc.rows.findIndex((line, i) => i > 0 && /^---\s*$/.test(line));
  requireValue(doc.rows[0].trim() === '---' && end > 0, 'SKILL.md 开头应以两行 --- 包住 name 和 description。');
  const get = key => findField(doc.rows, new RegExp('^' + key + '\\s*:'), 1, end);
  const name = safeSlug(scalar(doc.rows, get('name')));
  const description = scalar(doc.rows, get('description'));
  requireValue(description.trim(), '请在 SKILL.md 中填写 description。');
  const toggle = get('user-invocable');
  const flag = toggle ? scalar(doc.rows, toggle).toLowerCase() : 'true';
  requireValue(/^(?:true|yes|on|1|false|no|off|0)$/.test(flag), 'user-invocable 需要填写布尔值。');
  let title = name;
  const ui = path.join(folder, 'agents', 'openai.yaml');
  if (stat(path.dirname(ui))) {
    requireValue(stat(path.dirname(ui)).isDirectory(), 'agents 需要是普通目录。');
    if (stat(ui)) {
      const config = document(ui);
      title = scalar(config.rows, uiSection(config)?.get('display_name')) || name;
    }
  }
  return { name, title, description, userInvocable: /^(?:true|yes|on|1)$/.test(flag) };
}

function updateNames(folder, before, title, name) {
  if (title === before.title && name === before.name) return;
  if (name !== before.name) {
    const manifest = path.join(folder, 'SKILL.md');
    const doc = document(manifest);
    const end = doc.rows.findIndex((row, i) => i > 0 && /^---\s*$/.test(row));
    setField(doc, findField(doc.rows, /^name\s*:/, 1, end), name);
    writeDocument(manifest, doc);
  }
  const agents = path.join(folder, 'agents');
  if (!stat(agents)) fs.mkdirSync(agents);
  const filename = path.join(agents, 'openai.yaml');
  const doc = stat(filename) ? document(filename) : { rows: [''], newline: '\n', bom: '' };
  let section = uiSection(doc);
  if (!section) {
    const end = doc.rows.findIndex(row => row.trim() === '...');
    const at = end >= 0 ? end : (doc.rows.at(-1) === '' ? doc.rows.length - 1 : doc.rows.length);
    doc.rows.splice(at, 0, 'interface:');
    section = uiSection(doc);
  }
  const prompt = section.get('default_prompt');
  if (prompt && name !== before.name) {
    const value = scalar(doc.rows, prompt);
    const replaced = value.replace(new RegExp('\\$' + before.name + '(?![A-Za-z0-9_-])', 'g'), () => '$' + name);
    if (value !== replaced) { setField(doc, prompt, replaced); section = uiSection(doc); }
  }
  const displayName = section.get('display_name');
  if (displayName) setField(doc, displayName, title);
  else doc.rows.splice(section.section.index + 1, 0, ' '.repeat(section.indent) + 'display_name: ' + JSON.stringify(title));
  writeDocument(filename, doc);
  const after = inspectPackage(folder);
  requireValue(after.title === title && after.name === name, '改名未通过校验。');
}

function promptPackage(prompt) {
  requireValue(typeof prompt.title === 'string' && prompt.title.trim() && typeof prompt.body === 'string', '提示词标题或正文无效。');
  const title = prompt.title.replace(/[\r\n]+/g, ' ');
  const slug = 'promptdesk-' + validId(prompt.id);
  const invocation = slug;
  const description = '用于「' + title + '」（' + (prompt.category || '未分类') + '）。仅当用户请求这一任务或明确选择本提示词时使用。';
  const quote = JSON.stringify;
  const files = {
    'SKILL.md': '---\nname: ' + quote(invocation) + '\ndescription: ' + quote(description) + '\n---\n\n# ' + title + '\n\n' + prompt.body + '\n',
    'agents/openai.yaml': 'interface:\n  display_name: ' + quote(title) + '\n  short_description: ' + quote([...description].slice(0, 64).join('')) + '\n  default_prompt: ' + quote('请使用 $' + invocation + ' 完成任务：' + title) + '\n'
  };
  const file = key => ['f', key, createHash('sha256').update(files[key]).digest('hex')];
  return {
    digest: digestEntries([file('SKILL.md'), ['d', 'agents'], file('agents/openai.yaml')]),
    write(stage) {
      fs.mkdirSync(stage);
      fs.mkdirSync(path.join(stage, 'agents'));
      for (const [key, body] of Object.entries(files)) fs.writeFileSync(path.join(stage, key), body, { flag: 'wx' });
    }
  };
}

// A scanner visiting immediate children of an agent's skill root will never
// mistake a stage or parked copy for a second installed skill.
function uniquePath(root, label) {
  const scratch = path.join(root, '.promptdesk-work');
  plainParents(scratch, true);
  return path.join(scratch, label + '-' + randomUUID());
}
const clean = file => fs.rmSync(file, { recursive: true, force: true });

// Persist only names relative to the three configured roots. An interrupted
// operation can be reversed on the next launch without taking filesystem paths
// from an arbitrary JSON file on disk.
function recoveryLog(dataDir, locations, hasPrompt) {
  const pending = path.join(dataDir, 'skill-operation.pending.json');
  const done = path.join(dataDir, 'skill-operation.done.json');
  const hash = folder => tree(folder, { metadata: true }).digest;
  const label = folder => folder ? path.basename(folder) : null;
  function record(plans, deletedPrompt) {
    plainParents(dataDir, true);
    requireValue(!stat(pending) && !stat(done), '有上次未完成的技能操作，请重新打开工作台。');
    const records = plans.map(p => {
      const location = Object.keys(locations).find(k => locations[k] === path.dirname(p.to));
      requireValue(location, '技能事务目录未知。');
      return { location, root: locations[location], to: label(p.to), old: label(p.old), stage: label(p.stage), parked: label(p.parked),
        oldHash: p.oldHash, newHash: p.stage ? hash(p.stage) : null };
    });
    const temporary = path.join(dataDir, 'skill-operation-' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temporary, JSON.stringify({ records, deletedPrompt }), { flag: 'wx', flush: true });
      fs.renameSync(temporary, pending);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  function load(file) {
    const saved = JSON.parse(readText(file));
    const records = Array.isArray(saved) ? saved : saved.records;
    requireValue(Array.isArray(records), '技能恢复记录无效。');
    const plans = records.map(r => {
      requireValue(Object.hasOwn(locations, r.location), '技能恢复记录位置无效。');
      const root = locations[r.location];
      requireValue(r.root === root, '上次操作使用了其他技能目录，请恢复原配置后重新打开：' + r.root);
      requireValue(plainParents(root) && plainParents(path.join(root, '.promptdesk-work')), '原技能目录已移动，请恢复原路径。');
      const child = name => {
        if (name === null) return null;
        if (r.location === 'library') validId(name); else safeSlug(name);
        return path.join(root, name);
      };
      const scratch = (name, prefix) => {
        if (name === null) return null;
        requireValue(typeof name === 'string' && name.startsWith(prefix) && uuid.test(name.slice(prefix.length)), '技能恢复记录包含无效暂存目录。');
        return path.join(root, '.promptdesk-work', name);
      };
      requireValue(typeof r.to === 'string' && (r.old === null) === (r.parked === null) &&
        (r.old === null ? r.oldHash === null : /^[0-9a-f]{64}$/.test(r.oldHash)) &&
        (r.stage === null ? r.newHash === null : /^[0-9a-f]{64}$/.test(r.newHash)), '技能恢复记录校验失败。');
      return { old: child(r.old), to: child(r.to), stage: scratch(r.stage, r.location === 'library' ? 'import-' : 'stage-'),
        parked: scratch(r.parked, 'previous-'), oldHash: r.oldHash, newHash: r.newHash };
    });
    const deletedPrompt = saved.deletedPrompt;
    if (deletedPrompt) {
      const slug = 'promptdesk-' + validId(deletedPrompt);
      requireValue(typeof hasPrompt === 'function' && plans.every(p => p.old === p.to &&
        path.basename(p.to) === slug && !p.stage), '无法验证上次移除的提示词。');
    }
    return { plans, deletedPrompt };
  }
  function discardVerified(folder, expected) {
    if (!folder || !stat(folder)) return;
    // A changed or locked archive remains outside the agent's discovery path.
    try { if (hash(folder) === expected) clean(folder); } catch { /* leave recoverable copy */ }
  }
  function recover() {
    if (!plainParents(dataDir)) return;
    if (stat(done)) {
      for (const p of load(done).plans) discardVerified(p.parked, p.oldHash);
      fs.unlinkSync(done);
    }
    if (!stat(pending)) return;
    const { plans, deletedPrompt } = load(pending);
    // Saving the prompt library uses an atomic replacement. If the record is
    // already absent after a crash, all skill copies were detached and backed
    // up before that commit. If still present, roll back those detachments.
    if (deletedPrompt && !hasPrompt(deletedPrompt)) {
      fs.renameSync(pending, done);
      recover();
      return 'committed';
    }
    for (const p of plans.slice().reverse()) {
      const parked = p.parked && stat(p.parked);
      const installedNew = p.stage && !stat(p.stage) && stat(p.to) && (!p.old || parked || p.old !== p.to);
      if (installedNew) {
        requireValue(hash(p.to) === p.newHash, '未完成的技能操作遇到外部改动，请保留此目录并检查备份：' + p.to);
        fs.renameSync(p.to, p.stage);
      }
      if (parked) {
        requireValue(!stat(p.old), '恢复技能时遇到同名目录。原数据位于 ' + p.parked);
        fs.renameSync(p.parked, p.old);
      }
    }
    fs.unlinkSync(pending);
    for (const p of plans) discardVerified(p.stage, p.newHash);
  }
  return { record, recover, committed: () => fs.renameSync(pending, done), isPending: () => !!stat(pending) };
}

// Stages and parked directories sit on the same volume as each destination.
// The recovery copy is kept in application data, which may be on another drive.
// Recheck the old tree after parking it to catch external edits during a copy.
function commit(plans, backupRoot, log, deletion) {
  if (!plans.length) { deletion?.remove(); return; }
  for (const p of plans) p.parked = p.old ? uniquePath(path.dirname(p.old), 'previous') : null;
  log.record(plans, deletion?.id);
  const backup = path.join(backupRoot, randomUUID());
  try {
    for (const [index, plan] of plans.entries()) {
      plan.check();
      if (plan.old) {
        const parked = plan.parked;
        fs.renameSync(plan.old, parked);
        requireValue(tree(parked, { metadata: true }).digest === plan.oldHash, '操作期间技能内容有变化，请刷新后重试。');
        plainParents(backup, true);
        const archive = path.join(backup, index + '-' + path.basename(plan.old));
        tree(parked, { copy: archive, metadata: true });
        requireValue(tree(archive, { metadata: true }).digest === plan.oldHash, '技能备份未通过校验。');
      }
      if (plan.stage) {
        requireValue(!stat(plan.to), '目标目录已存在：' + plan.to);
        fs.renameSync(plan.stage, plan.to);
      }
    }
    deletion?.remove();
    log.committed();
  } catch (error) {
    if (log.recover() === 'committed') return;
    throw error;
  }
  log.recover();
}

function createSkillService({ dataDir, codexRoot, harnessRoot, hasPrompt }) {
  requireValue([dataDir, codexRoot, harnessRoot].every(p => typeof p === 'string' && path.isAbsolute(p)), '技能目录需要绝对路径。');
  const roots = { codex: path.resolve(codexRoot), harness: path.resolve(harnessRoot) };
  const library = path.join(dataDir, 'Workflows');
  const backup = path.join(dataDir, 'RemovedSkills');
  const log = recoveryLog(path.resolve(dataDir), { ...roots, library }, hasPrompt);
  log.recover();
  const entryFor = id => path.join(library, validId(id));
  const sourceFor = id => path.join(entryFor(id), 'package');
  function catalogItem(id, withFiles = true) {
    const dir = entryFor(id);
    requireValue(plainParents(dir), '工作流不存在或已删除。');
    const settings = JSON.parse(readText(path.join(dir, 'origin.json')));
    const source = sourceFor(id);
    requireValue(plainParents(source), '缺少库内工作流。');
    const files = withFiles ? tree(source, { listOnly: true }).files : [];
    return { ...inspectPackage(source), id: validId(id), origin: safeSlug(settings.name), renamed: settings.renamed === true, files };
  }
  function listWorkflows() {
    if (!plainParents(library)) return [];
    return fs.readdirSync(library).filter(name => uuid.test(name)).map(id => catalogItem(id)).sort((a, b) => a.title.localeCompare(b.title));
  }
  function resolveItem(kind, item) {
    requireValue(kind === 'prompt' || kind === 'workflow', '未知技能类型。');
    const id = validId(item?.id);
    if (kind === 'prompt') return { kind, id, slug: 'promptdesk-' + id, prompt: item };
    const saved = catalogItem(id, false);
    return { kind, id, slug: saved.name, source: sourceFor(id) };
  }
  function payload(ref, target) {
    if (ref.kind === 'prompt') return promptPackage(ref.prompt);
    const digest = tree(ref.source).digest;
    return { digest, write: stage => tree(ref.source, { copy: stage }) };
  }
  function info(ref, target) {
    requireValue(targets.includes(target), '未知目标工具。');
    const root = roots[target];
    assertDisjoint(dataDir, root);
    assertDisjoint(roots.codex, roots.harness);
    plainParents(root);
    const dest = path.join(root, safeSlug(ref.slug));
    const exists = stat(dest);
    const flat = target === 'harness' && !!stat(dest + '.md');
    if (!exists) return { root, dest, state: flat ? 'conflict' : 'missing', owned: false };
    let receipt, receiptPresent = false;
    if (exists.isDirectory()) {
      const file = path.join(dest, marker);
      const markerEntry = stat(file);
      receiptPresent = !!markerEntry;
      if (markerEntry?.isFile()) {
        try { receipt = JSON.parse(readText(file)); } catch { /* foreign or damaged receipt */ }
      }
    }
    const owned = receipt?.id === ref.id && receipt.kind === ref.kind && receipt.slug === ref.slug && receipt.target === target &&
      receipt.root === root && receipt.library === path.resolve(library);
    const damaged = receiptPresent && !(uuid.test(receipt?.id || '') && ['prompt', 'workflow'].includes(receipt.kind) &&
      targets.includes(receipt.target) && typeof receipt.library === 'string' && typeof receipt.root === 'string' &&
      typeof receipt.slug === 'string' && /^[0-9a-f]{64}$/.test(receipt.digest));
    if (flat || !owned || damaged) return { root, dest, state: 'conflict', owned, damaged };
    let current;
    try { current = tree(dest, { installed: true }).digest; } catch { /* non-regular file or link was added */ }
    const state = current === receipt.digest ? (current === payload(ref, target).digest ? 'installed' : 'outdated') : 'changed';
    return { root, dest, state, owned };
  }
  function status(kind, item) {
    const ref = resolveItem(kind, item);
    return Object.fromEntries(targets.map(target => {
      try { return [target, info(ref, target).state]; } catch { return [target, 'conflict']; }
    }));
  }
  function writable(state, dest, action) {
    requireValue(state !== 'changed' || action === 'removeConfirmed', '技能已在工作台外修改，已保留：' + dest);
    requireValue(state !== 'conflict', '技能目录冲突或来源无法确认，已保留：' + dest);
  }
  function deploymentPlan(stages, ref, target, action, next = ref) {
    const initial = info(ref, target);
    const { state, root, dest } = initial;
    writable(state, dest, action);
    if (state === 'missing' && action !== 'install') return null;
    const updated = action === 'install' ? payload(next, target) : null;
    if (state === 'installed' && updated && next.slug === ref.slug && updated.digest === payload(ref, target).digest) return null;
    const to = path.join(root, next.slug);
    const old = state === 'missing' ? null : dest;
    const oldHash = old ? tree(old, { metadata: true }).digest : null;
    function check() {
      const now = info(ref, target);
      writable(now.state, dest, action);
      requireValue(now.owned === initial.owned && (!old || tree(old, { metadata: true }).digest === oldHash), '技能在操作中发生变化。');
      if (to !== dest) requireValue(info(next, target).state === 'missing', '新调用名已被占用：' + next.slug);
    }
    check();
    let stage;
    if (updated) {
      plainParents(root, true);
      stage = uniquePath(root, 'stage');
      stages.push(stage);
      updated.write(stage);
      requireValue(tree(stage).digest === updated.digest, '复制过程中技能内容有变化，请重试。');
      const receipt = { id: ref.id, kind: ref.kind, slug: next.slug, target, root, library: path.resolve(library), digest: updated.digest };
      fs.writeFileSync(path.join(stage, marker), JSON.stringify(receipt), { flag: 'wx' });
    }
    return { old, to, stage, oldHash, check };
  }
  function transaction(prepare, deletion) {
    const stages = [];
    try {
      log.recover();
      const plans = prepare(stages).filter(Boolean);
      commit(plans, backup, log, deletion);
    } finally {
      if (!log.isPending()) {
        for (const file of stages) { try { clean(file); } catch { /* a locked stage is safe to retain */ } }
      }
    }
  }
  function manage(kind, item, target, action) {
    const ref = resolveItem(kind, item);
    transaction(stages => [deploymentPlan(stages, ref, target, action)]);
  }
  function managed(ref) {
    return targets.filter(target => {
      const entry = info(ref, target);
      requireValue(!entry.damaged, '无法核对原有安装凭证，请先检查目标目录：' + entry.dest);
      return entry.owned;
    });
  }
  function removeEverywhere(kind, item) {
    const ref = resolveItem(kind, item);
    transaction(stages => managed(ref).map(target => deploymentPlan(stages, ref, target, 'remove')));
  }
  function deletePrompt(item, removeFromStore) {
    const ref = resolveItem('prompt', item);
    requireValue(typeof hasPrompt === 'function' && typeof removeFromStore === 'function' && hasPrompt(ref.id), '未找到对应提示词。');
    transaction(stages => managed(ref).map(target => deploymentPlan(stages, ref, target, 'remove')),
      { id: ref.id, remove: removeFromStore });
  }
  function sync(kind, item) {
    const ref = resolveItem(kind, item);
    const warnings = [];
    for (const target of targets) {
      try {
        if (info(ref, target).owned) manage(kind, item, target, 'install');
      } catch (error) { warnings.push((target === 'codex' ? 'Codex' : 'DeepSeek Harness') + '：' + error.message); }
    }
    return warnings;
  }
  function localPlan(id, stage) {
    const to = entryFor(id);
    const old = stat(to) ? to : null;
    const oldHash = old ? tree(old, { metadata: true }).digest : null;
    return { old, oldHash, to, stage, check() {
      const hash = stat(to) ? tree(to, { metadata: true }).digest : null;
      requireValue(hash === oldHash, '库内技能已改变，请刷新。');
    } };
  }
  function libraryStage(stages, folder, origin, renamed) {
    plainParents(library, true);
    const stage = uniquePath(library, 'import');
    stages.push(stage);
    fs.mkdirSync(stage);
    const copy = path.join(stage, 'package');
    const original = tree(folder, { copy });
    requireValue(tree(copy).digest === original.digest, '复制过程中技能包已改变，请重试。');
    fs.writeFileSync(path.join(stage, 'origin.json'), JSON.stringify({ name: origin, renamed }), { flag: 'wx' });
    return { stage, source: copy };
  }
  function importWorkflow(input) {
    requireValue(typeof input === 'string' && path.isAbsolute(input), '请选择 .md 技能或技能文件夹。');
    if (path.extname(input).toLowerCase() !== '.md' || !stat(input)?.isFile()) return importWorkflowFolders(input);
    requireValue(plainParents(path.dirname(input)) && stat(input).size <= 4 * 1024 * 1024, '请选择 4 MB 以内的 .md 技能文件。');
    const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'PromptDesk-skill-'));
    try {
      fs.copyFileSync(input, path.join(temp, 'SKILL.md'));
      return importWorkflowFolders(temp, true);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  function importWorkflowFolders(folder, standalone = false) {
    requireValue(typeof folder === 'string' && path.isAbsolute(folder) && plainParents(folder), '请选择技能文件夹。');
    assertDisjoint(dataDir, folder);
    let sources = [folder];
    if (!stat(path.join(folder, 'SKILL.md'))) {
      sources = fs.readdirSync(folder).sort().map(child => path.join(folder, child))
        .filter(child => stat(child)?.isDirectory() && stat(path.join(child, 'SKILL.md')));
    }
    requireValue(sources.length, '所选目录及其直接子目录内没有 SKILL.md。');
    const catalog = listWorkflows();
    const ids = [], seen = new Set();
    transaction(stages => {
      const plans = [];
      for (const source of sources) {
        tree(source, { listOnly: true }); // Inspect metadata only after every linked path has been ruled out.
        const raw = inspectPackage(source);
        requireValue(!seen.has(raw.name), '多个技能具有同一调用名：' + raw.name);
        seen.add(raw.name);
        const prior = catalog.find(entry => entry.origin === raw.name);
        requireValue(!standalone || !prior?.files.some(file => !['SKILL.md', 'agents/openai.yaml'].includes(file)),
          '库内同名技能包含其他文件，请导入完整文件夹来更新。');
        requireValue(prior || !catalog.some(entry => entry.name === raw.name), '此调用名已分配给库内另一项技能。');
        const id = prior?.id || randomUUID();
        const staged = libraryStage(stages, source, raw.name, prior?.renamed || false);
        const copied = inspectPackage(staged.source);
        requireValue(copied.name === raw.name, '复制过程中技能名发生变化。');
        if (prior?.renamed) updateNames(staged.source, copied, prior.title, prior.name);
        if (prior) {
          const ref = resolveItem('workflow', prior);
          const next = { ...ref, source: staged.source };
          for (const target of managed(ref)) plans.push(deploymentPlan(stages, ref, target, 'install', next));
        }
        plans.push(localPlan(id, staged.stage));
        ids.push(id);
      }
      return plans;
    });
    return ids.map(id => catalogItem(id));
  }
  function renameWorkflow(id, { title, name }) {
    const prior = catalogItem(id);
    requireValue(typeof title === 'string' && title.trim().length && !/[\x00-\x1f\x7f\u2028\u2029]/.test(title), '请输入单行显示名。');
    title = title.trim();
    safeSlug(name);
    if (prior.title === title && prior.name === name) return prior;
    requireValue(!listWorkflows().some(p => p.id !== prior.id && (p.name === name || p.origin === name)), '调用名已被其他工作流使用。');
    const ref = resolveItem('workflow', prior);
    transaction(stages => {
      const staged = libraryStage(stages, ref.source, prior.origin, true);
      updateNames(staged.source, prior, title, name);
      const next = { ...ref, slug: name, source: staged.source };
      const plans = managed(ref).map(target => deploymentPlan(stages, ref, target, 'install', next));
      plans.push(localPlan(id, staged.stage));
      return plans;
    });
    return catalogItem(id);
  }
  function deleteWorkflow(id) {
    const ref = resolveItem('workflow', { id });
    transaction(stages => [...managed(ref).map(target => deploymentPlan(stages, ref, target, 'remove')), localPlan(id, null)]);
  }
  return { listWorkflows, importWorkflow, renameWorkflow, status, install: (k, i, t) => manage(k, i, t, 'install'),
    remove: (k, i, t) => manage(k, i, t, 'removeConfirmed'), sync, removeEverywhere, deletePrompt, deleteWorkflow };
}

module.exports = { createSkillService };
