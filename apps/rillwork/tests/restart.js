/* Does Initialize really start over? Every example runs a little, then everything the run changed is spoiled, then the same run again after Initialize:
   it has to give the same numbers. node tests/restart.js [example ...] */
process.env.CARD = '0';
const MR = require('./load.js'),
  only = process.argv.slice(2),
  K = ['u', 'v', 'w', 'p', 'T', 'k', 'e', 'nt', 's', 'mut', 'md', 'rho'];
let bad = 0,
  n = 0;
const walk = (S, put) => {
  const seen = new Set([S.m, S.g, S.s_, S.zb]),
    go = (o, at, d) => {
      if (!o || typeof o !== 'object' || seen.has(o) || d > 4) return;
      seen.add(o);
      if (ArrayBuffer.isView(o)) return void (/Float/.test(o.constructor.name) && at !== 'S.wth' && put(at, o)); // wth: geometry, made on first use
      for (const k of Object.keys(o)) go(o[k], at + '.' + k, d + 1);
    };
  go(S, 'S', 0);
};
for (const x of MR.testCases()) {
  if (only.length && !only.includes(x.id)) continue;
  const S = MR.testSolver(x);
  if (S.m.nc > 40000) continue;
  const init = () => S.initialize(JSON.parse(JSON.stringify(x.init || { mode: 'hybrid' }))),
    run = () => {
      for (let i = 0; i < 4; i++) S.tr ? S.advance(3) : S.iterate();
      return K.map(k => Float64Array.from(S[k]));
    };
  init();
  const before = new Map();
  walk(S, (at, a) => before.set(a, a.slice()));
  const A = run(),
    dirty = [];
  walk(S, (at, a) => {
    const q = before.get(a);
    if (!q || a.some((v, i) => v !== q[i])) dirty.push(a);
  });
  for (const a of dirty) a.fill(NaN);
  let off = 0,
    why = '';
  try {
    init();
    const B = run();
    K.forEach((k, i) => {
      let d = 0,
        t = 0;
      for (let c = 0; c < A[i].length; c++) ((d += (A[i][c] - B[i][c]) ** 2), (t += A[i][c] ** 2));
      const q = Math.sqrt(d / (t || 1));
      if (!(q <= off)) ((off = q), (why = k));
    });
  } catch (e) {
    off = NaN;
    why = e.message.slice(0, 60);
  }
  n++;
  const ok = off < 1e-9;
  if (!ok) bad++;
  console.log(x.id.padEnd(20), ok ? 'starts over cleanly' : 'LEAKS ' + why + ' ' + off);
}
console.log(bad ? bad + ' of ' + n + ' leak' : 'all ' + n + ' start over cleanly');
process.exit(bad ? 1 : 0);
