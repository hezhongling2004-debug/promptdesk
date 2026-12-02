'use strict';

const $ = id => document.getElementById(id);
const tools = { codex: 'Codex', harness: 'DeepSeek Harness' };
const labels = {
  missing: '未导入', installed: '已导入', outdated: '需要更新',
  changed: '工具中的文件已被修改', conflict: '已有同名文件', unavailable: '无法读取状态'
};
const collection = { all: '全部提示词', favorites: '我的收藏', workflows: '工作流技能' };
let data = { prompts: [], workflows: [], categories: [], counts: {} };
let view = 'all';
let category = '';
let selected = null;
let revision = 0;
let taskInProgress = false;
let showCounts = false;
let sheetVersion = 0;
let toastTimer;
const statusCache = new Map();
const setText = (node, text) => { node.textContent = text; return node; };

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function logo(size) {
  const img = el('img');
  img.src = '../../Assets/AppIcon.png';
  img.alt = '';
  img.width = img.height = size;
  return img;
}

function notify(message, failed = false) {
  if (!message) return;
  const inside = $('sheet').open;
  const node = $(inside ? 'sheet-status' : 'notice');
  node.hidden = false;
  node.classList.toggle('error', failed);
  node.setAttribute('role', failed ? 'alert' : 'status');
  setText(node, message);
  if (!inside) {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, failed ? 12000 : 4500);
  }
}

