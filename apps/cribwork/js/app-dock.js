/* The strip under the model: charts and tables for whatever is selected, live convergence while solving, messages. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze;
  let pane, body, tabs, title, tab = 'chart', token = 0, chart = null, cache = new Map(), csv = null, saveB;
  let curveKey = null;
  const log = []; // things said to the person, newest last

  A.dockPane = function () {
    title = h('span', { class: 'grow clip muted', style: 'padding-left:8px' }); tabs = h('div', { class: 'bar' }); body = h('div', { class: 'dockbody' });
    for (const [k, label, icon] of [['chart', 'Chart', 'chart'], ['table', 'Table', 'table'], ['messages', 'Messages', 'info']]) { const b = ui.button({ label, icon, kind: 'quiet', pressed: k === tab, onClick: () => { fold(false); tab = k; draw(); } }); b.dataset.t = k; tabs.append(b); }
    saveB = ui.button({ icon: 'download', kind: 'quiet', title: 'Save this table as CSV', onClick: () => csv && app.save(csv.name + '.csv', csv.text()) }); const f = ui.button({ icon: 'panelB', kind: 'quiet', title: 'Fold or unfold', onClick: () => fold(!pane.classList.contains('folded')) });
    pane = h('section', { class: 'panel', 'aria-label': 'Charts and messages' }, h('div', { class: 'dockhead' }, tabs, title, saveB, f), body); pane.classList.add('folded'); if (app.pref('dockFold') === false && innerHeight >= 700) pane.classList.remove('folded');
    app.on('say', (m) => { log.push({ ...m, at: new Date() }); if (log.length > 200) log.shift(); if (tab === 'messages') ui.later('dock', draw); });
    for (const e of ['select', 'results', 'doc', 'mesh']) app.on(e, () => ui.later('dock', draw)); app.on('results', () => cache.clear()); app.on('job', live); draw(); return pane;
  };
  /* starts folded and opens by itself the first time there is something to plot, unless it was folded by hand */
  const reveal = () => { if (innerWidth >= 640 && innerHeight >= 640 && pane.classList.contains('folded') && app.pref('dockFold') !== true) { pane.classList.remove('folded'); return true; } return false; };
  const fold = (on) => { pane.classList.toggle('folded', on); app.pref('dockFold', on); if (!on) draw(); if (A.stage) A.stage.wake(); };
  A.showDock = (t) => { tab = t || tab; fold(false); if (innerWidth < 640) A.drawer('dock'); };

  /* what can be plotted for the selected item: {title, x, y, series, table:{cols, rows}, onPick, marks, bars} or null */
  async function source(n) {
    if (!n) return null; const a = n.analysis, r = a && app.results[a.id], o = n.obj;
    const xy = (name, q1, l1, q2, pts, more) => ({ title: name, x: { q: q1, label: l1 }, y: { q: q2 }, series: [{ name, pts, dots: pts.length < 30 }], table: { cols: [{ label: l1, q: q1 }, { label: name, q: q2 }], rows: pts }, ...more });
    if (n.group === 'load') { const f = S.load[o.kind].fields.find((d) => (o[d.k] && o[d.k].tab) || (d.t === 'table' && o[d.k])); if (f) { const t = o[f.k].tab || o[f.k], c = f.cols || [[a.type === 'harmonic' ? 'Frequency' : 'Time', a.type === 'harmonic' ? 'freq' : 'time']], lg = f.k === 'tab'; return xy(n.label, c[0][1], c[0][0], f.cols ? c[1][1] : f.q, t, lg ? { x: { q: c[0][1], label: c[0][0], log: true }, y: { q: c[1][1], log: true } } : {}); } return null; }
    if (n.group === 'material') { if (o.plastic === 'multi' && o.curve) return xy('Stress', 'strain', 'Plastic strain', 'stress', o.curve); if (o.sn) return xy('Alternating stress', 'cycles', 'Cycles', 'stress', o.sn, { x: { q: 'cycles', label: 'Cycles', log: true }, y: { q: 'stress', log: true } }); return null; }
    if (!r) return null;
    if (n.group === 'result' && S.result[o.kind].chart) {
      if (app.check(o, 'result', a).length) return null; const key = A.fieldKey(o, a); let d = cache.get(key); if (!d) { d = await app.rpc('post', { fn: { freqResp: 'freqResponse', history: 'history', path: 'path' }[o.kind], id: a.id, args: [o] }); cache.set(key, d); }
      if (o.kind === 'freqResp') { const amp = d.amp || d.psd, pts = [...d.f].map((f, i) => [f, amp[i]]); return xy(d.label || n.label, 'freq', 'Frequency', d.q, pts, { y: { q: d.q, log: true }, marks: d.peak ? [{ x: d.peak.f, label: app.fmt(d.peak.f, 'freq') }] : [], table: { cols: [{ label: 'Frequency', q: 'freq' }, { label: 'Amplitude', q: d.q }, ...(d.phase ? [{ label: 'Phase', q: 'angle' }] : [])], rows: pts.map((p, i) => (d.phase ? [...p, d.phase[i]] : p)) } }); }
      if (o.kind === 'history') return xy(d.label || n.label, d.xq || 'time', d.xq === 'freq' ? 'Frequency' : 'Time', d.q, [...d.x].map((t, i) => [t, d.y[i]]));
      const pts = [...d.s].map((s, i) => [s, d.v[i]]).filter((p) => p[1] === p[1]), out = xy(d.label || n.label, 'length', 'Distance', d.q, pts), L = d.lin;
      if (L) { const line = (name, arr) => ({ name, pts: [...L.series.s].map((s, i) => [s, arr[i]]) }); out.title = 'Equivalent stress through the wall'; out.y = { q: 'stress' }; out.series = [line('Total', L.series.total), line('Membrane', L.series.membrane), line('Membrane and bending', L.series.mb)]; out.lin = L; }
      return out;
    }
    if (n.group === 'solution' || n.group === 'analysis' || n.group === 'result') {
      const res = n.group === 'result' ? o : a.results.find((q) => 'set' in q), pickSet = (i) => { if (res) { A.set(res.id, 'set', i); if (n.group !== 'result') A.select(res.id); } }, near = (v) => { let b = 0; r.sets.forEach((s, i) => { const k = s.freq ?? s.t ?? i + 1; if (Math.abs(k - v) < Math.abs((r.sets[b].freq ?? r.sets[b].t ?? b + 1) - v)) b = i; }); return b; }, sel = res && typeof +res.set === 'number' && !Number.isNaN(+res.set) ? +res.set : null;
      if (r.type === 'modal') return { title: 'Natural frequencies. Click a bar to see that mode.', bars: true, x: { q: 'none', label: 'Mode' }, y: { q: 'freq', label: 'Frequency' }, series: [{ name: 'Frequency', pts: r.sets.map((s, i) => [i + 1, s.freq]) }], table: { cols: [{ label: 'Mode' }, { label: 'Frequency', q: 'freq' }], rows: r.sets.map((s, i) => [i + 1, s.freq]) }, onPick: (v) => pickSet(v - 1), sel };
      if (r.type === 'buckling') return { title: 'Load multipliers', bars: true, x: { label: 'Mode' }, y: { q: 'none', label: 'Multiplier' }, series: [{ name: 'Multiplier', pts: r.sets.map((s, i) => [i + 1, s.factor]) }], table: { cols: [{ label: 'Mode' }, { label: 'Multiplier' }], rows: r.sets.map((s, i) => [i + 1, s.factor]) }, onPick: (v) => pickSet(v - 1), sel };
      if (n.group === 'result' && r.sets.length > 2 && r.sets[0].t != null && !S.result[o.kind].probe) { const key = 'track' + A.fieldKey({ ...o, set: 0 }, a); let d = cache.get(key); if (!d) { try { d = await app.rpc('post', { fn: 'history', id: a.id, args: [{ scope: o.scope || { kind: 'all' }, field: S.result[o.kind].field(o), stat: 'max', cs: o.cs }] }); } catch (e) { d = { none: true }; } cache.set(key, d); } if (!d.none) return xy(S.result[o.kind].label + ', largest', 'time', 'Time', d.q, [...d.x].map((t, i) => [t, d.y[i]]), { title: 'Largest value over time. Click to show that moment.', onPick: (v) => pickSet(near(v)), marks: sel != null && r.sets[sel] ? [{ x: r.sets[sel].t }] : [] }); }
      const named = r.curve && !r.curve.x ? Object.entries(r.curve).filter(([, c]) => c && c.series && c.series.length) : []; // the impact solver keeps several
      if (named.length && n.group !== 'result') { const hit = named.find(([k]) => k === curveKey) || named[0], c = hit[1]; return { title: c.label, choices: named.map(([k, q]) => [k, q.label]), choice: hit[0], x: { q: c.x || 'time', label: 'Time' }, y: { q: c.q }, series: c.series, table: { cols: [{ label: 'Time', q: 'time' }, ...c.series.map((s) => ({ label: s.name, q: c.q }))], rows: c.series[0].pts.map((p, i) => [p[0], ...c.series.map((s) => (s.pts[i] ? s.pts[i][1] : null))]) } }; }
      const c = r.series && Object.keys(r.series).length ? r.series : r.conv; if (c && Object.keys(c).length && n.group !== 'result') return convergence(c);
      if (r.curve && r.curve.x) return xy(r.curve.label || 'Curve', r.curve.xq, r.curve.xlabel || '', r.curve.q, r.curve.x.map((q, i) => [q, r.curve.y[i]]));
    }
    return null;
  }
  /* the chart of one result, for the report */
  A.chartOf = async (id) => { const s = await source(A.node(id)); return s && { x: s.x, y: s.y, series: s.series, bars: s.bars, marks: s.marks }; };
  const NAMES = { force: 'Force left over', forceCrit: 'Force allowed', disp: 'Displacement change', dispCrit: 'Displacement allowed', moment: 'Moment left over', heat: 'Heat left over', crit: 'Allowed', limit: 'Allowed', residual: 'Residual', compliance: 'Compliance', volume: 'Volume' };
  function convergence(c) {
    const s = Object.entries(c).filter(([, p]) => Array.isArray(p) && p.length).map(([k, p]) => ({ name: NAMES[k] || k[0].toUpperCase() + k.slice(1), pts: Array.isArray(p[0]) ? p : p.map((v, i) => [i + 1, v]), dash: /crit|limit|allowed|target/i.test(k) })); if (!s.length) return null;
    const pos = s.every((q) => q.pts.every((p) => p[1] > 0)); const xs = [...new Set(s.flatMap((q) => q.pts.map((p) => p[0])))].sort((a, b) => a - b); return { title: 'Convergence', x: { label: 'Iteration' }, y: { q: 'none', log: pos && Math.max(...s.flatMap((q) => q.pts.map((p) => p[1]))) / Math.min(...s.flatMap((q) => q.pts.map((p) => p[1]))) > 50 }, series: s, table: { cols: [{ label: 'Iteration' }, ...s.map((q) => ({ label: q.name }))], rows: xs.map((x) => [x, ...s.map((q) => { const p = q.pts.find((z) => z[0] === x); return p ? p[1] : null; })]) } };
  }
  let lastLive = 0;
  function live(j) { // convergence as it happens
    if (!j) { if (chart && chart.live) { chart = null; ui.later('dock', draw); } return; } if (j.kind !== 'solve' || tab !== 'chart' || !j.series) return; const now = performance.now(); if (now - lastLive < 150) return; lastLive = now;
    const c = convergence(j.series); if (!c || (pane.classList.contains('folded') && !reveal())) return; title.textContent = c.title; if (chart && chart.live && chart.isConnected) chart.set({ series: c.series, y: c.y }); else { chart = ui.chart(c); chart.live = true; body.replaceChildren(chart); }
  }
  async function draw() {
    if (!body) return; const node = A.primary(); if (pane.classList.contains('folded') && innerWidth >= 640) { const wants = node && node.group === 'result' && S.result[node.obj.kind].chart && app.results[node.analysis.id]; if (!wants || !reveal()) { csv = null; saveB.hidden = true; title.textContent = ''; return; } tab = 'chart'; } if (chart && chart.live && app.job) return; const my = ++token;
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.t === tab)); csv = null; saveB.hidden = true;
    if (tab === 'messages') { title.textContent = ''; messages(); return; }
    let s = null, fail = ''; try { s = await source(A.primary()); } catch (e) { if (e.cancelled) return; fail = e.message; } if (my !== token) return; title.replaceChildren(s ? (s.choices && s.choices.length > 1 ? ui.select({ label: 'Curve', options: s.choices, value: s.choice, onChange: (v) => { curveKey = v; draw(); } }) : s.title) : ''); if (title.firstChild && title.firstChild.tagName === 'SELECT') title.firstChild.style.width = 'auto';
    if (!s) { chart = null; const a = node && node.analysis; if (!fail && a && app.results[a.id] && a.results.some((q) => !S.result[q.kind].chart)) glance(a, my); else body.replaceChildren(h('p', { class: 'muted' }, fail || hint())); return; }
    csv = { name: (A.primary() || { label: 'table' }).label.replace(/[^\w-]+/g, '-'), text: () => [s.table.cols.map((c) => c.label + (app.unit(c.q || 'none') ? ' (' + app.unit(c.q) + ')' : '')).join(','), ...s.table.rows.map((r) => r.map((v, i) => (typeof v === 'number' ? TR.toShown(v, s.table.cols[i].q || 'none', app.units) : v == null ? '' : v)).join(','))].join('\r\n') }; saveB.hidden = false;
    if (tab === 'table') { chart = null; body.replaceChildren(ui.table({ cols: s.table.cols, rows: s.table.rows, sel: s.sel, onRow: s.onPick ? (i) => s.onPick(s.table.rows[i][0]) : null })); if (s.lin) body.append(linTable(s.lin)); return; }
    const o = { x: s.x, y: s.y, series: s.series, bars: s.bars, marks: s.marks || [], onPick: s.onPick }; chart = ui.chart(o); body.replaceChildren(chart); if (s.lin) body.append(linTable(s.lin));
  }
  /* nothing to plot: every result of the analysis with its extremes, one line each */
  async function glance(a, my) {
    const list = a.results.filter((r) => !r.off && !S.result[r.kind].chart && !S.result[r.kind].probe && !app.check(r, 'result', a).length), at = (w) => (w && w.x != null ? [w.x, w.y, w.z].map((c) => app.fmt(c, 'length', { unit: false, digits: 3 })).join(', ') : ''), partN = (w) => { const p = w && app.doc.parts.find((z) => z.id === w.part); return p ? p.name : ''; };
    const paint = () => { const p = A.primary(), rows = list.map((r) => { const f = A.fields.get(A.fieldKey(r, a)), q = f && (f.q || A.quantity(r)); return f ? [r.name, app.fmt(f.min, q), app.fmt(f.max, q), partN(S.result[r.kind].low ? f.minAt : f.maxAt), at(S.result[r.kind].low ? f.minAt : f.maxAt)] : [r.name, A.resultError[r.id] ? '–' : '…', A.resultError[r.id] ? '–' : '…', '', '']; }); title.textContent = 'All results of ' + a.name; body.replaceChildren(ui.table({ cols: [{ label: 'Result', type: 'text' }, { label: 'Smallest' }, { label: 'Largest' }, { label: 'Worst in', type: 'text' }, { label: 'At X, Y, Z (' + app.unit('length') + ')', type: 'text' }], rows, sel: list.findIndex((r) => p && r.id === p.id), onRow: (i) => A.select(list[i].id) })); };
    paint(); for (const r of list) { if (A.fields.has(A.fieldKey(r, a))) continue; try { await A.field(r, a); } catch (e) { if (e.cancelled) return; A.resultError[r.id] = e.message; } if (my !== token) return; paint(); }
  }
  const linTable = (L) => h('div', { style: 'flex:none;width:330px' }, ui.table({ cols: [{ label: 'Equivalent stress', type: 'text' }, { label: 'Start', q: 'stress' }, { label: 'End', q: 'stress' }], rows: L.table.map((r) => [r.label, r.a, r.b]) }));
  function hint() { const n = A.primary(); if (!n) return 'Select an item to see its chart.'; if (n.analysis && !app.results[n.analysis.id]) return 'Convergence and result charts appear here after solving.'; if (n.group === 'load') return 'Loads that change with time or frequency are plotted here.'; if (n.group === 'result' && app.check(n.obj, 'result', n.analysis).length) return app.check(n.obj, 'result', n.analysis)[0]; return 'Nothing to plot for this item. Time histories, frequencies, paths and convergence show here.'; }
  function messages() {
    const items = [], add = (level, text, id) => items.push([level, text, id]); const m = app.mesh(); if (m) for (const w of m.warnings) add('warn', 'Mesh: ' + w, 'g:mesh');
    for (const a of app.doc.analyses) { const r = app.results[a.id], f = app.failure(a.id); if (f) add('bad', a.name + ': ' + f.text + (f.hint ? ' ' + f.hint : ''), a.id); if (r) { if (r.stats && r.stats.why) add('info', a.name + ': ' + r.stats.why, 'sol:' + a.id); for (const w of r.warnings || []) add('warn', a.name + ': ' + w, 'sol:' + a.id); for (const l of (r.log || []).slice(-60)) add('info', a.name + ': ' + (typeof l === 'string' ? l : l.text || ''), 'sol:' + a.id); } }
    for (const l of log.slice(-40)) add(l.level === 'bad' ? 'bad' : 'info', l.text); body.replaceChildren(items.length ? h('ul', { class: 'log' }, items.map(([lv, t, id]) => h('li', null, h('span', { class: lv }, ui.icon(lv === 'info' ? 'info' : 'warn')), id ? h('button', { type: 'button', class: 'link', style: 'color:inherit;font-weight:400', on: { click: () => A.node(id) && A.select(id) } }, t) : h('span', null, t)))) : h('p', { class: 'muted' }, 'No messages.'));
  }
})();
