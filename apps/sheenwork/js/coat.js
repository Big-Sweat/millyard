/* Coatings on metal.  A coating is a list of layers from the metal outward, each { e, ei, m, mi, d }: permittivity e - j ei, permeability m - j mi (both relative,
   losses typed as positive numbers) and thickness d in metres. The shape's surface is the outside of the coating.
   Each layer is a length of transmission line across the coating (Balanis, Advanced Engineering Electromagnetics, ch. 5), ended by the metal's short circuit.
   Impedances are over that of free space.  [re, im] pairs throughout. */
(function () {
  'use strict';
  const SW = globalThis.SW, coat = (SW.coat = {}), c = (SW.cx = {
    mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]], div: (a, b) => { const q = 1 / (b[0] * b[0] + b[1] * b[1]); return [(a[0] * b[0] + a[1] * b[1]) * q, (a[1] * b[0] - a[0] * b[1]) * q]; },
    add: (a, b) => [a[0] + b[0], a[1] + b[1]], sub: (a, b) => [a[0] - b[0], a[1] - b[1]], scale: (a, s) => [a[0] * s, a[1] * s], abs: (a) => Math.hypot(a[0], a[1]), exp: (a) => { const e = Math.exp(a[0]); return [e * Math.cos(a[1]), e * Math.sin(a[1])]; },
    /* the root that dies away going in: imaginary part below zero */
    root: (a) => { const r = Math.hypot(a[0], a[1]); let x = Math.sqrt((r + a[0]) / 2), y = Math.sqrt(Math.max(0, r - a[0]) / 2); if (a[1] > 0) x = -x; return y === 0 ? [x, 0] : [x, -y]; }
  });
  coat.on = (l) => !!(l && l.length);
  coat.thick = (l) => (l || []).reduce((a, q) => a + q.d, 0);
  /* surface impedance at wavenumber k for a wave arriving at an angle whose cosine is cs: [E across the plane of incidence, E in it] */
  coat.z = function (layers, k, cs) {
    const s2 = 1 - cs * cs; let ze = [0, 0], zm = [0, 0];
    for (const l of layers) {
      const e = [l.e, -l.ei], m = [l.m, -l.mi], n = c.root(c.sub(c.mul(e, m), [s2, 0])), q = c.exp(c.mul([0, -2 * k * l.d], n)), t = c.div([1 - q[0], -q[1]], [1 + q[0], q[1]]); // t = j tan(k n d)
      const go = (Z, z) => c.mul(Z, c.div(c.add(z, c.mul(Z, t)), c.add(Z, c.mul(z, t)))); ze = go(c.div(m, n), ze); zm = go(c.div(n, e), zm);
    }
    return [ze, zm];
  };
  /* reflection: E across the plane (metal gives -1), H across the plane (metal gives +1) */
  coat.reflect = function (layers, k, cs) { const [e, m] = coat.z(layers, k, cs); return [c.div([e[0] * cs - 1, e[1] * cs], [e[0] * cs + 1, e[1] * cs]), c.div([cs - m[0], -m[1]], [cs + m[0], m[1]])]; };
  /* both, for 0 to 1 in the cosine: 4 numbers a step */
  coat.steps = 2048;
  let kept = []; // the last few, as a sweep over angles asks for the same one again and again
  coat.table = function (layers, k) { const key = JSON.stringify([layers, k]), had = kept.find((q) => q[0] === key); if (had) return had[1]; const T = new Float64Array(4 * (coat.steps + 2)); for (let i = 0; i <= coat.steps; i++) { const [a, b] = coat.reflect(layers, k, Math.max(1e-9, i / coat.steps)); T.set([a[0], a[1], b[0], b[1]], 4 * i); } T.copyWithin(4 * coat.steps + 4, 4 * coat.steps, 4 * coat.steps + 4); kept = [[key, T], ...kept.slice(0, 3)]; return T; };
  coat.look = function (T, cs, out) { const x = Math.min(1, cs) * coat.steps, i = Math.min(coat.steps - 1, Math.floor(x)), f = x - i; for (let q = 0; q < 4; q++) out[q] = T[4 * i + q] * (1 - f) + T[4 * i + 4 + q] * f; return out; };
  /* how much a flat coated sheet sends back at right angles, in dB below bare metal */
  coat.loss = (layers, f) => 20 * Math.log10(c.abs(coat.reflect(layers, (2 * Math.PI * f) / SW.c0, 1)[0]));
  /* what is wrong with a layer, or '' */
  coat.wrong = (l) => (!(l.d > 0) ? 'A layer needs a thickness.' : !(l.e > 0) && !(l.ei > 0) ? 'A layer needs a permittivity.' : !(l.m > 0) && !(l.mi > 0) ? 'A layer needs a permeability.' : l.ei < 0 || l.mi < 0 ? 'Losses can’t be below zero.' : '');
})();
