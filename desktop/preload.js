/* The little the page may ask of the computer: save a file where the person chooses, receive files opened from outside, and read what the machine is. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('shellApp', {
  save: (name, bytes) => ipcRenderer.invoke('save', { name: String(name), bytes }),
  about: () => ipcRenderer.invoke('about'),
  onOpen: (fn) => ipcRenderer.on('open-file', (e, f) => fn(f.name, new Uint8Array(f.bytes)))
});
