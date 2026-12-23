/* Rillwork studies: sweep a setting, find the value that does the job, check the mesh, write the report.
   Page side only. The first part is plain logic with no DOM (tested in Node through MR.study);
   the second part drives the open case through the app object; the third part draws the panels. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});

  /* =====================================================================
     1. Logic: numbers, tables, searching, mesh checks
     ===================================================================== */
  const isNum = v => typeof v === 'number' && isFinite(v);
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clean = v => (v === 0 ? 0 : +v.toPrecision(12)); // hide rounding dust such as 0.30000000000000004

  // short, readable numbers: four figures, powers of ten only when they help
  function fmt(v, d = 4) {
    if (typeof v === 'string') return v;
    if (!isNum(v)) return '–';
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e7 || a < 1e-3) {
      const [m, e] = v.toExponential(Math.max(0, d - 2)).split('e');
      return +m + 'e' + +e;
    }
    if (a >= 10 ** d) return String(Math.round(v));
    return String(+v.toPrecision(d));
  }
  const int = v => (isNum(v) ? Math.round(v).toLocaleString('en-US') : '–');
  const pct = (v, d = 2) => (isNum(v) ? fmt(Math.abs(v) * 100, d) + '%' : '–');
  function duration(ms) {
    if (!isNum(ms)) return '';
    const s = ms / 1000;
    if (s < 1.5) return 'about a second';
    if (s < 55) return 'about ' + (s < 10 ? Math.round(s) : Math.round(s / 5) * 5) + ' s';
    const m = s / 60;
    if (m < 1.5) return 'about a minute';
    if (m < 55) return 'about ' + Math.round(m) + ' min';
    const hr = Math.floor(m / 60 + 0.05),
      rest = Math.max(0, Math.round((m - hr * 60) / 5) * 5);
    return 'about ' + (hr || 1) + ' h' + (hr && rest ? ' ' + rest + ' min' : '');
  }

  // comma-separated text that spreadsheets open safely
  function csv(rows) {
    const cell = v => {
      if (v === null || v === undefined || (typeof v === 'number' && !isFinite(v))) return '';
      if (typeof v === 'number') return String(v);
      let s = String(v);
      if (/^[=@\t\r]|^[+-](?![\d.])/.test(s)) s = "'" + s; // keep a spreadsheet from running it as a formula
      return /[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  /* ---------- lists of values ---------- */
  function parseList(text) {
    const s = String(text || '').trim();
    if (!s) throw Error('Enter at least one value.');
    const num = t => {
      const v = Number(t);
      if (t.trim() === '' || !isFinite(v)) throw Error('"' + t.trim() + '" is not a number.');
      return v;
    };
    const m = /^(\S+)\s+to\s+(\S+)\s+(?:by|step|in steps of)\s+(\S+)$/i.exec(s);
    if (m) {
      const [a, b, h] = [num(m[1]), num(m[2]), Math.abs(num(m[3]))];
      if (!h) throw Error('The step must not be zero.');
      const n = Math.floor(Math.abs(b - a) / h + 1e-9);
      if (n > 500) throw Error('That makes ' + (n + 1) + ' values. Use a bigger step.');
      return Array.from({ length: n + 1 }, (_, i) => clean(a + Math.sign(b - a || 1) * i * h));
    }
    const out = [];
    for (const t of s.split(/[\s,;]+/)) if (t) out.push(num(t));
    return out.filter((v, i) => out.indexOf(v) === i);
  }
  function values(spec) {
    if (spec.mode === 'list') return parseList(spec.text);
    const a = Number(spec.from),
      b = Number(spec.to),
      n = Math.round(Number(spec.n));
    if (spec.from === '' || spec.to === '' || !isFinite(a) || !isFinite(b)) throw Error('Enter where the range starts and ends.');
    if (!(n >= 1)) throw Error('Enter how many values to try.');
    if (n > 200) throw Error('Use 200 values or fewer.');
    if (n === 1 || a === b) return [a];
    if (spec.log) {
      if (!(a > 0 && b > 0)) throw Error('Spacing by ratio needs both ends above zero.');
      return Array.from({ length: n }, (_, i) => clean(a * Math.pow(b / a, i / (n - 1))));
    }
    return Array.from({ length: n }, (_, i) => clean(a + ((b - a) * i) / (n - 1)));
  }

  /* ---------- points of a study, and the order to run them in ----------
     lists: one list of values per input. outer: index of an input that is slow to change (it rebuilds the mesh). */
  function plan(lists, how = 'grid', outer = -1) {
    if (lists.length === 1) return { points: lists[0].map(v => [v]), order: lists[0].map((_, i) => i) };
    const [A, B] = lists;
    if (how === 'pairs') {
      if (A.length !== B.length) throw Error('Matching pairs need the same number of values: you have ' + A.length + ' and ' + B.length + '.');
      return { points: A.map((v, i) => [v, B[i]]), order: A.map((_, i) => i) };
    }
    const points = [];
    for (const b of B) for (const a of A) points.push([a, b]);
    // run row by row and back again, so each point starts from its neighbour; the slow input changes least often
    const order = [],
      n = A.length,
      m = B.length;
    if (outer === 0) for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) order.push((i % 2 ? m - 1 - j : j) * n + i);
    else for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) order.push(j * n + (j % 2 ? n - 1 - i : i));
    return { points, order };
  }

  class Stopped extends Error {}

  /* A list of runs that can stop, carry on, and survive failures. */
  class Batch {
    constructor(points, order) {
      this.rows = points.map((x, i) => ({ i, x, status: 'waiting', y: null, note: '', ms: 0, iters: 0 }));
      this.order = order || points.map((_, i) => i);
    }
    static from(data) {
      const b = new Batch([], []);
      b.rows = data.rows.map(r => ({ ...r, status: r.status === 'running' ? 'waiting' : r.status }));
      b.order = data.order;
      return b;
    }
    count(status) {
      return this.rows.filter(r => r.status === status).length;
    }
    get left() {
      return this.count('waiting') + this.count('running');
    }
    retry() {
      for (const r of this.rows) if (r.status === 'failed') Object.assign(r, { status: 'waiting', note: '' });
    }
    // time still needed, from the points already run (the latest ones say most about the next one)
    eta(perPoint) {
      const t = this.rows
        .filter(r => r.status === 'done' && r.ms)
        .sort((a, b) => a.at - b.at)
        .slice(-4)
        .map(r => r.ms);
      const each = t.length ? t.reduce((a, b) => a + b, 0) / t.length : perPoint;
      return each ? each * this.left : NaN;
    }
    // exec(row, previous) returns {y, note, iters, keep}; it throws Stopped to pause and any other Error to fail that row
    async go(exec, changed = () => {}) {
      let prev = null;
      for (const i of this.order) {
        const r = this.rows[i];
        if (r.status !== 'waiting') continue;
        r.status = 'running';
        r.note = '';
        changed(r);
        const t = Date.now();
        try {
          const got = await exec(r, prev);
          Object.assign(r, got, { status: 'done', ms: Date.now() - t, at: Date.now() });
          prev = r;
        } catch (e) {
          if (e instanceof Stopped) {
            r.status = 'waiting';
            changed(r);
            return 'stopped';
          }
          Object.assign(r, { status: 'failed', note: String((e && e.message) || e), y: null, ms: Date.now() - t });
          prev = null; // never start the next point from a broken solution
        }
        changed(r);
      }
      return 'finished';
    }
  }

  /* ---------- finding a value ----------
     f(x) is an expensive run that returns a number, or NaN when that run failed. goal: 'min' | 'max' | 'target'.
     Every run counts against the budget. All searches are deterministic, so replaying them over stored runs resumes them. */
  class OutOfRuns extends Error {}
  const GOLD = (3 - Math.sqrt(5)) / 2;

  function ledger(f, budget, merit) {
    const P = [];
    const near = (a, b, s) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * s[i]);
    return {
      P,
      async at(x, span) {
        const hit = P.find(p => near(p.x, x, span));
        if (hit) return hit;
        if (P.length >= budget) throw new OutOfRuns();
        const y = await f(x.length === 1 ? x[0] : x),
          p = { x, y, g: isNum(y) ? merit(y) : Infinity };
        P.push(p);
        return p;
      },
      best() {
        return P.reduce((b, p) => (!b || p.g < b.g ? p : b), null);
      },
    };
  }
  const meritOf = (goal, target) => (goal === 'max' ? y => -y : goal === 'target' ? y => Math.abs(y - target) : y => y);

  async function best1(f, lo, hi, o = {}) {
    const { goal = 'min', target = 0, budget = 12, tol = 0.01, ytol = 0.001 } = o,
      span = hi - lo,
      L = ledger(f, budget, meritOf(goal, target)),
      ev = x => L.at([clean(Math.min(hi, Math.max(lo, x)))], [span]);
    if (!(span > 0)) throw Error('The upper limit must be above the lower limit.');
    const finish = (why, within) => {
      const b = L.best();
      if (!b || !isFinite(b.g)) return { why: 'failed', runs: L.P.length, tried: L.P };
      const edge = b.x[0] - lo <= tol * span ? 'low' : hi - b.x[0] <= tol * span ? 'high' : null;
      return { x: b.x, y: b.y, why, within, edge, runs: L.P.length, tried: L.P };
    };
    let a = lo,
      b = hi;
    try {
      if (goal === 'target') {
        const r = await root();
        if (r) return r;
      } else {
        const n = budget >= 9 ? 5 : budget >= 6 ? 4 : 3;
        for (let j = 0; j < n; j++) await ev(lo + (span * j) / (n - 1));
      }
      let r = await brent();
      if (goal === 'target' || r.why !== 'found') return r;
      // spend a few spare runs in the widest gaps, where a better value could still hide
      for (let k = 0; k < 3 && L.P.length + 1 < budget; k++) {
        const x = hiding();
        if (x === null) break;
        const was = L.best(),
          p = await ev(x);
        if (p.g < was.g) r = await brent();
      }
      return finish(r.why, r.within);
    } catch (e) {
      if (e instanceof OutOfRuns) return finish(goal === 'target' ? (L.best().g <= yclose() ? 'found' : 'budget') : 'budget', Math.max(b - a, 0));
      throw e;
    }

    // the middle of the gap whose steepest plausible dip would beat the best run, or null
    function hiding() {
      const s = L.P.filter(p => isFinite(p.g)).sort((p, q) => p.x[0] - q.x[0]),
        top = L.best().g,
        range = Math.max(...s.map(p => p.g)) - top;
      let K = 0,
        out = null,
        low = top - 0.01 * range;
      for (let i = 0; i + 1 < s.length; i++)
        if (s[i + 1].x[0] - s[i].x[0] > 0.02 * span) K = Math.max(K, Math.abs(s[i + 1].g - s[i].g) / (s[i + 1].x[0] - s[i].x[0]));
      for (let i = 0; i + 1 < s.length; i++) {
        const w = s[i + 1].x[0] - s[i].x[0],
          dip = (s[i].g + s[i + 1].g) / 2 - (K * w) / 2;
        if (w > 0.15 * span && dip < low) {
          low = dip;
          out = (s[i].x[0] + s[i + 1].x[0]) / 2;
        }
      }
      return out;
    }
    function yclose() {
      const ys = L.P.map(p => p.y).filter(isNum);
      return ytol * Math.max(Math.abs(target), Math.max(...ys) - Math.min(...ys));
    }
    // look for the target between two runs that fall on either side of it
    async function root() {
      const side = p => Math.sign(p.y - target);
      const pair = () => {
        const s = L.P.filter(p => isNum(p.y)).sort((p, q) => p.x[0] - q.x[0]);
        let best = null;
        for (let i = 0; i + 1 < s.length; i++)
          if (side(s[i]) !== side(s[i + 1]) && (!best || s[i + 1].x[0] - s[i].x[0] < best[1].x[0] - best[0].x[0])) best = [s[i], s[i + 1]];
        return best;
      };
      for (const t of [0, 1, 0.5, 0.25, 0.75]) {
        const p = await ev(lo + t * span);
        if (p.g <= yclose() && isNum(p.y) && L.P.length > 1) return finish('found', 0);
        if (pair()) break;
      }
      let br = pair();
      if (!br) return null; // not crossed anywhere: fall through to the closest value
      let fails = 0,
        prevW = Infinity;
      for (;;) {
        const [p, q] = br,
          w = q.x[0] - p.x[0];
        a = p.x[0];
        b = q.x[0];
        if (w <= tol * span * 0.5) return finish('found', w);
        // inverse interpolation through up to three runs, pulled back to halving when it stops paying
        let x = p.x[0] + ((target - p.y) / (q.y - p.y)) * w;
        const third = L.P.filter(s => isNum(s.y) && s !== p && s !== q).sort((s, t) => s.g - t.g)[0];
        if (third && new Set([p.y, q.y, third.y]).size === 3) {
          const [x0, x1, x2] = [p.x[0], q.x[0], third.x[0]],
            [y0, y1, y2] = [p.y - target, q.y - target, third.y - target],
            z = (x0 * y1 * y2) / ((y0 - y1) * (y0 - y2)) + (x1 * y0 * y2) / ((y1 - y0) * (y1 - y2)) + (x2 * y0 * y1) / ((y2 - y0) * (y2 - y1));
          if (z > x0 && z < x1) x = z;
        }
        if (w > 0.6 * prevW) x = (a + b) / 2;
        prevW = w;
        const edge = 0.04 * w;
        x = Math.min(b - edge, Math.max(a + edge, x));
        const r = await ev(x);
        if (!isNum(r.y)) {
          if (++fails > 2) return finish('failing', w);
          await ev(x + (x - a > b - x ? -0.3 : 0.3) * w);
          br = pair();
          continue;
        }
        if (r.g <= yclose()) return finish('found', Math.min(r.x[0] - a, b - r.x[0]));
        br = pair();
      }
    }
    // Brent's method, started from the runs already made
    async function brent() {
      const s = () => L.P.slice().sort((p, q) => p.x[0] - q.x[0]);
      let S = s(),
        i = S.indexOf(L.best());
      if (!isFinite(S[i].g)) return finish('failed');
      a = S[Math.max(0, i - 1)].x[0];
      b = S[Math.min(S.length - 1, i + 1)].x[0];
      const by = S.filter(p => p.x[0] >= a && p.x[0] <= b).sort((p, q) => p.g - q.g);
      let x = by[0],
        w = by[1] || x,
        v = by[2] || w,
        d = 0,
        e = b - a;
      const t1 = (tol * span) / 2;
      for (;;) {
        const X = x.x[0],
          mid = (a + b) / 2;
        if (Math.max(X - a, b - X) <= 2 * t1) return finish(goal === 'target' ? 'closest' : 'found', Math.max(X - a, b - X));
        let step = null;
        if (Math.abs(e) > t1 && isFinite(w.g) && isFinite(v.g)) {
          const r = (X - w.x[0]) * (x.g - v.g);
          let q = (X - v.x[0]) * (x.g - w.g),
            p = (X - v.x[0]) * q - (X - w.x[0]) * r;
          q = 2 * (q - r);
          if (q > 0) p = -p;
          q = Math.abs(q);
          if (q && Math.abs(p) < Math.abs((q * e) / 2) && p > q * (a - X) && p < q * (b - X)) {
            step = p / q;
            const u = X + step;
            if (u - a < 2 * t1 || b - u < 2 * t1) step = mid >= X ? t1 : -t1;
          }
        }
        if (step === null) {
          e = X >= mid ? a - X : b - X;
          step = GOLD * e;
        } else e = d;
        d = step;
        const u = await ev(X + (Math.abs(step) >= t1 ? step : Math.sign(step || 1) * t1)),
          U = u.x[0];
        if (u.g <= x.g) {
          if (U >= X) a = X;
          else b = X;
          v = w;
          w = x;
          x = u;
        } else {
          if (U < X) a = U;
          else b = U;
          if (u.g <= w.g || w === x) {
            v = w;
            w = u;
          } else if (u.g <= v.g || v === x || v === w) v = u;
        }
      }
    }
  }

  /* Two or three inputs: fit a smooth curved surface through the nearest runs, go to its best point inside a trusted
     region, and shrink or grow that region by how well the surface predicted the result. */
  async function bestN(f, lo, hi, o = {}) {
    const { goal = 'min', target = 0, budget = 24, tol = 0.015, ytol = 0.001, start } = o,
      n = lo.length,
      m = ((n + 1) * (n + 2)) / 2,
      one = Array(n).fill(1);
    if (lo.some((v, i) => !(hi[i] > v))) throw Error('Every upper limit must be above its lower limit.');
    const real = z => z.map((v, i) => clean(lo[i] + Math.min(1, Math.max(0, v)) * (hi[i] - lo[i]))),
      merit = goal === 'target' ? y => (y - target) ** 2 : meritOf(goal, target),
      L = ledger(z => f(real(z)), budget, merit),
      ev = z =>
        L.at(
          z.map(v => clean(Math.min(1, Math.max(0, v)))),
          one,
        ),
      dist = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    const finish = why => {
      const b = L.best();
      if (!b || !isFinite(b.g)) return { why: 'failed', runs: L.P.length, tried: L.P.map(p => ({ ...p, x: real(p.x) })) };
      return {
        x: real(b.x),
        y: b.y,
        why,
        within: D,
        edge: b.x.map(v => (v <= tol ? 'low' : v >= 1 - tol ? 'high' : null)),
        runs: L.P.length,
        tried: L.P.map(p => ({ ...p, x: real(p.x) })),
      };
    };
    let D = 0.35;
    const c = start ? start.map((v, i) => Math.min(0.7, Math.max(0.3, (v - lo[i]) / (hi[i] - lo[i])))) : Array(n).fill(0.5),
      off = d => c.map((v, i) => Math.min(1, Math.max(0, v + (d[i] || 0) * 0.3)));
    try {
      await ev(c);
      for (let i = 0; i < n; i++) for (const s of [1, -1]) await ev(off(one.map((_, j) => (j === i ? s : 0))));
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) await ev(off(one.map((_, k) => (k === i || k === j ? 0.8 : 0))));
      let quiet = 0,
        checks = 0;
      for (;;) {
        const best = L.best();
        if (!isFinite(best.g)) return finish('failed');
        if (goal === 'target') {
          const ys = L.P.map(p => p.y).filter(isNum);
          if (Math.abs(best.y - target) <= ytol * Math.max(Math.abs(target), Math.max(...ys) - Math.min(...ys))) return finish('found');
        }
        if (D < tol) {
          // settled. Spend up to two spare runs on the emptiest part of the whole range before saying so
          const far =
            checks < 2 && L.P.length + 2 < budget
              ? spread(
                  L.P,
                  one.map(() => 0.5),
                  0.5,
                  n,
                )
              : null;
          if (!far) return finish(goal === 'target' ? 'closest' : 'found');
          checks++;
          const p = await ev(far);
          if (p.g < best.g) D = 0.2;
          continue;
        }
        const good = L.P.filter(p => isNum(p.y)).sort((p, q) => dist(p.x, best.x) - dist(q.x, best.x)),
          model = fitQuadratic(good.slice(0, m + 4), best.x, D),
          bad = L.P.filter(p => !isNum(p.y)),
          known = good.filter(p => dist(p.x, best.x) <= 1.7 * D).length >= 2 * n + 1; // enough runs nearby to believe the surface
        const inBox = z => z.map((v, i) => Math.min(1, best.x[i] + D, Math.max(0, best.x[i] - D, v)));
        const cost = z => merit(model(z)) + (bad.some(p => dist(p.x, z) < 0.2 * D) ? Infinity : 0);
        const z = lowest(cost, inBox, best.x, D, n),
          gain = merit(model(best.x)) - cost(z),
          crowd = Math.min(...L.P.map(p => dist(p.x, z)));
        const learn = async () => {
          const far = known ? null : spread(L.P, best.x, D, n);
          if (far) await ev(far);
          else D *= 0.5;
        };
        if (crowd < Math.max(0.12 * D, tol / 4)) {
          await learn();
          continue;
        }
        const p = await ev(z),
          won = best.g - p.g,
          reach = dist(z, best.x) > 0.8 * D;
        if (won > 0.6 * gain && reach) D = Math.min(0.5, 1.7 * D);
        else if (!(won > 0.15 * gain)) await learn();
        const ys = L.P.map(q => q.g).filter(isFinite),
          scale = Math.max(...ys) - Math.min(...ys);
        quiet = Math.abs(won) < 1e-4 * scale ? quiet + 1 : 0;
        if (quiet >= 2 && D < 6 * tol) D = tol / 2;
      }
    } catch (e) {
      if (e instanceof OutOfRuns) return finish('budget');
      throw e;
    }
  }
  // weighted least-squares quadratic through runs {x, y}, centred on c and scaled by s
  function fitQuadratic(P, c, s) {
    const n = c.length,
      terms = z => {
        const t = [1];
        for (let i = 0; i < n; i++) t.push(z[i]);
        for (let i = 0; i < n; i++) for (let j = i; j < n; j++) t.push(z[i] * z[j]);
        return t;
      },
      loc = x => x.map((v, i) => (v - c[i]) / s),
      m = ((n + 1) * (n + 2)) / 2,
      A = Array.from({ length: m }, () => new Float64Array(m + 1)),
      ys = P.map(p => p.y),
      y0 = ys.reduce((a, b) => a + b, 0) / ys.length,
      k = Math.max(...ys.map(y => Math.abs(y - y0))) || 1;
    for (const p of P) {
      const z = loc(p.x),
        t = terms(z),
        r2 = z.reduce((a, v) => a + v * v, 0),
        w = 1 / (0.3 + r2 * r2);
      for (let i = 0; i < m; i++) {
        for (let j = 0; j < m; j++) A[i][j] += w * t[i] * t[j];
        A[i][m] += (w * t[i] * (p.y - y0)) / k;
      }
    }
    for (let i = 0; i < m; i++) A[i][i] += i > n ? 1e-5 : 1e-9; // a touch of damping on the curvature
    for (let i = 0; i < m; i++) {
      let q = i;
      for (let r = i + 1; r < m; r++) if (Math.abs(A[r][i]) > Math.abs(A[q][i])) q = r;
      [A[i], A[q]] = [A[q], A[i]];
      const d = A[i][i] || 1e-12;
      for (let j = i; j <= m; j++) A[i][j] /= d;
      for (let r = 0; r < m; r++) if (r !== i && A[r][i]) for (let j = m; j >= i; j--) A[r][j] -= A[r][i] * A[i][j];
    }
    const b = A.map(r => r[m]);
    return x => y0 + k * terms(loc(x)).reduce((a, t, i) => a + t * b[i], 0);
  }
  // cheap minimum of a model inside a box: grid, then pattern search
  function lowest(cost, box, c, D, n) {
    const g = n === 2 ? 11 : 7;
    let best = c.slice(),
      v = cost(best);
    const idx = Array(n).fill(0);
    for (let k = 0; k < g ** n; k++) {
      let q = k;
      for (let i = 0; i < n; i++) {
        idx[i] = q % g;
        q = Math.floor(q / g);
      }
      const z = box(c.map((x, i) => x + D * ((2 * idx[i]) / (g - 1) - 1))),
        t = cost(z);
      if (t < v) [best, v] = [z, t];
    }
    for (let h = D / g; h > D * 1e-3; ) {
      let moved = false;
      for (let i = 0; i < n; i++)
        for (const s of [h, -h]) {
          const z = box(best.map((x, j) => (j === i ? x + s : x))),
            t = cost(z);
          if (t < v) {
            [best, v] = [z, t];
            moved = true;
          }
        }
      if (!moved) h /= 2;
    }
    return best;
  }
  // the emptiest spot of the trusted region
  function spread(P, c, D, n) {
    let best = null,
      far = 0;
    for (let k = 1; k <= 60 * n; k++) {
      const z = c.map((x, i) => Math.min(1, Math.max(0, x + D * (2 * halton(k, [2, 3, 5][i]) - 1)))),
        d = Math.min(...P.map(p => Math.hypot(...p.x.map((v, i) => v - z[i]))));
      if (d > far) [best, far] = [z, d];
    }
    return far > 0.25 * D ? best : null;
  }
  function halton(i, b) {
    let f = 1,
      r = 0;
    for (; i > 0; i = Math.floor(i / b)) {
      f /= b;
      r += f * (i % b);
    }
    return r;
  }

  /* ---------- mesh independence ----------
     Richardson extrapolation and the grid convergence index, after Roache and the ASME Journal of Fluids Engineering
     procedure (Celik and others, 2008). meshes: [{h, v}] from coarse to fine; h is a representative cell size. */
  function gci(meshes, o = {}) {
    const L = meshes.filter(q => isNum(q.v) && q.h > 0),
      formal = o.order || 2;
    if (L.length < 2) return { state: 'too-few' };
    const f = L[L.length - 1],
      m = L[L.length - 2],
      c = L.length > 2 ? L[L.length - 3] : null,
      e21 = m.v - f.v,
      r21 = m.h / f.h,
      size = Math.max(Math.abs(f.v), 1e-300),
      change = e21 === 0 ? 0 : Math.abs(e21) / size,
      out = { fine: f.v, change, r21, order: null, extrapolated: null, gci: null };
    if (!(r21 > 1.02)) return { ...out, state: 'same-size' };
    const rich = p => f.v - e21 / (Math.pow(r21, p) - 1);
    if (!c) {
      // two meshes: the order has to be assumed, so the safety factor is 3
      return { ...out, state: 'two-meshes', order: formal, extrapolated: rich(formal), gci: (3 * change) / (Math.pow(r21, formal) - 1), safety: 3 };
    }
    const e32 = c.v - m.v,
      r32 = c.h / m.h;
    out.r32 = r32;
    out.ratio = e32 ? e21 / e32 : null;
    const flat = 1e-9 * size;
    if (Math.abs(e21) <= flat) return { ...out, state: 'flat', extrapolated: f.v, gci: 0, safety: 1.25 };
    if (Math.abs(e32) <= flat) return { ...out, state: 'not-settling' };
    const s = Math.sign(e32 / e21);
    let p = Math.abs(Math.log(Math.abs(e32 / e21))) / Math.log(r21);
    for (let k = 0; k < 200; k++) {
      const q = Math.log((Math.pow(r21, p) - s) / (Math.pow(r32, p) - s)),
        nx = Math.abs(Math.log(Math.abs(e32 / e21)) + q) / Math.log(r21);
      if (!isFinite(nx)) break;
      if (Math.abs(nx - p) < 1e-10) {
        p = nx;
        break;
      }
      p = 0.5 * (p + nx);
    }
    out.observed = p;
    // compare like with like when the two refinement steps differ
    const growing =
      Math.abs(e21) * (Math.pow(r32, formal) - 1) >= (Math.abs(e32) * (Math.pow(r21, formal) - 1)) / Math.pow(r21, 0) &&
      Math.abs(e21) >= Math.abs(e32);
    if (growing) return { ...out, state: 'not-settling', order: p };
    const state = s < 0 ? 'oscillating' : 'settling';
    // an observed order far from the scheme's own means the trend is not to be trusted fully: use the cautious version
    const trusted = p >= 0.5 && p <= formal + 1,
      use = trusted ? p : Math.min(Math.max(p, 0.5), formal),
      safety = trusted ? 1.25 : 3;
    Object.assign(out, { state, order: use, trusted, safety, extrapolated: rich(use), gci: (safety * change) / (Math.pow(r21, use) - 1) });
    const c32 = Math.abs(e32) / Math.max(Math.abs(m.v), 1e-300),
      g32 = (safety * c32) / (Math.pow(r32, use) - 1);
    out.asymptotic = out.gci ? g32 / (Math.pow(r21, use) * out.gci) : null;
    return out;
  }
  function gciWords(g, name = 'the result', show = v => fmt(v, 5)) {
    const N = /^[xyz]\b/.test(name) ? name : name[0].toUpperCase() + name.slice(1);
    const band = g.gci !== null && g.gci !== undefined ? 'plus or minus ' + pct(g.gci) : '';
    switch (g.state) {
      case 'too-few':
        return 'At least two meshes have to finish before the mesh can be judged.';
      case 'same-size':
        return 'The two finest meshes are almost the same size, so they say nothing about the effect of the mesh.';
      case 'flat':
        return N + ' did not change at all between the two finest meshes. The mesh is fine enough for this result.';
      case 'two-meshes':
        return (
          N +
          ' changed by ' +
          pct(g.change) +
          ' on the finer mesh. With only two meshes the trend has to be assumed, so the error band is a cautious ' +
          band +
          '. A third mesh would test that.'
        );
      case 'not-settling':
        return (
          N +
          ' is not settling yet: it changed by ' +
          pct(g.change) +
          ' between the two finest meshes, no less than between the coarser ones. These meshes are too coarse for an error estimate, so none is given. Refine further, or check that every mesh ran to convergence.'
        );
      case 'oscillating':
        return (
          N +
          ' moves up and down as the mesh gets finer, by ' +
          pct(g.change) +
          ' at the last step. Treat the error band of ' +
          band +
          ' as a rough guide only; a fourth mesh would show whether it is settling.'
        );
    }
    const end = ' Carried on to an endlessly fine mesh, the trend points to ' + show(g.extrapolated) + '.';
    if (!g.trusted)
      return (
        N +
        ' changed by ' +
        pct(g.change) +
        ' between the two finest meshes, but not at the rate the method should show (observed order ' +
        fmt(g.observed, 3) +
        '), so the meshes are not yet in the range where the trend can be trusted. The error band is widened to a cautious ' +
        band +
        '.'
      );
    return (
      N +
      ' is settling: it changed by ' +
      pct(g.change) +
      ' between the two finest meshes. The expected mesh error on the finest one is ' +
      band +
      '.' +
      end
    );
  }

  /* ---------- finer versions of a template's mesh ----------
     Each parameter is classed by its label, so templates added later work too. Shape parameters are left alone. */
  function meshRole(p) {
    const l = String(p.label || '').toLowerCase();
    if (typeof p.val !== 'number') return null;
    if (/wall layers|^layers/.test(l)) return 'layers';
    if (/first layer/.test(l)) return 'first';
    if (/layer growth/.test(l)) return 'ratio';
    if (/^cell growth/.test(l)) return 'growth';
    if (/^(cells|points)\b/.test(l) || /^layers through/.test(l)) return 'count';
    if (/element size|cell size|^size on|largest element/.test(l)) return 'size';
    return null;
  }
  // growth rate of n layers starting at `first` that add up to H
  function growthRate(first, n, H) {
    const sum = q => (Math.abs(q - 1) < 1e-9 ? first * n : (first * (q ** n - 1)) / (q - 1));
    let a = 1 + 1e-9,
      b = 5;
    if (sum(a) >= H) return 1;
    for (let i = 0; i < 100; i++) {
      const q = (a + b) / 2;
      if (sum(q) > H) b = q;
      else a = q;
    }
    return (a + b) / 2;
  }
  function refineParams(list, params, k) {
    const out = { ...params },
      role = {},
      val = p => (params[p.k] !== undefined ? Number(params[p.k]) : p.val);
    for (const p of list) {
      const r = meshRole(p);
      if (r) role[r] = role[r] || p;
      if (r === 'count') out[p.k] = Math.round(val(p) * k);
      else if (r === 'size') out[p.k] = clean(val(p) / k);
      else if (r === 'growth') out[p.k] = clean(Math.pow(val(p), 1 / k));
    }
    if (params.depth > 0) out.nz = Math.round((params.nz || 8) * k); // extruded meshes
    if (role.first) {
      const first = val(role.first);
      if (role.layers && role.ratio) {
        // same total layer thickness and the same growth per unit height, split into more layers
        const n = val(role.layers),
          q = val(role.ratio),
          n2 = Math.round(n * k),
          q2 = n2 ? Math.pow(q, n / n2) : q;
        out[role.layers.k] = n2;
        if (n2) {
          out[role.ratio.k] = clean(q2);
          out[role.first.k] = clean(Math.abs(q - 1) < 1e-9 ? (first * n) / n2 : (first * (q2 - 1)) / (q - 1));
        }
      } else {
        const up = list.find(p => /cells up|cells across/i.test(p.label || '')),
          H = list.find(p => /height/i.test(p.label || ''));
        if (up && H) {
          const n = val(up),
            q = growthRate(first, n, val(H)),
            q2 = Math.pow(q, n / Math.round(n * k));
          out[role.first.k] = clean(q > 1 + 1e-6 ? (first * (q2 - 1)) / (q - 1) : first / k);
        } else out[role.first.k] = clean(first / k);
      }
    }
    if (k !== 1)
      out.fine = clean((params.fine || 1) * k); // also scales the size gradients built into a template
    else if (params.fine === undefined) delete out.fine;
    return out;
  }

  /* =====================================================================
     2. The open case: what can be changed, what can be measured, how to run it
     ===================================================================== */
  let app = null;
  const live = { iter: 0, n: 0, total: 0, ms: NaN, hist: [], tick: () => {} };
  const getIn = (o, p) => p.reduce((q, k) => (q === undefined || q === null ? undefined : q[k]), o);
  function setIn(o, p, v) {
    let q = o;
    for (const k of p.slice(0, -1)) q = q[k] === undefined || q[k] === null || typeof q[k] !== 'object' ? (q[k] = {}) : q[k];
    q[p[p.length - 1]] = v;
  }

  function connect(a) {
    if (app === a) return;
    app = a;
    a.on('progress', p => {
      const S = p.samples || [p];
      for (const q of S) {
        if (q.iter < live.iter || !live.hist.length) live.hist = live.hist.filter(h => h.iter < q.iter && q.iter > 1);
        live.iter = q.iter;
        live.hist.push({ iter: q.iter, time: q.time, step: q.step, res: q.res || {}, mon: q.mon || {} });
      }
      if (live.hist.length > 6000) live.hist = live.hist.filter((_, i) => i % 2 === 0 || i > live.hist.length - 200);
      if (p.ms) live.ms = p.ms;
      live.n = p.n || 0;
      live.total = p.total || 0;
      live.tick();
    });
    a.on('mesh', () => {
      live.hist = [];
      live.iter = 0;
      live.tick();
    });
    a.on('setup', () => live.tick());
  }

  /* ---------- the case as plain data ---------- */
  // files and typed arrays in a recipe are carried by reference, everything else is copied
  const recipeOf = r => (r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'extra' || k === 'file' ? v : clone(v)])) : null);
  const snap = () => ({ recipe: recipeOf(app.recipe), setup: clone(app.setup) });
  const sameMesh = (a, b) => {
    const plain = r => JSON.stringify([r.template, r.params || {}, r.sketch || null, r.ops || r.steps || []]);
    return (!a && !b) || !!(a && b && a.extra === b.extra && plain(a) === plain(b));
  };
  const canRebuild = r => !!(r && r.template);
  const caseName = () => (app.name && app.name !== 'Untitled' ? app.name : (app.geo && app.geo.name) || 'Untitled case');
  const fileName = (what, ext) =>
    (caseName() + ' ' + what)
      .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim() +
    '.' +
    ext;

  // settings that differ between two setups, as [path, wanted value]
  function differences(now, want, path = [], out = []) {
    const box = v => v && typeof v === 'object' && !Array.isArray(v);
    for (const k of new Set([...Object.keys(now || {}), ...Object.keys(want || {})])) {
      const a = now[k],
        b = want[k];
      if (same(a, b)) continue;
      if (box(a) && box(b)) differences(a, b, path.concat(k), out);
      else out.push([path.concat(k), b]);
    }
    return out;
  }
  // change only what differs, through the app, so its screens and console follow along
  async function settings(want) {
    for (let pass = 0; pass < 3; pass++) {
      const D = differences(app.setup, want);
      if (!D.length) break;
      D.sort((a, b) => (b[0][2] === 'type') - (a[0][2] === 'type')); // a new boundary type first: it brings its own defaults
      for (const [path, v] of D) app.set(path.join('.'), clone(v));
    }
    if (app.apply) await app.apply();
    else await app.call('setup', { setup: app.setup });
  }
  // the form in which the app keeps solutions inside case files
  function packed(v) {
    const T = { f4: Float32Array, f8: Float64Array, i4: Int32Array };
    if (ArrayBuffer.isView(v)) {
      const b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let t = '';
      for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode.apply(null, b.subarray(i, i + 32768));
      return { $a: Object.keys(T).find(k => v instanceof T[k]), d: btoa(t) };
    }
    if (Array.isArray(v)) return v.map(packed);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, packed(x)])) : v;
  }
  // make c the open case; returns true when the mesh was rebuilt
  async function put(c) {
    const rebuild = !sameMesh(app.recipe, c.recipe);
    if (rebuild && !canRebuild(c.recipe)) throw Error('This mesh was imported, so it cannot be rebuilt here.');
    if (c.state && app.openCase && canRebuild(c.recipe)) {
      // opening it as a case also brings back its charts and counters
      const cam = !rebuild && app.viewer ? app.viewer.camera : null;
      await app.openCase({
        app: 'Rillwork',
        version: 1,
        name: app.name,
        recipe: recipeOf(c.recipe),
        setup: clone(c.setup),
        view: clone(app.viewState),
        results: packed(c.state.solver),
        trace: clone(c.state.trace),
      });
      if (cam) app.viewer.camera = cam;
    } else {
      if (rebuild) await app.mesh(c.recipe.template, clone(c.recipe.params), c.recipe.sketch ? clone(c.recipe.sketch) : c.recipe.extra);
      await settings(c.setup);
      if (c.state) await app.call('restore', { state: c.state.solver });
    }
    if (c.state) {
      live.iter = c.state.solver.iter || 0;
      live.hist = c.state.hist.slice();
    }
    return rebuild;
  }
  // iterations behind the solution that is open now; the engine knows even if this file was not listening yet
  const iterations = async () => {
    const i = await app.call('info', {}).catch(() => null);
    return i ? i.iter : live.iter;
  };
  const bytes = k => (k && k.solver && k.solver.f ? Object.values(k.solver.f).reduce((a, v) => a + (v.byteLength || 0), 0) : 0);
  const ROOM = 160e6; // solutions kept in memory so that points can be reopened as they were
  async function keepState(kept) {
    try {
      const k = { solver: await app.call('state', {}), hist: live.hist.slice(-3000), trace: app.trace ? clone(app.trace) : undefined },
        used = kept.reduce((a, q) => a + bytes(q), 0);
      return used + bytes(k) <= ROOM ? k : null;
    } catch (e) {
      return null;
    }
  }

  // run one case; o = {iters} or {steps, window, dt, inner}, fresh, outs. Returns averaged results.
  async function solve(c, o) {
    const rebuilt = await put(c),
      tr = c.setup.general.time === 'transient';
    if (rebuilt || o.fresh) await app.init();
    const go = async q => {
      const r = (await app.run(q)) || {};
      if (r.why === 'stopped') throw new Stopped();
      if (r.why === 'error') throw Error(r.error || 'The run failed.');
      return r;
    };
    const from = rebuilt || o.fresh ? 0 : await iterations();
    if (!tr) {
      const r = await go({ iters: o.iters });
      return {
        y: await measureAll(o.outs),
        iters: Math.max(0, (await iterations()) - from),
        rebuilt,
        note: r.why === 'converged' ? '' : 'Stopped at ' + o.iters + ' iterations before reaching the convergence targets.',
      };
    }
    const n = o.steps,
      win = Math.max(1, Math.round((n * o.window) / 100)),
      each = Math.max(1, Math.floor(win / 40)),
      Y = [];
    if (n > win) await go({ steps: n - win });
    for (let k = 0; k < win; k += each) {
      await go({ steps: Math.min(each, win - k) });
      Y.push(await measureAll(o.outs));
    }
    const col = j => Y.map(v => v[j]).filter(isNum),
      swing = o.outs.map((_, j) => (col(j).length > 1 ? (Math.max(...col(j)) - Math.min(...col(j))) / 2 : 0));
    return {
      y: o.outs.map((_, j) => (col(j).length ? col(j).reduce((a, b) => a + b, 0) / col(j).length : NaN)),
      swing,
      iters: Math.max(0, (await iterations()) - from),
      rebuilt,
      note: '',
    };
  }

  /* ---------- inputs that can be changed ---------- */
  const templates = () => MR.templates || app.templates || [];
  const templateOf = id => templates().find(t => t.id === id);
  const paramList = r => {
    const t = r && templateOf(r.template);
    return t ? t.params : Object.entries((r && r.params) || {}).map(([k, v]) => ({ k, label: k, val: v }));
  };
  function inputs() {
    const out = [],
      ids = new Set(),
      s = app.setup,
      r = app.recipe,
      add = q => {
        if (!ids.has(q.id)) {
          ids.add(q.id);
          out.push(q);
        }
      };
    const setting = (path, label, unit, group, def) => {
      let v = getIn(s, path);
      if (v === undefined || v === null || v === '') v = def;
      if (v === undefined || typeof v === 'boolean' || typeof v === 'object') return;
      const x = Number(v);
      add({
        id: 'set:' + path.join('/'),
        kind: 'set',
        path,
        label,
        unit: unit || '',
        group,
        value: isNum(x) ? x : null,
        text: isNum(x) ? '' : String(v),
      });
    };
    const field = (f, base, local, group, prefix) => {
      if (!f.path || (f.show && !safely(() => f.show(s, local, app.geo)))) return;
      const path = base.concat(String(f.path).split('.')),
        label = prefix + (f.label || f.path);
      if (f.type === 'vec3') ['x', 'y', 'z'].forEach((k, i) => setting(path.concat(i), label + ' ' + k, f.unit, group, 0));
      else if (f.type === 'number' || f.type === 'expr') setting(path, label, f.unit, group, f.def);
    };
    if (canRebuild(r))
      for (const p of paramList(r)) {
        if (p.opts || p.text) continue;
        const v = Number(r.params && r.params[p.k] !== undefined ? r.params[p.k] : p.val),
          role = meshRole(p);
        if (isNum(v))
          add({
            id: 'param:' + p.k,
            kind: 'param',
            key: p.k,
            label: p.label || p.k,
            unit: p.unit || '',
            group: role || /refinement/i.test(p.label || '') ? 'Mesh' : 'Shape',
            value: v,
            whole: Number.isInteger(p.val) && (role === 'count' || role === 'layers' || /number of|points/i.test(p.label || '')),
          });
      }
    const Q = MR.schema;
    if (Q && Q.bc)
      for (const z of (app.geo && app.geo.zones) || []) {
        const b = (s.bc && s.bc[z.name]) || {};
        for (const f of Q.bc[b.type || z.type] || []) field(f, ['bc', z.name], b, 'Boundary Conditions', z.name + ': ');
      }
    if (Q && Q.cell)
      for (const z of (app.geo && app.geo.cellZones) || [])
        for (const f of Q.cell) field(f, ['cells', z.name], (s.cells && s.cells[z.name]) || {}, 'Cell Zone Conditions', z.name + ': ');
    if (Q && Q.panels)
      for (const p of Q.panels)
        if (
          p.group !== 'results' &&
          p.group !== 'mesh' &&
          !['ref', 'init', 'monitors', 'residuals'].includes(p.id) &&
          (!p.show || safely(() => p.show(s, s, app.geo)))
        )
          for (const f of p.fields || []) if (!/^run\.(iter|steps)$/.test(f.path)) field(f, [], s, p.title, '');
    // anything numeric the schema does not describe is still reachable by its path
    const walk = (o, path, group) => {
      for (const k in o) {
        const v = o[k];
        if (v && typeof v === 'object') walk(v, path.concat(k), group);
        else if (typeof v === 'number') setting(path.concat(k), path.slice(1).concat(k).join(' '), '', group);
      }
    };
    const plain = { bc: 'Boundary Conditions', material: 'Materials', general: 'General', ref: 'Reference Values', controls: 'Solution Controls', run: 'Run Calculation' };
    for (const k in plain) if (!(Q && Q.panels) && s[k]) walk(s[k], [k], plain[k]);
    const rank = g => ['Shape', 'Boundary Conditions', 'Materials', 'Models', 'General', 'Cell Zone Conditions'].indexOf(g);
    return out.sort((a, b) =>
      a.group === b.group
        ? 0
        : (rank(a.group) < 0 ? (a.group === 'Mesh' ? 98 : 50) : rank(a.group)) - (rank(b.group) < 0 ? (b.group === 'Mesh' ? 98 : 50) : rank(b.group)),
    );
  }
  function safely(f) {
    try {
      return f();
    } catch (e) {
      return false;
    }
  }
  // sizes and counts that are above zero now cannot sensibly be zero or less
  function possible(q, v) {
    if (q.kind === 'param' && q.value > 0 && v <= 0 && (q.whole || q.group === 'Mesh' || !/°/.test(q.unit)))
      throw Error(q.label + ' has to stay above zero.');
    return v;
  }
  // values are kept in SI; these turn them into the units the person picked, and back
  const disp = unit =>
    unit && unit !== '×' && MR.units && MR.units.display
      ? MR.units.display(unit)
      : { unit: unit === '×' ? '' : unit || '', to: v => v, from: v => v };
  const inX = (q, v) => (isNum(v) ? disp(q.unit).to(v) : v);
  const outY = (o, v) => (isNum(v) ? disp(outputUnit(o)).to(v) : v);
  const withUnit = u => (!u || u === '×' ? '' : u === '%' || u === '°' ? u : ' ' + u);
  const amount = (v, unit, d) => fmt(isNum(v) ? disp(unit).to(v) : v, d) + withUnit(disp(unit).unit);
  const spread1 = (v, w, unit) => Math.abs(disp(unit).to(v + w) - disp(unit).to(v)); // a difference, safe for °F and °C
  const nameOf = i => i.label + (disp(i.unit).unit ? ' (' + disp(i.unit).unit + ')' : '');
  // the case with its chosen inputs set to x
  function caseAt(base, ins, x, link) {
    const c = { recipe: recipeOf(base.recipe), setup: clone(base.setup) };
    ins.forEach((q, i) => {
      const v = q.whole ? Math.round(x[i]) : x[i];
      if (q.kind === 'param') c.recipe.params[q.key] = v;
      else setIn(c.setup, q.path, v);
      if (link && isInletSpeed(q)) c.setup.ref.U = Math.abs(v);
    });
    return c;
  }
  const isInletSpeed = q => q.kind === 'set' && q.path[0] === 'bc' && q.path[2] === 'U';

  /* ---------- results that can be recorded ---------- */
  const zoneType = z => ((app.setup.bc || {})[z.name] || {}).type || z.type;
  const zonesOf = test => ((app.geo && app.geo.zones) || []).filter(z => test(zoneType(z))).map(z => z.name);
  const walls = () => zonesOf(t => t === 'wall');
  const inlets = () => zonesOf(t => /inlet|far/.test(t));
  const outlets = () => zonesOf(t => /outlet|outflow/.test(t));
  const PLAIN_FIELDS = [
    ['velocity-magnitude', 'Velocity Magnitude', 'm/s'],
    ['pressure', 'Static Pressure', 'Pa'],
    ['total-pressure', 'Total Pressure', 'Pa'],
    ['temperature', 'Static Temperature', 'K'],
    ['wall-shear-stress', 'Wall Shear Stress', 'Pa'],
    ['y-plus', 'Wall Y+', ''],
  ].map(([id, label, unit]) => ({ id, label, unit }));
  const fieldList = () => {
    const F = MR.schema && (MR.schema.fields || MR.schema.results);
    return F && F.length ? F.filter(f => !f.show || safely(() => f.show(app.setup, app.geo))) : PLAIN_FIELDS;
  };
  const fieldInfo = id => fieldList().find(f => f.id === id) || { id, label: id, unit: '' };
  const DIRS = [
    ['drag', 'Drag, along the flow'],
    ['lift', 'Lift, across the flow'],
    ['x', 'x direction'],
    ['y', 'y direction'],
    ['z', 'z direction'],
  ];
  const HOWS = [
    ['area', 'Area-Weighted Average'],
    ['mass', 'Mass-Weighted Average'],
    ['min', 'Minimum'],
    ['max', 'Maximum'],
    ['integral', 'Integral'],
  ];
  const VOLS = [
    ['mean', 'Volume-Average'],
    ['min', 'Minimum'],
    ['max', 'Maximum'],
    ['integral', 'Volume Integral'],
  ];
  const KINDS = [
    ['coef', 'Force Coefficient'],
    ['force', 'Force'],
    ['moment', 'Moment Coefficient'],
    ['drop', 'Pressure Drop'],
    ['flow', 'Mass Flow Rate'],
    ['heat', 'Heat Transfer Rate'],
    ['surface', 'Surface Integral'],
    ['volume', 'Volume Integral'],
    ['point', 'Value at a Point'],
  ];
  function newOutput(kind, old = {}) {
    const w = walls(),
      i = inlets()[0] || (app.geo.zones[0] || {}).name,
      o = outlets()[0] || (app.geo.zones[app.geo.zones.length - 1] || {}).name,
      f = old.field || 'velocity-magnitude';
    switch (kind) {
      case 'coef':
      case 'force':
        return { kind, dir: old.dir || 'drag', zone: old.zone && w.includes(old.zone) ? old.zone : bodies()[0] || '*' };
      case 'moment':
        return { kind, axis: 'z', zone: old.zone && w.includes(old.zone) ? old.zone : bodies()[0] || '*' };
      case 'drop':
        return { kind, field: 'pressure', a: i, b: o };
      case 'flow':
        return { kind, zone: i };
      case 'heat':
        return { kind, zone: w.find(z => (app.setup.bc[z] || {}).thermal !== 'flux') || w[0] || i };
      case 'surface':
        return { kind, field: f, zone: old.zone && old.zone !== '*' ? old.zone : o, how: 'area' };
      case 'volume':
        return { kind, field: f, how: 'max' };
      case 'point': {
        const b = app.geo.bounds;
        return { kind, field: f, at: b.lo.map((v, k) => clean(+((v + b.hi[k]) / 2).toPrecision(3))) };
      }
    }
  }
  // walls that look like the thing under test rather than the room around it
  const bodies = () => walls().filter(z => /airfoil|body|foil|wing|car|plate|sphere|cylinder|block|ramp/i.test(z));
  function guessOutputs() {
    const s = app.setup,
      t = (app.recipe || {}).template,
      names = app.geo.zones.map(z => z.name),
      mine = (s.monitors || [])
        .map(m => {
          const z = (m.zones || [])[0];
          if ((m.kind === 'coef' || m.kind === 'force') && names.includes(z) && m.dir !== 'custom')
            return { kind: m.kind, dir: m.dir || 'drag', zone: m.zones.length > 1 ? '*' : z };
          if (m.kind === 'moment' && names.includes(z)) return { kind: 'moment', axis: m.axis || 'z', zone: z };
          if (m.kind === 'surface' && names.includes(m.zone)) return { kind: 'surface', field: m.field, zone: m.zone, how: m.how || 'area' };
          if (m.kind === 'volume') return { kind: 'volume', field: m.field, how: m.how || 'mean' };
          if (m.kind === 'flow' && names.includes(m.zone)) return { kind: 'flow', zone: m.zone };
          if (m.kind === 'point') return { kind: 'point', field: m.field, at: (m.point || [0, 0, 0]).map(Number) };
          return null;
        })
        .filter(Boolean)
        .slice(0, 5);
    if (mine.length) return mine;
    if (bodies().length && /airfoil|cylinder|stl|car|wing/.test(t || ''))
      return [newOutput('coef', { dir: 'lift' }), newOutput('coef', { dir: 'drag' })];
    if (s.models.energy && !inlets().length) return [newOutput('heat')];
    if (inlets().length && outlets().length)
      return s.models.energy ? [newOutput('drop'), { ...newOutput('surface'), field: 'temperature', how: 'mass' }] : [newOutput('drop')];
    return bodies().length ? [newOutput('coef')] : [newOutput('volume')];
  }
  function outputLabel(o) {
    const many = walls().length > 1,
      on = z => (z === '*' ? (many ? ', all walls' : '') : many ? ', ' + z : ''),
      F = o.field && fieldInfo(o.field).label;
    switch (o.kind) {
      case 'coef':
        return ({ drag: 'Drag coefficient', lift: 'Lift coefficient' }[o.dir] || 'Force coefficient in ' + o.dir) + on(o.zone);
      case 'force':
        return ({ drag: 'Drag', lift: 'Lift' }[o.dir] || 'Force in ' + o.dir) + on(o.zone);
      case 'moment':
        return 'Moment coefficient about ' + o.axis + on(o.zone);
      case 'drop':
        return (o.field === 'total-pressure' ? 'Total pressure' : 'Pressure') + ' drop, ' + o.a + ' to ' + o.b;
      case 'flow':
        return 'Mass flow, ' + o.zone;
      case 'heat':
        return 'Heat flow, ' + o.zone;
      case 'surface':
        return (
          { area: 'Average ', mass: 'Mass-averaged ', min: 'Lowest ', max: 'Highest ', integral: 'Total ' }[o.how] + F.toLowerCase() + ', ' + o.zone
        );
      case 'volume':
        return { mean: 'Average ', min: 'Lowest ', max: 'Highest ', integral: 'Total ' }[o.how] + F.toLowerCase();
      case 'point':
        return (
          F +
          ' at ' +
          o.at
            .slice(0, app.geo.dim)
            .map(v => fmt(+v))
            .join(', ')
        );
    }
  }
  function outputUnit(o) {
    if (o.kind === 'coef' || o.kind === 'moment') return '';
    if (o.kind === 'force') return 'N';
    if (o.kind === 'drop') return 'Pa';
    if (o.kind === 'flow') return 'kg/s';
    if (o.kind === 'heat') return 'W';
    const u = fieldInfo(o.field).unit || '';
    return o.how === 'integral' ? (u ? u + '·' : '') + (o.kind === 'volume' ? 'm³' : 'm²') : u;
  }
  const outputName = o => outputLabel(o) + (disp(outputUnit(o)).unit ? ' (' + disp(outputUnit(o)).unit + ')' : '');
  // unit vector of the oncoming flow, from the first inlet
  function flowDirection(s) {
    for (const z of inlets()) {
      const b = s.bc[z] || {},
        v = b.type === 'far-field' ? [b.dx, b.dy, b.dz] : b.mode === 'components' ? [b.u, b.v, b.w] : null;
      if (v) {
        const n = v.map(q => Number(q) || 0),
          L = Math.hypot(...n);
        if (L > 0) return n.map(q => q / L);
      }
    }
    return MR.forceWays(s.ref, app.geo.dim, 0).drag;
  }
  const value = r => (typeof r === 'number' ? r : r && isNum(r.value) ? r.value : NaN);
  async function measure(o, memo = {}) {
    const s = app.setup,
      R = s.ref,
      q = 0.5 * R.rho * R.U * R.U,
      force = async z => {
        const k = 'F' + z;
        return memo[k] || (memo[k] = await app.call('report.forces', { zones: z === '*' ? walls() : [z] }));
      },
      flux = async () => {
        if (!memo.flux) {
          const r = await app.call('report.flux', {});
          memo.flux = Array.isArray(r) ? r : r.zones || r.rows || [];
        }
        return memo.flux;
      };
    switch (o.kind) {
      case 'coef':
      case 'force': {
        const F = await force(o.zone),
          e = flowDirection(s),
          up = MR.forceWays(R, app.geo.dim, 0).lift,
          along = up[0] * e[0] + up[1] * e[1] + up[2] * e[2],
          l = up.map((q, i) => q - along * e[i]), // the part of up that is across the stream
          L = Math.hypot(...l) || 1,
          v = { x: F.x, y: F.y, z: F.z, drag: F.x * e[0] + F.y * e[1] + F.z * e[2], lift: (F.x * l[0] + F.y * l[1] + F.z * l[2]) / L }[o.dir];
        return o.kind === 'coef' ? v / (q * R.A || 1) : v;
      }
      case 'moment':
        return (await force(o.zone))['m' + o.axis] / (q * R.A * R.L || 1);
      case 'drop': {
        const [a, b] = [
          value(await app.call('report.surface', { zone: o.a, field: o.field, how: 'area' })),
          value(await app.call('report.surface', { zone: o.b, field: o.field, how: 'area' })),
        ];
        return a - b;
      }
      case 'flow':
        return ((await flux()).find(z => z.name === o.zone) || {}).mdot;
      case 'heat':
        return ((await flux()).find(z => z.name === o.zone) || {}).heat;
      case 'surface':
        return value(await app.call('report.surface', { zone: o.zone, field: o.field, how: o.how }));
      case 'volume':
        return value(await app.call('report.volume', { field: o.field, how: o.how }));
      case 'point': {
        const r = await app.call('probe', { x: +o.at[0], y: +o.at[1], z: +o.at[2] || 0, fields: [o.field] });
        if (!r) throw Error('The point ' + o.at.slice(0, app.geo.dim).join(', ') + ' is outside the flow.');
        return r[o.field];
      }
    }
  }
  async function measureAll(outs) {
    const memo = {},
      y = [];
    for (const o of outs) y.push(await measure(o, memo));
    return y;
  }
  // refuse results that no longer exist, before spending time on a run
  function checkOutputs(outs) {
    if (!outs.length) throw Error('Pick at least one result to record.');
    const names = app.geo.zones.map(z => z.name);
    for (const o of outs)
      for (const z of [o.zone, o.a, o.b])
        if (z && z !== '*' && !names.includes(z))
          throw Error('The boundary "' + z + '" is not in this mesh. Pick another for "' + outputLabel(o) + '".');
  }

  /* =====================================================================
     3. Drawing: charts, small page helpers
     ===================================================================== */
  // series colours, checked for colour-blind separation and contrast on the page and dark backgrounds
  const HUES = ['#00909e', '#dd4b2e', '#4c5fd5', '#a87000', '#a4439c'],
    HUES_DARK = ['#0fa3ad', '#ea6a50', '#7484ec', '#c08a20', '#bb6cc9'];
  const esc = s =>
    String(s === null || s === undefined ? '' : s).replace(
      /[&<>"']/g,
      c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

  function ticks(lo, hi, n, log) {
    const t = [];
    if (log) {
      const a = Math.round(Math.log10(lo)),
        b = Math.round(Math.log10(hi)),
        step = Math.max(1, Math.ceil((b - a) / n));
      for (let e = a; e <= b; e += step) t.push(+('1e' + e));
      return { t, label: v => '1e' + Math.round(Math.log10(v)) };
    }
    const raw = (hi - lo) / n || 1,
      p = Math.pow(10, Math.floor(Math.log10(raw))),
      m = raw / p,
      s = (m < 1.4 ? 1 : m < 2.2 ? 2 : m < 3.6 ? 2.5 : m < 7.2 ? 5 : 10) * p;
    for (let v = Math.ceil(lo / s - 1e-9) * s; v <= hi + 1e-9 * s; v += s) t.push(clean(v));
    const big = Math.max(...t.map(Math.abs)),
      far = big >= 1e5 || big < 1e-3,
      e = far ? Math.floor(Math.log10(big || 1)) : 0,
      q = t.map(v => v / 10 ** e);
    let dec = 0;
    while (dec < 8 && q.some(v => Math.abs(v * 10 ** dec - Math.round(v * 10 ** dec)) > 1e-6 * Math.max(1, Math.abs(v * 10 ** dec)))) dec++;
    return { t, label: v => (v === 0 ? '0' : (v / 10 ** e).toFixed(dec) + (far ? 'e' + e : '')) };
  }

  /* spec: {title?, series:[{name, points, style}], x:{label, log}, y:{label, log}, marks:[{x|y, label}]} -> SVG text.
     Used for the report, and on screen only if the app has no chart of its own. */
  function svgChart(spec, o = {}) {
    const W = o.w || 640,
      H = o.h || 300,
      col = o.colors || HUES,
      ink = o.ink || '#10211f',
      dim = o.dim || '#54655f',
      line = o.line || '#d5dcda',
      bg = o.bg || '#ffffff',
      X = spec.x || {},
      Y = spec.y || {},
      marks = (spec.marks || []).filter(m => isNum(m.x) || isNum(m.y)),
      ok = p => isNum(p[0]) && isNum(p[1]) && (!X.log || p[0] > 0) && (!Y.log || p[1] > 0),
      S = spec.series.map((s, i) => ({ ...s, c: col[i % col.length], points: s.points.filter(ok) })).filter(s => s.points.length);
    if (!S.length) return '';
    const range = (k, A) => {
      const v = S.flatMap(s => s.points.map(p => p[k])).concat(marks.map(m => (k ? m.y : m.x)).filter(isNum));
      let lo = Math.min(...v),
        hi = Math.max(...v);
      if (A.log)
        return [
          Math.pow(10, Math.floor(Math.log10(lo) + 1e-9)),
          Math.pow(10, Math.max(Math.ceil(Math.log10(hi) - 1e-9), Math.floor(Math.log10(lo) + 1e-9) + 1)),
        ];
      const pad = hi > lo ? (hi - lo) * (k ? 0.08 : 0.03) : Math.abs(lo) * 0.01 || 1;
      return [lo - pad, hi + pad];
    };
    const [x0, x1] = range(0, X),
      [y0, y1] = range(1, Y),
      ty = ticks(y0, y1, Math.max(3, Math.round(H / 60)), Y.log),
      tx = ticks(x0, x1, Math.max(3, Math.round(W / 90)), X.log),
      chars = s => String(s).length * 6.7,
      L = Math.max(...ty.t.map(v => chars(ty.label(v)))) + 14,
      many = S.length > 1;
    // legend rows
    let row = 0,
      at = L;
    const key = many
      ? S.map(s => {
          const w = 26 + chars(s.name) + 14;
          if (at + w > W - 8 && at > L) {
            row++;
            at = L;
          }
          const q = { s, x: at, y: row };
          at += w;
          return q;
        })
      : [];
    const top = (many ? 20 * (row + 1) + 6 : 0) + (Y.label ? 22 : 10),
      B = H - (X.label ? 44 : 26),
      R = W - 14,
      px = v => L + ((X.log ? Math.log(v / x0) / Math.log(x1 / x0) : (v - x0) / (x1 - x0)) || 0) * (R - L),
      py = v => B - ((Y.log ? Math.log(v / y0) / Math.log(y1 / y0) : (v - y0) / (y1 - y0)) || 0) * (B - top),
      n1 = v => v.toFixed(1),
      t = (x, y, s, a) => `<text x="${n1(x)}" y="${n1(y)}" ${a || ''}>${esc(s)}</text>`;
    let g = '';
    for (const v of ty.t)
      g += `<path d="M${n1(L)} ${n1(py(v))}H${n1(R)}" stroke="${line}"/>` + t(L - 8, py(v) + 4, ty.label(v), `text-anchor="end" fill="${dim}"`);
    for (const v of tx.t)
      g += `<path d="M${n1(px(v))} ${n1(B)}v4" stroke="${dim}"/>` + t(px(v), B + 18, tx.label(v), `text-anchor="middle" fill="${dim}"`);
    g += `<path d="M${n1(L)} ${n1(B)}H${n1(R)}" stroke="${dim}"/>`;
    if (X.label) g += t((L + R) / 2, H - 8, X.label, `text-anchor="middle" fill="${ink}"`);
    if (Y.label) g += t(4, top - 10, Y.label, `fill="${ink}"`);
    for (const q of key)
      g +=
        `<path d="M${n1(q.x)} ${20 * q.y + 12}h16" stroke="${q.s.c}" stroke-width="3" stroke-linecap="round"/>` +
        t(q.x + 24, 20 * q.y + 16, q.s.name, `fill="${ink}"`);
    for (const m of marks) {
      const flat = isNum(m.y),
        v = flat ? py(m.y) : px(m.x);
      g += `<path d="${flat ? `M${n1(L)} ${n1(v)}H${n1(R)}` : `M${n1(v)} ${n1(top)}V${n1(B)}`}" stroke="${dim}" stroke-width="1.5" stroke-dasharray="6 4" fill="none"/>`;
      if (m.label)
        g += flat
          ? t(R, v < top + 16 ? v + 15 : v - 6, m.label, `text-anchor="end" fill="${dim}"`)
          : t(v + (v > (L + R) / 2 ? -6 : 6), top + 12, m.label, `text-anchor="${v > (L + R) / 2 ? 'end' : 'start'}" fill="${dim}"`);
    }
    for (const s of S) {
      const P = s.points.map(p => [px(p[0]), py(p[1])]);
      if (s.style !== 'dots') {
        // thin long histories: the page and the print do not need thousands of points per line
        const k = Math.max(1, Math.floor(P.length / (2 * W)));
        g += `<path d="M${P.filter((_, i) => i % k === 0 || i === P.length - 1)
          .map(p => n1(p[0]) + ' ' + n1(p[1]))
          .join('L')}" fill="none" stroke="${s.c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      }
      if (s.style !== 'line' && P.length < 400)
        P.forEach(
          (p, i) =>
            (g += `<circle cx="${n1(p[0])}" cy="${n1(p[1])}" r="4.5" fill="${s.c}" stroke="${bg}" stroke-width="2"><title>${esc((many ? s.name + ': ' : '') + fmt(s.points[i][0]) + ', ' + fmt(s.points[i][1]))}</title></circle>`),
        );
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(o.alt || spec.title || (Y.label || 'Chart') + (X.label ? ' against ' + X.label : ''))}" font-family="Barlow, 'Segoe UI', system-ui, sans-serif" font-size="13" style="display:block;max-width:${W}px;font-variant-numeric:tabular-nums">${g}</svg>`;
  }

  // one element, its attributes and children; text always goes in as text
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'open') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    if (MR.named) kids = MR.named(tag, kids, attrs);
    e.append(...kids.flat(9).filter(c => c !== null && c !== undefined && c !== false && c !== 0));
    return e;
  }
  let uid = 0;
  const STYLE = `
.st{container:st/inline-size;color:var(--ink);font-size:14px;line-height:1.45;display:grid;gap:16px;align-content:start;padding-bottom:20px;min-width:0;--c1:#00909e;--c2:#dd4b2e;--c3:#4c5fd5;--c4:#a87000;--c5:#a4439c}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]) .st{--c1:#0fa3ad;--c2:#ea6a50;--c3:#7484ec;--c4:#c08a20;--c5:#bb6cc9}}
:root[data-theme=dark] .st{--c1:#0fa3ad;--c2:#ea6a50;--c3:#7484ec;--c4:#c08a20;--c5:#bb6cc9}
.st *{box-sizing:border-box;min-width:0}
.st p{margin:0;max-width:68ch}.st .st-dim{color:var(--dim);font-size:13px}
.st section,.st fieldset,.st-live{display:grid;gap:10px;border:0;margin:0;padding:0}.st-live{gap:14px}
.st-live{scroll-margin-top:58px}.st fieldset{gap:18px}
.st.st h3,#panel .st h3{margin:0;font-size:14px;font-weight:600;line-height:1.3}
.st-card{display:grid;gap:9px;background:color-mix(in srgb,var(--bg) 55%,var(--panel));border:1px solid var(--line);border-radius:6px;padding:10px}
.st-f{display:grid;gap:3px;align-content:start}.st-f>span,.st-f>label{font-size:13px;color:var(--dim);line-height:1.3}
.st-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;align-items:end}
.st-three{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px;align-items:end}
.st-in{width:100%;height:var(--h,34px);padding:0 8px;font:inherit;color:var(--ink);background:var(--field);border:1px solid var(--line);border-radius:5px;font-variant-numeric:tabular-nums}
select.st-in{padding-right:2px;text-overflow:ellipsis}textarea.st-in{height:auto;min-height:84px;padding:7px 8px;resize:vertical}
.st-in:hover{border-color:var(--dim)}
.st :is(button,input,select,textarea,summary,.st-scroll):focus-visible{outline:2px solid var(--river);outline-offset:1px}
.st-b{display:inline-flex;align-items:center;justify-content:center;min-height:var(--h,34px);padding:4px 12px;font:inherit;font-weight:500;line-height:1.2;color:var(--ink);background:var(--field);border:1px solid var(--line);border-radius:5px;cursor:pointer}
.st-b:hover:not(:disabled){border-color:var(--dim)}.st-b:disabled,.st fieldset:disabled .st-in{opacity:.5;cursor:default}
.st-go{background:var(--river);border-color:var(--river);color:var(--river-ink);font-weight:600}
.st-stop{border-color:var(--spark)}
.st-t{border:0;background:none;padding:3px 0;font:inherit;font-size:13px;font-weight:500;color:var(--ink);text-decoration:underline;text-decoration-color:var(--river);text-underline-offset:3px;cursor:pointer;text-align:left;justify-self:start}
.st-t:hover{text-decoration-thickness:2px}.st-t:disabled,.st fieldset:disabled .st-t{opacity:.5;cursor:default;text-decoration:none}
.st-row{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center}
.st-head{display:flex;justify-content:space-between;align-items:center;gap:10px}
.st-check{display:flex;gap:8px;align-items:flex-start;cursor:pointer;line-height:1.35}.st-check input{width:16px;height:16px;margin:1px 0 0;accent-color:var(--river);flex:none}
.st-seg{display:inline-flex;border:1px solid var(--line);border-radius:5px;overflow:hidden;background:var(--field)}
.st-seg label{position:relative;padding:4px 12px;font-size:13px;cursor:pointer}.st-seg label+label{border-left:1px solid var(--line)}
.st-seg input{position:absolute;opacity:0;inset:0}.st-seg label:has(:checked){background:var(--river);color:var(--river-ink)}.st-seg label:has(:focus-visible){outline:2px solid var(--river);outline-offset:-3px}
.st-combo{position:relative}
.st-list{position:absolute;z-index:30;left:0;right:0;top:calc(100% + 3px);max-height:280px;overflow:auto;margin:0;padding:4px 0;list-style:none;background:var(--bg);border:1px solid var(--dim);border-radius:5px;box-shadow:0 6px 18px #0003}
.st-list li{padding:5px 9px;cursor:pointer;display:flex;gap:10px;justify-content:space-between;align-items:baseline;line-height:1.3}
.st-list li>span:last-child:not(:first-child){color:var(--dim);font-size:13px;white-space:nowrap;font-variant-numeric:tabular-nums}
.st-list li:hover:not(.st-g){background:var(--panel)}
.st-list li[aria-selected=true]{background:var(--river)!important;color:var(--river-ink)}.st-list li[aria-selected=true]>span{color:inherit!important}
.st-list .st-g{font-size:13px;font-weight:600;color:var(--dim);cursor:default;padding-top:8px}
.st-err,.st-note{border-radius:5px;padding:7px 10px;border:1px solid var(--line);background:var(--field)}.st-err{border-color:var(--spark)}.st-note{border-color:var(--river)}
.st-bar{height:6px;border-radius:3px;background:var(--line);overflow:hidden}.st-bar i{display:block;height:100%;background:var(--spark);transition:width .2s}
.st-scroll{overflow-x:auto;border:1px solid var(--line);border-radius:6px;background:var(--bg)}
.st table{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
.st th{font-weight:600;text-align:right;padding:6px 8px;background:var(--panel);vertical-align:bottom;border-bottom:1px solid var(--line);line-height:1.25}
.st td{text-align:right;padding:5px 8px;border-top:1px solid var(--line);white-space:nowrap}.st tbody tr:first-child td{border-top:0}
.st :is(th,td).l{text-align:left}.st td.w{white-space:normal;text-align:left;color:var(--dim);border-top:0;padding-top:0}
.st tr.best td{font-weight:600}.st tr.now td{background:var(--panel)}
.st td .st-t{padding:0}
.st-s{display:inline-flex;gap:6px;align-items:center}.st-s::before{content:"";width:8px;height:8px;border-radius:50%;border:1.5px solid var(--dim);flex:none}
.st-s.done::before{background:var(--river);border-color:var(--river)}.st-s.running::before{background:var(--spark);border-color:var(--spark)}.st-s.failed::before{border:0;border-radius:0;width:9px;height:9px;background:linear-gradient(45deg,transparent 40%,var(--spark) 40% 60%,transparent 60%),linear-gradient(-45deg,transparent 40%,var(--spark) 40% 60%,transparent 60%)}
.st-chart{height:250px;position:relative}.st-chart>.chart{height:100%;min-height:0}
.st-big{font-size:24px;font-weight:600;line-height:1.15;overflow-wrap:anywhere}
.st-pics{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(190px,1fr))}.st-pics img{width:100%;aspect-ratio:16/10;object-fit:contain;border:1px solid var(--line);border-radius:5px;background:var(--bg);display:block}
.st-cols{display:grid;gap:16px}
/* one column: results come first, with the setup under them */
@container st (max-width:619px){.st-cols.has>.st-live{order:-1;padding-bottom:16px;border-bottom:1px solid var(--line)}}
@container st (min-width:620px){.st-cols{grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:26px;align-items:start}.st-chart{height:330px}.st-grow{display:none}}
@container st (max-width:380px){.st td,.st th{padding-inline:7px}}
.st-dlg{width:min(1040px,94vw);height:min(92vh,1200px);max-width:none;max-height:none;padding:0;border:1px solid var(--dim);border-radius:8px;background:var(--bg);color:var(--ink);overflow:hidden}
.st-dlg[open]{display:flex;flex-direction:column}.st-dlg::backdrop{background:#0009}
.st-dlg>div:first-child{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--line);font-size:15px}
.st-dlg>div:last-child{overflow:auto;flex:1}.st-dlg>.st-paper{background:#fff}.st-roomy{padding:18px 20px 28px}.st-roomy .st-chart{height:min(46vh,460px)}
@media (pointer:coarse){.st-in,.st-b{min-height:44px;font-size:16px}.st-t{min-height:40px}.st-seg label{padding-block:11px}.st-check{padding-block:6px}}
@media (prefers-reduced-motion:reduce){.st-bar i{transition:none}}
`;
  function root(el) {
    if (!document.getElementById('st-style')) document.head.append(h('style', { id: 'st-style' }, STYLE));
    const r = h('div', { class: 'st' });
    el.replaceChildren(r);
    return r;
  }
  const field = (label, control, hint) => {
    const id = control.id || (control.id = 'st' + ++uid);
    return h('div', { class: 'st-f' }, h('label', { for: id }, label), control, hint && h('span', null, hint));
  };
  const textIn = (o, k, more = {}) =>
    h('input', {
      class: 'st-in',
      type: 'text',
      value: o[k] === undefined || o[k] === null ? '' : String(o[k]),
      ...more,
      oninput: e => ((o[k] = e.target.value), more.after && more.after()),
    });
  const numIn = (o, k, more = {}) => textIn(o, k, { inputmode: 'decimal', autocomplete: 'off', ...more });
  const pick = (o, k, options, after) => {
    const s = h(
      'select',
      { class: 'st-in', onchange: e => ((o[k] = e.target.value), after && after()) },
      options.map(([v, l]) => h('option', { value: v }, l)),
    );
    s.value = o[k];
    if (s.value !== String(o[k]) && options[0]) o[k] = s.value = options[0][0];
    return s;
  };
  const check = (o, k, label, after) =>
    h(
      'label',
      { class: 'st-check' },
      h('input', { type: 'checkbox', checked: !!o[k], onchange: e => ((o[k] = e.target.checked), after && after()) }),
      h('span', null, MR.named ? MR.named('label', [label]) : label),
    );
  const btn = (label, onclick, cls = '', more = {}) =>
    h('button', { type: 'button', class: cls === 'text' ? 'st-t' : ('st-b ' + cls).trim(), onclick, ...more }, label);
  function segment(o, k, options, after, label) {
    const name = 'st' + ++uid;
    return h(
      'div',
      { class: 'st-seg', role: 'radiogroup', 'aria-label': label },
      options.map(([v, l]) =>
        h('label', null, h('input', { type: 'radio', name, checked: o[k] === v, onchange: () => ((o[k] = v), after && after()) }), l),
      ),
    );
  }
  // search box with a grouped list under it
  function combo({ value, options, onpick, placeholder, label }) {
    const id = 'st' + ++uid,
      list = h('ul', { class: 'st-list', id: id + 'l', role: 'listbox', 'aria-label': label, hidden: true }),
      box = h('input', {
        class: 'st-in',
        id,
        type: 'text',
        role: 'combobox',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-expanded': 'false',
        'aria-controls': id + 'l',
        'aria-autocomplete': 'list',
        placeholder,
        value: value || '',
      });
    let shown = [],
      at = -1;
    const mark = i => {
      at = i;
      [...list.querySelectorAll('[role=option]')].forEach((li, j) => {
        li.setAttribute('aria-selected', j === i);
        if (j === i) {
          li.scrollIntoView({ block: 'nearest' });
          box.setAttribute('aria-activedescendant', li.id);
        }
      });
    };
    const close = () => {
      list.hidden = true;
      box.setAttribute('aria-expanded', 'false');
      box.value = value || '';
    };
    const choose = q => {
      list.hidden = true;
      onpick(q);
    };
    const draw = text => {
      const words = text.toLowerCase().split(/\s+/).filter(Boolean),
        all = options();
      shown = all.filter(q => words.every(w => (q.group + ' ' + q.label + ' ' + (q.key || '')).toLowerCase().includes(w)));
      let g = null;
      const rows = [];
      shown.forEach((q, i) => {
        if (q.group !== g) rows.push(h('li', { class: 'st-g', role: 'presentation' }, (g = q.group)));
        rows.push(
          h(
            'li',
            { role: 'option', id: id + 'o' + i, 'aria-selected': 'false', onpointerdown: e => e.preventDefault(), onclick: () => choose(q) },
            h('span', null, q.label),
            h('span', null, q.text || (isNum(q.value) ? amount(q.value, q.unit) : '')),
          ),
        );
      });
      list.replaceChildren(...(rows.length ? rows : [h('li', { class: 'st-g' }, 'Nothing in this case matches “' + text + '”.')]));
      list.hidden = false;
      box.setAttribute('aria-expanded', 'true');
      at = -1;
    };
    box.addEventListener('focus', () => {
      box.select();
      draw('');
    });
    box.addEventListener('click', () => list.hidden && draw(''));
    box.addEventListener('input', () => {
      draw(box.value);
      if (shown.length) mark(0);
    });
    box.addEventListener('blur', close);
    box.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (list.hidden) draw('');
        else if (shown.length) mark((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
        e.preventDefault();
      } else if (e.key === 'Enter' && !list.hidden && shown[at]) {
        e.preventDefault();
        choose(shown[at]);
      } else if (e.key === 'Escape' && !list.hidden) {
        e.stopPropagation();
        close();
      }
    });
    return h('div', { class: 'st-combo' }, box, list);
  }
  // One chart per panel. Its element stays the same while the text around it is redrawn, so it never flickers.
  function plot(key, spec) {
    const c = plots[key] || (plots[key] = { el: h('div', { class: 'st-chart' }), obj: null, seen: '' });
    c.draw = () => {
      const seen = JSON.stringify(spec) + (app.chart ? '' : c.el.clientWidth);
      if (seen === c.seen) return;
      c.seen = seen;
      if (app.chart) {
        if (c.obj && c.obj.set) c.obj.set(spec);
        else {
          c.el.replaceChildren();
          c.obj = app.chart(c.el, spec);
        }
        return;
      }
      const v = n => 'var(--' + n + ')';
      c.el.innerHTML = svgChart(spec, {
        w: Math.max(280, c.el.clientWidth || 340),
        h: Math.max(220, c.el.clientHeight || 260),
        colors: [1, 2, 3, 4, 5].map(i => v('c' + i)),
        ink: v('ink'),
        dim: v('dim'),
        line: v('line'),
        bg: v('bg'),
      });
    };
    return c.el;
  }
  const plots = {};
  // Swap in new results without losing the keyboard's place, then draw any chart among them.
  function show(box, parts, key) {
    const at = box.contains(document.activeElement) && document.activeElement.dataset.k;
    box.replaceChildren(...parts.flat(9).filter(Boolean));
    box.parentNode && box.parentNode.classList.toggle('has', box.childElementCount > 0);
    if (at) (box.querySelector('[data-k="' + at + '"]') || { focus() {} }).focus({ preventScroll: true });
    if (plots[key] && box.contains(plots[key].el)) plots[key].draw();
  }
  // The settings column is narrow: this shows the same results, live, in a large window.
  function enlarge(box, title) {
    const spot = document.createComment('results'),
      body = h('div', { class: 'st st-roomy' }),
      dlg = h(
        'dialog',
        { class: 'st-dlg', 'aria-label': title },
        h(
          'div',
          null,
          h('strong', null, title),
          btn('Close', () => dlg.close(), 'st-go'),
        ),
        body,
      );
    box.replaceWith(spot);
    body.append(box);
    dlg.addEventListener('close', () => {
      spot.replaceWith(box);
      dlg.remove();
      refresh();
    });
    document.body.append(dlg);
    dlg.showModal();
    refresh();
  }
  async function saveText(name, text, mime, what) {
    let ok = false;
    try {
      ok = await app.save(name, text, mime);
    } catch (e) {
      ok = false;
    }
    if (ok === false && app.copy) {
      await app.copy(text);
      app.log('Saving is not available here, so ' + what + ' was copied instead. Paste it into a file.', 'note');
    }
    return ok;
  }
  const say = (t, kind) => app && app.log && app.log(t, kind);

  /* =====================================================================
     4. Panels. What they hold lives here, not on screen, so a study carries on while another entry is open.
     ===================================================================== */
  const store = {
    sweep: {
      ins: [],
      how: 'grid',
      outs: null,
      iters: '',
      steps: '',
      window: '50',
      fresh: false,
      link: true,
      show: 0,
      batch: null,
      base: null,
      state: null,
      note: '',
      error: '',
      status: '',
    },
    find: {
      ins: [],
      goal: 'max',
      target: '',
      outs: null,
      budget: '',
      tol: '1',
      iters: '',
      steps: '',
      window: '50',
      link: true,
      runs: [],
      result: null,
      base: null,
      error: '',
      status: '',
    },
    mesh: {
      count: '3',
      factor: '1.5',
      place: 'coarsest',
      outs: null,
      iters: '',
      steps: '',
      window: '50',
      levels: [],
      base: null,
      error: '',
      status: '',
      show: 0,
    },
    report: { title: '', author: '', notes: '', pics: [], plots: [], skip: {}, error: '' },
  };
  let running = null, // 'sweep' | 'find' | 'mesh'
    refresh = () => {}; // redraws the live half of the open panel

  let queued = false;
  live.tick = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      refresh();
    });
  };

  async function putBack(st) {
    try {
      await put(st.base);
      if (!st.base.state) await app.init();
    } catch (e) {
      st.error = 'The original case could not be put back: ' + e.message;
    }
  }
  // one job at a time: remembers the case, runs the work, puts the case back
  const toTop = box => requestAnimationFrame(() => box.isConnected && box.scrollIntoView({ block: 'start' }));
  async function job(kind, st, work) {
    if (running) throw Error('Another study is running. Stop it first.');
    if (app.running) throw Error('The case is still running. Stop it first, then start the study.');
    if (!app.geo) throw Error('Build a mesh first.');
    running = MR.study.running = kind;
    st.error = '';
    st.status = 'running';
    live.tick();
    let end = 'finished';
    try {
      end = (await work()) || 'finished';
    } catch (e) {
      if (e instanceof Stopped) end = 'stopped';
      else {
        end = 'failed';
        st.error = String((e && e.message) || e);
      }
    }
    if (end !== 'stopped' && st.base) await putBack(st); // with its own solution, never one from the study
    st.status = end;
    running = MR.study.running = null;
    live.tick();
    return end;
  }
  const stop = () => app.stop();

  const runDefaults = st => {
    const r = app.setup.run || {};
    if (!st.iters) st.iters = String(r.iter || 300);
    if (!st.steps) st.steps = String(r.steps || 200);
  };
  const whole = (v, what, min = 1) => {
    const n = Math.round(Number(v));
    if (!isFinite(n) || n < min) throw Error(what + ' must be a whole number of ' + min + ' or more.');
    return n;
  };
  function runOptions(st) {
    if (app.setup.general.time !== 'transient') return { iters: whole(st.iters, 'Iterations'), fresh: st.fresh };
    const w = Number(st.window);
    if (!(w > 0 && w <= 100)) throw Error('The averaging window must be between 1 and 100%.');
    return { steps: whole(st.steps, 'Time steps'), window: w, fresh: st.fresh };
  }
  function runFields(st, word) {
    return app.setup.general.time === 'transient'
      ? h('div', { class: 'st-two' }, field('Time steps ' + word, numIn(st, 'steps')), field('Average over the last (%)', numIn(st, 'window'), null))
      : field('Iterations ' + word + ', at most', numIn(st, 'iters'), 'A point that reaches the convergence targets stops sooner.');
  }

  /* ---------- the list of results to record ---------- */
  function outputCard(o, i, st, redraw, one) {
    const F = fieldList().map(f => [f.id, f.label]),
      all = app.geo.zones.map(z => [z.name, z.name]),
      W = (walls().length > 1 ? [['*', 'All walls']] : []).concat(walls().map(z => [z, z]));
    const parts = {
      coef: () => [
        h(
          'div',
          { class: 'st-two' },
          field('Direction', pick(o, 'dir', app.geo.dim === 3 ? DIRS : DIRS.slice(0, 4), redraw)),
          field('On', pick(o, 'zone', W, redraw)),
        ),
      ],
      force: () => parts.coef(),
      moment: () => [
        h(
          'div',
          { class: 'st-two' },
          field(
            'About axis',
            pick(
              o,
              'axis',
              app.geo.dim === 3
                ? [
                    ['x', 'x'],
                    ['y', 'y'],
                    ['z', 'z'],
                  ]
                : [['z', 'z']],
              redraw,
            ),
          ),
          field('On', pick(o, 'zone', W, redraw)),
        ),
      ],
      drop: () => [
        h('div', { class: 'st-two' }, field('From', pick(o, 'a', all, redraw)), field('To', pick(o, 'b', all, redraw))),
        field(
          'Pressure',
          pick(
            o,
            'field',
            [
              ['pressure', 'Static'],
              ['total-pressure', 'Total'],
            ],
            redraw,
          ),
        ),
      ],
      flow: () => [field('Through', pick(o, 'zone', all, redraw))],
      heat: () => [field('Through', pick(o, 'zone', all, redraw))],
      surface: () => [
        h('div', { class: 'st-two' }, field('Quantity', pick(o, 'field', F, redraw)), field('On', pick(o, 'zone', all, redraw))),
        field('Take the', pick(o, 'how', HOWS, redraw)),
      ],
      volume: () => [h('div', { class: 'st-two' }, field('Quantity', pick(o, 'field', F, redraw)), field('Take the', pick(o, 'how', VOLS, redraw)))],
      point: () => [
        field('Quantity', pick(o, 'field', F, redraw)),
        h(
          'div',
          { class: 'st-three' },
          ['x', 'y', 'z'].slice(0, app.geo.dim).map((a, k) => field(a + ' (m)', numIn(o.at, k))),
        ),
      ],
    };
    return h(
      'div',
      { class: 'st-card' },
      field(
        one ? 'Result' : 'Result ' + (i + 1),
        pick(
          o,
          'kind',
          KINDS.filter(([k]) => k !== 'heat' || app.setup.models.energy || app.setup.material.density === 'ideal-gas'),
          () => {
            st.outs[i] = newOutput(o.kind, o);
            redraw();
          },
        ),
      ),
      parts[o.kind](),
      !one && st.outs.length > 1 && btn('Remove this result', () => (st.outs.splice(i, 1), redraw()), 'text'),
    );
  }
  function outputSection(st, redraw, one) {
    if (!st.outs || !st.outs.length) st.outs = guessOutputs();
    if (one) st.outs = st.outs.slice(0, 1);
    return h(
      'section',
      null,
      h('h3', null, one ? 'Judged by' : 'Results to record'),
      st.outs.map((o, i) => outputCard(o, i, st, redraw, one)),
      !one &&
        st.outs.length < 5 &&
        btn('Add another result', () => (st.outs.push(newOutput(st.outs[st.outs.length - 1].kind === 'coef' ? 'drop' : 'coef')), redraw()), 'text'),
    );
  }
  const usesRef = st => (st.outs || []).some(o => o.kind === 'coef' || o.kind === 'moment');

  function findInput(id) {
    const q = inputs().find(i => i.id === id);
    if (!q) throw Error('One of the inputs is no longer part of this case. Pick it again.');
    return q;
  }
  const suggest = q => {
    const v = q.value === null ? 1 : inX(q, q.value),
      two = x => (q.whole ? Math.max(1, Math.round(x)) : clean(+x.toPrecision(2)));
    if (/angle/i.test(q.label) || q.unit === '°') return [0, 12];
    if (v === 0) return [0, 1];
    if (/^(°F|°C|K)$/.test(disp(q.unit).unit)) return [two(v), two(v + 50)];
    return [two(v * 0.5), two(v * 1.5)].sort((a, b) => a - b);
  };
  const favourite = list =>
    list.find(q => /angle of attack/i.test(q.label)) || list.find(isInletSpeed) || list.find(q => q.group === 'Shape') || list[0];

  // small words next to a live run
  function progress(left, doing) {
    const f = live.total ? Math.min(1, live.n / live.total) : 0,
      done = 100 * doing.share(f);
    return [
      h(
        'div',
        {
          class: 'st-bar',
          role: 'progressbar',
          'aria-label': 'Progress',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': String(Math.round(done)),
        },
        h('i', { style: 'width:' + done.toFixed(1) + '%' }),
      ),
      h(
        'div',
        { class: 'st-head' },
        h(
          'div',
          null,
          h(
            'p',
            { role: 'status' },
            doing.text,
            live.total
              ? h(
                  'span',
                  { class: 'st-dim' },
                  ', ' + (app.setup.general.time === 'transient' ? 'step ' : 'iteration ') + live.n + ' of ' + live.total,
                )
              : '',
          ),
          h('p', { class: 'st-dim' }, left),
        ),
        btn('Stop', stop, 'st-stop', { 'data-k': 'stop' }),
      ),
    ];
  }
  const badge = r => h('span', { class: 'st-s ' + r.status }, { waiting: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed' }[r.status]);

  /* ---------- parameter study ---------- */
  function mountSweep(el) {
    const st = store.sweep,
      box = root(el);
    runDefaults(st);
    const formBox = h('div'),
      liveBox = h('div', { class: 'st-live' }),
      grow = t => btn('See it larger', () => enlarge(liveBox, t), 'text', { class: 'st-t st-grow', 'data-k': 'grow' });
    let seen = null;
    box.append(
      h('p', { class: 'st-dim' }, 'Runs the case at several values of a setting, one after another, and collects the results.'),
      h('div', { class: 'st-cols' }, formBox, liveBox),
    );

    const form = () => {
      const list = inputs();
      st.ins = st.ins.filter(q => list.some(i => i.id === q.id));
      if (!st.ins.length && list.length) st.ins.push(card(favourite(list)));
      const lock = running === 'sweep' || (st.batch && st.status === 'stopped');
      formBox.replaceChildren(
        h(
          'fieldset',
          { disabled: lock },
          h(
            'section',
            null,
            h('h3', null, 'Setting to change'),
            st.ins.map((q, i) => inputCard(q, i, list)),
            st.ins.length === 1 &&
              list.length > 1 &&
              btn(
                'Change a second setting too',
                () => (st.ins.push(card(list.find(i => i.id !== st.ins[0].id && i.group !== 'Mesh') || list[0])), form()),
                'text',
              ),
            st.ins.length === 2 &&
              field(
                'Combine them as',
                pick(
                  st,
                  'how',
                  [
                    ['grid', 'Every combination'],
                    ['pairs', 'Matching pairs, first with first'],
                  ],
                  count,
                ),
              ),
          ),
          outputSection(st, form),
          h(
            'section',
            null,
            h('h3', null, 'Each point'),
            runFields(st, 'per point'),
            check(st, 'fresh', 'Start every point from scratch. Slower, but no point depends on the one before.'),
            st.ins.some(q => isInletSpeed(list.find(i => i.id === q.id) || { kind: '' })) &&
              usesRef(st) &&
              check(st, 'link', 'Let the reference speed follow the inlet speed, so coefficients stay comparable'),
          ),
        ),
        h('div', { style: 'height:14px' }),
        summary,
      );
      count();
    };
    const summary = h('section', null);
    const card = q => {
      const [a, b] = suggest(q);
      return { id: q.id, mode: 'range', from: String(a), to: String(b), n: '5', log: false, text: '' };
    };
    const inputCard = (q, i, list) => {
      const d = list.find(k => k.id === q.id);
      return h(
        'div',
        { class: 'st-card' },
        h(
          'div',
          { class: 'st-f' },
          h('span', null, 'Setting' + (st.ins.length > 1 ? ' ' + (i + 1) : '')),
          combo({
            value: d.label,
            label: 'Setting to change',
            placeholder: 'Type to search',
'aria-label': 'Search the settings',
            options: inputs,
            onpick: k => ((st.ins[i] = card(k)), form()),
          }),
        ),
        !running &&
          h(
            'p',
            { class: 'st-dim' },
            'Now ' + (d.value === null ? d.text : amount(d.value, d.unit)) + (d.kind === 'param' ? '. Changing it rebuilds the mesh.' : ''),
          ),
        h(
          'div',
          { class: 'st-row' },
          segment(
            q,
            'mode',
            [
              ['range', 'Range'],
              ['list', 'List'],
            ],
            form,
            'How to give the values',
          ),
        ),
        q.mode === 'range'
          ? [
              h(
                'div',
                { class: 'st-three' },
                field('From', numIn(q, 'from', { after: count })),
                field('To', numIn(q, 'to', { after: count })),
                field('Values', numIn(q, 'n', { after: count })),
              ),
              Number(q.from) > 0 && Number(q.to) > 0 && check(q, 'log', 'Space them by ratio, not by difference', count),
            ]
          : field(
              'Values' + (disp(d.unit).unit ? ' (' + disp(d.unit).unit + ')' : ''),
              textIn(q, 'text', { after: count, placeholder: '0, 4, 8, 10' }),
              'Separate with commas, or write 0 to 12 by 2.',
            ),
        st.ins.length > 1 && btn('Remove this setting', () => (st.ins.splice(i, 1), form()), 'text'),
      );
    };
    const lists = () => {
      if (st.ins.length === 2 && st.ins[0].id === st.ins[1].id) throw Error('The same setting is listed twice.');
      const ins = st.ins.map(q => findInput(q.id)),
        L = st.ins.map((q, i) => {
          const v = values(q).map(x => clean(disp(ins[i].unit).from(x)));
          v.forEach(x => possible(ins[i], x));
          return ins[i].whole ? v.map(Math.round).filter((x, k, a) => a.indexOf(x) === k) : v;
        });
      const slow = ins.length === 2 ? (ins[0].kind === 'param' ? 0 : ins[1].kind === 'param' ? 1 : -1) : -1;
      return { ins, L, ...plan(L, st.how, slow) };
    };
    const count = () => {
      let text = '',
        bad = '';
      try {
        const p = lists(),
          each = app.setup.general.time === 'transient' ? NaN : live.ms * Number(st.iters);
        text =
          p.points.length +
          (p.points.length === 1 ? ' point' : ' points') +
          (isNum(each) && each > 0
            ? ', at most ' + duration(each * p.points.length).replace('about ', '') + ' at the speed of your last run.'
            : '. The first one will show how long the rest will take.');
      } catch (e) {
        bad = e.message;
      }
      const stopped = st.status === 'stopped' && st.batch && st.batch.left;
      summary.replaceChildren(
        ...[
          !running && !stopped && (bad ? h('p', { class: 'st-err' }, bad) : h('p', { class: 'st-dim' }, text)),
          h(
            'div',
            { class: 'st-row' },
            running === 'sweep'
              ? h('span', { class: 'st-dim' }, 'Running. The settings above are locked until it stops.')
              : stopped
                ? [btn('Carry on', resume, 'st-go', { disabled: !!running }), btn('Change the study', edit)]
                : btn(st.batch ? 'Run again' : 'Run the study', start, 'st-go', { disabled: !!bad || !!running }),
          ),
          running && running !== 'sweep' && h('p', { class: 'st-dim' }, 'Another study is running.'),
        ].filter(Boolean),
      );
    };
    // leave a stopped study: keep its results, unlock the form, put the case back
    const edit = async () => {
      st.status = 'finished';
      form();
      if (st.base) await putBack(st);
      update();
    };
    async function start() {
      try {
        checkOutputs(st.outs);
        const p = lists();
        st.used = { ins: p.ins, outs: clone(st.outs), opt: runOptions(st), link: st.link && usesRef(st), name: caseName() };
        st.batch = new Batch(p.points, p.order);
        st.base = snap();
        st.show = Math.min(st.show, st.outs.length - 1);
        await resume(true);
      } catch (e) {
        st.error = e.message;
        update();
      }
    }
    async function resume(first) {
      const { ins, outs, opt, link } = st.used,
        b = st.batch;
      let broken = false;
      const work = async () => {
        if (first === true) st.base.state = (await iterations()) > 0 ? await keepState([]) : null;
        say('Study: ' + ins.map(q => nameOf(q)).join(' and ') + ', ' + b.left + ' points to run.', 'info');
        return b.go(async row => {
          let got;
          try {
            got = await solve(caseAt(st.base, ins, row.x, link), { ...opt, outs, fresh: opt.fresh || broken });
          } catch (e) {
            broken = !(e instanceof Stopped);
            throw e;
          }
          broken = false;
          got.state = await keepState(b.rows.map(r => r.state).concat(st.base.state));
          return got;
        }, live.tick);
      };
      const p = job('sweep', st, work);
      form();
      toTop(liveBox);
      const end = await p;
      if (end === 'finished')
        say(
          'Study finished: ' +
            b.count('done') +
            ' of ' +
            b.rows.length +
            ' points worked.' +
            (b.count('failed') ? ' ' + b.count('failed') + ' failed; the table says why.' : ''),
          'info',
        );
      form();
      update();
    }

    function update() {
      const b = st.batch,
        parts = [];
      if (seen !== running) count();
      seen = running;
      if (st.error) parts.push(h('p', { class: 'st-err', role: 'alert' }, st.error));
      if (!b) {
        show(liveBox, parts);
        return;
      }
      const done = b.rows.length - b.left;
      if (running === 'sweep') {
        const cur = b.rows.find(r => r.status === 'running'),
          eta = b.eta(isNum(live.ms) && st.used.opt.iters ? live.ms * st.used.opt.iters : NaN);
        parts.push(
          h(
            'section',
            null,
            progress(
              b.count('done')
                ? duration(eta).replace(/^about/, 'About') + ' left, going by the points already run.'
                : isNum(eta) && eta > 0
                  ? 'At most ' + duration(eta).replace('about ', '') + ' left. The first point will give a better figure.'
                  : 'The first point will show how long the rest will take.',
              {
                text: cur ? 'Point ' + (done + 1) + ' of ' + b.rows.length : 'Putting your case back',
                share: f => (done + (cur ? f : 0)) / b.rows.length,
              },
            ),
          ),
        );
      } else if (st.status === 'stopped' && b.left)
        parts.push(
          h('p', { class: 'st-note' }, 'Stopped with ' + done + ' of ' + b.rows.length + ' points run. Carry on picks up where it left off.'),
        );
      if (b.count('done')) parts.push(sweepChart());
      parts.push(sweepTable());
      if (b.count('done') || b.count('failed'))
        parts.push(
          h(
            'div',
            { class: 'st-row' },
            btn('Save as CSV', () => saveText(fileName('study', 'csv'), sweepCsv(), 'text/csv', 'the table')),
            app.copy && btn('Copy the table', () => app.copy(sweepCsv().replace(/,/g, '\t'))),
            b.count('failed') && !running && btn('Try the failed points again', () => (b.retry(), resume())),
          ),
        );
      parts.push(grow('Parameter study'));
      show(liveBox, parts, 'sweep');
    }
    function sweepChart() {
      const { outs } = st.used;
      return h(
        'section',
        null,
        outs.length > 1
          ? field(
              'Show',
              pick(
                st,
                'show',
                outs.map((o, i) => [String(i), outputName(o)]),
                update,
              ),
            )
          : null,
        plot('sweep', sweepSpec(st, st.show)),
      );
    }
    function sweepTable() {
      const { ins, outs } = st.used,
        b = st.batch;
      return h(
        'div',
        { class: 'st-scroll', tabindex: '0', role: 'region', 'aria-label': 'Study results' },
        h(
          'table',
          null,
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              ins.map(q => h('th', null, nameOf(q))),
              outs.map(o => h('th', null, outputName(o))),
              h('th', null, 'Iterations'),
              h('th', { class: 'l' }, 'Status'),
              h('th', null, ''),
            ),
          ),
          h(
            'tbody',
            null,
            b.rows.flatMap(r => [
              h(
                'tr',
                { class: r.status === 'running' ? 'now' : '' },
                r.x.map((v, i) => h('td', null, fmt(inX(ins[i], v)))),
                outs.map((o, j) => h('td', null, r.y ? fmt(outY(o, r.y[j])) : '')),
                h('td', null, r.iters ? int(r.iters) : ''),
                h('td', { class: 'l' }, badge(r)),
                h(
                  'td',
                  null,
                  r.status === 'done' &&
                    !running &&
                    btn('Open', () => reopen(st, r), 'text', {
                      'aria-label': 'Open the case at ' + r.x.map((v, i) => fmt(inX(ins[i], v))).join(', '),
                      'data-k': 'o' + r.i,
                    }),
                ),
              ),
              r.note && h('tr', null, h('td', { class: 'w', colspan: String(ins.length + outs.length + 3) }, r.note)),
            ]),
          ),
        ),
      );
    }
    form();
    refresh = update;
    update();
  }
  async function reopen(st, r) {
    try {
      st.error = '';
      const c = caseAt(st.base, st.used.ins, r.x, st.used.link);
      c.state = r.state;
      await put(c);
      if (!r.state) await app.init();
      say(
        'Opened the case at ' +
          st.used.ins.map((q, i) => q.label + ' = ' + amount(r.x[i], q.unit)).join(', ') +
          (r.state ? '.' : '. Its solution was too big to keep, so run it again.'),
        'info',
      );
    } catch (e) {
      st.error = 'That point could not be opened: ' + e.message;
    }
    live.tick();
  }
  // table and chart of a sweep, shared with the report
  function sweepCsv() {
    const st = store.sweep,
      { ins, outs } = st.used;
    return csv([
      [...ins.map(nameOf), ...outs.map(outputName), 'Iterations', 'Status', 'Note'],
      ...st.batch.rows.map(r => [
        ...r.x.map((v, i) => clean(inX(ins[i], v))),
        ...outs.map((o, j) => (r.y ? outY(o, r.y[j]) : null)),
        r.iters || null,
        r.status,
        r.note,
      ]),
    ]);
  }
  function sweepSpec(st, show) {
    const { ins, outs } = st.used,
      j = Number(show) || 0,
      R = st.batch.rows.filter(r => r.y && isNum(r.y[j])),
      y = { label: outputName(outs[j]) },
      uniq = k => [...new Set(R.map(r => r.x[k]))].sort((a, b) => a - b),
      log = k => {
        const q = st.ins.find(i => i.id === ins[k].id);
        return !!(q && q.mode === 'range' && q.log);
      };
    const line = (rows, k) => rows.map(r => [inX(ins[k], r.x[k]), outY(outs[j], r.y[j])]).sort((a, b) => a[0] - b[0]);
    if (ins.length === 1 || st.how === 'pairs')
      return { series: [{ name: outputLabel(outs[j]), points: line(R, 0), style: 'both' }], x: { label: nameOf(ins[0]), log: log(0) }, y };
    const a = uniq(0).length >= uniq(1).length ? 0 : 1, // the input with more values goes along the bottom
      b = 1 - a,
      V = uniq(b),
      pickV = V.length <= 5 ? V : [0, 1, 2, 3, 4].map(i => V[Math.round((i * (V.length - 1)) / 4)]);
    return {
      series: pickV.map(v => ({
        name: ins[b].label.replace(/^.*: /, '') + ' ' + amount(v, ins[b].unit),
        points: line(
          R.filter(r => r.x[b] === v),
          a,
        ),
        style: 'both',
      })),
      x: { label: nameOf(ins[a]), log: log(a) },
      y,
    };
  }

  /* ---------- find a value ---------- */
  function mountFind(el) {
    const st = store.find,
      box = root(el),
      formBox = h('div'),
      liveBox = h('div', { class: 'st-live' }),
      grow = t => btn('See it larger', () => enlarge(liveBox, t), 'text', { class: 'st-t st-grow', 'data-k': 'grow' }),
      summary = h('section', null);
    runDefaults(st);
    box.append(
      h('p', { class: 'st-dim' }, 'Searches for the setting that gives the best result, or a result you name, in as few runs as it can.'),
      h('div', { class: 'st-cols' }, formBox, liveBox),
    );
    let seen = null;
    const LIMIT = { 1: ['12', 5], 2: ['24', 10], 3: ['36', 16] };
    const card = q => {
      const [a, b] = suggest(q);
      return { id: q.id, lo: String(a), hi: String(b) };
    };
    const usable = () => inputs().filter(q => !q.whole);
    const form = () => {
      const list = usable();
      st.ins = st.ins.filter(q => list.some(i => i.id === q.id));
      if (!st.ins.length && list.length) st.ins.push(card(favourite(list)));
      if (!st.budget) st.budget = LIMIT[st.ins.length][0];
      const lock = running === 'find' || st.status === 'stopped';
      formBox.replaceChildren(
        h(
          'fieldset',
          { disabled: lock },
          h(
            'section',
            null,
            h('h3', null, 'Goal'),
            field(
              'Make the result',
              pick(
                st,
                'goal',
                [
                  ['max', 'As large as possible'],
                  ['min', 'As small as possible'],
                  ['target', 'Equal to a value'],
                ],
                form,
              ),
            ),
            st.goal === 'target' &&
              field(
                'Wanted value' + (st.outs && st.outs[0] && disp(outputUnit(st.outs[0])).unit ? ' (' + disp(outputUnit(st.outs[0])).unit + ')' : ''),
                numIn(st, 'target', { after: check1 }),
              ),
          ),
          outputSection(st, form, true),
          h(
            'section',
            null,
            h('h3', null, 'By changing'),
            st.ins.map((q, i) => {
              const d = list.find(k => k.id === q.id);
              return h(
                'div',
                { class: 'st-card' },
                h(
                  'div',
                  { class: 'st-f' },
                  h('span', null, 'Setting' + (st.ins.length > 1 ? ' ' + (i + 1) : '')),
                  combo({
                    value: d.label,
                    label: 'Setting to change',
                    placeholder: 'Type to search',
'aria-label': 'Search the settings',
                    options: usable,
                    onpick: k => ((st.ins[i] = card(k)), form()),
                  }),
                ),
                !running &&
                  h(
                    'p',
                    { class: 'st-dim' },
                    'Now ' + (d.value === null ? d.text : amount(d.value, d.unit)) + (d.kind === 'param' ? '. Changing it rebuilds the mesh.' : ''),
                  ),
                h(
                  'div',
                  { class: 'st-two' },
                  field('No lower than', numIn(q, 'lo', { after: check1 })),
                  field('No higher than', numIn(q, 'hi', { after: check1 })),
                ),
                st.ins.length > 1 && btn('Remove this setting', () => (st.ins.splice(i, 1), (st.budget = LIMIT[st.ins.length][0]), form()), 'text'),
              );
            }),
            st.ins.length < 3 &&
              list.length > st.ins.length &&
              btn(
                'Change another setting too',
                () => (
                  st.ins.push(card(list.find(k => !st.ins.some(q => q.id === k.id) && k.group !== 'Mesh') || list[0])),
                  (st.budget = LIMIT[st.ins.length][0]),
                  form()
                ),
                'text',
              ),
          ),
          h(
            'section',
            null,
            h('h3', null, 'Effort'),
            h(
              'div',
              { class: 'st-two' },
              field('Runs, at most', numIn(st, 'budget', { after: check1 })),
              field('Settle within (% of range)', numIn(st, 'tol', { after: check1 })),
            ),
            runFields(st, 'per run'),
            st.ins.some(q => isInletSpeed(list.find(i => i.id === q.id) || { kind: '' })) &&
              usesRef(st) &&
              check(st, 'link', 'Let the reference speed follow the inlet speed, so coefficients stay comparable'),
          ),
        ),
        h('div', { style: 'height:14px' }),
        summary,
      );
      check1();
    };
    const read = () => {
      const ins = st.ins.map(q => findInput(q.id)),
        num = (v, what) => {
          const n = Number(v);
          if (String(v).trim() === '' || !isFinite(n)) throw Error(what + ' needs a number.');
          return n;
        },
        lo = st.ins.map((q, i) => clean(disp(ins[i].unit).from(num(q.lo, 'The lower limit of ' + ins[i].label)))),
        hi = st.ins.map((q, i) => clean(disp(ins[i].unit).from(num(q.hi, 'The upper limit of ' + ins[i].label))));
      lo.forEach((v, i) => {
        if (!(hi[i] > v)) throw Error('For ' + ins[i].label + ', the upper limit must be above the lower limit.');
      });
      ins.forEach((q, i) => possible(q, lo[i]));
      if (new Set(st.ins.map(q => q.id)).size < st.ins.length) throw Error('The same setting is listed twice.');
      return {
        ins,
        lo,
        hi,
        outs: clone(st.outs),
        goal: st.goal,
        target: st.goal === 'target' ? disp(outputUnit(st.outs[0])).from(num(st.target, 'The wanted value')) : 0,
        budget: whole(st.budget, 'With ' + ins.length + (ins.length > 1 ? ' settings' : ' setting') + ', the number of runs', LIMIT[ins.length][1]),
        tol: Math.min(0.2, Math.max(0.0005, num(st.tol, 'Settle within') / 100)),
        opt: runOptions(st),
        link: st.link && usesRef(st),
        start: ins.map((q, i) => (q.value !== null && q.value > lo[i] && q.value < hi[i] ? q.value : (lo[i] + hi[i]) / 2)),
        name: caseName(),
      };
    };
    const check1 = () => {
      let bad = '';
      try {
        read();
      } catch (e) {
        bad = e.message;
      }
      const stopped = st.status === 'stopped';
      summary.replaceChildren(
        ...[
          bad && !running && !stopped && h('p', { class: 'st-err' }, bad),
          h(
            'div',
            { class: 'st-row' },
            running === 'find'
              ? h('span', { class: 'st-dim' }, 'Running. The settings above are locked until it stops.')
              : stopped
                ? [btn('Carry on', go, 'st-go', { disabled: !!running }), btn('Change the search', leave)]
                : btn(st.runs.length ? 'Search again' : 'Start the search', start, 'st-go', { disabled: !!bad || !!running }),
          ),
          running && running !== 'find' && h('p', { class: 'st-dim' }, 'Another study is running.'),
        ].filter(Boolean),
      );
    };
    const leave = async () => {
      st.status = 'finished';
      form();
      if (st.base) await putBack(st);
      update();
    };
    function start() {
      try {
        checkOutputs(st.outs);
        st.used = read();
        st.runs = [];
        st.result = null;
        st.base = snap();
        go(true);
      } catch (e) {
        st.error = e.message;
        update();
      }
    }
    async function go(first) {
      const u = st.used;
      let broken = false;
      const run = async x => {
        const X = [].concat(x),
          old = st.runs.find(r => r.status !== 'waiting' && r.x.every((v, i) => Math.abs(v - X[i]) <= 1e-9 * (u.hi[i] - u.lo[i])));
        if (old) return old.y ? old.y[0] : NaN;
        const row = { i: st.runs.length, x: X, status: 'running', y: null, note: '', iters: 0 };
        st.runs.push(row);
        live.tick();
        const t = Date.now();
        try {
          Object.assign(row, await solve(caseAt(st.base, u.ins, X, u.link), { ...u.opt, outs: u.outs, fresh: broken }), {
            status: 'done',
            ms: Date.now() - t,
            at: Date.now(),
          });
          broken = false;
          row.state = await keepState(st.runs.map(r => r.state).concat(st.base.state));
          return row.y[0];
        } catch (e) {
          if (e instanceof Stopped) {
            st.runs.pop();
            throw e;
          }
          broken = true;
          Object.assign(row, { status: 'failed', note: e.message, ms: Date.now() - t });
          return NaN;
        } finally {
          live.tick();
        }
      };
      const p = job('find', st, async () => {
        if (first === true) st.base.state = (await iterations()) > 0 ? await keepState([]) : null;
        const o = { goal: u.goal, target: u.target, budget: u.budget, tol: u.tol };
        st.result =
          u.ins.length === 1
            ? await best1(run, u.lo[0], u.hi[0], o)
            : await bestN(run, u.lo, u.hi, { ...o, tol: Math.max(u.tol, 0.004), start: u.start });
      });
      form();
      toTop(liveBox);
      const end = await p;
      if (end === 'finished' && st.result) say('Search finished: ' + findWords(st)[0], 'info');
      form();
      update();
    }
    function update() {
      const parts = [];
      if (st.error) parts.push(h('p', { class: 'st-err', role: 'alert' }, st.error));
      if (seen !== running) check1();
      seen = running;
      const u = st.used;
      if (u && (st.runs.length || running === 'find')) {
        const good = st.runs.filter(r => r.y),
          best = bestRun(st);
        if (running === 'find') {
          const ms = good.slice(-4).map(r => r.ms),
            each = ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : NaN,
            left = u.budget - st.runs.length + 1,
            n = st.runs.length;
          parts.push(
            h(
              'section',
              null,
              progress(
                isNum(each)
                  ? 'At most ' +
                      duration(each * left).replace('about ', '') +
                      ' left, going by the runs so far. It stops sooner if the answer settles.'
                  : 'The first run will show how long the rest will take.',
                {
                  text: 'Run ' + n + ' of at most ' + u.budget,
                  share: f => (n - 1 + f) / u.budget,
                },
              ),
            ),
          );
        } else if (st.status === 'stopped')
          parts.push(h('p', { class: 'st-note' }, 'Stopped after ' + st.runs.length + ' runs. Carry on picks up where it left off.'));
        if (best)
          parts.push(
            h(
              'section',
              null,
              h('h3', null, st.result ? 'Answer' : 'Best so far'),
              h(
                'p',
                { class: 'st-big' },
                u.ins.map((q, i) => (u.ins.length > 1 ? q.label.replace(/^.*: /, '') + ' ' : '') + amount(best.x[i], q.unit)).join(', '),
              ),
              h('p', null, outputLabel(u.outs[0]) + ' ' + amount(best.y[0], outputUnit(u.outs[0]))),
              st.result &&
                findWords(st)
                  .slice(1)
                  .map(t => h('p', { class: 'st-dim' }, t)),
              st.result &&
                !running &&
                h(
                  'div',
                  { class: 'st-row' },
                  btn('Open the case with this value', () => reopen(st, best), 'st-go'),
                ),
            ),
          );
        if (good.length > 1) {
          parts.push(plot('find', findSpec(st)));
        }
        parts.push(
          h(
            'div',
            { class: 'st-scroll', tabindex: '0', role: 'region', 'aria-label': 'Runs of the search' },
            h(
              'table',
              null,
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, 'Run'),
                  u.ins.map(q => h('th', null, nameOf(q))),
                  h('th', null, outputName(u.outs[0])),
                  h('th', { class: 'l' }, 'Status'),
                  h('th', null, ''),
                ),
              ),
              h(
                'tbody',
                null,
                st.runs.flatMap(r => [
                  h(
                    'tr',
                    { class: r === best ? 'best' : r.status === 'running' ? 'now' : '' },
                    h('td', null, r.i + 1),
                    r.x.map((v, i) => h('td', null, fmt(inX(u.ins[i], v)))),
                    h('td', null, r.y ? fmt(outY(u.outs[0], r.y[0])) : ''),
                    h('td', { class: 'l' }, badge(r)),
                    h(
                      'td',
                      null,
                      r.y && !running && btn('Open', () => reopen(st, r), 'text', { 'aria-label': 'Open run ' + (r.i + 1), 'data-k': 'o' + r.i }),
                    ),
                  ),
                  r.note && h('tr', null, h('td', { class: 'w', colspan: String(u.ins.length + 4) }, r.note)),
                ]),
              ),
            ),
          ),
          !running &&
            h(
              'div',
              { class: 'st-row' },
              btn('Save as CSV', () => saveText(fileName('search', 'csv'), findCsv(), 'text/csv', 'the table')),
            ),
        );
      }
      if (st.runs.length) parts.push(grow('Find a value'));
      show(liveBox, parts, 'find');
    }
    form();
    refresh = update;
    update();
  }
  const meritFor = u => (u.goal === 'max' ? y => -y : u.goal === 'target' ? y => Math.abs(y - u.target) : y => y);
  function bestRun(st) {
    const m = meritFor(st.used);
    return st.runs.filter(r => r.y && isNum(r.y[0])).reduce((b, r) => (!b || m(r.y[0]) < m(b.y[0]) ? r : b), null);
  }
  function findCsv() {
    const { runs, used: u } = store.find;
    return csv([
      ['Run', ...u.ins.map(nameOf), outputName(u.outs[0]), 'Iterations', 'Status', 'Note'],
      ...runs.map(r => [
        r.i + 1,
        ...r.x.map((v, i) => clean(inX(u.ins[i], v))),
        r.y ? outY(u.outs[0], r.y[0]) : null,
        r.iters || null,
        r.status,
        r.note,
      ]),
    ]);
  }
  function findSpec(st) {
    const u = st.used,
      X = v => inX(u.ins[0], v),
      Y = v => outY(u.outs[0], v),
      R = st.runs.filter(r => r.y && isNum(r.y[0])),
      best = bestRun(st),
      marks = u.goal === 'target' ? [{ y: Y(u.target), label: 'Wanted ' + fmt(Y(u.target)) }] : [];
    if (u.ins.length === 1) {
      if (best) marks.push({ x: X(best.x[0]), label: 'Best ' + fmt(X(best.x[0])) });
      return {
        series: [{ name: outputLabel(u.outs[0]), points: R.map(r => [X(r.x[0]), Y(r.y[0])]).sort((a, b) => a[0] - b[0]), style: 'both' }],
        x: { label: nameOf(u.ins[0]) },
        y: { label: outputName(u.outs[0]) },
        marks,
      };
    }
    const m = meritFor(u);
    let top = Infinity,
      bestY = NaN;
    const path = R.map(r => {
      if (m(r.y[0]) < top) [top, bestY] = [m(r.y[0]), r.y[0]];
      return [r.i + 1, Y(bestY)];
    });
    return {
      series: [
        { name: 'Best so far', points: path, style: 'line' },
        { name: 'Each run', points: R.map(r => [r.i + 1, Y(r.y[0])]), style: 'dots' },
      ],
      x: { label: 'Run' },
      y: { label: outputName(u.outs[0]) },
      marks,
    };
  }
  function findWords(st) {
    const u = st.used,
      r = st.result,
      best = bestRun(st),
      out = outputLabel(u.outs[0]).toLowerCase(),
      runs = st.runs.length + (st.runs.length === 1 ? ' run' : ' runs');
    if (!best || r.why === 'failed')
      return ['none of the runs worked.', 'None of the ' + runs + ' gave a result. The table says why; try gentler limits or more iterations.'];
    const at = u.ins.map((q, i) => q.label + ' = ' + amount(best.x[i], q.unit)).join(', '),
      words = [at + ' gives ' + out + ' ' + amount(best.y[0], outputUnit(u.outs[0])) + '.'];
    if (r.why === 'found' && u.goal === 'target')
      words.push(
        'It took ' +
          runs +
          ' and landed within ' +
          pct(Math.max(Math.abs(best.y[0] - u.target) / Math.max(Math.abs(u.target), 1e-300), 1e-4), 2) +
          ' of the wanted value.',
      );
    else if (r.why === 'found')
      words.push(
        'It took ' +
          runs +
          '.' +
          (u.ins.length === 1 && r.within > 0
            ? ' The best value is pinned down to about ' +
              fmt(spread1(best.x[0], r.within, u.ins[0].unit), 2) +
              withUnit(disp(u.ins[0].unit).unit) +
              ' either way.'
            : ''),
      );
    else if (r.why === 'budget')
      words.push('The ' + runs + ' ran out before the answer settled, so a better value may still exist nearby. Allow more runs to finish.');
    else if (r.why === 'closest')
      words.push(
        'No value between the limits gave exactly ' + amount(u.target, outputUnit(u.outs[0])) + '. This is the closest it came, in ' + runs + '.',
      );
    else if (r.why === 'failing') words.push('Runs kept failing close to the answer, so this is the best that worked, in ' + runs + '.');
    const edges = []
      .concat(r.edge)
      .map((e, i) => e && u.ins[i].label + ' is at its ' + (e === 'low' ? 'lower' : 'upper') + ' limit')
      .filter(Boolean);
    if (edges.length) words.push(edges.join(' and ') + '. The true best may lie beyond it, so consider widening the range.');
    if (u.ins.length > 1) words.push('With several settings, a search follows the best area it finds. A second, separate good area can be missed.');
    return words;
  }

  /* ---------- mesh check ---------- */
  function meshLevels(st) {
    const r = app.recipe,
      k = Number(st.factor),
      n = Number(st.count),
      first = st.place === 'middle' ? 1 / k : 1;
    return Array.from({ length: n }, (_, i) => {
      const f = clean(first * Math.pow(k, i));
      return {
        k: f,
        params: f === 1 ? clone(r.params || {}) : refineParams(paramList(r), r.params || {}, f),
        cells: Math.round(app.geo.nc * Math.pow(f, app.geo.dim)),
      };
    });
  }
  function mountMesh(el) {
    const st = store.mesh,
      box = root(el),
      formBox = h('div'),
      liveBox = h('div', { class: 'st-live' }),
      grow = t => btn('See it larger', () => enlarge(liveBox, t), 'text', { class: 'st-t st-grow', 'data-k': 'grow' }),
      summary = h('section', null);
    let seen = null;
    runDefaults(st);
    box.append(
      h('p', { class: 'st-dim' }, 'Solves the same case on finer and finer meshes to show how much the result depends on the mesh.'),
      h('div', { class: 'st-cols' }, formBox, liveBox),
    );
    const form = () => {
      if (!canRebuild(app.recipe) || !paramList(app.recipe).some(meshRole)) {
        formBox.replaceChildren(
          h(
            'p',
            { class: 'st-note' },
            canRebuild(app.recipe)
              ? 'This shape has no mesh settings that can be refined.'
              : 'This mesh was imported, so Rillwork cannot make a finer version of it. Import two or three meshes of different fineness and compare the result by hand.',
          ),
        );
        return;
      }
      let L = [];
      try {
        L = meshLevels(st);
      } catch (e) {
        st.error = e.message;
      }
      const changed = paramList(app.recipe).filter(
          p => meshRole(p) && L.some(q => q.params[p.k] !== undefined && q.params[p.k] !== L[0].params[p.k]),
        ),
        lock = running === 'mesh' || st.status === 'stopped',
        big = Math.max(...L.map(q => q.cells));
      formBox.replaceChildren(
        h(
          'fieldset',
          { disabled: lock },
          h(
            'section',
            null,
            h('h3', null, 'Meshes'),
            h(
              'div',
              { class: 'st-two' },
              field(
                'How many',
                pick(
                  st,
                  'count',
                  [
                    ['3', '3 meshes'],
                    ['4', '4 meshes'],
                  ],
                  form,
                ),
              ),
              field(
                'Each finer by',
                pick(
                  st,
                  'factor',
                  [
                    ['1.3', '1.3 times'],
                    ['1.5', '1.5 times'],
                    ['2', '2 times'],
                  ],
                  form,
                ),
              ),
            ),
            field(
              'The mesh you have now is',
              pick(
                st,
                'place',
                [
                  ['coarsest', 'The coarsest of them'],
                  ['middle', 'The second, with one coarser'],
                ],
                form,
              ),
            ),
            h(
              'div',
              { class: 'st-scroll', tabindex: '0', role: 'region', 'aria-label': 'What changes on each mesh' },
              h(
                'table',
                null,
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { class: 'l' }, ''),
                    L.map((q, i) => h('th', null, 'Mesh ' + (i + 1) + (q.k === 1 ? ', now' : ''))),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  h(
                    'tr',
                    null,
                    h('td', { class: 'l' }, 'Cells, about'),
                    L.map(q => h('td', null, int(q.cells))),
                  ),
                  changed.map(p =>
                    h(
                      'tr',
                      null,
                      h('td', { class: 'l' }, p.label),
                      L.map(q => h('td', null, fmt(q.params[p.k] === undefined ? p.val : q.params[p.k]))),
                    ),
                  ),
                ),
              ),
            ),
            big > 400000 &&
              h(
                'p',
                { class: 'st-err' },
                'The finest mesh would have about ' +
                  int(big) +
                  ' cells, which is likely too many for this machine. Use a smaller step or start from a coarser mesh.',
              ),
          ),
          outputSection(st, form),
          h(
            'section',
            null,
            h('h3', null, 'Each mesh'),
            runFields(st, 'on the present mesh'),
            h('p', { class: 'st-dim' }, 'Finer meshes get more iterations in proportion. The check only means something if every mesh converges.'),
          ),
        ),
        h('div', { style: 'height:14px' }),
        summary,
      );
      foot(big > 400000);
    };
    const foot = tooBig => {
      const stopped = st.status === 'stopped';
      summary.replaceChildren(
        ...[
          h(
            'div',
            { class: 'st-row' },
            running === 'mesh'
              ? h('span', { class: 'st-dim' }, 'Running. The settings above are locked until it stops.')
              : stopped
                ? [btn('Carry on', () => go(), 'st-go', { disabled: !!running }), btn('Change the check', leave)]
                : btn(st.levels.length ? 'Check again' : 'Check the mesh', start, 'st-go', { disabled: !!running || !!tooBig }),
          ),
          running && running !== 'mesh' && h('p', { class: 'st-dim' }, 'Another study is running.'),
        ].filter(Boolean),
      );
    };
    const leave = async () => {
      st.status = 'finished';
      form();
      if (st.base) await putBack(st);
      update();
    };
    function start() {
      try {
        checkOutputs(st.outs);
        const L = meshLevels(st);
        st.used = { outs: clone(st.outs), opt: runOptions(st), name: caseName(), order: app.setup.methods.mom === 'first' ? 1 : 2 };
        st.batch = new Batch(L.map(q => [q.k]));
        st.batch.rows.forEach((r, i) => Object.assign(r, L[i]));
        st.levels = st.batch.rows;
        st.show = Math.min(st.show, st.outs.length - 1);
        st.base = snap();
        go(true);
      } catch (e) {
        st.error = e.message;
        update();
      }
    }
    async function go(first) {
      const u = st.used;
      const p = job('mesh', st, async () => {
        if (first === true) st.base.state = (await iterations()) > 0 ? await keepState([]) : null;
        return st.batch.go(async r => {
          const c = {
              recipe: { ...recipeOf(st.base.recipe), params: r.params },
              setup: clone(st.base.setup),
              state: r.k === 1 ? st.base.state : null,
            },
            got = await solve(c, { ...u.opt, iters: u.opt.iters && Math.round(u.opt.iters * Math.max(1, r.k)), outs: u.outs }),
            q = app.geo.quality || {};
          return { ...got, cells: app.geo.nc, h: Math.pow((q.total || 1) / app.geo.nc, 1 / app.geo.dim) };
        }, live.tick);
      });
      form();
      toTop(liveBox);
      const end = await p;
      if (end === 'finished')
        say(
          'Mesh check finished. ' + u.outs.map((o, j) => gciWords(meshVerdict(st, j), outputLabel(o), v => amount(v, outputUnit(o), 5))).join(' '),
          'info',
        );
      form();
      update();
    }
    function update() {
      const parts = [];
      if (st.error) parts.push(h('p', { class: 'st-err', role: 'alert' }, st.error));
      if (seen !== running) foot();
      seen = running;
      const u = st.used,
        L = st.levels;
      if (u && L.length) {
        const done = L.filter(r => r.y);
        if (running === 'mesh') {
          const cur = L.find(r => r.status === 'running'),
            last = done[done.length - 1],
            cost = r => Math.pow(r.cells, 1.1) * Math.max(1, r.k),
            left = last ? (last.ms * L.filter(r => !r.y && r.status !== 'failed').reduce((a, r) => a + cost(r), 0)) / cost(last) : NaN,
            all = L.reduce((a, r) => a + cost(r), 0),
            past = L.filter(r => r.y || r.status === 'failed').reduce((a, r) => a + cost(r), 0);
          parts.push(
            h(
              'section',
              null,
              progress(
                isNum(left)
                  ? duration(left).replace(/^about/, 'About') + ' left, going by the meshes already run and the size of the rest.'
                  : 'The first mesh will show how long the rest will take.',
                {
                  text: cur ? 'Mesh ' + (cur.i + 1) + ' of ' + L.length + ', about ' + int(cur.cells) + ' cells' : 'Putting your case back',
                  share: f => (past + (cur ? f * cost(cur) : 0)) / all,
                },
              ),
            ),
          );
        } else if (st.status === 'stopped')
          parts.push(
            h('p', { class: 'st-note' }, 'Stopped after ' + done.length + ' of ' + L.length + ' meshes. Carry on picks up where it left off.'),
          );
        const j = Math.min(Number(st.show) || 0, u.outs.length - 1);
        if (done.length > 1) {
          const g = meshVerdict(st, j);
          parts.push(
            h(
              'section',
              null,
              u.outs.length > 1 &&
                field(
                  'Show',
                  pick(
                    st,
                    'show',
                    u.outs.map((o, i) => [String(i), outputName(o)]),
                    update,
                  ),
                ),
              h(
                'p',
                null,
                gciWords(g, outputLabel(u.outs[j]), v => amount(v, outputUnit(u.outs[j]), 5)),
              ),
              plot('mesh', meshSpec(st, j)),
              g.order && h('p', { class: 'st-dim' }, meshSmall(g)),
            ),
          );
        }
        parts.push(
          h(
            'div',
            { class: 'st-scroll', tabindex: '0', role: 'region', 'aria-label': 'Results on each mesh' },
            h(
              'table',
              null,
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, 'Mesh'),
                  h('th', null, 'Cells'),
                  h('th', null, outputName(u.outs[j])),
                  h('th', null, 'Change'),
                  h('th', { class: 'l' }, 'Status'),
                ),
              ),
              h(
                'tbody',
                null,
                L.flatMap((r, i) => {
                  const p = L[i - 1],
                    d = r.y && p && p.y ? (r.y[j] - p.y[j]) / Math.abs(r.y[j] || 1e-300) : NaN;
                  return [
                    h(
                      'tr',
                      { class: r.status === 'running' ? 'now' : '' },
                      h('td', null, i + 1),
                      h('td', null, (r.y ? '' : 'about ') + int(r.cells)),
                      h('td', null, r.y ? fmt(outY(u.outs[j], r.y[j]), 5) : ''),
                      h('td', null, isNum(d) ? (d > 0 ? '+' : d < 0 ? '-' : '') + pct(d) : ''),
                      h('td', { class: 'l' }, badge(r)),
                    ),
                    r.note && h('tr', null, h('td', { class: 'w', colspan: '5' }, r.note)),
                  ];
                }),
              ),
            ),
          ),
          !running &&
            done.length > 0 &&
            h(
              'div',
              { class: 'st-row' },
              btn('Save as CSV', () => saveText(fileName('mesh check', 'csv'), meshCsv(), 'text/csv', 'the table')),
            ),
        );
      }
      if (L.length) parts.push(grow('Mesh independence'));
      show(liveBox, parts, 'mesh');
    }
    form();
    refresh = update;
    update();
  }
  const meshVerdict = (st, j) =>
    gci(
      st.levels.filter(r => r.y && isNum(r.y[j])).map(r => ({ h: r.h, v: r.y[j] })),
      { order: st.used.order },
    );
  const meshSmall = g =>
    'Observed order ' +
    fmt(g.observed || g.order, 3) +
    (g.observed ? '' : ' (assumed)') +
    ', refinement ratio ' +
    fmt(g.r21, 3) +
    ', safety factor ' +
    g.safety +
    '. Method: Richardson extrapolation and grid convergence index, after Roache and the ASME procedure.';
  function meshSpec(st, j) {
    const R = st.levels.filter(r => r.y && isNum(r.y[j])),
      g = meshVerdict(st, j),
      marks =
        isNum(g.extrapolated) && g.state !== 'flat'
          ? [{ y: outY(st.used.outs[j], g.extrapolated), label: 'Endlessly fine mesh, estimated ' + fmt(outY(st.used.outs[j], g.extrapolated), 5) }]
          : [];
    return {
      series: [{ name: outputLabel(st.used.outs[j]), points: R.map(r => [r.cells, outY(st.used.outs[j], r.y[j])]), style: 'both' }],
      x: { label: 'Cells' },
      y: { label: outputName(st.used.outs[j]) },
      marks,
    };
  }
  function meshCsv() {
    const st = store.mesh,
      outs = st.used.outs;
    return csv([
      ['Mesh', 'Cells', 'Cell size (m)', ...outs.map(outputName), 'Iterations', 'Status', 'Note'],
      ...st.levels.map((r, i) => [
        i + 1,
        r.cells,
        r.h || null,
        ...outs.map((o, j) => (r.y ? outY(o, r.y[j]) : null)),
        r.iters || null,
        r.status,
        r.note,
      ]),
      [],
      ['Result', 'Extrapolated', 'Error band (%)', 'Observed order', 'Verdict'],
      ...outs.map((o, j) => {
        const g = meshVerdict(st, j);
        return [
          outputName(o),
          isNum(g.extrapolated) ? outY(o, g.extrapolated) : null,
          isNum(g.gci) ? 100 * g.gci : null,
          isNum(g.observed) ? g.observed : null,
          g.state,
        ];
      }),
    ]);
  }

  /* ---------- report ----------
     The report is built once as a list of blocks, then written out as HTML or as Markdown. */
  const RES = {
    cont: 'Continuity',
    u: 'x velocity',
    v: 'y velocity',
    w: 'z velocity',
    T: 'Temperature',
    s: 'Tracer',
    k: 'Turbulence k',
    eps: 'Epsilon',
    omega: 'Omega',
    nut: 'Nut',
  };
  const targetOf = (k, c) =>
    k === 'cont' ? c.cont : /^[uvw]$/.test(k) ? c.u : k === 'T' ? c.T : k === 's' ? c.s : /^(k|eps|omega|nut)$/.test(k) ? c.turb : undefined;
  const SECTIONS = [
    ['mesh', 'Geometry and Mesh'],
    ['physics', 'Models and Materials'],
    ['bounds', 'Boundary Conditions'],
    ['methods', 'Solution Methods'],
    ['conv', 'Convergence'],
    ['forces', 'Forces'],
    ['flux', 'Fluxes'],
    ['studies', 'Studies'],
    ['limits', 'How Far to Trust This'],
  ];
  const optLabel = (f, v) => {
    const o = (f.options || []).find(q => q[0] === v);
    return o ? o[1] : String(v);
  };
  // what a list of schema fields currently says, as [label, value] pairs
  function describe(fields, base) {
    const s = app.setup,
      local = base.length ? getIn(s, base) || {} : s,
      out = [];
    for (const f of fields || []) {
      if (!f.path || f.type === 'note' || f.type === 'heading' || (f.show && !safely(() => f.show(s, local, app.geo)))) continue;
      let v = getIn(s, base.concat(String(f.path).split('.')));
      if (v === undefined || v === null || v === '') v = f.def;
      if (v === undefined || v === '') continue;
      const isValue = q => typeof q === 'number' || (typeof q === 'string' && q.trim() !== '' && isFinite(+q)),
        D = disp(f.unit),
        plain = [].concat(v).every(isValue),
        unit = withUnit(plain ? D.unit : f.unit), // a formula stays in SI, as the engine reads it
        num = q => (isValue(q) ? fmt(clean(plain ? D.to(+q) : +q), 6) : String(q));
      if (f.type === 'bool') out.push([f.label, v ? 'Yes' : 'No']);
      else if (f.type === 'select') out.push([f.label, optLabel(f, v)]);
      else if (Array.isArray(v)) out.push([f.label, v.map(num).join(', ') + unit]);
      else if (typeof v !== 'object') out.push([f.label, num(v) + unit]);
    }
    return out;
  }
  const panelOf = id => ((MR.schema || {}).panels || []).find(p => p.id === id);
  const typeName = t => (((MR.schema || {}).bcTypes || []).find(q => q[0] === t) || [t, String(t).replace(/-/g, ' ')])[1];

  async function buildReport(st) {
    const s = app.setup,
      g = app.geo,
      q = g.quality || {},
      B = [],
      on = k => !st.skip[k],
      H = t => B.push({ t: 'h', text: t }),
      P = t => t && B.push({ t: 'p', text: t }),
      K = rows => rows.length && B.push({ t: 'pairs', rows }),
      T = (head, rows, o = {}) => rows.length && B.push({ t: 'table', head, rows, ...o }),
      C = (spec, caption) => spec && spec.series.some(x => x.points.length) && B.push({ t: 'chart', spec, caption }),
      energy = s.models.energy || s.material.density === 'ideal-gas',
      tpl = templateOf((app.recipe || {}).template),
      cautions = [];
    const hist = history();
    const last = hist.rows[hist.rows.length - 1];
    const solved = !!last || (await iterations()) > 0;

    if (st.notes.trim()) for (const t of st.notes.trim().split(/\n\s*\n/)) P(t.trim());
    if (st.pics.length || st.plots.length) H('Results');
    for (const p of st.pics) B.push({ t: 'image', src: p.src, caption: p.caption });
    for (const p of st.plots) C(p.spec, p.caption);

    if (on('mesh')) {
      H('Geometry and Mesh');
      const len = disp('m'),
        size = (g.bounds ? g.bounds.hi.map((v, i) => len.to(v - g.bounds.lo[i])) : [])
          .slice(0, g.dim)
          .map(v => fmt(v))
          .join(' × ');
      K([
        ['Shape', tpl ? tpl.name : g.name || 'Imported mesh'],
        ['Dimensions', g.axi ? 'Axisymmetric' : g.dim === 3 ? 'Three' : 'Two'],
        ['Overall size', size + withUnit(len.unit)],
        ['Cells', int(g.nc)],
        ['Nodes', int(g.nn)],
        ['Largest non-orthogonality', isNum(q.maxNon) ? fmt(q.maxNon, 3) + '°, average ' + fmt(q.meanNon, 2) + '°' : '–'],
        ['Largest aspect ratio', isNum(q.maxAR) ? fmt(q.maxAR, 3) : '–'],
        ['Smallest cell', isNum(q.minV) ? amount(q.minV, g.dim === 3 ? 'm³' : 'm²', 3) : '–'],
      ]);
      if (tpl && canRebuild(app.recipe))
        T(
          ['Shape setting', 'Value'],
          tpl.params.map(p => [p.label, shape(p, app.recipe.params[p.k] === undefined ? p.val : app.recipe.params[p.k])]),
        );
      if (q.bad) cautions.push(q.bad + ' cells of this mesh are inside out. The results cannot be trusted until that is fixed.');
      else if (q.maxNon > 75)
        cautions.push('Some cells are strongly slanted (non-orthogonality up to ' + fmt(q.maxNon, 3) + '°), which can hurt accuracy near them.');
    }
    if (on('physics')) {
      H('Models and Materials');
      const gen = describe((panelOf('general') || {}).fields, []),
        mod = describe((panelOf('models') || {}).fields, []);
      K(
        (gen.length || mod.length
          ? gen.concat(mod)
          : [
              ['Time', s.general.time],
              ['Viscous Model', s.models.visc],
            ]
        ).concat([['Fluid', s.material.name || '–']], describe((panelOf('material') || {}).fields, [])),
      );
      const extra = ((MR.schema || {}).panels || []).filter(
        p =>
          p.group === 'setup' &&
          !['general', 'models', 'material', 'cells', 'bcs', 'ref'].includes(p.id) &&
          (!p.show || safely(() => p.show(s, s, g))),
      );
      for (const p of extra) {
        const rows = describe(p.fields, []);
        if (rows.length) T([p.title, ''], rows);
      }
    }
    if (on('bounds')) {
      H('Boundary Conditions');
      const bc = (MR.schema || {}).bc || {};
      T(
        ['Boundary', 'Type', 'Settings'],
        g.zones.map(z => {
          const b = s.bc[z.name] || { type: z.type };
          return [
            z.name,
            typeName(b.type),
            describe(bc[b.type], ['bc', z.name])
              .map(([l, v]) => l + ': ' + v)
              .join('; ') || '–',
          ];
        }),
        { left: 3 },
      );
      const zones = (g.cellZones || []).map(z => [
        z.name,
        int(z.cells),
        describe((MR.schema || {}).cell, ['cells', z.name])
          .filter(r => r[1] !== 'No')
          .map(([l, v]) => l + ': ' + v)
          .join('; ') || '–',
      ]);
      if (zones.length > 1 || (zones[0] && zones[0][2] !== '–')) T(['Cell zone', 'Cells', 'Settings'], zones, { left: 3 });
    }
    if (on('methods')) {
      H('Solution Methods');
      K(describe((panelOf('methods') || {}).fields, []));
      T(['Under-relaxation', 'Factor'], describe((panelOf('controls') || {}).fields, []));
    }
    // convergence is always judged, even when its section is left out
    const missed = [];
    if (last) {
      for (const k in last.res) {
        const goal = targetOf(k, s.conv);
        if (goal && last.res[k] > goal) missed.push((RES[k] || k).toLowerCase() + ' ' + fmt(last.res[k], 2) + ' against ' + fmt(goal, 2));
      }
    }
    if (on('conv') && solved) {
      H('Convergence');
      const tr = s.general.time === 'transient';
      P(
        tr
          ? 'Transient run: ' +
              int(last ? last.step : 0) +
              ' time steps of ' +
              amount(s.run.dt, 's') +
              ', ending at ' +
              fmt(last ? last.time : 0) +
              ' s.'
          : 'Steady run: ' + int(last ? last.iter : live.iter) + ' iterations.',
      );
      if (last)
        T(
          ['Equation', 'Final residual', 'Target'],
          Object.keys(last.res).map(k => [RES[k] || k, fmt(last.res[k], 2), targetOf(k, s.conv) ? fmt(targetOf(k, s.conv), 2) : '–']),
        );
      const keys = last ? Object.keys(last.res) : [],
        series = k => ({ name: RES[k] || k, points: hist.rows.map(r => [r.iter, r.res[k]]), style: 'line' });
      if (hist.rows.length > 2)
        for (let i = 0; i < keys.length; i += 5)
          C(
            { series: keys.slice(i, i + 5).map(series), x: { label: 'Iteration' }, y: { label: 'Residual', log: true } },
            'Residuals against iteration.',
          );
      const mons = (s.monitors || []).filter(m => hist.rows.some(r => isNum(r.mon[m.id])));
      for (const m of mons.slice(0, 4))
        C(
          {
            series: [{ name: m.name || m.id, points: hist.rows.map(r => [tr ? r.time : r.iter, r.mon[m.id]]), style: 'line' }],
            x: { label: tr ? 'Time (s)' : 'Iteration' },
            y: { label: m.name || m.id },
          },
          (m.name || m.id) + ' against ' + (tr ? 'time.' : 'iteration.'),
        );
    }
    if (!solved) cautions.push('This case has not been solved yet, so the report holds no results.');
    else if (s.general.time !== 'transient' && missed.length)
      cautions.push('The run stopped before every residual target was met (' + missed.join('; ') + '). Treat the results as provisional.');
    else if (last && s.general.time !== 'transient') cautions.push('Every residual target was met.');

    if (solved) {
      const W = walls(),
        R = s.ref,
        qd = 0.5 * R.rho * R.U * R.U * R.A || 1;
      if (on('forces') && W.length) {
        const rows = [],
          three = g.dim === 3,
          one = async (name, zones) => {
            const F = await app.call('report.forces', { zones });
            rows.push(
              g.axi
                ? [name, F.px, F.vx, F.x, F.x / qd]
                : [
                    name,
                    F.px,
                    F.py,
                    ...(three ? [F.pz] : []),
                    F.vx,
                    F.vy,
                    ...(three ? [F.vz] : []),
                    F.x,
                    F.y,
                    ...(three ? [F.z] : []),
                    F.x / qd,
                    F.y / qd,
                    ...(three ? [F.z / qd] : []),
                  ],
            );
          };
        for (const z of W.slice(0, 12)) await one(z, [z]);
        if (W.length > 1) await one('All walls', W);
        H('Forces');
        const ax = g.axi ? ['x'] : three ? ['x', 'y', 'z'] : ['x', 'y'],
          N = disp('N'),
          in_ = ' (' + N.unit + ')';
        T(
          [
            'Wall',
            ...ax.map(a => 'Pressure ' + a + in_),
            ...ax.map(a => 'Friction ' + a + in_),
            ...ax.map(a => 'Total ' + a + in_),
            ...ax.map(a => 'Coefficient ' + a),
          ],
          rows.map(r => r.map((v, i) => (i ? fmt(i > 3 * ax.length ? v : N.to(v)) : v))),
        );
        P(
          (g.dim === 2 && !g.axi ? 'Forces are per meter of depth. ' : '') +
            'Coefficients use a reference speed of ' +
            amount(R.U, 'm/s') +
            ', density ' +
            amount(R.rho, 'kg/m³') +
            ' and area ' +
            amount(R.A, 'm²') +
            '.',
        );
      }
      const fl = await app.call('report.flux', {}),
        F = Array.isArray(fl) ? fl : fl.zones || [],
        sum = (k, f = () => true) => F.reduce((a, z) => a + (f(z[k]) ? z[k] || 0 : 0), 0),
        inflow = sum('mdot', v => v > 0),
        net = sum('mdot');
      if (on('flux')) {
        H('Fluxes');
        const [fm, fh, fa] = ['kg/s', 'W', 'm²'].map(disp);
        T(
          ['Boundary', 'Mass flow in (' + fm.unit + ')', ...(energy ? ['Heat in (' + fh.unit + ')'] : []), 'Area (' + fa.unit + ')'],
          F.map(z => [z.name, fmt(fm.to(z.mdot)), ...(energy ? [fmt(fh.to(z.heat))] : []), fmt(fa.to(z.area))]).concat([
            ['Net', fmt(fm.to(net), 3), ...(energy ? [fmt(fh.to(sum('heat')), 3)] : []), ''],
          ]),
          { total: true },
        );
      }
      if (inflow > 0 && s.general.time !== 'transient')
        cautions.push(
          (Math.abs(net) / inflow > 0.005 ? 'Mass is not balanced well: ' : 'Mass in and mass out agree to ') +
            (Math.abs(net) / inflow < 1e-4 ? 'better than 0.01%' : pct(net / inflow, 2)) +
            (Math.abs(net) / inflow > 0.005 ? ' of the inflow is unaccounted for.' : ' of the inflow.'),
        );
      const fam = MR.turb && MR.turb[s.models.visc] ? MR.turb[s.models.visc].family : s.models.visc;
      if (!['laminar', 'inviscid'].includes(fam) && W.length) {
        let lo = Infinity,
          hi = 0;
        for (const z of W.slice(0, 12)) {
          lo = Math.min(lo, value(await app.call('report.surface', { zone: z, field: 'y-plus', how: 'min' })));
          hi = Math.max(hi, value(await app.call('report.surface', { zone: z, field: 'y-plus', how: 'max' })));
        }
        if (hi > 0)
          cautions.push(
            'The first cells at the walls sit at y+ from ' +
              fmt(lo, 2) +
              ' to ' +
              fmt(hi, 2) +
              '.' +
              (/^(ke|rng)$/.test(fam) ? ' This turbulence model wants about 30 to 300.' : fam === 'les' ? ' Large-eddy runs want about 1.' : ''),
          );
      }
    }
    if (on('studies')) {
      const A = store.sweep,
        D = store.find,
        M = store.mesh;
      if ((A.batch && A.batch.count('done')) || (D.used && bestRun(D)) || M.levels.some(r => r.y)) H('Studies');
      if (A.batch && A.batch.count('done')) {
        P('Parameter study of ' + A.used.ins.map(nameOf).join(' and ') + ', run on “' + A.used.name + '”.');
        A.used.outs.forEach((o, j) => C(sweepSpec(A, j), outputLabel(o) + ' against ' + A.used.ins[0].label.toLowerCase() + '.'));
        T(
          [...A.used.ins.map(nameOf), ...A.used.outs.map(outputName), 'Status'],
          A.batch.rows.map(r => [
            ...r.x.map((v, i) => fmt(inX(A.used.ins[i], v))),
            ...A.used.outs.map((o, j) => (r.y ? fmt(outY(o, r.y[j])) : '–')),
            r.status === 'done' ? (r.note ? 'Not fully converged' : 'Done') : r.status === 'failed' ? 'Failed: ' + r.note : 'Not run',
          ]),
        );
      }
      if (D.used && D.result && bestRun(D)) {
        P(
          'Search for the ' +
            { max: 'largest', min: 'smallest', target: 'wanted' }[D.used.goal] +
            ' ' +
            outputLabel(D.used.outs[0]).toLowerCase() +
            (D.used.goal === 'target' ? ' of ' + fmt(D.used.target) : '') +
            ': ' +
            findWords(D).join(' '),
        );
        C(findSpec(D), 'Every run of the search.');
      }
      if (M.levels.some(r => r.y) && M.used) {
        P(
          'Mesh independence, checked on “' +
            M.used.name +
            '”. ' +
            M.used.outs.map((o, j) => gciWords(meshVerdict(M, j), outputLabel(o), v => amount(v, outputUnit(o), 5))).join(' '),
        );
        T(
          ['Mesh', 'Cells', ...M.used.outs.map(outputName)],
          M.levels.filter(r => r.y).map((r, i) => [String(i + 1), int(r.cells), ...r.y.map((v, j) => fmt(outY(M.used.outs[j], v), 5))]),
        );
        P('Error bands follow the grid convergence index of Roache and the ASME procedure (Celik and others, Journal of Fluids Engineering, 2008).');
      }
    }
    const M = store.mesh,
      checked = M.used && M.levels.filter(r => r.y).length > 1;
    cautions.push(
      checked
        ? 'The effect of the mesh was checked; see the mesh independence results.'
        : 'The effect of the mesh has not been checked, so part of every number here may come from the mesh.',
    );
    if (on('limits')) {
      H('How Far to Trust This');
      B.push({ t: 'list', rows: cautions });
      P(
        'These are computed predictions, not measurements. Turbulence and other models carry errors of their own that no convergence check reveals. Rillwork is not certified for design approval: check anything that matters against a second method or a test.',
      );
      const lim = ((MR.schema || {}).limits || []).filter(l => !/signoff|size/.test(l.id)).map(l => l.text);
      if (lim.length) {
        P('This version of Rillwork does not cover:');
        B.push({ t: 'list', rows: lim });
      }
    }
    return {
      title: st.title.trim() || caseName(),
      author: st.author.trim(),
      date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      blocks: B,
    };
  }
  const shape = (p, v) => (typeof v === 'number' && !p.text ? amount(v, p.unit, 6) : String(v) + withUnit(p.unit));
  function history() {
    const t = app.trace;
    if (t && t.x && t.x.length) {
      const at = i => o =>
        Object.fromEntries(
          Object.entries(o)
            .map(([k, v]) => [k, v[i]])
            .filter(q => isNum(q[1])),
        );
      return { rows: t.x.map((x, i) => ({ iter: x, step: x, time: t.t[i], res: at(i)(t.res), mon: at(i)(t.mon) })) };
    }
    return { rows: live.hist };
  }

  const REPORT_CSS = `
.mr-doc{--ink:#10211f;--dim:#54655f;--line:#d5dcda;--river:#0e5a5e;color:var(--ink);background:#fff;font:15px/1.5 Barlow,"Segoe UI",system-ui,sans-serif;max-width:900px;margin:0 auto;padding:36px 32px 48px;font-variant-numeric:tabular-nums}
.mr-doc *{box-sizing:border-box}
.mr-doc header{border-top:8px solid var(--river);padding-top:18px;margin-bottom:26px}
.mr-doc h1{font-size:32px;line-height:1.1;font-weight:600;margin:0 0 8px;overflow-wrap:anywhere}
.mr-doc header p{margin:0;color:var(--dim)}
.mr-doc h2{font-size:20px;line-height:1.25;font-weight:600;margin:34px 0 10px;padding-top:12px;border-top:1px solid var(--line)}
.mr-doc p{margin:0 0 12px;max-width:72ch}
.mr-doc figure{margin:0 0 20px}.mr-doc figure img{display:block;width:100%;height:auto;border:1px solid var(--line)}
.mr-doc figcaption{color:var(--dim);font-size:13px;margin-top:6px}
.mr-doc table{border-collapse:collapse;width:100%;font-size:13px;margin:0 0 18px}
.mr-doc th{font-weight:600;text-align:right;padding:6px 8px;border-bottom:1.5px solid var(--ink);vertical-align:bottom}
.mr-doc td{text-align:right;padding:5px 8px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
.mr-doc :is(th,td):first-child,.mr-doc .l{text-align:left}
.mr-doc tr.sum td{font-weight:600;border-top:1.5px solid var(--ink)}
.mr-doc dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 28px;margin:0 0 18px}
.mr-doc dl div{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid var(--line);padding:5px 0}
.mr-doc dt{color:var(--dim)}.mr-doc dd{margin:0;text-align:right;overflow-wrap:anywhere}
.mr-doc ul{margin:0 0 14px;padding-left:20px;max-width:76ch}.mr-doc li{margin-bottom:4px}
.mr-doc .wide{overflow-x:auto}
.mr-doc footer{margin-top:36px;padding-top:12px;border-top:1px solid var(--line);color:var(--dim);font-size:13px}
@media (max-width:620px){.mr-doc{padding:22px 16px 36px}.mr-doc h1{font-size:26px}.mr-doc dl{grid-template-columns:minmax(0,1fr)}}
@media print{.mr-doc{padding:0;max-width:none;font-size:10.5pt}.mr-doc header{-webkit-print-color-adjust:exact;print-color-adjust:exact}.mr-doc h2{break-after:avoid}.mr-doc :is(figure,tr,dl div){break-inside:avoid}.mr-doc .wide{overflow:visible}}
`;
  function reportBody(d) {
    const cell = (v, i, left, tag) => `<${tag}${i < left ? ' class="l"' : ''}>${esc(v)}</${tag}>`;
    const block = b => {
      switch (b.t) {
        case 'h':
          return `<h2>${esc(b.text)}</h2>`;
        case 'p':
          return `<p>${esc(b.text).replace(/\n/g, '<br>')}</p>`;
        case 'list':
          return `<ul>${b.rows.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`;
        case 'pairs':
          return `<dl>${b.rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
        case 'table':
          return `<div class="wide"><table><thead><tr>${b.head.map((v, i) => cell(v, i, b.left || 1, 'th')).join('')}</tr></thead><tbody>${b.rows.map((r, k) => `<tr${b.total && k === b.rows.length - 1 ? ' class="sum"' : ''}>${r.map((v, i) => cell(v, i, b.left || 1, 'td')).join('')}</tr>`).join('')}</tbody></table></div>`;
        case 'chart':
          return `<figure>${svgChart(b.spec, { w: 820, h: 330, alt: b.caption })}<figcaption>${esc(b.caption)}</figcaption></figure>`;
        case 'image':
          return `<figure><img src="${esc(b.src)}" alt="${esc(b.caption || 'View of the case')}">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}</figure>`;
      }
      return '';
    };
    return `<article class="mr-doc"><header><h1>${esc(d.title)}</h1><p>${[d.author, d.date].filter(Boolean).map(esc).join(', ')}</p></header>${d.blocks.map(block).join('\n')}<footer>Prepared with Rillwork on ${esc(d.date)}.</footer></article>`;
  }
  const reportHtml = d =>
    `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>${esc(d.title)}</title>\n<style>body{margin:0;background:#fff}${REPORT_CSS}</style>\n</head>\n<body>\n${reportBody(d)}\n</body>\n</html>\n`;
  function reportMd(d) {
    const c = v => String(v).replace(/\|/g, '\\|').replace(/\n/g, ' '),
      table = (head, rows, left = 1) =>
        '| ' +
        head.map(c).join(' | ') +
        ' |\n|' +
        head.map((_, i) => (i < left ? ' :-- |' : ' --: |')).join('') +
        '\n' +
        rows.map(r => '| ' + r.map(c).join(' | ') + ' |').join('\n');
    return (
      ['# ' + d.title, [d.author, d.date].filter(Boolean).join(', ')]
        .concat(
          d.blocks.map(b => {
            switch (b.t) {
              case 'h':
                return '## ' + b.text;
              case 'p':
                return b.text;
              case 'list':
                return b.rows.map(r => '- ' + r).join('\n');
              case 'pairs':
                return table(['Item', 'Value'], b.rows, 2);
              case 'table':
                return table(b.head, b.rows, b.left);
              case 'chart':
                return '*Chart, in the saved report: ' + b.caption + '*';
              case 'image':
                return '*Picture, in the saved report' + (b.caption ? ': ' + b.caption : '') + '*';
            }
            return '';
          }),
        )
        .join('\n\n') +
      '\n\nPrepared with Rillwork on ' +
      d.date +
      '.\n'
    );
  }

  // picture of the current view as a data address, kept to a sensible size
  async function picture() {
    const blob = await app.snapshot();
    if (!blob) throw Error('The viewer has nothing to show yet.');
    const read = b =>
      new Promise((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(r.result);
        r.onerror = () => no(Error('The picture could not be read.'));
        r.readAsDataURL(b);
      });
    const src = await read(blob);
    if (blob.size < 700e3) return src;
    const img = await new Promise((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(Error('The picture could not be read.'));
      i.src = src;
    });
    const k = Math.min(1, 1800 / img.width),
      c = document.createElement('canvas');
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.92);
  }

  function mountReport(el) {
    const st = store.report,
      box = root(el),
      top = h('div'),
      pics = h('section'),
      plots = h('section'),
      foot = h('section');
    const guard = f => async () => {
      st.error = '';
      try {
        await f();
      } catch (e) {
        st.error = String(e.message || e);
      }
      draw();
    };
    const add = st.add || (st.add = { kind: 'line', field: 'pressure', zone: '', axis: 'x', a: null, b: null });
    const draw = () => {
      if (!st.title) st.title = caseName();
      top.replaceChildren(
        h(
          'section',
          null,
          h(
            'p',
            { class: 'st-dim' },
            'A document of this case as it stands: setup, results, checks and studies. It opens in any browser, where you can print it or save it as a PDF.',
          ),
          field('Title', textIn(st, 'title')),
          field('Author', textIn(st, 'author', { autocomplete: 'name' })),
          field(
            'Summary and notes',
            Object.assign(h('textarea', { class: 'st-in', oninput: e => (st.notes = e.target.value) }), { value: st.notes }),
            'Shown at the start. Leave an empty line between paragraphs.',
          ),
        ),
      );
      pics.replaceChildren(
        h('h3', null, 'Pictures'),
        h('p', { class: 'st-dim' }, st.pics.length ? '' : 'Set up the view you want in the graphics window, then add it.'),
        h(
          'div',
          { class: 'st-pics' },
          st.pics.map((p, i) =>
            h(
              'div',
              { class: 'st-f' },
              h('img', { src: p.src, alt: p.caption || 'Picture ' + (i + 1) }),
              h('input', {
                class: 'st-in',
                type: 'text',
                value: p.caption,
                placeholder: 'Caption',
                'aria-label': 'Caption of picture ' + (i + 1),
                oninput: e => (p.caption = e.target.value),
              }),
              h(
                'div',
                { class: 'st-row' },
                i > 0 && btn('Move up', () => (st.pics.splice(i - 1, 0, st.pics.splice(i, 1)[0]), draw()), 'text'),
                btn('Remove', () => (st.pics.splice(i, 1), draw()), 'text'),
              ),
            ),
          ),
        ),
        h(
          'div',
          { class: 'st-row' },
          btn(
            'Add the current view',
            guard(async () => st.pics.push({ src: await picture(), caption: viewWords() })),
          ),
        ),
      );
      const F = fieldList().map(f => [f.id, f.label]);
      if (!add.zone) add.zone = walls()[0] || (app.geo.zones[0] || {}).name;
      if (!add.a) {
        const { lo, hi } = app.geo.bounds,
          m = (lo[1] + hi[1]) / 2;
        add.a = [lo[0], m, (lo[2] + hi[2]) / 2].map(v => clean(+v.toPrecision(3)));
        add.b = [hi[0], m, (lo[2] + hi[2]) / 2].map(v => clean(+v.toPrecision(3)));
      }
      const xyz = ['x', 'y', 'z'].slice(0, app.geo.dim);
      plots.replaceChildren(
        ...[
          h('h3', null, 'Plots'),
          st.plots.map((p, i) =>
            h(
              'div',
              { class: 'st-row' },
              h('span', null, p.caption),
              btn('Remove', () => (st.plots.splice(i, 1), draw()), 'text', { 'aria-label': 'Remove plot: ' + p.caption }),
            ),
          ),
          h(
            'details',
            { class: 'st-card', open: !!st.plotOpen, ontoggle: e => (st.plotOpen = e.target.open) },
            h('summary', null, 'Add a plot'),
            h(
              'div',
              { class: 'st-two', style: 'margin-top:10px' },
              field(
                'Along',
                pick(
                  add,
                  'kind',
                  [
                    ['line', 'A straight line'],
                    ['zone', 'A boundary'],
                  ],
                  draw,
                ),
              ),
              field('Quantity', pick(add, 'field', F)),
            ),
            add.kind === 'zone'
              ? h(
                  'div',
                  { class: 'st-two' },
                  field(
                    'Boundary',
                    pick(
                      add,
                      'zone',
                      app.geo.zones.map(z => [z.name, z.name]),
                    ),
                  ),
                  field('Against', pick(add, 'axis', [...xyz.map(a => [a, a]), ['arc', 'Distance along it']])),
                )
              : [
                  h('span', { class: 'st-dim' }, 'From (m)'),
                  h(
                    'div',
                    { class: 'st-three' },
                    xyz.map((a, k) =>
                      h('input', {
                        class: 'st-in',
                        inputmode: 'decimal',
                        'aria-label': 'From ' + a,
                        value: String(add.a[k]),
                        oninput: e => (add.a[k] = e.target.value),
                      }),
                    ),
                  ),
                  h('span', { class: 'st-dim' }, 'To (m)'),
                  h(
                    'div',
                    { class: 'st-three' },
                    xyz.map((a, k) =>
                      h('input', {
                        class: 'st-in',
                        inputmode: 'decimal',
                        'aria-label': 'To ' + a,
                        value: String(add.b[k]),
                        oninput: e => (add.b[k] = e.target.value),
                      }),
                    ),
                  ),
                ],
            h('div', { class: 'st-row', style: 'margin-top:10px' }, btn('Add this plot', guard(addPlot))),
          ),
        ].flat(),
      );
      foot.replaceChildren(
        ...[
          h('h3', null, 'Sections'),
          h(
            'div',
            { class: 'st-two' },
            SECTIONS.map(([k, l]) =>
              h(
                'label',
                { class: 'st-check' },
                h('input', { type: 'checkbox', checked: !st.skip[k], onchange: e => (st.skip[k] = !e.target.checked) }),
                h('span', null, l),
              ),
            ),
          ),
          st.error && h('p', { class: 'st-err', role: 'alert' }, st.error),
          running && h('p', { class: 'st-dim' }, 'A study is running. Wait for it to finish so the report describes your own case.'),
          h(
            'div',
            { class: 'st-row' },
            btn('Preview', guard(preview), 'st-go', { disabled: !!running }),
            btn(
              'Save the report',
              guard(async () => {
                const d = await buildReport(st),
                  ok = await saveText(fileName('report', 'html'), reportHtml(d), 'text/html', 'the report');
                if (ok !== false) say('Report saved. Open it in a browser to print it or save it as a PDF.', 'info');
              }),
              '',
              { disabled: !!running },
            ),
            btn(
              'Copy as Markdown',
              guard(async () => {
                await app.copy(reportMd(await buildReport(st)));
                say('Report copied as Markdown. Pictures and charts are only in the saved file.', 'info');
              }),
              '',
              { disabled: !!running },
            ),
          ),
        ].filter(Boolean),
      );
    };
    async function addPlot() {
      const f = fieldInfo(add.field),
        D = disp(f.unit),
        len = disp('m'),
        y = { label: f.label + (D.unit ? ' (' + D.unit + ')' : '') };
      let pts, x, caption;
      if (add.kind === 'zone') {
        pts = await app.call('plot.zone', { zone: add.zone, field: add.field, axis: add.axis });
        x = { label: add.axis === 'arc' ? 'Distance along ' + add.zone + ' (' + len.unit + ')' : add.axis + ' (' + len.unit + ')' };
        caption = f.label + ' along ' + add.zone + '.';
      } else {
        const [a, b] = [add.a, add.b].map(p => p.map(Number));
        if (a.concat(b).some(v => !isFinite(v))) throw Error('The two ends of the line need numbers.');
        pts = await app.call('plot.line', { a, b, n: 200, field: add.field });
        x = { label: 'Distance along the line (' + len.unit + ')' };
        const at = p =>
          '(' +
          p
            .slice(0, app.geo.dim)
            .map(v => fmt(v))
            .join(', ') +
          ')';
        caption = f.label + ' from ' + at(a) + ' to ' + at(b) + ' m.';
      }
      if (!pts || pts.length < 2) throw Error('That line does not cross the flow.');
      // a closed outline doubles back on x, so it reads better as dots
      const back = pts.some((p, i) => i && p[0] < pts[i - 1][0]);
      st.plots.push({
        caption,
        spec: {
          series: [{ name: f.label, points: pts.map(p => [len.to(p[0]), D.to(p[1])]), style: back && add.axis !== 'arc' ? 'dots' : 'line' }],
          x,
          y,
        },
      });
      st.plotOpen = false;
    }
    async function preview() {
      const d = await buildReport(st),
        dlg = h('dialog', { class: 'st-dlg', 'aria-label': 'Report preview' }),
        page = h('div', { class: 'st-paper' });
      page.attachShadow({ mode: 'open' }).innerHTML = '<style>' + REPORT_CSS + '</style>' + reportBody(d);
      dlg.append(
        h(
          'div',
          null,
          h('strong', null, 'Report preview'),
          h(
            'div',
            { class: 'st-row' },
            btn('Save', () => (dlg.close(), saveText(fileName('report', 'html'), reportHtml(d), 'text/html', 'the report'))),
            btn('Close', () => dlg.close(), 'st-go'),
          ),
        ),
        page,
      );
      dlg.addEventListener('close', () => dlg.remove());
      box.append(dlg);
      if (dlg.showModal) dlg.showModal();
      else dlg.setAttribute('open', '');
    }
    box.append(
      h(
        'div',
        { class: 'st-cols' },
        h('div', { style: 'display:grid;gap:18px' }, top, foot),
        h('div', { style: 'display:grid;gap:18px' }, pics, plots),
      ),
    );
    draw();
    let was = running;
    refresh = () => {
      if (was !== running) draw();
      was = running;
    };
  }
  // a first caption from whatever the app says is on screen
  function viewWords() {
    const v = app.viewState || {},
      f = v.field ? fieldInfo(v.field) : null;
    return f ? f.label + (f.unit ? ' (' + f.unit + ')' : '') + ', ' + caseName() + '.' : caseName() + '.';
  }

  /* =====================================================================
     5. Hooking into the app
     ===================================================================== */
  // results without the stored solutions, so they fit in a case file
  const slim = r => {
    const { state, ...q } = r;
    void state;
    return q;
  };
  const pack = {
    study: {
      save: () => ({
        ...store.sweep,
        state: null,
        base: store.sweep.base && { ...store.sweep.base, state: undefined },
        batch: store.sweep.batch && { rows: store.sweep.batch.rows.map(slim), order: store.sweep.batch.order },
      }),
      load: d => (Object.assign(store.sweep, d), (store.sweep.batch = d.batch ? Batch.from(d.batch) : null)),
    },
    find: {
      save: () => ({
        ...store.find,
        result: store.find.result && { ...store.find.result, tried: undefined },
        base: store.find.base && { ...store.find.base, state: undefined },
        runs: store.find.runs.map(slim),
      }),
      load: d => Object.assign(store.find, d),
    },
    'mesh-check': {
      save: () => ({
        ...store.mesh,
        base: store.mesh.base && { ...store.mesh.base, state: undefined },
        levels: [],
        batch: store.mesh.batch && { rows: store.mesh.batch.rows.map(slim), order: store.mesh.batch.order },
      }),
      load: d => {
        Object.assign(store.mesh, d);
        store.mesh.batch = d.batch ? Batch.from(d.batch) : null;
        store.mesh.levels = store.mesh.batch ? store.mesh.batch.rows : [];
      },
    },
    report: { save: () => clone(store.report), load: d => Object.assign(store.report, d) },
  };
  const entry = (id, group, title, alias, mount, status) => ({
    id,
    panel: { group, title, alias, wide: true },
    start: connect,
    status,
    mount(el, a) {
      connect(a);
      if (!app.geo) root(el).append(h('p', { class: 'st-note' }, 'Build a mesh first, then come back here.'));
      else mount(el);
    },
    unmount() {
      refresh = () => {};
    },
    save: () => pack[id].save(),
    load: d => d && pack[id].load(clone(d)),
  });
  const tally = (st, rows) =>
    rows && rows.length
      ? rows.filter(r => r.status === 'done' || r.status === 'failed').length + ' of ' + rows.length + (running ? ' run' : ' done')
      : '';
  if (typeof document !== 'undefined' || MR.studyForce)
    (MR.pageExt = MR.pageExt || []).push(
      entry(
        'study',
        'solution',
        'Parameter study',
        [
          'parametric study',
          'design points',
          'parameter sweep',
          'parameter set',
          'design of experiments',
          'DOE',
          'what-if',
          'lift curve',
          'drag polar',
          'pressure drop curve',
          'batch runs',
          'response surface',
        ],
        mountSweep,
        () => tally(store.sweep, store.sweep.batch && store.sweep.batch.rows),
      ),
      entry(
        'find',
        'solution',
        'Find a value',
        [
          'optimiser',
          'optimizer',
          'optimisation',
          'optimization',
          'goal seek',
          'target value',
          'best angle',
          'maximise lift',
          'minimise drag',
          'adjoint',
          'design exploration',
          'solve for inlet speed',
        ],
        mountFind,
        () => (store.find.runs.length ? store.find.runs.length + (store.find.runs.length === 1 ? ' run' : ' runs') : ''),
      ),
      entry(
        'mesh-check',
        'solution',
        'Mesh independence',
        [
          'grid independence',
          'mesh independence study',
          'grid convergence index',
          'GCI',
          'Richardson extrapolation',
          'mesh sensitivity',
          'mesh refinement study',
          'discretisation error',
          'mesh convergence',
        ],
        mountMesh,
        () => tally(store.mesh, store.mesh.levels),
      ),
      entry(
        'report',
        'results',
        'Written report',
        ['report generator', 'simulation report', 'write a report', 'documentation', 'export report', 'summary document', 'PDF report'],
        mountReport,
        () => '',
      ),
    );

  MR.study = {
    fmt,
    int,
    pct,
    duration,
    csv,
    parseList,
    values,
    plan,
    Batch,
    Stopped,
    best1,
    bestN,
    gci,
    gciWords,
    meshRole,
    refineParams,
    growthRate,
    clean,
    svgChart,
    esc,
    store,
    running: null,
    _: {
      connect,
      inputs,
      solve,
      measure,
      measureAll,
      guessOutputs,
      outputLabel,
      outputUnit,
      buildReport,
      reportHtml,
      reportMd,
      sweepCsv,
      meshCsv,
      findCsv,
      meshVerdict,
      findWords,
      caseAt,
      snap,
      put,
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
