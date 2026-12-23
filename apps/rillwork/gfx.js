/* Rillwork viewer: draws meshes and results with plain WebGL 2. Defines MR.Viewer. No libraries.

   const V = new MR.Viewer(canvas, {onPick, onHover, onView, onGrab, onMenu, onError})
     onPick({zone, face, cell, point, value, layer, x, y, shift, ctrl})     a click or tap; entries are null when nothing is there
     onHover({point, zone, value, face, cell, layer, x, y})                 pointer moved; every entry is null when the pointer leaves
     onView(camera)                                                        the camera or the size changed: move HTML labels here
     onGrab({point, zone, x, y, event}) -> null | {move({point, x, y, event}), up({point, x, y, moved, event}), cancel?()}
                                                                           return an object to take over this drag (the sketcher does)
     onMenu({...same as onPick, clientX, clientY})                         right click without a drag
     onBand({x0, y0, x1, y1} | null)                                       a drag that zooms to a box: draw a frame there, in CSS pixels of the canvas
     onError(text)                                                         WebGL 2 is missing

   Geometry and results
     V.setGeo(geo, {keepView})             geo as in SPEC.md (Geo); null clears
     V.setField(field | null, {map:'current'|'thermal'|'diverging'|'classic'|'gray', range:[lo, hi] | null, bands:0 | n, smooth:true, log:false})
                                           field = {node, cell, bnd, min, max}. Leave the options out to keep the last ones; pass them and a missing
                                           range means automatic.
     V.range                               [lo, hi] in use now
     V.set({mesh, outline, faces, zones:{name: true | false | 0..1}, opacity, light, ortho, grid: false | true | step, triad,
            repeat: null | {mirror:'x'|'y'|'z', at} | {shift:[dx, dy, dz], n}, clip: null | {origin, normal}})
     V.recommendedZones()                  {name: bool}: which zones to show first (in 3D, walls yes, open boundaries no)
     V.highlight(zone | null)

   Layers: V.setLayer(id, definition | null). Every layer may also carry {map, range, color, opacity, hidden}; without a range it shares the field's.
     {type:'tris', pos, val, light?}                       planes and isosurfaces: 9 numbers and 3 values per triangle
     {type:'lines', lines:[{p, v, t}], width, until?, edge?}      streamlines and particle tracks; width in CSS pixels; until stops them at a time
     {type:'vectors', pos, vec, val, scale, even?}         scale 1 is an automatic size; even:true draws every arrow the same length
     {type:'points', pos, val?, size, color}               size in CSS pixels
     {type:'sketch', loops:[{pts:[[x, y]...], closed, kind:'outer'|'body', colors?:[css per edge], active?, hover?, edge?}], cursor?, fill?}
                                                           active and hover are point indices, edge an edge index; cursor draws a rubber band
                                                           from the last point of the open loop

   Camera
     V.fit(zone | {lo, hi} | nothing: all that is switched on)  V.view('front'|'back'|'top'|'bottom'|'left'|'right'|'iso')
     V.camera = {x, y, z, h, yaw, pitch}   get or set; h is the height of the view in metres at the target
     V.project([x, y, z]) -> {x, y, visible} in CSS pixels   V.unproject(clientX, clientY) -> [x, y, z] on z = 0   V.pixel metres per CSS pixel
     V.anchor(zone) -> [x, y, z]           a point in the middle of a zone, for labels
     V.margin = 0                          CSS pixels at the right that fit() keeps free
     V.pan(dx, dy)   V.zoom(factor, x?, y?)   V.turn(yaw, pitch)      in CSS pixels, about a point of the canvas (its middle if left out), and radians;
                                           a factor below 1 zooms in
     V.mouse, or MR.Viewer.mouse for every viewer = {left, middle, right, shiftLeft, ctrlLeft, shiftMiddle, ctrlMiddle}   what a drag does: 'rotate' | 'pan' | 'zoom' | 'box' | 'none'.
                                           In 2D, rotate and none pan. Clicks, the wheel and fingers are not affected.

   Pictures and colours
     V.snapshot(scale, {bg:true}) -> Promise<Blob>   V.theme({bg, ink, grid, accent, river})   V.colorAt(map, t) -> css   V.colorOf(value) -> css
     V.gradient(map, bands, direction) -> css linear-gradient for a colour bar   MR.Viewer.maps -> [{id, label}]
     V.render()  draw soon (many calls make one frame)   V.draw()  draw now   V.destroy()   V.ok  false when WebGL 2 is missing */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const TAN = Math.tan((14 * Math.PI) / 180), // half of a 28 degree field of view
    CREASE = Math.cos((40 * Math.PI) / 180);

  /* ---------- colour maps ----------
     Built in OKLab so that equal steps in value look like equal steps in colour. Rows are [position, lightness, chroma, hue]. */
  const MAPS = {
    current: {
      label: 'Current',
      lch: [
        [0, 0.29, 0.085, 256],
        [0.2, 0.42, 0.098, 238],
        [0.4, 0.55, 0.098, 209],
        [0.55, 0.6475, 0.09, 183],
        [0.7, 0.745, 0.08, 146],
        [0.85, 0.8425, 0.094, 98],
        [1, 0.94, 0.09, 76],
      ],
    },
    thermal: {
      label: 'Thermal',
      lch: [
        [0, 0.2, 0.06, 305],
        [0.2, 0.352, 0.13, 350],
        [0.4, 0.504, 0.17, 22],
        [0.6, 0.656, 0.17, 44],
        [0.8, 0.808, 0.15, 76],
        [1, 0.96, 0.07, 102],
      ],
    },
    diverging: {
      label: 'Diverging',
      lch: [
        [0, 0.36, 0.09, 238],
        [0.25, 0.64, 0.1, 222],
        [0.5, 0.955, 0.006, 200],
        [0.75, 0.68, 0.135, 38],
        [1, 0.4, 0.145, 27],
      ],
    },
    // the same two ends for dark pages: zero sinks into the page and both ends shine
    divergingNight: {
      hidden: true,
      lch: [
        [0, 0.83, 0.1, 210],
        [0.25, 0.56, 0.105, 226],
        [0.5, 0.235, 0.018, 205],
        [0.75, 0.57, 0.165, 32],
        [1, 0.86, 0.125, 62],
      ],
    },
    classic: { label: 'Classic rainbow', rgb: ['#30338f', '#2f6fd6', '#25b3c6', '#48c26c', '#d9d83f', '#ef8730', '#b5201f'] },
    gray: {
      label: 'Gray',
      lch: [
        [0, 0.18, 0, 0],
        [1, 0.97, 0, 0],
      ],
    },
  };
  const toSrgb = v => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055),
    toLinear = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  function okToLinear(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
      m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
      s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }
  function linearToOk(r, g, b) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }
  const tables = {};
  // 256 colours, RGBA bytes
  function table(id) {
    if (tables[id]) return tables[id];
    const M = MAPS[id] || MAPS.current,
      P = M.rgb
        ? M.rgb.map((h, i) => [i / (M.rgb.length - 1), ...linearToOk(...[1, 3, 5].map(k => toLinear(parseInt(h.substr(k, 2), 16) / 255)))])
        : M.lch.map(([t, L, C, h]) => [t, L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)]);
    const out = new Uint8Array(1024),
      n = P.length,
      slope = (i, k) => {
        const a = P[Math.max(0, i - 1)],
          b = P[Math.min(n - 1, i + 1)];
        return (b[k] - a[k]) / (b[0] - a[0]);
      };
    for (let j = 0, i = 0; j < 256; j++) {
      const t = j / 255;
      while (i < n - 2 && t > P[i + 1][0]) i++;
      const A = P[i],
        B = P[i + 1],
        d = B[0] - A[0],
        s = (t - A[0]) / d,
        s2 = s * s,
        s3 = s2 * s;
      // lightness runs straight between the rows, hue and chroma follow a smooth curve
      const L = A[1] + s * (B[1] - A[1]),
        ab = [2, 3].map(
          k => (2 * s3 - 3 * s2 + 1) * A[k] + (s3 - 2 * s2 + s) * d * slope(i, k) + (3 * s2 - 2 * s3) * B[k] + (s3 - s2) * d * slope(i + 1, k),
        );
      let c = 1,
        rgb;
      for (let q = 0; q < 60; q++, c *= 0.97) {
        rgb = okToLinear(L, ab[0] * c, ab[1] * c);
        if (rgb.every(v => v > -0.0005 && v < 1.0005)) break;
      }
      for (let k = 0; k < 3; k++) out[4 * j + k] = Math.round(255 * toSrgb(Math.min(1, Math.max(0, rgb[k]))));
      out[4 * j + 3] = 255;
    }
    return (tables[id] = out);
  }
  function sample(id, t) {
    const T = table(id),
      x = Math.min(1, Math.max(0, t || 0)) * 255,
      i = Math.min(254, Math.floor(x)),
      f = x - i;
    return [0, 1, 2].map(k => Math.round(T[4 * i + k] * (1 - f) + T[4 * i + 4 + k] * f));
  }
  const css = c => 'rgb(' + c[0] + ', ' + c[1] + ', ' + c[2] + ')';
  let probe2d = null;
  // any CSS colour to [r, g, b, a] in 0..1
  function parseColor(s, fallback) {
    if (Array.isArray(s)) return s.length > 3 ? s : [...s, 1];
    if (typeof s !== 'string' || !s.trim()) return fallback;
    s = s.trim();
    let m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
    if (m) return [0, 2, 4].map(k => parseInt(m[1].substr(k, 2), 16) / 255).concat(m[2] ? parseInt(m[2], 16) / 255 : 1);
    if (!probe2d) {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      probe2d = c.getContext('2d', { willReadFrequently: true });
    }
    probe2d.clearRect(0, 0, 1, 1);
    probe2d.fillStyle = '#010203';
    probe2d.fillStyle = s;
    if (probe2d.fillStyle === '#010203' && s !== '#010203') return fallback;
    probe2d.fillRect(0, 0, 1, 1);
    const d = probe2d.getImageData(0, 0, 1, 1).data;
    return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
  }
  const mix = (a, b, t) => [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * t).concat(1),
    pack = (c, a = c[3] === undefined ? 1 : c[3]) =>
      (Math.round(c[0] * 255) | (Math.round(c[1] * 255) << 8) | (Math.round(c[2] * 255) << 16) | (Math.round(a * 255) << 24)) >>> 0;

  /* ---------- geometry preparation ---------- */
  // open-addressing table for pairs of integers; returns a running number for each different pair
  class Pairs {
    constructor(n) {
      let s = 16;
      while (s < 2 * n) s *= 2;
      this.mask = s - 1;
      this.slot = new Int32Array(s).fill(-1);
      this.a = new Int32Array(n);
      this.b = new Int32Array(n);
      this.n = 0;
    }
    id(a, b) {
      let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b);
      h = (h ^ (h >>> 15)) & this.mask;
      for (;;) {
        const s = this.slot[h];
        if (s < 0) {
          this.a[this.n] = a;
          this.b[this.n] = b;
          this.slot[h] = this.n;
          return this.n++;
        }
        if (this.a[s] === a && this.b[s] === b) return s;
        h = (h + 1) & this.mask;
      }
    }
  }
  /* Boundary surfaces of a 3D mesh as one indexed vertex list. Triangles are first turned to agree with their neighbours (boundary faces can come
     in either order), then each node gets one vertex per smooth group, so curved walls shade smoothly and sharp edges stay sharp.
     Also finds the lines worth drawing as an outline: zone rims and sharp edges. */
  function surfaces(geo) {
    const X = geo.pos,
      Z = geo.zones;
    let total = 0;
    for (const z of Z) total += z.tri ? z.tri.length : 0;
    const idx = new Uint32Array(total),
      triId = new Uint32Array(total / 3),
      node = new Uint32Array(total),
      nrm = new Float32Array(3 * total),
      loc = new Int32Array(geo.nn).fill(-1),
      scratch = scratchFor(geo.nn),
      ranges = [];
    let nv = 0,
      it = 0;
    for (const z of Z) {
      const tri = z.tri || new Uint32Array(0),
        nt = tri.length / 3,
        v0 = nv,
        t0 = it / 3;
      if (!nt) {
        ranges.push({ name: z.name, type: z.type, t0, nt: 0, v0, nv: 0, feat: new Float32Array(0) });
        continue;
      }
      const E = new Pairs(3 * nt),
        first = new Int32Array(3 * nt).fill(-1),
        second = new Int32Array(3 * nt).fill(-1),
        many = new Uint8Array(3 * nt),
        side = new Int32Array(3 * nt);
      for (let c = 0; c < 3 * nt; c++) {
        const a = tri[c],
          b = tri[c % 3 === 2 ? c - 2 : c + 1],
          e = a < b ? E.id(a, b) : E.id(b, a);
        side[c] = e;
        if (first[e] < 0) first[e] = c;
        else if (second[e] < 0) second[e] = c;
        else many[e] = 1;
      }
      // agree with the neighbour across each ordinary edge
      const flip = new Int8Array(nt).fill(-1),
        stack = [];
      for (let s = 0; s < nt; s++) {
        if (flip[s] >= 0) continue;
        flip[s] = 0;
        stack.push(s);
        while (stack.length) {
          const t = stack.pop();
          for (let k = 0; k < 3; k++) {
            const c = 3 * t + k,
              e = side[c];
            if (many[e] || second[e] < 0) continue;
            const d = first[e] === c ? second[e] : first[e],
              q = (d / 3) | 0;
            if (flip[q] >= 0) continue;
            flip[q] = tri[c] === tri[d] ? 1 - flip[t] : flip[t];
            stack.push(q);
          }
        }
      }
      // unit normal and area of each triangle
      const N = new Float32Array(3 * nt),
        area = new Float32Array(nt);
      for (let t = 0; t < nt; t++) {
        const a = 3 * tri[3 * t],
          b = 3 * tri[3 * t + 1],
          c = 3 * tri[3 * t + 2],
          ux = X[b] - X[a],
          uy = X[b + 1] - X[a + 1],
          uz = X[b + 2] - X[a + 2],
          vx = X[c] - X[a],
          vy = X[c + 1] - X[a + 1],
          vz = X[c + 2] - X[a + 2],
          x = uy * vz - uz * vy,
          y = uz * vx - ux * vz,
          w = ux * vy - uy * vx,
          l = Math.hypot(x, y, w),
          s = l > 0 ? (flip[t] ? -1 : 1) / l : 0;
        N[3 * t] = x * s;
        N[3 * t + 1] = y * s;
        N[3 * t + 2] = w * s;
        area[t] = l;
      }
      // outline
      const feat = [];
      for (let e = 0; e < E.n; e++) {
        let keep = many[e] || second[e] < 0;
        if (!keep) {
          const p = 3 * ((first[e] / 3) | 0),
            q = 3 * ((second[e] / 3) | 0);
          keep = N[p] * N[q] + N[p + 1] * N[q + 1] + N[p + 2] * N[q + 2] < CREASE && area[p / 3] > 0 && area[q / 3] > 0;
        }
        if (keep) feat.push(E.a[e], E.b[e]);
      }
      // corners around each node
      const used = [];
      for (let c = 0; c < 3 * nt; c++)
        if (loc[tri[c]] < 0) {
          loc[tri[c]] = used.length;
          used.push(tri[c]);
        }
      const at = new Int32Array(used.length + 1),
        list = new Int32Array(3 * nt);
      for (let c = 0; c < 3 * nt; c++) at[loc[tri[c]] + 1]++;
      for (let i = 0; i < used.length; i++) at[i + 1] += at[i];
      const put = at.slice();
      for (let c = 0; c < 3 * nt; c++) list[put[loc[tri[c]]]++] = c;
      for (let i = 0; i < used.length; i++) {
        const g0 = nv;
        for (let k = at[i]; k < at[i + 1]; k++) {
          const c = list[k],
            t = (c / 3) | 0,
            x = N[3 * t],
            y = N[3 * t + 1],
            w = N[3 * t + 2],
            A = area[t] || 1e-30;
          let g = g0;
          for (; g < nv; g++) {
            const gx = nrm[3 * g],
              gy = nrm[3 * g + 1],
              gz = nrm[3 * g + 2];
            if (gx * x + gy * y + gz * w >= CREASE * Math.sqrt(gx * gx + gy * gy + gz * gz)) break;
          }
          if (g === nv) node[nv++] = used[i];
          nrm[3 * g] += A * x;
          nrm[3 * g + 1] += A * y;
          nrm[3 * g + 2] += A * w;
          idx[it + c] = g;
        }
        loc[used[i]] = -1;
      }
      for (let g = v0; g < nv; g++) {
        const l = Math.hypot(nrm[3 * g], nrm[3 * g + 1], nrm[3 * g + 2]) || 1;
        nrm[3 * g] /= l;
        nrm[3 * g + 1] /= l;
        nrm[3 * g + 2] /= l;
      }
      if (z.triFace) triId.set(z.triFace, t0);
      it += 3 * nt;
      ranges.push({ name: z.name, type: z.type, t0, nt, v0, nv: nv - v0, feat: segments(feat, X, scratch) });
    }
    const pos = new Float32Array(3 * nv);
    for (let i = 0; i < nv; i++) {
      const n = 3 * node[i];
      pos[3 * i] = X[n];
      pos[3 * i + 1] = X[n + 1];
      pos[3 * i + 2] = X[n + 2];
    }
    return { pos, nrm: nrm.slice(0, 3 * nv), node: node.slice(0, nv), idx, triId, ranges };
  }
  /* Rows of 12 numbers per line segment: both ends, then the points before and after. ids holds node pairs. A node shared by exactly two segments
     of the set is a joint; anything else is an end. */
  function segments(ids, X, scratch) {
    const n = ids.length / 2,
      { deg, one, two } = scratch,
      out = new Float32Array(12 * n);
    for (let i = 0; i < 2 * n; i++) {
      const a = ids[i];
      if (deg[a] === 0) one[a] = i;
      else if (deg[a] === 1) two[a] = i;
      if (deg[a] < 3) deg[a]++;
    }
    for (let i = 0; i < 2 * n; i++) {
      const a = ids[i],
        o = 12 * (i >> 1),
        k = i & 1,
        j = deg[a] === 2 ? (one[a] === i ? two[a] : one[a]) : i,
        c = deg[a] === 2 && j >> 1 !== i >> 1 ? ids[j ^ 1] : a; // far end of the neighbour, or the node itself
      for (let q = 0; q < 3; q++) {
        out[o + 3 * k + q] = X[3 * a + q];
        out[o + 6 + 3 * k + q] = X[3 * c + q];
      }
    }
    for (let i = 0; i < 2 * n; i++) deg[ids[i]] = 0;
    return out;
  }
  const scratchFor = nn => ({ deg: new Uint8Array(nn), one: new Int32Array(nn), two: new Int32Array(nn) });
  /* One value per triangle: GLSL's `flat` takes it from the last corner, so give each triangle a last corner of its own.
     Reuses vertices where possible and copies the rest. */
  function ownCorners(idx, nv) {
    const nt = idx.length / 3,
      own = new Int32Array(nv + nt).fill(-1),
      src = new Uint32Array(nv + nt),
      out = new Uint32Array(idx.length);
    for (let i = 0; i < nv; i++) src[i] = i;
    let n = nv;
    for (let t = 0; t < nt; t++) {
      let a = idx[3 * t],
        b = idx[3 * t + 1],
        c = idx[3 * t + 2];
      if (own[c] >= 0) {
        if (own[a] < 0) [a, b, c] = [b, c, a];
        else if (own[b] < 0) [a, b, c] = [c, a, b];
        else {
          src[n] = c;
          c = n++;
        }
      }
      own[c] = t;
      out[3 * t] = a;
      out[3 * t + 1] = b;
      out[3 * t + 2] = c;
    }
    return { idx: out, src: src.slice(0, n), own: own.slice(0, n) };
  }
  // smooth normals for loose triangles (isosurfaces); null when the layer is flat, like a cutting plane
  function looseNormals(P) {
    const n = P.length / 3;
    if (!n) return null;
    let lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < P.length; i++) {
      const k = i % 3;
      if (P[i] < lo[k]) lo[k] = P[i];
      if (P[i] > hi[k]) hi[k] = P[i];
    }
    const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1,
      q = 262144 / size,
      N = new Float32Array(3 * n),
      first = new Int32Array(n);
    let s = 16;
    while (s < 2 * n) s *= 2;
    const slot = new Int32Array(s).fill(-1),
      key = new Int32Array(3 * n);
    for (let i = 0; i < n; i++) {
      const a = Math.round((P[3 * i] - lo[0]) * q),
        b = Math.round((P[3 * i + 1] - lo[1]) * q),
        c = Math.round((P[3 * i + 2] - lo[2]) * q);
      key[3 * i] = a;
      key[3 * i + 1] = b;
      key[3 * i + 2] = c;
      let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
      h = (h ^ (h >>> 15)) & (s - 1);
      for (;;) {
        const j = slot[h];
        if (j < 0) {
          slot[h] = i;
          first[i] = i;
          break;
        }
        if (key[3 * j] === a && key[3 * j + 1] === b && key[3 * j + 2] === c) {
          first[i] = j;
          break;
        }
        h = (h + 1) & (s - 1);
      }
    }
    // normals can point either way from cell to cell: line each one up with what is already there
    let ref = null,
      flat = true;
    for (let t = 0; t < n; t += 3) {
      const o = 3 * t,
        ux = P[o + 3] - P[o],
        uy = P[o + 4] - P[o + 1],
        uz = P[o + 5] - P[o + 2],
        vx = P[o + 6] - P[o],
        vy = P[o + 7] - P[o + 1],
        vz = P[o + 8] - P[o + 2];
      let x = uy * vz - uz * vy,
        y = uz * vx - ux * vz,
        w = ux * vy - uy * vx;
      const l = Math.hypot(x, y, w);
      if (!(l > 1e-14 * size * size)) continue;
      if (!ref) ref = [x / l, y / l, w / l];
      else if (flat && Math.abs((ref[0] * x + ref[1] * y + ref[2] * w) / l) < 0.9995) flat = false;
      let d = 0;
      for (let k = 0; k < 3; k++) {
        const j = 3 * first[t + k];
        d += N[j] * x + N[j + 1] * y + N[j + 2] * w;
      }
      if (d < 0) {
        x = -x;
        y = -y;
        w = -w;
      }
      for (let k = 0; k < 3; k++) {
        const j = 3 * first[t + k];
        N[j] += x;
        N[j + 1] += y;
        N[j + 2] += w;
      }
    }
    if (flat) return null;
    for (let i = 0; i < n; i++) {
      const j = 3 * first[i];
      if (first[i] === i) {
        const l = Math.hypot(N[j], N[j + 1], N[j + 2]) || 1;
        N[j] /= l;
        N[j + 1] /= l;
        N[j + 2] /= l;
      } else {
        N[3 * i] = N[j];
        N[3 * i + 1] = N[j + 1];
        N[3 * i + 2] = N[j + 2];
      }
    }
    return N;
  }

  /* ---------- finding what is under the pointer ----------
     Bounding-volume tree over triangles. idx null means corners 3t, 3t + 1, 3t + 2. */
  class Tree {
    constructor(X, idx) {
      const n = (idx ? idx.length : X.length / 3) / 3,
        C = new Float32Array(3 * n),
        at = idx ? c => 3 * idx[c] : c => 3 * c;
      this.X = X;
      this.at = at;
      this.n = n;
      for (let t = 0; t < n; t++) {
        const a = at(3 * t),
          b = at(3 * t + 1),
          c = at(3 * t + 2);
        for (let k = 0; k < 3; k++) C[3 * t + k] = (X[a + k] + X[b + k] + X[c + k]) / 3;
      }
      const ord = (this.ord = new Uint32Array(n)),
        box = (this.box = new Float32Array(6 * Math.max(1, 2 * n))),
        right = (this.right = new Int32Array(Math.max(1, 2 * n))),
        start = (this.start = new Int32Array(Math.max(1, 2 * n))),
        count = (this.count = new Int32Array(Math.max(1, 2 * n)));
      for (let t = 0; t < n; t++) ord[t] = t;
      let m = 0;
      const leaf = (i, a, b) => {
        let x0 = Infinity,
          y0 = Infinity,
          z0 = Infinity,
          x1 = -Infinity,
          y1 = -Infinity,
          z1 = -Infinity;
        for (let q = a; q < b; q++)
          for (let k = 0; k < 3; k++) {
            const v = at(3 * ord[q] + k),
              x = X[v],
              y = X[v + 1],
              z = X[v + 2];
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
            if (z < z0) z0 = z;
            if (z > z1) z1 = z;
          }
        box.set([x0, y0, z0, x1, y1, z1], 6 * i);
        start[i] = a;
        count[i] = b - a;
      };
      const build = (a, b, depth) => {
        const i = m++;
        if (b - a <= 6) {
          leaf(i, a, b);
          return i;
        }
        let best = -1,
          ax = 0,
          mid = 0;
        for (let k = 0; k < 3; k++) {
          let lo = Infinity,
            hi = -Infinity;
          for (let q = a; q < b; q++) {
            const v = C[3 * ord[q] + k];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
          if (hi - lo > best) {
            best = hi - lo;
            ax = k;
            mid = (lo + hi) / 2;
          }
        }
        if (!(best > 0)) {
          leaf(i, a, b);
          return i;
        }
        const part = v => {
          let p = a,
            q = b - 1;
          while (p <= q) {
            if (C[3 * ord[p] + ax] < v) p++;
            else {
              const s = ord[p];
              ord[p] = ord[q];
              ord[q--] = s;
            }
          }
          return p;
        };
        let s = part(mid);
        // stretched meshes leave one side nearly empty: fall back to halving by count
        if (s - a < 0.1 * (b - a) || b - s < 0.1 * (b - a) || depth > 40) {
          const v = Float32Array.from(ord.subarray(a, b), t => C[3 * t + ax]).sort();
          s = part(v[(b - a) >> 1]);
          if (s === a || s === b) {
            s = (a + b) >> 1;
          }
        }
        count[i] = 0;
        const l = build(a, s, depth + 1),
          r = build(s, b, depth + 1);
        right[i] = r;
        for (let k = 0; k < 3; k++) {
          box[6 * i + k] = Math.min(box[6 * l + k], box[6 * r + k]);
          box[6 * i + 3 + k] = Math.max(box[6 * l + 3 + k], box[6 * r + 3 + k]);
        }
        return i;
      };
      if (n) build(0, n, 0);
    }
    // nearest hit along a ray between t0 and t1 for which ok(triangle) holds
    ray(o, d, t0, t1, ok) {
      if (!this.n) return null;
      const { X, at, ord, box, right, start, count } = this,
        ix = 1 / d[0],
        iy = 1 / d[1],
        iz = 1 / d[2],
        S = [0];
      let hit = null;
      while (S.length) {
        const i = S.pop(),
          b = 6 * i;
        let lo = t0,
          hi = t1,
          a = (box[b] - o[0]) * ix,
          c = (box[b + 3] - o[0]) * ix;
        lo = Math.max(lo, Math.min(a, c));
        hi = Math.min(hi, Math.max(a, c));
        a = (box[b + 1] - o[1]) * iy;
        c = (box[b + 4] - o[1]) * iy;
        lo = Math.max(lo, Math.min(a, c));
        hi = Math.min(hi, Math.max(a, c));
        a = (box[b + 2] - o[2]) * iz;
        c = (box[b + 5] - o[2]) * iz;
        lo = Math.max(lo, Math.min(a, c));
        hi = Math.min(hi, Math.max(a, c));
        if (lo > hi * (1 + 1e-12) + 1e-300) continue;
        if (!count[i]) {
          S.push(i + 1, right[i]);
          continue;
        }
        for (let q = start[i]; q < start[i] + count[i]; q++) {
          const t = ord[q],
            A = at(3 * t),
            B = at(3 * t + 1),
            C = at(3 * t + 2),
            ex = X[B] - X[A],
            ey = X[B + 1] - X[A + 1],
            ez = X[B + 2] - X[A + 2],
            fx = X[C] - X[A],
            fy = X[C + 1] - X[A + 1],
            fz = X[C + 2] - X[A + 2],
            px = d[1] * fz - d[2] * fy,
            py = d[2] * fx - d[0] * fz,
            pz = d[0] * fy - d[1] * fx,
            det = ex * px + ey * py + ez * pz;
          if (det === 0) continue;
          const tx = o[0] - X[A],
            ty = o[1] - X[A + 1],
            tz = o[2] - X[A + 2],
            u = (tx * px + ty * py + tz * pz) / det;
          if (u < -1e-7 || u > 1 + 1e-7) continue;
          const qx = ty * ez - tz * ey,
            qy = tz * ex - tx * ez,
            qz = tx * ey - ty * ex,
            v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
          if (v < -1e-7 || u + v > 1 + 1e-7) continue;
          const s = (fx * qx + fy * qy + fz * qz) / det;
          if (s < t0 || s > t1 || (ok && !ok(t))) continue;
          t1 = s;
          hit = { t: s, tri: t, u, v };
        }
      }
      return hit;
    }
    // the triangle of a flat mesh that holds (x, y)
    find(x, y) {
      if (!this.n) return null;
      const { X, at, ord, box, right, start, count } = this,
        S = [0];
      let best = null,
        score = -1e-5;
      while (S.length) {
        const i = S.pop(),
          b = 6 * i;
        if (x < box[b] || x > box[b + 3] || y < box[b + 1] || y > box[b + 4]) continue;
        if (!count[i]) {
          S.push(i + 1, right[i]);
          continue;
        }
        for (let q = start[i]; q < start[i] + count[i]; q++) {
          const t = ord[q],
            A = at(3 * t),
            B = at(3 * t + 1),
            C = at(3 * t + 2),
            ex = X[B] - X[A],
            ey = X[B + 1] - X[A + 1],
            fx = X[C] - X[A],
            fy = X[C + 1] - X[A + 1],
            det = ex * fy - ey * fx,
            u = ((x - X[A]) * fy - (y - X[A + 1]) * fx) / det,
            v = (ex * (y - X[A + 1]) - ey * (x - X[A])) / det,
            m = Math.min(u, v, 1 - u - v);
          if (m > score) {
            score = m;
            best = { tri: t, u, v };
          }
        }
      }
      return best;
    }
  }

  /* ---------- shaders ---------- */
  const VIEW = `#version 300 es
precision highp float;
uniform vec3 uT, uMs, uMo, uE;
uniform mat3 uR;
uniform mat4 uP;
uniform float uOrtho, uPull;
vec3 world(vec3 p) { return p * uMs + uMo; }
vec3 viewOf(vec3 p) { return uR * (p * uMs + (uMo - uT)); }
// step toward the eye without moving on screen, so lines stay in front of the surface they lie on
vec3 pull(vec3 q) { return uOrtho > .5 ? q + vec3(0., 0., uPull * uE.z) : q + (uE - q) * uPull; }
`;
  const PAINT = `#version 300 es
precision highp float;
uniform sampler2D uMap;
uniform vec4 uRange;            // low end, 1 / span, value base, 1 for a log scale
uniform vec2 uPost;             // recentres a diverging map on zero
uniform float uBands, uOrtho, uLight, uAlpha;
uniform vec3 uE;
uniform vec4 uClip, uSolid;
uniform int uMode;              // 0 own colour, 1 by value, 2 one colour
out vec4 o;
float part(float v) {
  if (uRange.w > .5) { float a = v + uRange.z; return a <= 0. ? 0. : (log(a) - uRange.x) * uRange.y; }
  return (v - uRange.x) * uRange.y;
}
vec3 look(float q) { return textureLod(uMap, vec2((clamp(uPost.x * q + uPost.y, 0., 1.) * 255. + .5) / 256., .5), 0.).rgb; }
// bands are cut per pixel, and the edge between two of them is blended over one pixel
vec3 paint(float v) {
  float f = part(v), w = max(fwidth(f) * uBands, 1e-5), q = clamp(f, 0., 1.);
  if (uBands < .5) return look(q);
  float b = q * uBands, e = floor(b + .5), n = uBands - 1.;
  return mix(look((clamp(e - 1., 0., n) + .5) / uBands), look((clamp(e, 0., n) + .5) / uBands), clamp((b - e) / w + .5, 0., 1.));
}
// soft light from the eye, the same on both sides
float headlight(vec3 n, vec3 q) {
  vec3 e = uOrtho > .5 ? vec3(0., 0., 1.) : normalize(uE - q);
  float d = abs(dot(normalize(n), e));
  return 1. - .5 * uLight * (1. - d);
}
`;
  const SURF_V = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
layout(location = 2) in float aVal;
layout(location = 3) in vec4 aTint;
FLAT out float vVal;
out vec3 vN, vQ, vW;
out vec4 vTint;
void main() {
  vQ = viewOf(aPos); vW = world(aPos); vN = uR * (aNrm * uMs); vVal = aVal; vTint = aTint;
  gl_Position = uP * vec4(uPull > 0. ? pull(vQ) : vQ, 1.);
}`;
  const SURF_F = `
FLAT in float vVal;
in vec3 vN, vQ, vW;
in vec4 vTint;
void main() {
  vec3 g = cross(dFdx(vQ), dFdy(vQ));
  vec4 c = uMode == 1 ? vec4(paint(vVal), 1.) : uMode == 2 ? uSolid : vTint;
  if (dot(vW, uClip.xyz) < uClip.w) discard;
  if (uLight > 0.) c.rgb *= headlight(dot(vN, vN) < 1e-4 ? g : vN, vQ);
  o = vec4(c.rgb, c.a * uAlpha);
}`;
  // where cells are smaller than a few pixels the lines fade in step with their number, so dense regions read as an even tone instead of a solid blot
  const WIRE_V = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aSize;
uniform float uWpp;
out float vA;
out vec3 vW;
void main() {
  vec3 q = viewOf(aPos); vW = world(aPos);
  gl_Position = uP * vec4(pull(q), 1.);
  float px = aSize / (uWpp * (uOrtho > .5 ? 1. : max(uE.z - q.z, 1e-20) / uE.z));
  vA = clamp(px / 4.5, .035, 1.);
}`;
  const WIRE_F = `
in float vA;
in vec3 vW;
void main() {
  if (dot(vW, uClip.xyz) < uClip.w) discard;
  o = vec4(uSolid.rgb, uSolid.a * vA * uAlpha);
}`;
  /* A line as a screen-space ribbon, one instance per segment. Each segment knows the points before and after it, so neighbours meet along a shared
     mitre and never overlap; loose ends and sharp turns get round caps. */
  const RIB_V = `
layout(location = 0) in vec2 aQ;
layout(location = 1) in vec3 aA;
layout(location = 2) in vec3 aB;
layout(location = 3) in vec3 aM;
layout(location = 4) in vec3 aN;
layout(location = 5) in vec2 aV;
layout(location = 6) in vec4 aC;
uniform vec2 uVp;
uniform float uW;
out vec2 vS, vV, vJ;
out float vL;
out vec4 vC;
out vec3 vW;
vec4 place(vec3 p) { return uP * vec4(pull(viewOf(p)), 1.); }
vec2 screen(vec4 c) { return c.xy / c.w * .5 * uVp; }
// direction of the joint between this segment and its neighbour, or no joint
bool joint(vec3 far, vec3 near, vec2 at, vec2 d, float way, out vec3 e) {
  e = vec3(d, 1.);
  if (far == near) return false;
  vec4 c = place(far);
  if (c.w <= 0. || c.z + c.w <= 0.) return false;
  vec2 k = (screen(c) - at) * way;
  float l = length(k);
  if (l < 1e-3) return true;
  k /= l;
  float cs = dot(k, d);
  if (cs < -.05) return false;
  e = vec3(normalize(k + d), sqrt(.5 + .5 * cs));
  return true;
}
void main() {
  vec4 a = place(aA), b = place(aB);
  float na = a.z + a.w, nb = b.z + b.w, z = 1e-6 * max(abs(a.w), abs(b.w));
  vec2 v = aV;
  if (na < z && nb < z) { gl_Position = vec4(2., 2., 2., 1.); return; }
  bool cutA = na < z, cutB = nb < z;
  if (cutA) { float t = (z - na) / (nb - na); a = mix(a, b, t); v.x = mix(v.x, v.y, t); }
  else if (cutB) { float t = (z - nb) / (na - nb); b = mix(b, a, t); v.y = mix(v.y, v.x, t); }
  vec2 p = screen(a), q = screen(b), d = q - p;
  float L = length(d), r = .5 * uW + 1.;
  d = L > 1e-5 ? d / L : vec2(1., 0.);
  vec3 ea, eb;
  bool ja = !cutA && joint(aM, aA, p, d, -1., ea), jb = !cutB && joint(aN, aB, q, d, 1., eb), first = aQ.x < .5;
  vec2 n = vec2(-d.y, d.x), at = first ? p : q, off;
  vec3 e = first ? ea : eb;
  if (first ? ja : jb) off = vec2(-e.y, e.x) * (aQ.y * r / e.z);
  else off = d * (first ? -r : r) + n * aQ.y * r;
  vS = vec2(dot(at - p + off, d), dot(off, n));
  vL = L; vV = v; vC = aC; vJ = vec2(ja, jb); vW = world(first ? aA : aB);
  vec4 c = first ? a : b;
  gl_Position = vec4((at + off) / (.5 * uVp), c.z / c.w, 1.);
}`;
  const RIB_F = `
in vec2 vS, vV, vJ;
in float vL;
in vec4 vC;
in vec3 vW;
uniform float uW, uTube, uDash;
void main() {
  float x = clamp(vS.x, vJ.x > .5 ? -1e6 : 0., vJ.y > .5 ? 1e6 : vL), d = length(vec2(vS.x - x, vS.y));
  float a = clamp(.5 * uW + .5 - d, 0., 1.), t = vL > 0. ? clamp(vS.x / vL, 0., 1.) : 0.;
  vec4 c = uMode == 1 ? vec4(paint(mix(vV.x, vV.y, t)), 1.) : uMode == 2 ? uSolid : vC;
  if (a <= 0. || dot(vW, uClip.xyz) < uClip.w || (uDash > 0. && mod(vS.x, uDash) > .55 * uDash)) discard;
  float e = d / (.5 * uW);
  o = vec4(c.rgb * (1. - uTube * e * e), c.a * a * uAlpha);
}`;
  const ARROW_V = `
layout(location = 0) in vec3 aG;
layout(location = 1) in vec3 aGn;
layout(location = 2) in vec3 aP;
layout(location = 3) in vec3 aD;
layout(location = 4) in float aVal;
uniform float uLen, uWpp, uThin;
out float vVal;
out vec3 vN, vQ;
void main() {
  float L = length(aD);
  vec3 e = aD / max(L, 1e-30), h = abs(e.z) < .9 ? vec3(0., 0., 1.) : vec3(1., 0., 0.), f = normalize(cross(h, e)), g = cross(e, f);
  vec3 q0 = viewOf(aP);
  float wpp = uWpp * (uOrtho > .5 ? 1. : max(uE.z - q0.z, 1e-20) / uE.z), l = uLen * L, k = l * clamp(uThin * wpp / (.045 * l), 1., 3.);
  vec3 p = aP + e * aG.x * l + (f * aG.y + g * aG.z) * k;
  vQ = viewOf(p); vVal = aVal; vN = uR * ((e * aGn.x + f * aGn.y + g * aGn.z) * uMs);
  gl_Position = uP * vec4(vQ, 1.);
}`;
  const ARROW_F = `
in float vVal;
in vec3 vN, vQ;
void main() {
  vec4 c = uMode == 1 ? vec4(paint(vVal), 1.) : uSolid;
  if (uLight > 0.) c.rgb *= headlight(vN, vQ);
  o = vec4(c.rgb, c.a * uAlpha);
}`;
  const DOT_V = `
layout(location = 0) in vec3 aPos;
layout(location = 2) in float aVal;
uniform float uSize;
out float vVal;
void main() { vVal = aVal; gl_Position = uP * vec4(pull(viewOf(aPos)), 1.); gl_PointSize = uSize + 2.; }`;
  const DOT_F = `
in float vVal;
uniform float uSize, uRim;
uniform vec4 uRimColor;
void main() {
  vec4 c = uMode == 1 ? vec4(paint(vVal), 1.) : uSolid;
  float d = length(gl_PointCoord - .5) * (uSize + 2.), a = clamp(.5 * uSize + .5 - d, 0., 1.);
  if (a <= 0.) discard;
  c = mix(uRimColor, c, clamp(.5 * uSize - uRim + .5 - d, 0., 1.));
  o = vec4(c.rgb, c.a * a * uAlpha);
}`;
  const FILL_V = `
layout(location = 0) in vec3 aPos;
void main() { gl_Position = uP * vec4(viewOf(aPos), 1.); }`;
  const FILL_F = `
void main() { o = uSolid; }`;

  function program(gl, vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw Error('Viewer shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw Error('Viewer program: ' + gl.getProgramInfoLog(p));
    const u = {},
      n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }
  // arrow shapes, pointing along x with length 1: flat for 2D, round for 3D
  function arrowShapes() {
    const flat = [],
      round = [],
      tri = (out, pts, nrm) => pts.forEach((p, i) => out.push(...p, ...(nrm ? nrm[i] : [0, 0, 1]))),
      s = 0.045,
      h = 0.62,
      w = 0.17;
    tri(flat, [
      [0, -s, 0],
      [h, -s, 0],
      [h, s, 0],
    ]);
    tri(flat, [
      [0, -s, 0],
      [h, s, 0],
      [0, s, 0],
    ]);
    tri(flat, [
      [h, -w, 0],
      [1, 0, 0],
      [h, w, 0],
    ]);
    const n = 10,
      c = a => [Math.cos(a), Math.sin(a)];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n,
        b = (2 * Math.PI * (i + 1)) / n,
        [ya, za] = c(a),
        [yb, zb] = c(b),
        [ym, zm] = c((a + b) / 2),
        t = w / (1 - h),
        R = (y, z) => {
          const l = Math.hypot(1, t);
          return [t / l, y / l, z / l];
        };
      const sh = 0.04,
        A = [0, sh * ya, sh * za],
        B = [0, sh * yb, sh * zb],
        A2 = [h, sh * ya, sh * za],
        B2 = [h, sh * yb, sh * zb];
      tri(
        round,
        [A, A2, B2],
        [
          [0, ya, za],
          [0, ya, za],
          [0, yb, zb],
        ],
      );
      tri(
        round,
        [A, B2, B],
        [
          [0, ya, za],
          [0, yb, zb],
          [0, yb, zb],
        ],
      );
      tri(
        round,
        [
          [h, w * ya, w * za],
          [1, 0, 0],
          [h, w * yb, w * zb],
        ],
        [R(ya, za), R(ym, zm), R(yb, zb)],
      );
      tri(
        round,
        [
          [h, w * ya, w * za],
          [h, w * yb, w * zb],
          [h, 0, 0],
        ],
        [
          [-1, 0, 0],
          [-1, 0, 0],
          [-1, 0, 0],
        ],
      );
    }
    return { flat: Float32Array.from(flat), round: Float32Array.from(round) };
  }
  const nice = v => {
    const p = 10 ** Math.floor(Math.log10(v)),
      m = v / p;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  };
  const finite = (v, d) => (Number.isFinite(v) ? v : d);

  /* ---------- the viewer ---------- */
  class Viewer {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.opts = opts;
      this.cam = { x: 0, y: 0, z: 0, h: 2, yaw: 0, pitch: 0 };
      this.s = {
        mesh: false,
        outline: true,
        faces: true,
        zones: {},
        opacity: 1,
        light: true,
        ortho: false,
        stretch: 1, // 2D only: heights are drawn this many times larger, for long thin pipes and layers
        grid: false,
        triad: true,
        repeat: null,
        clip: null,
      };
      this.fo = { map: 'current', range: null, bands: 0, smooth: true, log: false };
      this.mouse = null; // null: the map every viewer shares, Viewer.mouse
      this.layers = new Map();
      this.geo = null;
      this.field = null;
      this.hot = null;
      this.dyn = {};
      this.theme({}, true);
      const gl = (this.gl = canvas.getContext('webgl2', {
        antialias: true,
        alpha: false,
        depth: true,
        stencil: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      }));
      this.ok = !!gl;
      this._listen();
      if (!gl) {
        this._message();
        if (opts.onError) opts.onError(this.text);
        return;
      }
      this._start();
    }
    /* ---------- set-up, loss and recovery of the drawing context ---------- */
    _start() {
      const gl = this.gl,
        smooth = s => s.replace(/FLAT/g, ''),
        flat = s => s.replace(/FLAT/g, 'flat');
      this.P = {
        surf: program(gl, VIEW + smooth(SURF_V), PAINT + smooth(SURF_F)),
        cell: program(gl, VIEW + flat(SURF_V), PAINT + flat(SURF_F)),
        wire: program(gl, VIEW + WIRE_V, PAINT + WIRE_F),
        rib: program(gl, VIEW + RIB_V, PAINT + RIB_F),
        arrow: program(gl, VIEW + ARROW_V, PAINT + ARROW_F),
        dot: program(gl, VIEW + DOT_V, PAINT + DOT_F),
        fill: program(gl, VIEW + FILL_V, PAINT + FILL_F),
      };
      this.tex = {};
      const A = arrowShapes();
      this.shape = {
        quad: this._buffer(Float32Array.from([0, -1, 0, 1, 1, -1, 1, 1])),
        flat: this._buffer(A.flat),
        round: this._buffer(A.round),
        nFlat: A.flat.length / 6,
        nRound: A.round.length / 6,
      };
      this.dyn = { rib: this._buffer(null), dot: this._buffer(null), fill: this._buffer(null), idx: gl.createBuffer() };
      this.g = null;
      this.fresh = false;
      for (const L of this.layers.values()) L.gpu = null;
    }
    _buffer(data, target = this.gl.ARRAY_BUFFER, use = this.gl.STATIC_DRAW) {
      const b = this.gl.createBuffer();
      this.gl.bindVertexArray(null);
      this.gl.bindBuffer(target, b);
      if (data) this.gl.bufferData(target, data, use);
      return b;
    }
    _vao(attrs, index) {
      const gl = this.gl,
        v = gl.createVertexArray();
      gl.bindVertexArray(v);
      for (const [loc, buf, size, type, norm, stride, off, div] of attrs) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, type || gl.FLOAT, !!norm, stride || 0, off || 0);
        if (div) gl.vertexAttribDivisor(loc, div);
      }
      if (index) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bindVertexArray(null);
      return v;
    }
    _free(o) {
      if (!o) return;
      const gl = this.gl;
      for (const k in o) {
        const v = o[k];
        if (v instanceof WebGLBuffer) gl.deleteBuffer(v);
        else if (v instanceof WebGLVertexArrayObject) gl.deleteVertexArray(v);
      }
    }
    _message() {
      this.text =
        'This browser cannot draw graphics here because WebGL 2 is off or missing. Turn on hardware acceleration, or open Rillwork in a current version of Chrome, Edge, Firefox or Safari.';
      const c = this.canvas,
        x = c.getContext('2d');
      if (!x) return;
      const r = Math.min(2, G.devicePixelRatio || 1),
        w = c.clientWidth || 300,
        h = c.clientHeight || 150;
      c.width = w * r;
      c.height = h * r;
      x.scale(r, r);
      x.fillStyle = css(this.th.bg.map(v => Math.round(v * 255)));
      x.fillRect(0, 0, w, h);
      x.fillStyle = css(this.th.ink.map(v => Math.round(v * 255)));
      x.font = '500 15px Barlow, system-ui, sans-serif';
      x.textAlign = 'center';
      const lines = [''];
      for (const word of this.text.split(' ')) {
        const t = (lines[lines.length - 1] + ' ' + word).trim();
        if (x.measureText(t).width > Math.min(420, w - 40)) lines.push(word);
        else lines[lines.length - 1] = t;
      }
      lines.forEach((t, i) => x.fillText(t, w / 2, h / 2 + (i - (lines.length - 1) / 2) * 22));
    }

    /* ---------- data ---------- */
    setGeo(geo, { keepView = false } = {}) {
      const old = this.geo;
      this.geo = geo || null;
      if (this.gl) {
        this._free(this.g);
        this.g = null;
      }
      this.tree = null;
      this.prep = null;
      this.sorted = null;
      if (!geo) {
        // nothing but layers left: a flat sheet, which is what the sketcher needs
        this.field = null;
        if (this.three) {
          this.three = false;
          this.cam.yaw = this.cam.pitch = 0;
          this.fit(null, { quick: true });
        }
        this.render();
        return;
      }
      if (this.field && (!this.field.node || this.field.node.length !== geo.nn)) this.field = null;
      if (this.hot && !geo.zones.some(z => z.name === this.hot)) this.hot = null;
      for (const k in this.s.zones) if (!geo.zones.some(z => z.name === k)) delete this.s.zones[k];
      this.three = geo.dim === 3;
      const same = old && old.dim === geo.dim && keepView;
      if (!same) {
        this.cam.yaw = this.three ? 0.62 : 0;
        this.cam.pitch = this.three ? 0.44 : 0;
        this.fit(null, { quick: true });
      }
      this._soon();
      this.render();
    }
    // build the picking tree when the page is idle, so the first hover is quick too
    _soon() {
      const later = G.requestIdleCallback || (f => setTimeout(f, 60)),
        geo = this.geo;
      later(() => this.geo === geo && this._tree());
    }
    setField(field, o) {
      if (o) {
        this.fo = { ...this.fo, range: null, ...o };
        if (!MAPS[this.fo.map]) this.fo.map = 'current';
      }
      if (field && this.geo && field.node && field.node.length !== this.geo.nn) field = null; // belongs to an earlier mesh
      this.field = field || null;
      this.fresh = false;
      this.render();
    }
    get range() {
      return this._range(this.fo.range, this.field);
    }
    _range(r, f) {
      let lo = r ? +r[0] : f ? f.min : 0,
        hi = r ? +r[1] : f ? f.max : 1;
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        lo = 0;
        hi = 1;
      }
      if (lo > hi) [lo, hi] = [hi, lo];
      if (this.fo.log) {
        if (!(hi > 0)) return [1e-6, 1];
        if (!(lo > 0)) lo = hi * 1e-4;
      }
      if (hi - lo <= Math.abs(hi) * 1e-9 + 1e-300) {
        if (!hi) return [0, 1]; // nothing anywhere
        const d = Math.abs(hi) * 1e-3;
        return [lo - (this.fo.log ? 0 : d), hi + d];
      }
      return [lo, hi];
    }
    set(o = {}) {
      const s = this.s;
      for (const k in o) {
        if (k === 'zones') s.zones = { ...s.zones, ...(o.zones || {}) };
        else if (k in s && o[k] !== undefined) s[k] = o[k];
      }
      this.sorted = null;
      this.render();
    }
    recommendedZones() {
      const out = {};
      if (!this.geo) return out;
      const walls = this.geo.zones.filter(z => z.type === 'wall');
      for (const z of this.geo.zones) out[z.name] = !this.three || z.type === 'wall' || !walls.length;
      return out;
    }
    highlight(zone) {
      this.hot = zone || null;
      this.render();
    }
    setLayer(id, def) {
      const old = this.layers.get(id);
      if (old && this.gl) this._free(old.gpu);
      if (def) this.layers.set(id, { ...def, gpu: null, tree: null });
      else this.layers.delete(id);
      this.render();
    }
    theme(t = {}, quiet) {
      const o = this.th || {};
      this.th = {
        bg: parseColor(t.bg, o.bg || [1, 1, 1, 1]),
        ink: parseColor(t.ink, o.ink || [0.063, 0.129, 0.122, 1]),
        grid: parseColor(t.grid, o.grid || [0.835, 0.863, 0.855, 1]),
        accent: parseColor(t.accent, o.accent || [0.91, 0.267, 0.227, 1]),
        river: parseColor(t.river, o.river || [0.055, 0.353, 0.369, 1]),
      };
      if (quiet) return;
      if (this.g) this.g.tinted = false;
      if (this.gl) this.render();
      else this._message();
    }
    // plain colours for boundaries when no result is shown
    _zoneColor(type) {
      const { bg, ink, accent, river } = this.th;
      if (/inlet/.test(type)) return mix(bg, river, 0.8);
      if (/outlet|outflow/.test(type)) return mix(bg, accent, 0.78);
      if (/far/.test(type)) return mix(mix(bg, river, 0.55), accent, 0.2);
      if (/sym|axis|periodic/.test(type)) return mix(bg, ink, 0.32);
      return mix(bg, ink, 0.82);
    }
    colorAt(map, t) {
      const id = MAPS[map] ? map : 'current';
      if (id === 'diverging' && this.fo.map === 'diverging') {
        const [a, b] = this._centre('diverging', this.range);
        t = a * t + b;
      }
      return css(sample(this._map(id), t));
    }
    // the diverging map comes in two versions, for light and dark pages
    _map(id) {
      const b = this.th && this.th.bg;
      return id === 'diverging' && b && 0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2] < 0.35 ? 'divergingNight' : id;
    }
    colorOf(v) {
      const [lo, hi] = this.range;
      let q = this.fo.log ? (v > 0 ? Math.log(v / lo) / Math.log(hi / lo) : 0) : (v - lo) / (hi - lo);
      q = Math.min(1, Math.max(0, q));
      const n = this.fo.bands | 0;
      if (n > 0) q = (Math.min(n - 1, Math.floor(q * n)) + 0.5) / n;
      return this.colorAt(this.fo.map, q);
    }
    gradient(map = this.fo.map, bands = this.fo.bands, direction = 'to top') {
      const out = [],
        n = bands > 0 ? bands : 32;
      for (let i = 0; i < n; i++)
        out.push(
          bands > 0
            ? `${this.colorAt(map, (i + 0.5) / n)} ${((100 * i) / n).toFixed(3)}% ${((100 * (i + 1)) / n).toFixed(3)}%`
            : `${this.colorAt(map, i / (n - 1))} ${((100 * i) / (n - 1)).toFixed(3)}%`,
        );
      return `linear-gradient(${direction}, ${out.join(', ')})`;
    }
    // scale and offset that put zero in the middle of a diverging map
    _centre(map, [lo, hi]) {
      if (map !== 'diverging' || this.fo.log || !(lo < 0 && hi > 0)) return [1, 0];
      const m = Math.max(-lo, hi);
      return [(0.5 * (hi - lo)) / m, 0.5 + (0.5 * lo) / m];
    }

    /* ---------- camera ---------- */
    get camera() {
      return { ...this.cam };
    }
    set camera(c) {
      this._stop();
      for (const k in this.cam) if (c && Number.isFinite(c[k])) this.cam[k] = c[k];
      this._moved();
    }
    get pixel() {
      return this.cam.h / (this.canvas.clientHeight || 1);
    }
    _moved() {
      const c = this.cam,
        R = this.radius || 1;
      c.h = Math.min(60 * R, Math.max(1e-7 * R, c.h));
      c.pitch = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, c.pitch));
      this.render();
      if (this.opts.onView) this.opts.onView(this.camera);
    }
    // rows: right, up, toward the eye
    get _tall() {
      return this.three ? 1 : +this.s.stretch || 1;
    }
    _axes() {
      const { yaw, pitch } = this.cam,
        sy = Math.sin(yaw),
        cy = Math.cos(yaw),
        sp = Math.sin(pitch),
        cp = Math.cos(pitch);
      return [
        [cy, 0, -sy],
        [-sp * sy, cp, -sp * cy],
        [sy * cp, sp, cy * cp],
      ];
    }
    _bounds(target) {
      let lo = [Infinity, Infinity, Infinity],
        hi = [-Infinity, -Infinity, -Infinity];
      const add = p => {
          for (let k = 0; k < 3; k++) {
            const v = p[k] || 0;
            if (v < lo[k]) lo[k] = v;
            if (v > hi[k]) hi[k] = v;
          }
        },
        geo = this.geo;
      if (target && target.lo) return { lo: [...target.lo, 0].slice(0, 3), hi: [...target.hi, 0].slice(0, 3) };
      const z = typeof target === 'string' && geo && geo.zones.find(z => z.name === target);
      if (z) {
        const ids = z.tri && z.tri.length ? z.tri : z.edge || [];
        for (const i of ids) add([geo.pos[3 * i], geo.pos[3 * i + 1], geo.pos[3 * i + 2]]);
      } else if (geo && geo.bounds) {
        add(geo.bounds.lo);
        add(geo.bounds.hi);
      }
      if (!z)
        for (const L of this.layers.values()) if (L.type === 'sketch') for (const l of L.loops || []) for (const p of l.pts) add([p[0], p[1], 0]);
      if (!(lo[0] <= hi[0])) return { lo: [-1, -1, 0], hi: [1, 1, 0] };
      if (!z) {
        const a = lo.slice(),
          b = hi.slice();
        for (const c of this._copies()) for (const p of [a, b]) add([p[0] * c.s[0] + c.o[0], p[1] * c.s[1] + c.o[1], p[2] * c.s[2] + c.o[2]]);
      }
      return { lo, hi };
    }
    fit(target, { quick = false } = {}) {
      this._go(this._frame(target), quick ? 0 : 260);
    }
    // the camera that shows a zone, a box or everything visible from the present direction
    _frame(target) {
      const all = this._bounds(),
        b = target ? this._bounds(target) : all,
        el = this.canvas,
        aside = Math.min(this.margin || 0, 0.3 * (el.clientWidth || 0)), // buttons lie over this much of the right side
        asp = ((el.clientWidth || 1.6) - aside) / (el.clientHeight || 1),
        c = b.hi.map((v, k) => (v + b.lo[k]) / 2);
      this.radius = Math.hypot(...all.hi.map((v, k) => v - all.lo[k])) / 2 || 1;
      const to = { ...this.cam, x: c[0], y: c[1], z: c[2] };
      if (this.three) {
        // smallest view from this direction that holds every point of what is shown
        const A = this._axes(),
          P = this._sample(target, b).map(p => A.map(a => a[0] * (p[0] - c[0]) + a[1] * (p[1] - c[1]) + a[2] * (p[2] - c[2]))),
          span = f => {
            let lo = Infinity,
              hi = -Infinity;
            for (const p of P) {
              const v = f(p);
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            return [lo, hi];
          },
          mid = f => {
            const [lo, hi] = span(f);
            return (lo + hi) / 2;
          },
          m = [mid(p => p[0]), mid(p => p[1]), mid(p => p[2])],
          room = 1.1;
        let D = 1;
        if (this.s.ortho) {
          const [x0, x1] = span(p => p[0]),
            [y0, y1] = span(p => p[1]);
          to.h = Math.max(y1 - y0, (x1 - x0) / asp) * room;
        } else {
          for (let i = 0; i < 4; i++) {
            D = span(p => p[2] - m[2] + (Math.max(Math.abs(p[0] - m[0]) / asp, Math.abs(p[1] - m[1])) / TAN) * room)[1];
            m[0] += mid(p => (p[0] - m[0]) / Math.max(D - p[2] + m[2], 1e-6 * D)) * D;
            m[1] += mid(p => (p[1] - m[1]) / Math.max(D - p[2] + m[2], 1e-6 * D)) * D;
          }
          to.h = 2 * D * TAN;
        }
        ['x', 'y', 'z'].forEach((a, k) => (to[a] = c[k] + m[0] * A[0][k] + m[1] * A[1][k] + m[2] * A[2][k]));
      } else {
        const d = b.hi.map((v, k) => v - b.lo[k]);
        to.h = Math.max(d[1] * this._tall, d[0] / asp) * 1.1;
      }
      if (!(to.h > 0)) to.h = this.radius || 1;
      const by = ((aside / 2) * to.h) / (el.clientHeight || 1),
        r = this.three ? this._axes()[0] : [1, 0, 0];
      ['x', 'y', 'z'].forEach((a, k) => (to[a] += by * r[k]));
      return to;
    }
    // a picture that gets narrower or lower still holds what was in sight before; a larger one goes back to it
    _keepSight() {
      const c = this.canvas,
        W = c.clientWidth,
        H = c.clientHeight,
        s = this.sight;
      if (!W || !H) return;
      if (s && (s.W !== W || s.H !== H)) {
        if (this.cam.h !== s.at) ((s.w = (this.cam.h * s.W) / s.H), (s.h = this.cam.h)); // moved by hand since
        s.at = this.cam.h = Math.max(s.h, (s.w * H) / W);
        ((s.W = W), (s.H = H));
      } else if (!s) this.sight = { W, H, h: this.cam.h, w: (this.cam.h * W) / H, at: this.cam.h };
    }
    // points that stand for a zone, or for everything that is switched on
    _sample(target, b) {
      const geo = this.geo,
        out = [],
        named = typeof target === 'string',
        Z = geo && !(target && target.lo) ? geo.zones.filter(z => z.tri && z.tri.length && (named ? z.name === target : this._show(z.name) > 0)) : [];
      for (const z of Z) {
        const step = Math.max(1, Math.floor(z.tri.length / 1500));
        for (let i = 0; i < z.tri.length; i += step) {
          const n = 3 * z.tri[i],
            p = [geo.pos[n], geo.pos[n + 1], geo.pos[n + 2]];
          for (const c of this._copies()) out.push(p.map((v, k) => v * c.s[k] + c.o[k]));
        }
      }
      if (!out.length) for (let i = 0; i < 8; i++) out.push([0, 1, 2].map(k => ((i >> k) & 1 ? b.hi[k] : b.lo[k])));
      return out;
    }
    view(name) {
      const q = Math.PI / 2,
        A = { front: [0, 0], back: [2 * q, 0], right: [q, 0], left: [-q, 0], top: [0, q], bottom: [0, -q], iso: [0.62, 0.44] }[name];
      if (!A) return;
      if (!this.three) return this.fit();
      // frame the model from the new side, then turn there in one move
      const now = this.cam;
      this.cam = { ...now, yaw: A[0], pitch: A[1] };
      const to = this._frame();
      this.cam = now;
      this._go(to, 320);
    }
    _stop() {
      if (this.anim) cancelAnimationFrame(this.anim);
      this.anim = 0;
    }
    _go(to, ms) {
      this._stop();
      const still = G.matchMedia && G.matchMedia('(prefers-reduced-motion: reduce)').matches,
        from = { ...this.cam };
      if (!ms || still || !this.ok || !this.canvas.clientWidth) {
        Object.assign(this.cam, to);
        this._moved();
        return;
      }
      const turn = ((((to.yaw - from.yaw) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI,
        t0 = performance.now(),
        k = Math.log(to.h / from.h);
      const tick = now => {
        const t = Math.min(1, Math.max(0, (now - t0) / ms)),
          e = t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2,
          // when zooming, move in step with the scale so the path looks straight
          m = Math.abs(k) > 1e-6 ? (Math.exp(k * e) - 1) / (Math.exp(k) - 1) : e;
        this.cam.h = from.h * Math.exp(k * e);
        for (const a of ['x', 'y', 'z']) this.cam[a] = from[a] + (to[a] - from[a]) * m;
        this.cam.yaw = from.yaw + turn * e;
        this.cam.pitch = from.pitch + (to.pitch - from.pitch) * e;
        this.anim = t < 1 ? requestAnimationFrame(tick) : 0;
        if (t >= 1) this.cam.yaw = Math.atan2(Math.sin(this.cam.yaw), Math.cos(this.cam.yaw));
        this._moved();
      };
      this.anim = requestAnimationFrame(tick);
    }
    _local(clientX, clientY) {
      const r = this.canvas.getBoundingClientRect();
      return [clientX - r.left, clientY - r.top, r.width || 1, r.height || 1];
    }
    // ray through a point of the canvas, in world coordinates
    _ray(x, y) {
      const W = this.canvas.clientWidth || 1,
        H = this.canvas.clientHeight || 1,
        c = this.cam,
        [r, u, d] = this._axes(),
        a = ((x - W / 2) / H) * c.h,
        b = (((H / 2 - y) / H) * c.h) / this._tall,
        T = [c.x, c.y, c.z],
        on = T.map((v, k) => v + a * r[k] + b * u[k]), // point on the plane through the target
        D = c.h / 2 / TAN;
      if (!this.three || this.s.ortho) return { on, o: on.map((v, k) => v + d[k] * 4 * (this.radius + D)), d: d.map(v => -v) };
      const eye = T.map((v, k) => v + d[k] * D),
        q = on.map((v, k) => v - eye[k]),
        l = Math.hypot(...q);
      return { on, o: eye, d: q.map(v => v / l) };
    }
    unproject(clientX, clientY) {
      const [x, y] = this._local(clientX, clientY),
        R = this._ray(x, y);
      if (!this.three) return [R.on[0], R.on[1], 0];
      if (Math.abs(R.d[2]) < 1e-9) return R.on;
      const t = -R.o[2] / R.d[2];
      return [R.o[0] + t * R.d[0], R.o[1] + t * R.d[1], 0];
    }
    project(p) {
      const W = this.canvas.clientWidth || 1,
        H = this.canvas.clientHeight || 1,
        c = this.cam,
        q = [p[0] - c.x, p[1] - c.y, (p[2] || 0) - c.z],
        [x, y, z] = this._axes().map(a => a[0] * q[0] + a[1] * q[1] + a[2] * q[2]),
        D = c.h / 2 / TAN,
        k = !this.three || this.s.ortho ? 1 : D / Math.max(D - z, 1e-9 * D),
        sx = W / 2 + ((x * k) / c.h) * H,
        sy = H / 2 - ((y * k * this._tall) / c.h) * H;
      return { x: sx, y: sy, visible: (!this.three || this.s.ortho || z < D) && sx >= 0 && sx <= W && sy >= 0 && sy <= H };
    }
    anchor(name) {
      const geo = this.geo,
        z = geo && geo.zones.find(z => z.name === name);
      if (!z) return null;
      const X = geo.pos,
        k = z.tri && z.tri.length ? 3 : 2,
        ids = k === 3 ? z.tri : z.edge,
        n = ids.length / k,
        c = [0, 0, 0],
        mid = i => [0, 1, 2].map(a => (X[3 * ids[k * i] + a] + X[3 * ids[k * i + 1] + a] + (k === 3 ? X[3 * ids[k * i + 2] + a] : 0)) / k);
      if (!n) return null;
      let w = 0;
      for (let i = 0; i < n; i++) {
        const m = mid(i),
          a = 3 * ids[k * i],
          b = 3 * ids[k * i + 1],
          l = Math.hypot(X[b] - X[a], X[b + 1] - X[a + 1], X[b + 2] - X[a + 2]);
        for (let q = 0; q < 3; q++) c[q] += l * m[q];
        w += l;
      }
      let best = null,
        bd = Infinity;
      for (let i = 0; i < n; i++) {
        const m = mid(i),
          d = (m[0] - c[0] / w) ** 2 + (m[1] - c[1] / w) ** 2 + (m[2] - c[2] / w) ** 2;
        if (d < bd) {
          bd = d;
          best = m;
        }
      }
      return best;
    }

    /* ---------- picking ---------- */
    _prep() {
      if (this.prep || !this.geo) return this.prep;
      const geo = this.geo;
      if (geo.dim === 3) this.prep = surfaces(geo);
      else {
        const D = geo.domain || { tri: new Uint32Array(0), triCell: new Uint32Array(0), edge: new Uint32Array(0) },
          scratch = scratchFor(geo.nn);
        this.prep = {
          pos: geo.pos,
          nrm: null,
          node: null,
          idx: D.tri,
          triId: D.triCell,
          ranges: geo.zones.map(z => ({
            name: z.name,
            type: z.type,
            t0: 0,
            nt: 0,
            v0: 0,
            nv: 0,
            feat: segments(z.edge || [], geo.pos, scratch),
            start: z.start,
          })),
        };
      }
      return this.prep;
    }
    _tree() {
      if (!this.tree && this.geo) {
        const p = this._prep();
        this.tree = new Tree(p.pos, p.idx);
      }
      return this.tree;
    }
    _show(name) {
      const v = this.s.zones[name];
      return v === undefined || v === true ? (this.three ? this.s.opacity : 1) : v === false ? 0 : +v || 0;
    }
    _valueAt(tri, u, v) {
      const F = this.field,
        p = this.prep;
      if (!F) return null;
      const id = p.triId[tri],
        own = this.three ? F.bnd : F.cell;
      if (!this.fo.smooth && own) return own[id];
      const n = k => F.node[p.node ? p.node[p.idx[3 * tri + k]] : p.idx[3 * tri + k]];
      return n(0) * (1 - u - v) + n(1) * u + n(2) * v;
    }
    // what lies under a point of the canvas (CSS pixels)
    _pick(x, y) {
      const out = { zone: null, face: null, cell: null, point: null, value: null, layer: null, x, y },
        R = this._ray(x, y),
        geo = this.geo;
      if (!this.three) {
        const P = (out.point = [R.on[0], R.on[1], 0]);
        if (!geo) return out;
        const T = this._tree(),
          reach = 7 * this.pixel;
        for (const c of this._copies()) {
          const q = [(P[0] - c.o[0]) * c.s[0], (P[1] - c.o[1]) * c.s[1]],
            h = T.find(q[0], q[1]);
          if (h && out.cell === null) {
            out.cell = this.prep.triId[h.tri];
            out.value = this._valueAt(h.tri, h.u, h.v);
          }
          let best = reach * reach;
          for (const z of this.prep.ranges) {
            if (!this._show(z.name)) continue;
            const f = z.feat;
            for (let i = 0; i < f.length; i += 12) {
              const ux = f[i + 3] - f[i],
                uy = f[i + 4] - f[i + 1],
                t = Math.min(1, Math.max(0, ((q[0] - f[i]) * ux + (q[1] - f[i + 1]) * uy) / (ux * ux + uy * uy || 1))),
                d = (q[0] - f[i] - t * ux) ** 2 + (q[1] - f[i + 1] - t * uy) ** 2;
              if (d < best) {
                best = d;
                out.zone = z.name;
                out.face = z.start + i / 12;
              }
            }
          }
          if (out.zone && out.value === null && this.field) {
            // just outside the edge: read the value on the boundary itself
            const e = geo.zones.find(z => z.name === out.zone).edge,
              i = 2 * (out.face - geo.zones.find(z => z.name === out.zone).start);
            out.value = (this.field.node[e[i]] + this.field.node[e[i + 1]]) / 2;
          }
          if (out.zone || out.cell !== null) break;
        }
        return out;
      }
      const T = this._tree(),
        clip = this.s.clip;
      let best = null;
      const test = (tree, ok, use) => {
        for (const c of this._copies()) {
          const o = R.o.map((v, k) => (v - c.o[k]) * c.s[k]),
            d = R.d.map((v, k) => v * c.s[k]);
          let t0 = 0,
            t1 = best ? best.t : Infinity;
          if (clip && use) {
            const n = clip.normal,
              a = n[0] * (R.o[0] - clip.origin[0]) + n[1] * (R.o[1] - clip.origin[1]) + n[2] * (R.o[2] - clip.origin[2]),
              b = n[0] * R.d[0] + n[1] * R.d[1] + n[2] * R.d[2];
            if (b > 0) t0 = Math.max(t0, -a / b);
            else if (b < 0) t1 = Math.min(t1, -a / b);
            else if (a < 0) continue;
          }
          const h = tree.ray(o, d, t0, t1, ok);
          if (h) best = { ...h, tree };
        }
      };
      const zoneOf = t => this.prep.ranges.find(z => t >= z.t0 && t < z.t0 + z.nt),
        solid = [],
        faint = [];
      if (T && this.s.faces) for (const z of this.prep.ranges) (this._show(z.name) >= 0.6 ? solid : this._show(z.name) > 0 ? faint : []).push(z);
      const within = L => t => L.some(z => t >= z.t0 && t < z.t0 + z.nt);
      const tryLayers = full => {
        for (const [id, L] of this.layers) {
          if (L.type !== 'tris' || L.hidden || !L.pos || !L.pos.length || finite(L.opacity, 1) >= 0.6 !== full) continue;
          if (!L.tree) L.tree = new Tree(L.pos, null);
          const was = best;
          test(L.tree, null, false);
          if (best !== was) best.layer = id;
        }
      };
      if (solid.length) test(T, within(solid), true);
      tryLayers(true);
      if (!best) {
        if (faint.length) test(T, within(faint), true);
        tryLayers(false);
      }
      if (!best) return out;
      out.point = R.o.map((v, k) => v + best.t * R.d[k]);
      if (best.layer !== undefined) {
        const L = this.layers.get(best.layer),
          i = 3 * best.tri;
        out.layer = best.layer;
        if (L.val && L.val.length) out.value = L.val[i] * (1 - best.u - best.v) + L.val[i + 1] * best.u + L.val[i + 2] * best.v;
      } else {
        out.zone = zoneOf(best.tri).name;
        out.face = this.prep.triId[best.tri];
        out.value = this._valueAt(best.tri, best.u, best.v);
      }
      return out;
    }

    /* ---------- pointer, wheel, touch and keyboard ---------- */
    _listen() {
      const c = this.canvas,
        on = (t, f, o) => {
          c.addEventListener(t, f, o);
          this.off.push(() => c.removeEventListener(t, f, o));
        },
        down = new Map();
      this.off = [];
      c.style.touchAction = 'none';
      if (!c.hasAttribute('tabindex')) c.tabIndex = 0;
      let start = null,
        last = null,
        moved = false,
        grab = null,
        does = 'pan',
        two = null,
        hover = null,
        wait = 0;
      const xy = e => this._local(e.clientX, e.clientY),
        info = (e, extra) => {
          const [x, y] = xy(e);
          return { point: this.unproject(e.clientX, e.clientY), x, y, event: e, ...extra };
        },
        pair = () => {
          const [a, b] = [...down.values()];
          return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1 };
        },
        say = () => {
          wait = 0;
          if (hover && this.opts.onHover) this.opts.onHover(this._pick(hover[0], hover[1]));
        };
      on('pointerdown', e => {
        if (e.button > 2 || !this.ok) return;
        if (e.button === 1) e.preventDefault(); // or some browsers start scrolling the page
        this._stop();
        c.focus({ preventScroll: true });
        try {
          c.setPointerCapture(e.pointerId);
        } catch (_) {
          /* a synthetic event has no pointer to capture */
        }
        const p = xy(e);
        down.set(e.pointerId, p);
        if (down.size === 2) {
          if (grab && grab.cancel) grab.cancel();
          grab = null;
          moved = true;
          two = pair();
          return;
        }
        if (down.size > 2) return;
        start = last = p;
        moved = false;
        does = this._does(e);
        grab = null;
        if (this.opts.onGrab && e.button === 0) grab = this.opts.onGrab(info(e, { zone: this._pick(p[0], p[1]).zone })) || null;
        if (grab) e.preventDefault();
      });
      on('pointermove', e => {
        const p = xy(e);
        if (!down.has(e.pointerId)) {
          if (e.pointerType === 'touch') return;
          hover = p;
          if (!wait && this.opts.onHover) wait = requestAnimationFrame(say);
          return;
        }
        down.set(e.pointerId, p);
        if (down.size === 2) {
          const q = pair();
          this._pan(q.x - two.x, q.y - two.y);
          this._zoom(two.d / q.d, q.x, q.y);
          two = q;
          return;
        }
        if (down.size > 1 || !last) return;
        if (!moved && Math.hypot(p[0] - start[0], p[1] - start[1]) < (e.pointerType === 'touch' ? 8 : 4)) return;
        if (!moved) {
          moved = true;
          if (!grab && does !== 'none') c.style.cursor = does === 'box' ? 'crosshair' : 'grabbing';
        }
        const dx = p[0] - last[0],
          dy = p[1] - last[1];
        last = p;
        if (grab) grab.move && grab.move(info(e));
        else if (does === 'pan') this.pan(dx, dy);
        else if (does === 'zoom') this.zoom(Math.exp(dy * 0.006), start[0], start[1]);
        else if (does === 'rotate') this.turn(-dx * 0.0085, dy * 0.0085);
        else if (does === 'box' && this.opts.onBand) this.opts.onBand({ x0: start[0], y0: start[1], x1: p[0], y1: p[1] });
      });
      const up = e => {
        if (!down.has(e.pointerId)) return;
        down.delete(e.pointerId);
        c.style.cursor = '';
        if (down.size === 1) {
          // one finger left of a pinch: carry on from where it is
          last = start = [...down.values()][0];
          two = null;
          return;
        }
        if (down.size) return;
        const cancel = e.type !== 'pointerup',
          g = grab;
        grab = null;
        last = null;
        if (g) {
          if (cancel) g.cancel && g.cancel();
          else if (g.up) g.up(info(e, { moved }));
          return;
        }
        if (moved && does === 'box' && !g) {
          if (this.opts.onBand) this.opts.onBand(null);
          const q = xy(e),
            W = c.clientWidth,
            H = c.clientHeight,
            f = Math.max(Math.abs(q[0] - start[0]) / W, Math.abs(q[1] - start[1]) / H);
          // to the right: that box fills the picture. To the left: the picture shrinks into the box
          if (!cancel && f > 0.01) {
            this.pan(W / 2 - (start[0] + q[0]) / 2, H / 2 - (start[1] + q[1]) / 2);
            this.zoom(q[0] > start[0] ? f : 1 / f);
          }
        }
        if (moved || cancel) return;
        const [x, y] = xy(e),
          hit = { ...this._pick(x, y), shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
        if (e.button === 2) this.opts.onMenu && this.opts.onMenu({ ...hit, clientX: e.clientX, clientY: e.clientY });
        else if (e.button === 0) {
          if (this.opts.onPick) this.opts.onPick(hit);
          if (e.pointerType === 'touch' && this.opts.onHover) this.opts.onHover(hit);
        }
      };
      on('pointerup', up);
      on('pointercancel', up);
      on('pointerleave', () => {
        hover = null;
        if (this.opts.onHover && !down.size)
          this.opts.onHover({ point: null, zone: null, value: null, face: null, cell: null, layer: null, x: null, y: null });
      });
      on(
        'wheel',
        e => {
          e.preventDefault();
          this._stop();
          const [x, y] = xy(e),
            unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 400 : 1,
            d = Math.max(-240, Math.min(240, e.deltaY * unit));
          this._zoom(Math.exp(d * (e.ctrlKey ? 0.01 : 0.0016)), x, y);
        },
        { passive: false },
      );
      on('contextmenu', e => e.preventDefault());
      on('dblclick', e => {
        const [x, y] = xy(e),
          h = this._pick(x, y),
          p = h.point || this._ray(x, y).on;
        this._go({ ...this.cam, x: p[0], y: p[1], z: p[2] }, 220);
      });
      on('keydown', e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const W = c.clientWidth / 2,
          H = c.clientHeight / 2,
          arrow = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
        if (arrow && this.three && !e.shiftKey) {
          this.cam.yaw -= arrow[0] * 0.13;
          this.cam.pitch += arrow[1] * 0.13;
          this._moved();
        } else if (arrow) this._pan(arrow[0] * 50, arrow[1] * 50);
        else if (e.key === '+' || e.key === '=') this._zoom(0.8, W, H);
        else if (e.key === '-' || e.key === '_') this._zoom(1.25, W, H);
        else if (e.key === '0' || e.key === 'Home') this.fit();
        else return;
        this._stop();
        e.preventDefault();
      });
      on('webglcontextlost', e => {
        e.preventDefault();
        this.lost = true;
      });
      on('webglcontextrestored', () => {
        this.lost = false;
        this._start();
        this.render();
      });
      if (G.ResizeObserver) {
        this.ro = new ResizeObserver(() => {
          if (!this.ok) return this._message();
          this._keepSight();
          // draw at once: a resized canvas is blank until the next frame otherwise
          this.draw();
          if (this.opts.onView) this.opts.onView(this.camera);
        });
        this.ro.observe(c);
      }
      const again = () => this.ok && this.render();
      G.addEventListener('resize', again);
      this.off.push(() => G.removeEventListener('resize', again));
    }
    pan(dx, dy) {
      this._stop();
      this._pan(dx, dy);
    }
    zoom(f, x = this.canvas.clientWidth / 2, y = this.canvas.clientHeight / 2) {
      this._stop();
      this._zoom(f, x, y);
    }
    turn(yaw, pitch) {
      if (!this.three) return;
      this._stop();
      this.cam.yaw += yaw;
      this.cam.pitch += pitch;
      this._moved();
    }
    // what a drag that starts with this event does
    _does(e) {
      const m = this.mouse || Viewer.mouse,
        b = ['left', 'middle', 'right'][e.button] || 'left',
        key = e.ctrlKey || e.metaKey ? 'ctrl' : e.shiftKey ? 'shift' : '',
        d = e.pointerType === 'touch' ? 'rotate' : (key && m[key + b[0].toUpperCase() + b.slice(1)]) || m[b] || 'none';
      return !this.three && (d === 'rotate' || d === 'none') ? 'pan' : d;
    }
    _pan(dx, dy) {
      const k = this.pixel,
        [r, u] = this._axes(),
        c = this.cam;
      ['x', 'y', 'z'].forEach((a, i) => (c[a] += (-dx * r[i] + (dy * u[i]) / this._tall) * k));
      this._moved();
    }
    // scale by f (below 1 zooms in) and keep the point under the pointer where it is
    _zoom(f, x, y) {
      const c = this.cam,
        R = this.radius || 1,
        h = Math.min(60 * R, Math.max(1e-7 * R, c.h * f)),
        k = h / c.h,
        p = this._ray(x, y).on;
      c.x = p[0] + (c.x - p[0]) * k;
      c.y = p[1] + (c.y - p[1]) * k;
      c.z = p[2] + (c.z - p[2]) * k;
      c.h = h;
      this._moved();
    }

    /* ---------- drawing ---------- */
    render() {
      if (!this.ok || this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
      });
    }
    draw() {
      if (!this.ok || this.lost) return;
      const c = this.canvas,
        r = Math.min(2, G.devicePixelRatio || 1),
        w = Math.round(c.clientWidth * r),
        h = Math.round(c.clientHeight * r);
      if (!w || !h) return; // hidden: the resize observer calls again when it shows
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      this._paint(null, w, h, r, true);
    }
    _copies() {
      const one = { s: [1, 1, 1], o: [0, 0, 0] },
        r = this.s.repeat;
      if (!r) return [one];
      if (r.mirror) {
        const k = 'xyz'.indexOf(r.mirror),
          c = { s: [1, 1, 1], o: [0, 0, 0] };
        c.s[k] = -1;
        c.o[k] = 2 * (+r.at || 0);
        return [one, c];
      }
      const out = [one];
      if (r.shift) for (let i = 1; i < Math.min(12, Math.max(1, r.n || 1)); i++) out.push({ s: [1, 1, 1], o: r.shift.map(v => v * i) });
      return out;
    }
    // everything the shaders need to know about this view
    _view(w, h, r) {
      const c = this.cam,
        A = this._axes(),
        asp = w / h,
        D = c.h / 2 / TAN,
        P = new Float32Array(16),
        ortho = !this.three || this.s.ortho;
      if (!this.three) {
        P[0] = 2 / (c.h * asp);
        P[5] = (2 * this._tall) / c.h;
        P[15] = 1;
      } else {
        const b = this._bounds(),
          rad = Math.hypot(...b.hi.map((v, k) => v - b.lo[k])) / 2 || 1,
          m = b.hi.map((v, k) => (v + b.lo[k]) / 2 - [c.x, c.y, c.z][k]),
          away = D - (m[0] * A[2][0] + m[1] * A[2][1] + m[2] * A[2][2]);
        if (ortho) {
          const n = away - 1.02 * rad,
            f = away + 1.02 * rad;
          P[0] = 2 / (c.h * asp);
          P[5] = 2 / c.h;
          P[10] = -2 / (f - n);
          P[14] = -(f + n) / (f - n) + (2 * D) / (f - n);
          P[15] = 1;
        } else {
          const f = Math.max(away + 1.02 * rad, 0.02 * D),
            n = Math.max(away - 1.02 * rad, 4e-4 * f, 1e-3 * D);
          P[0] = 1 / (TAN * asp);
          P[5] = 1 / TAN;
          P[10] = -(f + n) / (f - n);
          P[11] = -1;
          P[14] = (-2 * f * n) / (f - n) + ((f + n) / (f - n)) * D;
          P[15] = D;
        }
      }
      return {
        w,
        h,
        r,
        ortho,
        T: [c.x, c.y, c.z],
        R: Float32Array.from([A[0][0], A[1][0], A[2][0], A[0][1], A[1][1], A[2][1], A[0][2], A[1][2], A[2][2]]),
        axes: A,
        P,
        E: [0, 0, D],
        wpp: c.h / h, // metres per device pixel at the target
      };
    }
    _use(name, F, copy, o = {}) {
      const gl = this.gl,
        { p, u } = this.P[name],
        clip = o.clip ? this.s.clip : null;
      gl.useProgram(p);
      gl.uniform3fv(u.uT, F.T);
      gl.uniformMatrix3fv(u.uR, false, F.R);
      gl.uniformMatrix4fv(u.uP, false, F.P);
      gl.uniform3fv(u.uMs, copy.s);
      gl.uniform3fv(u.uMo, copy.o);
      if (u.uE) gl.uniform3fv(u.uE, F.E);
      if (u.uOrtho) gl.uniform1f(u.uOrtho, F.ortho ? 1 : 0);
      if (u.uPull) gl.uniform1f(u.uPull, o.pull || 0);
      if (u.uVp) gl.uniform2f(u.uVp, F.w, F.h);
      if (u.uWpp) gl.uniform1f(u.uWpp, F.wpp);
      if (u.uAlpha) gl.uniform1f(u.uAlpha, finite(o.alpha, 1));
      if (u.uLight) gl.uniform1f(u.uLight, o.light || 0);
      if (u.uMode) gl.uniform1i(u.uMode, o.mode || 0);
      if (u.uSolid) {
        const q = o.color || [0, 0, 0, 1]; // three numbers mean solid
        gl.uniform4f(u.uSolid, q[0], q[1], q[2], q.length > 3 ? q[3] : 1);
      }
      if (u.uW) gl.uniform1f(u.uW, (o.width || 1) * F.r);
      if (u.uTube) gl.uniform1f(u.uTube, o.tube || 0);
      if (u.uDash) gl.uniform1f(u.uDash, (o.dash || 0) * F.r);
      if (u.uClip) {
        const n = clip ? clip.normal : [0, 0, 0];
        gl.uniform4f(u.uClip, n[0], n[1], n[2], clip ? n[0] * clip.origin[0] + n[1] * clip.origin[1] + n[2] * clip.origin[2] : -1);
      }
      if (o.mode === 1 && u.uRange) {
        const k = o.scale;
        gl.uniform4f(u.uRange, k.lo, k.inv, k.base, k.log ? 1 : 0);
        gl.uniform2f(u.uPost, k.post[0], k.post[1]);
        gl.uniform1f(u.uBands, k.bands);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._texture(this._map(k.map)));
        gl.uniform1i(u.uMap, 0);
      }
      return u;
    }
    _texture(id) {
      const gl = this.gl;
      if (this.tex[id]) return this.tex[id];
      const t = (this.tex[id] = gl.createTexture());
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, table(id));
      for (const [k, v] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
        [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ])
        gl.texParameteri(gl.TEXTURE_2D, k, v);
      return t;
    }
    // how values turn into colours; values are stored relative to `base` to keep their digits
    _scale(L) {
      const own = L && (L.range || !this.field),
        map = L && MAPS[L.map] ? L.map : this.fo.map,
        r = own ? this._range(L.range, L.span || (L.span = this._span(L))) : this.range,
        base = L ? L.base || 0 : this.base || 0,
        log = this.fo.log;
      return log
        ? { lo: Math.log(r[0]), inv: 1 / Math.log(r[1] / r[0]), base, log, post: [1, 0], bands: this.fo.bands | 0, map }
        : { lo: r[0] - base, inv: 1 / (r[1] - r[0]), base, log, post: this._centre(map, r), bands: this.fo.bands | 0, map };
    }
    _span(L) {
      let lo = Infinity,
        hi = -Infinity;
      const add = a => {
        for (let i = 0; i < a.length; i++) {
          if (a[i] < lo) lo = a[i];
          if (a[i] > hi) hi = a[i];
        }
      };
      if (L.type === 'lines') for (const l of L.lines || []) l.v && add(l.v);
      else if (L.val) add(L.val);
      return { min: lo <= hi ? lo : 0, max: lo <= hi ? hi : 1 };
    }

    /* mesh buffers: built once per geometry */
    _mesh() {
      const gl = this.gl,
        geo = this.geo;
      if (!geo) return null;
      if (!this.g) {
        const p = this._prep(),
          g = (this.g = { nT: p.idx.length / 3, tinted: false });
        g.pos = this._buffer(p.pos);
        g.val = this._buffer(null);
        g.idx = this._buffer(p.idx, gl.ELEMENT_ARRAY_BUFFER);
        const at = [
          [0, g.pos, 3],
          [2, g.val, 1],
        ];
        if (this.three) {
          g.nrm = this._buffer(p.nrm);
          g.tint = this._buffer(null);
          at.push([1, g.nrm, 3], [3, g.tint, 4, gl.UNSIGNED_BYTE, true]);
        }
        g.faces = this._vao(at, g.idx);
        // mesh lines share the node positions
        const E = this.three ? geo.zones.map(z => z.edge || new Uint32Array(0)) : [geo.domain ? geo.domain.edge : new Uint32Array(0)],
          size = new Float32Array(geo.nn).fill(1e30),
          X = geo.pos;
        let n = 0;
        g.lines = E.map(e => {
          const r = [n, e.length];
          n += e.length;
          return r;
        });
        const all = new Uint32Array(n);
        n = 0;
        for (const e of E) {
          all.set(e, n);
          n += e.length;
          for (let i = 0; i < e.length; i += 2) {
            const a = 3 * e[i],
              b = 3 * e[i + 1],
              l = Math.hypot(X[a] - X[b], X[a + 1] - X[b + 1], X[a + 2] - X[b + 2]);
            if (l < size[e[i]]) size[e[i]] = l;
            if (l < size[e[i + 1]]) size[e[i + 1]] = l;
          }
        }
        g.node = this.three ? this._buffer(geo.pos) : g.pos;
        g.size = this._buffer(size);
        g.edge = this._buffer(all, gl.ELEMENT_ARRAY_BUFFER);
        g.wire = this._vao(
          [
            [0, g.node, 3],
            [1, g.size, 1],
          ],
          g.edge,
        );
        this.fresh = false;
      }
      if (!this.g.tinted) this._tint();
      if (!this.fresh) this._values();
      return this.g;
    }
    // boundary colours for plain display, and the outline ribbons
    _tint() {
      const gl = this.gl,
        g = this.g,
        p = this.prep;
      g.tinted = true;
      if (this.three) {
        const c = new Uint32Array(p.pos.length / 3);
        for (const z of p.ranges)
          c.fill(pack(z.type === 'wall' ? mix(this.th.bg, this.th.ink, 0.22) : mix(this.th.bg, this._zoneColor(z.type), 0.62)), z.v0, z.v0 + z.nv);
        gl.bindBuffer(gl.ARRAY_BUFFER, g.tint);
        gl.bufferData(gl.ARRAY_BUFFER, c, gl.STATIC_DRAW);
      }
      let n = 0;
      for (const z of p.ranges) {
        z.r0 = n;
        z.rn = z.feat.length / 12;
        n += z.rn;
      }
      const B = new ArrayBuffer(60 * n),
        f = new Float32Array(B),
        u = new Uint32Array(B);
      for (const z of p.ranges) {
        const col = pack(this._zoneColor(z.type));
        for (let i = 0; i < z.rn; i++) {
          const o = 15 * (z.r0 + i);
          for (let k = 0; k < 12; k++) f[o + k] = z.feat[12 * i + k];
          u[o + 14] = col;
        }
      }
      if (g.rim) gl.deleteBuffer(g.rim);
      g.rim = this._buffer(new Uint8Array(B));
    }
    _values() {
      const gl = this.gl,
        g = this.g,
        p = this.prep,
        F = this.field;
      this.fresh = true;
      if (!F) return;
      const nv = p.pos.length / 3,
        base = (this.base = finite((F.min + F.max) / 2, 0)),
        V = new Float32Array(nv),
        N = F.node;
      if (p.node) for (let i = 0; i < nv; i++) V[i] = finite(N[p.node[i]] - base, 0);
      else for (let i = 0; i < nv; i++) V[i] = finite(N[i] - base, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, g.val);
      gl.bufferData(gl.ARRAY_BUFFER, V, gl.DYNAMIC_DRAW);
      const own = this.three ? F.bnd : F.cell;
      if (this.fo.smooth || !own) return;
      if (!g.cells) {
        // one colour per cell needs its own vertex list, built the first time it is asked for
        const c = (this.prep.cells = this.prep.cells || ownCorners(p.idx, nv)),
          pick = (a, k) => {
            const o = new Float32Array(k * c.src.length);
            for (let i = 0; i < c.src.length; i++) for (let q = 0; q < k; q++) o[k * i + q] = a[k * c.src[i] + q];
            return o;
          };
        g.cPos = this._buffer(pick(p.pos, 3));
        g.cVal = this._buffer(null);
        g.cIdx = this._buffer(c.idx, gl.ELEMENT_ARRAY_BUFFER);
        const at = [
          [0, g.cPos, 3],
          [2, g.cVal, 1],
        ];
        if (p.nrm) {
          g.cNrm = this._buffer(pick(p.nrm, 3));
          at.push([1, g.cNrm, 3]);
        }
        g.cells = this._vao(at, g.cIdx);
      }
      const c = this.prep.cells,
        W = new Float32Array(c.src.length);
      for (let i = 0; i < W.length; i++) if (c.own[i] >= 0) W[i] = finite(own[p.triId[c.own[i]]] - base, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, g.cVal);
      gl.bufferData(gl.ARRAY_BUFFER, W, gl.DYNAMIC_DRAW);
    }

    _paint(fbo, w, h, r, solid) {
      const gl = this.gl,
        F = this._view(w, h, r),
        g = this._mesh(),
        [br, bg, bb] = this.th.bg;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, w, h);
      gl.depthMask(true);
      gl.clearColor(solid ? br : 0, solid ? bg : 0, solid ? bb : 0, solid ? 1 : 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.STENCIL_TEST);
      gl.depthFunc(gl.LEQUAL);
      if (this.three) this._draw3(F, g);
      else this._draw2(F, g);
      if (this.s.triad) this._triad(F);
      gl.bindVertexArray(null);
    }
    // the coloured or plain faces of triangles [t0, t0 + nt)
    _faces(F, g, copy, runs, o = {}) {
      const gl = this.gl,
        cells = this.field && !this.fo.smooth && g.cells,
        flat = cells && o.mode === undefined,
        mode = o.mode !== undefined ? o.mode : this.field ? 1 : this.three ? 0 : 2;
      this._use(flat ? 'cell' : 'surf', F, copy, { clip: true, scale: this._scale(), ...o, mode });
      gl.bindVertexArray(flat ? g.cells : g.faces);
      if (!this.three) gl.vertexAttrib3f(1, 0, 0, 0);
      if (flat || !this.three) gl.vertexAttrib4f(3, 0.7, 0.7, 0.7, 1);
      for (const [t0, nt] of runs) if (nt) gl.drawElements(gl.TRIANGLES, 3 * nt, gl.UNSIGNED_INT, 12 * t0);
    }
    _wires(F, g, copy, list) {
      const gl = this.gl,
        dark = this.field && this.s.faces;
      this._use('wire', F, copy, {
        clip: true,
        pull: this.three ? 5e-4 : 0,
        color: dark ? [0.03, 0.08, 0.08, 0.42] : [...this.th.ink.slice(0, 3), 0.55],
      });
      gl.bindVertexArray(g.wire);
      for (const [a, n] of list) if (n) gl.drawElements(gl.LINES, n, gl.UNSIGNED_INT, 4 * a);
    }
    // instances [first, first + n) of a ribbon buffer
    _ribbons(F, copy, buf, first, n, o) {
      if (!n) return;
      const gl = this.gl;
      this._use('rib', F, copy, o);
      gl.bindVertexArray(null);
      const at = [
        [0, this.shape.quad, 2, gl.FLOAT, false, 0, 0, 0],
        [1, buf, 3, gl.FLOAT, false, 60, 0, 1],
        [2, buf, 3, gl.FLOAT, false, 60, 12, 1],
        [3, buf, 3, gl.FLOAT, false, 60, 24, 1],
        [4, buf, 3, gl.FLOAT, false, 60, 36, 1],
        [5, buf, 2, gl.FLOAT, false, 60, 48, 1],
        [6, buf, 4, gl.UNSIGNED_BYTE, true, 60, 56, 1],
      ];
      for (const [l, b, s, t, m, st, of, d] of at) {
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, s, t, m, st, of + st * (d ? first : 0));
        gl.vertexAttribDivisor(l, d);
      }
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      for (const [l] of at) {
        gl.disableVertexAttribArray(l);
        gl.vertexAttribDivisor(l, 0);
      }
    }
    // a few segments built on the spot: rows of [ax, ay, az, bx, by, bz, colour]
    _strokes(F, rows, o) {
      if (!rows.length) return;
      const gl = this.gl,
        B = new ArrayBuffer(60 * rows.length),
        f = new Float32Array(B),
        u = new Uint32Array(B);
      rows.forEach((s, i) => {
        for (let k = 0; k < 6; k++) f[15 * i + k] = f[15 * i + 6 + k] = s[k];
        u[15 * i + 14] = pack(s[6]);
      });
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dyn.rib);
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(B), gl.STREAM_DRAW);
      this._ribbons(F, { s: [1, 1, 1], o: [0, 0, 0] }, this.dyn.rib, 0, rows.length, o);
    }

    _draw2(F, g) {
      const gl = this.gl,
        s = this.s,
        L = [...this.layers.values()].filter(l => !l.hidden);
      gl.disable(gl.DEPTH_TEST);
      if (s.grid) this._grid(F);
      for (const copy of this._copies()) {
        if (g && s.faces) this._faces(F, g, copy, [[0, g.nT]], { color: mix(this.th.bg, this.th.river, 0.07), light: 0 });
        for (const l of L) if (l.type === 'tris') this._tris(F, l, copy);
        if (g && s.mesh) this._wires(F, g, copy, g.lines);
        for (const l of L) if (l.type === 'lines') this._lines(F, l, copy);
        for (const l of L) if (l.type === 'vectors') this._vectors(F, l, copy);
        if (g && s.outline)
          for (const z of this.prep.ranges) {
            const on = this._show(z.name) > 0,
              plain = this.field && s.faces,
              seam = s.repeat && s.repeat.mirror && /axis|sym/.test(z.type);
            this._ribbons(F, copy, g.rim, z.r0, z.rn, {
              mode: plain ? 2 : 0,
              color: [...this.th.ink.slice(0, 3), 1],
              alpha: !on || seam ? 0.22 : 1,
              width: seam ? 1 : plain ? 1.6 : 2.4,
            });
          }
        for (const z of g ? this.prep.ranges : [])
          if (z.name === this.hot) {
            this._ribbons(F, copy, g.rim, z.r0, z.rn, { mode: 2, color: this.th.bg, width: 7, alpha: 0.85 });
            this._ribbons(F, copy, g.rim, z.r0, z.rn, { mode: 2, color: this.th.accent, width: 4 });
          }
        for (const l of L) if (l.type === 'points') this._points(F, l, copy);
      }
      for (const l of L) if (l.type === 'sketch') this._sketch(F, l);
    }

    _draw3(F, g) {
      const gl = this.gl,
        s = this.s,
        L = [...this.layers.values()].filter(l => !l.hidden),
        light = s.light ? (this.field ? 0.62 : 0.9) : 0,
        Z = g ? this.prep.ranges : [],
        full = s.faces ? Z.filter(z => this._show(z.name) >= 0.995) : [],
        thin = s.faces ? Z.filter(z => this._show(z.name) > 0 && this._show(z.name) < 0.995) : [];
      gl.enable(gl.DEPTH_TEST);
      const copies = this._copies();
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 1);
      for (const copy of copies) {
        if (full.length)
          this._faces(
            F,
            g,
            copy,
            full.map(z => [z.t0, z.nt]),
            { light },
          );
        for (const l of L) if (l.type === 'tris' && finite(l.opacity, 1) >= 0.995) this._tris(F, l, copy);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      for (const copy of copies) {
        gl.depthMask(false);
        if (g && s.mesh)
          this._wires(
            F,
            g,
            copy,
            this.geo.zones.map((z, i) => (this._show(z.name) >= 0.995 ? g.lines[i] : [0, 0])),
          );
        if (g && s.outline)
          for (const z of Z) {
            const v = this._show(z.name);
            this._ribbons(F, copy, g.rim, z.r0, z.rn, {
              clip: true,
              mode: 2,
              color: this.th.ink,
              pull: 8e-4,
              width: v > 0 ? 1.4 : 1,
              alpha: v > 0 ? 0.7 : 0.26,
            });
          }
        gl.depthMask(true);
        for (const l of L) if (l.type === 'lines') this._lines(F, l, copy);
        for (const l of L) if (l.type === 'vectors') this._vectors(F, l, copy);
        for (const l of L) if (l.type === 'points') this._points(F, l, copy);
      }
      // see-through surfaces last, far triangles first
      gl.depthMask(false);
      for (const copy of copies) {
        if (thin.length) this._thin(F, g, copy, thin, light);
        for (const l of L) if (l.type === 'tris' && finite(l.opacity, 1) < 0.995) this._tris(F, l, copy);
        if (g && s.mesh && thin.length)
          this._wires(
            F,
            g,
            copy,
            this.geo.zones.map((z, i) => (thin.some(t => t.name === z.name) ? g.lines[i] : [0, 0])),
          );
        for (const z of Z)
          if (z.name === this.hot) {
            this._faces(F, g, copy, [[z.t0, z.nt]], { mode: 2, color: this.th.accent, alpha: 0.42, light: 0.7, pull: 6e-4 });
            gl.disable(gl.DEPTH_TEST);
            this._ribbons(F, copy, g.rim, z.r0, z.rn, { clip: true, mode: 2, color: this.th.accent, width: 2, alpha: 0.3 });
            gl.enable(gl.DEPTH_TEST);
            this._ribbons(F, copy, g.rim, z.r0, z.rn, { clip: true, mode: 2, color: this.th.accent, width: 3, pull: 1.4e-3 });
          }
      }
      gl.depthMask(true);
      gl.disable(gl.DEPTH_TEST);
      for (const l of L) if (l.type === 'sketch') this._sketch(F, l);
    }
    // translucent zones: triangles sorted back to front with a counting sort
    _thin(F, g, copy, zones, light) {
      const gl = this.gl,
        p = this.prep;
      if (!p.cent) {
        const X = p.pos,
          I = p.idx,
          C = (p.cent = new Float32Array(I.length));
        for (let t = 0; t < I.length; t += 3)
          for (let k = 0; k < 3; k++) C[t + k] = (X[3 * I[t] + k] + X[3 * I[t + 1] + k] + X[3 * I[t + 2] + k]) / 3;
      }
      const byAlpha = new Map();
      for (const z of zones) {
        const a = this._show(z.name);
        byAlpha.set(a, (byAlpha.get(a) || []).concat(z));
      }
      const flat = this.field && !this.fo.smooth && g.cells,
        I = flat ? p.cells.idx : p.idx,
        d = F.axes[2].map((v, k) => v * copy.s[k]);
      for (const [alpha, list] of byAlpha) {
        let n = 0,
          lo = Infinity,
          hi = -Infinity;
        for (const z of list) n += z.nt;
        const T = new Uint32Array(n),
          K = new Float32Array(n);
        n = 0;
        for (const z of list)
          for (let t = z.t0; t < z.t0 + z.nt; t++) {
            const v = p.cent[3 * t] * d[0] + p.cent[3 * t + 1] * d[1] + p.cent[3 * t + 2] * d[2];
            T[n] = t;
            K[n++] = v;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        const m = 4096,
          cnt = new Uint32Array(m + 1),
          q = (m - 1) / (hi - lo || 1),
          out = new Uint32Array(3 * n);
        for (let i = 0; i < n; i++) cnt[((K[i] - lo) * q) | 0]++;
        for (let i = 0, a = 0; i <= m; i++) {
          const c = cnt[i];
          cnt[i] = a;
          a += c;
        }
        for (let i = 0; i < n; i++) {
          const j = 3 * cnt[((K[i] - lo) * q) | 0]++,
            t = 3 * T[i];
          out[j] = I[t];
          out[j + 1] = I[t + 1];
          out[j + 2] = I[t + 2];
        }
        this._use(flat ? 'cell' : 'surf', F, copy, { clip: true, scale: this._scale(), light, mode: this.field ? 1 : 0, alpha });
        gl.bindVertexArray(flat ? g.cells : g.faces);
        if (flat) gl.vertexAttrib4f(3, 0.7, 0.7, 0.7, 1);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.dyn.idx);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, out, gl.STREAM_DRAW);
        gl.drawElements(gl.TRIANGLES, 3 * n, gl.UNSIGNED_INT, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, flat ? g.cIdx : g.idx);
      }
    }

    /* ---------- layers ---------- */
    _tris(F, L, copy) {
      const gl = this.gl;
      if (!L.pos || !L.pos.length) return;
      if (!L.gpu) {
        const n = L.pos.length / 3,
          S = (L.span = this._span(L)),
          N = this.three && L.light !== false ? looseNormals(L.pos) : null;
        L.base = (S.min + S.max) / 2;
        L.gpu = { pos: this._buffer(L.pos) };
        const at = [[0, L.gpu.pos, 3]];
        if (L.val && L.val.length) {
          const v = new Float32Array(n);
          for (let i = 0; i < n; i++) v[i] = finite(L.val[i] - L.base, 0);
          L.gpu.val = this._buffer(v);
          at.push([2, L.gpu.val, 1]);
        }
        if (N) {
          L.gpu.nrm = this._buffer(N);
          at.push([1, L.gpu.nrm, 3]);
        }
        L.lit = !!N;
        L.gpu.vao = this._vao(at);
      }
      const solid = L.color || !L.val || !L.val.length;
      this._use('surf', F, copy, {
        mode: solid ? 2 : 1,
        color: parseColor(L.color, this.th.river),
        scale: solid ? null : this._scale(L),
        alpha: finite(L.opacity, 1),
        light: L.lit && this.s.light ? 0.7 : 0,
      });
      gl.bindVertexArray(L.gpu.vao);
      if (!L.lit) gl.vertexAttrib3f(1, 0, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, L.pos.length / 3);
    }
    _lines(F, L, copy) {
      if (!L.lines || !L.lines.length) return;
      if (!L.gpu) {
        const S = (L.span = this._span(L)),
          stop = Number.isFinite(L.until) ? L.until : Infinity;
        L.base = (S.min + S.max) / 2;
        let n = 0;
        for (const l of L.lines) n += Math.max(0, l.p.length / 3 - 1);
        const f = new Float32Array(15 * n);
        let o = 0;
        for (const l of L.lines) {
          const p = l.p,
            v = l.v,
            t = l.t,
            m = p.length / 3;
          for (let i = 0; i + 1 < m; i++) {
            if (t && t[i] >= stop) break;
            // cut the last segment where the clock stands
            const cut = !!t && t[i + 1] > stop,
              k = cut ? (stop - t[i]) / (t[i + 1] - t[i]) : 1,
              before = 3 * Math.max(0, i - 1),
              after = 3 * Math.min(m - 1, i + 2);
            for (let q = 0; q < 3; q++) {
              const a = p[3 * i + q],
                b = a + k * (p[3 * i + 3 + q] - a);
              f[o + q] = a;
              f[o + 3 + q] = b;
              f[o + 6 + q] = p[before + q];
              f[o + 9 + q] = cut ? b : p[after + q];
            }
            f[o + 12] = v ? v[i] - L.base : 0;
            f[o + 13] = v ? v[i] + k * (v[i + 1] - v[i]) - L.base : 0;
            o += 15;
          }
        }
        L.gpu = { seg: this._buffer(f.subarray(0, o)) };
        L.count = o / 15;
      }
      const solid = L.color || !L.lines[0].v;
      // a thin dark edge keeps colored lines readable over contours of the same colors
      if (L.edge && !solid) this._ribbons(F, copy, L.gpu.seg, 0, L.count, { mode: 2, color: [0.06, 0.13, 0.14], scale: null, width: finite(L.width, 2) + 1.8, alpha: 0.8 * finite(L.opacity, 1), tube: 0, pull: this.three ? 0.5e-4 : 0 });
      this._ribbons(F, copy, L.gpu.seg, 0, L.count, {
        mode: solid ? 2 : 1,
        color: parseColor(L.color, this.th.ink),
        scale: solid ? null : this._scale(L),
        width: finite(L.width, 2),
        alpha: finite(L.opacity, 1),
        tube: this.three ? 0.42 : 0,
        pull: this.three ? 1e-4 : 0,
      });
    }
    /* Arrows keep a readable distance on screen: points are thinned on a world grid whose step follows the zoom, so panning never changes the choice. */
    _vectors(F, L, copy) {
      const gl = this.gl,
        n = L.pos ? L.pos.length / 3 : 0;
      if (!n) return;
      if (!L.top) {
        const len = new Float32Array(n);
        for (let i = 0; i < n; i++) len[i] = Math.hypot(L.vec[3 * i], L.vec[3 * i + 1], L.vec[3 * i + 2]) || 0;
        const s = len.slice().sort();
        L.len = len;
        L.top = s[Math.min(n - 1, Math.floor(0.98 * n))] || s[n - 1] || 1;
        // typical distance between neighbours, from a sample
        const m = Math.min(160, n),
          near = new Float32Array(m);
        for (let k = 0; k < m; k++) {
          const i = 3 * Math.floor((k * n) / m);
          let b = Infinity;
          for (let j = 0; j < 3 * n; j += 3) {
            const q = (L.pos[i] - L.pos[j]) ** 2 + (L.pos[i + 1] - L.pos[j + 1]) ** 2 + (L.pos[i + 2] - L.pos[j + 2]) ** 2;
            if (q > 0 && q < b) b = q;
          }
          near[k] = Number.isFinite(b) ? Math.sqrt(b) : 0;
        }
        near.sort();
        L.gap = near[m >> 1] || this.radius / 10;
      }
      const step = 2 ** (Math.ceil(2 * Math.log2((this.three ? 25 : 23) * F.r * F.wpp)) / 2);
      if (!L.gpu || L.step !== step) {
        const S = L.span || (L.span = this._span(L)),
          keep = new Map(),
          x = L.pos;
        L.base = (S.min + S.max) / 2;
        L.step = step;
        for (let i = 0; i < n; i++) {
          if (!(L.len[i] > 1e-6 * L.top)) continue;
          const a = x[3 * i] / step,
            b = x[3 * i + 1] / step,
            c = this.three ? x[3 * i + 2] / step : 0,
            ia = Math.floor(a),
            ib = Math.floor(b),
            ic = Math.floor(c),
            d = (a - ia - 0.5) ** 2 + (b - ib - 0.5) ** 2 + (this.three ? (c - ic - 0.5) ** 2 : 0),
            key = ia + ',' + ib + ',' + ic,
            o = keep.get(key);
          if (!o || d < o[1]) keep.set(key, [i, d]);
        }
        const f = new Float32Array(7 * keep.size);
        let o = 0;
        for (const [i] of keep.values()) {
          // short arrows stay long enough to show their direction
          const q = L.even ? 1 : Math.min(1.25, Math.max(0.16, L.len[i] / L.top)),
            k = q / L.len[i];
          f[o] = x[3 * i];
          f[o + 1] = x[3 * i + 1];
          f[o + 2] = x[3 * i + 2];
          f[o + 3] = L.vec[3 * i] * k;
          f[o + 4] = L.vec[3 * i + 1] * k;
          f[o + 5] = L.vec[3 * i + 2] * k;
          f[o + 6] = L.val ? finite(L.val[i] - L.base, 0) : 0;
          o += 7;
        }
        this._free(L.gpu);
        const buf = this._buffer(f),
          shape = this.three ? this.shape.round : this.shape.flat;
        L.gpu = {
          buf,
          vao: this._vao([
            [0, shape, 3, gl.FLOAT, false, 24, 0],
            [1, shape, 3, gl.FLOAT, false, 24, 12],
            [2, buf, 3, gl.FLOAT, false, 28, 0, 1],
            [3, buf, 3, gl.FLOAT, false, 28, 12, 1],
            [4, buf, 1, gl.FLOAT, false, 28, 24, 1],
          ]),
        };
        L.shown = keep.size;
      }
      const solid = L.color || !L.val,
        u = this._use('arrow', F, copy, {
          mode: solid ? 2 : 1,
          color: parseColor(L.color, this.th.ink),
          scale: solid ? null : this._scale(L),
          alpha: finite(L.opacity, 1),
          light: this.three && this.s.light ? 0.8 : 0,
        });
      gl.uniform1f(u.uLen, 1.35 * finite(L.scale, 1) * Math.max(step, Math.min(L.gap, 2.5 * step)));
      gl.uniform1f(u.uThin, 0.6 * F.r);
      gl.bindVertexArray(L.gpu.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.three ? this.shape.nRound : this.shape.nFlat, L.shown);
    }
    _points(F, L, copy) {
      const gl = this.gl;
      if (!L.pos || !L.pos.length) return;
      if (!L.gpu) {
        const S = (L.span = this._span(L));
        L.base = (S.min + S.max) / 2;
        L.gpu = { pos: this._buffer(Float32Array.from(L.pos)) };
        const at = [[0, L.gpu.pos, 3]];
        if (L.val && L.val.length) {
          L.gpu.val = this._buffer(Float32Array.from(L.val, v => finite(v - L.base, 0)));
          at.push([2, L.gpu.val, 1]);
        }
        L.gpu.vao = this._vao(at);
      }
      const solid = L.color || !L.val || !L.val.length,
        size = finite(L.size, 8);
      this._dots(F, copy, L.gpu.vao, L.pos.length / 3, size, {
        mode: solid ? 2 : 1,
        color: parseColor(L.color, this.th.accent),
        scale: solid ? null : this._scale(L),
        alpha: finite(L.opacity, 1),
        pull: this.three ? 1e-3 : 0,
      });
    }
    _dots(F, copy, vao, n, size, o) {
      const gl = this.gl,
        u = this._use('dot', F, copy, o);
      gl.uniform1f(u.uSize, size * F.r);
      gl.uniform1f(u.uRim, (size > 6 ? 1.5 : 0) * F.r);
      const rim = o.rim || this.th.bg;
      gl.uniform4f(u.uRimColor, rim[0], rim[1], rim[2], rim.length > 3 ? rim[3] : 1);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.POINTS, 0, n);
    }
    _dotsNow(F, pts, size, o) {
      if (!pts.length) return;
      const gl = this.gl;
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dyn.dot);
      gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(pts.flatMap(p => [p[0], p[1], p[2] || 0])), gl.STREAM_DRAW);
      if (!this.dyn.dots) this.dyn.dots = this._vao([[0, this.dyn.dot, 3]]);
      this._dots(F, { s: [1, 1, 1], o: [0, 0, 0] }, this.dyn.dots, pts.length, size, o);
    }
    // outline being drawn by hand: filled region, edges, handles
    _sketch(F, L) {
      const gl = this.gl,
        th = this.th,
        loops = (L.loops || []).filter(l => l.pts && l.pts.length),
        whole = loops.filter(l => l.closed !== false && l.pts.length > 2),
        one = { s: [1, 1, 1], o: [0, 0, 0] };
      if (L.fill !== false && whole.length) {
        // even-odd fill in the stencil: the flow region is inside the outer loop and outside the bodies
        const v = [];
        let box = [Infinity, Infinity, -Infinity, -Infinity];
        for (const l of whole) {
          for (const p of l.pts) box = [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])];
          for (let i = 1; i + 1 < l.pts.length; i++) for (const p of [l.pts[0], l.pts[i], l.pts[i + 1]]) v.push(p[0], p[1], 0);
        }
        const n = v.length / 3,
          [a, b, c, d] = box;
        v.push(a, b, 0, c, b, 0, c, d, 0, a, b, 0, c, d, 0, a, d, 0);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.dyn.fill);
        gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(v), gl.STREAM_DRAW);
        if (!this.dyn.fills) this.dyn.fills = this._vao([[0, this.dyn.fill, 3]]);
        const lone = !whole.some(l => l.kind !== 'body');
        this._use('fill', F, one, { color: [...(lone ? th.ink : th.river).slice(0, 3), 0.1] });
        gl.bindVertexArray(this.dyn.fills);
        gl.enable(gl.STENCIL_TEST);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 0, 1);
        gl.stencilOp(gl.KEEP, gl.INVERT, gl.INVERT);
        gl.stencilMask(1);
        gl.drawArrays(gl.TRIANGLES, 0, n);
        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 1);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        gl.drawArrays(gl.TRIANGLES, n, 6);
        gl.disable(gl.STENCIL_TEST);
      }
      const edges = [],
        hotEdges = [],
        plain = [],
        big = [],
        warm = [];
      for (const l of loops) {
        const n = l.pts.length,
          m = l.closed === false ? n - 1 : n;
        for (let i = 0; i < m; i++) {
          const p = l.pts[i],
            q = l.pts[(i + 1) % n],
            row = [p[0], p[1], 0, q[0], q[1], 0, parseColor(l.colors && l.colors[i], l.kind === 'body' ? th.ink : th.river)];
          (l.edge === i ? hotEdges : edges).push(row);
        }
        // a curve pasted from a file has too many points for handles
        const many = n > 60;
        l.pts.forEach((p, i) => (l.active === i ? big : l.hover === i ? warm : many ? [] : plain).push(p));
      }
      this._strokes(F, edges, { width: 2.2 });
      this._strokes(
        F,
        hotEdges.map(r => [...r.slice(0, 6), th.accent]),
        { width: 4 },
      );
      const open = loops.find(l => l.closed === false);
      if (open && L.cursor) {
        const p = open.pts[open.pts.length - 1];
        this._strokes(F, [[p[0], p[1], 0, L.cursor[0], L.cursor[1], 0, th.accent]], { width: 1.6, dash: 9 });
        this._dotsNow(F, [L.cursor], 7, { mode: 2, color: th.accent });
      }
      this._dotsNow(F, plain, 10, { mode: 2, color: th.bg, rim: th.ink });
      this._dotsNow(F, warm, 13, { mode: 2, color: th.bg, rim: th.accent });
      this._dotsNow(F, big, 13, { mode: 2, color: th.accent, rim: th.bg });
    }
    // drawing-paper grid behind 2D views
    _grid(F) {
      const c = this.cam,
        w = (c.h * F.w) / F.h / 2,
        h = c.h / 2;
      let d = typeof this.s.grid === 'number' && this.s.grid > 0 ? this.s.grid : nice(46 * F.r * F.wpp);
      while (d < 9 * F.r * F.wpp) d *= d * 5 < 18 * F.r * F.wpp ? 5 : 2;
      const rows = [],
        soft = mix(this.th.bg, this.th.grid, 0.75),
        hard = mix(this.th.bg, this.th.ink, 0.3);
      for (let i = Math.ceil((c.x - w) / d); i * d <= c.x + w; i++) rows.push([i * d, c.y - h, 0, i * d, c.y + h, 0, i ? soft : hard]);
      for (let i = Math.ceil((c.y - h) / d); i * d <= c.y + h; i++) rows.push([c.x - w, i * d, 0, c.x + w, i * d, 0, i ? soft : hard]);
      if (rows.length < 700) this._strokes(F, rows, { width: 1 });
    }
    // which way the axes point, bottom left
    _triad(F) {
      const len = this.three ? 30 : 26,
        ox = this.three ? 46 : 22,
        oy = this.three ? 46 : 22,
        W = F.w / F.r,
        H = F.h / F.r;
      if (W < 220 || H < 160) return;
      const P = new Float32Array(16);
      P[0] = 2 / W;
      P[5] = 2 / H;
      P[12] = P[13] = -1;
      P[15] = 1;
      const V = { ...F, P, T: [0, 0, 0], R: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]), E: [0, 0, 1], ortho: true, wpp: 1 / F.r },
        col = [this.th.accent, mix(this.th.river, this.th.ink, 0.1), mix(this.th.ink, this.th.bg, 0.42)],
        glyph = [
          [-3, -4, 3, 4, -3, 4, 3, -4],
          [-3, 4, 0, 0, 3, 4, 0, 0, 0, 0, 0, -4],
          [-3, 4, 3, 4, 3, 4, -3, -4, -3, -4, 3, -4],
        ],
        ax = [0, 1, 2].slice(0, this.three ? 3 : 2).map(k => ({ k, x: F.axes[0][k], y: F.axes[1][k], z: F.axes[2][k] }));
      ax.sort((a, b) => a.z - b.z);
      const rows = [];
      for (const { k, x, y } of ax) {
        const c = col[k],
          l = Math.hypot(x, y),
          ex = ox + len * x,
          ey = oy + len * y;
        rows.push([ox, oy, 0, ex, ey, 0, c]);
        if (l > 0.25) {
          const ux = x / l,
            uy = y / l;
          rows.push(
            [ex, ey, 0, ex - 6 * ux - 3.4 * uy, ey - 6 * uy + 3.4 * ux, 0, c],
            [ex, ey, 0, ex - 6 * ux + 3.4 * uy, ey - 6 * uy - 3.4 * ux, 0, c],
          );
        }
        const gx = ex + (l > 0.12 ? (11 * x) / l : 9),
          gy = ey + (l > 0.12 ? (11 * y) / l : 9),
          g = glyph[k];
        for (let i = 0; i < g.length; i += 4) rows.push([gx + g[i], gy + g[i + 1], 0, gx + g[i + 2], gy + g[i + 3], 0, c]);
      }
      // a halo in the background colour keeps it readable on top of a coloured picture
      this._strokes(
        V,
        rows.map(r => [...r.slice(0, 6), this.th.bg]),
        { width: 5, alpha: 0.75 },
      );
      this._strokes(V, rows, { width: 1.7 });
    }

    /* ---------- pictures ---------- */
    async snapshot(scale = 2, { bg = true } = {}) {
      const gl = this.gl,
        c = this.canvas;
      if (!this.ok || this.lost) throw Error('There is no picture to save.');
      const W = c.clientWidth || 800,
        H = c.clientHeight || 500,
        cap = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), 8192),
        r = Math.min(Math.max(0.25, scale), cap / W, cap / H),
        w = Math.round(W * r),
        h = Math.round(H * r),
        multi = gl.createFramebuffer(),
        plain = gl.createFramebuffer(),
        colour = gl.createRenderbuffer(),
        depth = gl.createRenderbuffer(),
        result = gl.createRenderbuffer(),
        n = Math.min(4, gl.getParameter(gl.MAX_SAMPLES)),
        px = new Uint8Array(4 * w * h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, multi);
      gl.bindRenderbuffer(gl.RENDERBUFFER, colour);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.RGBA8, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colour);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.DEPTH24_STENCIL8, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, plain);
      gl.bindRenderbuffer(gl.RENDERBUFFER, result);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, result);
      this._paint(multi, w, h, r, bg);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, multi);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, plain);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, plain);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(multi);
      gl.deleteFramebuffer(plain);
      for (const b of [colour, depth, result]) gl.deleteRenderbuffer(b);
      this.render();
      const out = document.createElement('canvas');
      out.width = w;
      out.height = h;
      const x = out.getContext('2d'),
        im = x.createImageData(w, h);
      for (let j = 0; j < h; j++) {
        const from = 4 * w * (h - 1 - j),
          to = 4 * w * j;
        for (let i = 0; i < 4 * w; i += 4) {
          const a = bg ? 255 : px[from + i + 3],
            k = a && a < 255 ? 255 / a : 1; // stored multiplied by alpha
          im.data[to + i] = px[from + i] * k;
          im.data[to + i + 1] = px[from + i + 1] * k;
          im.data[to + i + 2] = px[from + i + 2] * k;
          im.data[to + i + 3] = a;
        }
      }
      x.putImageData(im, 0, 0);
      return new Promise((done, fail) => out.toBlob(b => (b ? done(b) : fail(Error('The picture could not be made.'))), 'image/png'));
    }
    destroy() {
      this._stop();
      if (this.frame) cancelAnimationFrame(this.frame);
      if (this.ro) this.ro.disconnect();
      for (const f of this.off) f();
      if (this.gl) {
        this._free(this.g);
        for (const L of this.layers.values()) this._free(L.gpu);
        const x = this.gl.getExtension('WEBGL_lose_context');
        if (x) x.loseContext();
      }
      this.ok = false;
      this.geo = this.prep = this.tree = this.field = null;
      this.layers.clear();
    }
  }
  Viewer.maps = Object.keys(MAPS)
    .filter(id => !MAPS[id].hidden)
    .map(id => ({ id, label: MAPS[id].label }));
  Viewer.mouse = { left: 'rotate', middle: 'pan', right: 'pan', shiftLeft: 'pan', ctrlLeft: 'zoom' };
  Viewer.table = table;
  MR.Viewer = Viewer;
})(typeof globalThis !== 'undefined' ? globalThis : self);
