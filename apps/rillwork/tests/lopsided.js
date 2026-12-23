/* Where two neighbours sit very unevenly across a face that matters to both. In a gas such pairs can lose touch and run away.
   node tests/lopsided.js case.rillwork [name=value ...] */
process.env.NATIVE = '0';
const fs = require('fs'),
  MR = require('./load.js'),
  [file, ...set] = process.argv.slice(2),
  R = JSON.parse(fs.readFileSync(file, 'utf8')).recipe,
  P = { ...R.params };
for (const q of set) {
  const i = q.indexOf('='),
    v = q.slice(i + 1);
  P[q.slice(0, i)] = v === '' || isNaN(+v) ? v : +v;
}
const m = MR.build(R.template, P, R.extra),
  g = MR.geometry(m),
  A = new Float64Array(m.nc),
  L = [],
  S = f => Math.hypot(g.Sx[f], g.Sy[f], g.Sz[f]),
  D = (f, q) => Math.abs((g.fx[f] - g.cx[q]) * g.Sx[f] + (g.fy[f] - g.cy[q]) * g.Sy[f] + (g.fz[f] - g.cz[q]) * g.Sz[f]) / S(f) + 1e-300;
for (let f = 0; f < m.nf; f++) {
  A[m.owner[f]] += S(f);
  if (f < m.nInt) A[m.neigh[f]] += S(f);
}
for (let f = 0; f < m.nInt; f++) {
  const a = D(f, m.owner[f]),
    b = D(f, m.neigh[f]);
  if (S(f) > 0.05 * A[m.owner[f]] && S(f) > 0.05 * A[m.neigh[f]]) L.push([Math.max(a / b, b / a), f]);
}
L.sort((a, b) => b[0] - a[0]);
console.log(m.nc, 'cells; faces with one side more than', [20, 50, 200].map(k => `${k} times farther: ${L.filter(q => q[0] > k).length}`).join(', '));
for (const [r, f] of L.slice(0, 10)) console.log('  ', r.toFixed(0).padStart(6), 'to 1 at', [g.fx[f], g.fy[f], g.fz[f]].map(x => x.toFixed(3)).join(', '));
process.exit(0);
