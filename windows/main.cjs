'use strict';
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Tray } = require('electron');
const { createStore } = require('./store.cjs');
const { createSkillService } = require('./skills.cjs');
const { wordPrompt } = require('./document-import.cjs');

app.setName('PromptDesk');
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (profile && path.isAbsolute(profile)) app.setPath('userData', profile);
if (process.platform === 'win32') app.setAppUserModelId('PromptDesk.Desktop');
const appIcon = path.join(__dirname, '../Assets/AppIcon.png');
const page = path.join(__dirname, 'ui/index.html');
const pageURL = pathToFileURL(page).href;
let window, tray, store, skills, scan, quitting = false;

function showWindow() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function updateTray() {
  const favorites = store.state().prompts.filter(p => p.favorite).slice(0, 15);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开提示词工作台', click: showWindow },
    ...(favorites.length ? [{ type: 'separator' }, ...favorites.map(p => ({
      label: '复制 · ' + p.title.replaceAll('&', '&&'), click: () => clipboard.writeText(p.body)
    }))] : []),
    { type: 'separator' }, { label: '退出工作台', click: () => app.quit() }
  ]));
}

function itemFor(kind, id) {
  let items;
  if (kind === 'workflow') items = skills.listWorkflows();
  else if (kind === 'prompt') items = store.state().prompts;
  else throw new Error('项目类型无效');
  const item = items.find(row => row.id === id);
  if (!item) throw new Error('项目已移除，请刷新工作台。');
  return item;
}

function checkTarget(target) {
  if (target !== 'codex' && target !== 'harness') throw new Error('请选择 Codex 或 DeepSeek Harness。');
  return target;
}

function skillPath(name, fallback) {
  const value = process.env[name];
  if (!value) return fallback;
  if (!path.isAbsolute(value)) throw new Error(name + ' 需要设置为绝对路径。');
  return path.normalize(value);
}

function scanUsage() {
  if (!scan) {
    scan = Promise.resolve().then(() => store.scanUsage()).then(result => {
      if (window && !window.isDestroyed()) window.webContents.send('desk:usage-updated');
      return result;
    }).finally(() => { scan = null; });
  }
  return scan;
}

function registerActions() {
  const json = [{ name: '提示词 JSON', extensions: ['json'] }];
  const actions = {
    state: () => ({ ...store.state(), workflows: skills.listWorkflows() }),
    savePrompt(fields) {
      const saved = store.savePrompt(fields);
      updateTray();
      return { id: saved.id, warnings: skills.sync('prompt', saved) };
    },
    deletePrompt(id) {
      skills.deletePrompt(itemFor('prompt', id), () => store.deletePrompt(id));
      updateTray();
    },
    favorite(id) { store.favorite(id); updateTray(); },
    reorderCategories: order => store.reorderCategories(order),
    copy(text) {
      if (typeof text !== 'string') throw new Error('复制内容无效');
      clipboard.writeText(text);
    },
    async backup() {
      const choice = await dialog.showSaveDialog(window, {
        title: '导出提示词', defaultPath: 'PromptDesk-prompts.json', filters: json
      });
      if (choice.canceled) return { canceled: true };
      return store.backup(choice.filePath);
    },
    async restore() {
      const choice = await dialog.showOpenDialog(window, {
        title: '导入并合并提示词', properties: ['openFile'], filters: json
      });
      if (choice.canceled) return { canceled: true };
      const merged = store.restore(choice.filePaths[0]);
      updateTray();
      return merged;
    },
    async importWorkflow() {
      const choice = await dialog.showOpenDialog(window, {
        title: '选择工作流技能文件夹或其父目录', properties: ['openDirectory']
      });
      if (choice.canceled) return { canceled: true };
      const imported = skills.importWorkflow(choice.filePaths[0]);
      return { ids: imported.map(p => p.id), warnings: [] };
    },
    importSkillFile(file) {
      if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.md') throw new Error('请选择 .md 技能文件。');
      return { ids: skills.importWorkflow(file).map(item => item.id) };
    },
    async importWord(file) {
      const saved = store.savePrompt(await wordPrompt(file));
      updateTray();
      return { id: saved.id };
    },
    renameWorkflow: (id, names) => skills.renameWorkflow(id, names),
    deleteWorkflow: id => skills.deleteWorkflow(id),
    status: (kind, id) => skills.status(kind, itemFor(kind, id)),
    install: (kind, id, target) => skills.install(kind, itemFor(kind, id), checkTarget(target)),
    remove: (kind, id, target) => skills.remove(kind, itemFor(kind, id), checkTarget(target)),
    callName(kind, id, target) {
      checkTarget(target);
      const item = itemFor(kind, id);
      if (kind === 'workflow' && target === 'harness' && item.userInvocable === false) {
        throw new Error('该技能设置了禁止手动调用。');
      }
      const name = kind === 'workflow' ? item.name : 'promptdesk-' + id.toLowerCase();
      return (target === 'codex' ? '$' : '/') + name;
    },
    bulkInstall(target) {
      const targets = target === 'all' ? ['codex', 'harness'] : [checkTarget(target)];
      const warnings = [];
      let completed = 0;
      for (const prompt of store.state().prompts) {
        for (const tool of targets) {
          try { skills.install('prompt', prompt, tool); completed++; }
          catch (error) { warnings.push(prompt.title + ' · ' + tool + '：' + error.message); }
        }
      }
      return { completed, warnings };
    },
    scanUsage
  };
  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle('desk:' + name, (event, ...args) => {
      if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
          event.senderFrame.url !== pageURL) throw new Error('请求来自其他页面');
      return action(...args);
    });
  }
}

async function start() {
  await app.whenReady();
  const dataDir = app.getPath('userData');
  const home = os.homedir();
  store = createStore(dataDir, { usageScript: path.join(__dirname, 'usage-scan-win.py') });
  skills = createSkillService({
    dataDir, codexRoot: skillPath('PROMPTDESK_CODEX_SKILLS', path.join(home, '.agents', 'skills')),
    harnessRoot: path.join(skillPath('DSH_HOME', path.join(home, '.dsh')), 'skills'),
    hasPrompt(id) {
      const state = store.state();
      if (state.readOnly) throw new Error(state.storageWarning);
      return state.prompts.some(p => p.id === id);
    }
  });
  registerActions();
  Menu.setApplicationMenu(null);
  window = new BrowserWindow({
    title: '提示词工作台', width: 1160, height: 800, minWidth: 760, minHeight: 520,
    backgroundColor: '#fafafa', icon: appIcon, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false,
      contextIsolation: true, sandbox: true, webviewTag: false, spellcheck: false }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _perm, reply) => reply(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  tray = new Tray(nativeImage.createFromPath(appIcon).resize({ width: 32, height: 32 }));
  tray.setToolTip('提示词工作台');
  tray.on('click', showWindow);
  updateTray();
  window.on('close', event => {
    if (!quitting) { event.preventDefault(); window.hide(); }
  });
  await window.loadFile(page);
  showWindow();
  const refresh = () => { void scanUsage().catch(error => console.error('调用统计', error.message)); };
  refresh();
  setInterval(refresh, 60_000).unref();
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('before-quit', () => { quitting = true; });
  start().catch(error => {
    dialog.showErrorBox('提示词工作台无法启动', error.message);
    app.exit(1);
  });
} else {
  app.quit();
}
