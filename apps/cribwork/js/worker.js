/* Cribwork worker: holds geometry, mesh and results, and runs everything heavy off the page.

   Message in   { id, cmd, args }  or  { cancel: id }
   Message out  { id, prog:{phase,pct,text,series} }  then  { id, out }  or  { id, err:{text,hint,plain,cancelled} }

   Every command gets the document in args.doc (TR.app.rpc adds it). Commands:
     asset  {key, data}                     keep an imported tessellation or mesh
     import {name, bytes}                   read a CAD, mesh or deck file
     export {what, id, res, opts}           text or bytes of a file built from the model or a result
     geom   {}                              -> Geom
     mesh   {}                              -> {X, groups, stats, warnings, h, types, quality}
     solve  {id, pace}                      -> result without its big arrays; .pace = what the equations took this time, for js/pace.js on the page
     field  {id, res | name, set, scope, avg, cs}   -> {kind, v, vec, min, max, minAt, maxAt, low, name}
     deform {id, set}                       -> {u, ui, scale: size of the largest move, diag}
     post   {fn, id, args:[...]}            -> TR.post[fn](doc, geom, mesh, result, ...args)
     summary {id} , slice {id, res, plane, scale} , converge {rows, tol} , mass {ids}
     pick   {scope}                         -> {nodes, facets count, parts}
     contacts {tol}                         -> [{a:scope, b:scope, partA, partB, gap}]   faces of different parts that touch
     call   {fn:'quick.solve', args}        -> TR.quick.solve(...args, ctx)
     forget {id} , reset {}
   Other files add commands with  (TR.jobs = TR.jobs || {})['name'] = async (args, ctx) => ({ out, transfer }) */
