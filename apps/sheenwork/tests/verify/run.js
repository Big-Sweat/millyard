/* Runs the checks the app shows and prints them.  node tests/verify/run.js [text in the id]     A miss is reported, not hidden; only a miss that isn't listed here fails the run. */
const SW = require('../load'), team = require('../team'), KNOWN = ['PO-0.1-1', 'PO-1-3', 'PO-3-10', // spheres too small for physical optics
  'PLATE-HARD-FRONT', 'PLATE-HARD-EDGE', 'DIH90-OUT', 'DIH98-IN', 'DIH98-OUT', 'RAY-ALMOND-10.25-H', 'RAY-ALMOND-10.25-V', 'RAY-ALMOND-3.5-H', 'RAY-ALMOND-3.5-V', 'COAT-MOM-THICK', 'COAT-RAY-100P']; // waves passed from edge to edge, and soft edges of shadows, are left out; so are waves guided by a coating, and a thick coating is treated as flat
(async () => {
  let bad = 0; const want = process.argv[2] || '', solved = {}, n = { pass: 0, close: 0, MISS: 0 };
  for (const c of SW.checks.filter((q) => q.id.includes(want))) {
    if (c.wave && !solved[c.wave]) { const t = Date.now(); solved[c.wave] = await team(c.wave); console.log(`      full wave, ${c.wave}: ${solved[c.wave].N} unknowns, ${((Date.now() - t) / 1000).toFixed(1)}s`); }
    const r = SW.runCheck(c, c.wave && solved[c.wave].got); n[r.verdict]++; if (r.verdict === 'MISS' && !KNOWN.includes(c.id)) bad++;
    console.log(r.verdict.padEnd(6) + c.id.padEnd(26) + (r.curve ? `${r.points.length} points`.padStart(43) + `  rms ${r.rms.toFixed(2)} dB`.padStart(13) : ` expected ${r.target.toPrecision(6).padStart(12)}  got ${r.value.toPrecision(6).padStart(12)}  ${(c.exact && !c.inDB ? r.percent.toFixed(4) + ' %' : r.dB.toFixed(3) + ' dB').padStart(11)}`) + `  ${r.seconds.toFixed(1)}s  ${c.title}${r.note ? '\n' + ' '.repeat(32) + r.note : ''}`);
  }
  console.log(`${n.pass} pass, ${n.close} close, ${n.MISS} miss`); process.exit(bad ? 1 : 0);
})();