function errorText(error) {
  return (error?.message || String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function isCanceled(result) {
  return result === false || result?.canceled === true || result?.cancelled === true;
}

async function run(operation, options = {}) {
  if (taskInProgress) return;
  taskInProgress = true;
  document.body.setAttribute('aria-busy', 'true');
  try {
    const result = await operation();
    if (isCanceled(result)) return;
    if (options.beforeReload) options.beforeReload(result);
    if (options.reload !== false) await reload();
    if (options.after) await options.after(result);
    const warnings = result?.warnings?.filter(Boolean) || [];
    if (warnings.length) notify(warnings.join('\n'), true);
    else if (options.success) notify(options.success);
  } catch (error) {
    notify(errorText(error), true);
  } finally {
    taskInProgress = false;
    document.body.removeAttribute('aria-busy');
  }
}

function getKind() { return view === 'workflows' ? 'workflow' : 'prompt'; }
function getItems() { return view === 'workflows' ? data.workflows : data.prompts; }
function currentItem() { return getItems().find(item => item.id === selected); }
function count(id) { return Number(data.counts?.[id]) || 0; }
function updateCountVisibility() { showCounts = data.usageAvailable || Object.values(data.counts || {}).some(value => value > 0); }
function compareUsage(a, b) { return count(b.id) - count(a.id) || (data.lastUsed?.[b.id] || 0) - (data.lastUsed?.[a.id] || 0); }

function getStatus(kind, id) {
  const key = kind + ':' + id;
  if (!statusCache.has(key)) {
    statusCache.set(key, desk.status(kind, id).catch(() => ({ codex: 'unavailable', harness: 'unavailable' })));
  }
  return statusCache.get(key);
}

function summary(status) {
  const deployed = Object.entries(tools).filter(([id]) => ['installed', 'outdated', 'changed'].includes(status[id])).map(([,name]) => name);
  if (deployed.length) return '已导入 ' + deployed.join('、');
  if (Object.values(status).includes('conflict')) return '存在同名技能';
  if (Object.values(status).includes('unavailable')) return '无法读取导入状态';
  return '尚未导入';
}

function manageLabel(status) {
  if (Object.values(status).includes('outdated')) return '更新技能';
  if (Object.values(status).some(value => value !== 'missing')) return '管理导入';
  return '导入到工具';
}

async function reload() {
  const generation = ++revision;
  const fresh = await desk.state();
  if (generation !== revision) return;
  data = fresh;
  updateCountVisibility();
  statusCache.clear();
  if (view === 'category' && !data.categories.includes(category)) view = 'all';
  if (selected && (!currentItem() || (view === 'favorites' && !currentItem().favorite))) {
    selected = null;
    document.body.classList.remove('reading');
  }
  renderNav();
  renderList();
  renderDetail();
  $('storage-warning').hidden = !data.storageWarning;
  setText($('storage-warning'), data.storageWarning || '');
  $('new-prompt').disabled = !!data.readOnly;
  $('bulk-import').disabled = !!data.readOnly;
}

function openView(next, name = '') {
  view = next;
  category = name;
  selected = null;
  $('query').value = '';
  $('list').scrollTop = 0;
  toggleSidebar(false);
  document.body.classList.remove('reading');
  renderNav();
  renderList();
  renderDetail();
}

function toggleSidebar(open) {
  $('sidebar').classList.toggle('open', open);
  $('nav-toggle').setAttribute('aria-expanded', String(open));
}

function navButton(name, icon, active, onClick) {
  const row = button(null, onClick, 'nav-item');
  const symbol = el('span', icon, 'nav-symbol');
  symbol.setAttribute('aria-hidden', 'true');
  if (!icon) symbol.append(el('span', null, 'folder-shape'));
  row.append(symbol, el('span', name, 'nav-name'));
  row.setAttribute('aria-current', String(active));
  row.title = name;
  return row;
}

function renderNav() {
  const icons = { all: '▤', favorites: '☆', workflows: '▦' };
  $('views').replaceChildren(...Object.entries(collection).map(([id, name]) =>
    navButton(name, icons[id], view === id, () => openView(id))));
  $('categories').replaceChildren(...data.categories.map(name => {
    const row = navButton(name, null, view === 'category' && category === name, () => {
      if (!dragConsumed) openView('category', name);
    });
    row.dataset.category = name;
    row.title = name + ' · 长按拖动，或用 Alt + ↑ / ↓ 排序';
    row.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
    return row;
  }));
}

function filteredItems() {
  const needle = $('query').value.trim().toLocaleLowerCase();
  const result = getItems().filter(item => {
    if (view === 'favorites' && !item.favorite) return false;
    if (view === 'category' && item.category !== category) return false;
    const fields = getKind() === 'prompt' ? [item.title, item.category, item.body, item.tool] : [item.title, item.name, item.description];
    return !needle || fields.some(value => String(value || '').toLocaleLowerCase().includes(needle));
  });
  if (view === 'all' && showCounts) result.sort(compareUsage);
  return result;
}

const visibleRows = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const row = entry.target;
    visibleRows.unobserve(row);
    const generation = revision;
    getStatus(row.dataset.kind, row.dataset.id).then(status => {
      if (row.isConnected && generation === revision) setText(row.querySelector('.entry-meta'), summary(status));
    });
  }
}, { root: $('list'), rootMargin: '100px 0px' });

function choose(id) {
  selected = id;
  document.body.classList.add('reading');
  for (const row of $('list').children) {
    if (row.dataset.id) row.setAttribute('aria-current', String(row.dataset.id === id));
  }
  renderDetail();
}

