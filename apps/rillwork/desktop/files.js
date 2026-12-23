/* Files on the disk: dialogs, recent files, the autosave folder. The page never names a path; it gets a number for each file
   that a dialog, a drop, the recent list or the system has led to. */
'use strict';
const { app, dialog, shell } = require('electron'),
  fs = require('fs'),
  path = require('path');
const { json, settings, data, note } = require('./store.js');

const MESH = ['msh', 'cas', 'stl', 'step', 'stp', 'iges', 'igs', 'brep'],
  CASE = /\.(rillwork|millrace|json)$/i,
  known = new Map(); // number -> path
let count = 0,
  current = null, // the case file that Save writes to
  extra = []; // more extensions the page can read, from its add-ons

const number = p => {
  for (const [n, q] of known) if (q === p) return n;
  known.set(++count, p);
  return count;
};
const say = (e, p) => {
  const t = {
    ENOENT: 'is no longer there',
    EACCES: 'may not be read by you',
    EPERM: 'may not be read by you',
    EISDIR: 'is a folder',
    EBUSY: 'is in use by another program',
  }[e.code];
  return Error(t ? `${path.basename(p)} ${t}.` : `${path.basename(p)} was not opened: ${e.message}`);
};
const folder = kind => {
  const d = settings.get('folders', {})[kind];
  return d && fs.existsSync(d) ? d : app.getPath('documents');
};
const remember = (kind, p) => settings.set({ folders: { ...settings.get('folders', {}), [kind]: path.dirname(p) } });

/* ---------- recent files ---------- */
const recent = {
  list: () => json.read(data('recent.json'), []).filter(r => r && typeof r.path === 'string'),
  add(p) {
    json.write(data('recent.json'), [{ path: p, at: Date.now() }, ...recent.list().filter(r => r.path !== p)].slice(0, 12));
    app.addRecentDocument(p);
  },
  show: () =>
    recent
      .list()
      .map(r => ({
        id: number(r.path),
        name: path.basename(r.path),
        folder: path.dirname(r.path).replace(app.getPath('home'), '~'),
        at: r.at,
        there: fs.existsSync(r.path),
      }))
      .slice(0, 10),
  clear() {
    json.write(data('recent.json'), []);
    app.clearRecentDocuments();
  },
};

