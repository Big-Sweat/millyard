/* Rillwork file formats: meshes from other programs in, meshes and results out.

   Written from the published descriptions of each format:
     Gmsh 2.2 and 4.x text and binary, SU2, OpenFOAM polyMesh, legacy VTK, VTU (text, base64, appended, zlib),
     the text .msh used by several commercial solvers, ZIP, TAR, GZIP, CSV and STL.

   Plugs in through MR.importers, MR.exporters, MR.commands, MR.ext (recording frames), MR.schemaExt and MR.pageExt.
   Importers return a mesh in the shape mesh.js describes, plus
     mesh.notes          sentences the user should see (what was skipped, guessed or joined)
     mesh.interiorZones  [{name, faces}] named interior surfaces (fans, planes); face numbers as in the mesh
     mesh.fileData       {cell:{name:{n, data}}, node:{...}} numbers that came with the file, if any */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const need = (ok, msg) => {
    if (!ok) throw Error(msg);
    return ok;
  };
  const list = a => (a.length > 6 ? a.slice(0, 5).join(', ') + ' and ' + (a.length - 5) + ' more' : a.join(', '));

  /* ---------- growing number lists ---------- */
  class Ints {
    constructor(n = 1024) {
      this.a = new Int32Array(n);
      this.n = 0;
    }
    push(v) {
      if (this.n === this.a.length) {
        const b = new Int32Array(this.n * 2 + 16);
        b.set(this.a);
        this.a = b;
      }
      this.a[this.n++] = v;
    }
    done() {
      return this.n === this.a.length ? this.a : this.a.slice(0, this.n);
    }
  }

  /* ---------- reading text quickly ---------- */
  const bytes = d =>
    d instanceof Uint8Array
      ? d
      : typeof d === 'string'
        ? new TextEncoder().encode(d)
        : ArrayBuffer.isView(d)
          ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
          : new Uint8Array(d);
  const text = (b, i = 0, j = b.length) => {
    let s = '';
    for (; i < j; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(j, i + 8192)));
    return s;
  };
  const utf8 = b => new TextDecoder().decode(b);
  const P10 = Array.from({ length: 23 }, (_, i) => 10 ** i);
  class Scan {
    constructor(data, i = 0, n) {
      this.b = bytes(data);
      this.i = i;
      this.n = n === undefined ? this.b.length : n;
    }
    ws() {
      const b = this.b;
      while (this.i < this.n && b[this.i] <= 32) this.i++;
    }
    end() {
      this.ws();
      return this.i >= this.n;
    }
    near() {
      return text(this.b, this.i, Math.min(this.n, this.i + 24))
        .replace(/\s+/g, ' ')
        .trim();
    }
    int() {
      const b = this.b;
      this.ws();
      let i = this.i,
        neg = false,
        v = 0;
      if (b[i] === 45 || b[i] === 43) neg = b[i++] === 45;
      const s = i;
      for (; i < this.n; i++) {
        const c = b[i] - 48;
        if (c < 0 || c > 9) break;
        v = v * 10 + c;
      }
      if (i === s) throw Error(this.i >= this.n ? 'The file ends early.' : 'Expected a whole number but found "' + this.near() + '".');
      this.i = i;
      return neg ? -v : v;
    }
    hex() {
      const b = this.b;
      this.ws();
      let i = this.i,
        v = 0;
      const s = i;
      for (; i < this.n; i++) {
        const c = b[i];
        let d;
        if (c >= 48 && c <= 57) d = c - 48;
        else if (c >= 97 && c <= 102) d = c - 87;
        else if (c >= 65 && c <= 70) d = c - 55;
        else break;
        v = v * 16 + d;
      }
      if (i === s) throw Error(this.i >= this.n ? 'The file ends early.' : 'Expected a hexadecimal number but found "' + this.near() + '".');
      this.i = i;
      return v;
    }
    num() {
      const b = this.b;
      this.ws();
      const s = this.i;
      let i = s,
        neg = false,
        m = 0,
        digits = 0,
        e = 0,
        any = false,
        odd = false;
      if (b[i] === 45 || b[i] === 43) neg = b[i++] === 45;
      for (; i < this.n; i++) {
        const c = b[i] - 48;
        if (c < 0 || c > 9) break;
        any = true;
        if (m || c) digits++;
        m = m * 10 + c;
      }
      if (b[i] === 46) {
        for (i++; i < this.n; i++) {
          const c = b[i] - 48;
          if (c < 0 || c > 9) break;
          any = true;
          if (m || c) digits++;
          m = m * 10 + c;
          e--;
        }
      }
      if (!any) {
        const w = /^[-+]?(nan|inf(inity)?)/i.exec(text(b, s, Math.min(this.n, s + 10)));
        if (!w) throw Error(s >= this.n ? 'The file ends early.' : 'Expected a number but found "' + this.near() + '".');
        this.i = s + w[0].length;
        return /nan/i.test(w[0]) ? NaN : w[0][0] === '-' ? -Infinity : Infinity;
      }
      const c = b[i] | 32;
      if (c === 101 || c === 100) {
        // e or Fortran d
        let j = i + 1,
          en = false,
          x = 0;
        if (b[j] === 45 || b[j] === 43) en = b[j++] === 45;
        const t = j;
        for (; j < this.n; j++) {
          const q = b[j] - 48;
          if (q < 0 || q > 9) break;
          x = x * 10 + q;
        }
        if (j > t) {
          i = j;
          e += en ? -x : x;
          odd = c === 100;
        }
      }
      this.i = i;
      if (digits <= 15 && e >= -22 && e <= 22) {
        const v = e < 0 ? m / P10[-e] : m * P10[e];
        return neg ? -v : v;
      }
      const t = text(b, s, i);
      return Number(odd ? t.replace(/d/i, 'e') : t);
    }
    word() {
      this.ws();
      const s = this.i;
      while (this.i < this.n && this.b[this.i] > 32) this.i++;
      return text(this.b, s, this.i);
    }
    line() {
      const s = this.i;
      let i = s;
      while (i < this.n && this.b[i] !== 10) i++;
      this.i = Math.min(this.n, i + 1);
      return utf8(this.b.subarray(s, i)).trim();
    }
    skipLine() {
      const k = this.b.indexOf(10, this.i);
      this.i = k < 0 || k >= this.n ? this.n : k + 1;
    }
    is(s) {
      for (let k = 0; k < s.length; k++) if (this.b[this.i + k] !== s.charCodeAt(k)) return false;
      return true;
    }
    find(s, from = this.i) {
      const c = s.charCodeAt(0),
        b = this.b;
      for (let i = b.indexOf(c, from); i >= 0 && i < this.n; i = b.indexOf(c, i + 1)) {
        let k = 1;
        while (k < s.length && b[i + k] === s.charCodeAt(k)) k++;
        if (k === s.length) return i;
      }
      return -1;
    }
    expect(ch) {
      this.ws();
      if (this.b[this.i] !== ch.charCodeAt(0)) throw Error('Expected "' + ch + '" but found "' + this.near() + '".');
      this.i++;
    }
    eat(ch) {
      this.ws();
      if (this.b[this.i] !== ch.charCodeAt(0)) return false;
      this.i++;
      return true;
    }
  }

  /* ---------- elements to faces ----------
     Local faces of the usual elements, in the node order Gmsh, SU2 and VTK share. */
  const SHAPES = {
    tri: {
      dim: 2,
      n: 3,
      faces: [
        [0, 1],
        [1, 2],
        [2, 0],
      ],
    },
    quad: {
      dim: 2,
      n: 4,
      faces: [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
      ],
    },
    tet: {
      dim: 3,
      n: 4,
      faces: [
        [0, 2, 1],
        [0, 1, 3],
        [1, 2, 3],
        [2, 0, 3],
      ],
    },
    pyramid: {
      dim: 3,
      n: 5,
      faces: [
        [0, 3, 2, 1],
        [0, 1, 4],
        [1, 2, 4],
        [2, 3, 4],
        [3, 0, 4],
      ],
    },
    wedge: {
      dim: 3,
      n: 6,
      faces: [
        [0, 2, 1],
        [3, 4, 5],
        [0, 1, 4, 3],
        [1, 2, 5, 4],
        [2, 0, 3, 5],
      ],
    },
    hex: {
      dim: 3,
      n: 8,
      faces: [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ],
    },
  };
  // finds the two cells on each side of every face with one hash table of plain integers
  class FaceTable {
    constructor(guess) {
      let s = 1024;
      while (s < guess * 1.4 && s < 1 << 26) s *= 2;
      this.mask = s - 1;
      this.head = new Int32Array(s).fill(-1);
      this.next = new Ints(guess);
      this.off = new Ints(guess + 1);
      this.off.push(0);
      this.nod = new Ints(guess * 4);
      this.own = new Ints(guess);
      this.nei = new Ints(guess);
      this.t = new Int32Array(64);
      this.triple = 0;
    }
    hash(t, n) {
      let sum = 0,
        lo = 0x7fffffff,
        hi = -1;
      for (let i = 0; i < n; i++) {
        const v = t[i];
        sum = (sum + v) | 0;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      let h = Math.imul(sum, 0x9e3779b1) ^ Math.imul(lo, 0x85ebca6b) ^ Math.imul(hi, 0xc2b2ae35);
      h ^= h >>> 15;
      return h & this.mask;
    }
    find(t, n, h = this.hash(t, n)) {
      const off = this.off.a,
        nod = this.nod.a,
        next = this.next.a;
      for (let f = this.head[h]; f >= 0; f = next[f]) {
        const o = off[f];
        if (off[f + 1] - o !== n) continue;
        let all = true;
        for (let i = 0; i < n && all; i++) {
          let hit = false;
          for (let k = 0; k < n; k++)
            if (nod[o + k] === t[i]) {
              hit = true;
              break;
            }
          all = hit;
        }
        if (all) return f;
      }
      return -1;
    }
    // t holds n nodes in order; repeated nodes of collapsed elements are dropped
    add(t, n, c, least) {
      let k = 0;
      for (let i = 0; i < n; i++) if (t[i] !== t[(i + n - 1) % n]) t[k++] = t[i];
      n = k;
      if (n < least) return -1;
      const h = this.hash(t, n),
        f = this.find(t, n, h);
      if (f >= 0) {
        if (this.nei.a[f] >= 0) {
          this.triple++;
          return f;
        }
        this.nei.a[f] = c;
        return f;
      }
      const g = this.own.n;
      for (let i = 0; i < n; i++) this.nod.push(t[i]);
      this.off.push(this.nod.n);
      this.own.push(c);
      this.nei.push(-1);
      this.next.push(this.head[h]);
      this.head[h] = g;
      return g;
    }
  }
  /* Builds faces from elements.
     els: {kind: names[], type: per element index into kind, off, conn, zone}; polygons use kind 'polygon'; polyhedra use kind 'polyhedron' with
     streams[e] = [n0, a, b, c..., n1, ...] (their faces). bnd: {off, conn, zone} boundary elements that carry a name. */
  function fromElements(dim, nodes, els, bnd, info) {
    const ne = els.type.length,
      T = new FaceTable(Math.max(1000, Math.round(ne * (dim === 3 ? 3 : 2)))),
      { off, conn, type, kind } = els,
      least = dim,
      shapes = kind.map(k => SHAPES[k] || null);
    let t = T.t,
      c = 0;
    const cz = new Ints(ne),
      from = new Ints(ne); // element behind each cell, to carry data across
    for (let e = 0; e < ne; e++) {
      const s = shapes[type[e]],
        o = off[e],
        k = kind[type[e]];
      if (s) {
        if (s.dim !== dim) continue;
        for (const F of s.faces) {
          for (let i = 0; i < F.length; i++) t[i] = conn[o + F[i]];
          T.add(t, F.length, c, least);
        }
      } else if (k === 'polygon') {
        if (dim !== 2) continue;
        const n = off[e + 1] - o;
        for (let i = 0; i < n; i++) {
          t[0] = conn[o + i];
          t[1] = conn[o + ((i + 1) % n)];
          if (t[0] !== t[1]) T.add(t, 2, c, 2);
        }
      } else if (k === 'polyhedron') {
        if (dim !== 3) continue;
        const st = els.streams[e];
        for (let i = 0; i < st.length; ) {
          const n = st[i++];
          if (n > t.length) t = T.t = new Int32Array(n * 2);
          for (let q = 0; q < n; q++) t[q] = st[i++];
          T.add(t, n, c, 3);
        }
      } else continue;
      cz.push(els.zone[e]);
      from.push(e);
      c++;
    }
    need(c, dim === 3 ? 'This file has no volume cells, only surfaces. Fill the volume with cells in your mesher first.' : 'This file has no cells.');
    need(!T.triple, 'In this mesh ' + T.triple + ' faces are shared by three or more cells. Check for overlapping or repeated cells.');
    const nf = T.own.n,
      tag = new Int32Array(nf).fill(-1);
    let lost = 0;
    if (bnd)
      for (let b = 0; b < bnd.zone.length; b++) {
        const o = bnd.off[b],
          n = bnd.off[b + 1] - o;
        if (n > t.length) t = T.t = new Int32Array(n * 2);
        let k = 0;
        for (let i = 0; i < n; i++) if (conn_ne(bnd.conn, o, i, n)) t[k++] = bnd.conn[o + i];
        const f = T.find(t, k);
        if (f < 0) lost++;
        else tag[f] = bnd.zone[b];
      }
    if (lost) info.notes.push(lost + ' named boundary elements do not lie on any cell and were skipped.');
    return finish({
      ...info,
      dim,
      nodes,
      fOff: T.off.done(),
      fN: T.nod.done(),
      owner: T.own.done(),
      neigh: T.nei.done(),
      tag,
      nc: c,
      cellZone: cz.done(),
      from: from.done(),
    });
  }
  const conn_ne = (a, o, i, n) => a[o + i] !== a[o + ((i + n - 1) % n)];

  /* ---------- from raw faces to a finished mesh ----------
     raw: {dim, nodes, fOff, fN, owner, neigh, tag (zone per face or -1), nc, zones:[{name,type}], cellZone, cellZones, pairs:[{a,b}], notes, axi, params} */
  function finish(raw) {
    const p = raw.params || {},
      notes = raw.notes || [],
      { dim, fOff, fN, owner, neigh, tag } = raw;
    let { nodes, nc } = raw;
    const nf = owner.length,
      nn = nodes.length / 3;
    need(nf && nc, 'No cells were found in this file.');
    for (let k = 0; k < fN.length; k++)
      if (!(fN[k] >= 0 && fN[k] < nn)) throw Error('The file refers to point ' + (fN[k] + 1) + ', but it only has ' + nn + ' points.');
    // points nobody uses
    const use = new Int32Array(nn).fill(-1);
    let m = 0;
    for (let k = 0; k < fN.length; k++) if (use[fN[k]] < 0) use[fN[k]] = -2;
    for (let i = 0; i < nn; i++) if (use[i] === -2) use[i] = m++;
    const X = new Float64Array(3 * m),
      s = +p.scale > 0 ? +p.scale : 1;
    let bad = 0;
    for (let i = 0; i < nn; i++)
      if (use[i] >= 0)
        for (let d = 0; d < 3; d++) {
          const v = nodes[3 * i + d] * s;
          if (!isFinite(v)) bad++;
          X[3 * use[i] + d] = v;
        }
    need(!bad, 'Some point coordinates in this file are not numbers.');
    const N = new Int32Array(fN.length);
    for (let k = 0; k < N.length; k++) N[k] = use[fN[k]];
    nodes = X;
    if (dim === 2) flat2D(nodes, notes);
    // faces that touch each other but were never joined: repeated points
    if (p.merge !== false && !raw.merged) {
      const r = weld(raw, nodes, N, notes);
      if (r) return finish(r);
    }
    // faces no cell owns, and cells with too few faces
    const nfc = new Uint8Array(nc);
    for (let f = 0; f < nf; f++) {
      if (nfc[owner[f]] < 255) nfc[owner[f]]++;
      if (neigh[f] >= 0 && nfc[neigh[f]] < 255) nfc[neigh[f]]++;
    }
    let open = 0;
    for (let c = 0; c < nc; c++) if (nfc[c] < dim + 1) open++;
    if (open) notes.push(open + ' cells are not closed. The mesh may be damaged; check its quality before you run.');
    // periodic pairs turn two boundary faces into one interior face
    const pairOf = new Int32Array(nf).fill(-1),
      gone = new Uint8Array(nf),
      per = [];
    for (const q of raw.pairs || []) {
      const T = shiftOf(q, N, fOff, nodes);
      if (!T) {
        notes.push(
          '"' +
            q.names.join('" and "') +
            '" repeat by rotation. Rillwork joins only boundaries that repeat by a straight shift, so they were left as separate boundaries.',
        );
        continue;
      }
      q.a.forEach((f, i) => {
        pairOf[f] = q.b[i];
        gone[q.b[i]] = 1;
      });
      per.push({ T, faces: q.a });
      notes.push('"' + q.names.join('" and "') + '" were joined as a repeating pair.');
    }
    // named interior surfaces
    const zones = (raw.zones || []).map(z => ({ ...z })),
      order = new Int32Array(nf - per.reduce((a, q) => a + q.faces.length, 0)),
      inner = new Map();
    // walls with a cell on each side close the list of faces between cells; the heat add-on turns each into two walls that heat can cross
    const both = new Set(raw.bothSides || []),
      thinOut = [];
    let k = 0;
    for (let f = 0; f < nf; f++) if (neigh[f] >= 0 && !(tag[f] >= 0 && both.has(tag[f]))) order[k++] = f;
    const perOut = [];
    for (const q of per) {
      perOut.push({ start: k, count: q.faces.length, T: q.T });
      for (const f of q.faces) order[k++] = f;
    }
    for (const z of both) {
      const start = k;
      for (let f = 0; f < nf; f++) if (neigh[f] >= 0 && tag[f] === z) order[k++] = f;
      if (k > start) thinOut.push({ name: zones[z].name, start, count: k - start });
    }
    const nInt = k;
    for (let i = 0; i < nInt; i++) {
      const f = order[i];
      if (tag[f] >= 0 && pairOf[f] < 0 && !both.has(tag[f])) (inner.get(tag[f]) || inner.set(tag[f], []).get(tag[f])).push(i);
    }
    // outside faces without a name are split at sharp corners
    const free = [];
    for (let f = 0; f < nf; f++) if (neigh[f] < 0 && pairOf[f] < 0 && !gone[f] && !(tag[f] >= 0)) free.push(f);
    let T = tag;
    if (free.length) {
      T = tag.slice();
      const made = split(
        free,
        { dim, nodes, fOff, N, owner, axisY: !!raw.axi, angle: p.angle },
        zones.map(z => z.name),
      );
      made.forEach(q => {
        const id = zones.length;
        zones.push({ name: q.name, type: q.type });
        for (const f of q.faces) T[f] = id;
      });
      if (!raw.quiet) {
        const all = free.length === nf - nInt - 0;
        notes.push(
          (all
            ? 'This file does not name its boundaries, so the outside was split at sharp corners: '
            : free.length + ' outside faces had no name and were grouped at sharp corners: ') +
            list(made.map(q => q.name)) +
            '. Set the type of each one.',
        );
      }
    }
    const zoneOut = [],
      count = new Int32Array(zones.length);
    for (let f = 0; f < nf; f++) if (neigh[f] < 0 && pairOf[f] < 0 && !gone[f]) count[T[f]]++;
    const at = new Int32Array(zones.length);
    let pos = nInt;
    zones.forEach((z, i) => {
      at[i] = pos;
      if (count[i]) zoneOut.push({ name: z.name, type: z.type || MR.guessType(z.name), start: pos, count: count[i] });
      pos += count[i];
    });
    for (let f = 0; f < nf; f++) if (neigh[f] < 0 && pairOf[f] < 0 && !gone[f]) order[at[T[f]]++] = f;
    uniqueNames(zoneOut);
    const out = order.length,
      fo = new Int32Array(out + 1),
      ow = new Int32Array(out),
      ng = new Int32Array(out);
    let t = 0;
    for (let i = 0; i < out; i++) t += fOff[order[i] + 1] - fOff[order[i]];
    const fn = new Int32Array(t);
    t = 0;
    for (let i = 0; i < out; i++) {
      const f = order[i];
      for (let q = fOff[f]; q < fOff[f + 1]; q++) fn[t++] = N[q];
      fo[i + 1] = t;
      ow[i] = owner[f];
      ng[i] = pairOf[f] >= 0 ? owner[pairOf[f]] : neigh[f];
    }
    const mesh = {
      dim,
      nodes,
      fOff: fo,
      fN: fn,
      owner: ow,
      neigh: ng,
      nInt,
      nf: out,
      nc,
      zones: zoneOut,
      cellZone: raw.cellZone || new Int32Array(nc),
      cellZones: raw.cellZones && raw.cellZones.length ? raw.cellZones : [{ name: 'fluid', type: 'fluid' }],
      axi: !!raw.axi || (dim === 2 && zoneOut.some(z => z.type === 'axis')),
      notes,
    };
    if (perOut.length) mesh.per = perOut;
    if (thinOut.length) mesh.thin = thinOut;
    if (inner.size)
      mesh.interiorZones = [...inner].map(([z, faces]) => ({ name: zones[z].name, type: zones[z].type, faces: Int32Array.from(faces) }));
    dropEmptyCellZones(mesh);
    uniqueNames(mesh.cellZones);
    const id = renumber(mesh);
    if (raw.data) mesh.fileData = carry(raw.data, raw.from, id, use, nc, m);
    const g = MR.geometry(mesh);
    if (g.bad) notes.push(g.bad + ' cells are folded or inside out. Results near them cannot be trusted.');
    if (mesh.axi) {
      let low = 0;
      for (let i = 1; i < nodes.length; i += 3) low = Math.min(low, nodes[i]);
      const q = MR.quality(mesh, g),
        tol = 1e-6 * (q.hi[1] - q.lo[1]);
      if (low < -tol) notes.push('This is an axisymmetric mesh with points below the axis (y less than 0). Move it so the axis lies on y = 0.');
      else for (let i = 1; i < nodes.length; i += 3) if (nodes[i] < 0) nodes[i] = 0;
    }
    return mesh;
  }
  function uniqueNames(zs) {
    const seen = new Set();
    for (const z of zs) {
      z.name =
        String(z.name || 'zone')
          .trim()
          .replace(/\s+/g, '-') || 'zone';
      const b = z.name;
      for (let k = 2; seen.has(z.name); k++) z.name = b + '-' + k;
      seen.add(z.name);
    }
  }
  function dropEmptyCellZones(m) {
    const n = new Int32Array(m.cellZones.length);
    for (let c = 0; c < m.nc; c++) n[m.cellZone[c]]++;
    if (n.every(v => v)) return;
    const id = [];
    let k = 0;
    n.forEach((v, i) => (id[i] = v ? k++ : -1));
    m.cellZones = m.cellZones.filter((_, i) => n[i]);
    for (let c = 0; c < m.nc; c++) m.cellZone[c] = id[m.cellZone[c]];
  }
  // a flat mesh drawn in another plane is turned into x and y
  function flat2D(X, notes) {
    const lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < X.length; i++) {
      const d = i % 3;
      if (X[i] < lo[d]) lo[d] = X[i];
      if (X[i] > hi[d]) hi[d] = X[i];
    }
    const e = hi.map((v, d) => v - lo[d]),
      L = Math.max(...e);
    if (e[2] > 1e-6 * L) {
      const a = e[0] <= 1e-6 * L ? [1, 2] : e[1] <= 1e-6 * L ? [0, 2] : null;
      need(a, 'This is a curved surface in 3D, not a flat 2D mesh or a volume mesh. Rillwork needs one of those.');
      for (let i = 0; i < X.length; i += 3) {
        const u = X[i + a[0]],
          v = X[i + a[1]];
        X[i] = u;
        X[i + 1] = v;
      }
      notes.push('The mesh was drawn in the ' + 'xyz'[a[0]] + 'z plane and has been turned into x and y.');
    }
    for (let i = 2; i < X.length; i += 3) X[i] = 0;
  }
  // Repeated points: when unnamed outside faces lie exactly on top of each other, join their points and match the faces again.
  function weld(raw, nodes, N, notes) {
    const { fOff, owner, neigh, tag, dim } = raw,
      nf = owner.length,
      nn = nodes.length / 3;
    const lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < nodes.length; i++) {
      const d = i % 3;
      if (nodes[i] < lo[d]) lo[d] = nodes[i];
      if (nodes[i] > hi[d]) hi[d] = nodes[i];
    }
    const tol = 1e-9 * Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1e-300,
      seen = new Map();
    let hits = 0;
    const key = (x, y, z) => Math.round((x - lo[0]) / tol / 8) + ',' + Math.round((y - lo[1]) / tol / 8) + ',' + Math.round((z - lo[2]) / tol / 8);
    const nb = [];
    for (let f = 0; f < nf; f++) if (neigh[f] < 0 && !(tag[f] >= 0)) nb.push(f);
    if (nb.length < 2 || nb.length > 3e6) return null;
    for (const f of nb) {
      let x = 0,
        y = 0,
        z = 0;
      const o = fOff[f],
        n = fOff[f + 1] - o;
      for (let k = o; k < o + n; k++) {
        x += nodes[3 * N[k]] / n;
        y += nodes[3 * N[k] + 1] / n;
        z += nodes[3 * N[k] + 2] / n;
      }
      const q = key(x, y, z);
      if (seen.has(q)) hits++;
      else seen.set(q, f);
    }
    if (!hits) return null;
    // map every point to the first one at the same place
    const first = new Map(),
      to = new Int32Array(nn);
    let joined = 0;
    for (let i = 0; i < nn; i++) {
      const q = key(nodes[3 * i], nodes[3 * i + 1], nodes[3 * i + 2]),
        j = first.get(q);
      if (j === undefined) {
        first.set(q, i);
        to[i] = i;
      } else {
        to[i] = j;
        joined++;
      }
    }
    if (!joined) return null;
    const T = new FaceTable(nf),
      tg = new Ints(nf);
    for (let f = 0; f < nf; f++) {
      const o = fOff[f],
        n = fOff[f + 1] - o;
      if (n > T.t.length) T.t = new Int32Array(2 * n);
      for (let k = 0; k < n; k++) T.t[k] = to[N[o + k]];
      if (neigh[f] >= 0) {
        // already joined: enter it complete
        const g = T.add(T.t, n, owner[f], dim);
        if (g >= 0) T.nei.a[g] = neigh[f];
        if (g === tg.n) tg.push(tag[f]);
      } else {
        const g = T.add(T.t, n, owner[f], dim);
        if (g === tg.n) tg.push(tag[f]);
        else if (g >= 0 && tag[f] >= 0) tg.a[g] = tag[f];
      }
    }
    notes.push(joined + ' repeated points were joined, which connected ' + hits + ' pairs of touching faces.');
    return {
      ...raw,
      nodes,
      fOff: T.off.done(),
      fN: T.nod.done(),
      owner: T.own.done(),
      neigh: T.nei.done(),
      tag: tg.done(),
      merged: true,
      params: { ...raw.params, scale: 1 },
      data: raw.data && { ...raw.data, node: {} },
      notes,
    };
  }
  function shiftOf(q, N, fOff, X) {
    const mid = f => {
      const s = [0, 0, 0],
        o = fOff[f],
        n = fOff[f + 1] - o;
      for (let k = o; k < o + n; k++) for (let d = 0; d < 3; d++) s[d] += X[3 * N[k] + d] / n;
      return s;
    };
    const T = [0, 0, 0],
      all = [];
    for (let i = 0; i < q.a.length; i++) {
      const a = mid(q.a[i]),
        b = mid(q.b[i]),
        t = b.map((v, d) => v - a[d]);
      all.push(t);
      for (let d = 0; d < 3; d++) T[d] += t[d] / q.a.length;
    }
    const L = Math.hypot(...T);
    return L > 0 && all.every(t => Math.hypot(t[0] - T[0], t[1] - T[1], t[2] - T[2]) < 1e-4 * L) ? T : null;
  }
  // groups unnamed outside faces into smooth patches
  function split(free, o, taken) {
    const { dim, nodes: X, fOff, N } = o,
      cos = Math.cos(((o.angle || 40) * Math.PI) / 180),
      nrm = new Float64Array(3 * free.length),
      ctr = new Float64Array(3 * free.length),
      at = new Map(),
      lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    free.forEach((f, i) => {
      const a = fOff[f],
        n = fOff[f + 1] - a;
      let x = 0,
        y = 0,
        z = 0;
      for (let k = 0; k < n; k++) {
        const p = 3 * N[a + k],
          q = 3 * N[a + ((k + 1) % n)];
        if (dim === 3) {
          x += (X[p + 1] - X[q + 1]) * (X[p + 2] + X[q + 2]);
          y += (X[p + 2] - X[q + 2]) * (X[p] + X[q]);
          z += (X[p] - X[q]) * (X[p + 1] + X[q + 1]);
        }
        for (let d = 0; d < 3; d++) {
          ctr[3 * i + d] += X[p + d] / n;
          lo[d] = Math.min(lo[d], X[p + d]);
          hi[d] = Math.max(hi[d], X[p + d]);
        }
      }
      if (dim === 2) {
        const p = 3 * N[a],
          q = 3 * N[a + 1];
        x = X[q + 1] - X[p + 1];
        y = X[p] - X[q];
      }
      const L = Math.hypot(x, y, z) || 1;
      nrm[3 * i] = x / L;
      nrm[3 * i + 1] = y / L;
      nrm[3 * i + 2] = z / L;
      for (let k = 0; k < (dim === 2 ? 2 : n); k++) {
        const u = N[a + k],
          v = dim === 2 ? u : N[a + ((k + 1) % n)],
          key = u < v ? u * 4294967296 + v : v * 4294967296 + u,
          l = at.get(key);
        if (l) l.push(i);
        else at.set(key, [i]);
      }
    });
    const group = new Int32Array(free.length).fill(-1),
      out = [];
    for (let s = 0; s < free.length; s++) {
      if (group[s] >= 0) continue;
      const g = out.length,
        Q = [s];
      group[s] = g;
      for (let h = 0; h < Q.length; h++) {
        const i = Q[h],
          a = fOff[free[i]],
          n = fOff[free[i] + 1] - a;
        for (let k = 0; k < (dim === 2 ? 2 : n); k++) {
          const u = N[a + k],
            v = dim === 2 ? u : N[a + ((k + 1) % n)];
          for (const j of at.get(u < v ? u * 4294967296 + v : v * 4294967296 + u)) {
            if (group[j] >= 0) continue;
            if (Math.abs(nrm[3 * i] * nrm[3 * j] + nrm[3 * i + 1] * nrm[3 * j + 1] + nrm[3 * i + 2] * nrm[3 * j + 2]) < cos) continue;
            group[j] = g;
            Q.push(j);
          }
        }
      }
      out.push(Q);
    }
    const names = new Set(taken),
      L = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]),
      made = [];
    let count = 0;
    out.sort((a, b) => b.length - a.length);
    const rest = out.length > 60 ? out.splice(59).flat() : null;
    for (const Q of out) {
      let name = '',
        type = 'wall';
      for (let d = 0; d < dim && !name; d++)
        for (const [side, w] of [
          ['min', lo[d]],
          ['max', hi[d]],
        ])
          if (!name && Q.every(i => Math.abs(ctr[3 * i + d] - w) < 1e-6 * L && Math.abs(nrm[3 * i + d]) > 0.999)) name = 'xyz'[d] + '-' + side;
      if (o.axisY && name === 'y-min' && Math.abs(lo[1]) < 1e-6 * L) [name, type] = ['axis', 'axis'];
      if (!name) name = 'surface-' + ++count;
      while (names.has(name)) name = 'surface-' + ++count;
      names.add(name);
      made.push({ name, type, faces: Q.map(i => free[i]) });
    }
    if (rest) made.push({ name: names.has('surface-other') ? 'surface-other-2' : 'surface-other', type: 'wall', faces: rest.map(i => free[i]) });
    return made;
  }
  // neighbours close together in memory (Cuthill-McKee); returns the new number of each cell
  function renumber(m) {
    const { nc, nInt, nf, owner, neigh } = m,
      cnt = new Int32Array(nc + 1);
    for (let f = 0; f < nInt; f++) {
      cnt[owner[f] + 1]++;
      cnt[neigh[f] + 1]++;
    }
    for (let c = 0; c < nc; c++) cnt[c + 1] += cnt[c];
    const adj = new Int32Array(cnt[nc]),
      pos = cnt.slice();
    for (let f = 0; f < nInt; f++) {
      adj[pos[owner[f]]++] = neigh[f];
      adj[pos[neigh[f]]++] = owner[f];
    }
    const id = new Int32Array(nc).fill(-1),
      q = new Int32Array(nc);
    let head = 0,
      tail = 0;
    const seed = m.zones.length ? owner[m.zones[0].start] : 0;
    for (let s = -1; s < nc; s++) {
      const c0 = s < 0 ? seed : s;
      if (id[c0] >= 0) continue;
      id[c0] = tail;
      q[tail++] = c0;
      while (head < tail) {
        const c = q[head++];
        for (let k = cnt[c]; k < cnt[c + 1]; k++)
          if (id[adj[k]] < 0) {
            id[adj[k]] = tail;
            q[tail++] = adj[k];
          }
      }
    }
    const cz = new Int32Array(nc);
    for (let c = 0; c < nc; c++) cz[id[c]] = m.cellZone[c];
    for (let f = 0; f < nf; f++) {
      owner[f] = id[owner[f]];
      if (neigh[f] >= 0) neigh[f] = id[neigh[f]];
    }
    m.cellZone = cz;
    return id;
  }
  function carry(data, from, id, use, nc, nn) {
    const out = { cell: {}, node: {} };
    for (const k in data.cell || {}) {
      const { n, data: a } = data.cell[k],
        b = new Float64Array(n * nc);
      for (let c = 0; c < nc; c++) for (let d = 0; d < n; d++) b[n * id[c] + d] = a[n * (from ? from[c] : c) + d];
      out.cell[k] = { n, data: b };
    }
    for (const k in data.node || {}) {
      const { n, data: a } = data.node[k],
        b = new Float64Array(n * nn);
      for (let i = 0; i < use.length; i++) if (use[i] >= 0) for (let d = 0; d < n; d++) b[n * use[i] + d] = a[n * i + d];
      out.node[k] = { n, data: b };
    }
    return out;
  }

  /* ---------- Gmsh ---------- */
  const GMSH = {
    1: ['line', 2],
    2: ['tri', 3],
    3: ['quad', 4],
    4: ['tet', 4],
    5: ['hex', 8],
    6: ['wedge', 6],
    7: ['pyramid', 5],
    8: ['line', 3],
    9: ['tri', 6],
    10: ['quad', 9],
    11: ['tet', 10],
    12: ['hex', 27],
    13: ['wedge', 18],
    14: ['pyramid', 14],
    15: ['point', 1],
    16: ['quad', 8],
    17: ['hex', 20],
    18: ['wedge', 15],
    19: ['pyramid', 13],
    20: ['tri', 9],
    21: ['tri', 10],
    22: ['tri', 12],
    23: ['tri', 15],
    24: ['tri', 15],
    25: ['tri', 21],
    26: ['line', 4],
    27: ['line', 5],
    28: ['line', 6],
    29: ['tet', 20],
    30: ['tet', 35],
    31: ['tet', 56],
    36: ['quad', 16],
    37: ['quad', 25],
    38: ['quad', 36],
    92: ['hex', 64],
    93: ['hex', 125],
  };
  const CORNERS = { point: 1, line: 2, tri: 3, quad: 4, tet: 4, pyramid: 5, wedge: 6, hex: 8 },
    DIM = { point: 0, line: 1, tri: 2, quad: 2, tet: 3, pyramid: 3, wedge: 3, hex: 3 };
  // collects elements of every dimension, then sorts them into cells and boundary pieces
  class Elements {
    constructor(guess = 4096) {
      this.kind = Object.keys(CORNERS);
      this.type = new Ints(guess);
      this.off = new Ints(guess + 1);
      this.off.push(0);
      this.conn = new Ints(guess * 4);
      this.zone = new Ints(guess);
      this.curved = 0;
      this.has = {};
    }
    add(kind, zone) {
      // the caller pushes the nodes first
      this.type.push(this.kind.indexOf(kind));
      this.off.push(this.conn.n);
      this.zone.push(zone);
      this.has[kind] = (this.has[kind] || 0) + 1;
    }
    get dim() {
      return Math.max(-1, ...Object.keys(this.has).map(k => DIM[k]));
    }
  }
  function assemble(nodes, E, groupOf, info) {
    const dim = E.dim;
    need(dim >= 2, 'This file has no cells: only points or lines. Mesh the ' + 'area or volume first.');
    if (E.curved) info.notes.push('Curved (higher-order) elements were read as straight ones, using their corner points.');
    const type = E.type.a,
      off = E.off.a,
      conn = E.conn.a,
      zone = E.zone.a,
      bo = new Ints(),
      bc = new Ints(),
      bz = new Ints(),
      cz = [],
      bzs = [],
      cId = new Map(),
      bId = new Map(),
      cellZone = new Int32Array(E.type.n);
    bo.push(0);
    for (let e = 0; e < E.type.n; e++) {
      const d = DIM[E.kind[type[e]]];
      if (d === dim) {
        let i = cId.get(zone[e]);
        if (i === undefined) {
          i = cz.length;
          cId.set(zone[e], i);
          const g = groupOf(dim, zone[e]);
          cz.push({ name: g.name, type: g.type || (/solid/i.test(g.name) && !/fluid/i.test(g.name) ? 'solid' : 'fluid') });
        }
        cellZone[e] = i;
      } else if (d === dim - 1) {
        let i = bId.get(zone[e]);
        if (i === undefined) {
          const g = groupOf(dim - 1, zone[e]);
          i = g.skip ? -1 : bzs.length;
          bId.set(zone[e], i);
          if (i >= 0) bzs.push({ name: g.name, type: g.type || MR.guessType(g.name) });
        }
        if (i < 0) continue;
        for (let k = off[e]; k < off[e + 1]; k++) bc.push(conn[k]);
        bo.push(bc.n);
        bz.push(i);
      }
    }
    return fromElements(
      dim,
      nodes,
      { kind: E.kind, type: E.type.done(), off: E.off.done(), conn: E.conn.done(), zone: cellZone },
      { off: bo.done(), conn: bc.done(), zone: bz.done() },
      { ...info, zones: bzs, cellZones: cz },
    );
  }
  function readGmsh(data, params = {}) {
    const s = new Scan(data),
      notes = [];
    let at = s.find('$MeshFormat', 0);
    need(at >= 0, 'This does not look like a Gmsh mesh.');
    s.i = at;
    s.skipLine();
    const ver = s.num(),
      bin = s.int() === 1,
      ds = s.int();
    need(
      ver >= 2 && ver < 5,
      'This Gmsh file is version ' + ver + '. Rillwork reads versions 2.2 and 4.1: in Gmsh, choose one of them under File, Export.',
    );
    need(!bin || ds === 8, 'This binary Gmsh file uses an unusual number size. Save it as text instead.');
    s.skipLine();
    let dv = null,
      le = true;
    if (bin) {
      dv = new DataView(s.b.buffer, s.b.byteOffset, s.b.byteLength);
      le = dv.getInt32(s.i, true) === 1;
      s.i += 4;
    }
    const I = bin ? () => ((s.i += 4), dv.getInt32(s.i - 4, le)) : () => s.int(),
      Z = bin ? () => ((s.i += 8), Number(dv.getBigUint64(s.i - 8, le))) : () => s.int(),
      R = bin ? () => ((s.i += 8), dv.getFloat64(s.i - 8, le)) : () => s.num();
    const names = {}, // "dim:tag" -> name
      ent = {}; // "dim:entity" -> first physical tag
    let nodes = null,
      idOf = null,
      E = null,
      periodic = [];
    const sect = n => {
      s.i = s.find(n, 0);
      if (s.i < 0) {
        s.i = 0;
        return false;
      }
      s.skipLine();
      return true;
    };
    if (sect('$PhysicalNames')) {
      const n = s.int();
      s.skipLine();
      for (let k = 0; k < n; k++) {
        const m = /^(\d+)\s+(-?\d+)\s+"?(.*?)"?$/.exec(s.line());
        if (m) names[m[1] + ':' + m[2]] = m[3];
      }
    }
    if (ver >= 4 && sect('$Entities')) {
      const c = [Z(), Z(), Z(), Z()];
      for (let d = 0; d < 4; d++)
        for (let k = 0; k < c[d]; k++) {
          const t = I();
          for (let q = 0; q < (d === 0 && ver > 4.05 ? 3 : 6); q++) R();
          const np = Z();
          for (let q = 0; q < np; q++) {
            const v = I();
            if (!q) ent[d + ':' + t] = Math.abs(v);
          }
          if (d) for (let q = Z(); q > 0; q--) I();
        }
    }
    need(!/\$PartitionedEntities/.test(text(s.b, 0, Math.min(s.n, 4e5))), 'This Gmsh mesh is split into partitions. Export it without partitions.');
    need(sect('$Nodes'), 'This Gmsh file has no $Nodes section.');
    const place = (tag, i) => {
      if (tag >= idOf.length) {
        const b = new Int32Array(tag * 2 + 1024).fill(-1);
        b.set(idOf);
        idOf = b;
      }
      idOf[tag] = i;
    };
    if (ver < 4) {
      const n = s.int();
      if (bin) s.skipLine();
      nodes = new Float64Array(3 * n);
      idOf = new Int32Array(n + 1024).fill(-1);
      for (let k = 0; k < n; k++) {
        place(I(), k);
        nodes[3 * k] = R();
        nodes[3 * k + 1] = R();
        nodes[3 * k + 2] = R();
      }
    } else {
      const nb = Z(),
        n = Z();
      if (ver > 4.05) {
        Z();
        Z();
      }
      nodes = new Float64Array(3 * n);
      idOf = new Int32Array(n + 1024).fill(-1);
      let k = 0;
      for (let b = 0; b < nb; b++) {
        const d = I();
        I();
        const par = I(),
          m = Z();
        if (ver > 4.05) {
          for (let q = 0; q < m; q++) place(Z(), k + q);
          for (let q = 0; q < m; q++, k++) {
            nodes[3 * k] = R();
            nodes[3 * k + 1] = R();
            nodes[3 * k + 2] = R();
            if (par) for (let u = 0; u < d; u++) R();
          }
        } else
          for (let q = 0; q < m; q++, k++) {
            place(I(), k);
            nodes[3 * k] = R();
            nodes[3 * k + 1] = R();
            nodes[3 * k + 2] = R();
          }
      }
    }
    need(sect('$Elements'), 'This Gmsh file has no $Elements section.');
    const other = {};
    const take = (t, zone, read) => {
      const K = GMSH[t];
      if (!K) throw Error('This Gmsh file has elements of type ' + t + ', which Rillwork cannot read.');
      const c = CORNERS[K[0]];
      if (K[1] > c) E.curved++;
      for (let q = 0; q < K[1]; q++) {
        const v = read();
        if (q < c) {
          const i = idOf[v];
          if (i === undefined || i < 0) throw Error('The Gmsh file refers to point ' + v + ', which it does not define.');
          E.conn.push(i);
        }
      }
      E.add(K[0], zone);
    };
    // zone numbers: physical tag, or minus the geometric entity when there is no physical group
    if (ver < 4) {
      const n = s.int();
      E = new Elements(n);
      if (bin) {
        s.skipLine();
        for (let k = 0; k < n; ) {
          const t = I(),
            m = I(),
            nt = I();
          for (let q = 0; q < m; q++, k++) {
            I();
            let z = 0,
              e = 0;
            for (let u = 0; u < nt; u++) {
              const v = I();
              if (u === 0) z = v;
              if (u === 1) e = v;
            }
            take(t, z > 0 ? z : -e - 1, I);
          }
        }
      } else
        for (let k = 0; k < n; k++) {
          s.int();
          const t = s.int(),
            nt = s.int();
          let z = 0,
            e = 0;
          for (let u = 0; u < nt; u++) {
            const v = s.int();
            if (u === 0) z = v;
            if (u === 1) e = v;
          }
          take(t, z > 0 ? z : -e - 1, () => s.int());
        }
    } else {
      const nb = Z(),
        n = Z();
      if (ver > 4.05) {
        Z();
        Z();
      }
      E = new Elements(n);
      const tagOf = ver > 4.05 ? Z : I;
      for (let b = 0; b < nb; b++) {
        let d = I(),
          e = I();
        if (ver <= 4.05) [d, e] = [e, d];
        const t = I(),
          m = Z(),
          z = ent[d + ':' + e] || -e - 1;
        for (let q = 0; q < m; q++) {
          tagOf();
          take(t, z, tagOf);
        }
      }
    }
    if (!bin && sect('$Periodic')) {
      const n = s.int();
      for (let k = 0; k < n; k++) {
        const d = s.int(),
          a = s.int(),
          b = s.int();
        s.ws();
        if (ver > 4.05) for (let q = s.int(); q > 0; q--) s.num();
        else if (s.is('Affine')) s.skipLine();
        const c = s.int();
        for (let q = 0; q < 2 * c; q++) s.int();
        periodic.push([d, a, b]);
      }
    }
    const dim = E.dim,
      groupOf = (d, z) => {
        if (z >= 0) return { name: names[d + ':' + z] || (d === dim ? 'zone-' : 'boundary-') + z };
        return { name: (d === dim ? 'region-' : d === 2 ? 'surface-' : 'curve-') + (-z - 1) };
      };
    const mesh = assemble(nodes, E, groupOf, { notes, params });
    const pl = periodic.filter(q => q[0] === dim - 1);
    if (pl.length) {
      const nm = q => groupOf(dim - 1, ent[dim - 1 + ':' + q] || -q - 1).name;
      notes.push(
        'The file marks repeating boundaries (' +
          list(pl.map(q => nm(q[1]) + ' and ' + nm(q[2]))) +
          '). To join them, use Make Periodic under Geometry and Mesh.',
      );
    }
    return mesh;
  }

  /* ---------- SU2 ---------- */
  const VTK = {
    1: ['point', 1],
    3: ['line', 2],
    5: ['tri', 3],
    8: ['pixel', 4],
    9: ['quad', 4],
    10: ['tet', 4],
    11: ['voxel', 8],
    12: ['hex', 8],
    13: ['wedge', 6],
    14: ['pyramid', 5],
    21: ['line', 3],
    22: ['tri', 6],
    23: ['quad', 8],
    24: ['tet', 10],
    25: ['hex', 20],
    26: ['wedge', 15],
    27: ['pyramid', 13],
    28: ['quad', 9],
    29: ['hex', 27],
    32: ['wedge', 18],
    33: ['hex', 24],
    34: ['tri', 7],
    37: ['pyramid', 14],
  };
  function readSU2(data, params = {}) {
    const s = new Scan(data),
      notes = [],
      E = new Elements(),
      marks = [];
    let dim = 0,
      nodes = null,
      zones = 1;
    const head = () => {
      // next "KEY= rest" line, skipping comments and blanks
      while (!s.end()) {
        if (s.b[s.i] === 37) {
          s.skipLine();
          continue;
        }
        const l = s.line(),
          m = /^([A-Z_]+)\s*=\s*(.*?)\s*(%.*)?$/i.exec(l);
        if (m) return [m[1].toUpperCase(), m[2]];
      }
      return null;
    };
    const elem = (zone, n) => {
      for (let k = 0; k < n; k++) {
        s.ws();
        while (s.b[s.i] === 37) {
          s.skipLine();
          s.ws();
        }
        const t = s.int(),
          K = VTK[t];
        need(K && K[0] !== 'pixel' && K[0] !== 'voxel', 'This SU2 file has an element of type ' + t + ', which Rillwork cannot read.');
        for (let q = 0; q < K[1]; q++) {
          const v = s.int();
          if (q < CORNERS[K[0]]) E.conn.push(v);
        }
        if (K[1] > CORNERS[K[0]]) E.curved++;
        E.add(K[0], zone);
        s.skipLine();
      }
    };
    for (let h; (h = head()); ) {
      const [k, v] = h;
      if (k === 'NZONE') zones = parseInt(v);
      else if (k === 'IZONE') {
        if (parseInt(v) > 1) {
          notes.push('The file holds ' + zones + ' separate meshes. Only the first was read.');
          break;
        }
      } else if (k === 'NDIME') dim = parseInt(v);
      else if (k === 'NELEM') elem(0, parseInt(v));
      else if (k === 'NPOIN') {
        need(dim === 2 || dim === 3, 'This SU2 file does not say whether it is 2D or 3D (NDIME).');
        const n = parseInt(v);
        nodes = new Float64Array(3 * n);
        for (let i = 0; i < n; i++) {
          s.ws();
          while (s.b[s.i] === 37) {
            s.skipLine();
            s.ws();
          }
          for (let d = 0; d < dim; d++) nodes[3 * i + d] = s.num();
          s.skipLine();
        }
      } else if (k === 'MARKER_TAG') marks.push(v);
      else if (k === 'MARKER_ELEMS') elem(marks.length, parseInt(v));
    }
    need(nodes, 'No points were found. This does not look like an SU2 mesh.');
    const keep = marks.map((n, i) => (/^SEND_RECEIVE$/i.test(n) ? -1 : i));
    return assemble(nodes, E, (d, z) => (d === E.dim ? { name: 'fluid' } : { name: marks[z - 1] || 'boundary', skip: keep[z - 1] < 0 }), {
      notes,
      params,
    });
  }

  /* ---------- text .msh with numbered sections ----------
     Faces are listed with the cells on both sides, so no matching is needed. All counts are hexadecimal. */
  const BC = {
    2: 'interior',
    3: 'wall',
    4: 'pressure-inlet',
    5: 'pressure-outlet',
    7: 'symmetry',
    8: 'shadow',
    9: 'far-field',
    10: 'velocity-inlet',
    12: 'periodic',
    14: 'jump',
    20: 'mass-flow-inlet',
    24: 'interface',
    31: 'parent',
    36: 'outflow',
    37: 'axis',
  };
  function readSections(data, params = {}) {
    const s = new Scan(data),
      b = s.b,
      notes = [],
      info = {},
      faces = [],
      cells = [],
      links = [];
    let dim = 0,
      nodes = null,
      nTotal = 0,
      hadBody = false;
    const skip = () => {
      // from just inside a "(" to just past its ")"; text in quotes may hold brackets
      let d = 1,
        q = false;
      for (; s.i < s.n; s.i++) {
        const c = b[s.i];
        if (c === 34 && b[s.i - 1] !== 92) q = !q;
        else if (!q) {
          if (c === 40) d++;
          else if (c === 41 && --d === 0) {
            s.i++;
            return;
          }
        }
      }
    };
    const head = () => {
      s.expect('(');
      const H = [];
      while (!s.eat(')')) H.push(s.hex());
      return H;
    };
    while (!s.end()) {
      if (b[s.i] !== 40) {
        s.i++;
        continue;
      }
      s.i++;
      s.ws();
      if (b[s.i] < 48 || b[s.i] > 57) {
        skip();
        continue;
      }
      const id = s.int();
      if (id === 2) {
        dim = s.int();
        skip();
      } else if (id === 10) {
        const H = head();
        if (!H[0]) nTotal = Math.max(nTotal, H[2] || 0);
        else {
          const nd = H[4] === 2 || H[4] === 3 ? H[4] : dim || 3,
            need3 = 3 * Math.max(nTotal, H[2]);
          if (!nodes || nodes.length < need3) {
            const x = new Float64Array(need3);
            if (nodes) x.set(nodes);
            nodes = x;
          }
          if (s.eat('(')) {
            for (let k = H[1] - 1; k < H[2]; k++) for (let d = 0; d < nd; d++) nodes[3 * k + d] = s.num();
            hadBody = true;
            s.eat(')');
          }
        }
        skip();
      } else if (id === 12) {
        const H = head();
        if (H[0]) cells.push(H);
        skip();
      } else if (id === 13) {
        const H = head();
        if (H[0] && s.eat('(')) {
          const n = H[2] - H[1] + 1,
            ft = H[4] || 0,
            mixed = ft === 0 || ft === 5 || ft > 5,
            F = {
              zone: H[0],
              first: H[1],
              bc: H[3],
              n,
              off: new Int32Array(n + 1),
              nod: new Ints(n * (mixed ? 4 : ft)),
              a: new Int32Array(n),
              c: new Int32Array(n),
            };
          for (let k = 0; k < n; k++) {
            const m = mixed ? s.hex() : ft;
            for (let q = 0; q < m; q++) F.nod.push(s.hex() - 1);
            F.off[k + 1] = F.nod.n;
            F.a[k] = s.hex() - 1;
            F.c[k] = s.hex() - 1;
          }
          s.eat(')');
          faces.push(F);
        }
        skip();
      } else if (id === 18) {
        const H = head(),
          L = [];
        if (s.eat('(')) {
          while (!s.eat(')')) L.push(s.hex());
          links.push({ a: H[2], b: H[3], L });
        }
        skip();
      } else if (id === 39 || id === 45) {
        s.expect('(');
        const z = s.int(),
          ty = s.word();
        s.ws();
        const st = s.i;
        while (s.i < s.n && b[s.i] > 32 && b[s.i] !== 41) s.i++;
        info[z] = { type: ty.toLowerCase(), name: text(b, st, s.i) };
        skip();
        skip();
      } else if (id === 2010 || id === 2012 || id === 2013 || id === 3010 || id === 3012 || id === 3013 || id === 2041 || id === 3041)
        throw Error('This .msh is binary. Save it again with binary output turned off, or export it as a text (ASCII) .msh from your mesher.');
      else skip();
    }
    need(nodes && hadBody && faces.length, 'No mesh was found in this file. It needs text sections for points and faces.');
    // cells that only exist as parents of refined ones are left out
    let nc = 0;
    for (const F of faces) for (let k = 0; k < F.n; k++) nc = Math.max(nc, F.a[k] + 1, F.c[k] + 1);
    for (const H of cells) nc = Math.max(nc, H[2]);
    const cid = new Int32Array(nc).fill(0),
      cellZones = [],
      zoneOf = new Int32Array(nc);
    let dead = 0;
    for (const H of cells) {
      const z = info[H[0]] || {},
        off = H[3] === 0 || H[3] === 32;
      if (!off) cellZones.push({ name: z.name || 'fluid-' + H[0], type: z.type === 'solid' ? 'solid' : 'fluid' });
      for (let c = H[1] - 1; c < H[2]; c++) {
        if (off) {
          cid[c] = -1;
          dead++;
        } else zoneOf[c] = cellZones.length - 1;
      }
    }
    let live = 0;
    for (let c = 0; c < nc; c++) if (cid[c] >= 0) cid[c] = live++;
    if (dead) notes.push('The mesh was refined earlier: ' + dead + ' replaced cells were left out.');
    const cz = new Int32Array(live);
    for (let c = 0; c < nc; c++) if (cid[c] >= 0) cz[cid[c]] = zoneOf[c];
    const off = new Ints(),
      nod = new Ints(),
      own = new Ints(),
      nei = new Ints(),
      tag = new Ints(),
      zones = [],
      num = new Map(), // file face number -> our face, for repeating pairs
      wantNum = links.length > 0,
      twoSided = [],
      bothSides = [],
      loose = [],
      perZones = {};
    off.push(0);
    const put = (F, k, a, c, z) => {
      for (let q = F.off[k]; q < F.off[k + 1]; q++) nod.push(F.nod.a[q]);
      off.push(nod.n);
      own.push(a);
      nei.push(c);
      tag.push(z);
      if (wantNum) num.set(F.first + k, own.n - 1);
    };
    for (const F of faces) {
      const kind = BC[F.bc] || 'wall',
        z = info[F.zone] || {},
        name = z.name || (kind === 'interior' ? 'interior-' : 'zone-') + F.zone;
      if (kind === 'parent') continue;
      let id = -1;
      if (kind !== 'interior' || !/^(default-)?int(erior)?([-_:.\d]|$)/i.test(name)) {
        id = zones.length;
        const type = { shadow: 'wall', periodic: 'wall', jump: 'wall', interface: 'wall', interior: 'wall' }[kind] || kind;
        zones.push({ name, type: /^(wall|interior)$/.test(kind) && kind === 'wall' && !z.name ? 'wall' : type, kind });
        if (kind === 'periodic' || kind === 'shadow') perZones[F.zone] = { id, name };
        if (kind === 'interface') loose.push(name);
      }
      let sh = -1;
      for (let k = 0; k < F.n; k++) {
        const a = F.a[k] >= 0 ? cid[F.a[k]] : -1,
          c = F.c[k] >= 0 ? cid[F.c[k]] : -1;
        if (a < 0 && c < 0) continue;
        if (a >= 0 && c >= 0 && kind === 'wall' && MR.splitSolids) {
          // a wall with cells on both sides stays one face here; `bothSides` marks it as a wall
          if (sh < 0) {
            sh = id;
            bothSides.push(id);
            twoSided.push(name);
          }
          put(F, k, a, c, id);
        } else if (a >= 0 && c >= 0 && kind === 'wall') {
          // a wall with fluid on both sides becomes two walls
          if (sh < 0) {
            sh = zones.length;
            zones.push({ name: name + '-other-side', type: 'wall', kind });
            twoSided.push(name);
          }
          put(F, k, a, -1, id);
          put(F, k, c, -1, sh);
        } else if (a >= 0) put(F, k, a, c, id);
        else put(F, k, c, -1, id);
      }
    }
    if (twoSided.length) notes.push('Walls with flow on both sides were given a second side: ' + list(twoSided) + '.');
    if (loose.length)
      notes.push(
        'These boundaries were meant to be joined to a different mesh, which Rillwork cannot do, so they are walls for now: ' + list(loose) + '.',
      );
    const pairs = [];
    for (const l of links) {
      const A = perZones[l.a],
        B = perZones[l.b];
      if (!A || !B) continue;
      const a = [],
        c = [];
      for (let k = 0; k + 1 < l.L.length; k += 2) {
        const x = num.get(l.L[k]),
          y = num.get(l.L[k + 1]);
        if (x !== undefined && y !== undefined) {
          a.push(x);
          c.push(y);
        }
      }
      if (a.length) pairs.push({ a, b: c, names: [A.name, B.name] });
      delete perZones[l.a];
      delete perZones[l.b];
    }
    const lone = Object.values(perZones).map(z => z.name);
    if (lone.length)
      notes.push(
        'Repeating boundaries without their partner list were left as walls: ' + list(lone) + '. To join them, use Make Periodic under Geometry and Mesh.',
      );
    if (!dim) dim = faces.every(F => F.off[1] === 2) ? 2 : 3;
    return finish({
      dim,
      nodes,
      fOff: off.done(),
      fN: nod.done(),
      owner: own.done(),
      neigh: nei.done(),
      tag: tag.done(),
      nc: live,
      zones,
      cellZone: cz,
      cellZones,
      pairs,
      notes,
      params,
      merged: true, // the file already says what touches what
      bothSides,
      axi: dim === 2 && zones.some(z => z.type === 'axis'),
    });
  }
  function readAnyMSH(data, params) {
    const b = bytes(data);
    if (b[0] === 0x89 && b[1] === 72 && b[2] === 68 && b[3] === 70)
      throw Error(
        'This is an HDF5 mesh (often .msh.h5), which Rillwork cannot open. Save it as a text (ASCII) .msh, or as Gmsh, SU2 or OpenFOAM, and import that.',
      );
    if (b[0] === 0x1f && b[1] === 0x8b) return gunzip(b).then(d => readAnyMSH(d, params));
    const top = text(b, 0, Math.min(b.length, 4096));
    if (/\$MeshFormat|\$Comments|\$NOD\b/.test(top)) {
      need(!/\$NOD\b/.test(top), 'This is a very old Gmsh file (version 1). Open it in Gmsh and export version 2.2 or 4.1.');
      return readGmsh(b, params);
    }
    if (/^\s*\(/.test(top)) return readSections(b, params);
    if (/NDIME\s*=/.test(top)) return readSU2(b, params);
    if (/^# vtk/i.test(top)) return readVTK(b, params);
    if (/<VTKFile/.test(top)) return readVTU(b, params);
    if (/^\s*Mesh(Version)?Formatted/i.test(top))
      throw Error('This is a Medit mesh. Convert it to Gmsh or SU2 first, for example by opening it in Gmsh.');
    throw Error('This .msh file is neither a Gmsh mesh nor a text mesh with numbered sections, so Rillwork cannot read it.');
  }

  /* ---------- OpenFOAM polyMesh ---------- */
  function foamFile(b, what) {
    const s = new Scan(b);
    const o = { s, bin: false, label: 4, scalar: 8, cls: '' };
    const h = s.find('FoamFile', 0);
    if (h >= 0) {
      const e = s.find('}', h),
        t = text(s.b, h, e),
        g = (k, d) => (new RegExp('\\b' + k + '\\s+"?([^";]+)').exec(t) || [0, d])[1];
      o.bin = /binary/.test(g('format', 'ascii'));
      o.cls = g('class', '');
      const a = g('arch', '');
      if (/label=64/.test(a)) o.label = 8;
      if (/scalar=32/.test(a)) o.scalar = 4;
      need(!/MSB/.test(a), 'The OpenFOAM file "' + what + '" was written on a big-endian machine, which Rillwork cannot read.');
      s.i = e + 1;
    }
    return o;
  }
  // skips blanks and both kinds of comment
  function gap(s) {
    for (;;) {
      s.ws();
      if (s.is('//')) s.skipLine();
      else if (s.is('/*')) {
        const e = s.find('*/', s.i + 2);
        s.i = e < 0 ? s.n : e + 2;
      } else return;
    }
  }
  function foamInts(o, n) {
    const s = o.s,
      a = new Int32Array(n);
    if (o.bin) {
      s.expect('(');
      const d = new DataView(s.b.buffer, s.b.byteOffset, s.b.byteLength);
      for (let k = 0; k < n; k++, s.i += o.label) a[k] = d.getInt32(s.i, true);
      s.expect(')');
      return a;
    }
    s.ws();
    if (s.eat('{')) {
      a.fill(s.int());
      s.expect('}');
      return a;
    }
    s.expect('(');
    for (let k = 0; k < n; k++) a[k] = s.int();
    s.expect(')');
    return a;
  }
  function readFoam(files, params = {}) {
    // files: {points, faces, owner, neighbour, boundary, cellZones?} as bytes
    const notes = [];
    for (const k of ['points', 'faces', 'owner', 'neighbour', 'boundary'])
      need(files[k], 'The OpenFOAM mesh is missing its "' + k + '" file. It needs points, faces, owner, neighbour and boundary.');
    const P = foamFile(files.points, 'points');
    gap(P.s);
    const nn = P.s.int(),
      nodes = new Float64Array(3 * nn);
    gap(P.s);
    P.s.expect('(');
    if (P.bin) {
      const d = new DataView(P.s.b.buffer, P.s.b.byteOffset, P.s.b.byteLength);
      for (let k = 0; k < 3 * nn; k++, P.s.i += P.scalar) nodes[k] = P.scalar === 8 ? d.getFloat64(P.s.i, true) : d.getFloat32(P.s.i, true);
    } else
      for (let k = 0; k < nn; k++) {
        P.s.expect('(');
        nodes[3 * k] = P.s.num();
        nodes[3 * k + 1] = P.s.num();
        nodes[3 * k + 2] = P.s.num();
        P.s.expect(')');
      }
    const F = foamFile(files.faces, 'faces');
    gap(F.s);
    let nf = F.s.int(),
      fOff,
      fN;
    gap(F.s);
    if (/Compact/.test(F.cls)) {
      fOff = foamInts(F, nf);
      nf--;
      gap(F.s);
      const n = F.s.int();
      gap(F.s);
      fN = foamInts(F, n);
    } else {
      need(!F.bin, 'The OpenFOAM "faces" file is in an unexpected binary layout. Write the mesh as text (writeFormat ascii).');
      const q = new Ints(nf * 4);
      fOff = new Int32Array(nf + 1);
      F.s.expect('(');
      for (let k = 0; k < nf; k++) {
        const n = F.s.int();
        F.s.expect('(');
        for (let j = 0; j < n; j++) q.push(F.s.int());
        F.s.expect(')');
        fOff[k + 1] = q.n;
      }
      fN = q.done();
    }
    const labels = (b, what) => {
      const o = foamFile(b, what);
      gap(o.s);
      const n = o.s.int();
      gap(o.s);
      return n ? foamInts(o, n) : new Int32Array(0);
    };
    const owner = labels(files.owner, 'owner'),
      ng = labels(files.neighbour, 'neighbour');
    need(owner.length === nf, 'The OpenFOAM files do not belong together: ' + nf + ' faces but ' + owner.length + ' owners.');
    const neigh = new Int32Array(nf).fill(-1);
    for (let f = 0; f < Math.min(ng.length, nf); f++) neigh[f] = ng[f];
    let nc = 0;
    for (let f = 0; f < nf; f++) nc = Math.max(nc, owner[f] + 1, neigh[f] + 1);
    // patches: name { type x; nFaces n; startFace s; ... }
    const B = foamFile(files.boundary, 'boundary'),
      zones = [],
      tag = new Int32Array(nf).fill(-1),
      patches = [];
    const body = text(B.s.b, B.s.i).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
    for (const m of body.matchAll(/([^\s{}();]+)\s*\{([^{}]*)\}/g)) {
      const g = k => (new RegExp('(?:^|[\\s;])' + k + '\\s+([^;]+);').exec(m[2]) || [])[1],
        q = {
          name: m[1].replace(/^"|"$/g, ''),
          type: (g('type') || 'patch').trim(),
          n: +g('nFaces') || 0,
          start: +g('startFace') || 0,
          mate: (g('neighbourPatch') || '').trim(),
        };
      patches.push(q);
    }
    need(patches.length || nf === ng.length, 'The OpenFOAM "boundary" file could not be read.');
    need(
      !patches.some(q => /^processor/.test(q.type) && q.n),
      'This OpenFOAM mesh is split over several processors. Run reconstructParMesh first, then import constant/polyMesh.',
    );
    const vague = [];
    patches.forEach((q, i) => {
      const guess = MR.guessType(q.name);
      let type = { wall: 'wall', symmetry: 'symmetry', symmetryPlane: 'symmetry', empty: 'symmetry', wedge: 'symmetry' }[q.type];
      if (!type) {
        type = guess;
        if (q.type === 'patch' && guess === 'wall' && !/wall/i.test(q.name)) {
          type = 'pressure-outlet';
          if (q.n) vague.push(q.name);
        }
      }
      zones.push({ name: q.name, type });
      for (let f = q.start; f < q.start + q.n && f < nf; f++) tag[f] = i;
    });
    if (vague.length) notes.push('Check these open boundaries, whose names do not say what they are; they start as outlets: ' + list(vague) + '.');
    // cell zones
    const cellZones = [{ name: 'fluid', type: 'fluid' }],
      cellZone = new Int32Array(nc);
    if (files.cellZones) {
      const o = foamFile(files.cellZones, 'cellZones'),
        s = o.s;
      try {
        for (;;) {
          const at = s.find('cellLabels', s.i);
          if (at < 0) break;
          const head = text(s.b, s.i, at).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' '),
            nm = [...head.matchAll(/([^\s{}();]+)\s*\{/g)].pop();
          s.i = at + 10;
          gap(s);
          if (s.is('List<label>')) s.i += 11;
          gap(s);
          const n = s.int(),
            L = n ? foamInts(o, n) : [],
            id = cellZones.length;
          const name = nm ? nm[1].replace(/^"|"$/g, '') : 'zone-' + id;
          cellZones.push({ name, type: /solid/i.test(name) && !/fluid/i.test(name) ? 'solid' : 'fluid' });
          for (const c of L) if (c < nc) cellZone[c] = id;
        }
      } catch (e) {
        notes.push('The cell zones could not be read and were left out.');
      }
    }
    // cyclic patches pair up face by face
    const pairs = [],
      done = new Set();
    for (const q of patches)
      if (/^cyclic/.test(q.type) && !done.has(q.name)) {
        const r = patches.find(z => z.name === q.mate);
        done.add(q.name);
        if (r) done.add(r.name);
        if (q.type === 'cyclic' && r && r.n === q.n && q.n)
          pairs.push({
            a: Array.from({ length: q.n }, (_, i) => q.start + i),
            b: Array.from({ length: q.n }, (_, i) => r.start + i),
            names: [q.name, r.name],
          });
        else notes.push('The repeating boundary "' + q.name + '" could not be joined and was left as it is.');
      }
    const raw = { dim: 3, nodes, fOff, fN, owner, neigh, tag, nc, zones, cellZone, cellZones, pairs, notes, params, merged: true };
    const kindOf = t => patches.map((q, i) => (q.type === t && q.n ? i : -1)).filter(i => i >= 0),
      E = kindOf('empty'),
      W = kindOf('wedge');
    if (E.length && params.keep3D !== true) return thin(raw, new Set(E), false);
    if (W.length === 2 && params.keep3D !== true) return thin(raw, new Set(W), true);
    return finish(raw);
  }
  // one-cell-thick meshes: back to 2D, flat ("empty" sides) or axisymmetric ("wedge" sides)
  function thin(raw, sides, wedge) {
    const { nodes: X, fOff, fN, owner, neigh, tag, nc, zones, notes } = raw,
      nf = owner.length;
    const normal = f => {
      let x = 0,
        y = 0,
        z = 0;
      const o = fOff[f],
        n = fOff[f + 1] - o,
        c = 3 * fN[o];
      for (let k = 1; k + 1 < n; k++) {
        const a = 3 * fN[o + k],
          b = 3 * fN[o + k + 1],
          ux = X[a] - X[c],
          uy = X[a + 1] - X[c + 1],
          uz = X[a + 2] - X[c + 2],
          vx = X[b] - X[c],
          vy = X[b + 1] - X[c + 1],
          vz = X[b + 2] - X[c + 2];
        x += uy * vz - uz * vy;
        y += uz * vx - ux * vz;
        z += ux * vy - uy * vx;
      }
      return [x, y, z];
    };
    const list2 = [];
    for (let f = 0; f < nf; f++) if (tag[f] >= 0 && sides.has(tag[f])) list2.push(f);
    const first = list2.length ? normal(list2[0]) : [0, 0, 1];
    let front;
    let coord;
    if (wedge) {
      const [ia, ib] = [...sides],
        fa = list2.filter(f => tag[f] === ia),
        sum = l => l.reduce((s, f) => normal(f).map((v, d) => v + s[d]), [0, 0, 0]),
        na = sum(fa),
        nb = sum(list2.filter(f => tag[f] === ib)),
        a = [na[1] * nb[2] - na[2] * nb[1], na[2] * nb[0] - na[0] * nb[2], na[0] * nb[1] - na[1] * nb[0]],
        L = Math.hypot(...a);
      need(L > 0, 'The wedge sides of this OpenFOAM mesh are parallel, so its axis cannot be found.');
      const big = a.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0),
        ax = a.map(v => (v / L) * Math.sign(big));
      front = fa;
      coord = i => {
        const x = X[3 * i],
          y = X[3 * i + 1],
          z = X[3 * i + 2],
          t = x * ax[0] + y * ax[1] + z * ax[2];
        return [t, Math.hypot(x - t * ax[0], y - t * ax[1], z - t * ax[2])];
      };
    } else {
      front = list2.filter(f => {
        const n = normal(f);
        return n[0] * first[0] + n[1] * first[1] + n[2] * first[2] > 0;
      });
      const d = first.map(Math.abs),
        k = d.indexOf(Math.max(...d)),
        [p, q] = k === 2 ? [0, 1] : k === 1 ? [0, 2] : [1, 2];
      coord = i => [X[3 * i + p], X[3 * i + q]];
    }
    if (front.length !== nc) {
      notes.push(
        'The mesh has ' + (wedge ? 'wedge' : 'empty') + ' sides but is more than one cell thick, so it was kept in 3D with those sides as symmetry.',
      );
      return finish(raw);
    }
    const nn = X.length / 3,
      inF = new Uint8Array(nn),
      nodes = new Float64Array(3 * nn);
    const conn = new Ints(4 * nc),
      off = new Ints(nc + 1),
      zone = new Int32Array(nc),
      type = new Int32Array(nc);
    off.push(0);
    front.forEach((f, i) => {
      for (let k = fOff[f]; k < fOff[f + 1]; k++) {
        inF[fN[k]] = 1;
        conn.push(fN[k]);
      }
      off.push(conn.n);
      zone[i] = raw.cellZone[owner[f]];
    });
    let L = 0;
    for (let i = 0; i < nn; i++)
      if (inF[i]) {
        const [u, v] = coord(i);
        nodes[3 * i] = u;
        nodes[3 * i + 1] = v;
        L = Math.max(L, Math.abs(u), Math.abs(v));
      }
    if (wedge) for (let i = 0; i < nn; i++) if (inF[i] && nodes[3 * i + 1] < 1e-7 * L) nodes[3 * i + 1] = 0;
    // side faces name the edges they stand on
    const bo = new Ints(),
      bc = new Ints(),
      bz = new Ints();
    bo.push(0);
    const add = (a, b, z) => {
      bc.push(a);
      bc.push(b);
      bo.push(bc.n);
      bz.push(z);
    };
    for (let f = 0; f < nf; f++) {
      if (neigh[f] >= 0 || !(tag[f] >= 0) || sides.has(tag[f])) continue;
      const o = fOff[f],
        n = fOff[f + 1] - o;
      for (let k = 0; k < n; k++) {
        const a = fN[o + k],
          b = fN[o + ((k + 1) % n)];
        if (inF[a] && inF[b] && !(wedge && nodes[3 * a + 1] === 0 && nodes[3 * b + 1] === 0)) {
          add(a, b, tag[f]);
          break;
        }
      }
    }
    const zs = zones.map(z => ({ ...z }));
    if (wedge) {
      const id = zs.length;
      zs.push({ name: zs.some(z => z.name === 'axis') ? 'axis-line' : 'axis', type: 'axis' });
      for (let c = 0; c < nc; c++)
        for (let k = off.a[c]; k < off.a[c + 1]; k++) {
          const a = conn.a[k],
            b = conn.a[k + 1 < off.a[c + 1] ? k + 1 : off.a[c]];
          if (a !== b && nodes[3 * a + 1] === 0 && nodes[3 * b + 1] === 0) add(a, b, id);
        }
    }
    notes.push(
      wedge
        ? 'The wedge-shaped mesh was turned back into an axisymmetric one, with the axis on y = 0.'
        : 'The one-cell-thick mesh was turned back into a 2D one.',
    );
    if ((raw.pairs || []).length) notes.push('Its repeating boundaries were left separate. To join them, use Make Periodic under Geometry and Mesh.');
    return fromElements(
      2,
      nodes,
      { kind: ['polygon'], type, off: off.done(), conn: conn.done(), zone },
      { off: bo.done(), conn: bc.done(), zone: bz.done() },
      { zones: zs, cellZones: raw.cellZones, notes, params: raw.params, axi: wedge, merged: true },
    );
  }

  /* ---------- VTK, old and new ---------- */
  const NUMS = {
    int8: [1, 'i'],
    char: [1, 'i'],
    uint8: [1, 'u'],
    unsigned_char: [1, 'u'],
    bit: [1, 'u'],
    int16: [2, 'i'],
    short: [2, 'i'],
    uint16: [2, 'u'],
    unsigned_short: [2, 'u'],
    int32: [4, 'i'],
    int: [4, 'i'],
    uint32: [4, 'u'],
    unsigned_int: [4, 'u'],
    int64: [8, 'i'],
    long: [8, 'i'],
    vtktypeint64: [8, 'i'],
    uint64: [8, 'u'],
    unsigned_long: [8, 'u'],
    vtkidtype: [4, 'i'],
    float32: [4, 'f'],
    float: [4, 'f'],
    float64: [8, 'f'],
    double: [8, 'f'],
  };
  // raw bytes to numbers; whole numbers up to 2^53 survive exactly
  function toNums(b, type, le = true) {
    const [w, k] = need(NUMS[type.toLowerCase()], 'Rillwork cannot read numbers of type "' + type + '".'),
      n = Math.floor(b.length / w),
      out = k === 'f' || w === 8 ? new Float64Array(n) : k === 'u' && w === 4 ? new Float64Array(n) : new Int32Array(n),
      d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0, o = 0; i < n; i++, o += w)
      out[i] =
        w === 1
          ? k === 'i'
            ? d.getInt8(o)
            : b[o]
          : w === 2
            ? k === 'i'
              ? d.getInt16(o, le)
              : d.getUint16(o, le)
            : w === 4
              ? k === 'f'
                ? d.getFloat32(o, le)
                : k === 'i'
                  ? d.getInt32(o, le)
                  : d.getUint32(o, le)
              : k === 'f'
                ? d.getFloat64(o, le)
                : d.getUint32(o + (le ? 0 : 4), le) + 4294967296 * (k === 'i' ? d.getInt32(o + (le ? 4 : 0), le) : d.getUint32(o + (le ? 4 : 0), le));
    return out;
  }
  // boundary pieces in a VTK file carry their name through a whole-number column such as "CellEntityIds"
  const TAGNAME =
    /^(gmsh:physical|cellentityids|boundary[_ -]?(id|marker)?s?|patch(id)?s?|marker|zone(_?id)?|region(_?id)?|material(_?ids?)?|physical.*|tag|medit:ref|millrace_zone)$/i;
  function vtkMesh(nodes, types, off, conn, streams, cell, node, info, own) {
    const E = new Elements(types.length),
      ne = types.length,
      tagCol = Object.keys(cell).find(k => TAGNAME.test(k) && cell[k].n === 1),
      tags = tagCol ? cell[tagCol].data : null,
      kind = E.kind.concat('polygon', 'polyhedron'),
      type = new Int32Array(ne),
      o2 = new Ints(ne + 1),
      c2 = new Ints(conn.length),
      strm = {};
    E.kind = kind;
    DIM.polygon = 2;
    DIM.polyhedron = 3;
    let dim = 0,
      curved = 0,
      skipped = 0;
    o2.push(0);
    for (let e = 0; e < ne; e++) {
      const t = types[e],
        a = off[e],
        n = off[e + 1] - a;
      let k;
      if (t === 42) {
        k = 'polyhedron';
        strm[e] = need(streams && streams[e], 'This VTK file has polyhedra but not their faces.');
      } else if (t === 7) k = 'polygon';
      else if (t === 4) k = 'line';
      else if (VTK[t]) k = VTK[t][0];
      else {
        k = 'point';
        if (t) skipped++;
      }
      if (k === 'pixel') for (const q of [0, 1, 3, 2]) c2.push(conn[a + q]);
      else if (k === 'voxel') for (const q of [0, 1, 3, 2, 4, 5, 7, 6]) c2.push(conn[a + q]);
      else {
        const m = k === 'polygon' ? n : Math.min(n, CORNERS[k] || 0);
        if (n > m && k !== 'polyhedron' && k !== 'point' && t !== 4) curved++;
        for (let q = 0; q < m; q++) c2.push(conn[a + q]);
      }
      k = k === 'pixel' ? 'quad' : k === 'voxel' ? 'hex' : k;
      o2.push(c2.n);
      type[e] = kind.indexOf(k);
      dim = Math.max(dim, DIM[k]);
    }
    need(dim >= 2, 'This VTK file has no cells: only points or lines.');
    if (curved) info.notes.push('Curved (higher-order) elements were read as straight ones, using their corner points.');
    if (skipped) info.notes.push(skipped + ' cells of a kind Rillwork does not know were skipped.');
    const bo = new Ints(),
      bc = new Ints(),
      bz = new Ints(),
      zones = [],
      zid = new Map(),
      cellZones = [],
      cid = new Map(),
      zone = new Int32Array(ne);
    bo.push(0);
    for (let e = 0; e < ne; e++) {
      const d = DIM[kind[type[e]]],
        t = tags ? tags[e] : 0;
      if (d === dim) {
        let i = cid.get(t);
        if (i === undefined) {
          i = cellZones.length;
          cid.set(t, i);
          cellZones.push(
            own && own.cellZones && own.cellZones[t] ? own.cellZones[t] : { name: cid.size === 1 && !tags ? 'fluid' : 'zone-' + t, type: 'fluid' },
          );
        }
        zone[e] = i;
      } else if (d === dim - 1) {
        let i = zid.get(t);
        if (i === undefined) {
          i = zones.length;
          zid.set(t, i);
          zones.push({ name: tags ? 'boundary-' + t : 'boundary', type: 'wall' });
        }
        for (let q = o2.a[e]; q < o2.a[e + 1]; q++) bc.push(c2.a[q]);
        bo.push(bc.n);
        bz.push(i);
      }
    }
    if (own && own.faces) {
      // our own files list the boundary faces beside the cells
      zones.length = 0;
      own.zones.forEach(z => zones.push({ ...z }));
      for (let k = 0; k < own.faces.length; ) {
        const z = own.faces[k++],
          n = own.faces[k++];
        for (let q = 0; q < n; q++) bc.push(own.faces[k++]);
        bo.push(bc.n);
        bz.push(z);
      }
    }
    const data = { cell: {}, node: {} };
    for (const k in cell) if (k !== tagCol) data.cell[k] = cell[k];
    for (const k in node) data.node[k] = node[k];
    return fromElements(
      dim,
      nodes,
      { kind, type, off: o2.done(), conn: c2.done(), zone, streams: strm },
      { off: bo.done(), conn: bc.done(), zone: bz.done() },
      { ...info, zones, cellZones, data, axi: own ? own.axi : undefined },
    );
  }
  function readVTK(data, params = {}) {
    const s = new Scan(data),
      notes = [];
    need(/^# vtk datafile/i.test(s.line()), 'This does not look like a VTK file.');
    s.line();
    const bin = /^binary/i.test(s.line());
    const nums = (n, type) => {
      if (!bin) {
        const a = /float|double/i.test(type) ? new Float64Array(n) : new Float64Array(n);
        for (let k = 0; k < n; k++) a[k] = s.num();
        return a;
      }
      const w = NUMS[type.toLowerCase()][0],
        a = toNums(s.b.subarray(s.i, s.i + n * w), type, false);
      s.i += n * w;
      return a;
    };
    let nodes,
      off,
      conn,
      types,
      where = null,
      count = 0;
    const cell = {},
      node = {};
    while (!s.end()) {
      const l = s.line(),
        w = l.split(/\s+/),
        k = w[0].toUpperCase();
      if (k === 'DATASET')
        need(
          /unstructured_grid/i.test(w[1]),
          'This VTK file holds a ' +
            (w[1] || 'dataset').toLowerCase().replace(/_/g, ' ') +
            '. Rillwork reads unstructured grids: in ParaView, append the filter "Append Datasets" and save again.',
        );
      else if (k === 'POINTS') nodes = Float64Array.from(nums(3 * +w[1], w[2]));
      else if (k === 'CELLS') {
        if (!bin) s.ws(); // in binary files the numbers start right here
        if (s.is('OFFSETS')) {
          const no = +w[1],
            nc = +w[2],
            t1 = s.line().split(/\s+/)[1];
          off = Int32Array.from(nums(no, t1));
          const t2 = (s.ws(), s.line()).split(/\s+/)[1];
          conn = Int32Array.from(nums(nc, t2));
        } else {
          const nc = +w[1],
            a = nums(+w[2], 'int');
          off = new Int32Array(nc + 1);
          conn = new Int32Array(+w[2] - nc);
          for (let c = 0, i = 0, q = 0; c < nc; c++) {
            const n = a[i++];
            for (let j = 0; j < n; j++) conn[q++] = a[i++];
            off[c + 1] = q;
          }
        }
      } else if (k === 'CELL_TYPES') types = Int32Array.from(nums(+w[1], 'int'));
      else if (k === 'CELL_DATA' || k === 'POINT_DATA') {
        where = k === 'CELL_DATA' ? cell : node;
        count = +w[1];
      } else if (k === 'SCALARS' && where) {
        const n = +(w[3] || 1);
        if (!bin) s.ws();
        if (s.is('LOOKUP_TABLE')) s.skipLine();
        where[decodeURIComponent(w[1])] = { n, data: nums(n * count, w[2]) };
      } else if ((k === 'VECTORS' || k === 'NORMALS') && where) where[w[1]] = { n: 3, data: nums(3 * count, w[2]) };
      else if (k === 'TENSORS' && where) nums(9 * count, w[2]);
      else if (k === 'LOOKUP_TABLE') nums(4 * +w[2], bin ? 'uint8' : 'float');
      else if (k === 'FIELD') {
        for (let q = +w[2]; q > 0; q--) {
          s.ws();
          const h = s.line().split(/\s+/);
          if (/string/i.test(h[3] || '')) throw Error('This VTK file has text columns, which Rillwork cannot read. Save it as .vtu instead.');
          const a = nums(+h[1] * +h[2], h[3]);
          if (where) where[decodeURIComponent(h[0])] = { n: +h[1], data: a };
          s.ws();
          if (s.is('METADATA')) while (s.i < s.n && s.line() !== '');
        }
      } else if (k === 'METADATA') while (s.i < s.n && s.line() !== '');
    }
    need(nodes && off && types, 'This VTK file has no unstructured mesh in it.');
    const streams = types.includes(42) ? {} : null;
    if (streams) for (let e = 0; e < types.length; e++) if (types[e] === 42) streams[e] = conn.slice(off[e] + 1, off[e + 1]); // faces, after their count
    return vtkMesh(nodes, types, off, conn, streams, cell, node, { notes, params });
  }
  const B64 = (() => {
    const t = new Uint8Array(256).fill(255);
    for (let i = 0; i < 64; i++) t['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.charCodeAt(i)] = i;
    return t;
  })();
  // decodes base64 from b[i..j); stops after `max` bytes when given; returns [bytes, next position]
  function unb64(b, i, j, max = Infinity) {
    const out = new Uint8Array(Math.min(max, Math.ceil(((j - i) * 3) / 4)));
    let n = 0,
      a = 0,
      k = 0;
    for (; i < j && n < out.length; i++) {
      const v = B64[b[i]];
      if (v === 255) {
        if (b[i] === 61) break;
        continue;
      }
      a = (a << 6) | v;
      if (++k === 4) {
        out[n++] = (a >> 16) & 255;
        if (n < out.length) out[n++] = (a >> 8) & 255;
        if (n < out.length) out[n++] = a & 255;
        a = 0;
        k = 0;
      }
    }
    if (k > 1 && n < out.length) {
      a <<= 6 * (4 - k);
      out[n++] = (a >> 16) & 255;
      if (k === 3 && n < out.length) out[n++] = (a >> 8) & 255;
    }
    while (i < j && b[i] === 61) i++;
    return [out.subarray(0, n), i];
  }
  async function inflate(b, how = 'deflate') {
    need(typeof DecompressionStream !== 'undefined', 'This browser cannot unpack compressed files. Save the file without compression.');
    const r = new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream(how)));
    try {
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      throw Error('A compressed part of this file is damaged.');
    }
  }
  const gunzip = b => inflate(b, 'gzip');
  // tags and attributes of an XML file, up to the block of raw numbers at its end
  function xml(b) {
    const s = new Scan(b),
      root = { tag: '', at: {}, kids: [], a: 0, z: b.length },
      stack = [root];
    for (;;) {
      const i = b.indexOf(60, s.i);
      if (i < 0) break;
      if (b[i + 1] === 33 || b[i + 1] === 63) {
        s.i = i;
        const e = s.is('<!--') ? s.find('-->', i) + 2 : b.indexOf(62, i);
        s.i = (e < i ? b.length : e) + 1;
        continue;
      }
      let e = i + 1,
        q = 0;
      for (; e < b.length; e++) {
        const c = b[e];
        if (q) {
          if (c === q) q = 0;
        } else if (c === 34 || c === 39) q = c;
        else if (c === 62) break;
      }
      const t = text(b, i + 1, e);
      s.i = e + 1;
      const top = stack[stack.length - 1];
      if (t[0] === '/') {
        top.z = i;
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = { tag: /^[^\s/]+/.exec(t)[0], at: {}, kids: [], a: e + 1, z: e + 1 };
      for (const m of t.matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g))
        el.at[m[1]] = (m[3] !== undefined ? m[3] : m[4])
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/&amp;/g, '&');
      top.kids.push(el);
      if (el.tag === 'AppendedData') {
        el.a = b.indexOf(95, e) + 1; // numbers start after "_"
        el.z = b.length;
        break;
      }
      if (t[t.length - 1] !== '/') stack.push(el);
    }
    return root;
  }
  async function readVTU(data, params = {}) {
    const b = bytes(data),
      notes = [],
      root = xml(b),
      file = need(
        root.kids.find(k => k.tag === 'VTKFile'),
        'This does not look like a VTK XML file.',
      );
    need(
      !/^P[A-Z]/.test(file.at.type || ''),
      'This file only points to pieces of a mesh stored elsewhere. In ParaView, open it and save the data as one .vtu file.',
    );
    need(
      file.at.type === 'UnstructuredGrid',
      'This VTK file holds ' +
        (file.at.type || 'something else') +
        '. Rillwork reads UnstructuredGrid (.vtu): in ParaView, use "Append Datasets" and save as .vtu.',
    );
    const le = file.at.byte_order !== 'BigEndian',
      wide = file.at.header_type === 'UInt64',
      comp = file.at.compressor || '',
      app = file.kids.find(k => k.tag === 'AppendedData');
    need(
      !comp || /ZLib/i.test(comp),
      'This .vtu is compressed with ' + comp.replace(/^vtk|DataCompressor$/g, '') + '. Save it with ZLib or no compression.',
    );
    const headNums = q => toNums(q, wide ? 'uint64' : 'uint32', le),
      w = wide ? 8 : 4;
    const read = async el => {
      const t = el.at.type,
        stop = b.indexOf(60, el.a); // extra tags may follow the numbers
      if (el.at.format !== 'appended' && stop >= 0 && stop < el.z) el.z = stop;
      let raw;
      if (el.at.format === 'ascii') {
        const s = new Scan(b, el.a, el.z),
          out = new Ints(16);
        if (/^float/i.test(t)) {
          const a = [];
          while (!s.end()) a.push(s.num());
          return Float64Array.from(a);
        }
        if (/64$/.test(t)) {
          const a = [];
          while (!s.end()) a.push(s.num());
          return Float64Array.from(a);
        }
        while (!s.end()) out.push(s.int());
        return out.done();
      }
      const base64 = el.at.format === 'binary' || (app && app.at.encoding === 'base64');
      let i = el.a,
        z = el.z;
      if (el.at.format === 'appended') {
        need(app, 'This .vtu is cut short: its number block is missing.');
        i = app.a + +el.at.offset;
        z = app.z;
      }
      const get = (n, j) => (base64 ? unb64(b, j, z, n) : [b.subarray(j, j + n), j + n]);
      if (base64) while (i < z && b[i] <= 32) i++;
      if (!comp) {
        if (base64) {
          const [h] = get(w, i),
            n = headNums(h)[0],
            [d] = get(w + n, i);
          raw = d.subarray(w);
          need(raw.length === n, 'This .vtu is cut short.');
        } else {
          const n = headNums(b.subarray(i, i + w))[0];
          raw = b.subarray(i + w, i + w + n);
          need(raw.length === n, 'This .vtu is cut short.');
        }
      } else {
        const nb = headNums(get(w, i)[0])[0];
        if (!nb) raw = new Uint8Array(0);
        else {
          const [hb, j0] = get(w * (3 + nb), i),
            H = headNums(hb),
            tot = H.slice(3).reduce((a, v) => a + v, 0);
          const [d] = get(tot, j0),
            parts = [];
          let o = 0;
          for (let q = 0; q < nb; q++) {
            parts.push(await inflate(d.subarray(o, o + H[3 + q])));
            o += H[3 + q];
          }
          raw = join8(parts);
        }
      }
      return toNums(raw, t, le);
    };
    const grid = file.kids.find(k => k.tag === 'UnstructuredGrid'),
      pieces = grid.kids.filter(k => k.tag === 'Piece' && +k.at.NumberOfCells),
      P = [];
    need(pieces.length, 'This .vtu has no cells in it.');
    // our own files keep the boundary names beside the grid
    let own = null;
    const fd = [...file.kids, ...grid.kids].filter(k => k.tag === 'FieldData').flatMap(k => k.kids),
      mine = fd.find(k => k.at.Name === 'millrace_zones');
    if (mine) {
      own = JSON.parse(utf8(Uint8Array.from(await read(mine))));
      const q = fd.find(k => k.at.Name === 'millrace_faces');
      own.faces = q ? await read(q) : null;
    }
    for (const pc of pieces) {
      const kid = t => pc.kids.find(k => k.tag === t) || { kids: [] },
        arr = (t, n) => kid(t).kids.find(k => k.at.Name === n),
        q = { nn: +pc.at.NumberOfPoints, ne: +pc.at.NumberOfCells, cell: {}, node: {} };
      q.nodes = Float64Array.from(await read(need(kid('Points').kids[0], 'This .vtu has no points.')));
      q.conn = await read(arr('Cells', 'connectivity'));
      const e = await read(arr('Cells', 'offsets'));
      q.off = new Int32Array(q.ne + 1);
      for (let c = 0; c < q.ne; c++) q.off[c + 1] = e[c];
      q.types = await read(arr('Cells', 'types'));
      if (q.types.includes(42)) {
        q.streams = {};
        const fA = arr('Cells', 'faces'),
          fO = arr('Cells', 'faceoffsets');
        if (fA && fO) {
          const F = await read(fA),
            O = await read(fO);
          let st = 0;
          for (let c = 0; c < q.ne; c++) {
            if (O[c] < 0) continue;
            if (q.types[c] === 42) q.streams[c] = F.slice(st + 1, O[c]);
            st = O[c];
          }
        } else {
          const n = ['face_connectivity', 'face_offsets', 'polyhedron_to_faces', 'polyhedron_offsets'].map(k => arr('Cells', k));
          need(n.every(Boolean), 'This .vtu has polyhedra but not their faces.');
          const [fc, fo, pf, po] = [await read(n[0]), await read(n[1]), await read(n[2]), await read(n[3])];
          for (let c = 0; c < q.ne; c++) {
            if (q.types[c] !== 42) continue;
            const st = [];
            for (let k = c ? po[c - 1] : 0; k < po[c]; k++) {
              const f = pf[k],
                a = f ? fo[f - 1] : 0;
              st.push(fo[f] - a);
              for (let u = a; u < fo[f]; u++) st.push(fc[u]);
            }
            q.streams[c] = Int32Array.from(st);
          }
        }
      }
      for (const [t, to, cnt] of [
        ['CellData', q.cell, q.ne],
        ['PointData', q.node, q.nn],
      ])
        for (const el of kid(t).kids) {
          if (el.tag !== 'DataArray' || !NUMS[(el.at.type || '').toLowerCase()]) continue;
          const a = await read(el),
            n = Math.max(1, Math.round(a.length / cnt));
          if (a.length === n * cnt) to[el.at.Name || 'data'] = { n, data: a };
        }
      P.push(q);
    }
    let q = P[0];
    if (P.length > 1) {
      // several pieces become one; shared points are joined afterwards
      const sum = k => P.reduce((a, r) => a + r[k], 0),
        m = { nn: sum('nn'), ne: sum('ne'), cell: {}, node: {}, streams: P.some(r => r.streams) ? {} : null };
      m.nodes = new Float64Array(3 * m.nn);
      m.off = new Int32Array(m.ne + 1);
      m.types = new Int32Array(m.ne);
      m.conn = new Int32Array(P.reduce((a, r) => a + r.conn.length, 0));
      let pn = 0,
        pe = 0,
        pc = 0;
      for (const r of P) {
        m.nodes.set(r.nodes, 3 * pn);
        for (let c = 0; c < r.ne; c++) {
          m.off[pe + c + 1] = pc + r.off[c + 1];
          m.types[pe + c] = r.types[c];
          if (r.streams && r.streams[c]) {
            const st = Int32Array.from(r.streams[c]);
            for (let k = 0; k < st.length; ) {
              const n = st[k++];
              for (let j = 0; j < n; j++) st[k++] += pn;
            }
            m.streams[pe + c] = st;
          }
        }
        for (let k = 0; k < r.conn.length; k++) m.conn[pc + k] = r.conn[k] + pn;
        pn += r.nn;
        pe += r.ne;
        pc += r.conn.length;
      }
      for (const k in P[0].cell)
        if (P.every(r => r.cell[k] && r.cell[k].n === P[0].cell[k].n)) {
          const n = P[0].cell[k].n,
            a = new Float64Array(n * m.ne);
          let o = 0;
          for (const r of P) {
            a.set(r.cell[k].data, o);
            o += n * r.ne;
          }
          m.cell[k] = { n, data: a };
        }
      notes.push('The file came in ' + P.length + ' pieces, which were put back together.');
      q = m;
    }
    return vtkMesh(q.nodes, q.types, q.off, q.conn, q.streams, q.cell, q.node, { notes, params }, own);
  }
  const join8 = a => {
    const out = new Uint8Array(a.reduce((s, v) => s + v.length, 0));
    let o = 0;
    for (const v of a) {
      out.set(v, o);
      o += v.length;
    }
    return out;
  };

  /* ---------- archives ---------- */
  async function unzip(data) {
    const b = bytes(data),
      d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let e = b.length - 22;
    while (e >= 0 && d.getUint32(e, true) !== 0x06054b50) e--;
    need(e >= 0, 'This .zip file is damaged or cut short.');
    const n = d.getUint16(e + 10, true);
    let p = d.getUint32(e + 16, true);
    need(p !== 0xffffffff, 'This .zip file is too large for Rillwork to open.');
    const out = [];
    for (let k = 0; k < n; k++) {
      need(d.getUint32(p, true) === 0x02014b50, 'This .zip file is damaged.');
      const flag = d.getUint16(p + 8, true),
        how = d.getUint16(p + 10, true),
        size = d.getUint32(p + 20, true),
        nl = d.getUint16(p + 28, true),
        name = utf8(b.subarray(p + 46, p + 46 + nl)),
        at = d.getUint32(p + 42, true);
      p += 46 + nl + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
      if (/\/$/.test(name)) continue;
      need(!(flag & 1), 'This .zip file is locked with a password.');
      const o = at + 30 + d.getUint16(at + 26, true) + d.getUint16(at + 28, true),
        raw = b.subarray(o, o + size);
      out.push({
        name,
        get: () => {
          if (how === 0) return raw;
          need(how === 8, 'This .zip file uses an uncommon kind of compression. Zip it again with the usual settings.');
          return inflate(raw, 'deflate-raw');
        },
      });
    }
    return out;
  }
  function untar(b) {
    const out = [];
    for (let i = 0; i + 512 <= b.length; ) {
      const str = (o, n) => text(b, i + o, i + o + n).replace(/\0[\s\S]*$/, '');
      const name = (str(345, 155) ? str(345, 155) + '/' : '') + str(0, 100);
      if (!name) break;
      const size = parseInt(str(124, 12).trim() || '0', 8),
        kind = b[i + 156],
        at = i + 512;
      if (kind === 48 || kind === 0) out.push({ name, get: () => b.subarray(at, at + size) });
      i = at + Math.ceil(size / 512) * 512;
    }
    return out;
  }
  const base = n => n.replace(/^.*\//, '');
  async function readArchive(files, params, name) {
    files = files.filter(f => !/(^|\/)(__MACOSX|\._)/.test(f.name));
    const at = files.find(f => /(^|\/)faces(\.gz)?$/.test(f.name));
    if (at) {
      const all = files.filter(f => /(^|\/)faces(\.gz)?$/.test(f.name)).sort((a, b) => a.name.length - b.name.length),
        dir = all[0].name.replace(/faces(\.gz)?$/, ''),
        set = {};
      for (const k of ['points', 'faces', 'owner', 'neighbour', 'boundary', 'cellZones']) {
        const f = files.find(q => q.name === dir + k || q.name === dir + k + '.gz');
        if (!f) continue;
        const d = bytes(await f.get());
        set[k] = d[0] === 0x1f && d[1] === 0x8b ? await gunzip(d) : d;
      }
      return readFoam(set, params);
    }
    const known = files.filter(f => /\.(msh|su2|vtu|vtk|cas)(\.gz)?$/i.test(f.name));
    need(
      known.length,
      'There is no mesh Rillwork can read in "' +
        (name || 'this archive') +
        '". It looks for an OpenFOAM polyMesh folder, or a .msh, .su2, .vtk or .vtu file.',
    );
    const f = known[0],
      m = await byName(f.name, await f.get(), params);
    if (known.length > 1) m.notes.push('The archive holds ' + known.length + ' meshes. "' + base(f.name) + '" was read.');
    return m;
  }
  async function byName(name, data, params) {
    const b = bytes(data);
    if (/\.gz$/i.test(name) || (b[0] === 0x1f && b[1] === 0x8b)) {
      const d = await gunzip(b),
        inner = name.replace(/\.gz$/i, '').replace(/\.tgz$/i, '.tar');
      if (/\.tar$/i.test(inner) || text(d, 257, 262) === 'ustar') return readArchive(untar(d), params, name);
      return byName(inner, d, params);
    }
    const ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1] || '';
    const f = MR.importers[ext.toLowerCase()];
    return f ? f(b, params, name) : readAnyMSH(b, params);
  }

  /* ---------- plugging the readers in ---------- */
  const I = (MR.importers = MR.importers || {});
  I.msh = (d, p) => readAnyMSH(d, p || {});
  I.su2 = (d, p) => readSU2(d, p || {});
  I.vtk = (d, p) => readVTK(d, p || {});
  I.vtu = (d, p) => readVTU(d, p || {});
  I.zip = async (d, p, n) => readArchive(await unzip(d), p || {}, n);
  I.tar = (d, p, n) => readArchive(untar(bytes(d)), p || {}, n);
  I.tgz = I.gz = (d, p, n) => byName(n || 'mesh.gz', d, p || {});
  // the mesh part of a text case file uses the same numbered sections; its settings are not read
  I.cas = (d, p) => {
    const b = bytes(d),
      then = m => (m.notes.push('Only the mesh was read from this case file. Set up the physics and boundaries here.'), m);
    if (b[0] === 0x89) throw Error('This case file is stored as HDF5, which Rillwork cannot open. Export the mesh from it as a text (ASCII) .msh.');
    if (b[0] === 0x1f && b[1] === 0x8b) return gunzip(b).then(q => then(readSections(q, p || {})));
    return then(readSections(b, p || {}));
  };
  // several files picked together: [{name, data}]
  I.foam = async (d, p) => {
    need(Array.isArray(d) || !(d instanceof ArrayBuffer), 'Pick the five polyMesh files together, or a .zip of the polyMesh folder.');
    return readArchive(
      (Array.isArray(d) ? d : Object.entries(d).map(([name, data]) => ({ name, data }))).map(f => ({ name: f.name, get: () => f.data })),
      p || {},
      'these files',
    );
  };
  const no = (what, how) => () => {
    throw Error(what + ' files are not supported. ' + how);
  };
  I.cgns = no('CGNS', 'Convert the mesh to Gmsh, SU2 or a text .msh first.');
  I.h5 = no('HDF5 mesh', 'Save the mesh as a text (ASCII) .msh, or as Gmsh, SU2 or OpenFOAM.');
  I.dat = no('Data', 'To compare with measured or computed values, open XY Plot under Results and paste the columns there.');
  // solid parts: the heat add-on keeps the surface between fluid and solid as two walls joined by heat, in imported meshes too
  const parts = m => {
    if (!MR.splitSolids || !m || !m.cellZones) return m;
    if (m.cellZones.length > 1 && !m.cellZones.some(z => z.type === 'solid') && m.notes && !m.typed) m.notes.push('Every cell zone was read as fluid. If one of them is a solid part, set its Type under Cell Zone Conditions.');
    return MR.splitSolids(m);
  };
  for (const k of ['msh', 'su2', 'vtk', 'vtu', 'zip', 'tar', 'tgz', 'gz', 'cas', 'foam']) {
    const read = I[k];
    I[k] = (...a) => {
      const r = read(...a);
      return r && r.then ? r.then(parts) : parts(r);
    };
  }
  MR.readMSH = d => parts(readSections(d));

  /* ================= writing ================= */
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // joins many short lines into bytes without building one huge string
  class Text {
    constructor() {
      this.p = [];
      this.s = [];
      this.n = 0;
      this.enc = new TextEncoder();
    }
    add(t) {
      this.s.push(t);
      this.n += t.length;
      if (this.n > 1 << 20) this.flush();
      return this;
    }
    flush() {
      if (this.s.length) this.p.push(this.enc.encode(this.s.join('')));
      this.s = [];
      this.n = 0;
    }
    bytes() {
      this.flush();
      return join8(this.p);
    }
  }
  const buf = b => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.slice().buffer);

  // periodic pairs back to two ordinary boundaries, because other programs expect those
  function unpaired(m) {
    if (!m.per || !m.per.length) return m;
    const X = m.nodes,
      at = new Map(),
      q = MR.quality(m),
      tol = 1e-6 * Math.max(q.hi[0] - q.lo[0], q.hi[1] - q.lo[1], q.hi[2] - q.lo[2]),
      key = (x, y, z) => Math.round(x / tol) + ',' + Math.round(y / tol) + ',' + Math.round(z / tol),
      cell = (x, y, z) => {
        for (const a of [0, -1, 1])
          for (const b of [0, -1, 1])
            for (const c of m.dim === 3 ? [0, -1, 1] : [0]) {
              const k = at.get(Math.round(x / tol) + a + ',' + (Math.round(y / tol) + b) + ',' + (Math.round(z / tol) + c));
              if (k !== undefined) return k;
            }
        throw Error('The repeating boundaries of this mesh could not be separated for export.');
      };
    for (let i = 0; i < X.length / 3; i++) at.set(key(X[3 * i], X[3 * i + 1], X[3 * i + 2]), i);
    const inPer = new Int32Array(m.nInt).fill(-1);
    m.per.forEach((p, i) => inPer.fill(i, p.start, p.start + p.count));
    const off = [0],
      nod = [],
      ow = [],
      ng = [],
      zones = [];
    const put = (ns, a, b) => {
      for (const v of ns) nod.push(v);
      off.push(nod.length);
      ow.push(a);
      ng.push(b);
    };
    const nodes = f => m.fN.subarray(m.fOff[f], m.fOff[f + 1]);
    for (let f = 0; f < m.nInt; f++) if (inPer[f] < 0) put(nodes(f), m.owner[f], m.neigh[f]);
    const nInt = ow.length;
    for (const z of m.zones) {
      zones.push({ ...z, start: ow.length });
      for (let f = z.start; f < z.start + z.count; f++) put(nodes(f), m.owner[f], -1);
    }
    m.per.forEach((p, i) => {
      const nm = 'periodic-' + (i + 1);
      zones.push({ name: nm, type: 'symmetry', start: ow.length, count: p.count });
      for (let f = p.start; f < p.start + p.count; f++) put(nodes(f), m.owner[f], -1);
      zones.push({ name: nm + '-other', type: 'symmetry', start: ow.length, count: p.count });
      for (let f = p.start; f < p.start + p.count; f++)
        put(
          Array.from(nodes(f), v => cell(X[3 * v] + p.T[0], X[3 * v + 1] + p.T[1], X[3 * v + 2] + p.T[2])),
          m.neigh[f],
          -1,
        );
    });
    return {
      dim: m.dim,
      axi: m.axi,
      nodes: X,
      fOff: Int32Array.from(off),
      fN: Int32Array.from(nod),
      owner: Int32Array.from(ow),
      neigh: Int32Array.from(ng),
      nInt,
      nf: ow.length,
      nc: m.nc,
      zones,
      cellZone: m.cellZone,
      cellZones: m.cellZones,
    };
  }
  // +1 where the stored node order already points out of the owner cell, -1 where it points in
  function outward(m, g = MR.geometry(m)) {
    const s = new Int8Array(m.nf),
      X = m.nodes;
    for (let f = 0; f < m.nf; f++) {
      const o = m.fOff[f],
        n = m.fOff[f + 1] - o;
      if (m.dim === 2) {
        const a = 3 * m.fN[o],
          b = 3 * m.fN[o + 1];
        s[f] = (X[b + 1] - X[a + 1]) * g.Sx[f] - (X[b] - X[a]) * g.Sy[f] > 0 ? 1 : -1;
      } else {
        let x = 0,
          y = 0,
          z = 0;
        const c = 3 * m.fN[o];
        for (let k = 1; k + 1 < n; k++) {
          const a = 3 * m.fN[o + k],
            b = 3 * m.fN[o + k + 1],
            ux = X[a] - X[c],
            uy = X[a + 1] - X[c + 1],
            uz = X[a + 2] - X[c + 2],
            vx = X[b] - X[c],
            vy = X[b + 1] - X[c + 1],
            vz = X[b + 2] - X[c + 2];
          x += uy * vz - uz * vy;
          y += uz * vx - ux * vz;
          z += ux * vy - uy * vx;
        }
        s[f] = x * g.Sx[f] + y * g.Sy[f] + z * g.Sz[f] > 0 ? 1 : -1;
      }
    }
    return s;
  }
  function cellFaces(m) {
    const o = new Int32Array(m.nc + 1);
    for (let f = 0; f < m.nf; f++) {
      o[m.owner[f] + 1]++;
      if (m.neigh[f] >= 0) o[m.neigh[f] + 1]++;
    }
    for (let c = 0; c < m.nc; c++) o[c + 1] += o[c];
    const l = new Int32Array(o[m.nc]),
      p = o.slice();
    for (let f = 0; f < m.nf; f++) {
      l[p[m.owner[f]]++] = f;
      if (m.neigh[f] >= 0) l[p[m.neigh[f]]++] = f;
    }
    return [o, l];
  }
  /* Every cell as an element other programs know, in VTK / Gmsh / SU2 node order:
     {type (VTK number), off, conn, faces?, faceOff?}. Cells that are none of the usual shapes become polygons (2D) or polyhedra (3D, with a face list). */
  function toElements(m) {
    const out = outward(m),
      [co, cl] = cellFaces(m),
      type = new Uint8Array(m.nc),
      off = new Int32Array(m.nc + 1),
      conn = new Ints(m.nc * (m.dim === 2 ? 4 : 8)),
      { fOff, fN, owner } = m;
    if (m.dim === 2) {
      const a = [],
        b = [];
      for (let c = 0; c < m.nc; c++) {
        const n = co[c + 1] - co[c];
        for (let k = 0; k < n; k++) {
          const f = cl[co[c] + k],
            fw = out[f] > 0 === (owner[f] === c); // edges run with the cell on their left
          a[k] = fN[2 * f + (fw ? 0 : 1)];
          b[k] = fN[2 * f + (fw ? 1 : 0)];
        }
        let v = a[0];
        for (let k = 0; k < n; k++) {
          conn.push(v);
          let j = 0;
          while (j < n && a[j] !== v) j++;
          need(j < n, 'Cell ' + c + ' has an open outline and cannot be exported.');
          v = b[j];
        }
        type[c] = n === 3 ? 5 : n === 4 ? 9 : 7;
        off[c + 1] = conn.n;
      }
      return { type, off, conn: conn.done(), odd: type.includes(7) };
    }
    const faces = new Ints(16),
      faceOff = new Int32Array(m.nc).fill(-1),
      mark = new Int32Array(m.nodes.length / 3).fill(-1),
      up = new Int32Array(m.nodes.length / 3);
    let odd = false;
    const loop = (f, c, inward) => {
      // nodes of a face, turned so its normal points into (or out of) the cell
      const ns = Array.from(fN.subarray(fOff[f], fOff[f + 1])),
        o = out[f] > 0 === (owner[f] === c);
      return o === inward ? ns.reverse() : ns;
    };
    for (let c = 0; c < m.nc; c++) {
      const a = co[c],
        n = co[c + 1] - a;
      let t3 = 0,
        t4 = 0,
        base = -1;
      for (let k = 0; k < n; k++) {
        const w = fOff[cl[a + k] + 1] - fOff[cl[a + k]];
        if (w === 3) t3++;
        else if (w === 4) t4++;
      }
      const kind =
        n === 4 && t3 === 4 ? 10 : n === 6 && t4 === 6 ? 12 : n === 5 && t3 === 2 && t4 === 3 ? 13 : n === 5 && t3 === 4 && t4 === 1 ? 14 : 42;
      let ok = kind !== 42,
        ns = null;
      if (ok) {
        const want = kind === 10 || kind === 13 ? 3 : 4;
        for (let k = 0; k < n && base < 0; k++) if (fOff[cl[a + k] + 1] - fOff[cl[a + k]] === want) base = cl[a + k];
        const B = loop(base, c, true);
        for (const v of B) {
          mark[v] = c;
          up[v] = -1;
        }
        const seen = new Set();
        for (let k = 0; k < n; k++) {
          const f = cl[a + k];
          if (f === base) continue;
          const o = fOff[f],
            w = fOff[f + 1] - o;
          for (let q = 0; q < w; q++) {
            const v = fN[o + q],
              z = fN[o + ((q + 1) % w)];
            if (mark[v] !== c) seen.add(v);
            if (mark[v] === c && mark[z] !== c) up[v] = z;
            if (mark[z] === c && mark[v] !== c) up[z] = v;
          }
        }
        if (kind === 10 || kind === 14) {
          ok = seen.size === 1;
          ns = [...B, [...seen][0]];
        } else {
          const T = B.map(v => up[v]);
          ok = seen.size === B.length && new Set(T).size === B.length && T.every(v => v >= 0);
          ns = [...B, ...T];
        }
      }
      if (ok) {
        type[c] = kind;
        for (const v of ns) conn.push(v);
      } else {
        odd = true;
        type[c] = 42;
        const all = new Set();
        faces.push(n);
        for (let k = 0; k < n; k++) {
          const L = loop(cl[a + k], c, false);
          faces.push(L.length);
          for (const v of L) {
            faces.push(v);
            all.add(v);
          }
        }
        for (const v of all) conn.push(v);
        faceOff[c] = faces.n;
      }
      off[c + 1] = conn.n;
    }
    return { type, off, conn: conn.done(), odd, faces: odd ? faces.done() : null, faceOff: odd ? faceOff : null };
  }
  // 2D cells with extra corner points are cut into triangles, for formats that only know triangles and quads
  function plain(m, E, what) {
    if (!E.odd) return { E, X: m.nodes, from: null };
    need(m.dim === 2, what + ' files cannot hold the many-sided cells in this mesh. Export it as OpenFOAM or VTU instead.');
    const X = Array.from(m.nodes),
      type = [],
      off = [0],
      conn = [],
      from = [];
    for (let c = 0; c < m.nc; c++) {
      const a = E.off[c],
        n = E.off[c + 1] - a;
      if (E.type[c] !== 7) {
        type.push(E.type[c]);
        for (let k = 0; k < n; k++) conn.push(E.conn[a + k]);
        off.push(conn.length);
        from.push(c);
        continue;
      }
      const p = X.length / 3;
      let x = 0,
        y = 0;
      for (let k = 0; k < n; k++) {
        x += m.nodes[3 * E.conn[a + k]] / n;
        y += m.nodes[3 * E.conn[a + k] + 1] / n;
      }
      X.push(x, y, 0);
      for (let k = 0; k < n; k++) {
        type.push(5);
        conn.push(E.conn[a + k], E.conn[a + ((k + 1) % n)], p);
        off.push(conn.length);
        from.push(c);
      }
    }
    return { E: { type, off, conn }, X, from };
  }
  const typesOf = setup => Object.fromEntries(Object.entries((setup && setup.bc) || {}).map(([k, b]) => [k, b.type]));
  const theMesh = ctx => unpaired(need(ctx.mesh || (ctx.S && ctx.S.m), 'Build or import a mesh first.'));

  function writeGmsh(m) {
    const el = plain(m, toElements(m), 'Gmsh'),
      E = el.E,
      X = el.X,
      T = new Text(),
      nc = E.type.length,
      code = { 5: 2, 9: 3, 10: 4, 12: 5, 13: 6, 14: 7 },
      nz = m.zones.length,
      nb = m.nf - m.nInt;
    T.add('$MeshFormat\n2.2 0 8\n$EndMeshFormat\n$PhysicalNames\n' + (nz + m.cellZones.length) + '\n');
    m.zones.forEach((z, i) => T.add(m.dim - 1 + ' ' + (i + 1) + ' "' + z.name.replace(/"/g, '') + '"\n'));
    m.cellZones.forEach((z, i) => T.add(m.dim + ' ' + (nz + i + 1) + ' "' + z.name.replace(/"/g, '') + '"\n'));
    T.add('$EndPhysicalNames\n$Nodes\n' + X.length / 3 + '\n');
    for (let i = 0; i < X.length / 3; i++) T.add(i + 1 + ' ' + X[3 * i] + ' ' + X[3 * i + 1] + ' ' + X[3 * i + 2] + '\n');
    T.add('$EndNodes\n$Elements\n');
    // faces with five or more corners are cut into triangles
    let k = 0;
    const lines = [];
    m.zones.forEach((z, i) => {
      for (let f = z.start; f < z.start + z.count; f++) {
        const ns = m.fN.subarray(m.fOff[f], m.fOff[f + 1]),
          t = i + 1 + ' ' + (i + 1);
        need(ns.length < 5, 'Gmsh files cannot hold the many-sided faces in this mesh. Export it as OpenFOAM or VTU instead.');
        lines.push(++k + ' ' + (ns.length - 1) + ' 2 ' + t + ' ' + Array.from(ns, v => v + 1).join(' ') + '\n');
      }
    });
    T.add(nb + nc + '\n');
    for (const l of lines) T.add(l);
    for (let c = 0; c < nc; c++) {
      const q = nz + 1 + m.cellZone[el.from ? el.from[c] : c];
      let s = ++k + ' ' + code[E.type[c]] + ' 2 ' + q + ' ' + q;
      for (let j = E.off[c]; j < E.off[c + 1]; j++) s += ' ' + (E.conn[j] + 1);
      T.add(s + '\n');
    }
    T.add('$EndElements\n');
    return buf(T.bytes());
  }
  function writeSU2(m) {
    const { E, X } = plain(m, toElements(m), 'SU2'),
      T = new Text(),
      nc = E.type.length;
    T.add('% Written by Rillwork\nNDIME= ' + m.dim + '\nNELEM= ' + nc + '\n');
    for (let c = 0; c < nc; c++) {
      let s = '' + E.type[c];
      for (let j = E.off[c]; j < E.off[c + 1]; j++) s += ' ' + E.conn[j];
      T.add(s + ' ' + c + '\n');
    }
    T.add('NPOIN= ' + X.length / 3 + '\n');
    for (let i = 0; i < X.length / 3; i++) T.add(X[3 * i] + ' ' + X[3 * i + 1] + (m.dim === 3 ? ' ' + X[3 * i + 2] : '') + ' ' + i + '\n');
    T.add('NMARK= ' + m.zones.length + '\n');
    for (const z of m.zones) {
      T.add('MARKER_TAG= ' + z.name + '\nMARKER_ELEMS= ' + z.count + '\n');
      for (let f = z.start; f < z.start + z.count; f++) {
        const ns = m.fN.subarray(m.fOff[f], m.fOff[f + 1]);
        need(ns.length < 5, 'SU2 files cannot hold the many-sided faces in this mesh. Export it as OpenFOAM or VTU instead.');
        T.add((ns.length === 2 ? 3 : ns.length === 3 ? 5 : 9) + ' ' + ns.join(' ') + '\n');
      }
    }
    return buf(T.bytes());
  }
  // 2D meshes become one cell thick (flat) or a five-degree wedge (axisymmetric), as OpenFOAM expects
  function thicken(m) {
    const nn = m.nodes.length / 3,
      E = toElements(m),
      X = m.nodes,
      q = MR.quality(m),
      h = 0.1 * Math.max(q.hi[0] - q.lo[0], q.hi[1] - q.lo[1]),
      a = (2.5 * Math.PI) / 180,
      onAxis = new Uint8Array(nn),
      pts = [],
      A = new Int32Array(nn),
      B = new Int32Array(nn);
    for (let i = 0; i < nn; i++) {
      const x = X[3 * i],
        y = X[3 * i + 1];
      if (m.axi && Math.abs(y) < 1e-9 * (q.hi[1] || 1)) {
        onAxis[i] = 1;
        A[i] = B[i] = pts.length;
        pts.push([x, 0, 0]);
      } else {
        A[i] = pts.length;
        pts.push(m.axi ? [x, y * Math.cos(a), -y * Math.sin(a)] : [x, y, 0]);
        B[i] = pts.length;
        pts.push(m.axi ? [x, y * Math.cos(a), y * Math.sin(a)] : [x, y, h]);
      }
    }
    const fl = [],
      ow = [],
      ng = [],
      zones = [];
    const side = f => {
      const p = m.fN[2 * f],
        r = m.fN[2 * f + 1];
      if (onAxis[p] && onAxis[r]) return null;
      return onAxis[p] ? [A[p], A[r], B[r]] : onAxis[r] ? [A[p], A[r], B[p]] : [A[p], A[r], B[r], B[p]];
    };
    for (let f = 0; f < m.nInt; f++) {
      const s = side(f);
      if (s) {
        fl.push(s);
        ow.push(m.owner[f]);
        ng.push(m.neigh[f]);
      }
    }
    const nInt = fl.length;
    for (const z of m.zones) {
      const st = fl.length;
      for (let f = z.start; f < z.start + z.count; f++) {
        const s = side(f);
        if (s) {
          fl.push(s);
          ow.push(m.owner[f]);
          ng.push(-1);
        }
      }
      if (fl.length > st) zones.push({ ...z, start: st, count: fl.length - st });
    }
    for (const [nm, M] of m.axi
      ? [
          ['wedge-back', A],
          ['wedge-front', B],
        ]
      : [['frontAndBack', null]]) {
      const st = fl.length;
      for (const S of M ? [M] : [A, B])
        for (let c = 0; c < m.nc; c++) {
          fl.push(Array.from(E.conn.subarray(E.off[c], E.off[c + 1]), v => S[v]));
          ow.push(c);
          ng.push(-1);
        }
      zones.push({ name: nm, type: m.axi ? 'wedge' : 'empty', start: st, count: fl.length - st });
    }
    const fOff = new Int32Array(fl.length + 1);
    fl.forEach((s, i) => (fOff[i + 1] = fOff[i] + s.length));
    return {
      dim: 3,
      nodes: Float64Array.from(pts.flat()),
      fOff,
      fN: Int32Array.from(fl.flat()),
      owner: Int32Array.from(ow),
      neigh: Int32Array.from(ng),
      nInt,
      nf: fl.length,
      nc: m.nc,
      zones,
      cellZone: m.cellZone,
      cellZones: m.cellZones,
    };
  }
  function writeFoam(m0, types) {
    const m = m0.dim === 2 ? thicken(m0) : m0,
      out = outward(m),
      head = (cls, obj, note) =>
        'FoamFile\n{\n    version     2.0;\n    format      ascii;\n    class       ' +
        cls +
        ';\n' +
        (note ? '    note        "' + note + '";\n' : '') +
        '    location    "constant/polyMesh";\n    object      ' +
        obj +
        ';\n}\n\n',
      note = 'nPoints:' + m.nodes.length / 3 + '  nCells:' + m.nc + '  nFaces:' + m.nf + '  nInternalFaces:' + m.nInt;
    // interior faces in order of their lower cell, then the higher one; the normal points to the higher cell
    const lo = f => Math.min(m.owner[f], m.neigh[f]),
      hi = f => Math.max(m.owner[f], m.neigh[f]),
      ord = Array.from({ length: m.nInt }, (_, i) => i).sort((a, b) => lo(a) - lo(b) || hi(a) - hi(b)),
      P = new Text(),
      F = new Text(),
      O = new Text(),
      N = new Text(),
      B = new Text();
    P.add(head('vectorField', 'points') + m.nodes.length / 3 + '\n(\n');
    for (let i = 0; i < m.nodes.length; i += 3) P.add('(' + m.nodes[i] + ' ' + m.nodes[i + 1] + ' ' + m.nodes[i + 2] + ')\n');
    P.add(')\n');
    F.add(head('faceList', 'faces') + m.nf + '\n(\n');
    O.add(head('labelList', 'owner', note) + m.nf + '\n(\n');
    N.add(head('labelList', 'neighbour', note) + m.nInt + '\n(\n');
    const face = (f, flip) => {
      const ns = Array.from(m.fN.subarray(m.fOff[f], m.fOff[f + 1]));
      if (out[f] > 0 === flip) ns.reverse();
      F.add(ns.length + '(' + ns.join(' ') + ')\n');
    };
    for (const f of ord) {
      const flip = m.owner[f] > m.neigh[f];
      face(f, flip);
      O.add(lo(f) + '\n');
      N.add(hi(f) + '\n');
    }
    B.add(head('polyBoundaryMesh', 'boundary') + m.zones.length + '\n(\n');
    let start = m.nInt;
    const kind = { wall: 'wall', symmetry: 'symmetry', empty: 'empty', wedge: 'wedge' };
    for (const z of m.zones) {
      for (let f = z.start; f < z.start + z.count; f++) {
        face(f, false);
        O.add(m.owner[f] + '\n');
      }
      const t = z.type === 'empty' || z.type === 'wedge' ? z.type : types[z.name] || z.type;
      B.add(
        '    ' +
          z.name +
          '\n    {\n        type            ' +
          (kind[t] || 'patch') +
          ';\n        nFaces          ' +
          z.count +
          ';\n        startFace       ' +
          start +
          ';\n    }\n',
      );
      start += z.count;
    }
    F.add(')\n');
    O.add(')\n');
    N.add(')\n');
    B.add(')\n');
    const files = [
      ['points', P],
      ['faces', F],
      ['owner', O],
      ['neighbour', N],
      ['boundary', B],
    ];
    if (m.cellZones.length > 1 || m.cellZones[0].name !== 'fluid') {
      const C = new Text();
      C.add(head('regIOobject', 'cellZones') + m.cellZones.length + '\n(\n');
      m.cellZones.forEach((z, i) => {
        const L = [];
        for (let c = 0; c < m.nc; c++) if (m.cellZone[c] === i) L.push(c);
        C.add(z.name + '\n{\n    type cellZone;\n    cellLabels List<label>\n' + L.length + '\n(\n' + L.join('\n') + '\n)\n;\n}\n');
      });
      files.push(['cellZones', C.add(')\n')]);
    }
    return zip(files.map(([n, t]) => ({ name: 'constant/polyMesh/' + n, data: t.bytes() })));
  }

  /* ---------- plain (uncompressed) zip ---------- */
  const CRC = (() => {
    const t = Array.from({ length: 8 }, () => new Uint32Array(256));
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[0][i] = c;
    }
    for (let i = 0; i < 256; i++) for (let k = 1; k < 8; k++) t[k][i] = (t[k - 1][i] >>> 8) ^ t[0][t[k - 1][i] & 255];
    return t;
  })();
  function crc32(b) {
    let c = 0xffffffff,
      i = 0;
    const [t0, t1, t2, t3, t4, t5, t6, t7] = CRC,
      n = b.length - 7;
    for (; i < n; i += 8) {
      const a = c ^ (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24));
      c = t7[a & 255] ^ t6[(a >>> 8) & 255] ^ t5[(a >>> 16) & 255] ^ t4[a >>> 24] ^ t3[b[i + 4]] ^ t2[b[i + 5]] ^ t1[b[i + 6]] ^ t0[b[i + 7]];
    }
    for (; i < b.length; i++) c = t0[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function zip(files) {
    const enc = new TextEncoder(),
      parts = [],
      dir = [],
      now = new Date(),
      time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1),
      day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    let at = 0;
    for (const f of files) {
      const name = enc.encode(f.name),
        d = f.data,
        crc = crc32(d),
        h = new DataView(new ArrayBuffer(30)),
        c = new DataView(new ArrayBuffer(46));
      need(at + d.length < 4e9, 'That export is larger than 4 GB, the most a .zip file can hold. Choose fewer frames or fields.');
      h.setUint32(0, 0x04034b50, true);
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      for (const [v, o] of [
        [h, 4],
        [c, 6],
      ]) {
        v.setUint16(o, 20, true);
        v.setUint16(o + 2, 0x0800, true); // names are UTF-8
        v.setUint16(o + 6, time, true);
        v.setUint16(o + 8, day, true);
        v.setUint32(o + 10, crc, true);
        v.setUint32(o + 14, d.length, true);
        v.setUint32(o + 18, d.length, true);
        v.setUint16(o + 22, name.length, true);
      }
      c.setUint32(42, at, true);
      parts.push(new Uint8Array(h.buffer), name, d);
      dir.push(new Uint8Array(c.buffer), name);
      at += 30 + name.length + d.length;
    }
    const D = join8(dir),
      e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, D.length, true);
    e.setUint32(16, at, true);
    return buf(join8([...parts, D, new Uint8Array(e.buffer)]));
  }

  /* ---------- VTU ---------- */
  const B64OUT = Uint8Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', c => c.charCodeAt(0));
  function b64(b) {
    const out = new Uint8Array(4 * Math.ceil(b.length / 3));
    let k = 0,
      i = 0;
    for (; i + 2 < b.length; i += 3) {
      const v = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
      out[k++] = B64OUT[v >> 18];
      out[k++] = B64OUT[(v >> 12) & 63];
      out[k++] = B64OUT[(v >> 6) & 63];
      out[k++] = B64OUT[v & 63];
    }
    if (i < b.length) {
      const v = (b[i] << 16) | ((b[i + 1] || 0) << 8);
      out[k++] = B64OUT[v >> 18];
      out[k++] = B64OUT[(v >> 12) & 63];
      out[k++] = i + 1 < b.length ? B64OUT[(v >> 6) & 63] : 61;
      out[k++] = 61;
    }
    return out;
  }
  /* arrays: {name, n, data (typed)}. Numbers go inside the tags as base64, which every reader understands; with raw:true they go in one
     compact block at the end of the file instead (ParaView and other VTK programs), used for sets and long series. */
  function vtu({ points, type, off, conn, faces, faceOff, cell = [], node = [], time, own, raw }) {
    const blocks = [],
      out = [],
      enc = new TextEncoder();
    let at = 0,
      s = '';
    const names = new Map([
      [Float32Array, 'Float32'],
      [Float64Array, 'Float64'],
      [Int32Array, 'Int32'],
      [Uint8Array, 'UInt8'],
    ]);
    const arr = (name, n, d, tuples) => {
      const h = new Uint8Array(new Uint32Array([d.byteLength]).buffer),
        b = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
      s +=
        '<DataArray type="' +
        names.get(d.constructor) +
        '" Name="' +
        esc(name) +
        '"' +
        (n > 1 ? ' NumberOfComponents="' + n + '"' : '') +
        (tuples ? ' NumberOfTuples="' + d.length + '"' : '');
      if (raw) {
        s += ' format="appended" offset="' + at + '"/>\n';
        blocks.push(h, b);
        at += 4 + d.byteLength;
      } else {
        out.push(enc.encode(s + ' format="binary">'), b64(join8([h, b])));
        s = '</DataArray>\n';
      }
    };
    const ends = off.subarray ? off.subarray(1) : Int32Array.from(off).subarray(1);
    s +=
      '<?xml version="1.0"?>\n<VTKFile type="UnstructuredGrid" version="1.0" byte_order="LittleEndian" header_type="UInt32">\n<UnstructuredGrid>\n';
    if (time !== undefined || own) {
      s += '<FieldData>\n';
      if (time !== undefined) s += '<DataArray type="Float64" Name="TimeValue" NumberOfTuples="1" format="ascii">' + time + '</DataArray>\n';
      if (own) {
        arr('millrace_zones', 1, enc.encode(JSON.stringify(own.info)), true);
        if (own.faces) arr('millrace_faces', 1, own.faces, true);
      }
      s += '</FieldData>\n';
    }
    s += '<Piece NumberOfPoints="' + points.length / 3 + '" NumberOfCells="' + type.length + '">\n<PointData>\n';
    for (const a of node) arr(a.name, a.n, a.data);
    s += '</PointData>\n<CellData>\n';
    for (const a of cell) arr(a.name, a.n, a.data);
    s += '</CellData>\n<Points>\n';
    arr('Points', 3, points);
    s += '</Points>\n<Cells>\n';
    arr('connectivity', 1, conn instanceof Int32Array ? conn : Int32Array.from(conn));
    arr('offsets', 1, ends);
    arr('types', 1, type instanceof Uint8Array ? type : Uint8Array.from(type));
    if (faces) {
      arr('faces', 1, faces);
      arr('faceoffsets', 1, faceOff);
    }
    s += '</Cells>\n</Piece>\n</UnstructuredGrid>\n';
    if (raw) return join8([enc.encode(s + '<AppendedData encoding="raw">\n_'), ...blocks, enc.encode('\n</AppendedData>\n</VTKFile>\n')]);
    return join8([...out, enc.encode(s + '</VTKFile>\n')]);
  }
  // cells and shapes of a mesh, kept because every frame of a series needs them
  let shapeMemo = null;
  const shapeOf = m => {
    if (!shapeMemo || shapeMemo.m !== m) shapeMemo = { m, E: toElements(unpaired(m)) };
    return shapeMemo.E;
  };
  function writeMeshVTU(m, types = {}) {
    const E = toElements(m),
      F = new Ints(),
      zones = m.zones.map(z => ({ name: z.name, type: types[z.name] || z.type }));
    m.zones.forEach((z, i) => {
      for (let f = z.start; f < z.start + z.count; f++) {
        F.push(i);
        F.push(m.fOff[f + 1] - m.fOff[f]);
        for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) F.push(m.fN[k]);
      }
    });
    const cell = [{ name: 'millrace_zone', n: 1, data: Int32Array.from(m.cellZone) }];
    return buf(vtu({ points: m.nodes, ...E, cell, own: { info: { zones, cellZones: m.cellZones, axi: !!m.axi }, faces: F.done() } }));
  }

  /* ---------- results ---------- */
  const WALLONLY = new Set(['y-plus', 'wall-shear-stress', 'skin-friction-coefficient', 'wall-heat-flux']);
  // fields worth offering for this case: [{id, label, unit, wall}]
  function resultList(ctx) {
    const setup = (ctx.S && ctx.S.s_) || ctx.setup || {},
      seen = new Set(),
      out = [];
    const add = f => {
      if (seen.has(f.id) || /coordinate$/.test(f.id)) return;
      try {
        if (f.show && !f.show(setup)) return;
      } catch (e) {
        return;
      }
      seen.add(f.id);
      out.push({ id: f.id, label: f.label || f.id, unit: f.unit || '', wall: WALLONLY.has(f.id) || !!f.wall });
    };
    const own = (MR.schema && MR.schema.fields) || [];
    own.forEach(add);
    if (!own.length) {
      // without the settings lists: the solver's own fields, by name
      const M = setup.models || {},
        vm = M.visc,
        t = !['laminar', 'inviscid', undefined].includes(vm),
        on = (id, unit, ok = true, wall) => ok && add({ id, unit, wall });
      for (const [i, u] of [
        ['velocity-magnitude', 'm/s'],
        ['x-velocity', 'm/s'],
        ['y-velocity', 'm/s'],
        ['pressure', 'Pa'],
        ['vorticity', '1/s'],
        ['density', 'kg/m3'],
      ])
        on(i, u);
      on('temperature', 'K', M.energy);
      on('tracer', '', M.scalar);
      on('turbulent-viscosity', 'Pa s', t);
      on('turbulent-kinetic-energy', 'm2/s2', t && vm !== 'sa' && vm !== 'les');
      for (const [i, u] of [
        ['y-plus', ''],
        ['wall-shear-stress', 'Pa'],
        ['wall-heat-flux', 'W/m2'],
      ])
        on(i, u, i !== 'wall-heat-flux' || M.energy, true);
    }
    for (const x of MR.schemaExt || []) (x.results || []).forEach(add);
    return out;
  }
  const VEL = /^([xyz])-velocity$/;
  const theRun = ctx => need(ctx.S, 'There are no results yet. Run the case first, then export.');
  function chosen(ctx, o, walls) {
    const all = resultList(ctx),
      byId = Object.fromEntries(all.map(f => [f.id, f]));
    if (o.fields && o.fields.length) return o.fields.map(id => byId[id] || { id, label: id, unit: '', wall: WALLONLY.has(id) });
    const usual =
      /^(velocity-magnitude|pressure|temperature|density|tracer|mach-number|turbulent-|specific-dissipation|modified-viscosity|vorticity|volume-fraction|liquid-fraction)/;
    return all.filter(f => (walls ? true : !f.wall) && (usual.test(f.id) || (walls && f.wall)) && !VEL.test(f.id));
  }
  // solver values for the chosen fields; velocity goes out once, as a vector
  function gather(S, fs, o, wantNode) {
    const T = o.precision === 'double' ? Float64Array : Float32Array,
      cell = [],
      node = [],
      bnd = [],
      missing = [];
    const put = (name, n, F) => {
      cell.push({ name, n, data: T.from(F.c) });
      bnd.push({ name, n, data: T.from(F.b) });
    };
    const mix = (n, parts, len) => {
      const a = new Float64Array(n * len);
      parts.forEach((p, d) => {
        for (let i = 0; i < len; i++) a[n * i + d] = p[i];
      });
      return a;
    };
    const w = new Float64Array(S.m.nc),
      V = { c: mix(3, [S.u, S.v, S.two ? w : S.w], S.m.nc), b: mix(3, [S.ub, S.vb, S.two ? new Float64Array(S.nb) : S.wb], S.nb) };
    if (o.velocity !== false) {
      put('velocity', 3, V);
      if (wantNode)
        node.push({
          name: 'velocity',
          n: 3,
          data: T.from(
            mix(
              3,
              [
                S.toNodes({ c: S.u, b: S.ub }),
                S.toNodes({ c: S.v, b: S.vb }),
                S.two ? new Float64Array(S.m.nodes.length / 3) : S.toNodes({ c: S.w, b: S.wb }),
              ],
              S.m.nodes.length / 3,
            ),
          ),
        });
    }
    for (const f of fs) {
      let F;
      try {
        F = S.field(f.id);
      } catch (e) {
        missing.push(f.id);
        continue;
      }
      put(f.id, 1, F);
      if (wantNode && !f.wall) node.push({ name: f.id, n: 1, data: T.from(S.toNodes(F)) });
    }
    return { cell, node, bnd, missing };
  }
  function volumeVTU(ctx, o) {
    const S = theRun(ctx),
      m = S.m,
      where = o.data || 'both',
      R = gather(S, chosen(ctx, o, false), o, where !== 'cell');
    return vtu({
      points: m.nodes,
      ...shapeOf(m),
      cell: where === 'node' ? [] : R.cell,
      node: where === 'cell' ? [] : R.node,
      time: S.tr ? S.time : undefined,
      raw: o.raw,
    });
  }
  function boundaryVTU(m, z, bnd, time) {
    const use = new Map(),
      conn = [],
      off = [0],
      type = [],
      pts = [];
    for (let f = z.start; f < z.start + z.count; f++) {
      for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) {
        const v = m.fN[k];
        if (!use.has(v)) {
          use.set(v, pts.length / 3);
          pts.push(m.nodes[3 * v], m.nodes[3 * v + 1], m.nodes[3 * v + 2]);
        }
        conn.push(use.get(v));
      }
      const n = m.fOff[f + 1] - m.fOff[f];
      off.push(conn.length);
      type.push(n === 2 ? 3 : n === 3 ? 5 : n === 4 ? 9 : 7);
    }
    const a = z.start - m.nInt;
    return vtu({
      points: Float64Array.from(pts),
      type,
      off: Int32Array.from(off),
      conn,
      cell: bnd.map(q => ({ name: q.name, n: q.n, data: q.data.slice(q.n * a, q.n * (a + z.count)) })),
      time,
      raw: true,
    });
  }
  const safe = n => n.replace(/[^\w.-]+/g, '_');
  function resultSet(ctx, o) {
    const S = theRun(ctx),
      m = S.m,
      R = gather(S, chosen(ctx, { ...o }, true), { ...o }, false),
      files = [{ name: 'volume.vtu', data: volumeVTU(ctx, { ...o, raw: true }) }],
      only = o.zones && o.zones.length ? o.zones : null;
    let s =
        '<?xml version="1.0"?>\n<VTKFile type="vtkMultiBlockDataSet" version="1.0" byte_order="LittleEndian">\n<vtkMultiBlockDataSet>\n<DataSet index="0" name="volume" file="volume.vtu"/>\n<Block index="1" name="boundaries">\n',
      k = 0;
    for (const z of m.zones) {
      if (only && !only.includes(z.name)) continue;
      const fn = 'boundaries/' + safe(z.name) + '.vtu';
      files.push({ name: fn, data: boundaryVTU(m, z, R.bnd, S.tr ? S.time : undefined) });
      s += '<DataSet index="' + k++ + '" name="' + esc(z.name) + '" file="' + fn + '"/>\n';
    }
    s += '</Block>\n</vtkMultiBlockDataSet>\n</VTKFile>\n';
    files.unshift({ name: 'case.vtm', data: new TextEncoder().encode(s) });
    return zip(files);
  }
  const num = v => (Number.isFinite(v) ? String(+v.toPrecision(9)) : 'nan');
  const cellCSV = t => (/[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
  const headCSV = (l, u) => cellCSV(u ? l + ' [' + u + ']' : l);
  function csvField(ctx, o) {
    const S = theRun(ctx),
      m = S.m,
      g = S.g,
      three = m.dim === 3,
      fs = chosen(ctx, o, false),
      atNodes = o.where === 'nodes',
      cols = [],
      T = new Text();
    const xyz = atNodes ? d => i => m.nodes[3 * i + d] : d => i => [g.cx, g.cy, g.cz][d][i];
    cols.push([headCSV('x', 'm'), xyz(0)], [headCSV('y', 'm'), xyz(1)]);
    if (three) cols.push([headCSV('z', 'm'), xyz(2)]);
    const val = F => (atNodes ? S.toNodes(F) : F.c),
      add = (name, unit, F) => {
        const a = val(F);
        cols.push([headCSV(name, unit), i => a[i]]);
      };
    if (o.velocity !== false) {
      add('x-velocity', 'm/s', { c: S.u, b: S.ub });
      add('y-velocity', 'm/s', { c: S.v, b: S.vb });
      if (three) add('z-velocity', 'm/s', { c: S.w, b: S.wb });
    }
    for (const f of fs)
      try {
        add(f.id, f.unit, S.field(f.id));
      } catch (e) {
        /* a field this case does not have */
      }
    T.add(cols.map(c => c[0]).join(',') + '\n');
    const n = atNodes ? m.nodes.length / 3 : m.nc;
    for (let i = 0; i < n; i++) {
      let s = '';
      for (let k = 0; k < cols.length; k++) s += (k ? ',' : '') + num(cols[k][1](i));
      T.add(s + '\n');
    }
    return buf(T.bytes());
  }
  function csvWalls(ctx, o) {
    const S = theRun(ctx),
      m = S.m,
      g = S.g,
      three = m.dim === 3,
      T = new Text(),
      fs = o.fields && o.fields.length ? chosen(ctx, o, true) : chosen(ctx, {}, true).filter(f => f.wall || /^(pressure|temperature)$/.test(f.id)),
      vals = [];
    for (const f of fs)
      try {
        vals.push([headCSV(f.id, f.unit), S.field(f.id).b]);
      } catch (e) {
        /* not in this case */
      }
    const zs = m.zones.filter((z, i) => (o.zones && o.zones.length ? o.zones.includes(z.name) : S.zb[i].type === 'wall'));
    need(zs.length, 'This case has no walls to export.');
    T.add(
      [
        'boundary',
        headCSV('x', 'm'),
        headCSV('y', 'm'),
        ...(three ? [headCSV('z', 'm')] : []),
        'normal x',
        'normal y',
        ...(three ? ['normal z'] : []),
        headCSV('area', 'm2'),
        ...vals.map(v => v[0]),
      ].join(',') + '\n',
    );
    for (const z of zs)
      for (let f = z.start; f < z.start + z.count; f++) {
        const A = Math.hypot(g.Sx[f], g.Sy[f], g.Sz[f]) || 1e-300,
          r = [
            g.fx[f],
            g.fy[f],
            ...(three ? [g.fz[f]] : []),
            g.Sx[f] / A,
            g.Sy[f] / A,
            ...(three ? [g.Sz[f] / A] : []),
            A,
            ...vals.map(v => v[1][f - m.nInt]),
          ];
        T.add(cellCSV(z.name) + ',' + r.map(num).join(',') + '\n');
      }
    return buf(T.bytes());
  }
  function writeSTL(m, o = {}) {
    need(m.dim === 3, 'An STL file needs a 3D mesh. This one is 2D.');
    const out = outward(m),
      zs = m.zones.filter(z => !o.zones || !o.zones.length || o.zones.includes(z.name)),
      X = m.nodes,
      tris = z => {
        const L = [];
        for (let f = z.start; f < z.start + z.count; f++) {
          const ns = Array.from(m.fN.subarray(m.fOff[f], m.fOff[f + 1]));
          if (out[f] < 0) ns.reverse();
          for (let k = 1; k + 1 < ns.length; k++) L.push(ns[0], ns[k], ns[k + 1]);
        }
        return L;
      },
      normal = (a, b, c) => {
        const u = [0, 1, 2].map(d => X[3 * b + d] - X[3 * a + d]),
          v = [0, 1, 2].map(d => X[3 * c + d] - X[3 * a + d]),
          n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
          L = Math.hypot(...n) || 1;
        return n.map(q => q / L);
      };
    need(zs.length, 'Choose at least one boundary to export.');
    if (!o.binary) {
      const T = new Text();
      for (const z of zs) {
        T.add('solid ' + z.name + '\n');
        const L = tris(z);
        for (let k = 0; k < L.length; k += 3) {
          const p = i => 'vertex ' + X[3 * i] + ' ' + X[3 * i + 1] + ' ' + X[3 * i + 2] + '\n';
          T.add(
            'facet normal ' +
              normal(L[k], L[k + 1], L[k + 2])
                .map(num)
                .join(' ') +
              '\nouter loop\n' +
              p(L[k]) +
              p(L[k + 1]) +
              p(L[k + 2]) +
              'endloop\nendfacet\n',
          );
        }
        T.add('endsolid ' + z.name + '\n');
      }
      return buf(T.bytes());
    }
    const L = zs.flatMap(tris),
      n = L.length / 3,
      d = new DataView(new ArrayBuffer(84 + 50 * n));
    d.setUint32(80, n, true);
    for (let k = 0; k < n; k++) {
      const at = 84 + 50 * k,
        N = normal(L[3 * k], L[3 * k + 1], L[3 * k + 2]);
      for (let q = 0; q < 3; q++) d.setFloat32(at + 4 * q, N[q], true);
      for (let v = 0; v < 3; v++) for (let q = 0; q < 3; q++) d.setFloat32(at + 12 + 12 * v + 4 * q, X[3 * L[3 * k + v] + q], true);
    }
    return d.buffer;
  }

  /* ---------- recording a transient run ----------
     Keeps chosen fields every few steps. When the store is full, every second frame is dropped and the interval doubles, so the whole run stays covered. */
  const rec = { on: false, every: 1, max: 200, budget: 400e6, fields: null, frames: [], mesh: null, still: null, bytes: 0 };
  const frameBytes = f => f.cell.reduce((a, q) => a + q.data.byteLength, 0) + (f.nodes ? f.nodes.byteLength : 0);
  function record(S) {
    const X = S.m.nodes;
    if (rec.mesh !== S.m) {
      rec.frames = [];
      rec.bytes = 0;
      rec.mesh = S.m;
      rec.still = Float64Array.from(X);
    }
    const f = { time: S.time, step: S.step, cell: gather(S, chosen({ S, setup: S.s_ }, { fields: rec.fields }, false), {}, false).cell };
    let moved = false;
    for (let i = 0; i < X.length && !moved; i++) moved = X[i] !== rec.still[i];
    if (moved) f.nodes = Float64Array.from(X); // moving meshes keep the points of every frame
    rec.frames.push(f);
    rec.bytes += frameBytes(f);
    while (rec.frames.length > rec.max || (rec.bytes > rec.budget && rec.frames.length > 2)) {
      rec.every *= 2;
      rec.frames = rec.frames.filter(q => q.step % rec.every === 0);
      rec.bytes = rec.frames.reduce((a, q) => a + frameBytes(q), 0);
    }
  }
  const recInfo = () => ({
    on: rec.on,
    every: rec.every,
    max: rec.max,
    frames: rec.frames.length,
    bytes: rec.bytes,
    from: rec.frames.length ? rec.frames[0].time : null,
    to: rec.frames.length ? rec.frames[rec.frames.length - 1].time : null,
  });
  (MR.ext = MR.ext || []).push({
    id: 'frames',
    active: () => rec.on,
    init: () => {
      rec.frames = [];
      rec.bytes = 0;
    },
    stepped: S => {
      if (S.step % rec.every === 0) record(S);
    },
  });
  function series(ctx) {
    need(rec.frames.length, 'No frames have been recorded. Turn on "Record frames", run a time-dependent case, then export.');
    const m = rec.mesh,
      E = shapeOf(m),
      files = [],
      w = String(rec.frames.length).length;
    let s = '<?xml version="1.0"?>\n<VTKFile type="Collection" version="0.1" byte_order="LittleEndian">\n<Collection>\n';
    rec.frames.forEach((f, i) => {
      const n = 'frames/frame_' + String(i).padStart(Math.max(4, w), '0') + '.vtu';
      files.push({ name: n, data: vtu({ points: f.nodes || rec.still, ...E, cell: f.cell, time: f.time, raw: true }) });
      s += '<DataSet timestep="' + f.time + '" part="0" file="' + n + '"/>\n';
    });
    files.unshift({ name: 'series.pvd', data: new TextEncoder().encode(s + '</Collection>\n</VTKFile>\n') });
    return zip(files);
  }

  /* ---------- exporters ----------
     options: what a dialog can offer, as schema fields ('fields' and 'zones' are lists of names). */
  const X = (MR.exporters = MR.exporters || {}),
    oFields = { path: 'fields', label: 'Fields', type: 'fields', help: 'Leave empty for the usual ones.' },
    oZones = { path: 'zones', label: 'Boundary Zones', type: 'zones', help: 'Leave empty for all.' };
  Object.assign(X, {
    msh: {
      label: 'Mesh with numbered sections (.msh)',
      ext: 'msh',
      kind: 'mesh',
      text: 'Read by several commercial solvers.',
      make: ctx => MR.writeMSH(theMesh(ctx), typesOf(ctx.setup)),
    },
    gmsh: {
      label: 'Gmsh mesh, version 2.2 (.msh)',
      ext: 'msh',
      kind: 'mesh',
      text: 'Read by Gmsh and most open-source tools.',
      make: ctx => writeGmsh(theMesh(ctx)),
    },
    su2: {
      label: 'SU2 mesh (.su2)',
      ext: 'su2',
      kind: 'mesh',
      text: 'Keeps boundary names. The format has no cell zones, so those are merged.',
      make: ctx => writeSU2(theMesh(ctx)),
    },
    foam: {
      label: 'OpenFOAM mesh (.zip)',
      ext: 'zip',
      kind: 'mesh',
      text: 'Unzip it into the case folder. 2D meshes become one cell thick.',
      make: ctx => writeFoam(theMesh(ctx), typesOf(ctx.setup)),
    },
    'vtu-mesh': {
      label: 'ParaView mesh (.vtu)',
      ext: 'vtu',
      kind: 'mesh',
      text: 'Keeps boundary names when opened again here.',
      make: ctx => writeMeshVTU(theMesh(ctx), typesOf(ctx.setup)),
    },
    stl: {
      label: 'Boundary surfaces (.stl)',
      ext: 'stl',
      kind: 'mesh',
      options: [oZones, { path: 'binary', label: 'Smaller file without names', type: 'bool' }],
      make: (ctx, o) => writeSTL(theMesh(ctx), o || {}),
    },
    vtu: {
      label: 'ParaView results (.vtu)',
      ext: 'vtu',
      kind: 'results',
      options: [
        oFields,
        {
          path: 'data',
          label: 'Values at',
          type: 'select',
          options: [
            ['both', 'Cells and points'],
            ['cell', 'Cells only'],
            ['node', 'Points only'],
          ],
          def: 'both',
        },
        {
          path: 'precision',
          label: 'Numbers',
          type: 'select',
          options: [
            ['single', 'Normal (32-bit)'],
            ['double', 'Full (64-bit)'],
          ],
          def: 'single',
        },
      ],
      make: (ctx, o) => buf(volumeVTU(ctx, o || {})),
    },
    'vtu-set': {
      label: 'ParaView results with every boundary (.zip)',
      ext: 'zip',
      kind: 'results',
      text: 'Unzip, then open case.vtm.',
      options: [oFields, oZones],
      make: (ctx, o) => resultSet(ctx, o || {}),
    },
    csv: {
      label: 'Field values (.csv)',
      ext: 'csv',
      kind: 'results',
      options: [
        oFields,
        {
          path: 'where',
          label: 'Values at',
          type: 'select',
          options: [
            ['cells', 'Cell centres'],
            ['nodes', 'Mesh points'],
          ],
          def: 'cells',
        },
      ],
      make: (ctx, o) => csvField(ctx, o || {}),
    },
    'csv-walls': {
      label: 'Wall values (.csv)',
      ext: 'csv',
      kind: 'results',
      text: 'Position, area, pressure, shear stress, y+ and heat flux for each wall face.',
      options: [oFields, oZones],
      make: (ctx, o) => csvWalls(ctx, o || {}),
    },
    'vtu-series': {
      label: 'ParaView animation from recorded frames (.zip)',
      ext: 'zip',
      kind: 'results',
      text: 'Unzip, then open series.pvd.',
      make: ctx => series(ctx),
    },
  });

  /* ---------- numbers to compare with ---------- */
  // columns separated by commas, semicolons, tabs or spaces; decimal commas; comment lines; plot files with a list of curves
  function readColumns(src) {
    let t = typeof src === 'string' ? src : utf8(bytes(src));
    t = t.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (/^\s*\(title|\(\(xy\/key/m.test(t)) {
      // curves written as ((... "name") x y ... )
      const lab = (/\(labels\s+"([^"]*)"\s+"([^"]*)"\)/.exec(t) || [0, 'x', 'y']).slice(1),
        sets = [];
      for (const m of t.matchAll(/\(\(\s*\S+\s+"([^"]*)"\)([^()]*)\)/g)) {
        const v = m[2].trim().split(/\s+/).map(Number);
        sets.push({ name: m[1], columns: lab.map((name, d) => ({ name, data: v.filter((_, i) => i % 2 === d) })) });
      }
      need(sets.length, 'No curves were found in this plot file.');
      return sets;
    }
    const lines = t.split('\n').map(l => l.trim()),
      body = lines.filter(l => l && !/^[#%!]|^\/\//.test(l)),
      notes = lines.filter(l => /^[#%!]/.test(l)).map(l => l.replace(/^[#%!\s]+/, ''));
    need(body.length, 'There are no numbers in this file.');
    const probe = body.slice(0, 40),
      count = re => probe.reduce((a, l) => a + (l.match(re) || []).length, 0),
      semi = count(/;/g),
      tab = count(/\t/g),
      com = count(/,/g);
    const sep = semi ? ';' : tab ? '\t' : com ? ',' : ' ',
      euro = sep !== ',' && com > 0 && probe.some(l => /\d,\d/.test(l)) && !probe.some(l => /\d\.\d/.test(l));
    const cut = l => {
      if (sep === ' ' && !/"/.test(l)) return l.split(/\s+/);
      const out = [];
      let q = false,
        c = '';
      for (let i = 0; i < l.length; i++) {
        const ch = l[i];
        if (ch === '"') {
          if (q && l[i + 1] === '"') {
            c += '"';
            i++;
          } else q = !q;
        } else if (!q && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
          if (sep !== ' ' || c) out.push(c.trim());
          c = '';
        } else c += ch;
      }
      out.push(c.trim());
      return out;
    };
    const val = s => {
      if (s === '') return NaN;
      const v = Number(euro ? s.replace(',', '.') : s.replace(/([0-9.])[dD]([-+]?\d)/, '$1e$2'));
      return v;
    };
    const rows = body.map(cut),
      isHead = r => r.filter(c => c !== '' && !Number.isFinite(val(c)) && !/^(nan|inf)$/i.test(c)).length > r.length / 2;
    let h = null,
      i0 = 0;
    while (i0 < rows.length && isHead(rows[i0])) h = rows[i0++];
    need(i0 < rows.length, 'There are only words in this file, no columns of numbers.');
    const w = Math.max(...rows.slice(i0, i0 + 50).map(r => r.length));
    if (!h && notes.length) {
      const c = cut(notes[notes.length - 1]);
      if (c.length === w) h = c;
    }
    // columns that hold words are kept as text (for example a boundary name)
    const cols = Array.from({ length: w }, (_, k) => {
      const raw = rows.slice(i0).map(r => (r[k] === undefined ? '' : r[k])),
        data = raw.map(val),
        good = data.filter(Number.isFinite).length;
      return { name: h && h[k] ? h[k] : 'column ' + (k + 1), data, text: good < raw.length / 2 ? raw : null };
    });
    return [{ name: '', columns: cols }];
  }
  const LEN = { m: 1, mm: 1e-3, cm: 1e-2, um: 1e-6, µm: 1e-6, in: 0.0254, inch: 0.0254, inches: 0.0254, ft: 0.3048, km: 1e3 };
  const splitUnit = n => {
    const m = /^(.*?)[\s_]*[[(]\s*([^\])]*)\s*[\])]\s*$/.exec(n);
    return m && m[1] ? [m[1].trim(), m[2].trim()] : [n.trim(), ''];
  };
  const KNOWN = [
    ['x', /^(x|x[-_ ]?coord(inate)?|x[-_ ]?pos(ition)?|points?[:_]?0|coordinates?[:_ ]?x|position|curve length|arc[-_ ]?length)$/i, 'length'],
    ['y', /^(y|y[-_ ]?coord(inate)?|y[-_ ]?pos(ition)?|points?[:_]?1|coordinates?[:_ ]?y|r|radius)$/i, 'length'],
    ['z', /^(z|z[-_ ]?coord(inate)?|z[-_ ]?pos(ition)?|points?[:_]?2|coordinates?[:_ ]?z)$/i, 'length'],
    ['pressure', /^(p|pressure|static[-_ ]?pressure|gauge[-_ ]?pressure)$/i],
    ['total-pressure', /^(p0|total[-_ ]?pressure)$/i],
    ['pressure-coefficient', /^(cp|pressure[-_ ]?coeff(icient)?)$/i],
    ['temperature', /^(t|temp|temperature|static[-_ ]?temperature)$/i],
    ['x-velocity', /^(u|ux|u_x|vx|x[-_ ]?velocity|velocity[:_ ]?(0|x)|u[:_]?0)$/i],
    ['y-velocity', /^(v|uy|u_y|vy|y[-_ ]?velocity|velocity[:_ ]?(1|y)|u[:_]?1)$/i],
    ['z-velocity', /^(w|uz|u_z|vz|z[-_ ]?velocity|velocity[:_ ]?(2|z)|u[:_]?2)$/i],
    ['velocity-magnitude', /^(speed|umag|mag\(?u\)?|velocity|velocity[-_ ]?magnitude|\|u\|)$/i],
    ['density', /^(rho|density)$/i],
    ['mach-number', /^(ma|mach|mach[-_ ]?number)$/i],
    ['turbulent-kinetic-energy', /^(k|tke|turb(ulent|ulence)?[-_ ]?kinetic[-_ ]?energy)$/i],
    ['turbulent-dissipation', /^(epsilon|eps|turb(ulent)?[-_ ]?diss(ipation|ip)?([-_ ]?rate)?)$/i],
    ['specific-dissipation', /^(omega|specific[-_ ]?diss(ipation)?([-_ ]?rate)?)$/i],
    ['turbulent-viscosity', /^(nut|mut|eddy[-_ ]?viscosity|turb(ulent)?[-_ ]?viscosity|viscosity[-_ ]?turb)$/i],
    ['wall-shear-stress', /^(tau|tauw|tau_w|wall[-_ ]?shear([-_ ]?stress)?)$/i],
    ['skin-friction-coefficient', /^(cf|skin[-_ ]?friction([-_ ]?coef.*)?)$/i],
    ['y-plus', /^(y\+|yplus|y[-_ ]?plus)$/i],
    ['wall-heat-flux', /^(q|qw|(wall|surface)[-_ ]?heat[-_ ]?flux)$/i],
    ['vorticity', /^(vorticity([-_ ]?(magnitude|z))?|omega_z)$/i],
    ['tracer', /^(tracer|scalar|concentration|c)$/i],
  ];
  function matchColumn(name) {
    const [n, unit] = splitUnit(name),
      hit = KNOWN.find(k => k[1].test(n));
    return {
      name,
      short: n,
      unit,
      field: hit ? hit[0] : MR.schema && (MR.schema.fields || []).some(f => f.id === n) ? n : null,
      scale: hit && hit[2] === 'length' && LEN[unit] ? LEN[unit] : 1,
    };
  }
  function statsOf(a, b) {
    let n = 0,
      s = 0,
      d2 = 0,
      mx = 0,
      lo = Infinity,
      hi = -Infinity,
      sa = 0,
      sb = 0,
      saa = 0,
      sbb = 0,
      sab = 0;
    for (let i = 0; i < a.length; i++) {
      if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
      const d = a[i] - b[i];
      n++;
      s += d;
      d2 += d * d;
      mx = Math.max(mx, Math.abs(d));
      lo = Math.min(lo, b[i]);
      hi = Math.max(hi, b[i]);
      sa += a[i];
      sb += b[i];
      saa += a[i] * a[i];
      sbb += b[i] * b[i];
      sab += a[i] * b[i];
    }
    if (!n) return { n: 0 };
    const va = saa / n - (sa / n) ** 2,
      vb = sbb / n - (sb / n) ** 2;
    return {
      n,
      mean: s / n,
      rms: Math.sqrt(d2 / n),
      max: mx,
      range: hi - lo,
      rmsPercent: hi > lo ? (100 * Math.sqrt(d2 / n)) / (hi - lo) : null,
      correlation: va > 0 && vb > 0 ? (sab / n - (sa / n) * (sb / n)) / Math.sqrt(va * vb) : null,
    };
  }
  const C = (MR.commands = MR.commands || {});
  Object.assign(C, {
    'mesh.notes': ctx => (ctx.mesh && ctx.mesh.notes) || [],
    'mesh.fileData': ctx =>
      Object.fromEntries(
        Object.entries((ctx.mesh && ctx.mesh.fileData) || {}).map(([k, v]) => [k, Object.keys(v).map(n => ({ name: n, n: v[n].n }))]),
      ),
    'export.list': ctx => ({
      formats: Object.entries(MR.exporters).map(([id, e]) => ({
        id,
        label: e.label,
        ext: e.ext,
        kind: e.kind,
        text: e.text || '',
        options: (e.options || []).map(o => ({ ...o, show: undefined })),
      })),
      fields: ctx.S ? resultList(ctx) : [],
      zones: ctx.mesh ? ctx.mesh.zones.map(z => z.name) : [],
      frames: recInfo(),
    }),
    'frames.record': (ctx, { on = true, every, max, fields }) => {
      rec.on = !!on;
      if (every) rec.every = Math.max(1, Math.round(every));
      if (max) rec.max = Math.max(2, Math.min(2000, Math.round(max)));
      if (fields !== undefined) rec.fields = fields && fields.length ? fields : null;
      return recInfo();
    },
    'frames.info': () => recInfo(),
    'frames.clear': () => {
      rec.frames = [];
      rec.bytes = 0;
      return recInfo();
    },
    // text -> curves and columns, with a guess at what each column is
    'compare.read': (ctx, { data }) =>
      readColumns(data).map(s => {
        const cols = s.columns.map(c => {
          const v = c.data.filter(Number.isFinite);
          return {
            ...matchColumn(c.name),
            text: !!c.text,
            min: v.length ? Math.min(...v.slice(0, 1e5)) : null,
            max: v.length ? Math.max(...v.slice(0, 1e5)) : null,
            data: Float64Array.from(c.data),
          };
        });
        const at = f => cols.findIndex(c => c.field === f && !c.text),
          xyz = ['x', 'y', 'z'].map(at),
          value = cols.findIndex((c, i) => c.field && !/^[xyz]$/.test(c.field) && !c.text && !xyz.includes(i));
        return {
          name: s.name,
          rows: s.columns[0].data.length,
          columns: cols,
          guess: { x: xyz[0], y: xyz[1], z: xyz[2], value: value >= 0 ? value : cols.findIndex((c, i) => !xyz.includes(i) && !c.text) },
        };
      }),
    // our solution at someone else's points: {points:[[x,y,z]...], values?, field}
    'compare.points': (ctx, { points, values, field }) => {
      const S = theRun(ctx),
        F = S.field(field),
        g = S.g,
        G2 = S.grad('_l', F.c, F.b),
        ours = new Float64Array(points.length);
      let outside = 0,
        c = -1;
      points.forEach((p, i) => {
        const x = +p[0],
          y = +p[1],
          z = +p[2] || 0;
        let q = c >= 0 ? S.locate(x, y, z, c) : -1;
        if (!(q >= 0)) q = S.find(x, y, z);
        if (!(q >= 0)) {
          // points on a curved wall may sit just outside the straight-edged cells
          let best = -1,
            d = 1e300;
          for (let k = 0; k < S.m.nc; k++) {
            const r = (g.cx[k] - x) ** 2 + (g.cy[k] - y) ** 2 + (g.cz[k] - z) ** 2;
            if (r < d) {
              d = r;
              best = k;
            }
          }
          if (Math.sqrt(d) > 1.2 * Math.pow(S.pV[best], 1 / S.D)) {
            ours[i] = NaN;
            outside++;
            return;
          }
          q = best;
        }
        c = q;
        ours[i] = F.c[q] + G2[3 * q] * (x - g.cx[q]) + G2[3 * q + 1] * (y - g.cy[q]) + G2[3 * q + 2] * (z - g.cz[q]);
      });
      return { ours, outside, stats: values ? statsOf(ours, values) : null };
    },
    // two curves on a shared axis: ours is interpolated to their x values
    'compare.curves': (ctx, { ours, theirs }) => {
      const a = ours.filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((p, q) => p[0] - q[0]),
        out = theirs.map(([x]) => {
          if (!a.length || x < a[0][0] || x > a[a.length - 1][0]) return NaN;
          let i = 0,
            j = a.length - 1;
          while (j - i > 1) {
            const k = (i + j) >> 1;
            if (a[k][0] <= x) i = k;
            else j = k;
          }
          const w = a[j][0] - a[i][0];
          return w > 0 ? a[i][1] + ((x - a[i][0]) / w) * (a[j][1] - a[i][1]) : a[i][1];
        });
      return {
        ours: Float64Array.from(out),
        stats: statsOf(
          out,
          theirs.map(p => p[1]),
        ),
      };
    },
  });

  /* ---------- what people will look for ---------- */
  (MR.schemaExt = MR.schemaExt || []).push({
    search: [
      {
        term: 'Import a mesh',
        go: 'mesh',
        alias: [
          'read mesh',
          'open mesh',
          'grid import',
          'Gmsh',
          'SU2',
          'OpenFOAM polyMesh',
          'VTK mesh',
          'foam mesh',
          '.su2',
          '.vtu',
          'zip mesh',
          'case file',
          '.cas',
        ],
      },
      {
        term: 'Export the mesh',
        go: 'export',
        alias: ['write mesh', 'save mesh', 'Gmsh export', 'SU2 export', 'OpenFOAM export', 'polyMesh', 'STL export'],
      },
      {
        term: 'Export results for ParaView',
        go: 'export',
        alias: [
          'ParaView',
          'VTK',
          'VTU',
          'VisIt',
          'EnSight is not supported: use ParaView',
          'post-processing file',
          'data file export',
          'Tecplot is not supported: use .vtu or .csv',
          'CFD-Post',
        ],
      },
      {
        term: 'Export field values as CSV',
        go: 'export',
        alias: ['export data', 'spreadsheet', 'Excel', 'write profile', 'solution data', 'ASCII export', 'wall data'],
      },
      {
        term: 'Record frames for ParaView',
        go: 'export',
        alias: ['transient export', 'time series', 'autosave data', 'animation data', '.pvd', 'solution history'],
      },
      {
        term: 'Compare with data',
        go: 'compare',
        alias: ['experimental data', 'validation data', 'overlay', 'reference data', 'load CSV', 'xy file', 'measured values', 'read file into plot'],
      },
      { term: 'CGNS files', go: 'export', alias: ['CGNS is not supported: convert to Gmsh, SU2 or a text .msh', '.cgns'] },
      { term: 'HDF5 mesh files', go: 'mesh', alias: ['.msh.h5', '.cas.h5', 'binary mesh: save it as a text .msh'] },
    ],
  });

  MR.interop = {
    Scan,
    FaceTable,
    SHAPES,
    fromElements,
    finish,
    readGmsh,
    readSU2,
    readSections,
    readFoam,
    readVTK,
    readVTU,
    readColumns,
    unzip,
    untar,
    zip,
    crc32,
    toElements,
    cellFaces,
    outward,
    unpaired,
    thicken,
    writeGmsh,
    writeSU2,
    writeFoam,
    writeMeshVTU,
    writeSTL,
    vtu,
    resultList,
    matchColumn,
    statsOf,
    rec,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
