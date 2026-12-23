/* The only door between the page and the desktop program: each thing the page may ask for by name, and nothing else. */
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const ask = async (what, ...a) => {
  const r = await ipcRenderer.invoke('millrace', what, ...a);
  if (!r.ok) throw Error(r.error);
  return r.result;
};
const about = JSON.parse((process.argv.find(a => a.startsWith('--millrace=')) || '--millrace={}').slice(11));
let hear = null;
const early = [];
ipcRenderer.on('millrace', (e, what, x) => (hear ? hear(what, x) : early.push([what, x])));
// a message port cannot cross into the page by function call, only by a message of its own
ipcRenderer.on('engine-port', e => window.postMessage('millrace-engine-port', location.origin === 'null' ? '*' : location.origin, e.ports));

contextBridge.exposeInMainWorld('millraceHost', {
  about,
  on: fn => {
    hear = fn;
    for (const m of early.splice(0)) fn(...m);
  },
  engine: { start: o => ask('engine.start', o), stop: () => ask('engine.stop') },
  file: {
    ask: kind => ask('file.ask', kind),
    open: n => ask('file.open', n),
    // the path comes from the drop itself; a file made up by a script has none
    dropped: f => {
      const p = webUtils.getPathForFile(f);
      return p ? ask('file.dropped', p) : null;
    },
    taken: n => ask('file.taken', n),
    save: o => ask('file.save', o),
    write: (name, label) => ask('file.write', name, label),
    part: (n, bytes) => ask('file.part', n, bytes),
    end: (n, good) => ask('file.end', n, good),
    export: o => ask('file.export', o),
    show: n => ask('file.show', n),
    reads: list => ask('file.reads', list),
  },
  recent: { list: () => ask('recent.list'), clear: () => ask('recent.clear') },
  auto: {
    keep: o => ask('auto.keep', o),
    left: () => ask('auto.left'),
    take: id => ask('auto.take', id),
    drop: id => ask('auto.drop', id),
    clear: () => ask('auto.clear'),
  },
  leave: () => ask('leave'),
  settings: { get: () => ask('settings.get'), set: o => ask('settings.set', o) },
  ready: () => ask('ready'),
  state: s => ask('state', s),
  saved: ok => ask('saved', ok),
  close: () => ask('close'),
  menu: m => ask('menu', m),
  view: what => ask('view', what),
  licenses: () => ask('licenses'),
  logs: () => ask('logs'),
});
