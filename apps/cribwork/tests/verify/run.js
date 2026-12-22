/* Runs the checks in cases.js and prints a table.  node tests/verify/run.js [id ...]
   All of them except the slow ones (HERTZ3, minutes), or only the ids given. Writes results.json (ids that were not run keep their last result). */
const fs = require('fs'), path = require('path');
const cases = require('./cases'), { TR } = cases, out = path.join(__dirname, 'results.json');
const n = (v) => (typeof v !== 'number' ? String(v) : !isFinite(v) ? String(v) : +v.toPrecision(5) + ''), pc = (g, w) => (w === 0 ? 100 * g : 100 * (g / w - 1)), word = (e) => (Math.abs(e) <= 2 ? 'pass' : Math.abs(e) <= 5 ? 'close' : 'MISS');
(async () => {
  await TR.la.ready();
  const want = process.argv.slice(2), pick = cases.filter((c) => (want.length ? want.includes(c.id) : !c.slow)), old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')).cases || {} : {}, count = {};
  for (const c of pick) {
    const t = Date.now(), row = { title: c.title, source: c.source, target: c.target, unit: c.unit, how: c.how };
    try {
      const q = await c.run(); row.value = q.value; row.error = +pc(q.value, c.target).toFixed(3); row.verdict = q.verdict || word(row.error); row.nodes = q.m && q.m.mesh ? q.m.nn : undefined;
      if (q.applied && q.m) { const F = q.held || q.m.held(), size = q.scale || Math.hypot(...q.applied); row.reaction = +((100 * Math.hypot(...F.map((v, i) => v + q.applied[i]))) / size).toPrecision(3); if (row.reaction > 0.1) row.verdict += ', reactions off'; }
      if (q.also) row.also = Object.fromEntries(Object.entries(q.also).map(([k, [g, w]]) => [k, { value: g, target: w, error: +pc(g, w).toFixed(3), verdict: word(pc(g, w)) }]));
      if (q.note) row.note = q.note; const w = q.m && q.m.r && q.m.r.warnings; if (w && w.length) row.warnings = w;
    } catch (e) { row.verdict = 'STOPPED'; row.note = e.message + (e.hint ? ' | ' + e.hint : ''); if (!e.plain) row.note += ' @ ' + String(e.stack).split('\n')[1].trim(); }
    row.seconds = (Date.now() - t) / 1000; old[c.id] = row; count[row.verdict] = (count[row.verdict] || 0) + 1;
    console.log(`${c.id.padEnd(8)} ${row.verdict.padEnd(7)} target ${n(c.target).padStart(10)} got ${n(row.value).padStart(10)} ${c.unit.padEnd(5)} ${row.error === undefined ? '' : (row.error > 0 ? '+' : '') + row.error.toFixed(2) + '%'}${row.reaction === undefined ? '' : '  reactions ' + row.reaction + '%'}  nn ${row.nodes || '-'} ${row.seconds.toFixed(1)}s  ${c.title}`);
    for (const k in row.also || {}) { const a = row.also[k]; console.log(`${' '.repeat(9)}${a.verdict.padEnd(7)} target ${n(a.target).padStart(10)} got ${n(a.value).padStart(10)}       ${a.error > 0 ? '+' : ''}${a.error.toFixed(2)}%  ${k}`); }
    if (row.note) console.log(' '.repeat(9) + row.note); for (const w of row.warnings || []) console.log(' '.repeat(9) + 'warning: ' + w.slice(0, 220));
  }
  fs.writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), version: TR.version, backend: TR.la.backend, cases: old }, null, 1));
  console.log(Object.entries(count).map(([k, v]) => v + ' ' + k).join(', '));
})();
