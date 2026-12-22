/* Cribwork files: opening parts, meshes and projects, and writing them.

   TR.io.sniff(name, bytes) -> 'project'|'step'|'iges'|'brep'|'stl'|'obj'|'ply'|'3mf'|'apdl'|'abaqus'|'nastran'|'k'|'gmsh'|'vtk'|'vtu'|'unv'|null
   await TR.io.read(name, bytes, o) -> one of
        { doc, assets, warnings }                                  a whole model: project files, decks and meshes with named sets
        { key, asset, parts:[{name, kind, body, type, color, thick?}], warnings }   geometry to add to the open project
      o: { unit:'mm'|'cm'|'m'|'in'|'ft' for files that don't say (default mm), units:'mm'|'m'|'in' for solver decks (guessed when left out),
           angle: feature angle in radians, progress, tick, include:async(name)=>text }
   Assets: { kind:'file', name, format, bodies:[{ name, color, geom:GPart }] }   or, for meshes, what TR.femAsset returns.

   TR.io.saveProject(doc, assets) -> text ; TR.io.loadProject(text) -> { doc, assets, warnings }
   TR.io.writeSTL(doc, geom, mesh, result, res, o) -> Uint8Array ; TR.io.stl(V, T, {unit, name, ascii}) for any triangle surface
   TR.io.writeInp(doc, geom, mesh, result, res, o) -> text ; TR.io.writeBdf(...) -> text      mesh, materials, supports, loads
   TR.io.write3MF(doc, geom, ...) -> Uint8Array, one object per solid part
   TR.io.formats: what can be opened, with the endings and a label, for a file chooser

   All readers are written from the public descriptions of the formats. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, IO = (TR.io = {});
  const { add, sub, mul, dot, cross, len } = TR.v3;

  IO.formats = [
    { id: 'project', label: 'Cribwork project', ext: ['cribwork', 'trestle', 'json'] },
    { id: 'step', label: 'STEP', ext: ['step', 'stp', 'p21'] }, { id: 'iges', label: 'IGES', ext: ['iges', 'igs'] }, { id: 'brep', label: 'BREP', ext: ['brep', 'brp'] },
    { id: 'stl', label: 'STL', ext: ['stl'] }, { id: 'obj', label: 'OBJ', ext: ['obj'] }, { id: 'ply', label: 'PLY', ext: ['ply'] }, { id: '3mf', label: '3MF', ext: ['3mf'] },
    { id: 'apdl', label: 'Command deck or .cdb', ext: ['cdb', 'mac', 'dat', 'inp', 'txt', 'ans'] }, { id: 'abaqus', label: 'Abaqus .inp', ext: ['inp'] }, { id: 'nastran', label: 'Nastran .bdf', ext: ['bdf', 'nas', 'dat', 'fem'] },
    { id: 'k', label: 'Keyword file .k', ext: ['k', 'key', 'dyn'] }, { id: 'gmsh', label: 'Gmsh .msh', ext: ['msh'] }, { id: 'vtk', label: 'VTK legacy', ext: ['vtk'] }
  ];
  const UNIT = (IO.UNIT = { um: 1e-6, micron: 1e-6, mm: 1e-3, millimeter: 1e-3, cm: 1e-2, centimeter: 1e-2, m: 1, meter: 1, in: 0.0254, inch: 0.0254, ft: 0.3048, foot: 0.3048 });

  /* ---------- bytes and text ---------- */
  const toBytes = (b) => (typeof b === 'string' ? new TextEncoder().encode(b) : b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b));
  function toText(u8) {
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) { return new TextDecoder('windows-1252').decode(u8); }
  }
  const stem = (name) => String(name || 'Part').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || 'Part';

  /* ---------- what kind of file is it: content first, ending second ---------- */
  IO.sniff = function (name, bytes) {
    const u8 = toBytes(bytes), ext = (/\.(\w+)$/.exec(name || '') || ['', ''])[1].toLowerCase(), head = new TextDecoder('latin1').decode(u8.subarray(0, 6000)), t = head.trimStart();
    if (u8[0] === 0x50 && u8[1] === 0x4b && (u8[2] === 3 || u8[2] === 5)) return '3mf';
    if (/ISO-10303-21/.test(head)) return 'step';
    if (/^(DBRep_DrawableShape|CASCADE Topology)/.test(t) || /CASCADE Topology V\d/.test(head)) return 'brep';
    if (/^ply\s/.test(t)) return 'ply';
    if (/^# vtk DataFile/i.test(t)) return 'vtk';
    if (/^\$(MeshFormat|Comments)|\$MeshFormat/.test(t)) return 'gmsh';
    if (/^\{/.test(t) && /"(cribwork|trestle|app)"\s*:/.test(head)) return 'project';
    if (/<VTKFile/.test(head)) return 'vtu';
    if (/^\s*-1\s*\r?\n\s*\d+\s*\r?\n/.test(head)) return 'unv';
    if (/^[\s\S]{72}S\s+1\s*\r?\n/.test(head)) return 'iges';
    if (u8.length >= 84 && ext !== 'obj') { const n = new DataView(u8.buffer, u8.byteOffset).getUint32(80, true); if (n > 0 && u8.length === 84 + 50 * n) return 'stl'; }
    if (/^solid\b/i.test(t) && /facet\s+normal|endsolid/i.test(head)) return 'stl';
    if (/^\s*\*KEYWORD/im.test(head) || (/^\s*\*(NODE|PART|SECTION_|MAT_|CONTROL_|ELEMENT_(SOLID|SHELL|BEAM))\b/m.test(head) && /^\s*\*(SECTION_|MAT_|CONTROL_|ELEMENT_)/m.test(toLatin(u8)))) return 'k';
    const all = ['inp', 'cdb', 'dat', 'mac', 'txt', 'ans', 'bdf', 'nas', 'fem', ''].includes(ext) ? toLatin(u8) : head;
    if (['cdb', 'dat', 'mac', 'txt', 'ans', 'inp', ''].includes(ext) && TR.deckApdl && TR.deckApdl.sniff(all)) return 'apdl';
    if (/^\s*\*(heading|node|element|part|include|preprint|assembly|parameter)\b/im.test(all)) return 'abaqus';
    if (/^\s*(begin\s+bulk|sol\s+\d+|cend\b|GRID\*?\s*[,\s\d]|C(TETRA|HEXA|PENTA|QUAD4|TRIA3|BAR|ROD)\*?\s*[,\s\d])/im.test(all)) return 'nastran';
    if (/^\s*(v|vn|vt|f|o|g|mtllib|usemtl)\s/m.test(head) && (ext === 'obj' || /^\s*v\s+[-\d.]/m.test(head))) return 'obj';
    if (ext === 'cdb' || ext === 'mac') return 'apdl';
    const f = IO.formats.find((q) => q.ext.includes(ext)); // nothing recognisable inside: trust the name
    return f && ['stl', 'obj', 'iges', 'brep', 'step'].includes(f.id) ? f.id : null;
  };
  const toLatin = (u8) => new TextDecoder('latin1').decode(u8.length > 4e6 ? u8.subarray(0, 4e6) : u8);

  /* =====================================================================================
     Triangle files. Each reader gives [{ name, color, V, T, scale }] in file units.
     ===================================================================================== */
  function readSTL(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), n = u8.length >= 84 ? dv.getUint32(80, true) : 0, room = Math.floor((u8.length - 84) / 50);
    const texty = /^\s*solid\b/i.test(new TextDecoder('latin1').decode(u8.subarray(0, 80))) && /facet/i.test(new TextDecoder('latin1').decode(u8.subarray(0, 2000)));
    if (!texty) {
      const nt = Math.min(n || room, room), V = new Float64Array(9 * nt), T = new Uint32Array(3 * nt);
      if (!(nt > 0)) TR.fail('This STL file is empty or cut short.', 'Export it again from the CAD program.');
      for (let i = 0; i < nt; i++) for (let k = 0; k < 9; k++) V[9 * i + k] = dv.getFloat32(84 + 50 * i + 12 + 4 * k, true);
      for (let i = 0; i < 3 * nt; i++) T[i] = i;
      return { list: [{ name: '', V, T }], notes: n > room ? ['The file ends early: ' + room + ' of ' + n + ' triangles were there.'] : [] };
    }
    /* text form: one or more solids, any spacing */
    const text = toText(u8), list = [], re = /\bvertex\s+(\S+)\s+(\S+)\s+(\S+)|^\s*solid\b[ \t]*([^\r\n]*)|^\s*endsolid/gim;
    let cur = null, m;
    while ((m = re.exec(text))) {
      if (m[1] !== undefined) { if (!cur) list.push((cur = { name: '', V: [] })); cur.V.push(+m[1], +m[2], +m[3]); } else if (m[4] !== undefined) list.push((cur = { name: m[4].trim(), V: [] })); else cur = null;
    }
    const out = list.filter((s) => s.V.length >= 9).map((s) => { const nt = Math.floor(s.V.length / 9); return { name: s.name, V: Float64Array.from(s.V.slice(0, 9 * nt)), T: Uint32Array.from({ length: 3 * nt }, (_, i) => i) }; });
    if (!out.length) TR.fail('There are no triangles in this STL file.', 'Export it again from the CAD program.');
    return { list: out, notes: [] };
  }
  function polygonTris(V, ids) {
    if (ids.length === 3) return [ids];
    if (ids.length === 4) { // shorter diagonal
      const p = ids.map((i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]]), a = len(sub(p[0], p[2])), b = len(sub(p[1], p[3]));
      return a <= b ? [[ids[0], ids[1], ids[2]], [ids[0], ids[2], ids[3]]] : [[ids[0], ids[1], ids[3]], [ids[1], ids[2], ids[3]]];
    }
    const n = [0, 0, 0]; for (let i = 0; i < ids.length; i++) { const a = 3 * ids[i], b = 3 * ids[(i + 1) % ids.length], c = cross([V[a], V[a + 1], V[a + 2]], [V[b], V[b + 1], V[b + 2]]); for (let k = 0; k < 3; k++) n[k] += c[k]; }
    return TR.geom._.fillRing(V, ids, n);
  }
  function readOBJ(u8) {
    const V = [], list = [], notes = []; let cur = null, name = '', bad = 0;
    const open = () => { if (!cur) list.push((cur = { name, V: null, T: [] })); return cur; };
    const text = toText(u8).replace(/\\\r?\n/g, ' ');
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim(); if (!s || s[0] === '#') continue;
      const w = s.split(/\s+/);
      if (w[0] === 'v') V.push(+w[1], +w[2], +w[3]);
      else if (w[0] === 'o') { name = w.slice(1).join(' '); cur = null; }
      else if (w[0] === 'f') {
        const n = V.length / 3, ids = [];
        for (let i = 1; i < w.length; i++) { let k = parseInt(w[i], 10); if (!k) continue; k = k < 0 ? n + k : k - 1; if (k < 0 || k >= n) { bad++; continue; } if (ids[ids.length - 1] !== k) ids.push(k); }
        if (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
        if (ids.length >= 3) for (const t of polygonTris(V, ids)) open().T.push(t[0], t[1], t[2]);
      }
    }
    if (!list.length) TR.fail('This OBJ file has no faces.', 'Export it as a mesh, not as curves or points.');
    if (bad) notes.push(bad + ' face corners pointed at missing points and were skipped.');
    const P = Float64Array.from(V);
    return { list: list.length > 200 ? [{ name: '', V: P, T: Uint32Array.from(list.flatMap((o) => o.T)) }] : list.map((o) => ({ name: o.name, V: P, T: Uint32Array.from(o.T) })), notes };
  }
  const PLYT = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
  function readPLY(u8) {
    const head = new TextDecoder('latin1').decode(u8.subarray(0, Math.min(u8.length, 65536))), end = /end_header[^\n]*\n/.exec(head);
    if (!end) TR.fail('This PLY file has no readable header.', 'Export it again.');
    const els = []; let fmt = 'ascii';
    for (const line of head.slice(0, end.index).split(/\r?\n/)) {
      const w = line.trim().split(/\s+/);
      if (w[0] === 'format') fmt = w[1];
      else if (w[0] === 'element') els.push({ name: w[1], n: +w[2], props: [] });
      else if (w[0] === 'property') els[els.length - 1].props.push(w[1] === 'list' ? { list: w[2], type: w[3], name: w[4] } : { type: w[1], name: w[2] });
    }
    let p = end.index + end[0].length; const V = [], T = [];
    const little = fmt !== 'binary_big_endian', dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let tok = null, ti = 0; if (fmt === 'ascii') tok = new TextDecoder('latin1').decode(u8.subarray(p)).split(/\s+/).filter(Boolean);
    const get = (type) => {
      if (tok) return +tok[ti++];
      const s = PLYT[type]; let v;
      if (/^(float|float32)$/.test(type)) v = dv.getFloat32(p, little); else if (/^(double|float64)$/.test(type)) v = dv.getFloat64(p, little);
      else if (/^u/.test(type)) v = s === 1 ? dv.getUint8(p) : s === 2 ? dv.getUint16(p, little) : dv.getUint32(p, little);
      else v = s === 1 ? dv.getInt8(p) : s === 2 ? dv.getInt16(p, little) : dv.getInt32(p, little);
      p += s; return v;
    };
    try {
      for (const e of els) for (let i = 0; i < e.n; i++) {
        const row = {};
        for (const q of e.props) if (q.list) { const n = get(q.list), a = []; for (let k = 0; k < n; k++) a.push(get(q.type)); row[q.name] = a; } else row[q.name] = get(q.type);
        if (e.name === 'vertex') V.push(row.x, row.y, row.z);
        if (e.name === 'face') { const a = row.vertex_indices || row.vertex_index; if (a && a.length >= 3) for (const t of polygonTris(V, a)) T.push(...t); }
        if (e.name === 'tristrips' && row.vertex_indices) { const a = row.vertex_indices; let k0 = 0; for (let k = 2; k < a.length; k++) { if (a[k] < 0) { k0 = k + 1; k += 2; continue; } const odd = (k - k0) & 1; T.push(a[k - 2 + odd], a[k - 1 - odd], a[k]); } }
      }
    } catch (err) { if (!(err instanceof RangeError)) throw err; }
    if (!T.length) TR.fail('This PLY file holds points only, with no triangles between them.', 'Turn the scan into a surface first.');
    return { list: [{ name: '', V: Float64Array.from(V), T: Uint32Array.from(T) }], notes: [] };
  }

  /* ---------- zip (3MF): central directory, stored and deflated entries ---------- */
  async function inflateRaw(u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); }
  async function unzip(u8, want) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = {};
    let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) TR.fail('This file is damaged: its table of contents is missing.', 'Download or export it again.');
    let n = dv.getUint16(e + 10, true), p = dv.getUint32(e + 16, true);
    if (p === 0xffffffff || n === 0xffff) { let q = e - 20; if (dv.getUint32(q, true) === 0x07064b50) { q = Number(dv.getBigUint64(q + 8, true)); n = Number(dv.getBigUint64(q + 32, true)); p = Number(dv.getBigUint64(q + 48, true)); } }
    for (let i = 0; i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
      const how = dv.getUint16(p + 10, true), ln = dv.getUint16(p + 28, true), lx = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true), name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + ln));
      let size = dv.getUint32(p + 20, true), at = dv.getUint32(p + 42, true);
      if (size === 0xffffffff || at === 0xffffffff) { // zip64 sizes sit in the extra field
        let x = p + 46 + ln; const stop = x + lx;
        while (x < stop) { const id = dv.getUint16(x, true), l = dv.getUint16(x + 2, true); if (id === 1) { let y = x + 4; if (dv.getUint32(p + 24, true) === 0xffffffff) y += 8; if (size === 0xffffffff) { size = Number(dv.getBigUint64(y, true)); y += 8; } if (at === 0xffffffff) at = Number(dv.getBigUint64(y, true)); } x += 4 + l; }
      }
      if (want.test(name)) { const d = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true), raw = u8.subarray(d, d + size); out[name.replace(/^\//, '')] = how === 0 ? raw : await inflateRaw(raw); }
      p += 46 + ln + lx + lc;
    }
    return out;
  }
  const attrs = (s) => { const o = {}; for (const m of s.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"|([\w:.-]+)\s*=\s*'([^']*)'/g)) o[(m[1] || m[3]).replace(/^.*:/, '')] = (m[2] !== undefined ? m[2] : m[4]).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); return o; };
  async function read3MF(u8) {
    const files = await unzip(u8, /\.model$/i), docs = {}, names = Object.keys(files);
    if (!names.length) TR.fail('There is no 3D model inside this 3MF file.', 'Export it again from the slicer or CAD program.');
    for (const k of names) {
      const objs = new Map(), items = [], mats = new Map(), text = toText(files[k]); let cur = null, unit = 'millimeter', matId = null, m;
      const re = /<(\/?)(?:[\w-]+:)?(model|object|vertex|triangle|component|item|basematerials|base|colorgroup|color)\b([^>]*)>/g;
      while ((m = re.exec(text))) {
        const tag = m[2];
        if (m[1]) { if (tag === 'object') cur = null; continue; }
        if (tag === 'vertex' && cur) { const a = attrs(m[3]); cur.V.push(+a.x, +a.y, +a.z); continue; }
        if (tag === 'triangle' && cur) { const a = attrs(m[3]); cur.T.push(+a.v1, +a.v2, +a.v3); continue; }
        const a = attrs(m[3]);
        if (tag === 'model') unit = a.unit || unit;
        else if (tag === 'object') { cur = { id: a.id, name: a.name || '', type: a.type || 'model', pid: a.pid, pi: +a.pindex || 0, V: [], T: [], kids: [] }; objs.set(a.id, cur); }
        else if (tag === 'component' && cur) cur.kids.push({ id: a.objectid, tf: a.transform, path: a.path });
        else if (tag === 'item') items.push({ id: a.objectid, tf: a.transform, path: a.path, printable: a.printable });
        else if (tag === 'basematerials' || tag === 'colorgroup') mats.set((matId = a.id), []);
        else if (tag === 'base' && matId) mats.get(matId).push(a.displaycolor); else if (tag === 'color' && matId) mats.get(matId).push(a.color);
      }
      docs[k] = { objs, items, mats, unit };
    }
    const root = names.find((n) => /^3D\/3dmodel\.model$/i.test(n)) || names.find((n) => docs[n].items.length) || names[0], list = [];
    const M = (t) => (t ? t.trim().split(/\s+/).map(Number) : [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]); // rows, points multiply from the left
    const times = (a, b) => { const o = []; for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) o.push(a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j] + (i === 3 ? b[9 + j] : 0)); return o; };
    const put = (file, id, tf, name, depth) => {
      const d = docs[file], o = d && d.objs.get(id); if (!o || depth > 20 || /support/i.test(o.type)) return;
      const nm = o.name || name;
      if (o.T.length) {
        const V = new Float64Array(o.V.length); for (let i = 0; i < V.length; i += 3) for (let k = 0; k < 3; k++) V[i + k] = o.V[i] * tf[k] + o.V[i + 1] * tf[3 + k] + o.V[i + 2] * tf[6 + k] + tf[9 + k];
        const c = o.pid && d.mats.get(o.pid), col = c && c[o.pi];
        list.push({ name: nm, color: col ? col.slice(0, 7).toLowerCase() : null, V, T: Uint32Array.from(o.T), scale: UNIT[docs[root].unit] || 1e-3 });
      }
      for (const q of o.kids) put(q.path ? q.path.replace(/^\//, '') : file, q.id, times(M(q.tf), tf), nm, depth + 1);
    };
    const items = docs[root].items.length ? docs[root].items : [...docs[root].objs.keys()].map((id) => ({ id }));
    for (const it of items) put(it.path ? it.path.replace(/^\//, '') : root, it.id, M(it.tf), '', 0);
    if (!list.length) TR.fail('This 3MF file has no triangles in it.', 'Export it again from the slicer or CAD program.');
    return { list, notes: [], known: true };
  }

  /* triangles in file units -> asset with bodies in metres */
  async function fromTriangles(name, format, r, o) {
    const unit = UNIT[o.unit || 'mm'] || 1e-3, base = stem(name), bodies = [], notes = r.notes.slice(), closedAll = [];
    for (const it of r.list) {
      const k = it.scale || unit, V = Float64Array.from(it.V, (x) => x * k), g = TR.geom.tessellationFromTriangles(V, it.T, { angle: o.angle });
      for (const n of g.notes) if (!notes.includes(n)) notes.push(n);
      closedAll.push(g.watertight);
      g.bodies.forEach((b, i) => bodies.push({ name: (it.name || base) + (g.bodies.length > 1 ? ' ' + (i + 1) : ''), color: it.color || null, geom: b }));
      if (o.tick) await o.tick();
    }
    numberNames(bodies);
    if (!r.known && !o.unit) notes.push('This file doesn’t say its unit, so it was read in millimetres.');
    return { kind: 'file', name: base, format, unit: r.known ? null : o.unit || 'mm', bodies, notes };
  }
  function numberNames(list) { const seen = {}, nth = {}; for (const b of list) seen[b.name] = (seen[b.name] || 0) + 1; for (const b of list) if (seen[b.name] > 1) { const n = b.name; nth[n] = (nth[n] || 0) + 1; b.name = n + ' ' + nth[n]; } }

  /* =====================================================================================
     Projects
     ===================================================================================== */
  const ARR = { Float64Array, Float32Array, Uint32Array, Int32Array, Uint16Array, Int16Array, Uint8Array, Int8Array };
  function b64(u8) { if (typeof Buffer === 'function') return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64'); let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); }
  function unb64(t) { if (typeof Buffer === 'function') return Uint8Array.from(Buffer.from(t, 'base64')); const s = atob(t), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  IO.pack = function pack(o) {
    if (ArrayBuffer.isView(o)) return { $: o.constructor.name, d: b64(new Uint8Array(o.buffer, o.byteOffset, o.byteLength)) };
    if (Array.isArray(o)) return o.map(pack);
    if (o && typeof o === 'object') { const q = {}; for (const k of Object.keys(o)) if (typeof o[k] !== 'function') q[k] = pack(o[k]); return q; }
    return o;
  };
  IO.unpack = function unpack(o) {
    if (Array.isArray(o)) return o.map(unpack);
    if (o && typeof o === 'object') { if (o.$ && ARR[o.$] && typeof o.d === 'string') return new ARR[o.$](unb64(o.d).buffer); const q = {}; for (const k of Object.keys(o)) q[k] = unpack(o[k]); return q; }
    return o;
  };
  IO.saveProject = function (doc, assets) {
    const used = new Set(doc.parts.map((p) => p.src && p.src.asset)), a = {};
    if (doc.quick) JSON.stringify(doc.quick, (k, v) => { if (typeof v === 'string' && assets && assets[v]) used.add(v); return v; });
    for (const k of Object.keys(assets || {})) if (used.has(k)) a[k] = IO.pack(assets[k]);
    return JSON.stringify({ cribwork: 1, saved: new Date().toISOString(), doc, assets: a });
  };
  IO.loadProject = function (text) {
    let j; try { j = JSON.parse(typeof text === 'string' ? text : toText(toBytes(text))); } catch (e) { TR.fail('This project file can’t be read. It may have been cut short.', 'Try an earlier copy.'); }
    if (!j || !(j.doc || j.app === 'cribwork' || j.app === 'trestle')) TR.fail('This isn’t a Cribwork project.', 'Choose a file ending in .cribwork.');
    if ((j.cribwork || j.trestle) > 1) TR.fail('This project was saved by a newer version of Cribwork.', 'Reload the page to get the newest version, then open it again.');
    const doc = tidyDoc(j.doc || j), assets = IO.unpack(j.assets || {}), warnings = [];
    for (const p of doc.parts) if (p.src && p.src.asset && !assets[p.src.asset]) warnings.push('The imported geometry of “' + p.name + '” isn’t in this file. Import it again.');
    return { doc, assets, warnings };
  };
  /* fill in anything an older or hand-made file leaves out */
  function tidyDoc(d) {
    const base = S.newDoc(d.name), fill = (o, def) => { if (def) for (const [k, v] of Object.entries(S.defaults(def))) if (o[k] === undefined) o[k] = v; return o; };
    for (const k of Object.keys(base)) if (d[k] == null) d[k] = base[k];
    if (!Array.isArray(d.mesh.locals)) d.mesh.locals = [];
    fill(d.mesh, S.mesh);
    for (const p of d.parts) { if (!p.id) p.id = TR.uid('p'); if (!p.place) p.place = { t: [0, 0, 0], r: [0, 0, 0] }; fill(p, S.part); }
    for (const m of d.materials) fill(m, S.material);
    for (const c of d.connections) fill(c, S.connection && S.connection[c.kind]);
    for (const a of d.analyses) {
      a.set = fill(a.set || {}, S.analysis[a.type]); a.loads = a.loads || []; a.results = a.results || [];
      for (const l of a.loads) fill(l, S.load[l.kind]);
      for (const r of a.results) fill(r, S.result[r.kind]);
    }
    return d;
  }

  /* =====================================================================================
     Opening anything
     ===================================================================================== */
  /* where the CAD reader's files are; change these if the page is laid out differently. The second entry is the same program as base64 inside a script, tried when the first can't be fetched. */
  IO.cad = { script: '../vendor/occt-import-js.js', bytes: ['../vendor/occt-import-js.wasm', '../vendor/occt-import-js.wasm.js'] };
  async function cadReady() {
    if (TR.step.loaded) return;
    const base = globalThis.TR_JS || (globalThis.location ? new URL('js/', globalThis.location.href).href : ''), at = (u) => (base ? new URL(u, base).href : u);
    await TR.step.load(async () => {
      for (const u of IO.cad.bytes) try { const r = await fetch(at(u)); if (r.ok) return await r.arrayBuffer(); } catch (e) { /* try the next form */ }
      /* some hosts serve scripts but refuse fetch: load the script copy instead */
      if (typeof importScripts === 'function') try { importScripts(at(IO.cad.bytes[1])); if (globalThis.OCCT_WASM) { const t = globalThis.OCCT_WASM; delete globalThis.OCCT_WASM; return t; } } catch (e) { /* nothing left to try */ }
      TR.fail('The CAD reader couldn’t be downloaded.', 'Check your connection and try again.');
    }, { script: at(IO.cad.script) });
  }
  const readers = (IO.readers = {
    async project(name, u8) { return IO.loadProject(u8); },
    async stl(name, u8, o) { return fromTriangles(name, 'stl', readSTL(u8), o); },
    async obj(name, u8, o) { return fromTriangles(name, 'obj', readOBJ(u8), o); },
    async ply(name, u8, o) { return fromTriangles(name, 'ply', readPLY(u8), o); },
    async '3mf'(name, u8, o) { return fromTriangles(name, '3mf', await read3MF(u8), o); },
    async step(name, u8, o, format) { if (o.progress) o.progress({ phase: 'read', pct: 0.1, text: 'Reading the CAD file' }); await cadReady(); return TR.step.read(u8, { name, format: format || 'step', quality: o.quality }); },
    async iges(name, u8, o) { return readers.step(name, u8, o, 'iges'); },
    async brep(name, u8, o) { return readers.step(name, u8, o, 'brep'); },
    async apdl(name, u8, o) { return deck(TR.deckApdl, name, u8, o); },
    async k(name, u8, o) { return deck(TR.deckK, name, u8, o); }
  });
  async function deck(D, name, u8, o) {
    if (!D || !D.read) TR.fail('This kind of deck can’t be opened in this copy of Cribwork.', 'Open it as Abaqus .inp or Nastran .bdf instead.');
    return D.read(toText(u8), Object.assign({}, o, { name }));
  }
  IO.read = async function (name, bytes, o) {
    o = o || {};
    const u8 = toBytes(bytes);
    if (!u8.length) TR.fail('“' + name + '” is empty.', 'Choose another file.');
    const kind = o.format || IO.sniff(name, u8);
    if (!kind || !readers[kind]) TR.fail('“' + name + '” isn’t a kind of file Cribwork can open.', 'It opens STEP, IGES, STL, OBJ, 3MF, PLY, and meshes from .inp, .cdb, .bdf, .k, .msh and .vtk files.');
    const r = await readers[kind](name, u8, o);
    if (r.doc || r.parts) { r.warnings = r.warnings || []; r.format = kind; return r; }
    return pack2(r);
  };
  /* geometry asset -> what the interface adds to the project */
  function pack2(asset) {
    const notes = asset.notes || []; delete asset.notes;
    const parts = asset.bodies.map((b, i) => { const g = b.geom || b; return { name: b.name || asset.name + (asset.bodies.length > 1 ? ' ' + (i + 1) : ''), kind: g.kind, body: i, type: asset.kind === 'mesh' ? 'mesh' : 'file', color: b.color || null }; });
    return { key: TR.uid('f'), asset, parts, warnings: notes, format: asset.format };
  }

  /* =====================================================================================
     Writing triangles
     ===================================================================================== */
  IO.stl = function (V, T, o) {
    o = o || {};
    const k = 1 / (UNIT[o.unit || 'mm'] || 1e-3), nt = T.length / 3, P = (i) => [V[3 * i] * k, V[3 * i + 1] * k, V[3 * i + 2] * k];
    const facet = (t) => { const a = P(T[3 * t]), b = P(T[3 * t + 1]), c = P(T[3 * t + 2]), n = cross(sub(b, a), sub(c, a)), l = len(n) || 1; return [mul(n, 1 / l), a, b, c]; };
    if (o.ascii) {
      const nm = String(o.name || 'part').replace(/[^\w .-]/g, '_'), L = ['solid ' + nm], e = (p) => p.map((x) => x.toExponential(8)).join(' ');
      for (let t = 0; t < nt; t++) { const f = facet(t); L.push('  facet normal ' + e(f[0]), '    outer loop', '      vertex ' + e(f[1]), '      vertex ' + e(f[2]), '      vertex ' + e(f[3]), '    endloop', '  endfacet'); }
      L.push('endsolid ' + nm, ''); return L.join('\n');
    }
    const u8 = new Uint8Array(84 + 50 * nt), dv = new DataView(u8.buffer), head = ('Cribwork, units ' + (o.unit || 'mm')).slice(0, 79);
    for (let i = 0; i < head.length; i++) u8[i] = head.charCodeAt(i) & 127;
    dv.setUint32(80, nt, true);
    for (let t = 0; t < nt; t++) facet(t).forEach((p, i) => p.forEach((x, j) => dv.setFloat32(84 + 50 * t + 12 * i + 4 * j, x, true)));
    return u8;
  };
  /* the parts of a project; o.parts limits it to some ids, o.V/o.T write that surface instead */
  IO.writeSTL = function (doc, geom, mesh, result, res, o) {
    o = o || {};
    const unit = o.unit || { m: 'm', in: 'in', inksi: 'in', ft: 'ft' }[doc && doc.units] || 'mm';
    if (o.V && o.T) return IO.stl(o.V, o.T, { unit, name: doc && doc.name, ascii: o.ascii });
    const gs = geom.parts.filter((g) => g.T.length && (!o.parts || o.parts.includes(g.id)));
    if (!gs.length) TR.fail('There are no solid or sheet parts to write.', 'Add a part first.');
    const V = new Float64Array(gs.reduce((s, g) => s + g.V.length, 0)), T = new Uint32Array(gs.reduce((s, g) => s + g.T.length, 0)); let v = 0, t = 0;
    for (const g of gs) { V.set(g.V, v); for (let i = 0; i < g.T.length; i++) T[t + i] = g.T[i] + v / 3; v += g.V.length; t += g.T.length; }
    return IO.stl(V, T, { unit, name: doc.name, ascii: o.ascii });
  };

  IO._ = { toBytes, toText, stem, attrs, unzip, numberNames, pack2, readers, UNIT };
})();

/* =====================================================================================
   Meshes and solver decks: Abaqus .inp, Nastran .bdf, Gmsh .msh, VTK legacy, and writing .inp and .bdf.
   Every reader fills one plain model `m`, and build() turns that into a project.

   m = { X:[3n] in file units, ids:[n], els:[{id, t: TR.ET key, n:[node index], g: group key, flat?}], groups: Map(key -> {name, mat, thick, flat, sec, dims, up, order}),
         nsets:[{name, nodes, hidden?, kind?}], fsets:[{name, sides:[[element index, side]] , hidden?}], mats:[material], steps:[{name, type, set, loads:[fn(scopeOf) -> load|null]}],
         links:[fn(scopeOf) -> connection|null], warn:[text] }
   ===================================================================================== */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, IO = TR.io, { toText, stem, readers, UNIT } = IO._;
  const { add, sub, mul, dot, cross, len, unit } = TR.v3;
  const plural = (n, a, b) => n + ' ' + (n === 1 ? a : b || a + 's');
  /* solver decks carry no units. Each system turns the deck's numbers into SI. */
  const SYS = {
    mm: { text: 'mm, N, MPa and tonnes', L: 1e-3, F: 1, P: 1e6, rho: 1e12, T: 273.15, dT: 1, k: 1, cp: 1e-6 },
    m: { text: 'metres, newtons, pascals and kilograms', L: 1, F: 1, P: 1, rho: 1, T: 273.15, dT: 1, k: 1, cp: 1 },
    in: { text: 'inches, pounds-force and psi', L: 0.0254, F: 4.4482216152605, P: 6894.757293168, rho: 1.0686895e7, T: 255.372222, dT: 1 / 1.8, k: 8.00679, cp: 6.4516e-4 * 1.8 }
  };
  /* structural metals sit near 2e5 MPa, 2e11 Pa or 3e7 psi, so the stiffest material tells the systems apart */
  const guess = (E) => (!(E > 0) ? 'mm' : E > 1e9 ? 'm' : E > 2e6 ? 'in' : 'mm');
  const newMat = (id, name, U, r) => Object.assign(S.defaults(S.material), { id, name, Sy: 0, Su: 0, rho: r.rho ? r.rho * U.rho : 7850 }, r.over);

  /* elements that came in inside out are turned round */
  const TURN = { tet4: [0, 2, 1, 3], tet10: [0, 2, 1, 3, 6, 5, 4, 7, 9, 8], hex8: [4, 5, 6, 7, 0, 1, 2, 3], hex20: [4, 5, 6, 7, 0, 1, 2, 3, 12, 13, 14, 15, 8, 9, 10, 11, 16, 17, 18, 19], wedge6: [3, 4, 5, 0, 1, 2], wedge15: [3, 4, 5, 0, 1, 2, 9, 10, 11, 6, 7, 8, 12, 13, 14], pyr5: [0, 3, 2, 1, 4], pyr13: [0, 3, 2, 1, 4, 8, 7, 6, 5, 9, 12, 11, 10] };
  function insideOut(X, t, n) {
    const E = TR.ET[t], P = (i) => [X[3 * n[i]], X[3 * n[i] + 1], X[3 * n[i] + 2]], c = [0, 0, 0]; let v = 0;
    for (let i = 0; i < E.nc; i++) { const p = P(i); for (let k = 0; k < 3; k++) c[k] += p[k] / E.nc; }
    for (const f of E.faces) { const m = E.order === 2 ? f.length / 2 : f.length; for (let i = 1; i + 1 < m; i++) v += dot(sub(P(f[0]), c), cross(sub(P(f[i]), c), sub(P(f[i + 1]), c))); }
    return v < 0;
  }

  function build(name, m, U, o) {
    const doc = S.newDoc(stem(name)), warnings = m.warn, X = m.X.map((x) => x * U.L);
    if (!m.els.length) TR.fail('There are no elements in “' + name + '” that can be read.', 'Export the mesh with its elements, not just points.');
    doc.units = { [SYS.in.L]: 'in', 1: 'm' }[U.L] || 'mm';
    /* one body per group and dimension */
    const bodies = new Map(); let turned = 0;
    m.els.forEach((e, i) => {
      const dim = TR.ET[e.t].dim, key = e.g + '|' + dim;
      if (dim === 3 && insideOut(X, e.t, e.n)) { const n = e.n; e.n = TURN[e.t].map((k) => n[k]); e.was = true; turned++; }
      let b = bodies.get(key); if (!b) bodies.set(key, (b = { g: m.groups.get(e.g) || {}, dim, at: new Map(), X: [], ids: [], blocks: new Map(), el: [] })); // el: element index -> local number
      let l = b.blocks.get(e.t); if (!l) b.blocks.set(e.t, (l = { type: e.t, conn: [], el: [] }));
      for (const n of e.n) { let q = b.at.get(n); if (q === undefined) { q = b.ids.length; b.at.set(n, q); b.ids.push(n); b.X.push(X[3 * n], X[3 * n + 1], X[3 * n + 2]); } l.conn.push(q); }
      l.el.push(i);
    });
    if (turned) warnings.push(plural(turned, 'element') + ' came in inside out and ' + (turned === 1 ? 'was' : 'were') + ' turned round.');
    const list = [...bodies.values()], home = new Map();
    list.forEach((b, bi) => { let k = 0; b.blocks = [...b.blocks.values()]; for (const l of b.blocks) for (const i of l.el) home.set(i, [bi, k++]); b.nodeSets = []; b.facetSets = []; });
    m.nsets.forEach((s, i) => { for (const b of list) { const q = []; for (const n of s.nodes) { const k = b.at.get(n); if (k !== undefined) q.push(k); } if (q.length) b.nodeSets.push({ name: 'n' + i, nodes: q, kind: s.kind }); } });
    m.fsets.forEach((s, i) => { const by = new Map(); for (const [e, side] of s.sides) { const h = home.get(e); if (!h) continue; if (!by.has(h[0])) by.set(h[0], []); by.get(h[0]).push([h[1], m.els[e].was ? turnedSide(m.els[e].t, side) : side]); } for (const [bi, l] of by) list[bi].facetSets.push({ name: 'f' + i, list: l }); });
    const used = {}, nameOf = (b) => { const n = b.g.name || stem(name); used[n] = (used[n] || 0) + 1; return used[n] > 1 ? n + ' ' + used[n] : n; };
    const { asset, sets } = TR.femAsset(stem(name), list.map((b) => ({ name: nameOf(b), X: b.X, blocks: b.blocks.map((l) => ({ type: l.type, conn: l.conn })), ids: b.ids, nodeSets: b.nodeSets, facetSets: b.facetSets })), { shared: list.length > 1 });
    const key = TR.uid('f');
    if (m.mats.length) doc.materials = m.mats;
    const matOf = (q) => (q && doc.materials.find((x) => x.name.toLowerCase() === String(q).toLowerCase() || x.id === q)) || doc.materials[0];
    doc.parts = list.map((b, i) => {
      const g = b.g, p = S.newPart(['', 'line', 'surface', 'solid'][b.dim], { type: 'mesh', asset: key, body: i }, { name: asset.bodies[i].name, mat: matOf(g.mat).id });
      if (b.dim === 2) { if (g.thick) p.thick = g.thick * U.L; const flat = m.els[b.blocks[0].el[0]].flat; if (flat) p.flat = flat; }
      if (b.dim === 1 && g.sec) { p.sec = g.sec; p.dims = g.dims.map((x, k) => [x * (g.sec === 'user' ? U.L ** (k ? 4 : 2) : U.L)]); if (g.up) p.up = g.up; }
      return p;
    });
    if (list.some((b) => b.dim === 2 && !b.g.thick && !doc.parts[list.indexOf(b)].flat.startsWith('p'))) warnings.push('The file gives no thickness for its shells. Set it on each sheet part.');
    /* sets -> scopes. A set can touch several bodies; the kind most of it has wins */
    const scopes = new Map();
    for (const s of sets) { let e = scopes.get(s.name); if (!e) scopes.set(s.name, (e = {})); const l = (e[s.kind] = e[s.kind] || []); for (const id of s.ids) l.push([doc.parts[s.body].id, id]); }
    const scopeOf = (k) => { const e = scopes.get(k); if (!e) return null; for (const kind of ['face', 'body', 'edge', 'vertex']) if (e[kind]) return { kind, items: e[kind] }; return null; };
    m.nsets.forEach((s, i) => { s.key = 'n' + i; if (!s.hidden) { const q = scopeOf(s.key); if (q) doc.named.push({ id: TR.uid('n'), name: s.name, scope: q }); } });
    m.fsets.forEach((s, i) => { s.key = 'f' + i; if (!s.hidden) { const q = scopeOf(s.key); if (q) doc.named.push({ id: TR.uid('n'), name: s.name, scope: q }); } });
    for (const e of m.elsets || []) { const ps = new Set(); for (const i of e.els) { const h = home.get(i); if (h) ps.add(h[0]); } const whole = [...ps].filter((bi) => { let n = 0; for (const i of e.els) { const h = home.get(i); if (h && h[0] === bi) n++; } return n === list[bi].blocks.reduce((q, l) => q + l.el.length, 0); }); if (whole.length && whole.length === ps.size && list.length > 1) doc.named.push({ id: TR.uid('n'), name: e.name, scope: { kind: 'body', items: whole.map((bi) => [doc.parts[bi].id, 0]) } }); }
    const ctx = { scope: (s) => (s ? scopeOf(s.key) : null), partsOf: (els) => { const ps = new Set(els.map((i) => home.get(i)).filter(Boolean).map((h) => h[0])); return { kind: 'body', items: [...ps].map((bi) => [doc.parts[bi].id, 0]) }; } };
    for (const f of m.links || []) { const c = f(ctx); if (c) doc.connections.push(c); }
    for (const st of m.steps) {
      const a = S.newAnalysis(st.type, { name: st.name || S.analysis[st.type].label }); Object.assign(a.set, st.set);
      let lost = 0; for (const f of st.loads) { const l = f(ctx); if (l) for (const q of [].concat(l)) a.loads.push(q); else lost++; }
      if (lost) warnings.push(plural(lost, 'load or support', 'loads or supports') + ' in “' + a.name + '” sit on nodes that belong to no element here and were left out.');
      a.results.push(S.newResult('deform')); if (st.type === 'static') a.results.push(S.newResult('vonMises'));
      doc.analyses.push(a);
    }
    void o;
    return { doc, assets: { [key]: asset }, warnings };
  }
  /* the same physical side after TURN: match by its set of corners */
  function turnedSide(t, side) { const E = TR.ET[t], m = (f) => f.slice(0, E.order === 2 ? f.length / 2 : f.length), want = m(E.faces[side]).sort((a, b) => a - b).join(); return E.faces.findIndex((f) => m(f).map((k) => TURN[t][k]).sort((a, b) => a - b).join() === want); }
  /* element sides whose corners are a given list; for formats that describe loads by nodes */
  function sideFinder(els) {
    let map = null;
    return (corners) => {
      if (!map) { map = new Map(); els.forEach((e, i) => { const E = TR.ET[e.t]; if (E.dim === 3) E.faces.forEach((f, s) => map.set(f.slice(0, E.order === 2 ? f.length / 2 : f.length).map((k) => e.n[k]).sort((a, b) => a - b).join(), [i, s])); else if (E.dim === 2) map.set(e.n.slice(0, E.nc).sort((a, b) => a - b).join(), [i, 0]); }); }
      return map.get(corners.slice().sort((a, b) => a - b).join());
    };
  }
  const blank = () => ({ X: [], ids: [], els: [], groups: new Map(), nsets: [], fsets: [], elsets: [], mats: [], steps: [], links: [], warn: [] });
  /* loads shared by the deck readers. set = an entry of nsets or fsets */
  const zero = (x) => Math.abs(x) < 1e-300;
  function support(set, c, U, label) { // c = six values or null = free
    return (ctx) => {
      const sc = ctx.scope(set); if (!sc) return null;
      const t = c.slice(0, 3), r = c.slice(3), out = [], nm = label ? { name: label } : {};
      if (t.every((x) => x !== null && zero(x)) && (r.every((x) => x !== null) || r.every((x) => x === null))) {
        if (r.every((x) => x === null)) out.push(S.newLoad('disp', { scope: sc, ux: 0, uy: 0, uz: 0, ...nm })); else out.push(S.newLoad('fixed', { scope: sc, ...nm }));
      } else {
        if (t.some((x) => x !== null)) out.push(S.newLoad('disp', { scope: sc, ux: t[0] === null ? null : t[0] * U.L, uy: t[1] === null ? null : t[1] * U.L, uz: t[2] === null ? null : t[2] * U.L, ...nm }));
        if (r.some((x) => x !== null)) out.push(S.newLoad('fixedRot', { scope: sc, rx: r[0] !== null, ry: r[1] !== null, rz: r[2] !== null }));
      }
      return out.length ? out : [];
    };
  }
  const push = (kind, set, v, k, label) => (ctx) => { const sc = ctx.scope(set); return sc ? S.newLoad(kind, { scope: sc, by: 'comp', x: v[0] * k, y: v[1] * k, z: v[2] * k, ...(label ? { name: label } : {}) }) : null; };
  const press = (set, p, U, label) => (ctx) => { const sc = ctx.scope(set); return sc ? S.newLoad('pressure', { scope: sc, p: p * U.P, ...(label ? { name: label } : {}) }) : null; };
  function weight(g, U) { const a = mul(g, U.L), l = len(a); return () => (Math.abs(l - TR.g0) < 0.02 * TR.g0 ? S.newLoad('gravity', { dir: mul(a, 1 / l) }) : S.newLoad('accel', { by: 'comp', x: -a[0], y: -a[1], z: -a[2] })); } // pulling down at g is the same as accelerating up at g

  /* =====================================================================================
     Abaqus .inp
     ===================================================================================== */
  function abaqusType(t) {
    const T = t.toUpperCase().replace(/^DC(?=[A-Z0-9])/, 'C').replace(/^C3D/, 'C3D'); let q;
    if ((q = /^C3D(\d+)/.exec(T))) return { t: { 4: 'tet4', 10: 'tet10', 8: 'hex8', 20: 'hex20', 6: 'wedge6', 15: 'wedge15', 5: 'pyr5', 13: 'pyr13' }[q[1]], n: +q[1] };
    if ((q = /^(CPS|CPE|CPEG|CAX|C2D)(\d)/.exec(T)) || (q = /^(C)2D(\d)/.exec(T))) return { t: { 3: 'tri3', 4: 'quad4', 6: 'tri6', 8: 'quad8' }[q[2]], n: +q[2], flat: /^CPS|^C2D/.test(T) ? 'pstress' : /^CAX/.test(T) ? 'axi' : 'pstrain' };
    if ((q = /^(?:S|M3D|SC|STRI|SFM3D|R3D|DS)(\d+)/.exec(T))) { const n = +q[1] === 65 ? 6 : +q[1]; return T.startsWith('R3D') ? null : { t: n === 3 || n === 6 ? 'shl3' : n === 4 || n === 8 || n === 9 ? 'shl4' : null, n, drop: n === 6 || n >= 8 }; }
    if (/^(B21|B23|B31|B33|T2D2|T3D2|PIPE21|PIPE31)/.test(T)) return { t: 'beam2', n: 2 };
    if (/^(B22|B32|T3D3|T2D3|PIPE32)/.test(T)) return { t: 'beam2', n: 3, split: true };
    return null;
  }
  readers.abaqus = async function (name, u8, o) {
    /* 1. lines -> cards {key, opt, rows, no} with comments out and continued keyword lines joined */
    const cards = []; let cur = null;
    const eat = async (text, depth) => {
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i]; if (/^\s*\*\*/.test(s) || !s.trim()) continue;
        if (/^\s*\*/.test(s)) {
          while (/,\s*$/.test(s) && i + 1 < lines.length && !/^\s*\*/.test(lines[i + 1])) s += lines[++i];
          const w = s.trim().slice(1).split(','), opt = {};
          for (const q of w.slice(1)) { const k = q.indexOf('='); if (q.trim()) opt[(k < 0 ? q : q.slice(0, k)).trim().toUpperCase().replace(/\s+/g, ' ')] = k < 0 ? true : q.slice(k + 1).trim().replace(/^"|"$/g, ''); }
          cur = { key: w[0].trim().toUpperCase().replace(/\s+/g, ' '), opt, rows: [] };
          if (cur.key === 'INCLUDE') { const f = opt.INPUT; if (o.include && depth < 8) await eat(await o.include(f), depth + 1); else m.warn.push('The deck pulls in “' + f + '”, which isn’t part of this file. Paste it in and open the deck again.'); continue; }
          cards.push(cur);
        } else if (cur) cur.rows.push(s.split(',').map((x) => x.trim()));
      }
    };
    const m = blank(); await eat(toText(u8), 0);
    /* 2. parts, instances, steps */
    const space = () => ({ nodes: new Map(), order: [], els: [], nsets: new Map(), elsets: new Map(), surfs: new Map(), secs: [] });
    const root = space(), parts = new Map(), insts = [], mats = [], steps = [], skipped = new Set(), ties = [], pairs = [], inter = new Map(), base = []; let here = root, mat = null, step = null, inst = null, lastInter = null;
    const num = (x) => { const v = parseFloat(String(x).replace(/[dD](?=[+-]?\d)/, 'e')); return isFinite(v) ? v : 0; }, isNum = (x) => /^[+-]?[\d.]/.test(x);
    const into = (map, n, items) => { const k = n.toUpperCase(); let e = map.get(k); if (!e) map.set(k, (e = { name: n, items: [] })); for (const x of items) e.items.push(x); };
    const listOf = (c) => { const out = []; if (c.opt.GENERATE) { for (const r of c.rows) { const a = num(r[0]), b = num(r[1]), s = num(r[2]) || 1; for (let i = a; i <= b; i += s) out.push(i); } } else for (const r of c.rows) for (const x of r) if (x) out.push(isNum(x) ? parseInt(x, 10) : x); return out; };
    for (const c of cards) {
      const O = c.opt, K = c.key;
      if (K === 'PART') { here = space(); here.name = O.NAME; parts.set(O.NAME.toUpperCase(), here); }
      else if (K === 'END PART' || K === 'ASSEMBLY' || K === 'END ASSEMBLY') here = root;
      else if (K === 'INSTANCE') { inst = { name: O.NAME, part: String(O.PART || '').toUpperCase(), rows: c.rows.map((r) => r.map(num)) }; insts.push(inst); if (!parts.has(inst.part)) { here = space(); parts.set((inst.part = 'inst ' + O.NAME.toUpperCase()), here); } }
      else if (K === 'END INSTANCE') { inst = null; here = root; }
      else if (K === 'NODE') { const ids = []; for (const r of c.rows) { const id = parseInt(r[0], 10); here.nodes.set(id, [num(r[1]), num(r[2]), num(r[3] || 0)]); ids.push(id); } if (O.NSET) into(here.nsets, O.NSET, ids); if (O.SYSTEM && O.SYSTEM !== 'R') m.warn.push('Nodes given in cylindrical or spherical coordinates were read as plain x, y, z.'); }
      else if (K === 'ELEMENT') {
        const T = abaqusType(O.TYPE || ''), ids = [];
        if (!T || !T.t) { skipped.add('elements of type ' + O.TYPE); continue; }
        let q = []; for (const r of c.rows) { for (const x of r) if (x) q.push(parseInt(x, 10)); while (q.length > T.n) { const e = q.splice(0, T.n + 1); here.els.push({ id: e[0], T, n: e.slice(1) }); ids.push(e[0]); } }
        if (T.drop) m.warn.push('Shells of type ' + O.TYPE + ' keep their corner nodes only.');
        if (O.ELSET) into(here.elsets, O.ELSET, ids);
      }
      else if (K === 'NSET' || K === 'ELSET') { const t = K === 'NSET' ? 'nsets' : 'elsets', to = here[t], l = listOf(c); into(to, O[K], O.INSTANCE ? l.map((x) => ({ inst: O.INSTANCE, x })) : l); }
      else if (K === 'SURFACE') into(here.surfs, O.NAME, c.rows.filter((r) => r[0]).map((r) => ({ x: isNum(r[0]) ? parseInt(r[0], 10) : r[0], side: (r[1] || '').toUpperCase(), node: String(O.TYPE).toUpperCase() === 'NODE' })));
      else if (/^(SOLID|SHELL|SHELL GENERAL|MEMBRANE|BEAM|BEAM GENERAL) SECTION$/.test(K)) here.secs.push({ K, elset: O.ELSET, mat: O.MATERIAL, sec: String(O.SECTION || '').toUpperCase(), rows: c.rows });
      else if (K === 'MATERIAL') mats.push((mat = { name: O.NAME, r: {} }));
      else if (mat && ['ELASTIC', 'DENSITY', 'EXPANSION', 'PLASTIC', 'CONDUCTIVITY', 'SPECIFIC HEAT', 'HYPERELASTIC'].includes(K)) mat.r[K] = { opt: O, rows: c.rows.map((r) => r.map(num)), raw: c.rows };
      else if (K === 'STEP') { step = { name: O.NAME || 'Step ' + (steps.length + 1), nl: String(O.NLGEOM || 'NO').toUpperCase() !== 'NO' && O.NLGEOM !== undefined, type: null, cards: [], set: {} }; steps.push(step); mat = null; }
      else if (K === 'END STEP') step = null;
      else if (step && /^(STATIC|FREQUENCY|HEAT TRANSFER|BUCKLE|DYNAMIC|STEADY STATE DYNAMICS|VISCO|COUPLED TEMPERATURE-DISPLACEMENT)$/.test(K)) { step.type = K; step.rows = c.rows; }
      else if (['BOUNDARY', 'CLOAD', 'DLOAD', 'DSLOAD'].includes(K)) (step ? step.cards : base).push(c);
      else if (K === 'TIE') ties.push(...c.rows.map((r) => ({ a: r[1], b: r[0], name: O.NAME })));
      else if (K === 'CONTACT PAIR') pairs.push(...c.rows.map((r) => ({ a: r[1], b: r[0], i: O.INTERACTION })));
      else if (K === 'SURFACE INTERACTION') inter.set(O.NAME.toUpperCase(), (lastInter = { mu: 0 }));
      else if (K === 'FRICTION' && lastInter) lastInter.mu = num((c.rows[0] || [])[0]);
      else if (!/^(HEADING|PREPRINT|RESTART|OUTPUT|NODE OUTPUT|ELEMENT OUTPUT|CONTACT OUTPUT|NODE PRINT|EL PRINT|NODE FILE|EL FILE|FILE FORMAT|MONITOR|SURFACE BEHAVIOR|TRANSVERSE SHEAR STIFFNESS|SYSTEM|CONTROLS|ENERGY OUTPUT|PHYSICAL CONSTANTS|DEPVAR)$/.test(K)) skipped.add('*' + K);
    }
    /* 3. units from the stiffest material */
    let Emax = 0; for (const q of mats) if (q.r.ELASTIC) Emax = Math.max(Emax, ...q.r.ELASTIC.rows.map((r) => r[0] || 0));
    const sys = o.units && SYS[o.units] ? o.units : guess(Emax), U = SYS[sys];
    if (!o.units) m.warn.push('The deck doesn’t state its units. It was read as ' + U.text + '.');
    const tab = (rows, k, f, T) => { const r = rows.filter((x) => x.length > k); return r.length > 1 && r.every((x) => x.length > T) ? { tab: r.map((x) => [x[T] * U.dT + U.T, x[k] * f]).sort((a, b) => a[0] - b[0]) } : r.length ? r[0][k] * f : undefined; };
    m.mats = mats.map((q, i) => {
      const r = q.r, v = {}, set = (k, x) => { if (x !== undefined) v[k] = x; }, H = r.HYPERELASTIC, el = r.ELASTIC;
      if (el) { const t = String(el.opt.TYPE || 'ISOTROPIC').toUpperCase(); if (t === 'ISOTROPIC') { set('E', tab(el.rows, 0, U.P, 2)); set('nu', tab(el.rows, 1, 1, 2)); } else if (/^ENGINEERING/.test(t)) { const e = el.rows.flat(); v.ortho = [[e[0] * U.P, e[1] * U.P, e[2] * U.P, e[3], e[5], e[4], e[6] * U.P, e[8] * U.P, e[7] * U.P]]; v.E = e[0] * U.P; } else skipped.add('*ELASTIC, TYPE=' + t); }
      if (r.EXPANSION) set('alpha', tab(r.EXPANSION.rows, 0, 1 / U.dT, 1)); if (r.CONDUCTIVITY) set('k', tab(r.CONDUCTIVITY.rows, 0, U.k, 1)); if (r['SPECIFIC HEAT']) set('cp', tab(r['SPECIFIC HEAT'].rows, 0, U.cp, 1));
      if (r.PLASTIC) { const p = r.PLASTIC.rows.filter((x) => x.length > 1 && (x.length < 3 || x[2] === r.PLASTIC.rows[0][2])); const p0 = p.length ? p : r.PLASTIC.rows; v.Sy = p0[0][0] * U.P; if (p0.length > 1) { v.plastic = 'multi'; v.curve = p0.map((x) => [x[1] || 0, x[0] * U.P]); } else { v.plastic = 'bilinear'; v.Et = 0; } }
      if (H) { const c = H.rows[0] || [], t = ['NEO HOOKE', 'MOONEY-RIVLIN', 'YEOH'].find((k) => H.opt[k]); if (t === 'NEO HOOKE') Object.assign(v, { hyper: 'neo', hc: [[2 * c[0] * U.P]], d1: (c[1] || 0) / U.P }); else if (t === 'MOONEY-RIVLIN') Object.assign(v, { hyper: 'mr2', hc: [[c[0] * U.P], [c[1] * U.P]], d1: (c[2] || 0) / U.P }); else if (t === 'YEOH') Object.assign(v, { hyper: 'yeoh', hc: [[c[0] * U.P], [c[1] * U.P], [c[2] * U.P]], d1: (c[3] || 0) / U.P }); else skipped.add('*HYPERELASTIC of this kind'); }
      return newMat('m' + (i + 1), q.name, U, { rho: r.DENSITY && r.DENSITY.rows[0][0], over: v });
    });
    /* 4. every instance gets its own copy of the part's nodes and elements */
    const places = [{ name: '', p: root }]; for (const q of insts) places.push({ name: q.name, p: parts.get(q.part), rows: q.rows });
    if (!insts.length) for (const [k, p] of parts) places.push({ name: p.name || k, p });
    const at = new Map(), elAt = new Map(); // 'INST.id' -> index
    for (const q of places) {
      const t = q.rows && q.rows[0] ? q.rows[0].slice(0, 3) : [0, 0, 0], r = q.rows && q.rows[1], I = q.name.toUpperCase();
      const move = (p) => { let x = add(p, t); if (r && r.length >= 7) { const a = r.slice(0, 3), k = unit(sub(r.slice(3, 6), a)), th = (r[6] * Math.PI) / 180, w = sub(x, a), c = Math.cos(th); x = add(a, add(add(mul(w, c), mul(cross(k, w), Math.sin(th))), mul(k, dot(k, w) * (1 - c)))); } return x; };
      for (const [id, p] of q.p.nodes) { at.set(I + '.' + id, m.ids.length); m.ids.push(id); m.X.push(...move(p)); }
      const sec = new Map(); q.p.secs.forEach((s, i) => { for (const id of members(q.p, 'elsets', s.elset)) sec.set(id, i); });
      q.p.secs.forEach((s, i) => { const v = (s.rows[0] || []).map(num), g = { name: (q.name && q.p.secs.length === 1 ? q.name : (q.name ? q.name + ' ' : '') + (s.elset || '')) || stem(name), mat: s.mat }; if (/SHELL|MEMBRANE|SOLID/.test(s.K) && v[0]) g.thick = v[0]; if (/^BEAM/.test(s.K)) Object.assign(g, beamSec(s, v, num, skipped)); m.groups.set(I + '#' + i, g); });
      let loose = false;
      for (const e of q.p.els) {
        const n = e.n.map((id) => at.get(I + '.' + id)); if (n.includes(undefined)) { skipped.add('elements that use missing nodes'); continue; }
        const s = sec.get(e.id), g = s === undefined ? I + '#none' : I + '#' + s; if (s === undefined && !loose) { loose = true; m.groups.set(g, { name: q.name || stem(name) }); }
        elAt.set(I + '.' + e.id, m.els.length);
        const gr = m.groups.get(g); if (gr.n1 && !gr.up && e.T.t === 'beam2') { const a = 3 * n[0], b = 3 * n[n.length - 1]; gr.up = unit(cross(sub(m.X.slice(b, b + 3), m.X.slice(a, a + 3)), gr.n1)); }
        if (e.T.split) m.els.push({ id: e.id, t: 'beam2', n: [n[0], n[1]], g }, { id: e.id, t: 'beam2', n: [n[1], n[2]], g }); else m.els.push({ id: e.id, t: e.T.t, n: n.slice(0, TR.ET[e.T.t].npe), g, flat: e.T.flat });
      }
    }
    function members(p, t, n, seen) { // flat list of ids of a set inside one part, following sets of sets
      const e = n && p[t].get(String(n).toUpperCase()); if (!e) return []; seen = seen || new Set(); if (seen.has(e)) return []; seen.add(e);
      return e.items.flatMap((x) => (typeof x === 'number' ? [x] : typeof x === 'string' ? members(p, t, x, seen) : []));
    }
    /* set or 'inst.set' or number -> indices */
    function find(t, x, I) {
      const map = t === 'nsets' ? at : elAt, one = (inst2, id) => { const k = map.get(inst2.toUpperCase() + '.' + id); return k === undefined ? [] : [k]; };
      if (typeof x === 'number' || /^\d+$/.test(x)) { if (I !== undefined) return one(I, +x); for (const q of places) { const k = one(q.name, +x); if (k.length) return k; } return []; }
      const tryIn = (q, n) => { const e = q.p[t].get(n.toUpperCase()); return e ? e.items.flatMap((y) => (typeof y === 'object' ? find(t, y.x, y.inst) : find(t, y, q.name))) : null; };
      if (I !== undefined) { const q = places.find((p) => p.name.toUpperCase() === I.toUpperCase()); return (q && tryIn(q, x)) || []; }
      const d = x.indexOf('.'); if (d > 0) { const q = places.find((p) => p.name.toUpperCase() === x.slice(0, d).toUpperCase()); if (q) return /^\d+$/.test(x.slice(d + 1)) ? one(q.name, +x.slice(d + 1)) : tryIn(q, x.slice(d + 1)) || []; }
      for (const q of places) { const r = tryIn(q, x); if (r && r.length) return r; } return [];
    }
    /* 5. named sets, surfaces */
    const nset = new Map(), fset = new Map(), nodeSet = (x) => { const k = String(x).toUpperCase(); let s = nset.get(k); if (!s) { const l = [...new Set(find('nsets', x))]; s = { name: String(x), nodes: l, hidden: true }; if (l.length) m.nsets.push(s); nset.set(k, s); } return s; };
    const many = places.filter((q) => q.p.nodes.size).length > 1, internal = (n) => /^_|^(ASSEMBLY)?_?PICKEDSET/i.test(n);
    for (const q of places) {
      for (const e of q.p.nsets.values()) if (!internal(e.name)) { const n = q.name && many ? q.name + '.' + e.name : e.name, s = nodeSet(n); s.hidden = false; s.name = n.replace('.', ' '); if (!nset.has(e.name.toUpperCase())) nset.set(e.name.toUpperCase(), s); }
      for (const e of q.p.elsets.values()) if (!internal(e.name)) m.elsets.push({ name: q.name && many ? q.name + ' ' + e.name : e.name, els: find('elsets', q.name ? q.name + '.' + e.name : e.name) });
      for (const e of q.p.surfs.values()) {
        const s = { name: q.name && many ? q.name + ' ' + e.name : e.name, sides: [], hidden: internal(e.name), flip: false, flat: [] };
        for (const it of e.items) {
          if (it.node) { const ns = nodeSet(it.x); s.node = ns; continue; }
          for (const i of find('elsets', it.x, q.name || undefined)) { const E = TR.ET[m.els[i].t]; if (E.dim === 3) { const k = /^S(\d)/.exec(it.side); if (k) s.sides.push([i, +k[1] - 1]); } else if (E.shell) { s.sides.push([i, 0]); if (it.side === 'SNEG') s.flip = true; } else if (E.dim === 2) { const k = /^S(\d)/.exec(it.side); if (k) s.flat.push([i, +k[1] - 1]); } }
        }
        for (const k of [q.name + '.' + e.name, e.name]) if (!fset.has(k.toUpperCase())) fset.set(k.toUpperCase(), s);
        if (s.sides.length) m.fsets.push(s); else if (s.flat.length) { s.node = { name: s.name, nodes: [...new Set(s.flat.flatMap(([i, k]) => TR.ET[m.els[i].t].faces[k].map((c) => m.els[i].n[c])))], hidden: s.hidden }; m.nsets.push(s.node); }
      }
    }
    const surf = (n) => { const s = fset.get(String(n).toUpperCase()); return s ? (s.sides.length ? s : s.node) : null; };
    /* a pressure along the rim of a 2D body becomes a line load square to it */
    const rimLoad = (s, p) => { const F = [0, 0, 0]; let L = 0; for (const [i, k] of s.flat) { const f = TR.ET[m.els[i].t].faces[k], a = 3 * m.els[i].n[f[0]], b = 3 * m.els[i].n[f[1]], dx = m.X[b] - m.X[a], dy = m.X[b + 1] - m.X[a + 1]; F[0] -= dy * p; F[1] += dx * p; L += Math.hypot(dx, dy); } const th = (m.groups.get(m.els[s.flat[0][0]].g) || {}).thick || 1 / U.L; const k = (U.P * th * U.L) / (L || 1); return (ctx) => { const sc = ctx.scope(s.node); return sc ? S.newLoad('linePressure', { scope: sc, by: 'comp', x: F[0] * k, y: F[1] * k, z: 0 }) : null; }; };
    /* 6. loads and supports. One support object per set with everything held there */
    function gather(cs) {
      const sup = new Map(), force = new Map(), single = new Map(), out = []; // single: node by node entries, joined below
      for (const c of cs) for (const r of c.rows) {
        if (!r[0] && !/^GRAV/i.test(r[1])) continue; const K = c.key; // gravity without a set acts on everything
        if (K === 'BOUNDARY') {
          const e = sup.get(r[0].toUpperCase()) || { set: nodeSet(r[0]), c: [null, null, null, null, null, null] }; sup.set(r[0].toUpperCase(), e);
          const w = (r[1] || '').toUpperCase(), fix = (l) => l.forEach((k) => (e.c[k] = 0));
          if (isNum(w)) { const a = +w, b = r[2] ? +r[2] : a, v = r[3] ? num(r[3]) : 0; for (let k = a; k <= b && k <= 6; k++) e.c[k - 1] = v; if (a >= 8) skipped.add('temperature boundary conditions'); }
          else fix({ ENCASTRE: [0, 1, 2, 3, 4, 5], PINNED: [0, 1, 2], XSYMM: [0, 4, 5], YSYMM: [1, 3, 5], ZSYMM: [2, 3, 4], XASYMM: [1, 2, 3], YASYMM: [0, 2, 4], ZASYMM: [0, 1, 5] }[w] || []);
        } else if (K === 'CLOAD' && /^(\S+\.)?\d+$/.test(r[0])) { const k = +r[1], n = find('nsets', r[0])[0], key = n + (k > 3 ? 'M' : ''), e = single.get(key) || { n, v: [0, 0, 0], M: k > 3 }; if (n === undefined) { skipped.add('loads on missing nodes'); continue; } single.set(key, e); e.v[(k - 1) % 3] += num(r[2]); }
        else if (K === 'CLOAD') { const k = +r[1], key = r[0].toUpperCase() + (k > 3 ? 'M' : ''), e = force.get(key) || { set: nodeSet(r[0]), v: [0, 0, 0], M: k > 3 }; force.set(key, e); e.v[(k - 1) % 3] += num(r[2]) * e.set.nodes.length; }
        else if (/^GRAV/i.test(r[1])) { const g = num(r[2]), d = [num(r[3]), num(r[4]), num(r[5])]; out.push(weight(mul(unit(d), g), U)); }
        else if (K === 'DSLOAD' && /^P$/i.test(r[1])) { const s = fset.get(r[0].toUpperCase()); if (s && s.flat.length) out.push(rimLoad(s, num(r[2]))); else if (s) out.push(press(s, num(r[2]) * (s.flip ? -1 : 1), U)); else skipped.add('pressure on ' + r[0]); }
        else if (K === 'DLOAD' && /^P\d?$/i.test(r[1])) { // a shell's own pressure pushes along its normal, so it comes in from the other side
          const els = find('elsets', r[0]), k = +r[1].slice(1), s = { name: r[0], hidden: true, sides: [], flat: [] }; let shell = false;
          for (const i of els) { const E = TR.ET[m.els[i].t]; if (E.dim === 3) { if (k) s.sides.push([i, k - 1]); } else if (E.shell) { s.sides.push([i, 0]); shell = true; } else if (k) s.flat.push([i, k - 1]); }
          if (s.sides.length) { m.fsets.push(s); out.push(press(s, num(r[2]) * (shell ? -1 : 1), U)); } else skipped.add('*DLOAD ' + r[1]);
        } else skipped.add('*' + K + ' of kind ' + r[1]);
      }
      for (const e of single.values()) { const l = len(e.v); if (!l) continue; const k = (e.M ? 'M' : 'F') + mul(e.v, 1 / l).map((x) => Math.round(x * 1e4)).join(); let q = force.get(k); if (!q) { force.set(k, (q = { set: { name: '', hidden: true, nodes: [] }, v: [0, 0, 0], M: e.M })); m.nsets.push(q.set); } q.v = add(q.v, e.v); q.set.nodes.push(e.n); }
      /* nodes held one by one in the same way make one support */
      const alike = new Map(); for (const [k, e] of sup) if (/^\d+$/.test(k)) { const q = e.c.join(); sup.delete(k); if (!alike.has(q)) { const s = { name: '', hidden: true, nodes: [] }; m.nsets.push(s); alike.set(q, { set: s, c: e.c }); } alike.get(q).set.nodes.push(...e.set.nodes); e.set.nodes = []; }
      for (const [q, e] of alike) sup.set('#' + q, e);
      const nice = (s) => (s.hidden || /^\d+$/.test(s.name) ? '' : s.name);
      return [...[...sup.values()].map((e) => support(e.set, e.c, U, nice(e.set))), ...[...force.values()].map((e) => push(e.M ? 'moment' : 'force', e.set, e.v, U.F * (e.M ? U.L : 1))), ...out];
    }
    const total = base.slice();
    for (const s of steps) {
      if (s.cards.some((c) => c.key !== 'BOUNDARY' && String(c.opt.OP).toUpperCase() === 'NEW')) for (let i = total.length - 1; i >= 0; i--) if (total[i].key !== 'BOUNDARY') total.splice(i, 1);
      if (s.cards.some((c) => c.key === 'BOUNDARY' && String(c.opt.OP).toUpperCase() === 'NEW')) for (let i = total.length - 1; i >= 0; i--) if (total[i].key === 'BOUNDARY' && !base.includes(total[i])) total.splice(i, 1);
      total.push(...s.cards);
      if (/HEAT|BUCKLE|DYNAMIC|COUPLED|VISCO/.test(s.type || '')) { m.warn.push('Step “' + s.name + '” is of kind *' + s.type + ', which isn’t set up from decks yet.'); continue; }
      if (s.type === 'FREQUENCY') m.steps.push({ name: s.name, type: 'modal', set: { nModes: Math.max(1, num((s.rows[0] || [])[0]) || 6) }, loads: gather(total.filter((c) => c.key === 'BOUNDARY')) });
      else m.steps.push({ name: s.name, type: 'static', set: { large: s.nl }, loads: gather(total) });
    }
    if (!steps.length && base.length) m.steps.push({ name: '', type: 'static', set: {}, loads: gather(base) });
    if (m.steps.length > 1 && steps.filter((s) => s.type !== 'FREQUENCY').length > 1) m.warn.push('Each step became its own analysis starting from rest, so results don’t carry over between them.');
    for (const t of ties) m.links.push((ctx) => { const a = ctx.scope(surf(t.a)), b = ctx.scope(surf(t.b)); return a && b ? S.newConnection('contact', { name: t.name || 'Tie', a, b, type: 'bonded' }) : null; });
    for (const t of pairs) { const q = inter.get(String(t.i).toUpperCase()) || { mu: 0 }; m.links.push((ctx) => { const a = ctx.scope(surf(t.a)), b = ctx.scope(surf(t.b)); return a && b ? S.newConnection('contact', { name: 'Contact', a, b, type: q.mu ? 'frictional' : 'frictionless', mu: q.mu || 0.2 }) : null; }); }
    if (skipped.size) m.warn.push('Not used: ' + [...skipped].join(', ') + '.');
    return build(name, m, U, o);
  };
  function beamSec(s, v, num, skipped) {
    const d = (s.rows[1] || []).map(num), dir = { n1: d.length >= 3 ? d.slice(0, 3) : [0, 0, -1] }; // direction of the section's first axis
    const T = { CIRC: ['circ', [v[0]]], PIPE: ['pipe', [v[0], v[1]]], RECT: ['rect', [v[0], v[1]]], BOX: ['box', [v[0], v[1], v[2]]], I: ['I', [v[2], v[1], v[6], v[4]]], L: ['L', [v[0], v[1], v[2]]] }[s.sec];
    if (!T) { skipped.add('beam section ' + (s.sec || s.K)); return dir; }
    return Object.assign(dir, { sec: T[0], dims: T[1] });
  }

  /* =====================================================================================
     Nastran bulk data
     ===================================================================================== */
  readers.nastran = async function (name, u8, o) {
    const m = blank(), text = toText(u8), lines = text.split(/\r?\n/), cards = [], names = new Map(), skipped = new Set();
    for (const l of lines) { let q = /^\$HMNAME\s+(?:PROP|COMP)\s+(\d+)\s*"([^"]+)"/i.exec(l) || /^\$\s*Femap.*Property\s+(\d+)\s*:\s*(.+)$/i.exec(l) || /^\$ANSA_NAME;(\d+);P\w+;~?;?([^;]*)/i.exec(l); if (q && q[2].trim()) names.set(+q[1], q[2].trim()); }
    /* case control: which loads and supports each case uses */
    let i = lines.findIndex((l) => /^\s*BEGIN\s+BULK/i.test(l)); const cases = [], top = {}; let sol = 101;
    for (const l of i < 0 ? [] : lines.slice(0, i)) { let q; const s = l.trim(); if ((q = /^SOL\s+(\w+)/i.exec(s))) sol = { SESTATIC: 101, STATICS: 101, SEMODES: 103 }[q[1].toUpperCase()] || parseInt(q[1], 10) || 101; else if ((q = /^SUBCASE\s+(\d+)/i.exec(s))) cases.push({ id: +q[1], name: 'Case ' + q[1] }); else if ((q = /^(LOAD|SPC|LABEL|SUBTITLE|TITLE|METHOD)\s*=\s*(.+)$/i.exec(s))) { const k = q[1].toUpperCase(), c = cases[cases.length - 1] || top; c[k] = /LOAD|SPC|METHOD/.test(k) ? parseInt(q[2], 10) : q[2].trim(); if (k === 'LABEL' && c !== top) c.name = q[2].trim(); } }
    if (i >= 0) i++; else i = 0;
    const take = async (ls, depth) => {
      let c = null;
      for (let raw of ls) {
        raw = raw.replace(/\$.*$/, ''); if (!raw.trim()) continue; raw = raw.replace(/\t/g, '        ');
        if (/^\s*ENDDATA/i.test(raw)) break;
        if (/^\s*INCLUDE\b/i.test(raw)) { const f = raw.replace(/^\s*INCLUDE\s*/i, '').replace(/['"]/g, '').trim(); if (o.include && depth < 8) await take((await o.include(f)).split(/\r?\n/), depth + 1); else m.warn.push('The deck pulls in “' + f + '”, which isn’t part of this file.'); continue; }
        if (raw.includes(',')) { const w = raw.split(',').map((x) => x.trim()); if (/^[+*]?\w*$/.test(w[0]) && !/^[A-Za-z]/.test(w[0]) && c) c.f.push(...pad(w.slice(1), /^\*/.test(w[0]) ? 4 : 8)); else cards.push((c = { k: w[0].replace('*', '').toUpperCase(), f: pad(w.slice(1), /\*$/.test(w[0]) ? 4 : 8) })); continue; }
        const head = raw.slice(0, 8).trim(), big = head.includes('*'), W = big ? 16 : 8, f = []; for (let k = 0; k < (big ? 4 : 8); k++) f.push(raw.slice(8 + k * W, 8 + (k + 1) * W).trim());
        if ((!head || /^[+*]/.test(head)) && c) c.f.push(...f); else cards.push((c = { k: head.replace('*', '').toUpperCase(), f }));
      }
    };
    const pad = (a, n) => { a = a.slice(0, n); while (a.length < n) a.push(''); return a; };
    await take(lines.slice(i), 0);
    const R = (x) => { if (!x) return 0; const s = x.replace(/[dD]/, 'E').replace(/^([+-]?[\d.]+)([+-]\d+)$/, '$1E$2'), v = parseFloat(s); return isFinite(v) ? v : 0; }, I = (x) => parseInt(x, 10) || 0;
    const nodes = new Map(), sysOf = new Map(), props = new Map(), mats = [], elId = new Map(), spc = new Map(), frc = new Map(), lcomb = new Map(), spcadd = new Map(), eig = new Map(), grids = [];
    const thru = (l) => { const out = []; l = l.filter(Boolean); for (let k = 0; k < l.length; k++) { if (/^THRU$/i.test(l[k])) { for (let q = I(l[k - 1]) + 1; q <= I(l[k + 1]); q++) out.push(q); k++; } else out.push(I(l[k])); } return out; };
    const into = (map, id, x) => { if (!map.has(id)) map.set(id, []); map.get(id).push(x); };
    for (const { k, f } of cards) if (k === 'CORD2R' || k === 'CORD2C') sysOf.set(I(f[0]), { cyl: k === 'CORD2C', cp: I(f[1]), a: f.slice(2, 5).map(R), b: f.slice(5, 8).map(R), c: f.slice(8, 11).map(R) }); else if (k === 'GRID') grids.push(f);
    const base = (id, d) => { const s = sysOf.get(id); if (!s) { if (id) skipped.add('coordinate system ' + id); return { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }; } if (!s.done) { const p = (q) => (s.cp && d < 10 ? place(s.cp, q, d + 1) : q), A = p(s.a), B = p(s.b), C = p(s.c), z = unit(sub(B, A)), y = unit(cross(z, sub(C, A))); s.done = { o: A, x: cross(y, z), y, z }; } return s.done; };
    const place = (id, p, d) => { if (!id) return p; const s = sysOf.get(id), b = base(id, d || 0); if (s && s.cyl) { const t = (p[1] * Math.PI) / 180; p = [p[0] * Math.cos(t), p[0] * Math.sin(t), p[2]]; } return add(b.o, add(add(mul(b.x, p[0]), mul(b.y, p[1])), mul(b.z, p[2]))); };
    const turn = (id, v) => { if (!id) return v; const b = base(id, 0); return add(add(mul(b.x, v[0]), mul(b.y, v[1])), mul(b.z, v[2])); };
    for (const f of grids) { nodes.set(I(f[0]), m.ids.length); m.ids.push(I(f[0])); m.X.push(...place(I(f[1]), [R(f[2]), R(f[3]), R(f[4])])); if (f[6]) into(spc, 'grid', { g: [I(f[0])], c: f[6], v: 0 }); }
    const EL = { CTETRA: { 4: 'tet4', 10: 'tet10' }, CHEXA: { 8: 'hex8', 20: 'hex20' }, CPENTA: { 6: 'wedge6', 15: 'wedge15' }, CPYRAM: { 5: 'pyr5', 13: 'pyr13' }, CPYRA: { 5: 'pyr5', 13: 'pyr13' }, CTRIA3: { 3: 'shl3' }, CTRIAR: { 3: 'shl3' }, CTRIA6: { 3: 'shl3' }, CQUAD4: { 4: 'shl4' }, CQUADR: { 4: 'shl4' }, CQUAD8: { 4: 'shl4' } };
    /* its mid-side order runs bottom, uprights, top; ours bottom, top, uprights */
    const MID = { hex20: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 16, 17, 18, 19, 12, 13, 14, 15], wedge15: [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 9, 10, 11] };
    for (const { k, f } of cards) {
      if (EL[k]) {
        const sizes = Object.keys(EL[k]).map(Number), most = Math.max(...sizes), least = Math.min(...sizes); let n = f.slice(2, 2 + most).map(I); if (n.length < most || n.slice(least).some((x) => !x)) n = n.slice(0, least);
        const t = EL[k][n.length], q = (MID[t] ? MID[t].map((j) => n[j]) : n).map((x) => nodes.get(x)); if (q.includes(undefined)) { skipped.add('elements that use missing grids'); continue; }
        elId.set(I(f[0]), m.els.length); m.els.push({ id: I(f[0]), t, n: q, g: 'p' + (I(f[1]) || I(f[0])) }); if (k === 'CTRIA6' || k === 'CQUAD8') skipped.add('mid-side nodes of ' + k);
      } else if (k === 'CBAR' || k === 'CBEAM' || k === 'CROD') { const pid = I(f[1]) || I(f[0]), q = [nodes.get(I(f[2])), nodes.get(I(f[3]))]; if (q.includes(undefined)) continue; elId.set(I(f[0]), m.els.length); m.els.push({ id: I(f[0]), t: 'beam2', n: q, g: 'p' + pid }); if (k !== 'CROD' && !names.has('up' + pid)) names.set('up' + pid, f[5] || f[6] || f[7] ? [R(f[5]), R(f[6]), R(f[7])] : null); if (k === 'CROD') skipped.add('CROD as a pin-ended bar (it bends here)'); }
      else if (k === 'CONROD') { elId.set(I(f[0]), m.els.length); m.els.push({ id: I(f[0]), t: 'beam2', n: [nodes.get(I(f[1])), nodes.get(I(f[2]))], g: 'c' + f[0] }); m.groups.set('c' + f[0], { name: 'Rod ' + f[0], mat: 'm' + I(f[3]), sec: 'user', dims: [R(f[4]), 1e-9, 1e-9, R(f[5]) || 1e-9] }); }
      else if (k === 'PSOLID') props.set(I(f[0]), { mat: 'm' + I(f[1]) }); else if (k === 'PSHELL') props.set(I(f[0]), { mat: 'm' + I(f[1]), thick: R(f[2]) });
      else if (k === 'PBAR' || k === 'PBEAM') props.set(I(f[0]), { mat: 'm' + I(f[1]), sec: 'user', dims: [R(f[2]), R(f[3]), R(f[4]), k === 'PBAR' ? R(f[5]) : R(f[6])] }); // I1 is bending in the plane of the orientation vector, which is `up` here
      else if (k === 'PROD') props.set(I(f[0]), { mat: 'm' + I(f[1]), sec: 'user', dims: [R(f[2]), 1e-9, 1e-9, R(f[3]) || 1e-9] });
      else if (k === 'PBARL' || k === 'PBEAML') { const d = f.slice(8, 16).map(R), t = (f[3] || '').toUpperCase(), T = { ROD: ['circ', [d[0]]], TUBE: ['pipe', [d[0], d[0] - d[1]]], BAR: ['rect', [d[0], d[1]]], BOX: ['box', [d[0], d[1], d[2]]], I: ['I', [d[1], d[0], d[3], d[4]]] }[t]; if (T) props.set(I(f[0]), { mat: 'm' + I(f[1]), sec: T[0], dims: T[1] }); else { props.set(I(f[0]), { mat: 'm' + I(f[1]) }); skipped.add(k + ' of type ' + t); } }
      else if (k === 'MAT1') mats.push({ id: 'm' + I(f[0]), E: R(f[1]), G: R(f[2]), nu: f[3], rho: R(f[4]), a: R(f[5]), tref: f[6], st: R(f[8]) });
      else if (k === 'SPC') { for (let q = 1; q + 1 < f.length; q += 3) if (f[q]) into(spc, I(f[0]), { g: [I(f[q])], c: f[q + 1], v: R(f[q + 2]) }); }
      else if (k === 'SPC1') into(spc, I(f[0]), { g: thru(f.slice(2)), c: f[1], v: 0 }); else if (k === 'SPCADD') spcadd.set(I(f[0]), f.slice(1).filter(Boolean).map(I));
      else if (k === 'FORCE' || k === 'MOMENT') into(frc, I(f[0]), { k, g: I(f[1]), v: mul(turn(I(f[2]), [R(f[4]), R(f[5]), R(f[6])]), R(f[3])) });
      else if (k === 'GRAV') into(frc, I(f[0]), { k, v: mul(turn(I(f[1]), [R(f[3]), R(f[4]), R(f[5])]), R(f[2])) });
      else if (k === 'PLOAD4') { const to = /^THRU$/i.test(f[6]); into(frc, I(f[0]), { k, e: to ? thru([f[1], 'THRU', f[7]]) : [I(f[1])], p: R(f[2]), g1: to ? 0 : I(f[6]), g3: to ? 0 : I(f[7]) }); if ([3, 4, 5].some((q) => f[q] && R(f[q]) !== R(f[2]))) skipped.add('pressure that varies over one element (its first value is used)'); if (f.slice(9, 12).some((x) => R(x))) skipped.add('PLOAD4 directions'); }
      else if (k === 'PLOAD2') into(frc, I(f[0]), { k: 'PLOAD4', e: thru(f.slice(2)), p: R(f[1]), g1: 0, g3: 0 }); else if (k === 'PLOAD') into(frc, I(f[0]), { k, p: R(f[1]), n: f.slice(2, 6).map(I).filter(Boolean) });
      else if (k === 'LOAD') { const l = []; for (let q = 2; q + 1 < f.length; q += 2) if (f[q + 1]) l.push([R(f[1]) * R(f[q]), I(f[q + 1])]); lcomb.set(I(f[0]), l); }
      else if (k === 'EIGRL') eig.set(I(f[0]), I(f[3])); else if (k === 'EIGR') eig.set(I(f[0]), I(f[5]));
      else if (!/^(GRID|CORD2R|CORD2C|PARAM|MDLPRM|)$/.test(k)) skipped.add(k);
    }
    const Emax = Math.max(0, ...mats.map((q) => q.E)), sys = o.units && SYS[o.units] ? o.units : guess(Emax), U = SYS[sys]; if (!o.units) m.warn.push('The deck doesn’t state its units. It was read as ' + U.text + '.');
    m.mats = mats.map((q) => { const nu = q.nu ? R(q.nu) : q.G ? q.E / (2 * q.G) - 1 : 0.3, v = { E: q.E * U.P, nu, alpha: q.a / U.dT }; if (q.st) v.Sy = q.st * U.P; if (q.tref) v.Tref = R(q.tref) * U.dT + U.T; return newMat(q.id, 'Material ' + q.id.slice(1), U, { rho: q.rho, over: v }); });
    for (const e of m.els) if (!m.groups.has(e.g)) { const id = +e.g.slice(1), p = props.get(id) || {}; m.groups.set(e.g, Object.assign({ name: names.get(id) || 'Property ' + id, up: names.get('up' + id) || undefined }, p)); }
    if ([...props.values()].some((p) => p.sec === 'user' && !p.dims[3])) for (const p of props.values()) if (p.sec === 'user' && !p.dims[3]) p.dims[3] = p.dims[1] + p.dims[2];
    /* which side of a solid a grid pair points at */
    function sideOf(ei, g1, g3) {
      const e = m.els[ei], E = TR.ET[e.t]; if (E.dim !== 3) return 0; const a = nodes.get(g1), b = nodes.get(g3), cs = E.faces.map((f) => f.slice(0, E.order === 2 ? f.length / 2 : f.length).map((k) => e.n[k]));
      if (e.t.startsWith('tet')) return cs.findIndex((c) => c.includes(a) && !c.includes(b)); if (b === undefined) return cs.findIndex((c) => c.length === 3 && c.includes(a));
      return cs.findIndex((c) => { const i1 = c.indexOf(a), i2 = c.indexOf(b); return i1 >= 0 && i2 >= 0 && (c.length === 3 || Math.abs(i1 - i2) === 2); });
    }
    const byCorners = sideFinder(m.els);
    function loadsOf(c) {
      const out = [], held = new Map(), sids = c.SPC ? spcadd.get(c.SPC) || [c.SPC] : cases.length || top.SPC ? [] : [...spc.keys()].filter((k) => k !== 'grid');
      for (const s of [...sids, 'grid']) for (const q of spc.get(s) || []) for (const g of q.g) { const n = nodes.get(g); if (n === undefined) continue; let d = held.get(n); if (!d) held.set(n, (d = [null, null, null, null, null, null])); for (const ch of String(q.c)) if (ch >= '1' && ch <= '6') d[+ch - 1] = q.v; }
      /* grids held the same way make one support */
      const by = new Map(); for (const [n, d] of held) { const k = d.join(); if (!by.has(k)) by.set(k, { d, l: [] }); by.get(k).l.push(n); }
      for (const { d, l } of by.values()) { const s = { name: '', hidden: true, nodes: l }; m.nsets.push(s); out.push(support(s, d, U)); }
      const fl = c.LOAD ? lcomb.get(c.LOAD) || [[1, c.LOAD]] : cases.length || top.LOAD ? [] : [...frc.keys()].map((k) => [1, k]), dirs = new Map(), press2 = new Map();
      for (const [w, sid] of fl) for (const q of frc.get(sid) || []) {
        if (q.k === 'GRAV') out.push(weight(mul(q.v, w), U));
        else if (q.k === 'FORCE' || q.k === 'MOMENT') { const l = len(q.v); if (!l) continue; const k = q.k + mul(q.v, 1 / l).map((x) => Math.round(x * 1e4)).join(); let e = dirs.get(k); if (!e) dirs.set(k, (e = { k: q.k, v: [0, 0, 0], n: [], f: [] })); e.v = add(e.v, mul(q.v, w)); e.n.push(nodes.get(q.g)); e.f.push(l); }
        else { const s = []; if (q.k === 'PLOAD') { const h = byCorners(q.n.map((g) => nodes.get(g))); if (h) s.push(h); } else for (const e of q.e) { const ei = elId.get(e); if (ei === undefined) continue; const sd = sideOf(ei, q.g1, q.g3); if (sd >= 0) s.push([ei, sd]); } for (const h of s) { const shell = TR.ET[m.els[h[0]].t].dim === 2, p = q.p * w * (shell ? -1 : 1), k = p.toPrecision(9); if (!press2.has(k)) press2.set(k, { p, s: [] }); press2.get(k).s.push(h); } }
      }
      for (const e of dirs.values()) { const s = { name: '', hidden: true, nodes: [...new Set(e.n.filter((x) => x !== undefined))] }; m.nsets.push(s); out.push(push(e.k === 'FORCE' ? 'force' : 'moment', s, e.v, U.F * (e.k === 'FORCE' ? 1 : U.L))); }
      for (const { p, s } of press2.values()) { const q = { name: '', hidden: true, sides: s }; m.fsets.push(q); out.push(press(q, p, U)); }
      return out;
    }
    if (spc.size || frc.size) for (const c0 of cases.length ? cases : [{}]) { const c = Object.assign({}, top, c0), modal = sol === 103; m.steps.push({ name: c.name || '', type: modal ? 'modal' : 'static', set: modal ? { nModes: eig.get(c.METHOD) || [...eig.values()][0] || 10 } : { large: sol === 106 || sol === 400 }, loads: loadsOf(modal ? Object.assign(c, { LOAD: -1 }) : c) }); }
    if (![101, 103, 106, 400].includes(sol)) m.warn.push('Solution ' + sol + ' isn’t set up from decks yet, so its cases came in as static ones.');
    if (skipped.size) m.warn.push('Not used: ' + [...skipped].join(', ') + '.');
    return build(name, m, U, o);
  };

  /* =====================================================================================
     Gmsh .msh (2.x and 4.1, text) and VTK legacy
     ===================================================================================== */
  const GMSH = { 1: ['beam2', 2], 2: ['shl3', 3], 3: ['shl4', 4], 4: ['tet4', 4], 5: ['hex8', 8], 6: ['wedge6', 6], 7: ['pyr5', 5], 8: ['beam2', 3], 9: ['shl3', 6], 10: ['shl4', 9], 15: ['point', 1], 16: ['shl4', 8],
    11: ['tet10', 10, [0, 1, 2, 3, 4, 5, 6, 7, 9, 8]], 17: ['hex20', 20, [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 13, 9, 16, 18, 19, 17, 10, 12, 14, 15]], 12: ['hex20', 27, [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 13, 9, 16, 18, 19, 17, 10, 12, 14, 15]], 18: ['wedge15', 15, [0, 1, 2, 3, 4, 5, 6, 9, 7, 12, 14, 13, 8, 10, 11]], 19: ['pyr13', 13, [0, 1, 2, 3, 4, 5, 8, 10, 6, 7, 9, 11, 12]] };
  /* a mesh with no solver data: length unit from the file's size when nobody says */
  function plain(name, m, o) {
    const b = TR.geom._.bboxOf(m.X), d = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]), u = o.unit || (d > 3 ? 'mm' : 'm'), U = Object.assign({}, SYS.m, { L: UNIT[u] });
    if (!o.unit) m.warn.push('This file doesn’t say its unit. Going by its size it was read in ' + (u === 'mm' ? 'millimetres.' : 'metres.'));
    const named = m.nsets.length || m.fsets.length, r = build(name, m, U, o); if (u !== 'in') r.doc.units = 'mm';
    if (named) return r;
    const key = Object.keys(r.assets)[0], asset = r.assets[key]; // nothing but bodies: can join the open project
    return { key, asset, parts: r.doc.parts.map((p, i) => ({ name: p.name, kind: p.kind, body: i, type: 'mesh' })), warnings: r.warnings };
  }
  readers.gmsh = async function (name, u8, o) {
    const head = new TextDecoder('latin1').decode(u8.subarray(0, 2000)), v = /\$MeshFormat\s+([\d.]+)\s+(\d)/.exec(head);
    if (v && v[2] === '1') TR.fail('This Gmsh file is saved in binary form.', 'Save it again as text: File, Export, and leave “Binary” off.');
    const text = toText(u8), ver = v ? parseFloat(v[1]) : 2.2, m = blank(), nodes = new Map(), phys = new Map(), ent = new Map();
    const section = (n) => { const a = text.indexOf('$' + n); if (a < 0) return null; const b = text.indexOf('$End' + n, a); return text.slice(a + n.length + 1, b < 0 ? undefined : b); }, tokens = (s) => { const t = s.split(/\s+/); let i = t[0] === '' ? 1 : 0; return () => +t[i++]; };
    for (const q of (section('PhysicalNames') || '').matchAll(/^\s*(\d)\s+(\d+)\s+"([^"]*)"/gm)) phys.set(q[1] + ':' + q[2], q[3]);
    const raw = []; // {id, ty, phys, ent, n}
    const N = section('Nodes') || section('NOD'), E = section('Elements') || section('ELM'); if (!N || !E) TR.fail('This Gmsh file has no nodes or no elements.', 'Generate the mesh before saving.');
    const put = (id, x, y, z) => { nodes.set(id, m.ids.length); m.ids.push(id); m.X.push(x, y, z); }, unknown = new Set(), nn = tokens(N), ne = tokens(E);
    if (ver >= 4) {
      const en = section('Entities');
      if (en) { const g = tokens(en), c = [g(), g(), g(), g()]; for (let d = 0; d < 4; d++) for (let i = 0; i < c[d]; i++) { const tag = g(); for (let k = 0; k < (d ? 6 : ver > 4 ? 3 : 6); k++) g(); const np = g(), p = []; for (let k = 0; k < np; k++) p.push(Math.abs(g())); if (d) { const nb = g(); for (let k = 0; k < nb; k++) g(); } ent.set(d + ':' + tag, p[0] || 0); } }
      const nb = nn(); nn(); if (ver > 4) { nn(); nn(); }
      for (let i = 0; i < nb; i++) { const a = nn(), b = nn(), par = nn(), cnt = nn(), dim = ver > 4 ? a : b; if (ver > 4) { const ids = []; for (let k = 0; k < cnt; k++) ids.push(nn()); for (const id of ids) { put(id, nn(), nn(), nn()); if (par) for (let k = 0; k < dim; k++) nn(); } } else for (let k = 0; k < cnt; k++) { put(nn(), nn(), nn(), nn()); if (par) for (let q = 0; q < dim; q++) nn(); } }
      const eb = ne(); ne(); if (ver > 4) { ne(); ne(); }
      for (let i = 0; i < eb; i++) { const a = ne(), b = ne(), ty = ne(), cnt = ne(), dim = ver > 4 ? a : b, tag = ver > 4 ? b : a, G = GMSH[ty]; if (!G) TR.fail('This mesh uses an element kind that can’t be read (Gmsh type ' + ty + ').', 'Mesh it with first or second order elements.'); for (let k = 0; k < cnt; k++) { const id = ne(), n = []; for (let q = 0; q < G[1]; q++) n.push(ne()); raw.push({ id, G, phys: ent.get(dim + ':' + tag) || 0, ent: tag, n }); } }
    } else {
      const c = nn(); for (let i = 0; i < c; i++) put(nn(), nn(), nn(), nn());
      const L = E.trim().split(/\r?\n/); for (let i = 1; i < L.length; i++) { const w = L[i].trim().split(/\s+/).map(Number), G = GMSH[w[1]]; if (!G) { unknown.add(w[1]); continue; } raw.push({ id: w[0], G, phys: w[2] > 0 ? w[3] : 0, ent: w[2] > 1 ? w[4] : 0, n: w.slice(3 + w[2], 3 + w[2] + G[1]) }); }
    }
    const dimOf = (G) => (G[0] === 'point' ? 0 : TR.ET[G[0]].dim), most = Math.max(...raw.map((e) => dimOf(e.G))), marks = new Map(), anyPhys = raw.some((e) => dimOf(e.G) === most && e.phys);
    for (const e of raw) {
      const d = dimOf(e.G), n = e.n.map((x) => nodes.get(x)); if (n.includes(undefined)) continue;
      if (d === most) { const g = anyPhys ? 'p' + e.phys : 'e' + e.ent; if (!m.groups.has(g)) m.groups.set(g, { name: (anyPhys && phys.get(d + ':' + e.phys)) || '' }); const q = (e.G[2] ? e.G[2].map((k) => n[k]) : n).slice(0, TR.ET[e.G[0]].npe); if (e.G[0] === 'beam2' && n.length === 3) m.els.push({ id: e.id, t: 'beam2', n: [n[0], n[2]], g }, { id: e.id, t: 'beam2', n: [n[2], n[1]], g }); else m.els.push({ id: e.id, t: e.G[0], n: q, g }); }
      else if (e.phys) { const k = d + ':' + e.phys; if (!marks.has(k)) marks.set(k, { d, name: phys.get(k) || ['Points ', 'Edges ', 'Faces '][d] + e.phys, list: [] }); marks.get(k).list.push(n.slice(0, d === 2 ? TR.ET[e.G[0]].nc : undefined)); }
    }
    const find = sideFinder(m.els);
    for (const q of marks.values()) { if (most === 3 && q.d === 2) { const s = q.list.map(find).filter(Boolean); if (s.length) m.fsets.push({ name: q.name, sides: s }); } else m.nsets.push({ name: q.name, nodes: [...new Set(q.list.flat())], kind: q.d === 0 ? 'vertex' : undefined }); }
    if (raw.some((e) => /^shl/.test(e.G[0]) && e.G[1] > 4 && most === 2)) m.warn.push('Second-order shells keep their corner nodes only.');
    if (unknown.size) m.warn.push('Left out: elements of Gmsh type ' + [...unknown].join(', ') + '.');
    return plain(name, m, o);
  };
  readers.vtk = async function (name, u8, o) {
    const m = blank(), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let p = 0;
    const line = () => { let a = p; while (p < u8.length && u8[p] !== 10) p++; const s = new TextDecoder('latin1').decode(u8.subarray(a, p)).trim(); p++; return s; }, word = () => { while (p < u8.length && u8[p] <= 32) p++; const a = p; while (p < u8.length && u8[p] > 32) p++; return new TextDecoder('latin1').decode(u8.subarray(a, p)); };
    line(); line(); const bin = /BINARY/i.test(line()), SIZE = { float: 4, double: 8, int: 4, unsigned_int: 4, long: 8, vtktypeint64: 8, vtkidtype: 8, char: 1, unsigned_char: 1, short: 2 };
    const read = (n, type) => { const a = new Float64Array(n); if (!bin) { for (let i = 0; i < n; i++) a[i] = +word(); return a; } const s = SIZE[type] || 4; for (let i = 0; i < n; i++, p += s) a[i] = type === 'float' ? dv.getFloat32(p) : type === 'double' ? dv.getFloat64(p) : s === 8 ? Number(dv.getBigInt64(p)) : s === 2 ? dv.getInt16(p) : s === 1 ? dv.getUint8(p) : dv.getInt32(p); return a; };
    let kind = '', cells = null, types = null; const polys = [];
    const lists = (n, size) => { /* classic counts, or offsets and connectivity in newer files */ const at = p, w = word(); if (/^OFFSETS$/i.test(w)) { const off = read(n, word().toLowerCase()); word(); const con = read(size, word().toLowerCase()), out = []; for (let i = 0; i + 1 < n; i++) out.push(Array.from(con.subarray(off[i], off[i + 1]))); return out; } p = at; const a = read(size, 'int'), out = []; for (let i = 0; i < a.length; i += a[i] + 1) out.push(Array.from(a.subarray(i + 1, i + 1 + a[i]))); return out; };
    while (p < u8.length) {
      const s = line(), w = s.split(/\s+/), k = w[0].toUpperCase();
      if (k === 'DATASET') { kind = w[1].toUpperCase(); if (!/UNSTRUCTURED_GRID|POLYDATA/.test(kind)) TR.fail('This VTK file holds a ' + kind.toLowerCase().replace(/_/g, ' ') + ', not a mesh of elements.', 'Save it as an unstructured grid.'); }
      else if (k === 'POINTS') { const a = read(3 * +w[1], w[2].toLowerCase()); for (const x of a) m.X.push(x); for (let i = 0; i < +w[1]; i++) m.ids.push(i); }
      else if (k === 'CELLS') cells = lists(+w[1], +w[2]); else if (k === 'CELL_TYPES') types = read(+w[1], 'int'); else if (k === 'POLYGONS') polys.push(...lists(+w[1], +w[2])); else if (k === 'POINT_DATA' || k === 'CELL_DATA') break;
    }
    if (kind === 'POLYDATA') { const T = polys.flatMap((q) => { const l = []; for (let i = 1; i + 1 < q.length; i++) l.push(q[0], q[i], q[i + 1]); return l; }); return readers.stl(name, IO.stl(Float64Array.from(m.X), Uint32Array.from(T), { unit: 'm' }), Object.assign({}, o, { unit: o.unit || (Math.max(...m.X.map(Math.abs)) > 3 ? 'mm' : 'm') })); }
    if (!cells || !types) TR.fail('This VTK file has no cells.', 'Save the mesh itself, not only its points.');
    const T = { 3: 'beam2', 5: 'shl3', 9: 'shl4', 10: 'tet4', 12: 'hex8', 13: 'wedge6', 14: 'pyr5', 22: 'shl3', 23: 'shl4', 24: 'tet10', 25: 'hex20', 26: 'wedge15', 27: 'pyr13' }, un = new Set(), top = Math.max(...Array.from(types, (t) => (t === 11 ? 3 : T[t] ? TR.ET[T[t]].dim : 0)));
    cells.forEach((c, i) => { let t = T[types[i]]; if (types[i] === 11) { t = 'hex8'; c = [0, 1, 3, 2, 4, 5, 7, 6].map((q) => c[q]); } if (types[i] === 8) { t = 'shl4'; c = [c[0], c[1], c[3], c[2]]; } if (!t) { if (types[i] !== 1) un.add(types[i]); return; } if (TR.ET[t].dim === top) m.els.push({ id: i, t, n: c.slice(0, TR.ET[t].npe), g: 'a' }); });
    m.groups.set('a', { name: stem(name) }); if (un.size) m.warn.push('Left out: cells of VTK type ' + [...un].join(', ') + '.');
    return plain(name, m, o);
  };

  /* =====================================================================================
     Writing decks
     ===================================================================================== */
  /* share of an evenly spread load that each node of a facet carries */
  const SHARE = { tri3: [1 / 3, 1 / 3, 1 / 3], tri6: [0, 0, 0, 1 / 3, 1 / 3, 1 / 3], quad4: [0.25, 0.25, 0.25, 0.25], quad8: [-1 / 12, -1 / 12, -1 / 12, -1 / 12, 1 / 3, 1 / 3, 1 / 3, 1 / 3] };
  function area(X, n, nc) { const P = (i) => [X[3 * n[i]], X[3 * n[i] + 1], X[3 * n[i] + 2]]; let a = len(cross(sub(P(1), P(0)), sub(P(2), P(0)))) / 2; if (nc === 4) a += len(cross(sub(P(2), P(0)), sub(P(3), P(0)))) / 2; return a; }
  function spread(X, pk, F) { // force F over a pick -> Map node -> [fx, fy, fz]
    const w = new Map(); let sum = 0; const put = (n, x) => { w.set(n, (w.get(n) || 0) + x); sum += x; };
    if (pk.facets.length) for (const g of pk.facets) { const s = SHARE[g.type], np = s && s.length; if (!s) continue; for (let i = 0; i < g.n; i++) { const n = g.conn.subarray(i * np, (i + 1) * np), a = area(X, n, np === 3 || np === 6 ? 3 : 4); s.forEach((q, k) => { if (q) put(n[k], q * a); }); } }
    else if (pk.lines.length) for (const l of pk.lines) for (let i = 0; i < l.n; i++) { const c = l.conn.subarray(i * l.npl, (i + 1) * l.npl), L = Math.hypot(X[3 * c[0]] - X[3 * c[1]], X[3 * c[0] + 1] - X[3 * c[1] + 1], X[3 * c[0] + 2] - X[3 * c[1] + 2]); if (l.npl === 3) { put(c[0], L / 6); put(c[1], L / 6); put(c[2], (2 * L) / 3); } else { put(c[0], L / 2); put(c[1], L / 2); } }
    else for (const n of pk.nodes) put(n, 1);
    const out = []; for (const [n, x] of [...w].sort((a, b) => a[0] - b[0])) if (Math.abs(x) > 1e-14 * sum) out.push([n, mul(F, x / sum)]); return out;
  }
  const deckSys = (doc) => { const k = doc.units === 'm' ? 'm' : /^(in|inksi|ft)$/.test(doc.units) ? 'in' : 'mm'; return { k, U: SYS[k] }; };
  const g9 = (x) => { const s = String(+(+x).toPrecision(9)); return /[.e]/.test(s) ? s : s + '.'; };
  const val0 = (v) => TR.val(v, 1, 0, 0, 0), at20 = (v) => (v && v.tab ? TR.tab(v.tab, 293.15) : +v || 0);
  const vecOf = (l) => TR.loadVec(l, 1);
  function active(doc, res, o) { const id = o && o.analysis; const l = doc.analyses.filter((a) => !a.off && (a.type === 'static' || a.type === 'modal') && (!id || a.id === id)); return l; }
  const pickOf = (doc, geom, mesh, sc) => { try { return TR.mesh.pick(doc, geom, mesh, sc); } catch (e) { return { nodes: [], facets: [], lines: [], elems: null, parts: [] }; } };

  IO.writeInp = function (doc, geom, mesh, result, res, o) {
    const { k: sys, U } = deckSys(doc), L = ['*HEADING', doc.name.replace(/[\r\n*]/g, ' ') + ', written by Cribwork', '** Units: ' + U.text], left = new Set(), row = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n || 16) out.push(a.slice(i, i + (n || 16)).join(', ')); return out; };
    const TY = { tet4: 'C3D4', tet10: 'C3D10', hex8: 'C3D8I', hex20: 'C3D20R', wedge6: 'C3D6', wedge15: 'C3D15', pyr5: 'C3D5', shl3: 'S3', shl4: 'S4', beam2: 'B31' }, FL = { pstress: 'CPS', pstrain: 'CPE', axi: 'CAX' }, nm = (s) => String(s).replace(/[^\w-]+/g, '_').replace(/^([^A-Za-z])/, 'S$1').slice(0, 60);
    const names = new Map(), name = (id, s) => { if (names.has(id)) return names.get(id); let q = nm(s), i = 1; const all = new Set([...names.values()].map((x) => x.toUpperCase())); while (all.has(q.toUpperCase())) q = nm(s) + '_' + ++i; names.set(id, q); return q; };
    L.push('*NODE'); for (let i = 0; i < mesh.nn; i++) L.push(i + 1 + ', ' + g9(mesh.X[3 * i] / U.L) + ', ' + g9(mesh.X[3 * i + 1] / U.L) + ', ' + g9(mesh.X[3 * i + 2] / U.L));
    for (const b of mesh.blocks) { const p = doc.parts.find((q) => q.id === b.part) || {}, E = TR.ET[b.type], fl = b.flat || p.flat, t = TY[b.type] || (FL[fl] ? FL[fl] + E.npe : null); if (!t) { left.add(E ? b.type + ' elements' : 'elements'); continue; } L.push('*ELEMENT, TYPE=' + t + ', ELSET=' + name('p' + b.part, p.name || b.part)); for (let e = 0; e < b.ne; e++) L.push(...row([b.e0 + e + 1, ...Array.from(b.conn.subarray(e * E.npe, (e + 1) * E.npe), (n) => n + 1)])); }
    const nset = (id, s, nodes) => { L.push('*NSET, NSET=' + name(id, s)); L.push(...row(Array.from(nodes, (n) => n + 1))); return names.get(id); };
    const surfSet = (id, s, pk) => { const n = name(id, s), rows = []; let shell = false; for (const g of pk.facets) for (let i = 0; i < g.n; i++) { const b = mesh.blocks.find((q) => g.elem[i] >= q.e0 && g.elem[i] < q.e0 + q.ne), sh = b && TR.ET[b.type].dim === 2; shell = shell || sh; rows.push(g.elem[i] + 1 + ', ' + (sh ? 'SPOS' : 'S' + (g.side[i] + 1))); } L.push('*SURFACE, TYPE=ELEMENT, NAME=' + n, ...rows); return n; };
    for (const n of doc.named) { const pk = pickOf(doc, geom, mesh, n.scope); if (pk.nodes.length) nset('n' + n.id, n.name, pk.nodes); if (pk.facets.length && n.scope.kind === 'face') surfSet('s' + n.id, n.name + '_surf', pk); }
    const mats = new Set();
    for (const p of doc.parts) {
      if (p.suppressed || !names.has('p' + p.id)) continue; const m = doc.materials.find((q) => q.id === p.mat) || doc.materials[0], a = ', ELSET=' + names.get('p' + p.id) + ', MATERIAL=' + name('m' + m.id, m.name); mats.add(m);
      if (p.kind === 'solid') L.push('*SOLID SECTION' + a, ''); else if (p.kind === 'surface') L.push((p.flat && p.flat !== 'shell' ? '*SOLID SECTION' : '*SHELL SECTION') + a, g9(p.thick / U.L)); else { const d = (p.dims[0] || []).map((x) => g9(x / U.L)), T = { circ: ['CIRC', d.slice(0, 1)], pipe: ['PIPE', d.slice(0, 2)], rect: ['RECT', d.slice(0, 2)], box: ['BOX', [d[0], d[1], d[2], d[2], d[2], d[2]]] }[p.sec]; if (T) L.push('*BEAM SECTION, SECTION=' + T[0] + a, T[1].join(', ')); else left.add('beam section of ' + p.name); }
    }
    for (const m of mats) { L.push('*MATERIAL, NAME=' + names.get('m' + m.id), '*ELASTIC', g9(at20(m.E) / U.P) + ', ' + g9(at20(m.nu)), '*DENSITY', g9(m.rho / U.rho), '*EXPANSION', g9(at20(m.alpha) * U.dT)); if (m.plastic === 'bilinear') { const H = (at20(m.E) * m.Et) / (at20(m.E) - m.Et); L.push('*PLASTIC', g9(m.Sy / U.P) + ', 0.', g9((m.Sy + H) / U.P) + ', 1.'); } else if (m.plastic === 'multi' && m.curve) L.push('*PLASTIC', ...m.curve.map((r) => g9(r[1] / U.P) + ', ' + g9(r[0]))); if (m.ortho || (m.hyper && m.hyper !== 'none')) left.add('the special model of ' + m.name); }
    const ans = active(doc, res, o), body = [];
    for (const c of doc.connections) if (!c.off && c.kind === 'contact') { const a = surfSet(c.id + 'a', c.name + '_a', pickOf(doc, geom, mesh, c.a)), b = surfSet(c.id + 'b', c.name + '_b', pickOf(doc, geom, mesh, c.b)); if (c.type === 'bonded') body.push('*TIE, NAME=' + nm(c.name), b + ', ' + a); else body.push('*SURFACE INTERACTION, NAME=' + nm(c.name) + '_i', ...(c.type === 'frictional' ? ['*FRICTION', g9(c.mu)] : []), '*CONTACT PAIR, INTERACTION=' + nm(c.name) + '_i', b + ', ' + a); } else if (!c.off) left.add(c.name);
    const steps = [];
    for (const a of ans) {
      const S1 = ['*STEP, NAME=' + nm(a.name) + (a.set.large ? ', NLGEOM=YES' : ''), a.type === 'modal' ? '*FREQUENCY' : '*STATIC', a.type === 'modal' ? String(a.set.nModes) : '1., 1.'], B = ['*BOUNDARY, OP=NEW'], C = ['*CLOAD, OP=NEW'], D = [];
      for (const l of a.loads) {
        if (l.off) continue; const pk = l.scope ? pickOf(doc, geom, mesh, l.scope) : null, set = () => (names.has(a.id + l.id) ? names.get(a.id + l.id) : nset(a.id + l.id, l.name, pk.nodes));
        if (l.kind === 'fixed') B.push(set() + ', 1, 6'); else if (l.kind === 'disp') { const s = set(); [l.ux, l.uy, l.uz].forEach((v, k) => { if (v !== null && v !== undefined && v !== '') B.push(s + ', ' + (k + 1) + ', ' + (k + 1) + ', ' + g9(val0(v) / U.L)); }); } else if (l.kind === 'fixedRot') { const s = set(); [l.rx, l.ry, l.rz].forEach((v, k) => { if (v) B.push(s + ', ' + (k + 4) + ', ' + (k + 4)); }); }
        else if (a.type === 'modal') continue; else if (l.kind === 'force') for (const [n, f] of spread(mesh.X, pk, vecOf(l))) f.forEach((v, k) => { if (Math.abs(v) > 1e-12) C.push(n + 1 + ', ' + (k + 1) + ', ' + g9(v / U.F)); });
        else if (l.kind === 'pressure' && l.dirBy !== 'vector') D.push(surfSet(a.id + l.id, l.name, pk) + ', P, ' + g9(val0(l.p) / U.P)); else if (l.kind === 'gravity' || l.kind === 'accel') { const v = l.kind === 'gravity' ? mul(unit(l.dir), TR.g0) : mul(vecOf(l), -1); D.push(', GRAV, ' + g9(len(v) / U.L) + ', ' + unit(v).map(g9).join(', ')); } else left.add(l.name);
      }
      if (B.length > 1) S1.push(...B); if (C.length > 1) S1.push(...C); if (D.length) S1.push('*DSLOAD, OP=NEW', ...D.filter((d) => !d.startsWith(',')), ...(D.some((d) => d.startsWith(',')) ? ['*DLOAD, OP=NEW', ...D.filter((d) => d.startsWith(','))] : []));
      steps.push(...S1.filter((x, i) => !(x === '*DSLOAD, OP=NEW' && !D.some((d) => !d.startsWith(',')) && i)), '*OUTPUT, FIELD, VARIABLE=PRESELECT', '*END STEP');
    }
    if (left.size) L.splice(3, 0, '** Not written: ' + [...left].join(', ')); void sys;
    return [...L, ...body, ...steps, ''].join('\n');
  };

  IO.writeBdf = function (doc, geom, mesh, result, res, o) {
    const { U } = deckSys(doc), left = new Set(), bulk = [], ans = active(doc, res, o);
    const sf = (x) => { // the most digits that fit in 8 columns, with a decimal point as the format demands
      if (typeof x === 'string') return x.padEnd(8).slice(0, 8); if (Number.isInteger(x) && !Object.is(x, -0) && sf.int) return String(x).padEnd(8); if (Math.abs(x) < 1e-30) return '0.      ';
      for (let d = 7; d > 0; d--) { let s = (+x).toPrecision(d); if (/e/.test(s) || Math.abs(x) < 1e-3 || Math.abs(x) >= 1e7) { s = (+x).toExponential(d - 1).replace('e', '').replace(/^(-?\d)(?=[+-])/, '$1.'); } else if (!s.includes('.')) s += '.'; if (s.length <= 8) return s.padEnd(8); } return '0.      ';
    }, int = (x) => String(x).padEnd(8), card = (k, f) => { let s = k.padEnd(8); f.forEach((x, i) => { if (i && i % 8 === 0) s = s.trimEnd() + '\n        '; s += x == null ? '        ' : x; }); bulk.push(s.trimEnd()); };
    const big = (x) => { let s = (+x).toPrecision(12); if (!/[.e]/.test(s)) s += '.'; if (/e/.test(s)) s = (+x).toExponential(9); return s.slice(0, 16).padEnd(16); };
    for (let i = 0; i < mesh.nn; i++) { bulk.push(('GRID*'.padEnd(8) + String(i + 1).padEnd(16) + ''.padEnd(16) + big(mesh.X[3 * i] / U.L) + big(mesh.X[3 * i + 1] / U.L)).trimEnd()); bulk.push('*'.padEnd(8) + big(mesh.X[3 * i + 2] / U.L).trimEnd()); }
    const TY = { tet4: 'CTETRA', tet10: 'CTETRA', hex8: 'CHEXA', hex20: 'CHEXA', wedge6: 'CPENTA', wedge15: 'CPENTA', pyr5: 'CPYRAM', shl3: 'CTRIA3', shl4: 'CQUAD4', tri3: 'CTRIA3', quad4: 'CQUAD4', beam2: 'CBAR' }, MID = { hex20: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 16, 17, 18, 19, 12, 13, 14, 15], wedge15: [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 9, 10, 11] };
    doc.parts.forEach((p, pi) => {
      if (p.suppressed) return; const pid = pi + 1, mid = Math.max(0, doc.materials.findIndex((q) => q.id === p.mat)) + 1; bulk.push('$ Femap Property ' + pid + ' : ' + p.name.replace(/[\r\n]/g, ' '));
      if (p.kind === 'solid') card('PSOLID', [int(pid), int(mid)]); else if (p.kind === 'surface') card('PSHELL', [int(pid), int(mid), sf(p.thick / U.L), int(mid), null, int(mid)]); else { const s = TR.mat && TR.mat.section ? TR.mat.section(p) : null; if (s) card('PBAR', [int(pid), int(mid), sf(s.A / U.L ** 2), sf(s.Iy / U.L ** 4), sf(s.Iz / U.L ** 4), sf(s.J / U.L ** 4)]); else left.add('section of ' + p.name); }
      for (const b of mesh.blocks) if (b.part === p.id) { const k = TY[b.type], n = TR.ET[b.type].npe; if (!k) { left.add(b.type + ' elements'); continue; } for (let e = 0; e < b.ne; e++) { let c = Array.from(b.conn.subarray(e * n, (e + 1) * n), (x) => x + 1); if (MID[b.type]) c = MID[b.type].map((q) => c[q]); card(k, [int(b.e0 + e + 1), int(pid), ...c.map(int), ...(k === 'CBAR' ? (p.up || [0, 0, 1]).map(sf) : [])]); } }
    });
    doc.materials.forEach((m, i) => card('MAT1', [int(i + 1), sf(at20(m.E) / U.P), null, sf(at20(m.nu)), sf(m.rho / U.rho), sf(at20(m.alpha) * U.dT)]));
    const cc = ans.flatMap((a, i) => ['SUBCASE ' + (i + 1), '  LABEL = ' + a.name, '  SPC = ' + (i + 1), a.type === 'modal' ? '  METHOD = ' + (i + 1) : '  LOAD = ' + (i + 1)]);
    ans.forEach((a, i) => {
      const sid = i + 1; if (a.type === 'modal') card('EIGRL', [int(sid), null, null, int(a.set.nModes)]); else card('LOAD', [int(sid), '1.      ', '1.      ', int(100 + sid)]);
      for (const l of a.loads) {
        if (l.off) continue; const pk = l.scope ? pickOf(doc, geom, mesh, l.scope) : null, spc1 = (c) => { const n = Array.from(pk.nodes, (x) => x + 1); for (let q = 0; q < n.length; q += 6) card('SPC1', [int(sid), int(c), ...n.slice(q, q + 6).map(int)]); };
        if (l.kind === 'fixed') spc1('123456'); else if (l.kind === 'disp') { const v = [l.ux, l.uy, l.uz], z = v.map((x, k) => (x !== null && x !== undefined && x !== '' && val0(x) === 0 ? k + 1 : '')).join(''); if (z) spc1(z); v.forEach((x, k) => { if (x !== null && x !== undefined && x !== '' && val0(x)) for (const n of pk.nodes) card('SPC', [int(sid), int(n + 1), int(k + 1), sf(val0(x) / U.L)]); }); } else if (l.kind === 'fixedRot') spc1((l.rx ? '4' : '') + (l.ry ? '5' : '') + (l.rz ? '6' : ''));
        else if (a.type === 'modal') continue; else if (l.kind === 'force') for (const [n, f] of spread(mesh.X, pk, vecOf(l))) card('FORCE', [int(100 + sid), int(n + 1), int(0), sf(1 / U.F), ...f.map(sf)]);
        else if (l.kind === 'pressure' && l.dirBy !== 'vector') { const p = val0(l.p) / U.P; for (const g of pk.facets) for (let q = 0; q < g.n; q++) { const b = mesh.blocks.find((x) => g.elem[q] >= x.e0 && g.elem[q] < x.e0 + x.ne), E = TR.ET[b.type], eid = int(g.elem[q] + 1); if (E.dim === 2) { card('PLOAD4', [int(100 + sid), eid, sf(-p)]); continue; } const f = E.faces[g.side[q]], nc = E.order === 2 ? f.length / 2 : f.length, c = f.slice(0, nc).map((x) => b.conn[(g.elem[q] - b.e0) * E.npe + x] + 1); let g3 = c[2]; if (E.nc === 4) g3 = b.conn[(g.elem[q] - b.e0) * E.npe + [0, 1, 2, 3].find((x) => !f.slice(0, 3).includes(x))] + 1; card('PLOAD4', [int(100 + sid), eid, sf(p), null, null, null, int(c[0]), nc === 3 && E.nc !== 4 ? null : int(g3)]); } }
        else if (l.kind === 'gravity' || l.kind === 'accel') { const v = l.kind === 'gravity' ? mul(unit(l.dir), TR.g0) : mul(vecOf(l), -1); card('GRAV', [int(100 + sid), int(0), sf(len(v) / U.L), ...unit(v).map(sf)]); } else left.add(l.name);
      }
    });
    for (const c of doc.connections) if (!c.off) left.add(c.name);
    return ['$ ' + doc.name.replace(/[\r\n]/g, ' ') + ', written by Cribwork', '$ Units: ' + U.text, ...(left.size ? ['$ Not written: ' + [...left].join(', ')] : []), 'SOL ' + (ans.length && ans.every((a) => a.type === 'modal') ? 103 : 101), 'CEND', 'DISPLACEMENT = ALL', 'STRESS = ALL', ...cc, 'BEGIN BULK', 'PARAM,POST,-1', 'PARAM,AUTOSPC,YES', ...bulk, 'ENDDATA', ''].join('\n');
  };

  /* 3MF out: one object per part, plain zip without compression */
  const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = t[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }; })();
  function zipUp(files) {
    const enc = new TextEncoder(), list = files.map(([n, d]) => ({ n: enc.encode(n), d: typeof d === 'string' ? enc.encode(d) : d })), size = list.reduce((s, f) => s + 76 + 2 * f.n.length + f.d.length, 22), u8 = new Uint8Array(size), dv = new DataView(u8.buffer); let p = 0;
    const same = (f, q) => { dv.setUint16(q, 20, true); dv.setUint32(q + 6, 0x5c210000, true); dv.setUint32(q + 10, f.crc, true); dv.setUint32(q + 14, f.d.length, true); dv.setUint32(q + 18, f.d.length, true); dv.setUint16(q + 22, f.n.length, true); }; // version, flags, stored, date, crc, sizes, name length
    for (const f of list) { f.at = p; f.crc = CRC(f.d); dv.setUint32(p, 0x04034b50, true); same(f, p + 4); u8.set(f.n, p + 30); u8.set(f.d, p + 30 + f.n.length); p += 30 + f.n.length + f.d.length; }
    const dir = p; for (const f of list) { dv.setUint32(p, 0x02014b50, true); dv.setUint16(p + 4, 20, true); same(f, p + 6); dv.setUint32(p + 42, f.at, true); u8.set(f.n, p + 46); p += 46 + f.n.length; }
    dv.setUint32(p, 0x06054b50, true); dv.setUint16(p + 8, list.length, true); dv.setUint16(p + 10, list.length, true); dv.setUint32(p + 12, p - dir, true); dv.setUint32(p + 16, dir, true); return u8;
  }
  IO.write3MF = function (doc, geom, mesh, result, res, o) {
    const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), gs = geom.parts.filter((g) => g.kind === 'solid' && (!(o && o.parts) || o.parts.includes(g.id))), f = (v) => +(v * 1000).toPrecision(9);
    if (!gs.length) TR.fail('There are no solid parts to write.', 'Add a solid part first.');
    const cols = gs.map((g) => { const p = doc.parts.find((q) => q.id === g.id) || {}, m = doc.materials.find((q) => q.id === p.mat); return { name: p.name || 'Part', c: p.color || (m && m.color) || '#9aa5a8', mat: m ? m.name : 'Material' }; }), L = ['<?xml version="1.0" encoding="UTF-8"?>', '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">', '<metadata name="Title">' + x(doc.name) + '</metadata><metadata name="Application">Cribwork</metadata>', '<resources><basematerials id="1000">' + cols.map((c) => '<base name="' + x(c.mat) + '" displaycolor="' + c.c.toUpperCase() + 'FF"/>').join('') + '</basematerials>'];
    gs.forEach((g, i) => { L.push('<object id="' + (i + 1) + '" type="model" name="' + x(cols[i].name) + '" pid="1000" pindex="' + i + '"><mesh><vertices>'); for (let k = 0; k < g.V.length; k += 3) L.push('<vertex x="' + f(g.V[k]) + '" y="' + f(g.V[k + 1]) + '" z="' + f(g.V[k + 2]) + '"/>'); L.push('</vertices><triangles>'); for (let k = 0; k < g.T.length; k += 3) L.push('<triangle v1="' + g.T[k] + '" v2="' + g.T[k + 1] + '" v3="' + g.T[k + 2] + '"/>'); L.push('</triangles></mesh></object>'); });
    L.push('</resources><build>' + gs.map((g, i) => '<item objectid="' + (i + 1) + '"/>').join('') + '</build></model>');
    return zipUp([['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'], ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'], ['3D/3dmodel.model', L.join('\n')]]);
  };
})();
