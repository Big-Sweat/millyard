/* The engine process: runs mesh.js, solver.js, the native add-ons and worker.js in a process of its own, with Node and without a window.
   A crash in native code ends this process only; the page and everything set up in it stay.
   Two lines lead here. The page's (a message port) speaks the protocol of worker.js, exactly as with the web worker it replaces.
   The main process's (parentPort) says which files to load, and has cases saved, opened and exported straight from and to the disk. */
'use strict';
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  vm = require('vm'),
  { createRequire } = require('module');
const boss = process.parentPort;
let page = null;

/* ---------- a web worker as far as the engine files can tell ---------- */
const own = new Map(); // requests made in here, by id
let count = 0;
globalThis.self = globalThis;
globalThis.postMessage = m => {
  if (typeof m.id === 'string' && own.has(m.id)) {
    const [ok, no] = own.get(m.id);
    own.delete(m.id);
    return m.ok ? ok(m.result) : no(Error(m.error));
  }
  if (page) page.postMessage(m);
};
// worker.js gives way between batches through a message channel. Node would answer a thousand of those before it looks at
// anything else, so stop and setup requests would wait; setImmediate lets them in every time.
globalThis.MessageChannel = class {
  constructor() {
    this.port1 = { onmessage: null };
    this.port2 = { postMessage: data => setImmediate(() => this.port1.onmessage && this.port1.onmessage({ data })) };
  }
};
const text = a => a.map(v => (v instanceof Error ? v.stack || v.message : typeof v === 'string' ? v : JSON.stringify(v))).join(' ');
for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = (...a) => boss.postMessage({ log: text(a), kind: k });
process.on('uncaughtException', e => {
  boss.postMessage({ log: text([e]), kind: 'error' });
  if (page) page.postMessage({ ev: 'trouble', error: String((e && e.message) || e) });
});
process.on('unhandledRejection', e => boss.postMessage({ log: text([e]), kind: 'error' }));

const ask = (cmd, args) =>
  new Promise((ok, no) => {
    const id = 'own-' + ++count;
    own.set(id, [ok, no]);
    globalThis.onmessage({ data: { id, cmd, args: args || {} } });
  });

/* ---------- case files ----------
   "MILLRACE", version, length of the text, the case as JSON, then the arrays end to end, each on a multiple of 8 bytes.
   In the JSON an array is {$a: type, n: length, at: place}, or {$a, n, v} when all its values are the same. */
const KINDS = { f4: Float32Array, f8: Float64Array, i4: Int32Array, u4: Uint32Array, i2: Int16Array, u2: Uint16Array, u1: Uint8Array, i1: Int8Array },
  kindOf = v => Object.keys(KINDS).find(k => v instanceof KINDS[k]),
  MAGIC = 'MILLRACE',
  even = n => Math.ceil(n / 8) * 8;
const map = (v, f) => (Array.isArray(v) ? v.map(q => f(q)) : Object.fromEntries(Object.entries(v).map(([k, q]) => [k, f(q)])));

