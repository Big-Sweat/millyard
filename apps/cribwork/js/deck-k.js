/* Reading keyword decks (.k .key .dyn): meshes, materials, starting speeds, walls and contact for an impact run.

   TR.deckK.read(text, {name, units, include(name)}) -> { doc, assets, issues:[{line, text, why, level:'skipped'|'changed'|'note'}], summary, warnings:[text] }
        units: 'tonne-mm-s' | 'kg-mm-ms' | 'g-mm-ms' | 'si' | 'g-cm-us' | 'in'. Left out, they are worked out from the densities and stiffnesses.
   Every keyword that has no place here is listed in issues. Written from the publicly documented card layouts. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, V = TR.v3, D = (TR.deckK = {});
  /* metres, seconds and kilograms in one unit of the deck */
  const UNITS = {
    'tonne-mm-s': ['tonnes, mm and seconds (N, MPa)', 1e-3, 1, 1e3], 'kg-mm-ms': ['kg, mm and milliseconds (kN, GPa)', 1e-3, 1e-3, 1], 'g-mm-ms': ['g, mm and milliseconds (N, MPa)', 1e-3, 1e-3, 1e-3],
    si: ['metres, kg and seconds', 1, 1, 1], 'g-cm-us': ['g, cm and microseconds (Mbar)', 1e-2, 1e-6, 1e-3], in: ['inches, pounds-force and seconds (psi)', 0.0254, 1, 175.126835]
  };
  const QUIET = /^(KEYWORD|END|TITLE|COMMENT|DATABASE|CONTROL_(ENERGY|OUTPUT|ACCURACY|SHELL|SOLID|CONTACT|BULK|CPU|HOURGLASS|PARALLEL|DYNAMIC)|HOURGLASS|PARAMETER_DUPLICATION)/;

  /* cut a card into fields: commas when there are any, else the fixed widths, else blanks when the widths plainly don't fit */
  function cut(line, widths) {
    if (line.includes(',')) return line.split(',').map((q) => q.trim());
    const out = []; let at = 0; for (const w of widths) { if (at >= line.length) break; out.push(line.slice(at, at + w).trim()); at += w; }
    if (out.some((q) => /\S\s+\S/.test(q) || (q && !/^[-+.\dA-Za-z_&*#]/.test(q)))) return line.trim().split(/\s+/);
    return out;
  }
  const W10 = Array(8).fill(10), I8 = Array(10).fill(8), NODE = [8, 16, 16, 16, 8, 8], CURVE = [20, 20];
  const num = (s) => { if (s == null || s === '') return 0; const v = +s; if (!Number.isNaN(v)) return v; const q = +String(s).replace(/([\d.])([-+]\d+)$/, '$1e$2').replace(/d/i, 'e'); return Number.isNaN(q) ? 0 : q; };

  D.read = async function (text, o) {
    o = o || {};
    const issues = [], warnings = [], say = (level, why, line, t) => issues.push({ line: line || 0, text: t || '', why, level });
    const nodes = new Map(), elems = [], parts = new Map(), secs = new Map(), mats = new Map(), curves = new Map(), nsets = new Map(), psets = new Map(), vel = [], spc = [], motion = [], walls = [], contacts = [], body = [], ctl = { tEnd: 0, tssfac: 0, dt2ms: 0 }, skipped = new Map(), par = {};
    let title = '';

    /* ---------- blocks of cards ---------- */
    async function eat(src, depth) {
      const lines = src.split(/\r?\n/); let key = null, cards = [], at = 0;
      const flush = async () => { if (key) await take(key, cards, at, depth); };
      for (let i = 0; i < lines.length; i++) { const l = lines[i]; if (l[0] === '$') continue; if (l[0] === '*') { await flush(); key = l.slice(1).trim().toUpperCase(); cards = []; at = i + 1; if (/^END\b/.test(key)) return void (key = null); } else if (key) cards.push(l.includes('&') ? l.replace(/&(\w+)/g, (m, q) => (q.toLowerCase() in par ? par[q.toLowerCase()] : m)) : l); }
      await flush();
    }
    async function take(key, c, line, depth) {
      const f = (i, w) => cut(c[i] || '', w || W10), n = (i, w) => f(i, w).map(num), full = key; key = key.split(/[\s+%-]/)[0];
      if (/LONG=Y/.test(full)) say('changed', 'Long-format cards are read by their spacing.', line, '*' + full);
      const titled = /_TITLE$/.test(key); if (titled) { key = key.replace(/_TITLE$/, ''); }
      const t0 = titled ? 1 : 0;
      if (key === 'TITLE') { title = (c[0] || '').trim(); return; }
      if (key === 'PARAMETER' || key === 'PARAMETER_LOCAL') { for (let i = 0; i < c.length; i++) { const q = f(i); for (let j = 0; j + 1 < q.length; j += 2) if (q[j]) par[q[j].replace(/^[RI]\s*/i, '').trim().toLowerCase()] = q[j + 1]; } return; }
      if (key === 'NODE') { for (let i = 0; i < c.length; i++) { if (!c[i].trim()) continue; const q = n(i, NODE); nodes.set(q[0], [q[1] || 0, q[2] || 0, q[3] || 0]); } return; }
      if (/^ELEMENT_(SOLID|SHELL|BEAM)/.test(key)) {
        const kind = key.split('_')[1], thick = /THICKNESS|BETA|OFFSET/.test(key), more = kind === 'BEAM' ? 0 : thick ? (/OFFSET/.test(key) && /THICKNESS/.test(key) ? 2 : 1) : 0;
        if (thick && kind !== 'BEAM') say('changed', 'Thickness set element by element isn’t read; each part keeps its section’s.', line, '*' + full);
        for (let i = 0; i < c.length; i++) {
          if (!c[i].trim()) continue; let q = n(i, I8), g = q.slice(2);
          if (kind === 'SOLID' && g.filter(Boolean).length === 0) { g = n(++i, I8); if (g.length > 8 && /TET4TOTET10|H20|T15/.test(key)) i++; }
          elems.push({ kind, id: q[0], pid: q[1], n: g, line }); i += more;
        } return;
      }
      if (key === 'PART' || /^PART_(INERTIA|CONTACT|PRINT|REPOSITION)/.test(key)) {
        if (key !== 'PART') say('changed', 'Only the part’s name, section and material are read from this card.', line, '*' + full);
        const step = key === 'PART' ? 2 : 1e9; for (let i = 0; i + 1 < c.length; i += step) { if (!c[i].trim() && !(c[i + 1] || '').trim()) continue; const q = n(i + 1); parts.set(q[0], { pid: q[0], name: c[i].trim() || 'Part ' + q[0], sec: q[1], mat: q[2] }); } return;
      }
      if (/^SECTION_(SOLID|SHELL|BEAM)$/.test(key)) { const kind = key.slice(8), step = (kind === 'SOLID' ? 1 : 2) + t0; for (let i = 0; i < c.length; i += step) { const a = n(i + t0), b = kind === 'SOLID' ? [] : n(i + t0 + 1); if (a[0]) secs.set(a[0], { kind, form: a[1], nip: a[3], cst: a[4], b }); } return; }
      if (/^MAT_/.test(key)) { const q = c.slice(t0); mats.set(num(cut(q[0] || '', W10)[0]), { key: key.replace(/^MAT_/, ''), title: titled ? c[0].trim() : '', c: q.map((l) => cut(l, W10).map(num)), line }); return; }
      if (key === 'DEFINE_CURVE') { const h = n(t0), a = h[2] || 1, b = h[3] || 1, rows = []; for (let i = t0 + 1; i < c.length; i++) if (c[i].trim()) { const q = n(i, CURVE); rows.push([a * (q[0] + (h[4] || 0)), b * ((q[1] || 0) + (h[5] || 0))]); } curves.set(h[0], rows); return; }
      if (/^SET_(NODE|PART)(_LIST|_COLUMN)?$/.test(key)) { const into = /NODE/.test(key) ? nsets : psets, id = n(t0)[0], l = []; for (let i = t0 + 1; i < c.length; i++) l.push(...(/COLUMN/.test(key) ? n(i).slice(0, 1) : n(i)).filter(Boolean)); into.set(id, l); return; }
      if (/^SET_NODE(_LIST)?_GENERATE$/.test(key)) { const l = []; for (let i = t0 + 1; i < c.length; i++) { const q = n(i); for (let j = 0; j + 1 < q.length; j += 2) if (q[j]) for (let k = q[j]; k <= q[j + 1]; k++) l.push(k); } nsets.set(n(t0)[0], l); return; }
      if (/^INITIAL_VELOCITY/.test(key)) {
        if (/GENERATION/.test(key)) { for (let i = 0; i + 1 < c.length; i += 2) { const a = n(i), b = n(i + 1); vel.push({ by: { 1: 'pset', 2: 'pid', 3: 'nset' }[a[1]] || 'all', id: a[0], v: [a[3], a[4], a[5]], w: a[2], axis: [b[3], b[4], b[5]], line }); } return; }
        if (/_NODE$/.test(key)) { for (let i = 0; i < c.length; i++) { const q = n(i); if (q[0]) vel.push({ by: 'node', id: q[0], v: q.slice(1, 4), line }); } return; }
        if (/^INITIAL_VELOCITY$/.test(key)) { vel.push({ by: n(0)[0] ? 'nset' : 'all', id: n(0)[0], v: n(1).slice(0, 3), line }); return; }
        if (/RIGID_BODY/.test(key)) { for (let i = 0; i < c.length; i++) { const q = n(i); if (q[0]) vel.push({ by: 'pid', id: q[0], v: q.slice(1, 4), line }); } return; }
      }
      if (/^BOUNDARY_SPC_(SET|NODE)(_ID)?$/.test(key)) { const step = /_ID$/.test(key) ? 2 : 1; for (let i = step - 1; i < c.length; i += step) { const q = n(i); if (q[0]) spc.push({ set: /SET/.test(key), id: q[0], dof: q.slice(2, 8), line }); } return; }
      if (/^BOUNDARY_PRESCRIBED_MOTION_(SET|NODE|RIGID)(_ID)?$/.test(key)) { const step = /_ID$/.test(key) ? 2 : 1; for (let i = step - 1; i < c.length; i += step) { const q = n(i); if (q[0]) motion.push({ by: key.split('_')[3].toLowerCase(), id: q[0], dof: q[1], vad: q[2], curve: q[3], sf: q[4] || 1, line }); } return; }
      if (/^RIGIDWALL_PLANAR/.test(key)) { let i = /_ID$/.test(key) ? 1 : 0; const a = n(i + 1), w = { p: a.slice(0, 3), h: a.slice(3, 6), mu: a[6] || 0, line }; i += 2; if (/ORTHO/.test(key)) i += 2; if (/FINITE/.test(key)) { const b = n(i++); w.size = Math.max(b[3] || 0, b[4] || 0); } if (/MOVING/.test(key)) { const b = n(i); w.mass = b[0]; w.v = b[1]; } walls.push(w); return; }
      if (/^CONTACT_/.test(key)) { const i = /_ID$/.test(key) || titled ? 1 : 0; contacts.push({ key, a: n(i), mu: n(i + 1)[0], line, full }); return; }
      if (key === 'CONTROL_TERMINATION') { ctl.tEnd = n(0)[0]; return; }
      if (key === 'CONTROL_TIMESTEP') { const q = n(0); ctl.tssfac = q[1]; ctl.dt2ms = q[4]; return; }
      if (/^LOAD_BODY_[XYZ]$/.test(key)) { const q = n(0); body.push({ i: 'XYZ'.indexOf(key.slice(-1)), curve: q[0], sf: q[1] || 1, line }); return; }
      if (/^INCLUDE/.test(key)) { const name = (c[0] || '').trim(); if (o.include && depth < 8) try { const t = await o.include(name); if (t) return void (await eat(t, depth + 1)); } catch (e) { /* listed below */ } warnings.push('The deck pulls in “' + name + '”, which isn’t part of this file. Paste its cards in, or open it as well.'); say('skipped', 'The file it names isn’t here.', line, '*' + full + ' ' + name); return; }
      if (QUIET.test(key)) return;
      const s = skipped.get(key) || { n: 0, line }; s.n++; skipped.set(key, s);
    }
    await eat(String(text), 0);
    if (!nodes.size || !elems.length) TR.fail('This deck has no ' + (nodes.size ? 'elements' : 'nodes') + ' in it.', 'If they are in another file, open that one.');
    skipped.forEach((s, k) => say('skipped', s.n > 1 ? `Not used here (${s.n} times).` : 'Not used here.', s.line, '*' + k));

    /* ---------- units ---------- */
    let unit = UNITS[o.units] ? o.units : null; const guessed = !unit;
    if (!unit) { let best = 1e9; for (const u in UNITS) { const [, l, t, m] = UNITS[u]; let s = 0, k = 0; for (const q of mats.values()) { const [, ro, e] = q.c[0] || []; if (!(ro > 0) || !(e > 0) || /MOONEY|BLATZ|^0?27|^0?07|^0?15$|JOHNSON/.test(q.key)) continue; k++; const E = Math.log10((e * m) / (l * t * t)), R = Math.log10((ro * m) / l ** 3); s += Math.max(0, Math.abs(R - 3.6) - 0.4) * 2 + Math.max(0, E - 11.7) * 2 + Math.max(0, 10 - E) * 0.3 + Math.abs(E - 11) * 0.02; } if (k && s / k < best - 1e-9) { best = s / k; unit = u; } } unit = unit || 'tonne-mm-s'; }
    const [uText, uL, uT, uM] = UNITS[unit], uV = uL / uT, uP = uM / (uL * uT * uT), uR = uM / uL ** 3, uA = uL / uT ** 2;
    warnings.push(`${guessed ? 'The deck doesn’t state its units. It was read' : 'Read'} as ${uText}.`);

    /* ---------- materials ---------- */
    const doc = S.newDoc(title || String(o.name || 'Impact deck').replace(/\.[^.]*$/, '')), rigid = new Set(), hold = new Map(); doc.materials = [];
    const curve = (id, sx, sy) => (curves.get(id) || []).map(([x, y]) => [x * sx, y * sy]);
    const COLORS = ['#8d979c', '#c07a52', '#7fa7c4', '#c7a75a', '#8fae8b', '#a78fb0', '#b98a80', '#6c7f91'];
    mats.forEach((q, id) => {
      const [a, b = [], c3 = [], c4 = []] = q.c, m = Object.assign(S.defaults(S.material), { id: 'm' + id, name: q.title || 'Material ' + id, rho: a[1] * uR, E: a[2] * uP, nu: a[3] || 0, Sy: 0, Su: 0, color: COLORS[doc.materials.length % COLORS.length] }), k = q.key, is = (re) => re.test(k);
      if (is(/^(ELASTIC|0*1)$/)) ;
      else if (is(/^(PLASTIC_KINEMATIC|0*3)$/)) { Object.assign(m, { plastic: 'bilinear', Sy: a[4] * uP, Et: a[5] * uP, hard: a[6] >= 0.5 ? 'iso' : 'kin', failStrain: b[2] > 0 && b[2] < 1e10 ? b[2] : 0 }); if (b[0] > 0) Object.assign(m, { rate: 'cs', csC: b[0] / uT, csP: b[1] || 1 }); if (a[6] > 0 && a[6] < 1) say('changed', 'Mixed hardening is read as ' + (a[6] >= 0.5 ? 'isotropic' : 'kinematic') + '.', q.line, '*MAT_' + k); }
      else if (is(/^(RIGID|0*20)$/)) { rigid.add(id); if (b[0]) hold.set(id, [b[1] | 0, b[2] | 0]); }
      else if (is(/^(PIECEWISE_LINEAR_PLASTICITY|0*24)$/)) {
        Object.assign(m, { plastic: 'bilinear', Sy: a[4] * uP, Et: a[5] * uP, failStrain: a[6] > 0 && a[6] < 1e10 ? a[6] : 0 }); if (b[0] > 0) Object.assign(m, { rate: 'cs', csC: b[0] / uT, csP: b[1] || 1 });
        const lc = b[2] ? curve(b[2], 1, uP) : c3.map((e, i) => [e, (c4[i] || 0) * uP]).filter((r) => r[1] > 0); if (lc.length > 1) Object.assign(m, { plastic: 'multi', curve: lc, Sy: lc[0][1] }); else if (b[2]) say('changed', `Its curve ${b[2]} isn’t a plain curve, so a straight line from the yield stress is used.`, q.line, '*MAT_' + k);
        if (b[3]) say('skipped', 'The rate curve isn’t read.', q.line, '*MAT_' + k);
      } else if (is(/^(JOHNSON_COOK|0*15)$/)) {
        const G = a[2] * uP, E = a[3] * uP || 0, nu = a[4] || (E && G ? E / (2 * G) - 1 : 0.3), dT = 1; Object.assign(m, { E: E || 2 * G * (1 + nu), nu, plastic: 'bilinear', Sy: b[0] * uP, Et: 0, rate: 'jc', jc: [[b[0] * uP, b[1] * uP, b[2], b[3], b[4], (b[7] || 1) / uT, b[5] > 0 && b[5] < 1e5 ? b[5] * dT : 1800]], cp: c3[0] ? c3[0] * uV * uV : m.cp });
        const dm = [c3[4], c3[5], c3[6], c3[7], c4[0]].map((x) => x || 0); if (dm.some(Boolean)) m.jcD = [dm];
      } else if (is(/^(MOONEY-?_?RIVLIN(_RUBBER)?|0*27)$/)) { Object.assign(m, { nu: a[2], hyper: 'mr2', hc: [[a[3] * uP], [a[4] * uP]] }); const mu = 2 * (a[3] + a[4]) * uP; m.E = 2 * mu * (1 + a[2]); m.d1 = (3 * (1 - 2 * Math.min(a[2], 0.4998))) / (mu * (1 + a[2])); }
      else if (is(/^(BLATZ-?_?KO_RUBBER|0*7)$/)) Object.assign(m, { nu: 0.463, hyper: 'neo', hc: [[a[2] * uP]], E: 2 * a[2] * uP * 1.463, d1: (3 * 0.074) / (a[2] * uP * 1.463) });
      else if (is(/^(CRUSHABLE_FOAM|0*63)$/)) Object.assign(m, { nu: 0, foam: curve(a[4], 1, uP), foamCut: a[5] * uP });
      else { say('changed', 'This material model isn’t known here, so only its density and stiffness are used.', q.line, '*MAT_' + k); warnings.push(`“${m.name}” (*MAT_${k}) is treated as elastic.`); }
      if (!(m.rho > 0)) m.rho = 7850; if (!(m.E > 0)) m.E = 2e11; if (!(m.nu >= 0 && m.nu < 0.5)) m.nu = 0.3;
      doc.materials.push(m);
    });

    /* ---------- one body for each part ---------- */
    const by = new Map(); let lone = 0; for (const e of elems) { if (!by.has(e.pid)) by.set(e.pid, []); by.get(e.pid).push(e); }
    const bodies = [], info = [], uniq = (l) => l.filter((x, i) => x && l.indexOf(x) === i);
    for (const [pid, list] of by) {
      const p = parts.get(pid) || { pid, name: 'Part ' + pid }, sec = secs.get(p.sec) || {}, idx = new Map(), X = [], ids = [], bl = {}, at = (n) => { let i = idx.get(n); if (i === undefined) { const q = nodes.get(n); if (!q) { lone++; return -1; } i = ids.length; idx.set(n, i); ids.push(n); X.push(q[0] * uL, q[1] * uL, q[2] * uL); } return i; }, add = (t, n) => { const c = n.map(at); if (!c.includes(-1)) (bl[t] = bl[t] || []).push(...c); };
      let kind = list[0].kind; if (list.some((e) => e.kind !== kind)) say('skipped', `Part ${pid} mixes kinds of element; only the first kind is kept.`, list[0].line);
      for (const e of list) {
        if (e.kind !== kind) continue; const n = e.n;
        if (kind === 'BEAM') add('beam2', n.slice(0, 2));
        else if (kind === 'SHELL') { const u = uniq(n.slice(0, 4)); if (u.length === 4) add('shl4', u); else if (u.length === 3) add('shl3', u); }
        else if (n.length >= 10 && n[8] && n[9]) add('tet10', n.slice(0, 10));
        else { const u = uniq(n.slice(0, 8)); if (u.length === 8) add('hex8', u); else if (u.length === 6) add('wedge6', n[4] === n[5] ? [n[0], n[1], n[4], n[3], n[2], n[6]] : u); else if (u.length === 5) add('pyr5', u); else if (u.length === 4) add('tet4', u); }
      }
      /* some writers list solids the other way up */
      for (const t of ['hex8', 'tet4', 'wedge6', 'pyr5', 'tet10']) if (bl[t]) { const w = TR.ET[t].npe, g = (i) => [X[3 * i], X[3 * i + 1], X[3 * i + 2]], c = bl[t], far = { hex8: 4, tet4: 3, wedge6: 3, pyr5: 4, tet10: 3 }[t]; for (let i = 0; i < c.length; i += w) { const q = g(c[i]); if (V.dot(V.cross(V.sub(g(c[i + 1]), q), V.sub(g(c[i + (t === 'hex8' || t === 'pyr5' ? 3 : 2)]), q)), V.sub(g(c[i + far]), q)) < 0) { const o_ = c.slice(i, i + w), r = { hex8: [4, 5, 6, 7, 0, 1, 2, 3], tet4: [0, 2, 1, 3], wedge6: [3, 4, 5, 0, 1, 2], pyr5: [0, 3, 2, 1, 4], tet10: [0, 2, 1, 3, 6, 5, 4, 7, 9, 8] }[t]; r.forEach((z, j) => (c[i + j] = o_[z])); } } }
      const blocks = Object.entries(bl).map(([type, conn]) => ({ type, conn })); if (!blocks.length) continue;
      if (kind === 'SOLID' && blocks.length > 1 && blocks.some((b) => b.type === 'tet10')) say('note', `Part ${pid} mixes ten-node tetrahedra with others.`, list[0].line);
      bodies.push({ name: p.name, X, ids, blocks, nodeSets: [], idx }); info.push({ p, sec, kind, pid });
    }
    if (lone) warnings.push(`${lone} element corners point at nodes that aren’t in the deck; those elements were left out.`);
    if (!bodies.length) TR.fail('None of the elements in this deck could be used.', 'Check that the nodes and elements are in the same file.');

    /* ---------- node sets become picked geometry ---------- */
    const wants = [], put = (list, tag) => { const s = new Set(list); let hit = false; bodies.forEach((b) => { const l = [...s].map((n) => b.idx.get(n)).filter((i) => i !== undefined); if (l.length) { hit = true; b.nodeSets.push({ name: tag, nodes: l }); } }); return hit; };
    const setOf = (r) => (r.set || r.by === 'set' || r.by === 'nset' ? nsets.get(r.id) || [] : [r.id]), tag = (r) => { const t = 'k' + wants.length; wants.push(t); return put(setOf(r), t) ? t : null; };
    spc.forEach((r) => (r.tag = tag(r))); motion.forEach((r) => { if (r.by !== 'rigid') r.tag = tag(r); });
    vel.forEach((r) => { if (r.by === 'nset') { const s = new Set(nsets.get(r.id) || []); r.bodies = bodies.map((b, i) => (b.ids.every((n) => s.has(n)) ? i : -1)).filter((i) => i >= 0); r.part = bodies.some((b, i) => !r.bodies.includes(i) && b.ids.some((n) => s.has(n))); } });
    const name = 'deck-' + String(o.name || 'k').replace(/[^\w.-]+/g, '_'), made = TR.femAsset(name, bodies.map(({ idx, ...b }) => b), { shared: true });

    /* ---------- parts ---------- */
    info.forEach((q, i) => {
      const m = q.p.mat, surf = q.kind === 'SHELL', line = q.kind === 'BEAM';
      if (!doc.materials.some((k) => k.id === 'm' + m)) { doc.materials.push(Object.assign(S.defaults(S.material), { id: 'm' + m, name: 'Material ' + (m || q.pid) })); warnings.push(`“${q.p.name}” has no material in the deck. Steel is used.`); }
      const part = S.newPart(surf ? 'surface' : line ? 'line' : 'solid', { type: 'mesh', asset: name, body: i }, { id: 'p' + q.pid, name: q.p.name, mat: 'm' + m, stiffness: rigid.has(m) ? 'rigid' : 'flex' });
      if (surf) { part.thick = (q.sec.b && q.sec.b[0] ? q.sec.b[0] : 1) * uL; part.flat = 'shell'; if (!q.sec.b) warnings.push(`“${q.p.name}” has no shell section, so its thickness is a guess.`); }
      if (line) { const b = q.sec.b || [], res = q.sec.form === 2; if (res && b[0]) { part.sec = 'user'; part.dims = [[b[0] * uL ** 2], [(b[1] || 0) * uL ** 4], [(b[2] || 0) * uL ** 4], [(b[3] || b[1] + b[2]) * uL ** 4]]; } else if (q.sec.cst === 1) { const r = (b[0] || 1) / 2, ri = (b[2] || 0) / 2; part.sec = ri ? 'pipe' : 'circ'; part.dims = ri ? [[r * uL], [(r - ri) * uL]] : [[r * uL]]; } else { part.sec = 'rect'; part.dims = [[(b[0] || 1) * uL], [(b[2] || b[0] || 1) * uL]]; } }
      doc.parts.push(part);
    });
    const pid = (id) => doc.parts.filter((p) => p.id === 'p' + id).map((p) => [p.id, 0]), scopes = (t) => { const g = {}; for (const s of made.sets) if (s.name === t) (g[s.kind] = g[s.kind] || []).push(...s.ids.map((k) => [doc.parts[s.body].id, k])); return Object.entries(g).map(([kind, items]) => ({ kind, items })); };

    /* ---------- the run ---------- */
    const a = S.newAnalysis('explicit', { name: title || 'Impact' }), load = (k, v, line) => a.loads.push(S.newLoad(k, v)); let mu = null;
    if (ctl.tEnd > 0) a.set.tEnd = ctl.tEnd * uT; else warnings.push('The deck gives no end time. It is set to 1 ms.');
    if (ctl.tssfac > 0) a.set.safety = Math.min(0.9, ctl.tssfac); if (ctl.dt2ms < 0) a.set.massScale = -ctl.dt2ms * uT;
    const nip = Math.max(0, ...[...secs.values()].map((s) => (s.kind === 'SHELL' ? s.nip : 0))); if (nip) a.set.nip = Math.min(5, nip);
    if ([...secs.values()].some((s) => s.kind === 'SOLID' && (s.form === 2 || s.form === 3 || s.form === -1 || s.form === -2))) a.set.hexForm = 'full';
    for (const s of spc) {
      if (!s.tag) { say('skipped', 'None of its nodes belong to an element.', s.line, '*BOUNDARY_SPC'); continue; }
      const t = s.dof.slice(0, 3).map(Boolean), r = s.dof.slice(3, 6).some(Boolean), solidOnly = info.every((q) => q.kind === 'SOLID');
      for (const scope of scopes(s.tag)) if (t.every(Boolean)) load(r || solidOnly ? 'fixed' : 'simpleSup', { scope }); else if (t.some(Boolean)) load('disp', { name: 'Held ' + 'XYZ'.split('').filter((_, i) => t[i]).join(', '), scope, ux: t[0] ? 0 : null, uy: t[1] ? 0 : null, uz: t[2] ? 0 : null });
      if (!t.some(Boolean) && r) for (const scope of scopes(s.tag)) load('fixedRot', { scope, rx: !!s.dof[3], ry: !!s.dof[4], rz: !!s.dof[5] });
    }
    hold.forEach(([t, r], m) => { if (t === 0) return; const on = [[], [0], [1], [2], [0, 1], [1, 2], [0, 2], [0, 1, 2]][t] || [], items = doc.parts.filter((p) => p.mat === 'm' + m).map((p) => [p.id, 0]); if (!items.length) return; const scope = { kind: 'body', items }; if (on.length === 3) load('fixed', { scope }); else { load('disp', { name: 'Held', scope, ux: on.includes(0) ? 0 : null, uy: on.includes(1) ? 0 : null, uz: on.includes(2) ? 0 : null }); if (r !== 7) say('note', 'Holding a rigid part along one direction also stops it from turning out of that plane.', 0, '*MAT_RIGID'); } });
    for (const q of motion) {
      const c = curves.get(q.curve), dof = Math.abs(q.dof); if (!c || dof < 1 || dof > 3 || q.vad === 1) { say('skipped', !c ? 'Its curve is missing.' : 'Only moves and speeds along X, Y or Z are read.', q.line, '*BOUNDARY_PRESCRIBED_MOTION'); continue; }
      let tab; if (q.vad === 2) tab = c.map(([t, v]) => [t * uT, v * q.sf * uL]); else { let s = 0; tab = [[c[0][0] * uT, 0]]; for (let i = 1; i < c.length; i++) for (let k = 1; k <= 20; k++) { const f0 = (k - 1) / 20, f1 = k / 20, dt = c[i][0] - c[i - 1][0], v = c[i - 1][1] + (c[i][1] - c[i - 1][1]) * ((f0 + f1) / 2); s += (v * dt) / 20; tab.push([(c[i - 1][0] + dt * f1) * uT, s * q.sf * uL]); } }
      for (const scope of q.by === 'rigid' ? [{ kind: 'body', items: pid(q.id) }] : q.tag ? scopes(q.tag) : []) if (scope.items.length) load('disp', { name: 'Driven ' + 'XYZ'[dof - 1], scope, ux: null, uy: null, uz: null, ['u' + 'xyz'[dof - 1]]: { tab } });
    }
    for (const q of vel) {
      const v = q.v.map((x) => (x || 0) * uV), items = q.by === 'all' ? doc.parts.map((p) => [p.id, 0]) : q.by === 'pid' ? pid(q.id) : q.by === 'pset' ? (psets.get(q.id) || []).flatMap(pid) : q.by === 'nset' ? q.bodies.map((i) => [doc.parts[i].id, 0]) : [];
      if (q.by === 'node' || q.part || !items.length) say(items.length ? 'changed' : 'skipped', q.by === 'node' ? 'Speeds of single nodes aren’t read; whole parts are.' : items.length ? 'It starts part of a body moving; only whole parts are set.' : 'It covers no whole part.', q.line, '*INITIAL_VELOCITY');
      if (items.length) load('initVel', { scope: { kind: 'body', items }, by: 'comp', x: v[0], y: v[1], z: v[2], w: (q.w || 0) / uT, axis: q.axis && q.axis.some(Boolean) ? q.axis : [0, 0, 1] });
    }
    for (const w of walls) load('rigidWall', { p: w.p.map((x) => x * uL), dir: V.unit(V.sub(w.h, w.p)), mu: w.mu, size: (w.size || 0) * uL * 0.75, motion: w.mass ? 'mass' : 'still', m: (w.mass || 1) * uM, v: (w.v || 0) * uV });
    for (const b of body) { const c = curves.get(b.curve), g = c && c.length ? c[0][1] * b.sf * uA : 0; if (g) load('accel', { name: 'Body load ' + 'XYZ'[b.i], by: 'comp', x: b.i === 0 ? g : 0, y: b.i === 1 ? g : 0, z: b.i === 2 ? g : 0 }); if (c && c.some((r) => r[1] !== c[0][1])) say('changed', 'It changes with time; its first value is used throughout.', b.line, '*LOAD_BODY'); }
    for (const c of contacts) { if (/TIED|TIEBREAK/.test(c.key)) { say('skipped', 'Glue these faces with a bonded contact in Connections.', c.line, '*' + c.full); warnings.push('A tied contact wasn’t carried over. Add it as bonded contact, or those parts will come apart.'); } else { mu = Math.max(mu == null ? 0 : mu, c.mu || 0); if (!/AUTOMATIC/.test(c.key)) say('changed', 'Read as contact between all surfaces.', c.line, '*' + c.full); } }
    a.set.auto = contacts.some((c) => !/TIED/.test(c.key)); if (mu != null) a.set.mu = mu;
    a.results = [S.newResult('deform'), S.newResult('vonMises'), S.newResult('plasticStrain')];
    doc.analyses = [a]; doc.mesh.order = 'linear'; doc.units = unit === 'si' ? 'm' : unit === 'in' ? 'in' : 'mm';
    const left = issues.filter((q) => q.level === 'skipped').length; if (left) warnings.push(`${left} ${left === 1 ? 'keyword was' : 'keywords were'} left out. They are in the list of what was skipped.`);
    return { doc, assets: { [name]: made.asset }, issues, warnings, units: unit, summary: { nodes: nodes.size, elements: elems.length, parts: doc.parts.length, materials: mats.size } };
  };
})();