(function () {
  'use strict';
  const here = self.TR_BASE || self.location.href.replace(/[^/]*$/, '');
  const files = 'base schema la-wasm la pace gpu elements materials fe statics contact dynamics thermal topo explicit-wasm explicit post fatigue geom step fem-asset io deck-k deck-apdl mesh-surf mesh-tet mesh-map mesh quick-wasm quick script speed'.split(' ');
  const missing = [];
  /* in the desktop app the shell says where the multi-core engine is; js/la.js picks it up from here */
  if (typeof process === 'object' && process.env && process.env.SHELL_NATIVE) self.CRIBWORK_NATIVE = process.env.SHELL_NATIVE;
  self.TR_JS = here; // files that load more of their own (the CAD reader) look here
  for (const f of files) try { importScripts(here + f + '.js'); } catch (e) { missing.push(f); if (!/failed to load|NetworkError/i.test(String(e))) console.warn('worker: ' + f + '.js: ' + e); }
  const TR = self.TR;
  (TR.jobs = TR.jobs || {}).speed = async (args, ctx) => ({ out: { rows: await TR.speedTest(async (p) => { ctx.progress(p); await ctx.tick(); }, args.opts), info: TR.la.info ? TR.la.info() : null, card: TR.gpu && TR.gpu.info ? TR.gpu.info() : null, pace: TR.pace ? TR.pace.take() : null } });

  /* ---------- what is being held ---------- */
  const K = { assets: {}, geom: null, geomKey: '', mesh: null, meshKey: '', results: {} };
  TR.held = K;
  const active = (d) => d.parts.filter((p) => !p.suppressed);
  const strip = (o) => { const { name, color, ...r } = o; return r; };
  const geomKey = (d) => JSON.stringify(active(d).map((p) => [p.id, p.kind, p.src, p.place]));
  const meshKey = (d) => {
    const locals = d.mesh.locals.filter((l) => !l.off).map(strip);
    return geomKey(d) + JSON.stringify([{ ...d.mesh, locals }, active(d).map((p) => [p.flat, p.kind === 'line' ? [p.sec, p.dims] : 0]), locals.length ? d.named.map((n) => n.scope) : 0, locals.some((l) => l.kind === 'contactSize') ? d.connections.map(strip) : 0]);
  };
  const need = (what, name) => { if (!what) TR.fail('The ' + name + ' isn’t available in this copy of Cribwork.'); return what; };

  class Cancelled extends Error { constructor() { super('Stopped.'); this.cancelled = true; } }
  TR.Cancelled = TR.Cancelled || Cancelled;
  const stops = new Set();
  /* gives the message queue a turn without the 4 ms floor of nested timers */
  const chan = new MessageChannel(); let wake = [];
  chan.port1.onmessage = () => { const w = wake; wake = []; for (const f of w) f(); };
  const breathe = () => new Promise((r) => { wake.push(r); chan.port2.postMessage(0); });

  function context(id) {
    let last = 0, pending = null;
    const send = (p) => { last = performance.now(); pending = null; self.postMessage({ id, prog: p }); };
    const ctx = {
      assets: K.assets, results: K.results,
      progress(p) { const now = performance.now(); if (now - last > 80 || p.done) send(pending ? { ...pending, ...p, series: { ...pending.series, ...p.series } } : p); else pending = pending ? { ...pending, ...p, series: { ...pending.series, ...p.series } } : p; },
      async tick() { if (stops.has(id)) throw new TR.Cancelled(); await breathe(); if (stops.has(id)) throw new TR.Cancelled(); if (pending && performance.now() - last > 80) send(pending); },
      geom: (doc) => getGeom(doc), mesh: (doc) => getMesh(doc, ctx)
    };
    return ctx;
  }

  /* ---------- geometry and mesh, rebuilt only when their inputs change ---------- */
  async function getGeom(doc) {
    const key = geomKey(doc);
    if (K.geom && K.geomKey === key) return K.geom;
    need(TR.geom, 'geometry builder');
    K.geom = await TR.geom.build(doc, K.assets); K.geomKey = key;
    return K.geom;
  }
  async function getMesh(doc, ctx) {
    const key = meshKey(doc);
    if (K.mesh && K.meshKey === key) return K.mesh;
    const geom = await getGeom(doc);
    need(TR.mesh && TR.mesh.build, 'mesher');
    const m = await TR.mesh.build(doc, geom, (p, text) => ctx.progress(typeof p === 'object' && p ? p : { pct: p, text: text || 'Meshing' }), ctx);
    K.mesh = m; K.meshKey = key; // solved results keep the mesh they were made with
    return m;
  }

  /* ---------- what the page draws of a mesh ---------- */
  const SPLIT = { tri3: [0, 1, 2], tri6: [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5], quad4: [0, 1, 2, 0, 2, 3], quad8: [0, 4, 7, 4, 1, 5, 5, 2, 6, 6, 3, 7, 4, 5, 6, 4, 6, 7] };
  const RIM = { tri3: [0, 1, 1, 2, 2, 0], tri6: [0, 3, 3, 1, 1, 4, 4, 2, 2, 5, 5, 0], quad4: [0, 1, 1, 2, 2, 3, 3, 0], quad8: [0, 4, 4, 1, 1, 5, 5, 2, 2, 6, 6, 3, 3, 7, 7, 0] };
  const NPE = { tri3: 3, tri6: 6, quad4: 4, quad8: 8 };
  function skin(doc, mesh) {
    const base = [], groups = {}, types = {}; let at = 0;
    for (const b of mesh.blocks) { base.push(at); at += b.ne * TR.ET[b.type].npe; types[b.type] = (types[b.type] || 0) + b.ne; }
    const blockOf = (e) => { let i = mesh.blocks.length - 1; while (i > 0 && mesh.blocks[i].e0 > e) i--; return i; };
    const g = (p) => (groups[p] = groups[p] || { part: p, tri: [], face: [], elem: [], corner: [], line: [] });
    for (const key in mesh.facets) {
      const [pid, fid] = [key.slice(0, key.lastIndexOf(':')), +key.slice(key.lastIndexOf(':') + 1)], G = g(pid);
      for (const L of mesh.facets[key].list) {
        const n = NPE[L.type], sp = SPLIT[L.type], rim = RIM[L.type]; if (!n) continue;
        for (let i = 0; i < L.n; i++) {
          const e = L.elem[i], bi = blockOf(e), b = mesh.blocks[bi], E = TR.ET[b.type], loc = E.dim === 3 ? E.faces[L.side[i]] : null, c0 = base[bi] + (e - b.e0) * E.npe;
          for (let k = 0; k < sp.length; k++) { G.tri.push(L.conn[i * n + sp[k]]); G.corner.push(c0 + (loc ? loc[sp[k]] : sp[k])); }
          for (let k = 0; k < sp.length; k += 3) { G.face.push(fid); G.elem.push(e); }
          for (let k = 0; k < rim.length; k += 2) { const a = L.conn[i * n + rim[k]], q = L.conn[i * n + rim[k + 1]]; if (a < q || E.dim !== 3) G.line.push(a, q); }
        }
      }
    }
    mesh.blocks.forEach((b, bi) => { // beams have no facets: just their lines
      if (TR.ET[b.type].dim !== 1) return; const G = g(b.part), n = TR.ET[b.type].npe; G.beam = true; G.lineElem = G.lineElem || []; G.lineCorner = G.lineCorner || [];
      for (let e = 0; e < b.ne; e++) { G.line.push(b.conn[e * n], b.conn[e * n + 1]); G.lineElem.push(b.e0 + e); G.lineCorner.push(base[bi] + e * n, base[bi] + e * n + 1); }
    });
    const list = Object.values(groups).map((G) => ({ part: G.part, beam: G.beam, tri: Uint32Array.from(G.tri), face: Int32Array.from(G.face), elem: Int32Array.from(G.elem), corner: Uint32Array.from(G.corner), line: Uint32Array.from(G.line), lineElem: G.lineElem && Int32Array.from(G.lineElem), lineCorner: G.lineCorner && Uint32Array.from(G.lineCorner) }));
    return { X: Float32Array.from(mesh.X), groups: list, stats: mesh.stats, warnings: mesh.warnings || [], h: mesh.h, types };
  }
  /* shells and beams get their own render nodes so their thickness and section show; the results side makes that skin when it can */
  function view(doc, mesh) {
    if (!mesh._skin) { let k = null; try { if (TR.post && TR.post.skin) k = TR.post.skin(mesh, { doc }); } catch (e) { console.warn('skin', e); } mesh._skin = k || skin(doc, mesh); }
    const k = mesh._skin, types = {}; for (const b of mesh.blocks) types[b.type] = (types[b.type] || 0) + b.ne;
    return { X: k.X, map: k.map || null, nn: mesh.nn, groups: k.groups, stats: mesh.stats, warnings: mesh.warnings || [], h: mesh.h, types };
  }
  const buffers = (o, out = []) => { if (!o || typeof o !== 'object') return out; if (ArrayBuffer.isView(o)) { if (!out.includes(o.buffer)) out.push(o.buffer); return out; } for (const k in o) buffers(o[k], out); return out; };

  /* a result as the page sees it: everything except the big arrays */
  function light(r) {
    const big = (v) => ArrayBuffer.isView(v) && v.length > 4000;
    const thin = (o, depth) => { if (!o || typeof o !== 'object' || depth > 6) return o; if (ArrayBuffer.isView(o)) return big(o) ? undefined : Array.from(o); if (Array.isArray(o)) return o.map((x) => thin(x, depth + 1)); const q = {}; for (const k in o) { if (typeof o[k] === 'function') continue; const t = thin(o[k], depth + 1); if (t !== undefined) q[k] = t; } return q; };
    const skip = new Set(['u', 'rot', 'v', 'a', 'ui', 'roti', 'T', 'sig', 'eps', 'epeq', 'contact', 'dens', 'svm', 'state', 'hist']);
    const { sets, mesh, geom, doc, ...rest } = r, keep = {};
    for (const k in rest) if (!/^_/.test(k)) { const t = thin(rest[k], 1); if (t !== undefined && typeof t !== 'function') keep[k] = t; }
    keep.sets = sets.map((s) => { const q = {}; for (const k in s) if (!skip.has(k) && !/^_/.test(k) && !ArrayBuffer.isView(s[k])) { const t = thin(s[k], 1); if (typeof t !== 'function') q[k] = t; } q.has = Object.keys(s).filter((k) => skip.has(k) && s[k]); return q; });
    return keep;
  }
  const heldResult = (id) => { const r = K.results[id]; if (!r) TR.fail('Solve this analysis first.'); return r; };
  const setIndex = (r, s) => (s === 'max' ? 'max' : s == null || s === 'last' ? r.sets.length - 1 : Math.max(0, Math.min(r.sets.length - 1, +s)));

  const cmds = {
    asset: async ({ key, data }) => { K.assets[key] = data; return { out: true }; },
    reset: async () => { K.geom = K.mesh = null; K.geomKey = K.meshKey = ''; K.results = {}; K.assets = {}; return { out: true }; },
    forget: async ({ id }) => { delete K.results[id]; return { out: true }; },
    async import({ name, bytes, opts }, ctx) {
      need(TR.io && (TR.io.read || TR.io.import), 'file reader');
      const out = await (TR.io.read || TR.io.import)(name, bytes, { ...ctx, ...opts });
      return { out };
    },
    async export({ doc, what, id, res, opts }, ctx) {
      const geom = await getGeom(doc), r = id && K.results[id];
      const mesh = r ? r._mesh : await getMesh(doc, ctx);
      const P = TR.post || {}, IO = TR.io || {};
      const fn = { csv: P.exportCSV, vtk: P.exportVTK, stl: IO.writeSTL, inp: IO.writeInp, bdf: IO.writeBdf, '3mf': IO.write3MF, apdl: TR.deckApdl && TR.deckApdl.write, k: TR.deckK && TR.deckK.write }[what];
      need(fn, 'exporter for that file type');
      return { out: await fn(doc, geom, mesh, r || null, res || null, { analysis: id, ...opts }) };
    },
    async geom({ doc }) { return { out: await getGeom(doc) }; },
    async mesh({ doc }, ctx) { const m = await getMesh(doc, ctx); return { out: view(doc, m) }; },
    async solve({ doc, id, pace }, ctx) {
      need(TR.solve, 'solver'); if (TR.pace) TR.pace.use(pace); // what earlier solves took on this computer
      const geom = await getGeom(doc), mesh = await getMesh(doc, ctx);
      ctx.results = { ...K.results };
      const t0 = performance.now(), r = await TR.solve(doc, geom, mesh, id, ctx);
      r._mesh = mesh; r._geom = geom; view(doc, mesh);
      r.stats = r.stats || {}; if (r.stats.time == null) r.stats.time = (performance.now() - t0) / 1000;
      K.results[id] = r; const out = light(r), news = TR.pace && TR.pace.take(); if (news) out.pace = news;
      return { out };
    },
    async field({ doc, id, res, name, set, scope, avg, cs }) {
      need(TR.post && TR.post.field, 'result reader');
      const r = heldResult(id), def = res && TR.schema.result[res.kind];
      const o = { set: setIndex(r, set != null ? set : res && res.set), scope: scope || (res && res.scope) || null, avg: avg || (res && res.avg), cs: cs || (res && res.cs) || 'global', res: res || null };
      const f = await TR.post.field(doc, r._geom, r._mesh, r, name || def.field(res), o);
      const out = { ...f }, k = r._mesh._skin; delete out.bot;
      if (k && k.map && TR.post.skinValues) Object.assign(out, TR.post.skinValues(k, f));
      out.v = Float32Array.from(out.v); if (out.vec) out.vec = Float32Array.from(out.vec);
      if (def && def.vector && TR.post.vectors) out.arrows = TR.post.vectors(doc, r._geom, r._mesh, r, res, { set: o.set });
      for (const q in out) if (typeof out[q] === 'function') delete out[q];
      return { out, transfer: [out.v.buffer] };
    },
    async deform({ id, set }) {
      const r = heldResult(id); let i = setIndex(r, set); if (i === 'max') i = r.sets.length - 1;
      const s = r.sets[i], k = r._mesh._skin, move = (u, rot) => (!u ? null : k && k.map && TR.post.skinDisp ? TR.post.skinDisp(k, u, rot) : Float32Array.from(u)), out = { set: i, u: move(s.u, s.rot), ui: move(s.ui, s.roti || null), max: 0 };
      if (s.u) for (let k = 0; k < s.u.length; k += 3) { const a = Math.hypot(s.u[k], s.u[k + 1], s.u[k + 2], s.ui ? Math.hypot(s.ui[k], s.ui[k + 1], s.ui[k + 2]) : 0); if (a > out.max) out.max = a; }
      return { out, transfer: buffers(out) };
    },
    async post({ doc, fn, id, args }) {
      need(TR.post && TR.post[fn], 'result tool');
      const r = heldResult(id), out = await TR.post[fn](doc, r._geom, r._mesh, r, ...(args || []).map((a) => (a && typeof a === 'object' && !Array.isArray(a) && 'set' in a ? { ...a, set: setIndex(r, a.set) } : a)));
      return { out };
    },
    /* a flat cut through a result, in the deformed shape as drawn */
    async slice({ doc, id, res, plane, scale }) {
      const r = heldResult(id), i = setIndex(r, res.set), f = await TR.post.field(doc, r._geom, r._mesh, r, res, { set: i }), s = r.sets[i === 'max' ? r.sets.length - 1 : i];
      return { out: TR.post.slice(r._mesh, plane, f, scale && s.u ? { u: s.u, scale } : null) };
    },
    async summary({ doc, id }) { const r = heldResult(id); need(TR.post && TR.post.summary, 'summary'); return { out: r._summary || (r._summary = TR.post.summary(doc, r._geom, r._mesh, r)) }; },
    async converge({ rows, tol }) { return { out: need(TR.post && TR.post.convergence, 'mesh study')(rows, { tol }) }; },
    async mass({ doc, ids }) { return { out: need(TR.post && TR.post.mass, 'mass reader')(doc, await getGeom(doc), K.mesh, ids) }; },
    async pick({ doc, scope }, ctx) {
      const geom = await getGeom(doc), mesh = await getMesh(doc, ctx), p = TR.mesh.pick(doc, geom, mesh, scope);
      return { out: { nodes: p.nodes.slice(), facets: p.facets.reduce((a, f) => a + f.n, 0), parts: p.parts } };
    },
    async contacts({ doc, tol }) { need(TR.contact && TR.contact.detect, 'contact finder'); return { out: TR.contact.detect(await getGeom(doc), tol) }; },
    async call({ fn, args }, ctx) {
      const path = fn.split('.'), key = path.pop(); let o = TR; for (const p of path) o = o && o[p];
      need(o && o[key], '“' + fn + '” tool');
      return { out: await o[key](...(args || []), ctx) };
    }
  };

  /* long jobs take turns; short questions are answered in between */
  const slow = new Set(['geom', 'mesh', 'solve', 'import', 'export', 'pick', 'contacts']); let line = Promise.resolve();
  async function run(m) {
    const ctx = context(m.id);
    try {
      if (stops.has(m.id)) throw new TR.Cancelled();
      const job = cmds[m.cmd] || (TR.jobs && TR.jobs[m.cmd]);
      if (!job) TR.fail('This copy of Cribwork can’t do “' + m.cmd + '”.');
      const { out, transfer } = (await job(m.args || {}, ctx)) || {};
      try { self.postMessage({ id: m.id, out }, transfer || []); } catch (e) { self.postMessage({ id: m.id, out: JSON.parse(JSON.stringify(out)) }); }
    } catch (e) {
      const cancelled = !!(e && (e.cancelled || e instanceof TR.Cancelled || e.name === 'Cancelled')), memory = /memory|allocation|array length|out of bounds/i.test((e && e.message) || '');
      if (!cancelled && !(e && e.plain)) console.warn('worker job ' + m.cmd + ':', (e && e.stack) || e);
      self.postMessage({ id: m.id, err: { cancelled, plain: !!(e && e.plain) || memory, text: memory && !(e && e.plain) ? 'This model needs more memory than the browser allows. Use a larger element size or linear elements.' : (e && e.message) || String(e), hint: e && e.hint, detail: e && e.stack } });
    } finally { stops.delete(m.id); }
  }
  self.onmessage = (ev) => {
    const m = ev.data;
    if (m.cancel) { stops.add(m.cancel); return; }
    if (slow.has(m.cmd)) line = line.then(() => run(m)); else run(m);
  };
  self.postMessage({ id: 0, boot: { version: TR && TR.version, missing, decks: { apdl: !!(TR.deckApdl && TR.deckApdl.write), k: !!(TR.deckK && TR.deckK.write) } } });
})();
