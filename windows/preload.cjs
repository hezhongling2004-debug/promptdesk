'use strict';
const { contextBridge, ipcRenderer } = require('electron');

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
contextBridge.exposeInMainWorld('desk', api);
