/* Cribwork fatigue: how many load cycles a point survives, from its stress and the material's fatigue data.

   The stress at a node comes from one solved load case and is scaled by the loading, so every quantity here is a function of one
   signed number s, the stress at full load:
     loading 'rev' 1..-1 | 'zero' 1..0 | 'ratio' 1..R | 'hist' a list of scale factors, repeated | 'sets' the solved times themselves
   Stress life (method 'sn'): cycles are counted (rainflow), each amplitude is corrected for its mean and divided by the strength
   factor kf, the S-N curve gives its life, and damage adds up (Miner). Life is in cycles, or in repeats of the history.
   Strain life ('en'): the elastic stress becomes real stress and strain by Neuber's rule on the cyclic curve, loops follow the
   doubled curve with material memory, and Coffin-Manson gives the life, with Morrow's or the SWT mean stress correction.
   Below the last point of the S-N curve life has no limit. It is returned as plan.infinite (1e9, or the curve's end if later) with damage 0.

   plan(mats, opt) -> {infinite, notes, field(tensors, n, matOf) -> Float32Array, life(s, mat), limit(mat, sign), scalar(tensors, n)}
     opt = the fatigue result object of the document: {show, method, loading, R, hist, mean, comp, kf, scale, design}
   point(s6, mat, opt) -> {life, damage, safety, alt, biax, s}
   report(doc, geom, mesh, result, res) -> the worst node with its numbers, its counted cycles and the sensitivity curves
   rainflow(list, {repeat}) -> [{range, mean, n}] ; snLife ; snStrength ; correct ; neuber ; loops ; strainLife */
