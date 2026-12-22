/* Tables and charts: ui.table, ui.chart. Data in SI; units are applied when drawing. */
(function () {
  'use strict';
  const TR = globalThis.TR, app = TR.app, ui = app.ui, h = ui.h, NS = 'http://www.w3.org/2000/svg';

  /* ---------- table ---------- */
  ui.table = function (o) {
    const el = h('div', { class: 'tblwrap' }); let rows = (o.rows || []).map((r) => r.slice());
    if (o.height) el.style.maxHeight = o.height + 'px';
    const q = (c) => c.q || 'none', cell = (v, c) => (c.type === 'text' || typeof v === 'string' ? (v == null ? '' : v) : v == null ? '' : app.fmt(v, q(c), { unit: false }));
    const push = () => { if (o.onChange) o.onChange(rows.map((r) => r.slice())); };
    const draw = () => {
      const head = h('tr', null, o.cols.map((c) => { const u = c.type === 'text' ? '' : app.unit(q(c)); return h('th', { class: c.left || c.type === 'text' ? 'l' : null, title: c.title }, c.label, u ? h('span', { class: 'u' }, ' ' + u) : null); }), o.edit && o.add ? h('th', { class: 'x' }) : null);
      const body = rows.map((r, i) => h('tr', { class: o.onRow ? 'go' : null, 'aria-selected': o.sel === i ? 'true' : null, on: o.onRow ? { click: () => o.onRow(i) } : null },
        o.cols.map((c, j) => {
          if (!o.edit || c.fixed) return h('td', { class: c.left || c.type === 'text' ? 'l' : null }, c.render ? c.render(r[j], r, i) : cell(r[j], c));
          const inp = h('input', { value: r[j] == null ? '' : c.type === 'text' ? r[j] : app.editText(r[j], q(c)), inputMode: c.type === 'text' ? 'text' : 'decimal', 'aria-label': c.label + ', row ' + (i + 1), 'data-rc': i + ',' + j, spellcheck: false });
          inp.addEventListener('change', () => { try { rows[i][j] = c.type === 'text' ? inp.value : app.parse(inp.value, q(c)); inp.classList.remove('err'); inp.title = ''; if (c.type !== 'text') inp.value = app.editText(rows[i][j], q(c)); push(); } catch (e) { inp.classList.add('err'); inp.title = e.message; } });
          inp.addEventListener('focus', () => inp.select());
          inp.addEventListener('keydown', (e) => { const go = { ArrowDown: 1, ArrowUp: -1, Enter: 1 }[e.key]; if (!go) return; e.preventDefault(); if (e.key === 'Enter' && i === rows.length - 1 && o.add) { inp.blur(); addRow(); return; } const t = el.querySelector('[data-rc="' + (i + go) + ',' + j + '"]'); if (t) t.focus(); });
          inp.addEventListener('paste', (e) => { // a block copied from a spreadsheet fills cells from here
            const t = (e.clipboardData || { getData: () => '' }).getData('text'); if (!/[\t\n]/.test(t.trim())) return; e.preventDefault();
            const block = t.trim().split(/\r?\n/).map((l) => l.split(/\t|;|,(?=\s*[-\d])/)); let bad = 0;
            block.forEach((b, bi) => b.forEach((x, bj) => { const c2 = o.cols[j + bj]; if (!c2) return; while (rows.length <= i + bi) { if (!o.add) return; rows.push(o.cols.map(() => 0)); } try { rows[i + bi][j + bj] = c2.type === 'text' ? x : app.parse(x, q(c2)); } catch (er) { bad++; } }));
            draw(); push(); if (bad) app.say(bad + ' pasted cells weren’t numbers and were skipped.');
          });
          return h('td', { class: 'ed' }, inp);
        }), o.edit && o.add ? h('td', { class: 'x' }, h('button', { type: 'button', title: 'Remove this row', 'aria-label': 'Remove row ' + (i + 1), on: { click: () => { rows.splice(i, 1); draw(); push(); } } }, ui.icon('close'))) : null));
      const top = el.scrollTop;
      el.replaceChildren(h('table', { class: 'tbl' }, h('thead', null, head), h('tbody', null, body)));
      if (o.edit && o.add) el.append(h('button', { type: 'button', class: 'btn quiet', style: 'width:100%;border-radius:0', on: { click: addRow } }, ui.icon('plus'), 'Add a row'));
      el.scrollTop = top;
    };
    const addRow = () => { const l = rows[rows.length - 1], p = rows[rows.length - 2]; rows.push(l ? l.map((v, j) => (j === 0 && typeof v === 'number' ? (p && typeof p[0] === 'number' ? 2 * v - p[0] : v + 1) : v)) : o.cols.map((c) => (c.type === 'text' ? '' : 0))); draw(); push(); const t = el.querySelector('[data-rc="' + (rows.length - 1) + ',0"]'); if (t) t.focus(); };
    el.set = (n) => { const same = n.rows && Object.keys(n).length === 1 && JSON.stringify(n.rows) === JSON.stringify(rows); Object.assign(o, n); if (n.rows) rows = n.rows.map((r) => r.slice()); if (!same) draw(); };
    draw();
    return el;
  };

  /* ---------- axis steps ---------- */
  function ticks(a, b, n) {
    if (!(b > a)) return [a];
    const raw = (b - a) / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), m = raw / p, step = (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p, out = [];
    for (let i = Math.ceil(a / step - 1e-9); i * step <= b + step * 1e-9; i++) out.push(i * step === 0 ? 0 : +(i * step).toPrecision(12));
    return out;
  }
  const logTicks = (a, b, n) => { const out = [], s = Math.max(1, Math.ceil((b - a) / Math.max(1, n))); for (let i = Math.ceil(a - 1e-9); i <= b + 1e-9; i += s) out.push(i); return out.length ? out : [a, b]; };

  ui.chart = function (o) {
    const svg = document.createElementNS(NS, 'svg'), key = h('div', { class: 'key' }), tip = h('div', { class: 'tip', hidden: true });
    const el = h('div', { class: 'chart', role: 'img' }, svg, key, tip);
    if (o.height) el.style.height = o.height + 'px';
    const mk = (t, a, txt) => { const e = document.createElementNS(NS, t); for (const k in a) if (a[k] != null) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; return e; };
    let geo = null;
    const draw = () => {
      const W = el.clientWidth, H = el.clientHeight; if (W < 40 || H < 40) return;
      const X = o.x || {}, Y = o.y || {}, xs = (v) => { const t = TR.toShown(v, X.q || 'none', app.units); return X.log ? Math.log10(Math.max(t, 1e-300)) : t; }, ys = (v) => { const t = TR.toShown(v, Y.q || 'none', app.units); return Y.log ? Math.log10(Math.max(Math.abs(t), 1e-300)) : t; };
      const series = (o.series || []).filter((s) => s.pts && s.pts.length).map((s, i) => ({ ...s, color: s.color || 'var(--s' + ((i % 6) + 1) + ')', q: s.pts.map((p) => [xs(p[0]), ys(p[1]), p]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && !(X.log && p[0] < -290) && !(Y.log && p[1] < -290)) }));
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.replaceChildren();
      const all = series.flatMap((s) => s.q);
      el.setAttribute('aria-label', (Y.label || (series[0] && series[0].name) || 'Chart') + (X.label ? ' against ' + X.label.toLowerCase() : ''));
      if (!all.length) { svg.append(mk('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, o.empty || 'No values yet')); key.replaceChildren(); geo = null; return; }
      let x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0])), y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1]));
      if (o.bars && !Y.log) { y0 = Math.min(0, y0); y1 = Math.max(0, y1); x0 -= 0.5; x1 += 0.5; }
      for (const m of o.marks || []) if (m.y != null) { y0 = Math.min(y0, ys(m.y)); y1 = Math.max(y1, ys(m.y)); }
      if (x1 === x0) { x0 -= Math.abs(x0) * 0.1 || 1; x1 += Math.abs(x1) * 0.1 || 1; }
      if (y1 - y0 < Math.abs(y1) * 1e-9 || y1 === y0) { const d = Math.abs(y0) * 0.1 || 1; y0 -= d; y1 += d; } else if (!Y.log) { const d = (y1 - y0) * 0.06; if (!(o.bars && y0 === 0)) y0 = y0 >= 0 && y0 - d < 0 ? 0 : y0 - d; y1 = y1 <= 0 && y1 + d > 0 ? 0 : y1 + d; } else { y0 -= 0.05 * (y1 - y0); y1 += 0.05 * (y1 - y0); }
      const show = (t, log) => (log ? (Math.abs(t) < 5 ? app.num(10 ** t, 3) : '1e' + Math.round(t)) : app.num(t, 4));
      const nY = Math.max(2, Math.floor(H / 36)), yt = Y.log ? logTicks(y0, y1, nY) : ticks(y0, y1, nY), unitY = app.unit(Y.q || 'none'), unitX = app.unit(X.q || 'none');
      const keys = series.length > 1 || Y.label || unitY, L = Math.max(...yt.map((t) => show(t, Y.log).length)) * 6.6 + 12, R = 12, T = keys ? 27 : 8, B = 24 + (X.label || unitX ? 16 : 0);
      const px = (x) => L + ((x - x0) / (x1 - x0)) * (W - L - R), py = (y) => H - B - ((y - y0) / (y1 - y0)) * (H - T - B);
      for (const t of yt) { const y = py(t); svg.append(mk('line', { class: t === 0 && !Y.log ? 'axis' : 'grid', x1: L, x2: W - R, y1: y, y2: y }), mk('text', { x: L - 6, y: y + 4, 'text-anchor': 'end' }, show(t, Y.log))); }
      const nX = Math.max(2, Math.floor((W - L) / 80)), xt = o.bars ? [...new Set(all.map((p) => p[0]))] : X.log ? logTicks(x0, x1, nX) : ticks(x0, x1, nX), skip = Math.ceil(xt.length / nX / (o.bars ? 2 : 1));
      xt.forEach((t, i) => { if (i % skip) return; const x = px(t); svg.append(mk('line', { class: 'axis', x1: x, x2: x, y1: H - B, y2: H - B + 4 }), mk('text', { x, y: H - B + 17, 'text-anchor': x > W - 28 ? 'end' : 'middle' }, show(t, X.log))); });
      svg.append(mk('line', { class: 'axis', x1: L, x2: W - R, y1: H - B, y2: H - B }));
      if (X.label || unitX) svg.append(mk('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, (X.label || '') + (unitX && unitX !== (X.label || '').toLowerCase() ? ' (' + unitX + ')' : '')));
      if (keys) svg.append(mk('text', { x: 2, y: 13 }, (Y.label || (series.length === 1 ? series[0].name : '')) + (unitY ? ' (' + unitY + ')' : '')));
      for (const m of o.marks || []) {
        if (m.x != null) { const x = px(xs(m.x)); if (x >= L && x <= W - R) svg.append(mk('line', { class: 'cross', x1: x, x2: x, y1: T, y2: H - B }), m.label ? mk('text', { x: Math.min(x + 4, W - 60), y: T + 12 }, m.label) : ''); }
        if (m.y != null) { const y = py(ys(m.y)); svg.append(mk('line', { class: 'cross', x1: L, x2: W - R, y1: y, y2: y }), m.label ? mk('text', { x: W - R, y: y - 4, 'text-anchor': 'end' }, m.label) : ''); }
      }
      const bw = o.bars ? Math.max(2, Math.min(28, ((W - L - R) / (x1 - x0)) * 0.7) / series.length) : 0;
      series.forEach((s, i) => {
        if (o.bars) { const b0 = py(Y.log ? y0 : 0); for (const p of s.q) { const y = py(p[1]), x = px(p[0]) - (bw * series.length) / 2 + i * bw; svg.append(mk('rect', { x: x + 0.5, width: Math.max(1, bw - 1), y: Math.min(y, b0), height: Math.max(1, Math.abs(b0 - y)), rx: Math.min(3, bw / 3), style: 'fill:' + s.color })); } return; }
        if (!s.dotsOnly) svg.append(mk('path', { class: 'ln', d: 'M' + s.q.map((p) => px(p[0]).toFixed(1) + ' ' + py(p[1]).toFixed(1)).join('L'), 'stroke-dasharray': s.dash ? '5 4' : null, style: 'stroke:' + s.color }));
        if (s.dots || s.dotsOnly || s.q.length === 1) for (const p of s.q) svg.append(mk('circle', { cx: px(p[0]), cy: py(p[1]), r: 4, style: 'fill:' + s.color + ';stroke:var(--panel);stroke-width:2' }));
      });
      key.replaceChildren(...(series.length > 1 ? series.map((s) => h('span', null, h('i', { style: s.dash ? 'border-top:2px dashed ' + s.color + ';height:0' : 'background:' + s.color }), s.name)) : []));
      const cross = mk('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' }), dots = mk('g', {}); svg.append(cross, dots);
      geo = { series, px, py, L, R, W, H, T, B, cross, dots, X, Y };
    };
    const at = (e) => {
      if (!geo) return null; const r = el.getBoundingClientRect(), mx = e.clientX - r.left, g = geo;
      let best = null; for (const s of g.series) for (const p of s.q) { const d = Math.abs(g.px(p[0]) - mx); if (!best || d < best.d) best = { d, x: p[0], raw: p[2][0] }; }
      return best;
    };
    el.addEventListener('pointermove', (e) => {
      const b = at(e); if (!b) return; const g = geo, x = g.px(b.x);
      g.cross.setAttribute('x1', x); g.cross.setAttribute('x2', x); g.cross.setAttribute('visibility', 'visible'); g.dots.replaceChildren();
      const lines = [h('div', { class: 'faint' }, (g.X.label ? g.X.label + ' ' : '') + (g.X.names ? g.X.names[b.raw] : app.fmt(b.raw, g.X.q)))];
      for (const s of g.series) { let p = null; for (const c of s.q) if (!p || Math.abs(c[0] - b.x) < Math.abs(p[0] - b.x)) p = c; if (!p || Math.abs(g.px(p[0]) - x) > 6) continue; if (!o.bars) g.dots.append(mk('circle', { cx: g.px(p[0]), cy: g.py(p[1]), r: 4, style: 'fill:' + s.color + ';stroke:var(--panel);stroke-width:2' })); lines.push(h('div', null, g.series.length > 1 ? h('span', null, s.name + ' ') : null, h('b', null, app.fmt(p[2][1], g.Y.q)))); }
      tip.replaceChildren(...lines); tip.hidden = false;
      const w = tip.offsetWidth; tip.style.left = Math.max(0, x + 12 + w > g.W ? x - w - 12 : x + 12) + 'px'; tip.style.top = Math.min(g.H - tip.offsetHeight, g.T + 4) + 'px';
    });
    el.addEventListener('pointerleave', () => { tip.hidden = true; if (geo) { geo.cross.setAttribute('visibility', 'hidden'); geo.dots.replaceChildren(); } });
    if (o.onPick) { el.style.cursor = 'pointer'; el.addEventListener('click', (e) => { const b = at(e); if (b) o.onPick(b.raw); }); }
    el.set = (n) => { Object.assign(o, n); draw(); };
    const ro = new ResizeObserver(() => draw()); ro.observe(el);
    el.data = () => o;
    return el;
  };
})();
