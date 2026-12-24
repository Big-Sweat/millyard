/* Physical optics for bare metal. The lit side carries J = 2 n x H of the incoming wave, the dark side none, and the far field is the sum
   over triangles. The phase across each flat triangle is integrated exactly, so a triangle may be many wavelengths wide.
     F = -jk/(2 pi) * sum  e_rx . (n x (k_in x e_tx)) * integral exp(jk (s - k_in).r) dS
   Method: physical optics as in Knott, Shaeffer & Tuley, Radar Cross Section. The triangle integral is written as a divided difference of exp(jt)
   over the three corner phases, which stays accurate when corners share a phase (own derivation).
   Not here yet: shadows cast by one part on another, bounces, and edges. A sphere has none of the three. */
(function () {
  'use strict';
  const SW = globalThis.SW, po = (SW.po = {}), out = [0, 0];

  /* mean of exp(jt) over a triangle whose corner phases are x, y, z -> out */
  function mean(x, y, z) {
    let t; if (x > y) { t = x; x = y; y = t; } if (y > z) { t = y; y = z; z = t; } if (x > y) { t = x; x = y; y = t; }
    const w = z - x;
    if (w < 0.02) { const c = (x + y + z) / 3, v = ((x - c) * (x - c) + (y - c) * (y - c) + (z - c) * (z - c)) / 24, m = 1 - v; out[0] = m * Math.cos(c); out[1] = m * Math.sin(c); return; }
    const p = (y - x) / 2, q = (z - y) / 2, sp = p < 1e-4 ? 1 - (p * p) / 6 : Math.sin(p) / p, sq = q < 1e-4 ? 1 - (q * q) / 6 : Math.sin(q) / q, a = (x + y) / 2, b = (y + z) / 2;
    const re = sq * Math.cos(b) - sp * Math.cos(a), im = sq * Math.sin(b) - sp * Math.sin(a);
    out[0] = (2 * im) / w; out[1] = (-2 * re) / w;
  }
  po.mean = (x, y, z) => { mean(x, y, z); return [out[0], out[1]]; };

  /* fc: SW.shapes.facets(...)   tx, rx: SW.look(...) toward the transmitter and the receiver   k: wavenumber
     -> { HH, VV, HV, VH } each [re, im] in metres; first letter receives, second transmits */
  po.field = function (fc, k, tx, rx) {
    const ki = tx.r.map((v) => -v), wx = k * (rx.r[0] - ki[0]), wy = k * (rx.r[1] - ki[1]), wz = k * (rx.r[2] - ki[2]), { V, N, A, n } = fc;
    const hH = SW.cross(ki, tx.H), hV = SW.cross(ki, tx.V);
    /* e.(n x h) = n.(h x e), so each pair of polarisations needs one fixed vector */
    const cv = [SW.cross(hH, rx.H), SW.cross(hV, rx.V), SW.cross(hV, rx.H), SW.cross(hH, rx.V)], s = new Float64Array(8);
    for (let t = 0; t < n; t++) {
      const nx = N[3 * t], ny = N[3 * t + 1], nz = N[3 * t + 2]; if (nx * ki[0] + ny * ki[1] + nz * ki[2] >= 0) continue; // faces away from the radar
      const o = 9 * t; mean(wx * V[o] + wy * V[o + 1] + wz * V[o + 2], wx * V[o + 3] + wy * V[o + 4] + wz * V[o + 5], wx * V[o + 6] + wy * V[o + 7] + wz * V[o + 8]);
      const re = out[0] * A[t], im = out[1] * A[t];
      for (let c = 0; c < 4; c++) { const g = nx * cv[c][0] + ny * cv[c][1] + nz * cv[c][2]; s[2 * c] += g * re; s[2 * c + 1] += g * im; }
    }
    const f = k / (2 * Math.PI), z = (c) => [f * s[2 * c + 1], -f * s[2 * c]]; // times -jk/(2 pi)
    return { HH: z(0), VV: z(1), HV: z(2), VH: z(3) };
  };
  po.sigma = (F) => 4 * Math.PI * (F[0] * F[0] + F[1] * F[1]);

  /* size of the current on each triangle, over that of the incoming magnetic field: 0 in the dark, up to 2 */
  po.current = function (fc, tx, pol) {
    const ki = tx.r.map((v) => -v), h = SW.cross(ki, tx[pol]), J = new Float32Array(fc.n);
    for (let t = 0; t < fc.n; t++) { const nn = [fc.N[3 * t], fc.N[3 * t + 1], fc.N[3 * t + 2]]; if (SW.dot(nn, ki) < 0) J[t] = 2 * Math.hypot(...SW.cross(nn, h)); }
    return J;
  };
  /* what physical optics gives for a perfectly round sphere, by calculus and with no mesh, over pi a^2.  It tells mesh error from method error. */
  po.sphere = function (x) { const q = 2 * x, s = Math.sin(q), c = Math.cos(q), re = s / q + (c - 1) / (q * q), im = -c / q + s / (q * q); return 4 * x * x * (re * re + im * im); };
  /* How finely to cut a sphere (icosahedron sides) so the mesh error stays small beside the method's own.
     Rounded up to a few set sizes, so nearby frequencies share a mesh instead of each making one. */
  po.sphereCut = (x) => { const n = Math.max(8, po.finer * Math.sqrt(x)); return Math.ceil(8 * Math.pow(1.2, Math.ceil(Math.log(n / 8) / Math.log(1.2) - 1e-9)) - 1e-9); }; po.finer = 6;
  const kept = new Map();
  po.sphereMesh = (R, n) => { const key = R + '/' + n; if (!kept.has(key)) { if (kept.size > 3) kept.delete(kept.keys().next().value); kept.set(key, SW.shapes.facets(SW.shapes.sphere(R, n))); } return kept.get(key); };
})();