function renderList() {
  const isWorkflow = view === 'workflows';
  setText($('list-title'), collection[view] || category);
  setText($('list-sort'), isWorkflow ? '本地技能文件夹' : view === 'all' && showCounts ? '按已记录调用次数排序' : '提示词列表');
  $('usage').hidden = isWorkflow;
  $('import-workflow').hidden = !isWorkflow;
  $('import-skill-file').hidden = !isWorkflow;
  $('query').placeholder = isWorkflow ? '搜索名称、调用名或说明' : '搜索标题、正文或工具';
  $('query').setAttribute('aria-label', $('query').placeholder);
  const items = filteredItems();
  setText($('list-count'), items.length + (isWorkflow ? ' 个' : ' 条'));
  const previousFocus = document.activeElement?.closest('#list .entry')?.dataset.id;
  visibleRows.disconnect();
  const rows = items.map(item => {
    const row = button(null, () => choose(item.id), 'entry');
    row.dataset.id = item.id;
    row.dataset.kind = getKind();
    row.setAttribute('aria-current', String(item.id === selected));
    const title = el('span', item.title || item.name, 'entry-title');
    if (!isWorkflow && item.favorite) {
      const star = el('span', '★', 'star');
      star.setAttribute('aria-label', '已收藏');
      title.append(star);
    }
    row.append(title, el('span', '读取导入状态…', 'entry-meta'));
    if (!isWorkflow && showCounts) row.append(el('span', '已记录调用 ' + count(item.id) + ' 次', 'entry-meta'));
    row.append(el('span', (isWorkflow ? item.description : item.body).slice(0, 180).replace(/\s+/g,' '), 'excerpt'));
    return row;
  });
  $('list').replaceChildren(...rows);
  if (!items.length) $('list').append(el('p', isWorkflow ? '没有找到工作流技能。可以导入含 SKILL.md 的文件夹。' : '没有找到提示词。换个关键词，或新建一条。', 'empty-list'));
  for (const row of rows) visibleRows.observe(row);
  rows.find(row => row.dataset.id === previousFocus)?.focus({ preventScroll: true });
}

function appendInline(container, value) {
  // Only application-created elements reach the DOM. URLs, images and raw HTML remain text.
  const tokens = /(\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_|~~([^~\n]+)~~)/g;
  let end = 0;
  for (const match of value.matchAll(tokens)) {
    const [, , code, bold, boldAlt, italic, italicAlt, strike] = match;
    container.append(value.slice(end, match.index), el(code !== undefined ? 'code' : bold !== undefined || boldAlt !== undefined ? 'strong' : strike !== undefined ? 'del' : 'em', code ?? bold ?? boldAlt ?? italic ?? italicAlt ?? strike));
    end = match.index + match[0].length;
  }
  container.append(value.slice(end));
}

function markdown(source) {
  const out = el('div', null, 'markdown');
  let paragraph = [], lines = [], fence = '', list = null, quote = null;
  function flush() {
    if (!paragraph.length) return;
    const p = el('p');
    appendInline(p, paragraph.join('\n'));
    out.append(p);
    paragraph = [];
  }
  function emitCode() { const pre = el('pre'); pre.append(el('code', lines.join('\n'))); out.append(pre); lines = []; }
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const marker = /^\s*(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) { emitCode(); fence = ''; }
      else lines.push(line);
      continue;
    }
    if (marker) { flush(); list = quote = null; fence = marker[1]; continue; }
    if (!line.trim()) { flush(); list = quote = null; continue; }
    const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line);
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (heading) {
      flush(); list = quote = null;
      const title = el('h' + heading[1].length);
      appendInline(title, heading[2]); out.append(title);
    } else if (bullet) {
      flush(); quote = null;
      const ordered = /^\s*(\d+)/.exec(line);
      const tag = ordered ? 'ol' : 'ul';
      if (!list || list.localName !== tag) {
        list = el(tag); if (ordered) list.start = Number(ordered[1]); out.append(list);
      }
      const li = el('li'); appendInline(li, bullet[1]); list.append(li);
    } else if (/^>\s?/.test(line)) {
      flush(); list = null;
      if (!quote) { quote = el('blockquote'); out.append(quote); } else quote.append('\n');
      appendInline(quote, line.replace(/^>\s?/, ''));
    } else {
      list = quote = null; paragraph.push(line);
    }
  }
  if (fence) emitCode();
  flush();
  return out;
}

