/* Cuts any surface into triangles of about the same size, for the full-wave solver: split long sides, close up short ones, turn sides round for
   better shapes, and slide points along the surface (after Botsch & Kobbelt, Symposium on Geometry Processing, 2004).
   Sharp edges, rims and corners stay where they are, and every point stays on the shape that was loaded. */
(function () {
  'use strict';
  const SW = globalThis.SW;
  /* M: a prepared model; h: side length wanted, in metres  ->  { P, T } with the same winding as M */
  SW.remesh = function (M, h, o) {
    o = o || {}; const X = Array.from(M.P), BIG = 2 ** 26; let T = Array.from(M.T); const crease = Math.cos(((o.crease || 30) * Math.PI) / 180), key = (a, b) => (a < b ? a * BIG + b : b * BIG + a), near = nearest(M), limit = o.limit || 400000;
    const dist2 = (a, b) => (X[3 * a] - X[3 * b]) ** 2 + (X[3 * a + 1] - X[3 * b + 1]) ** 2 + (X[3 * a + 2] - X[3 * b + 2]) ** 2;
    const normal = (a, b, c) => { const ux = X[3 * b] - X[3 * a], uy = X[3 * b + 1] - X[3 * a + 1], uz = X[3 * b + 2] - X[3 * a + 2], vx = X[3 * c] - X[3 * a], vy = X[3 * c + 1] - X[3 * a + 1], vz = X[3 * c + 2] - X[3 * a + 2], x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.sqrt(x * x + y * y + z * z); return l > 1e-300 ? [x / l, y / l, z / l, l / 2] : [0, 0, 0, 0]; };
    const edges = () => { const E = new Map(); for (let t = 0; t < T.length; t += 3) for (let c = 0; c < 3; c++) { const k = key(T[t + c], T[t + ((c + 1) % 3)]), l = E.get(k); if (l) l.push(t); else E.set(k, [t]); } return E; };
    /* sharp edges, found once on the shape as loaded */
    const sharp = new Set(); { const E = edges(); for (const [k, l] of E) { if (l.length !== 2) { sharp.add(k); continue; } const p = normal(T[l[0]], T[l[0] + 1], T[l[0] + 2]), q = normal(T[l[1]], T[l[1] + 1], T[l[1] + 2]); if (p[3] && q[3] && p[0] * q[0] + p[1] * q[1] + p[2] * q[2] < crease) sharp.add(k); } }
    /* tips: corners where the surface comes to a point */
    const tips = new Set(); { const turn = new Float64Array(X.length / 3); for (let t = 0; t < T.length; t += 3) for (let c = 0; c < 3; c++) { const v = T[t + c], a = T[t + ((c + 1) % 3)], b = T[t + ((c + 2) % 3)], u = [0, 1, 2].map((d) => X[3 * a + d] - X[3 * v + d]), w = [0, 1, 2].map((d) => X[3 * b + d] - X[3 * v + d]); turn[v] += Math.atan2(Math.hypot(...SW.cross(u, w)), SW.dot(u, w)); } turn.forEach((q, v) => { if (q > 0 && q < 2 * Math.PI - 0.6) tips.add(v); }); for (const k of sharp) { tips.delete(Math.floor(k / BIG)); tips.delete(k % BIG); } }
    /* currents crowd at a sharp tip, so triangles shrink to 0.3 h there and grow back over two sides' length */
    const tipAt = [...tips].map((v) => [X[3 * v], X[3 * v + 1], X[3 * v + 2]]), grade = (x, y, z) => { let f = 1; for (const q of tipAt) { const d = 0.3 + (0.35 * Math.hypot(x - q[0], y - q[1], z - q[2])) / h; if (d < f) f = d; } return f; }, size2 = tipAt.length ? (a, b) => grade((X[3 * a] + X[3 * b]) / 2, (X[3 * a + 1] + X[3 * b + 1]) / 2, (X[3 * a + 2] + X[3 * b + 2]) / 2) ** 2 : () => 1;
    /* 0 free, 1 on a sharp edge, 2 fixed: an end, a branch or a turn of one */
    const kinds = () => { const at = new Map(), K = new Uint8Array(X.length / 3); for (const k of sharp) { const a = Math.floor(k / BIG), b = k % BIG; (at.get(a) || at.set(a, []).get(a)).push(b); (at.get(b) || at.set(b, []).get(b)).push(a); } for (const [v, l] of at) { K[v] = 2; if (l.length === 2) { const [a, b] = l, u = [0, 1, 2].map((c) => X[3 * v + c] - X[3 * a + c]), w = [0, 1, 2].map((c) => X[3 * b + c] - X[3 * v + c]); if (SW.dot(u, w) > 0.9 * Math.hypot(...u) * Math.hypot(...w)) K[v] = 1; } } for (const v of tips) K[v] = 2; return K; };
    const split = (max) => {
      for (let pass = 0; pass < 40; pass++) {
        const mid = new Map(), m2 = max * max; for (let t = 0; t < T.length; t += 3) { /* only the longest side of a triangle is cut, so thin ones get better, not worse */ let best = m2, at = -1; for (let c = 0; c < 3; c++) { const d = dist2(T[t + c], T[t + ((c + 1) % 3)]) / size2(T[t + c], T[t + ((c + 1) % 3)]); if (d > best * (1 + 1e-12)) { best = d; at = c; } } if (at >= 0) { const a = T[t + at], b = T[t + ((at + 1) % 3)], k = key(a, b); if (!mid.has(k)) { mid.set(k, X.length / 3); X.push((X[3 * a] + X[3 * b]) / 2, (X[3 * a + 1] + X[3 * b + 1]) / 2, (X[3 * a + 2] + X[3 * b + 2]) / 2); if (sharp.delete(k)) { sharp.add(key(a, X.length / 3 - 1)); sharp.add(key(b, X.length / 3 - 1)); } } } }
        if (!mid.size) return; const U = []; for (let t = 0; t < T.length; t += 3) {
          const v = [T[t], T[t + 1], T[t + 2]], m = [0, 1, 2].map((c) => mid.get(key(v[c], v[(c + 1) % 3]))), n = m.filter((q) => q !== undefined).length;
          if (!n) U.push(...v); else if (n === 3) U.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]);
          else if (n === 1) { const c = m.findIndex((q) => q !== undefined); U.push(v[c], m[c], v[(c + 2) % 3], m[c], v[(c + 1) % 3], v[(c + 2) % 3]); }
          else { const c = m.findIndex((q) => q === undefined), a = v[c], b = v[(c + 1) % 3], d = v[(c + 2) % 3], p = m[(c + 1) % 3], q = m[(c + 2) % 3]; U.push(p, d, q); if (dist2(a, p) < dist2(b, q)) U.push(a, b, p, a, p, q); else U.push(a, b, q, b, p, q); }
        } T = U; if (T.length / 3 > limit) throw Error(`This would need more than ${limit.toLocaleString('en')} triangles.`);
      }
    };
    const around = () => { const A = Array.from({ length: X.length / 3 }, () => []); for (let t = 0; t < T.length; t += 3) for (let c = 0; c < 3; c++) A[T[t + c]].push(t); return A; };
    const collapse = (min, max) => {
      const A = around(), K = kinds(), E = [...edges().keys()].map((k) => [dist2(Math.floor(k / BIG), k % BIG) / size2(Math.floor(k / BIG), k % BIG), k]).filter((q) => q[0] < min * min).sort((a, b) => a[0] - b[0]), ring = (v) => { const s = new Set(); for (const t of A[v]) for (let c = 0; c < 3; c++) if (T[t + c] !== v) s.add(T[t + c]); return s; };
      for (const [, k] of E) {
        const a = Math.floor(k / BIG), b = k % BIG; if (!A[a].length || !A[b].length || dist2(a, b) >= min * min * size2(a, b) || !A[a].some((t) => T[t] === b || T[t + 1] === b || T[t + 2] === b)) continue; const line = sharp.has(k);
        for (const [v, u] of K[a] <= K[b] ? [[a, b], [b, a]] : [[b, a], [a, b]]) { // v moves onto u
          if (K[v] === 2 || (K[v] === 1 && !line)) continue; const rv = ring(v), ru = ring(u), both = [...rv].filter((q) => ru.has(q)), shared = A[v].filter((t) => T[t] === u || T[t + 1] === u || T[t + 2] === u); if (both.length !== shared.length) continue;
          let ok = true; for (const q of rv) if (q !== u && dist2(q, u) > max * max * size2(q, u)) { ok = false; break; }
          if (ok) for (const t of A[v]) { if (shared.includes(t)) continue; const w = [T[t], T[t + 1], T[t + 2]], p = normal(...w), q = normal(...w.map((i) => (i === v ? u : i))); if (q[3] < 1e-3 * min * min * 0 + 1e-300 || (p[3] > 1e-6 * min * min && p[0] * q[0] + p[1] * q[1] + p[2] * q[2] < 0.8)) { ok = false; break; } const L = Math.max(dist2(w[0], w[1]), dist2(w[1], w[2]), dist2(w[2], w[0])); if (q[3] < 0.02 * L && q[3] < p[3]) { ok = false; break; } }
          if (!ok) continue;
          if (K[v] === 1) { sharp.delete(k); for (const q of rv) if (sharp.delete(key(v, q))) sharp.add(key(u, q)); }
          for (const t of shared) for (let c = 0; c < 3; c++) { const w = T[t + c]; if (w !== v) A[w] = A[w].filter((q) => q !== t); }
          for (const t of A[v]) if (!shared.includes(t)) { for (let c = 0; c < 3; c++) if (T[t + c] === v) T[t + c] = u; A[u].push(t); } for (const t of shared) T[t] = -1; A[v] = []; break;
        }
      }
      const U = []; for (let t = 0; t < T.length; t += 3) if (T[t] >= 0) U.push(T[t], T[t + 1], T[t + 2]); T = U;
    };
    const turn = () => {
      const E = edges(), cot = (a, b, c) => { const u = [0, 1, 2].map((d) => X[3 * a + d] - X[3 * c + d]), w = [0, 1, 2].map((d) => X[3 * b + d] - X[3 * c + d]), x = SW.cross(u, w); return SW.dot(u, w) / (Math.hypot(...x) + 1e-300); }, touched = new Set();
      for (const [k, l] of E) {
        if (l.length !== 2 || sharp.has(k) || touched.has(l[0]) || touched.has(l[1])) continue; const [s, t] = l; let a = Math.floor(k / BIG), b = k % BIG; const third = (q) => { for (let c = 0; c < 3; c++) if (T[q + c] !== a && T[q + c] !== b) return T[q + c]; }, c = third(s), d = third(t); if (c === d || E.has(key(c, d)) || cot(a, b, c) + cot(a, b, d) >= -1e-6) continue;
        for (let i = 0; i < 3; i++) if (T[s + i] === b && T[s + ((i + 1) % 3)] === a) { const q = a; a = b; b = q; break; } // a then b in triangle s
        const p = normal(T[s], T[s + 1], T[s + 2]), q = normal(T[t], T[t + 1], T[t + 2]), n = [p[0] * p[3] + q[0] * q[3], p[1] * p[3] + q[1] * q[3], p[2] * p[3] + q[2] * q[3]], l2 = Math.hypot(...n), x = normal(a, d, c), y = normal(d, b, c); if (!x[3] || !y[3] || SW.dot(x, n) < 0.85 * l2 || SW.dot(y, n) < 0.85 * l2) continue;
        T[s] = a; T[s + 1] = d; T[s + 2] = c; T[t] = d; T[t + 1] = b; T[t + 2] = c; E.set(key(c, d), [s, t]); touched.add(s); touched.add(t);
      }
    };
    const slide = () => {
      const K = kinds(), n = X.length / 3, S = new Float64Array(3 * n), W = new Float64Array(n), NN = new Float64Array(3 * n); for (let t = 0; t < T.length; t += 3) { const q = normal(T[t], T[t + 1], T[t + 2]); if (tipAt.length) q[3] /= grade(X[3 * T[t]], X[3 * T[t] + 1], X[3 * T[t] + 2]) ** 2; for (let c = 0; c < 3; c++) { const v = T[t + c]; W[v] += q[3]; for (let d = 0; d < 3; d++) { NN[3 * v + d] += q[d] * q[3]; S[3 * v + d] += (q[3] * (X[3 * T[t] + d] + X[3 * T[t + 1] + d] + X[3 * T[t + 2] + d])) / 3; } } }
      for (let v = 0; v < n; v++) if (W[v] && !K[v]) { const p = [0, 1, 2].map((d) => X[3 * v + d] + 0.8 * (S[3 * v + d] / W[v] - X[3 * v + d])), r = near(p); for (let d = 0; d < 3; d++) X[3 * v + d] = r[d]; }
    };
    /* flat triangles cut inside a bulge and outside a hollow; moving points by the average gap keeps the volume and the echo right */
    const level = () => {
      const K = kinds(), n = X.length / 3, S = new Float64Array(n), W = new Float64Array(n), NN = new Float64Array(3 * n);
      for (let t = 0; t < T.length; t += 3) { const q = normal(T[t], T[t + 1], T[t + 2]), c = [0, 1, 2].map((d) => (X[3 * T[t] + d] + X[3 * T[t + 1] + d] + X[3 * T[t + 2] + d]) / 3), r = near(c), gap = (r[0] - c[0]) * q[0] + (r[1] - c[1]) * q[1] + (r[2] - c[2]) * q[2]; for (let i = 0; i < 3; i++) { const v = T[t + i]; W[v] += q[3]; S[v] += 0.75 * gap * q[3]; for (let d = 0; d < 3; d++) NN[3 * v + d] += q[d] * q[3]; } }
      for (let v = 0; v < n; v++) if (W[v] && !K[v]) { const l = Math.hypot(NN[3 * v], NN[3 * v + 1], NN[3 * v + 2]), g = Math.max(-0.1 * h, Math.min(0.1 * h, S[v] / W[v])); if (l > 0) for (let d = 0; d < 3; d++) X[3 * v + d] += (g * NN[3 * v + d]) / l; }
    };
    const rounds = o.rounds || 7; for (let i = 0; i < rounds; i++) { split((4 / 3) * h); collapse(0.8 * h, (4 / 3) * h); turn(); turn(); slide(); if (o.note) o.note((i + 1) / rounds); } turn(); if (o.level !== false) level();
    const used = new Map(), Q = [], U = T.map((v) => { let q = used.get(v); if (q === undefined) { q = Q.length / 3; used.set(v, q); Q.push(X[3 * v], X[3 * v + 1], X[3 * v + 2]); } return q; }); return { P: Float64Array.from(Q), T: Uint32Array.from(U) };
  };

  /* The side length to use: `per` triangles to the wavelength, and never too coarse to hold the shape itself */
  SW.meshSize = (M, lam, per) => Math.min(lam / (per || 10), M.closed ? Math.max(M.size / 40, (0.75 * Math.abs(M.fc.volume)) / M.fc.area) : Math.sqrt(M.fc.area) / 10);
  /* about how many unknowns that gives: three sides to every two triangles */
  SW.unknowns = (M, h) => Math.round((1.5 * M.fc.area) / (0.433 * (0.96 * h) ** 2));

  /* nearest point on the model's surface, through its box tree */
  function nearest(M) {
    const { box, node, X } = M.tree, stack = new Int32Array(256), gap = (q, p) => { let s = 0; for (let c = 0; c < 3; c++) { const a = box[6 * q + c] - p[c], b = p[c] - box[6 * q + 3 + c], v = a > 0 ? a : b > 0 ? b : 0; s += v * v; } return s; };
    return (p) => {
      let best = Infinity, r = p, sp = 0; stack[sp++] = 0;
      while (sp) {
        const q = stack[--sp]; if (gap(q, p) >= best) continue; if (node[2 * q + 1] < 0) { const l = q + 1, m = node[2 * q]; if (gap(l, p) < gap(m, p)) { stack[sp++] = m; stack[sp++] = l; } else { stack[sp++] = l; stack[sp++] = m; } continue; }
        for (let i = node[2 * q], e = i + node[2 * q + 1]; i < e; i++) { const o = 9 * i, a = [X[o], X[o + 1], X[o + 2]], u = [X[o + 3], X[o + 4], X[o + 5]], v = [X[o + 6], X[o + 7], X[o + 8]], w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]], uu = SW.dot(u, u), uv = SW.dot(u, v), vv = SW.dot(v, v), wu = SW.dot(w, u), wv = SW.dot(w, v), D = uu * vv - uv * uv; let s = (vv * wu - uv * wv) / D, t = (uu * wv - uv * wu) / D;
          const go = (s, t) => { const x = [a[0] + s * u[0] + t * v[0], a[1] + s * u[1] + t * v[1], a[2] + s * u[2] + t * v[2]], d = (x[0] - p[0]) ** 2 + (x[1] - p[1]) ** 2 + (x[2] - p[2]) ** 2; if (d < best) { best = d; r = x; } }, in1 = (v) => Math.max(0, Math.min(1, v));
          if (D > 0 && s >= 0 && t >= 0 && s + t <= 1) go(s, t); else { go(in1(wu / uu), 0); go(0, in1(wv / vv)); const z = in1((wv - wu + uu - uv) / (uu + vv - 2 * uv)); go(1 - z, z); } }
      }
      return r;
    };
  }
})();
