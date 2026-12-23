/* Any saved case without the program's window: builds the mesh, runs it on the card and all cores, and prints the case's own force reports.
   node tests/run.js case.rillwork [iterations] [name=value ...]      name=value changes a mesh setting, as mesh-part does: cells=230 finer=wing*:3 edges=1
   Environment: CARD=0 leaves the graphics card out, THREADS=n limits the processor. Steady cases with force coefficients; results aren't written into the case. */
const fs = require('fs'),
  MR = require('./load.js'),
  [file, n = 500, ...set] = process.argv.slice(2);
if (!file) throw Error('Say which case: node tests/run.js case.rillwork 1000');
let text;
try {
  text = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (e) {
  throw Error('This case was saved with its results or mesh inside. Save it with Write Case, without data, and use that file.');
}
const { recipe: R, setup: s } = text,
  P = { ...R.params };
for (const q of set) {
  const i = q.indexOf('='),
    v = q.slice(i + 1);
  P[q.slice(0, i)] = v === '' || isNaN(+v) ? v : +v;
}
let t = Date.now(),
  m = MR.build(R.template, P, R.extra);
if (MR.prepareMesh) m = MR.prepareMesh(m, s) || m;
const Q = MR.quality(m);
console.log(`${text.name}: ${m.nc.toLocaleString('en-US')} cells in ${((Date.now() - t) / 1000).toFixed(0)} s, ${Q.bad} inside out`);
for (const z of m.zones) if (!s.bc[z.name]) s.bc[z.name] = MR.defaultBC(z.type, z.name);
const S = new MR.Solver(m, s),
  r = s.ref,
  q = 0.5 * r.rho * r.U ** 2 * r.A,
  say = () =>
    (s.monitors || [])
      .filter(M => M.kind === 'coef')
      .map(M => {
        const F = S.forces(M.zones),
          w = MR.forceWays(r, m.dim, M.angle)[M.dir];
        return `${M.name} ${((F.x * w[0] + F.y * w[1] + F.z * w[2]) / q).toFixed(5)}`;
      })
      .join('  ');
t = Date.now();
for (let i = 1; i <= +n; i++) {
  const h = S.iterate();
  if (i % Math.max(1, Math.round(+n / 20)) === 0)
    console.log(
      String(i).padStart(6),
      say(),
      ' continuity',
      h.cont.toExponential(1),
      ((Date.now() - t) / i).toFixed(0),
      'ms a step',
      S.held && S.held.n ? `held at the gas limit: ${S.held.n} cells near ${[S.held.x, S.held.y, S.held.z].map(x => +x.toPrecision(4))}` : '',
    );
}
console.log('memory', (process.memoryUsage().rss / 1e9).toFixed(1), 'GB');
process.exit(0);
