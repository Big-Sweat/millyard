/* What the launcher's page may ask for. It never sees paths, and names programs only by id. */
const { contextBridge, ipcRenderer } = require('electron'), ask = (n) => (...a) => ipcRenderer.invoke('launcher:' + n, ...a);
contextBridge.exposeInMainWorld('yard', { ...Object.fromEntries(['state', 'check', 'install', 'cancel', 'updateAll', 'remove', 'open', 'shortcut', 'auto', 'folder', 'page'].map((n) => [n, ask(n)])), onState: (f) => ipcRenderer.on('state', (e, s) => f(s)) });