function renderDetail() {
  const detail = $('detail');
  const item = currentItem();
  const kind = getKind();
  detail.replaceChildren();
  if (!item) {
    const welcome = el('div', null, 'welcome');
    welcome.append(logo(54));
    if (kind === 'workflow') {
      welcome.append(el('h2', '工作流技能'), el('p', '选择 .md 技能文件、技能文件夹，或包含多个技能的上一级目录。'), button('导入 .md 技能', () => $('skill-file').click()), button('导入技能文件夹', importWorkflows));
    } else {
      const create = button('写一条提示词', () => editPrompt());
      create.disabled = !!data.readOnly;
      welcome.append(el('h2', '你的提示词，随手可用'), el('p', '从左侧选择提示词，可一键导入到常用 AI 工具。'), el('p', '支持分类整理、收藏和导入，让好用的提示词持续积累。'), create);
    }
    detail.append(welcome);
    return;
  }
  const head = el('header', null, 'detail-head');
  head.append(button('‹ 返回列表', () => { document.body.classList.remove('reading'); }, 'back-list'));
  const heading = el('div', null, 'detail-heading');
  heading.append(el('h2', item.title || item.name));
  if (kind === 'prompt') {
    const favorite = button(item.favorite ? '★' : '☆', () => run(() => desk.favorite(item.id)), 'icon-button' + (item.favorite ? ' star' : ''));
    favorite.title = favorite.ariaLabel = item.favorite ? '取消收藏' : '收藏提示词';
    favorite.setAttribute('aria-pressed', String(item.favorite));
    heading.append(favorite);
  }
  const meta = el('div', null, 'detail-sub');
  const stateButton = button('读取导入状态…', () => openTargets(kind, item), 'link-button');
  meta.append(stateButton);
  if (kind === 'prompt') {
    const usage = button('已记录调用 ' + count(item.id) + ' 次', showUsage, 'link-button usage-detail');
    usage.hidden = !showCounts;
    meta.append(usage);
  }
  head.append(heading, meta);
  const reader = el('article', null, 'reader');
  if (kind === 'prompt') reader.append(markdown(item.body));
  else {
    reader.append(el('p', item.description, 'package-description'), el('h3', '包内文件'));
    const files = el('ul', null, 'files');
    files.append(...item.files.map(name => el('li', name)));
    reader.append(files);
  }
  const bar = el('footer', null, 'toolbar');
  const manage = button('管理导入', () => openTargets(kind, item), kind === 'workflow' ? 'primary' : undefined);
  if (kind === 'prompt') {
    bar.append(button('编辑', () => editPrompt(item)), button('创建副本', () => duplicate(item)), button('删除', () => deleteItem(kind, item)), manage, button('复制提示词', () => copyText(item.body), 'primary'));
  } else {
    bar.append(button('重命名', () => editWorkflow(item)), button('删除', () => deleteItem(kind, item)), manage);
  }
  detail.append(head, reader, bar);
  getStatus(kind, item.id).then(status => {
    if (stateButton.isConnected) { setText(stateButton, summary(status)); setText(manage, manageLabel(status)); }
  });
}

function openSheet(title) {
  ++sheetVersion;
  setText($('sheet-title'), title);
  $('sheet-status').hidden = true;
  const body = $('sheet-body');
  body.replaceChildren();
  if (!$('sheet').open) $('sheet').showModal();
  return body;
}

function closeSheet() {
  ++sheetVersion;
  if ($('sheet').open) $('sheet').close();
}

function confirmAction(title, message, accept, destructive = true) {
  const dialog = $('confirm');
  if (dialog.open) return Promise.resolve(false);
  setText($('confirm-title'), title);
  setText($('confirm-message'), message);
  setText($('confirm-accept'), accept).classList.toggle('danger', destructive);
  dialog.returnValue = '';
  dialog.showModal();
  $('confirm-cancel').focus();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
}

function field(name, value, multiline = false) {
  const label = el('label', null, 'field');
  const input = el(multiline ? 'textarea' : 'input');
  input.value = value || '';
  label.append(el('span', name), input);
  return { label, input };
}

function formActions(saveText) {
  const actions = el('div', null, 'dialog-actions');
  const submit = el('button', saveText, 'primary');
  submit.type = 'submit';
  actions.append(button('取消', closeSheet), submit);
  return actions;
}

function selectOnSave(id) {
  view = 'all';
  category = '';
  selected = id;
  $('query').value = '';
  document.body.classList.add('reading');
}