function pack(o) {
  const arrays = [];
  let at = 0;
  const put = v => {
    if (ArrayBuffer.isView(v)) {
      const $a = kindOf(v),
        n = v.length;
      if (n > 8 && Number.isFinite(v[0]) && v.every(q => q === v[0])) return { $a, n, v: v[0] };
      const r = { $a, n, at };
      arrays.push(v);
      at += even(v.byteLength);
      return r;
    }
    return v && typeof v === 'object' ? map(v, put) : v;
  };
  const head = Buffer.from(JSON.stringify(put(o))),
    first = Buffer.alloc(16);
  first.write(MAGIC, 'latin1');
  first.writeUInt32LE(2, 8);
  first.writeUInt32LE(head.length, 12);
  return [Buffer.concat([first, head, Buffer.alloc(even(16 + head.length) - 16 - head.length)]), ...arrays];
}
// written beside the old file and then put in its place, so a failure half way never costs the last good copy
async function write(file, pieces) {
  const tmp = file + '.part',
    fh = await fs.promises.open(tmp, 'w');
  let size = 0;
  try {
    for (const p of pieces) {
      const b = Buffer.isBuffer(p) ? p : Buffer.from(p.buffer, p.byteOffset, p.byteLength);
      for (let i = 0; i < b.length; ) i += (await fh.write(b, i, Math.min(b.length - i, 1 << 28))).bytesWritten;
      size += b.length;
      if (b.length % 8 && pieces.length > 1) await fh.write(Buffer.alloc(8 - (b.length % 8)));
    }
    await fh.sync();
  } catch (e) {
    await fh.close();
    await fs.promises.unlink(tmp).catch(() => 0);
    throw e;
  }
  await fh.close();
  for (let i = 0; ; i++)
    try {
      await fs.promises.rename(tmp, file);
      break;
    } catch (e) {
      // on Windows another program may hold the old file for a moment
      if (i > 8 || !/EPERM|EACCES|EBUSY/.test(e.code)) {
        await fs.promises.unlink(tmp).catch(() => 0);
        throw e;
      }
      await new Promise(r => setTimeout(r, 120));
    }
  return size;
}
const short = 'The file ends too early. It may not have been copied completely.';
async function bytes(fh, at, n) {
  const b = Buffer.from(new ArrayBuffer(n));
  for (let i = 0; i < n; ) {
    const { bytesRead } = await fh.read(b, i, Math.min(n - i, 1 << 28), at + i);
    if (!bytesRead) throw Error(short);
    i += bytesRead;
  }
  return b;
}
// an array still to be read; a class of its own, because the results have members called T and v
class Hole {
  constructor(T, v) {
    this.T = T;
    this.v = v;
  }
}
async function read(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat(),
      first = size >= 16 ? await bytes(fh, 0, 16) : Buffer.alloc(0);
    let o,
      from = 0;
    if (first.toString('latin1', 0, 8) === MAGIC) {
      if (first.readUInt32LE(8) > 2) throw Error('This case was saved by a newer version of Rillwork. Install that version to open it.');
      const n = first.readUInt32LE(12);
      if (16 + n > size) throw Error(short);
      o = JSON.parse((await bytes(fh, 16, n)).toString());
      from = even(16 + n);
    } else {
      if (size > 5e8) throw Error('This text file is too large to be a case.');
      try {
        o = JSON.parse((await bytes(fh, 0, size)).toString());
      } catch (e) {
        throw Error('It is not a Rillwork case.');
      }
    }
    const list = [],
      find = v => {
        if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
        if (v.$a) {
          const T = KINDS[v.$a];
          if (!T || (v.d === undefined && !(v.n >= 0))) throw Error('It holds data of an unknown kind.');
          if (v.d !== undefined) {
            const b = Buffer.from(v.d, 'base64');
            return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
          }
          if (v.at === undefined) return new T(v.n).fill(v.v);
          if (from + v.at + v.n * T.BYTES_PER_ELEMENT > size) throw Error(short);
          const hole = new Hole(T, v);
          list.push(hole);
          return hole;
        }
        return map(v, find);
      },
      fill = v => (v instanceof Hole ? v.a : !v || typeof v !== 'object' || ArrayBuffer.isView(v) ? v : map(v, fill));
    for (const k of ['mesh', 'results']) if (o[k] && !o[k].$file) o[k] = find(o[k]);
    for (const h of list) h.a = new h.T((await bytes(fh, from + h.v.at, h.v.n * h.T.BYTES_PER_ELEMENT)).buffer);
    for (const k of ['mesh', 'results']) if (o[k] && !o[k].$file) o[k] = fill(o[k]);
    return o;
  } finally {
    await fh.close();
  }
}

