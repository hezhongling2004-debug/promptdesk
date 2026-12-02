'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');

// Swift's Codable backup is an array of these six fields. Keep the UUID when
// switching computers so an imported prompt still owns the same skill name.
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const tools = ['Codex', 'DeepSeek Harness'];
const connected = '已接入本地技能加载记录';
const examples = [
  ['资料整理成文档', '文档整理', '通用', '请根据我提供的文件整理资料。\n\n要求：\n1. 先核对资料是否完整，按人物或主题逐项整理。\n2. 保留原文中的关键事实、数字和姓名，不补编缺失信息。\n3. 用标题和段落呈现，图片放在对应内容下方。\n4. 完成后核对条目数量、图片与文字的对应关系。\n\n待处理资料：\n【在这里补充文件或任务】'],
  ['修改前先确认范围', '开发协作', 'Codex', '请先阅读相关代码和项目说明，明确本次修改范围，然后完成实现。\n\n只修改实现本次需求所必需的内容。发现不相关的问题请单独说明。完成后运行与变更有关的检查，并告诉我实际改了什么、如何验证、还有哪些限制。\n\n我的需求：\n【填写需求】'],
  ['调研与来源核实', '研究分析', 'DeepSeek Harness', '请调研下面的主题，优先使用官方文档和原始资料。\n\n将已证实的事实、推断和仍不确定的问题区分清楚。注明信息日期，给出可直接打开的来源链接。最后列出可执行的建议。\n\n主题：\n【填写主题】'],
  ['润色中文表达', '文字写作', '豆包工作', '请润色下面的文字，保持原意和事实不变。使用自然、清楚的中文，删去空话和重复表达，不要添加没有依据的信息。\n\n面向读者：【填写读者】\n使用场景：【填写场景】\n原文：\n【粘贴原文】'],
];

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJSON(file, value) {
  const tmp = path.join(path.dirname(file), '.promptdesk-' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function prompt(row) {
  if (!row || typeof row.id !== 'string' || !uuid.test(row.id)) throw new Error('提示词的 UUID 无效。');
  for (const field of ['title', 'body', 'category', 'tool']) {
    if (typeof row[field] !== 'string') throw new Error('提示词缺少有效的文本字段 ' + field + '。');
  }
  if (!row.title.trim() || !row.body.trim()) throw new Error('请填写标题和提示词正文。');
  if (typeof row.favorite !== 'boolean') throw new Error('提示词的收藏标记无效。');
  return { id: row.id.toLowerCase(), title: row.title, category: row.category.trim() || '未分类',
    tool: row.tool, body: row.body, favorite: row.favorite };
}

function readPrompts(file) {
  const rows = readJSON(file);
  if (!Array.isArray(rows)) throw new Error('提示词备份应为 JSON 数组。');
  return rows.map(prompt);
}

function pythonCommands(env) {
  if (process.platform !== 'win32') return [['python3', []]];
  const dirs = (env.Path || env.PATH || '').split(path.delimiter).filter(Boolean);
  const commands = [];
  for (const [file, args] of [['py.exe', ['-3']], ['python.exe', []], ['python3.exe', []]]) {
    for (const dir of dirs) {
      // Avoid starting the Store's python.exe placeholder when Python is absent.
      if (file !== 'py.exe' && /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(dir)) continue;
      const exe = path.join(dir, file);
      if (path.isAbsolute(exe) && fs.existsSync(exe)) commands.push([exe, args]);
    }
  }
  return commands;
}

function runScanner(command, script, request, env) {
  return new Promise((resolve, reject) => {
    const [exe, args] = command;
    const child = execFile(exe, [...args, '-B', script], {
      env: { ...env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) return reject(error);
      try {
        const result = JSON.parse(stdout);
        if (!result.status || !result.counts || !result.last) throw new Error('调用记录格式异常。');
        resolve(result);
      } catch (e) { reject(e); }
    });
    // An unavailable interpreter may exit before reading stdin.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request), 'utf8');
  });
}

function createStore(dataDir, options = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const promptsFile = path.join(dataDir, 'prompts.json');
  const orderFile = path.join(dataDir, 'category-order.json');
  const snapshotFile = path.join(dataDir, 'usage-snapshot.json');
  if (!fs.existsSync(promptsFile)) {
    writeJSON(promptsFile, examples.map(([title, category, tool, body], i) =>
      ({ id: randomUUID(), title, category, tool, body, favorite: i === 0 })));
  }

  function getPrompts() {
    try {
      const rows = readPrompts(promptsFile);
      if (new Set(rows.map(p => p.id)).size !== rows.length) throw new Error('重复的提示词 UUID。');
      return rows;
    } catch (e) { throw new Error('资料读取失败，原文件已保留。' + e.message); }
  }

  function getCategories(rows) {
    const used = new Set(rows.map(p => p.category));
    const saved = fs.existsSync(orderFile) ? readJSON(orderFile) : [];
    if (!Array.isArray(saved) || saved.some(v => typeof v !== 'string')) throw new Error('分类顺序文件格式异常。');
    const existing = [...new Set(saved)].filter(c => used.delete(c));
    return existing.concat([...used].sort((a, b) => a.localeCompare(b, 'zh-Hans')));
  }

  let snapshot = { counts: {}, last: {}, status: {}, updated: 0 };
  try {
    const saved = readJSON(snapshotFile);
    if (saved && saved.counts && saved.last && Number.isFinite(saved.updated)) snapshot = saved;
  } catch { /* SQLite holds the durable events; this optional cache is rebuilt at refresh. */ }
  let status = Object.fromEntries(tools.map(t => [t, '等待读取本地记录']));
  let pending;
  function usage(rows) {
    return {
      counts: Object.fromEntries(rows.map(({ id }) => [id, tools.reduce((total, t) =>
        total + (Number(snapshot.counts[id]?.[t]) || 0), 0)])),
      lastUsed: Object.fromEntries(rows.map(({ id }) => [id, Number(snapshot.last[id]) || 0])),
      usageAvailable: tools.some(t => status[t] === connected),
      usageStatus: { ...status }, usageUpdated: snapshot.updated,
    };
  }

  function state() {
    let rows = [], categories = [], storageWarning = '', readOnly = false;
    try { rows = getPrompts(); } catch (e) { storageWarning = e.message; readOnly = true; }
    try { categories = getCategories(rows); } catch {
      categories = [...new Set(rows.map(p => p.category))].sort((a, b) => a.localeCompare(b, 'zh-Hans'));
      storageWarning += ' 分类顺序读取失败，原文件已保留。';
    }
    return { prompts: rows, categories, ...usage(rows), storageWarning: storageWarning.trim(), readOnly };
  }

  function savePrompt(fields) {
    if (!fields || typeof fields !== 'object') throw new Error('提示词格式无效。');
    const rows = getPrompts();
    const id = fields.id ?? randomUUID();
    const index = rows.findIndex(p => p.id === String(id).toLowerCase());
    const current = index < 0 ? { category: '未分类', tool: '通用', favorite: false } : rows[index];
    const result = prompt({ ...current, ...fields, id });
    if (index < 0) rows.unshift(result);
    else rows[index] = result;
    writeJSON(promptsFile, rows);
    return result;
  }

  function findPrompt(rows, id) {
    const index = rows.findIndex(p => p.id === String(id).toLowerCase());
    if (index === -1) throw new Error('找不到这条提示词。');
    return index;
  }

  function deletePrompt(id) {
    const rows = getPrompts();
    rows.splice(findPrompt(rows, id), 1);
    writeJSON(promptsFile, rows);
  }
  function favorite(id) {
    const rows = getPrompts();
    const row = rows[findPrompt(rows, id)];
    row.favorite = !row.favorite;
    writeJSON(promptsFile, rows);
    return row;
  }
  function reorderCategories(order) {
    const categories = getCategories(getPrompts());
    if (!Array.isArray(order) || order.length !== categories.length || new Set(order).size !== order.length ||
        order.some(c => !categories.includes(c))) throw new Error('分类已变更，请刷新后重试。');
    writeJSON(orderFile, order);
  }
  function backup(file) {
    const rows = getPrompts();
    if ([orderFile, snapshotFile, path.join(dataDir, 'usage.sqlite')].some(internal => path.relative(internal, file) === '')) {
      throw new Error('请选择单独的 JSON 备份文件。');
    }
    writeJSON(file, rows);
    return { count: rows.length };
  }
  function restore(file) {
    const incoming = readPrompts(file);
    const rows = getPrompts();
    const ids = new Set(rows.map(p => p.id));
    const signature = p => JSON.stringify([p.title, p.body]);
    const seen = new Set(rows.map(signature));
    let added = 0;
    for (const row of incoming) {
      const match = signature(row);
      if (ids.has(row.id) || seen.has(match)) continue;
      rows.push(row);
      ids.add(row.id);
      seen.add(match);
      added++;
    }
    if (added) writeJSON(promptsFile, rows);
    return { added, skipped: incoming.length - added };
  }

  async function refresh() {
    const env = options.env ?? process.env;
    const rows = getPrompts();
    const request = { store: path.join(dataDir, 'usage.sqlite'), home: options.home || os.homedir(),
      prompts: rows.map(({ id, title }) => ({ id, title })) };
    const script = options.usageScript || path.join(__dirname, 'usage-scan-win.py');
    let warning = '未找到 Python 3，调用统计暂不可用。';
    for (const command of pythonCommands(env)) {
      try {
        const result = await runScanner(command, script, request, env);
        writeJSON(snapshotFile, result);
        snapshot = result;
        status = Object.fromEntries(tools.map(t => [t, String(result.status[t] || '未找到本地记录')]));
        return usage(getPrompts());
      } catch (e) {
        if (e.code !== 'ENOENT') warning = '调用记录读取失败，已有累计保留。请检查 Python 3 及本地日志。';
      }
    }
    status = Object.fromEntries(tools.map(t => [t, warning]));
    return usage(getPrompts());
  }
  function scanUsage() {
    if (!pending) pending = refresh().finally(() => { pending = undefined; });
    return pending;
  }
  return { state, savePrompt, deletePrompt, favorite, reorderCategories, backup, restore, scanUsage };
}

module.exports = { createStore };