function editPrompt(item) {
  if (data.readOnly) { notify(data.storageWarning, true); return; }
  const body = openSheet(item ? '编辑提示词' : '新增提示词');
  const form = el('form');
  const title = field('名称', item?.title);
  const group = field('分类', item?.category || (view === 'category' ? category : ''));
  const content = field('正文', item?.body, true);
  title.input.required = content.input.required = true;
  group.input.placeholder = '未分类';
  const groups = el('datalist');
  groups.id = 'group-options';
  for (const name of data.categories) { const opt = el('option'); opt.value = name; groups.append(opt); }
  group.input.setAttribute('list', groups.id);
  content.input.placeholder = '输入提示词，支持 Markdown';
  form.append(title.label, group.label, groups, content.label, formActions('保存'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!title.input.value.trim() || !content.input.value.trim()) { notify('请填写名称和正文。', true); return; }
    const prompt = { id: item?.id || crypto.randomUUID(), title: title.input.value.trim(), tool: item?.tool || '通用', category: group.input.value.trim() || '未分类', body: content.input.value, favorite: !!item?.favorite };
    run(() => desk.savePrompt(prompt), { beforeReload: () => selectOnSave(prompt.id), after: closeSheet, success: '提示词已保存。' });
  });
  body.append(form);
  title.input.focus();
}

function duplicate(item) {
  const copy = { ...item, id: crypto.randomUUID(), title: item.title + '（副本）' };
  run(() => desk.savePrompt(copy), { beforeReload: () => selectOnSave(copy.id), success: '已创建副本。' });
}

function editWorkflow(item) {
  const body = openSheet('重命名工作流技能');
  const form = el('form');
  const title = field('显示名称', item.title);
  const slug = field('调用名', item.name);
  title.input.required = slug.input.required = true;
  slug.input.maxLength = 64;
  slug.input.spellcheck = false;
  slug.input.pattern = '[a-z0-9]+(?:-[a-z0-9]+)*';
  slug.input.title = '使用小写英文字母、数字和单个连字符，最多 64 个字符';
  const preview = el('p', null, 'small');
  function updatePreview() {
    const value = slug.input.value;
    setText(preview, 'Codex  $' + value + (item.userInvocable === false ? '' : '\nDeepSeek Harness  /' + value));
  }
  slug.input.addEventListener('input', updatePreview);
  updatePreview();
  form.append(title.label, slug.label, el('p', '调用名可包含小写英文字母、数字和连字符。保存后会同步更新已安装的技能。', 'small'), preview, formActions('保存名称'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!title.input.value.trim()) { notify('请填写显示名称。', true); return; }
    run(() => desk.renameWorkflow(item.id, { title: title.input.value.trim(), name: slug.input.value }), {
      after: () => {
        closeSheet();
        const updated = data.workflows.find(entry => entry.name === slug.input.value);
        if (updated && view === 'workflows') choose(updated.id);
      }, success: '技能名称已保存。'
    });
  });
  body.append(form);
  title.input.focus(); title.input.select();
}

function copyText(text) {
  return run(() => desk.copy(text), { reload: false, success: '已复制到剪贴板。' });
}

async function deleteItem(kind, item) {
  const title = kind === 'prompt' ? '删除提示词' : '删除工作流技能';
  const confirmed = await confirmAction(title + '“' + (item.title || item.name) + '”？',
    '该条目将从工作台删除。Codex 和 DeepSeek Harness 中由工作台安装的对应技能也会一并移除。', '确认删除');
  if (!confirmed) return;
  run(() => kind === 'prompt' ? desk.deletePrompt(item.id) : desk.deleteWorkflow(item.id), {
    beforeReload: () => { selected = null; document.body.classList.remove('reading'); }, success: '已删除。'
  });
}