(function () {
  'use strict';
  const TR = globalThis.TR, FT = (TR.fatigue = TR.fatigue || {});
  const CAP = 15; // safety factors above this are shown as this

  /* ================= S-N curve ================= */
  const curves = new WeakMap();
  function curve(mat) {
    const key = mat.sn; if (!key || !key.length) return null; const had = curves.get(mat); if (had && had.key === key && had.mode === mat.snLog) return had;
    const p = key.map((r) => [+r[0], +r[1]]).filter((r) => r[0] > 0 && r[1] > 0).sort((a, b) => a[0] - b[0]); if (!p.length) return null;
    const c = { key, mode: mat.snLog || 'loglog', N: p.map((r) => r[0]), S: p.map((r) => r[1]) };
    /* strength never rises with cycles: measured scatter is flattened so that every stress has one life */
    for (let i = c.S.length - 2; i >= 0; i--) c.S[i] = Math.max(c.S[i], c.S[i + 1]);
    const lx = c.mode !== 'linear', ly = c.mode === 'loglog'; c.x = c.N.map((v) => (lx ? Math.log(v) : v)); c.y = c.S.map((v) => (ly ? Math.log(v) : v)); c.lx = lx; c.ly = ly; c.last = p.length - 1;
    curves.set(mat, c); return c;
  }
  /* life at an alternating stress; Infinity below the last point; above the first point the first segment is carried on, to no less than one cycle */
  function snN(c, s) {
    const m = c.last; if (!(s >= c.S[m])) return s !== s ? NaN : Infinity; if (m === 0) return c.N[0];
    let i = 0; while (i < m - 1 && s < c.S[i + 1]) i++;
    const y = c.ly ? Math.log(s) : s, d = c.y[i + 1] - c.y[i], x = d ? c.x[i] + ((y - c.y[i]) * (c.x[i + 1] - c.x[i])) / d : c.x[i + 1]; return Math.max(1, c.lx ? Math.exp(x) : x);
  }
  FT.snLife = (mat, s) => { const c = curve(mat); if (!c) TR.fail('“' + mat.name + '” has no S-N curve.', 'Enter one under Fatigue in the material.'); return snN(c, s); };
  FT.snStrength = (mat, N) => { const c = curve(mat), m = c.last; if (N >= c.N[m]) return c.S[m]; const x = c.lx ? Math.log(N) : N; let i = 0; while (i < m - 1 && N > c.N[i + 1]) i++; const y = c.y[i] + ((x - c.x[i]) * (c.y[i + 1] - c.y[i])) / (c.x[i + 1] - c.x[i]); return c.ly ? Math.exp(y) : y; };

  /* fully reversed amplitude that does the same damage as amplitude a about mean m. Compression gives no credit */
  function correct(how, a, m, Sy, Su, sf) {
    if (how === 'swt') { const t = a + m; return t > 0 ? Math.sqrt(t * a) : 0; }
    if (!(m > 0) || how === 'none' || !how) return a;
    const q = how === 'goodman' ? 1 - m / Su : how === 'soderberg' ? 1 - m / Sy : how === 'gerber' ? 1 - (m / Su) * (m / Su) : how === 'morrow' ? 1 - m / sf : 1;
    return q > 0 ? a / q : Infinity; // the mean alone breaks it
  }
  FT.correct = (how, a, m, mat) => correct(how, a, m, mat.Sy, mat.Su, mat.en && mat.en[0] ? +mat.en[0][0] : 0);

  /* ================= cycle counting ================= */
  /* only the turning points; a repeated history is turned to start and end at its largest absolute value, so every cycle closes */
  function turns(list, repeat) {
    let a = list.map(Number).filter((v) => v === v);
    if (repeat && a.length > 1) { if (a[0] === a[a.length - 1]) a = a.slice(0, -1); let k = 0; a.forEach((v, i) => { if (Math.abs(v) > Math.abs(a[k])) k = i; }); a = a.slice(k).concat(a.slice(0, k)); a.push(a[0]); }
    const o = []; for (const v of a) { const n = o.length; if (n && v === o[n - 1]) continue; if (n > 1 && (o[n - 1] - o[n - 2]) * (v - o[n - 1]) > 0) o[n - 1] = v; else o.push(v); } return o;
  }
  /* rainflow counting (ASTM E1049, three-point method). Without repeat the leftovers count as half cycles */
  FT.rainflow = function (list, o) {
    const t = turns(list, o && o.repeat), out = [], st = [], put = (a, b, n) => out.push({ range: Math.abs(a - b), mean: (a + b) / 2, n });
    for (const v of t) {
      st.push(v);
      while (st.length >= 3) {
        const n = st.length, X = Math.abs(st[n - 1] - st[n - 2]), Y = Math.abs(st[n - 2] - st[n - 3]); if (X < Y) break;
        if (n === 3 && !(o && o.repeat)) { put(st[0], st[1], 0.5); st.shift(); } else { put(st[n - 3], st[n - 2], 1); st.splice(n - 3, 2); }
      }
    }
    if (!(o && o.repeat)) for (let i = 1; i < st.length; i++) put(st[i - 1], st[i], 0.5);
    return out;
  };

  /* ================= strain life ================= */
  const enOf = (mat) => { const r = mat.en && mat.en[0]; if (!r || !(+r[0] > 0) || !(+r[1] < 0)) return null; const E = typeof mat.E === 'number' ? mat.E : TR.mat && TR.mat.at ? TR.mat.at(mat, mat.Tref || 295.15).E : +mat.E.tab[0][1]; return { E, sf: +r[0], b: +r[1], ef: +r[2] || 0, c: +r[3] || -0.6, K: +r[4] || 0, n: +r[5] || 0.2 }; };
  const strain = (p, s) => s / p.E + (p.K ? Math.pow(s / p.K, 1 / p.n) : 0); // cyclic Ramberg-Osgood curve
  /* real stress amplitude for an elastic one: s * strain(s) = S^2 / E. The left side is convex, so Newton from S comes down on the root without overshooting */
  function neuber(p, S) {
    if (!(S > 0) || !p.K) return S > 0 ? S : 0; const w = (S * S) / p.E, k = 1 / p.n; let s = S;
    for (let i = 0; i < 60; i++) { const q = Math.pow(s / p.K, k), f = (s * s) / p.E + s * q - w, d = f / ((2 * s) / p.E + (1 + k) * q); s -= d; if (Math.abs(d) < 1e-13 * s) break; } return s;
  }
  FT.neuber = (mat, S) => { const p = enOf(mat), s = neuber(p, S); return { stress: s, strain: strain(p, s) }; };
  /* closed stress-strain loops for elastic stresses at successive turning points (starting and ending at the largest): [{ea, smax, sm, sa, range}] */
  function loops(p, e) {
    const out = [], st = [{ e: e[0], s: Math.sign(e[0]) * neuber(p, Math.abs(e[0])) }], top = st[0].s;
    for (let i = 1; i < e.length; i++) {
      const X = e[i];
      while (st.length >= 2) { // back past the start of a loop: the loop is closed and the material goes on as if it never happened
        const a = st[st.length - 2], b = st[st.length - 1], R = Math.abs(b.e - a.e); if (Math.abs(X - b.e) < R * (1 - 1e-12)) break;
        const sa = neuber(p, R / 2); out.push({ ea: strain(p, sa), sa, smax: Math.max(a.s, b.s), sm: (a.s + b.s) / 2, range: R }); st.length -= 2;
      }
      if (!st.length) { st.push({ e: X, s: top }); continue; }
      const l = st[st.length - 1], d = X - l.e; st.push({ e: X, s: l.s + Math.sign(d) * 2 * neuber(p, Math.abs(d) / 2) });
    }
    return out;
  }
  FT.loops = (mat, e) => loops(enOf(mat), turns(e, true));
  /* cycles to failure for one loop: elastic and plastic strain terms against 2N reversals */
  function enN(p, how, ea, sm, smax, cap) {
    if (!(ea > 0)) return Infinity; let f;
    if (how === 'swt') { if (smax <= 0) return Infinity; const w = smax * ea, A = (p.sf * p.sf) / p.E, B = p.sf * p.ef; f = (x) => A * Math.exp(2 * p.b * x) + B * Math.exp((p.b + p.c) * x) - w; }
    else { const s = how === 'morrow' ? p.sf - sm : p.sf; if (s <= 0) return 1; f = (x) => (s / p.E) * Math.exp(p.b * x) + p.ef * Math.exp(p.c * x) - ea; }
    let lo = Math.log(2), hi = Math.log(2 * cap); if (f(hi) >= 0) return Infinity; if (f(lo) <= 0) return 1;
    for (let i = 0; i < 60 && hi - lo > 1e-12; i++) { const m = (lo + hi) / 2; if (f(m) > 0) lo = m; else hi = m; } return Math.exp((lo + hi) / 2) / 2;
  }
  FT.strainLife = (mat, ea, o) => enN(enOf(mat), (o && o.mean) || 'none', ea, (o && o.sm) || 0, (o && o.smax) || 0, (o && o.cap) || 1e12);

  /* ================= a plan: one loading, ready for every node ================= */
  FT.plan = function (mats, opt) {
    const o = Object.assign({ show: 'life', method: 'sn', loading: 'rev', R: -1, mean: 'none', comp: 'svm', kf: 1, scale: 1, design: 1e9 }, opt), notes = [], en = o.method === 'en', kf = Math.max(0.01, +o.kf || 1), scale = o.scale == null ? 1 : +o.scale, design = +o.design > 0 ? +o.design : 1e9;
    const say = (t) => { if (!notes.includes(t)) notes.push(t); }, list = [...new Set(mats)];
    let how = o.mean || 'none';
    if (en && !['none', 'swt', 'morrow'].includes(how)) { say('Goodman, Soderberg and Gerber are stress-life corrections. Strain life ran without one: pick SWT or Morrow to include mean stress.'); how = 'none'; }
    const seq = o.loading === 'rev' ? [1, -1] : o.loading === 'zero' ? [1, 0] : o.loading === 'ratio' ? [1, +o.R || 0] : o.loading === 'sets' ? null : (o.hist || []).map((r) => +(Array.isArray(r) ? r[0] : r));
    if (seq && turns(seq, true).length < 2) TR.fail('This loading never changes, so nothing can fatigue.', o.loading === 'hist' ? 'Enter at least two different scale factors.' : 'Use a load ratio other than 1.');
    const path = seq && turns(seq, true), cycles = seq && FT.rainflow(seq, { repeat: true });

    /* what each material is missing for this calculation */
    const data = new Map(); let cap = 1e9; const miss = [];
    for (const m of list) {
      const d = { mat: m, c: curve(m), p: enOf(m), Sy: +m.Sy || 0, Su: +m.Su || 0, sf: 0 }; d.sf = d.p ? d.p.sf : 0;
      const lack = en ? (d.p ? '' : 'strain-life constants') : !d.c ? 'an S-N curve' : how === 'soderberg' && !d.Sy ? 'a yield strength for Soderberg' : (how === 'goodman' || how === 'gerber') && !d.Su ? 'an ultimate strength for the mean stress correction' : how === 'morrow' && !d.sf ? 'a strength coefficient for Morrow' : '';
      if (lack && o.show !== 'biax') { miss.push('“' + m.name + '” needs ' + lack); d.no = true; } if (!en && d.c) cap = Math.max(cap, d.c.N[d.c.last]); data.set(m, d);
    }
    if (list.length && miss.length === list.length) TR.fail(miss.join('. ') + '.', 'Add it under Fatigue or Strength in the material.'); for (const t of miss) say(t + ' and is left blank.');

    /* life at stress s (signed, at full load), and the largest equivalent alternating stress on the way */
    let alt = 0;
    function count(d, cyc, s) { // Miner over counted cycles
      let D = 0; alt = 0; for (const q of cyc) { const a = correct(how, (Math.abs(s) * q.range) / 2 / kf, (s * q.mean), d.Sy, d.Su, d.sf); if (a > alt) alt = a; const N = snN(d.c, a); if (N !== Infinity) D += q.n / N; } return D;
    }
    function strainDamage(d, e) { let D = 0; alt = 0; for (const q of loops(d.p, e)) { const a = d.p.E * q.ea; if (a > alt) alt = a; const N = enN(d.p, how, q.ea, q.sm, q.smax, cap); if (N !== Infinity) D += 1 / N; } return D; }
    const damageOf = (d, s) => (d.no || s !== s ? NaN : s === 0 ? ((alt = 0), 0) : en ? strainDamage(d, path.map((q) => (q * s) / kf)) : count(d, cycles, s));
    const lifeOf = (D) => (D !== D ? NaN : D > 0 ? Math.max(D > 1 ? 0 : 1, Math.min(cap, 1 / D)) : cap);
    /* the stress at which life has just come down to the design life, for each sign */
    const limits = new Map();
    function limit(d, sign) {
      sign = sign < 0 ? -1 : 1; const k = sign < 0 ? 'neg' : 'pos'; let l = limits.get(d); if (!l) limits.set(d, (l = {})); if (l[k] !== undefined) return l[k];
      const ok = (s) => { const D = damageOf(d, sign * s); return !(D > 0) || 1 / D >= Math.min(design, cap) * (1 - 1e-12); };
      let a = Math.log(1), b = Math.log(1e13); if (ok(Math.exp(b))) return (l[k] = Infinity); if (!ok(1)) return (l[k] = 1);
      for (let i = 0; i < 70 && b - a > 1e-13; i++) { const m = (a + b) / 2; if (ok(Math.exp(m))) a = m; else b = m; } return (l[k] = Math.exp((a + b) / 2));
    }
    /* strain life costs several root searches per point, so a big field reads a fine table of log life against log stress */
    const tables = new Map();
    function tabled(d, s, show) {
      const k = s < 0 ? 'neg' : 'pos'; let t = tables.get(d); if (!t) tables.set(d, (t = {}));
      if (!t[k]) { const g = s < 0 ? -1 : 1, n = 1500, a = Math.log(1e5), b = Math.log(1e12), y = new Float64Array(n), z = new Float64Array(n); for (let i = 0; i < n; i++) { const D = damageOf(d, g * Math.exp(a + ((b - a) * i) / (n - 1))); y[i] = D > 0 ? Math.log(D) : -Infinity; z[i] = Math.log(alt); } t[k] = { a, h: (b - a) / (n - 1), n, y, z }; }
      const q = t[k], x = (Math.log(Math.abs(s)) - q.a) / q.h, i = Math.floor(x); if (i < 0 || i >= q.n - 1 || q.y[i] === -Infinity || q.y[i + 1] === -Infinity) { const D = damageOf(d, s); return show === 'alt' ? alt : D; }
      const f = x - i, w = show === 'alt' ? q.z : q.y; return Math.exp(w[i] + f * (w[i + 1] - w[i]));
    }

    /* the signed number that stands for a tensor */
    function scalar(t, n) {
      const P = TR.post, big = P.scalars(t, n, 'abs'); if (o.comp !== '1' && o.comp !== 1) { const v = P.scalars(t, n, 'vm'); for (let i = 0; i < n; i++) v[i] *= o.comp === 'vm' || big[i] >= 0 ? scale : -scale; return v; } for (let i = 0; i < n; i++) big[i] *= scale; return big;
    }
    function result(d, D, s) {
      if (o.show === 'damage') return D > 0 ? design * D : D; if (o.show === 'alt') return alt; if (o.show === 'safety') { if (d.no || s !== s) return NaN; const l = limit(d, s); return Math.abs(s) * CAP > l ? l / Math.abs(s) : CAP; } return lifeOf(D);
    }
    function field(t, n, matOf) {
      const out = new Float32Array(n); if (o.show === 'biax') return biaxial(t, n, out);
      const s = scalar(t, n), table = en && n > 1500, get = (m) => { if (!m) return null; let d = data.get(m); if (!d) data.set(m, (d = { mat: m, c: curve(m), p: enOf(m), Sy: +m.Sy || 0, Su: +m.Su || 0, sf: 0 })); return d; };
      let m0 = null, d = null;
      for (let i = 0; i < n; i++) {
        const m = matOf(i); if (m !== m0) { m0 = m; d = get(m); } if (!d || d.no || s[i] !== s[i]) { out[i] = NaN; continue; }
        if (o.show === 'safety') { out[i] = result(d, 0, s[i]); continue; }
        if (table && s[i]) { const v = tabled(d, s[i], o.show); out[i] = o.show === 'alt' ? v : result(d, v, s[i]); } else { const D = damageOf(d, s[i]); out[i] = result(d, D, s[i]); }
      }
      return out;
    }
    /* every solved time is a point of the history: list of tensors, one array per time */
    function fieldSets(ts, n, matOf) {
      const S = ts.map((t) => scalar(t, n)), out = new Float32Array(n), h = new Array(S.length);
      for (let i = 0; i < n; i++) {
        const d = data.get(matOf(i)); if (!d || d.no) { out[i] = NaN; continue; } let big = 0; for (let k = 0; k < h.length; k++) { h[k] = S[k][i]; big = Math.max(big, Math.abs(h[k])); }
        const run = (f) => { const q = f === 1 ? h : h.map((v) => v * f); if (en) { const p = turns(q, true); return p.length < 2 ? ((alt = 0), 0) : strainDamage(d, p.map((v) => v / kf)); } return count(d, FT.rainflow(q, { repeat: true }), 1); };
        if (o.show !== 'safety') { const D = run(1); out[i] = result(d, D, big); continue; }
        const ok = (f) => { const D = run(f); return !(D > 0) || 1 / D >= Math.min(design, cap) * (1 - 1e-12); }; if (ok(CAP)) { out[i] = CAP; continue; } let a = 0, b = CAP; for (let k = 0; k < 40; k++) { const m = (a + b) / 2; if (ok(m)) a = m; else b = m; } out[i] = a;
      }
      return out;
    }
    return { opt: o, infinite: cap, notes, cycles, path, seq, field, fieldSets, scalar, design, damage: (s, m) => damageOf(data.get(m), s), life: (s, m) => lifeOf(damageOf(data.get(m), s)), alt: (s, m) => { damageOf(data.get(m), s); return alt; }, safety: (s, m) => { const l = limit(data.get(m), s); return Math.abs(s) * CAP > l ? l / Math.abs(s) : CAP; }, limit: (m, sign) => limit(data.get(m), sign || 1) };
  };
  /* smaller over larger of the two principal stresses that matter (the one nearest zero is the free-surface one):
     1 equal both ways, 0 one way, -1 pure shear */
  function biaxial(t, n, out) {
    const p1 = TR.post.scalars(t, n, '1'), p2 = TR.post.scalars(t, n, '2'), p3 = TR.post.scalars(t, n, '3');
    for (let i = 0; i < n; i++) { const p = [p1[i], p2[i], p3[i]].sort((a, b) => Math.abs(b) - Math.abs(a)); out[i] = p[0] !== p[0] ? NaN : p[0] === 0 ? 0 : p[1] / p[0]; } return out;
  }
  FT.point = function (s6, mat, opt) {
    const r = {}, one = (show) => FT.plan([mat], Object.assign({}, opt, { show })).field(Float64Array.from(s6), 1, () => mat)[0]; for (const k of ['life', 'damage', 'safety', 'alt', 'biax']) r[k] = one(k); r.s = FT.plan([mat], opt).scalar(Float64Array.from(s6), 1)[0]; return r;
  };
  /* everything about the worst node: {at, part, s, life, damage, safety, alt, infinite, cycles:[{range, mean, n, damage}],
     sensitivity:{scale, life, damage, safety}, sn:{points, used:[alt, life]}, notes} . o: {from:0.5, to:1.5, n:25} */
  FT.report = function (doc, geom, mesh, result, res, o) {
    o = Object.assign({ from: 0.5, to: 1.5, n: 25 }, o); const f = TR.post.field(doc, geom, mesh, result, 'fat.safety', { res }), at = f.minAt; if (!at) TR.fail('No part here has fatigue data.', 'Enter an S-N curve or strain-life constants for the material.');
    const part = doc.parts.find((p) => p.id === at.part), mat = doc.materials.find((m) => m.id === part.mat) || doc.materials[0], t = Float64Array.from(TR.post.stressAt(doc, geom, mesh, result, at.node, { set: res && res.set, side: at.side })), plan = FT.plan([mat], res), s = plan.scalar(t, 1)[0];
    const sens = { scale: [], life: [], damage: [], safety: [] }; for (let i = 0; i < o.n; i++) { const k = o.from + ((o.to - o.from) * i) / (o.n - 1), q = s * k; sens.scale.push(k); sens.life.push(plan.life(q, mat)); sens.damage.push(plan.damage(q, mat) * plan.design); sens.safety.push(plan.safety(q, mat)); }
    const en = plan.opt.method === 'en', cyc = plan.cycles.map((c) => ({ range: c.range * Math.abs(s), mean: c.mean * s, n: c.n })); if (!en) cyc.forEach((c, i) => { const N = snN(curve(mat), correct(plan.opt.mean, c.range / 2 / (+plan.opt.kf || 1), c.mean, +mat.Sy, +mat.Su, mat.en && mat.en[0] ? +mat.en[0][0] : 0)); c.damage = N === Infinity ? 0 : c.n / N; });
    return { at, part: part.id, partName: part.name, material: mat.name, s, life: plan.life(s, mat), damage: plan.damage(s, mat) * plan.design, safety: plan.safety(s, mat), alt: plan.alt(s, mat), infinite: plan.infinite, design: plan.design, cycles: cyc, sensitivity: sens, sn: en ? null : { points: curve(mat).N.map((N, i) => [N, curve(mat).S[i]]) }, notes: [...new Set([...f.notes, ...plan.notes])] };
  };
})();
