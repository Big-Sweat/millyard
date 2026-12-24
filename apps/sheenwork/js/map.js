/* Which parts of the shape reflect the most. Every bit of surface, bounce and edge has its own share of the echo, with a phase. Shares close together are
   added with their phases under a soft round window about a wavelength wide, so a flat part that cancels itself shows dark and an edge that doesn't shows bright.
   -> { V: triangle corners, value: dBsm the window alone would echo, top, width } */
(function () {
  'use strict';
  const SW = globalThis.SW;
  /* cur: { g, col } for a full-wave answer, whose currents are used in place of rays */
  SW.map = function (M, tx, rx, k, pol, cur, layers) {
    const lam = (2 * Math.PI) / k, w = Math.max(lam, M.size / 40), cell = w / 3, p = { HH: 0, VV: 1, HV: 2, VH: 3 }[pol], bins = new Map(), S = 4096, id = (a, b, c) => (a + 1024) * S * S + (b + 1024) * S + c + 1024, at = (v, c) => Math.floor((v - M.lo[c]) / cell);
    const add = (re, im, x, y, z) => { const key = id(at(x, 0), at(y, 1), at(z, 2)), m = Math.hypot(re, im) + 1e-300; let b = bins.get(key); if (!b) bins.set(key, (b = [0, 0, 0, 0, 0, 0])); b[0] += re; b[1] += im; b[2] += m * x; b[3] += m * y; b[4] += m * z; b[5] += m; };
    if (cur) SW.mom.shares(cur.g, k, { r: rx.r, p: rx[pol[0]] }, cur.col, add, layers); else SW.ray.solve(M, tx, [{ k, rx }], { layers, patch: Math.max(cell, M.size / 200), note(t, q, re, im, x, y, z) { if (q === p) add(re, im, x, y, z); } });
    for (const b of bins.values()) { b[2] /= b[5]; b[3] /= b[5]; b[4] /= b[5]; }
    /* triangles for the picture, cut small enough to show the pattern */
    const out = [], F = M.fc, side = Math.max(w / 8, M.size / Math.max(20, Math.min(110, 6000 / Math.sqrt(F.n))));
    const cut = (q) => { const e = [0, 1, 2].map((i) => { const a = 3 * i, b = 3 * ((i + 1) % 3); return Math.hypot(q[a] - q[b], q[a + 1] - q[b + 1], q[a + 2] - q[b + 2]); }), m = e.indexOf(Math.max(...e)); if (e[m] <= side) return out.push(...q); const a = 3 * m, b = 3 * ((m + 1) % 3), c = 3 * ((m + 2) % 3), h = [0, 1, 2].map((i) => (q[a + i] + q[b + i]) / 2), A = [q[a], q[a + 1], q[a + 2]], B = [q[b], q[b + 1], q[b + 2]], C = [q[c], q[c + 1], q[c + 2]]; cut([...A, ...h, ...C]); cut([...h, ...B, ...C]); };
    for (let t = 0; t < F.n; t++) cut(Array.from(F.V.subarray(9 * t, 9 * t + 9)));
    const n = out.length / 9, value = new Float32Array(n), reach = 1.25 * w, r = Math.ceil(reach / cell); let top = -Infinity;
    for (let t = 0; t < n; t++) {
      const o = 9 * t, x = (out[o] + out[o + 3] + out[o + 6]) / 3, y = (out[o + 1] + out[o + 4] + out[o + 7]) / 3, z = (out[o + 2] + out[o + 5] + out[o + 8]) / 3, a = at(x, 0), b = at(y, 1), c = at(z, 2); let re = 0, im = 0;
      for (let i = a - r; i <= a + r; i++) for (let j = b - r; j <= b + r; j++) for (let l = c - r; l <= c + r; l++) { const q = bins.get(id(i, j, l)); if (!q) continue; const d2 = ((x - q[2]) ** 2 + (y - q[3]) ** 2 + (z - q[4]) ** 2) / (w * w); if (d2 > 1.5625) continue; const g = Math.exp(-2.5 * d2); re += g * q[0]; im += g * q[1]; }
      value[t] = Math.max(-200, SW.dB(4 * Math.PI * (re * re + im * im) + 1e-30)); if (value[t] > top) top = value[t];
    }
    return { V: Float32Array.from(out), value, top, width: w };
  };
})();
