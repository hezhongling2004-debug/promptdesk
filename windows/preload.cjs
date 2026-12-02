'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const api = {};
for (const name of [
  'state', 'savePrompt', 'deletePrompt', 'favorite', 'reorderCategories',
  'copy', 'backup', 'restore', 'importWorkflow', 'renameWorkflow', 'deleteWorkflow',
  'status', 'install', 'remove', 'callName', 'bulkInstall', 'scanUsage'
]) {
  api[name] = (...args) => ipcRenderer.invoke('desk:' + name, ...args);
}
api.onUsageUpdated = callback => {
  const listener = () => callback();
  ipcRenderer.on('desk:usage-updated', listener);
  return () => ipcRenderer.removeListener('desk:usage-updated', listener);
};
for (const name of ['importSkillFile', 'importWord']) {
  api[name] = file => {
    const filename = webUtils.getPathForFile(file);
    if (!filename) throw new Error('请选择磁盘上的文件。');
    return ipcRenderer.invoke('desk:' + name, filename);
  };
}
contextBridge.exposeInMainWorld('desk', api);
