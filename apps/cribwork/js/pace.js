/* Cribwork pace: how long each way of solving the equations takes on this computer, so that "Automatic" can pick the quickest instead of guessing.

   Ways   'one'  iterative on one core (browser)      'all'   iterative on every core (desktop engine)      'card'  graphics card
          'one+' 'all+'  direct factor, kept only to recognise a model that was solved before: what a factor costs depends on the shape of a part, not just its size
   run    { e: way, n: equations, nz: numbers in the matrix, its: iterations (for 8 digits), prep: seconds before the first one or null, step: seconds for each, at: date,
            heat?, test? from the speed test, part? started from a guess or stopped early, so its is no guide, cold? the card's programs were built during it }
   Time   = prep(size) + iterations(size, model) x step(size). Each of the three is a line through the measurements in log-log scale in which near sizes and new runs
            count most. That follows fixed costs at small sizes and memory limits at large ones without a formula for either.
   State  { v, cores, card, runs }, plain JSON. The page keeps it (app.pref('pace')) and sends it along with every solve; the worker sends new runs back with the result.

     TR.pace.use(stored)                  start from what the page kept (anything unreadable counts as nothing)
     TR.pace.choose(q, state?)            q = {n, nz, turning, heat, card: TR.gpu.info(), or null when nobody asked it, native} -> {card, e, how: 'iter'|'direct', known, ratio, why}
     TR.pace.iterates(q)                  is the iterative solver the one to try first on the processor?
     TR.pace.pcg(A, b, o)                 TR.la.pcg with a stopwatch. o.hurry: give up early when it settles slowly (R.gave)
     TR.pace.note(run) , take()           write a run down; hand over the new ones
     TR.pace.merge(stored, taken)         the page's side of take()
     TR.pace.verdict(state, {native, card})   what Automatic will do on this computer, in a sentence */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {}), P = (TR.pace = {}), DAY = 864e5, ln = Math.log, clock = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;
  P.margin = 1.15; // the card has to be this much quicker
  P.least = 100000; // equations from which the card, and the iterative solver ahead of a direct factor, are worth thinking about
  P.big = 2e6; // with every core at hand and nothing measured, the card is asked only from here
  const FAR = ln(6), THIN = ln(1.6), SAME = ln(1.3), KEEP = 4, SLOW = 1200; // SLOW: iterations that cost about as much as a direct factor of the same part

  /* ---------- what is kept ---------- */
  const WAYS = ['one', 'all', 'card', 'one+', 'all+'], num = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
  const good = (r) => !!r && typeof r === 'object' && WAYS.includes(r.e) && num(r.n, 1, 1e10) && num(r.nz, 1, 1e13) && num(r.its, 0, 1e7) && (r.prep === null || num(r.prep, 0, 1e6)) && num(r.step, 1e-9, 1e5) && num(r.at, 1, Date.now() + DAY);
  const blank = () => ({ v: 1, cores: 0, card: '', runs: [] });
  P.clean = function (s) {
    const o = blank(); if (!s || typeof s !== 'object' || s.v !== 1) return o; if (num(s.cores, 1, 4096)) o.cores = s.cores; if (typeof s.card === 'string') o.card = s.card.slice(0, 200);
    for (const r of Array.isArray(s.runs) ? s.runs.slice(-200) : []) if (good(r)) { const q = { e: r.e, n: r.n, nz: r.nz, its: r.its, prep: r.prep, step: r.step, at: r.at }; for (const k of ['heat', 'test', 'part', 'cold']) if (r[k]) q[k] = 1; o.runs.push(q); } return o;
  };
  /* another number of cores is another computer: start over. Another graphics card (or the other one of a laptop) makes only the card's runs worthless */
  const tune = (s, hw) => { if (hw.cores && hw.cores !== s.cores) { if (s.cores) s.runs = []; s.cores = hw.cores; } if (hw.card && hw.card !== s.card) { if (s.card) s.runs = s.runs.filter((r) => r.e !== 'card'); s.card = hw.card; } return s; };
  P.tune = tune;
  /* newest last; of runs alike in way and size only the last few stay, so twenty Newton steps don't push out everything else */
  const add = (s, r) => { if (!good(r)) return s; let k = 1; for (let i = s.runs.length - 1; i >= 0; i--) { const q = s.runs[i]; if (q.e === r.e && !q.heat === !r.heat && !q.test === !r.test && Math.abs(ln(q.nz / r.nz)) < SAME && ++k > KEEP) s.runs.splice(i, 1); } s.runs.push(r); return s; };
  P.add = add;

  /* ---------- the prediction ---------- */
  /* value at x of a line through [x, ln value, weight]: near points count most, and with few of them the slope stays close to the usual one */
  function read(pts, x, slope) {
    let W = 0, mx = 0, my = 0, xx = 0, xy = 0; const w = pts.map((p) => p[2] / (0.1 + (p[0] - x) ** 2)); pts.forEach((p, i) => { W += w[i]; mx += w[i] * p[0]; my += w[i] * p[1]; }); mx /= W; my /= W;
    pts.forEach((p, i) => { xx += w[i] * (p[0] - mx) ** 2; xy += w[i] * (p[0] - mx) * (p[1] - my); }); return Math.exp(my + ((xy + 0.1 * W * slope) / (xx + 0.1 * W)) * (x - mx));
  }
  const sizeOf = (q) => q.nz || 40 * q.n;
  const twin = (s, q, ok) => { for (let i = s.runs.length - 1; i >= 0; i--) { const r = s.runs[i]; if (r.n === q.n && r.nz === q.nz && !r.test && ok(r)) return r; } return null; }; // the last run of this very model
  /* {secs, prep, its, thin} for way e, or null when nothing near this size was measured. thin: the nearest measurement is some way off, or old */
  function guess(s, e, q) {
    const x = ln(sizeOf(q)), now = Date.now(), all = s.runs.filter((r) => r.e === e); let near = Infinity, fresh = false; for (const r of all) { const d = Math.abs(ln(r.nz) - x); near = Math.min(near, d); if (d < THIN && now - r.at < 45 * DAY) fresh = true; } if (near > FAR) return null;
    const w = all.map((r, i) => { let k = 0; for (let j = i + 1; j < all.length; j++) if (Math.abs(ln(all[j].nz / r.nz)) < SAME) k++; return 0.7 ** k * 0.5 ** (Math.max(0, now - r.at) / (30 * DAY)) * (!r.heat === !q.heat ? 1 : 0.1) + 1e-9; }); // old runs fade, by age and by what came after them
    const line = (of, slope, only) => { const pts = []; all.forEach((r, i) => { const v = of(r); if (v > 0 && (!only || only(r))) pts.push([ln(r.nz), ln(v), w[i] * (r.cold ? 0.2 : 1)]); }); return pts.length ? read(pts, x, slope) : 0; };
    const prep = line((r) => r.prep, 1), step = line((r) => r.step, 1), its = expect(s, e, q); return { secs: prep + its * step, prep, its, step, thin: !fresh };
  }
  /* iterations: what this very model took before. If that was with another way, its share over the usual count carries across. Else the usual count: the test block's when it was run */
  function usual(s, e, x) { let l = s.runs.filter((r) => r.e === e && !r.part && r.its > 0); if (l.some((r) => r.test)) l = l.filter((r) => r.test); return l.length ? read(l.map((r) => [ln(r.nz), ln(r.its), 1]), x, 0.15) : 0; }
  function expect(s, e, q) { const x = ln(sizeOf(q)), me = twin(s, q, (r) => r.e === e && !r.part && r.its > 0); if (me) return me.its; const o = twin(s, q, (r) => !/\+/.test(r.e) && r.e !== e && !r.part && r.its > 0), b = usual(s, e, x) || 60, u = o && usual(s, o.e, x); return u ? (b * o.its) / u : b; }
  P.guess = (e, q, s) => guess(s || P.now, e, q);
  /* what a direct factor took on this very model */
  const direct = (s, e, q) => { const r = twin(s, q, (r) => r.e === e + '+'); return r && { secs: (r.prep || 0) + r.step, thin: false }; };

  /* ---------- the choice ---------- */
  const proc = (q) => ((q.native === undefined ? TR.la && TR.la.backend === 'native' : q.native) ? 'all' : 'one');
  const name = (e, s) => (e === 'card' ? 'the graphics card' : e === 'all' && s.cores > 1 ? (s.cores === 2 ? 'both cores' : 'all ' + s.cores + ' cores') : 'one core'), cap = (t) => t[0].toUpperCase() + t.slice(1), Name = (e, s) => cap(name(e, s).replace(/^the /, ''));
  P.name = (e, s) => Name(e, s || P.now);
  /* "3 times", for a person: no more digits than the measurement is worth */
  P.times = (r) => (r < 1.95 ? Math.round(10 * r) / 10 : r < 4.8 ? Math.round(2 * r) / 2 : r < 20 ? Math.round(r) : Math.round(r / 5) * 5) + ' times';
  /* A large solid goes to the iterative solver first: it is through before a direct factor has its order worked out, and one that settles slowly is stopped early
     (hurry, below). Shells and beams, small models, and a model whose factor is known to be quicker keep the direct one. */
  P.iterates = function (q, state) {
    const s = state || P.now, e = proc(q); if (q.n < P.least || q.turning > 0.3) return false; const d = direct(s, e, q); if (!d) return true; const g = guess(s, e, q); return !g || g.secs < P.margin * d.secs;
  };
  P.choose = function (q, state) {
    const s = state || P.now, e = proc(q), me = Name(e, s), o = { card: false, e, how: P.iterates(q, s) ? 'iter' : 'direct', known: false, ratio: 0, why: '' }, end = (card, why) => { if (card) { o.card = true; o.e = 'card'; o.how = 'iter'; } o.why = why; return o; };
    if (q.n >= (q.least || P.least) && q.turning > 0.3) return end(false, me + ': shells and beams solve better there than on the graphics card.');
    if (q.n < (q.least || P.least) || !q.card) return end(false, ''); // small: any engine is quick, and there is nothing to explain
    if (!q.card.ok || q.card.software) return end(false, me + ': no graphics card answered.');
    const g = guess(s, 'card', q), p = o.how === 'iter' ? guess(s, e, q) : direct(s, e, q);
    if (!g || !p) {
      if (e === 'one') return end(true, 'Graphics card: usually much faster than one core for a model this large.');
      return q.n >= P.big ? end(true, `Graphics card: the usual choice for a model this large. It hasn’t been timed against ${name(e, s)} yet; the speed test does that.`)
        : ((o.untimed = !g), end(false, me + (g ? ': the safe choice until both have been timed at this size.' : ': the graphics card hasn’t been timed on this computer yet. The speed test does that.')));
    }
    let card = p.secs > P.margin * g.secs; const win = card ? g : p, lose = card ? p : g, r = lose.secs / win.secs, more = lose.secs - win.secs; o.known = true; o.ratio = r; o.guess = { card: g.secs, processor: p.secs };
    /* Close, and the slower of the two was never timed near this size: use that one once, and the next choice rests on a measurement. Only where it costs less than a second and a quarter
       of the solve; anything dearer is left to the speed test, which people start themselves. */
    if (lose.thin && !q.plain && more < Math.min(1, 0.25 * win.secs)) return end(!card, `${Name(card ? e : 'card', s)}: close to ${name(card ? 'card' : e, s)} at this size, so this solve times it.`);
    return end(card, r < P.margin ? `${me}: about as fast as the graphics card for this size.` : `${Name(card ? 'card' : e, s)}: about ${P.times(r)} faster than ${name(card ? e : 'card', s)} for this size.`);
  };
  /* for the report, once the work is done: who did it and, when Automatic chose, why. slow: why the iterative solver was left for the direct one */
  P.told = function (want, card, direct, slow) {
    const s = P.now; tune(s, P.hardware()); const c = card && card.q && card.q.choice, e = card && card.used ? 'card' : proc({}), o = { engine: Name(e, s) }; if ((want && want !== 'auto') || !c || !c.why) return o; if (c.untimed) o.untimed = true;
    if (c.card && e !== 'card') o.why = o.engine + ': the graphics card couldn’t do this one.'; else o.why = direct && c.how === 'iter' ? `${o.engine}, with the direct solver${slow ? ': ' + slow : ''}.` : c.why; return o;
  };

  /* ---------- the stopwatch, in the worker ---------- */
  P.now = blank(); let news = [];
  P.hardware = () => { const la = TR.la, i = TR.gpu && TR.gpu.info ? TR.gpu.info() : null; return { cores: la && la.backend === 'native' ? la.threads() : (globalThis.navigator && navigator.hardwareConcurrency) || 1, card: i && i.ok && !i.software ? P.cardId(i) : '' }; };
  P.use = (stored) => { P.now = P.clean(stored); for (const r of news) add(P.now, r); return tune(P.now, P.hardware()); };
  P.note = (r) => { r = Object.assign({ at: Date.now() }, r); if (!good(r)) return; tune(P.now, P.hardware()); add(P.now, r); add({ runs: news }, r); };
  P.take = () => { if (!news.length) return null; const o = Object.assign({}, P.hardware(), { runs: news }); news = []; return o; };
  P.merge = function (stored, got) {
    const s = P.clean(stored); if (!got || !Array.isArray(got.runs)) return s; tune(s, got); const again = new Set(got.runs.filter((r) => r && r.test).map((r) => r.e)); s.runs = s.runs.filter((r) => !r.test || !again.has(r.e)); // a new speed test takes the place of the last one
    for (const r of got.runs) add(s, r); return s;
  };
  P.pcg = function (A, b, o) {
    o = o || {}; const { hurry, heat, test, onIter, ...rest } = o, tol = o.tol || 1e-8, t0 = clock(); let t2 = 0, n2 = 0, far = 0;
    const R = TR.la.pcg(A, b, Object.assign(rest, { onIter(it, res) {
      if (it <= 2) { t2 = clock(); n2 = it; } if (hurry && it >= 150 && it % 10 === 0) { const all = (it * ln(tol)) / ln(Math.min(res, 0.999)); if (it >= SLOW || all > SLOW) { far = Math.min(1e5, Math.max(all, SLOW)); return false; } } // at this rate it won't be done in time
      return onIter ? onIter(it, res) : undefined;
    } })), secs = clock() - t0; R.gave = !!far && !R.ok; R.secs = secs;
    if (R.iters - n2 > 3 && (R.ok || R.gave) && A.P) { R.step = (t0 + secs - t2) / (R.iters - n2); R.prep = Math.max(0, secs - R.iters * R.step); if (A.P.n >= 20000 || test) P.note({ e: TR.la.backend === 'native' ? 'all' : 'one', n: A.P.n, nz: A.P.nnz, its: ((R.gave ? far : R.iters) * 8) / -Math.log10(tol), prep: R.prep, step: R.step, heat, test, part: o.x0 && !R.gave ? 1 : 0 }); }
    return R;
  };
  /* one solve on the card. prep: seconds of a fresh set-up, null when the last one was still good */
  let warm = false; P.warm = () => { warm = true; };
  P.card = function (A, R, o) { const i = TR.gpu.info(); if (!R || !R.ok || !(R.iters > 0) || !i || i.software) return; P.note({ e: 'card', n: A.P.n, nz: A.P.nnz, its: (R.iters * 8) / -Math.log10(o.tol || 1e-8), prep: o.prep == null ? null : Math.max(0, o.prep - (o.test ? 0 : R.compile || 0)), step: R.time / R.iters, heat: o.heat, test: o.test, part: o.x0 ? 1 : 0, cold: warm || R.compile != null ? 0 : 1 }); warm = true; }; // building the card's programs happens once, so it isn't held against it
  P.direct = (A, prep, step) => { if (A.P.n >= P.least) P.note({ e: proc({}) + '+', n: A.P.n, nz: A.P.nnz, its: 1, prep, step: Math.max(step, 1e-6) }); };

  /* ---------- the graphics card's name ---------- */
  P.cardId = (i) => (i.vendor + ' ' + i.name).trim();
  P.cardName = function (i) {
    if (!i || !i.name) return ''; const v = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple', qualcomm: 'Qualcomm', arm: 'Arm' }[String(i.vendor).toLowerCase()] || i.vendor || '', n = /^(rdna|gcn|xe|gen)[-\d]/i.test(i.name) ? i.name.toUpperCase().replace('-', ' ') : /^[a-z]/.test(i.name) ? cap(i.name).replace(/-/g, ' ') : i.name; // browsers often give the family only: "blackwell"
    return !v || n.toLowerCase().includes(v.toLowerCase()) ? n : v + ' ' + n;
  };
  /* does this look like the chip built into the processor? Laptops with a separate card have both, and the system decides which one a program gets */
  P.builtIn = function (i) { const t = i ? P.cardId(i).toLowerCase() : ''; if (/nvidia|geforce|rtx|quadro|apple/.test(t)) return false; if (/intel/.test(t)) return !/xe-(2)?hpg|arc(\(tm\))? (pro )?[ab]\d/.test(t); return /amd|radeon|ati /.test(t) && /graphics|gcn-5|vega \d|radeon \d{3}m/.test(t); };

  /* ---------- in a sentence ---------- */
  P.verdict = function (state, hw) {
    const s = P.clean(state), native = !!hw.native, e = native ? 'all' : 'one', who = name(e, s), size = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + ' million' : n.toLocaleString('en-US'));
    if (!hw.card) return `Automatic will use ${who} on this computer.`; const has = (k) => s.runs.filter((r) => r.e === k).map((r) => r.n), a = has('card'), b = has(e); if (!a.length || !b.length) return '';
    const most = Math.max(...a.filter((n) => b.some((m) => n < 4 * m))), ask = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 25, 30, 40].map((k) => k * 1e5).filter((n) => n <= 1.05 * most), pick = ask.map((n) => P.choose({ n, nz: 39.4 * n, native, card: { ok: true }, plain: true }, s).card); let i = pick.length; while (i > 0 && pick[i - 1]) i--; // from ask[i] up the card wins every time
    if (!pick.length) return ''; if (i === pick.length) return `Automatic will use ${who} on this computer. The graphics card wasn’t clearly faster at any size up to ${size(+most.toPrecision(2))} equations.`;
    return i ? `Automatic will use ${who} up to about ${size(ask[i])} equations, and the graphics card for larger models.` : `Automatic will use the graphics card for models of ${size(P.least)} equations and more, and ${who} below that.`;
  };
})();