/* ---------- what the main process asks for ---------- */
const kept = new Map(); // meshes and results of opened cases, waiting for the page to ask for them by name
const jobs = {
  // head: the case without its arrays; mesh and state: whether to put those in as well
  async save({ file, head, mesh, state }) {
    const o = JSON.parse(head);
    if (mesh) o.mesh = await ask('mesh.dump');
    if (state) o.results = await ask('state');
    return { bytes: await write(file, pack(o)) };
  },
  // the same for the autosave folder. Mesh and results get files of their own, named after what they hold, so that a change of
  // settings writes a few kilobytes, and the case file never points to something half written.
  async keep({ dir, head, mesh, meshKey, state, results, trace, iter }) {
    const o = JSON.parse(head),
      at = f => path.join(dir, f),
      used = [];
    if (mesh) {
      const f = `mesh-${meshKey}.millrace`;
      if (!fs.existsSync(at(f))) await write(at(f), pack({ mesh: await ask('mesh.dump') }));
      o.mesh = { $file: f };
      used.push(f);
    }
    if (results) {
      const f = `results-${meshKey}-${iter}.millrace`;
      if (state) await write(at(f), pack({ results: await ask('state'), trace: JSON.parse(trace) }));
      if (fs.existsSync(at(f))) {
        o.results = { $file: f };
        used.push(f);
      }
    }
    await write(at('case.millrace'), pack(o));
    for (const f of await fs.promises.readdir(dir))
      if (/^(mesh|results)-/.test(f) && !used.includes(f)) await fs.promises.unlink(at(f)).catch(() => 0);
    return { results: !!o.results };
  },
  async open({ file }) {
    const o = await read(file);
    if (!o || o.app !== 'Rillwork' || !o.setup) throw Error('It is not a Rillwork case.');
    kept.clear();
    for (const k of ['mesh', 'results'])
      if (o[k] && o[k].$file) Object.assign(o, await read(path.join(path.dirname(file), path.basename(String(o[k].$file)))));
    for (const k of ['mesh', 'results'])
      if (o[k]) {
        const $ref = k + '-' + ++count;
        kept.set($ref, o[k]);
        o[k] = { $ref };
      }
    return { head: JSON.stringify(o) };
  },
  async export({ file, id, options }) {
    const r = await ask('export', { id, options: options || {} });
    return { bytes: await write(file, [typeof r === 'string' ? Buffer.from(r) : ArrayBuffer.isView(r) ? r : Buffer.from(r)]) };
  },
};

/* ---------- start ---------- */
const plain = e =>
  (e &&
    {
      ENOSPC: 'The disk is full.',
      EACCES: 'You may not write there. Choose another folder.',
      EPERM: 'The file is in use by another program, or you may not write there.',
      ENOENT: 'The file or its folder is no longer there.',
      EROFS: 'That disk cannot be written to.',
      EBUSY: 'The file is in use by another program.',
    }[e.code]) ||
  String((e && e.message) || e);
function start({ files, folder, addons, parallel, without }) {
  globalThis.MR = { parallel };
  globalThis.MRHOST = { addons, require: createRequire(path.join(addons, 'x.js')), cores: os.availableParallelism(), os: process.platform };
  for (const f of files) {
    if (without.includes(f)) continue;
    let code;
    try {
      code = fs.readFileSync(path.join(folder, f), 'utf8');
    } catch (e) {
      continue; // a part that is not there is left out, as on the web
    }
    // one broken add-on must not take the engine down
    try {
      vm.runInThisContext(code, { filename: f });
    } catch (e) {
      console.error(f + ' could not start: ', e);
      if (page) page.postMessage({ ev: 'part', name: f, error: String((e && e.message) || e) });
    }
  }
}
// the page names big pieces of an opened case instead of carrying them back and forth
const fetchRefs = args => {
  for (const k in args || {})
    if (args[k] && args[k].$ref) {
      const v = kept.get(args[k].$ref);
      kept.delete(args[k].$ref);
      args[k] = v;
    }
  return args;
};
boss.on('message', async ({ data: m, ports }) => {
  if (m.do === 'start') {
    page = ports[0];
    page.on('message', e => globalThis.onmessage({ data: { ...e.data, args: fetchRefs(e.data.args) } }));
    start(m);
    page.start();
    return;
  }
  try {
    boss.postMessage({ n: m.n, ok: true, result: await jobs[m.do](m) });
  } catch (e) {
    boss.postMessage({ n: m.n, ok: false, error: plain(e) });
  }
});