async function openTargets(kind, item) {
  const body = openSheet('导入状态');
  const version = sheetVersion;
  body.append(el('strong', item.title || item.name), el('p', '正在检查工具中的技能文件…', 'muted'));
  statusCache.delete(kind + ':' + item.id);
  const status = await getStatus(kind, item.id);
  if (version !== sheetVersion || !$('sheet').open) return;
  body.replaceChildren(el('strong', item.title || item.name));
  for (const [target, title] of Object.entries(tools)) {
    const state = status[target];
    const section = el('section', null, 'target');
    const head = el('div', null, 'target-header');
    const label = el('span', labels[state] || labels.unavailable, 'target-state');
    head.append(el('strong', title), label);
    const actions = el('div', null, 'target-actions');
    const call = el('code', '', 'call');
    actions.append(call);
    if (state === 'installed' || state === 'outdated' || (kind === 'workflow' && state === 'missing')) {
      if (target === 'harness' && item.userInvocable === false) setText(call, '作者已关闭手动调用');
      else {
        const invoke = button('复制调用', () => copyText(call.textContent));
        invoke.disabled = true;
        actions.append(invoke);
        desk.callName(kind, item.id, target).then(value => {
          if (!call.isConnected) return;
          if (value) { setText(call, value); invoke.disabled = state === 'missing'; }
        }).catch(error => { if (call.isConnected) setText(call, errorText(error)); });
      }
    }
    if (state === 'missing' || state === 'outdated') {
      actions.append(button(state === 'outdated' ? '更新' : '导入', () => run(() => desk.install(kind, item.id, target),
        { after: () => openTargets(kind, item), success: '已写入 ' + title + ' 技能目录。' })));
    }
    if (['installed', 'outdated', 'changed'].includes(state)) actions.append(button(state === 'changed' ? '备份并移除' : '移除', async () => {
      const message = state === 'changed'
        ? '此副本有外部修改。移除前会将完整文件夹备份至工作台资料目录的 RemovedSkills 中。'
        : '工作台会保留“' + (item.title || item.name) + '”，以后可以重新导入。';
      if (await confirmAction('从 ' + title + ' 移除技能？', message, '移除技能')) {
        run(() => desk.remove(kind, item.id, target), { after: () => openTargets(kind, item), success: '已从 ' + title + ' 移除。' });
      }
    }));
    if (state === 'conflict') section.append(head, el('p', '请先在工具的技能目录中核对和处理现有文件。', 'small'));
    else section.append(head, actions);
    body.append(section);
  }
  const controls = el('div', null, 'dialog-actions');
  controls.append(button('刷新状态', () => openTargets(kind, item)), button('完成', closeSheet, 'primary'));
  body.append(el('p', '这里显示工作台直接安装的副本。在目标工具中新建对话即可调用。如果 Harness 仍加载旧内容，请检查项目 .agents/skills 中是否有同名技能。', 'small'), controls);
}

function importWorkflows(file) {
  run(() => file instanceof File ? desk.importSkillFile(file) : desk.importWorkflow(), {
    beforeReload: () => { view = 'workflows'; $('query').value = ''; },
    after: result => {
      const id = result?.ids?.[0] || result?.id || result?.items?.[0]?.id;
      if (id && data.workflows.some(item => item.id === id)) choose(id);
      else if (!selected && data.workflows.length === 1) choose(data.workflows[0].id);
      toggleSidebar(false);
    }, success: '工作流技能已导入。'
  });
}

function showBulk() {
  const body = openSheet('批量导入提示词');
  body.append(el('p', '将资料库中的 ' + data.prompts.length + ' 条提示词导入所选工具。工作流技能可以在各自的详情中导入。', 'muted'));
  const actions = el('div', null, 'stack');
  for (const [target, name] of Object.entries({ all: '两个工具', ...tools })) {
    const install = button('导入到 ' + name, () => run(() => desk.bulkInstall(target), { success: '已完成 ' + name + ' 批量导入。' }));
    install.disabled = !data.prompts.length;
    actions.append(install);
  }
  body.append(actions);
}