module.exports = engine => {
  const F = {
    recent,
    get current() {
      return current;
    },
    set current(p) {
      current = p;
    },
    reads: list => (extra = list.filter(x => /^[a-z0-9]{1,8}$/.test(x))),
    // a case goes to the engine, which keeps its large pieces; anything else goes to the page as bytes
    async open(p) {
      p = path.resolve(p);
      const name = path.basename(p);
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) throw Object.assign(Error(), { code: 'EISDIR' });
        const r = { id: number(p), name };
        if (CASE.test(name)) return { ...r, kind: 'case', head: (await engine.ask('open', { file: p })).head };
        if (st.size > 4e9) throw Error('it is larger than 4 GB.');
        const buf = new Uint8Array(st.size),
          fh = await fs.promises.open(p, 'r');
        try {
          for (let i = 0; i < buf.length; ) {
            const { bytesRead } = await fh.read(buf, i, Math.min(buf.length - i, 1 << 28), i);
            if (!bytesRead) throw Error('it could not be read to the end.');
            i += bytesRead;
          }
        } finally {
          await fh.close();
        }
        return { ...r, kind: 'file', data: buf };
      } catch (e) {
        throw say(e, p);
      }
    },
    byNumber(n) {
      const p = known.get(n);
      if (!p) throw Error('That file is not known any more. Open it again from the File menu.');
      return F.open(p);
    },
    async ask(win, kind) {
      const mesh = [...new Set([...MESH, ...extra])],
        cases = { name: 'Rillwork cases', extensions: ['rillwork', 'millrace', 'json', 'zip'] },
        meshes = { name: 'Meshes and CAD parts', extensions: mesh.filter(x => x !== 'json') },
        all = { name: 'All files', extensions: ['*'] };
      const r = await dialog.showOpenDialog(win, {
        title: kind === 'mesh' ? 'Read Mesh or CAD Part' : 'Read Case or Mesh',
        defaultPath: folder(kind === 'mesh' ? 'mesh' : 'case'),
        properties: ['openFile'],
        filters:
          kind === 'mesh'
            ? [meshes, all]
            : [
                { name: 'Everything Rillwork reads', extensions: [...new Set([...cases.extensions, ...meshes.extensions, 'dat', 'txt'])] },
                cases,
                meshes,
                all,
              ],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      remember(kind === 'mesh' ? 'mesh' : 'case', r.filePaths[0]);
      return F.open(r.filePaths[0]);
    },
    // the page has taken the file in: from now on Save writes to it, if it is a case of ours
    taken(n) {
      const p = known.get(n);
      if (!p) return null;
      recent.add(p);
      current = /\.rillwork$/i.test(p) ? p : null;
      return { name: path.basename(p), saves: !!current };
    },
    async save(win, { head, mesh, state, as, name }) {
      let p = as ? null : current;
      if (!p) {
        const r = await dialog.showSaveDialog(win, {
          title: 'Write Case and Data',
          defaultPath: current && as ? current : path.join(folder('case'), clean(name) + '.rillwork'),
          filters: [{ name: 'Rillwork case', extensions: ['rillwork'] }],
          properties: ['showOverwriteConfirmation', 'createDirectory'],
        });
        if (r.canceled || !r.filePath) return null;
        p = /\.rillwork$/i.test(r.filePath) ? r.filePath : r.filePath + '.rillwork';
        remember('case', p);
        // the case takes the name chosen for its file
        const o = JSON.parse(head);
        o.name = path.basename(p).replace(/\.(rillwork|millrace)$/i, '');
        head = JSON.stringify(o);
      }
      await engine.ask('save', { file: p, head, mesh, state });
      current = p;
      recent.add(p);
      return { id: number(p), name: path.basename(p), title: path.basename(p).replace(/\.(rillwork|millrace)$/i, '') };
    },
    // where to put a picture, a table, a mesh...: asked first, written after
    async place(win, name, label) {
      const ext = path.extname(name).slice(1),
        r = await dialog.showSaveDialog(win, {
          title: label ? 'Export ' + label : 'Save',
          defaultPath: path.join(folder('export'), clean(name)),
          filters: [
            ...(ext
              ? [
                  {
                    name:
                      label ||
                      {
                        png: 'Picture',
                        csv: 'Table',
                        txt: 'Text',
                        html: 'Web page',
                        webm: 'Film',
                        mp4: 'Film',
                        gif: 'Animated picture',
                        zip: 'Zip archive',
                        json: 'Data',
                      }[ext] ||
                      ext.toUpperCase() + ' file',
                    extensions: [ext],
                  },
                ]
              : []),
            { name: 'All files', extensions: ['*'] },
          ],
          properties: ['showOverwriteConfirmation', 'createDirectory'],
        });
      if (r.canceled || !r.filePath) return null;
      const p = ext && !path.extname(r.filePath) ? r.filePath + '.' + ext : r.filePath;
      remember('export', p);
      return p;
    },
    show: n => known.get(n) && shell.showItemInFolder(known.get(n)),
    number,
  };
  const clean = s =>
    String(s || 'Untitled')
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .trim()
      .slice(0, 120) || 'Untitled';

  /* ---------- pieces of a file coming from the page ---------- */
  const open = new Map();
  F.write = {
    async start(win, name, label) {
      const p = await F.place(win, name, label);
      if (!p) return null;
      const n = number(p);
      open.set(n, { p, fh: await fs.promises.open(p + '.part', 'w').catch(e => Promise.reject(say2(e, p))) });
      return { id: n, name: path.basename(p) };
    },
    async part(n, bytes) {
      const o = open.get(n);
      if (!o) throw Error('That file is not open for writing.');
      const b = Buffer.from(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength);
      for (let i = 0; i < b.length; ) i += (await o.fh.write(b, i)).bytesWritten;
    },
    async end(n, good) {
      const o = open.get(n);
      if (!o) return;
      open.delete(n);
      await o.fh.close();
      if (good) await fs.promises.rename(o.p + '.part', o.p);
      else await fs.promises.unlink(o.p + '.part').catch(() => 0);
    },
  };
  const say2 = (e, p) =>
    Error(
      {
        ENOSPC: 'The disk is full.',
        EACCES: 'You may not write to ' + path.dirname(p) + '. Choose another folder.',
        EPERM: 'You may not write to ' + path.dirname(p) + '. Choose another folder.',
      }[e.code] || 'The file was not written: ' + e.message,
    );

  /* ---------- autosave: one folder for each time the program runs, removed when it ends in good order ---------- */
  const root = () => data('autosave'),
    mine = () => path.join(root(), String(process.pid) + '-' + START);
  const START = Date.now();
  let written = Promise.resolve();
  F.auto = {
    keep(o) {
      return (written = written
        .catch(() => 0)
        .then(async () => {
          fs.mkdirSync(mine(), { recursive: true });
          const r = await engine.ask('keep', {
            dir: mine(),
            head: o.head,
            mesh: !!o.mesh,
            meshKey: +o.meshKey || 0,
            state: !!o.state,
            results: !!o.results,
            trace: o.trace,
            iter: +o.iter || 0,
          });
          json.write(path.join(mine(), 'info.json'), { name: o.name, file: current, at: Date.now(), iter: +o.iter || 0, results: r.results });
        }));
    },
    left() {
      let list = [];
      try {
        list = fs.readdirSync(root());
      } catch (e) {
        return [];
      }
      return list
        .map(d => ({ d, dir: path.join(root(), d) }))
        .filter(x => x.dir !== mine() && fs.existsSync(path.join(x.dir, 'case.millrace')))
        .map(x => ({ id: x.d, ...json.read(path.join(x.dir, 'info.json'), {}) }))
        .sort((a, b) => (b.at || 0) - (a.at || 0))
        .map(x => ({ id: x.id, name: x.name || 'Untitled', at: x.at, iter: x.iter, results: x.results, file: x.file ? path.basename(x.file) : '' }));
    },
    dir(id) {
      const dir = path.join(root(), path.basename(String(id)));
      if (dir === root() || !fs.existsSync(path.join(dir, 'case.millrace'))) throw Error('That autosave is no longer there.');
      return dir;
    },
    async take(id) {
      const dir = F.auto.dir(id),
        r = await engine.ask('open', { file: path.join(dir, 'case.millrace') }),
        info = json.read(path.join(dir, 'info.json'), {});
      return {
        head: r.head,
        name: info.name,
        file: info.file && fs.existsSync(path.dirname(info.file)) ? (current = info.file) && path.basename(current) : ((current = null), ''),
      };
    },
    drop(id) {
      const dir = F.auto.dir(id);
      for (const f of fs.readdirSync(dir))
        if (/^((case|mesh-\d+|results-\d+-\d+)\.millrace(\.part)?|info\.json(\.new)?)$/.test(f)) fs.unlinkSync(path.join(dir, f));
      fs.rmdirSync(dir);
    },
    // after whatever is still being written, so that nothing is taken away half way
    clearNext: () => (written = written.catch(() => 0).then(() => F.auto.clear())),
    own: () => (fs.existsSync(path.join(mine(), 'case.millrace')) ? path.basename(mine()) : null),
    clear() {
      const id = F.auto.own();
      if (id)
        try {
          F.auto.drop(id);
        } catch (e) {
          note('autosave not removed: ' + e.message);
        }
    },
  };
  return F;
};