function showBackup() {
  const body = openSheet('资料与备份');
  const actions = el('div', null, 'stack');
  actions.append(button('导入 Word 为提示词…', () => $('word-file').click()),
    button('导出提示词 JSON 备份…', () => run(() => desk.backup(), { reload: false, success: '提示词备份已导出。' })),
    button('导入提示词 JSON 备份…', () => run(() => desk.restore(), { after: closeSheet, success: '提示词备份已导入。' })));
  body.append(el('p', 'Word 正文会转为 Markdown 并保存为新提示词。JSON 备份可用于在 Windows 和 macOS 之间迁移资料。', 'muted'), actions);
}

function showUsage() {
  const body = openSheet('提示词调用统计');
  body.append(el('p', '扫描本机工具记录，统计可识别的技能调用。', 'muted'));
  if (data.usageUpdated) body.append(el('p', '上次统计 ' + new Date(data.usageUpdated * 1000).toLocaleString('zh-CN'), 'small'));
  for (const [name, value] of Object.entries(data.usageStatus || {})) body.append(el('p', name + '　' + value, 'small'));
  if (showCounts) {
    const list = el('ul', null, 'usage-list');
    for (const item of [...data.prompts].sort(compareUsage)) {
      const row = el('li'); row.append(el('span', item.title), el('strong', count(item.id) + ' 次')); list.append(row);
    }
    body.append(list);
  }
  body.append(button(data.usageUpdated ? '刷新调用统计' : '扫描调用记录', () => run(() => desk.scanUsage(), { after: showUsage, success: '调用统计已刷新。' })));
}

let drag = null;
let dragConsumed = false;
const categories = $('categories');

function resetDrag() {
  if (!drag) return;
  clearTimeout(drag.timer);
  drag.source.classList.remove('dragging');
  drag.target?.classList.remove('drop-target');
  const { source, pointer } = drag;
  drag = null;
  if (source.hasPointerCapture(pointer)) source.releasePointerCapture(pointer);
}

function saveOrder(name, targetName) {
  const order = [...data.categories];
  const from = order.indexOf(name), to = order.indexOf(targetName);
  if (from < 0 || to < 0 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, name);
  run(() => desk.reorderCategories(order), { after: () => {
    [...categories.children].find(row => row.dataset.category === name)?.focus({ preventScroll: true });
  }, success: '分类顺序已保存。' });
}

categories.addEventListener('pointerdown', event => {
  const source = event.target.closest('[data-category]');
  if (!source || event.button !== 0 || taskInProgress) return;
  resetDrag();
  dragConsumed = false;
  drag = { source, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, target: null };
  drag.timer = setTimeout(() => {
    if (!drag || !source.isConnected) return;
    drag.active = dragConsumed = true;
    source.setPointerCapture(drag.pointer);
    source.classList.add('dragging');
  }, 300);
});

document.addEventListener('pointermove', event => {
  if (!drag || drag.pointer !== event.pointerId) return;
  if (!drag.active) {
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 8) resetDrag();
    return;
  }
  event.preventDefault();
  const bounds = categories.getBoundingClientRect();
  if (event.clientY < bounds.top + 18) categories.scrollBy(0, -12);
  if (event.clientY > bounds.bottom - 18) categories.scrollBy(0, 12);
  const point = document.elementFromPoint(event.clientX, event.clientY);
  const target = point?.closest('#categories [data-category]');
  if (target !== drag.target) {
    drag.target?.classList.remove('drop-target');
    drag.target = target;
    if (target && target !== drag.source) target.classList.add('drop-target');
  }
}, { passive: false });

document.addEventListener('pointerup', event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  const { active, source, target } = drag;
  resetDrag();
  if (active && target) saveOrder(source.dataset.category, target.dataset.category);
  if (active) setTimeout(() => { dragConsumed = false; }, 0);
});
document.addEventListener('pointercancel', resetDrag);
window.addEventListener('blur', resetDrag);
categories.addEventListener('keydown', event => {
  if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const row = event.target.closest('[data-category]');
  if (!row) return;
  event.preventDefault();
  const name = row.dataset.category;
  const target = data.categories[data.categories.indexOf(name) + (event.key === 'ArrowUp' ? -1 : 1)];
  if (target) saveOrder(name, target);
});

$('query').addEventListener('input', () => {
  if (selected && !filteredItems().some(item => item.id === selected)) { selected = null; renderDetail(); }
  renderList();
});
$('list').addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const row = event.target.closest('.entry');
  if (!row) return;
  const target = event.key === 'ArrowDown' ? row.nextElementSibling : event.key === 'ArrowUp' ? row.previousElementSibling :
    event.key === 'Home' ? $('list').firstElementChild : $('list').lastElementChild;
  if (target?.classList.contains('entry')) { event.preventDefault(); target.focus(); choose(target.dataset.id); }
});
$('close-sheet').addEventListener('click', closeSheet);
$('sheet').addEventListener('cancel', event => {
  if (taskInProgress) event.preventDefault();
  else ++sheetVersion;
});
$('sheet').addEventListener('close', () => { ++sheetVersion; });
$('confirm-accept').addEventListener('click', () => $('confirm').close('ok'));
$('confirm-cancel').addEventListener('click', () => $('confirm').close('cancel'));
$('new-prompt').addEventListener('click', () => { toggleSidebar(false); editPrompt(); });
$('bulk-import').addEventListener('click', () => { toggleSidebar(false); showBulk(); });
$('backups').addEventListener('click', () => { toggleSidebar(false); showBackup(); });
$('usage').addEventListener('click', showUsage);
$('import-workflow').addEventListener('click', importWorkflows);
$('import-skill-file').addEventListener('click', () => $('skill-file').click());
$('skill-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) importWorkflows(file);
});
$('word-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  run(() => desk.importWord(file), {
    beforeReload: result => selectOnSave(result.id),
    after: closeSheet,
    success: '已导入 Word，并将正文转换为 Markdown。'
  });
});
$('nav-toggle').addEventListener('click', () => toggleSidebar(true));
document.addEventListener('pointerdown', event => {
  if ($('sidebar').classList.contains('open') && !event.target.closest('#sidebar,#nav-toggle')) toggleSidebar(false);
});
document.addEventListener('keydown', event => {
  if (event.isComposing || $('sheet').open || $('confirm').open) return;
  if (event.key === 'Escape') toggleSidebar(false);
  if (!event.ctrlKey || event.altKey || event.metaKey) return;
  const key = event.key.toLowerCase();
  if (key === 'k') { event.preventDefault(); document.body.classList.remove('reading'); $('query').focus(); $('query').select(); }
  else if (key === 'n') { event.preventDefault(); editPrompt(); }
  else if (key === 'e' && currentItem() && getKind() === 'prompt') { event.preventDefault(); editPrompt(currentItem()); }
  else if (key === 'c' && event.shiftKey && currentItem() && getKind() === 'prompt') { event.preventDefault(); copyText(currentItem().body); }
});

async function updateCounts() {
  const generation = revision;
  try {
    const snapshot = await desk.state();
    if (generation !== revision) return;
    for (const name of ['counts', 'usageAvailable', 'usageStatus', 'usageUpdated', 'lastUsed']) data[name] = snapshot[name];
    updateCountVisibility();
    if (view === 'workflows' || drag || $('confirm').open) return;
    renderList();
    if ($('sheet').open) {
      if ($('sheet-title').textContent === '提示词调用统计' && !taskInProgress) showUsage();
    } else {
      // Avoid replacing a paragraph while the user is selecting or reading it.
      const current = currentItem();
      const link = $('detail').querySelector('.usage-detail');
      if (current && link) { link.hidden = !showCounts; setText(link, '已记录调用 ' + count(current.id) + ' 次'); }
    }
  } catch (error) { notify(errorText(error), true); }
}

if (window.desk) {
  desk.onUsageUpdated?.(updateCounts);
  reload().catch(error => notify(errorText(error), true));
} else notify('无法连接到工作台。请从 PromptDesk 应用程序打开。', true);
