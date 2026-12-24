/* Page helpers: elements, icons, number fields, the worker pool and the line chart. */
(function () {
  'use strict';
  const SW = globalThis.SW, ui = (SW.ui = {});
  const h = (ui.h = (tag, at, ...kids) => {
    const e = document.createElement(tag);
    for (const k in at || {}) { const v = at[k]; if (v == null || v === false) continue; if (k === 'on') for (const n in v) e.addEventListener(n, v[n]); else if (k === 'html') e.innerHTML = v; else e.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c); return e;
  });
  const I = { sphere: 'M8 1.8a6.2 6.2 0 100 12.4A6.2 6.2 0 008 1.8zM1.8 8c2 2.2 10.4 2.2 12.4 0', metal: 'M8 2L14 5 8 8 2 5zM2 8l6 3 6-3M2 11l6 3 6-3', wave: 'M1.5 8c1.1-5 2.2-5 3.3 0s2.200 5 3.300 0 2.200-5 3.300 0 1.600 3.500 2.900 2', freq: 'M2 13.500V9M5 13.500V4M8 13.500V7M11 13.500V2.500M14 13.500V10', mesh: 'M8 2l6 11H2zM5 7.500h6L8 13z', solver: 'M3 13L8 3l5 10M4.800 9.500h6.400', chart: 'M2.500 2.500v11h11M4.800 10.500l2.700-4 2.300 2 3.400-5', map: 'M8 1.800a6.200 6.200 0 100 12.400A6.200 6.200 0 008 1.800zM8 4.500a3.500 3.500 0 000 7M8 1.800v12.400', table: 'M2 3h12v10H2zM2 6.300h12M2 9.700h12M6.500 3v10', info: 'M8 1.800a6.200 6.200 0 100 12.400A6.200 6.200 0 008 1.800zM8 7.200v4M8 4.800v.1', fit: 'M2.500 5.500v-3h3M10.500 2.500h3v3M13.500 10.500v3h-3M5.500 13.500h-3v-3M5.500 5.500h5v5h-5z', open: 'M1.800 12.500v-9h4l1.500 2h6.900v7zM1.800 7h12.400', radar: 'M8 14V8M8 8L3.500 3.500M5 14h6M3 7.500A5.200 5.200 0 008 2.600M1 8.500A8 8 0 009 .8', polar: 'M8 1.800a6.200 6.200 0 100 12.400A6.200 6.200 0 008 1.800zM8 5a3 3 0 100 6 3 3 0 000-6zM8 1.800v12.400M1.800 8h12.400', sweep: 'M2 13.500h12M2 13.500L12 3M8.500 13.500a6.500 6.500 0 00-1.900-4.600', save: 'M8 2v8M4.800 7L8 10.200 11.200 7M2.500 13.500h11', box: 'M8 1.800l5.500 3v6.400L8 14.200l-5.500-3V4.800zM2.500 4.800L8 8l5.500-3.200M8 8v6.200', help: 'M8 1.800a6.200 6.200 0 100 12.400A6.200 6.200 0 008 1.800zM6 6.300a2 2 0 113 1.700c-.7.4-1 .8-1 1.500M8 11.700v.1', play: 'M4.500 2.800v10.400L13 8z' };
  ui.icon = (n) => { const s = h('span', { html: `<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="${I[n] || I.info}"/></svg>` }); return s.firstChild; };
  ui.num = (v, d = 4) => (!isFinite(v) ? '–' : v === 0 ? '0' : Math.abs(v) >= 1e5 || Math.abs(v) < 1e-3 ? v.toExponential(d - 1).replace('e', ' × 10^').replace(/\^\+?(-?\d+)/, (m, p) => [...p].map((c) => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]).join('')) : String(+v.toPrecision(d)).replace('-', '−'));
  ui.fix = (v, d) => { const s = v.toFixed(d); return (+s === 0 ? s.replace('-', '') : s).replace('-', '−'); };
  ui.freq = (f) => (f >= 1e9 ? ui.num(f / 1e9) + ' GHz' : ui.num(f / 1e6) + ' MHz');
  let uid = 0;
  ui.field = (label, ctl, hint) => { const id = 'f' + ++uid, inp = ctl.matches('input,select') ? ctl : ctl.querySelector('input,select'); if (inp) inp.id = id; return h('div', { class: 'field' }, h('label', { for: inp ? id : null }, label), h('div', { class: 'ctl' }, ctl), hint && h('p', { class: 'hint' }, hint)); };
  /* a number with its unit; keeps the last good value and says what is wrong */
  ui.number = ({ value, unit, min, max, whole, set }) => {
    const i = h('input', { class: 'in', inputmode: 'decimal', value: +value.toPrecision(8), on: { change() { const v = Number(i.value.trim()); const why = i.value.trim() === '' || !isFinite(v) ? 'Type a number' : whole && v !== Math.round(v) ? 'Use a whole number' : v < min ? 'At least ' + min + ' ' + unit : v > max ? 'At most ' + max + ' ' + unit : ''; i.classList.toggle('err', !!why); i.setAttribute('aria-invalid', String(!!why)); i.title = why; if (why) SW.say && SW.say(why + '.', 'bad'); else set(v); } } });
    const w = h('span', { class: 'num' }, i, h('span', { class: 'u' }, unit)); w.style.setProperty('--uw', unit.length * 8 + 'px'); return w;
  };
  ui.select = (opts, value, set) => { const s = h('select', { class: 'sel', on: { change: () => set(s.value) } }, opts.map(([v, t]) => h('option', { value: v, selected: v === value }, t))); return s; };
  ui.seg = (opts, value, set, label) => { const b = opts.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(v === value), on: { click: () => { b.forEach((q) => q.setAttribute('aria-pressed', String(q === b[opts.findIndex((o) => o[0] === v)]))); set(v); } } }, t)); return h('div', { class: 'seg', role: 'group', 'aria-label': label }, b); };

  /* one worker per processor thread, each taking the next job when free. The current shape is posted to each worker ahead of its jobs. */
  const size = Math.max(1, navigator.hardwareConcurrency || 4), all = [], queue = []; let seq = 0, model = null;
  ui.threads = size;
  function feed(w) { const j = queue.shift(); w.job = j || null; if (j) w.postMessage({ id: j.id, fn: j.fn, a: j.a }); }
  ui.model = (m) => { model = m; for (const w of all) w.postMessage({ id: 0, fn: 'model', a: m }); };
 let live = null, line = Promise.resolve(); ui.stop = () => { while (queue.length) queue.pop().no(Error('Stopped')); if (live) { Atomics.store(live, 0, 1); Atomics.notify(live, 2); } };
  /* One full-wave solve by all workers together; a second one waits its turn.  A couple of threads are left for the window.
     q: { name, mesh, closed, N, k, tx, asks }   say(stage, share done)   -> { X: currents, out: echo areas } */
  ui.crew = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated ? Math.max(1, size - (size > 8 ? 2 : size > 2 ? 1 : 0)) : 1;
  ui.team = (q, say) => { const go = async () => {
    const room = SW.mom.room(q.N, 2 * q.tx.length, ui.crew, q.asks.length), S = new Int32Array(ui.crew > 1 ? new SharedArrayBuffer(64) : 64), job = { ...q, room, S }, tick = setInterval(() => say && S[7] && say(S[8], Math.min(1, S[6] / S[7]), job.part), 120); live = S;
    const all = async (part) => { job.part = part; const r = await Promise.allSettled(Array.from({ length: ui.crew }, (_, rank) => ui.call('wave', { q: job, rank }))), bad = r.filter((v) => v.status === 'rejected').map((v) => v.reason.message); if (bad.length) throw Error(bad.find((m) => m !== 'stopped' && m !== 'Another worker failed.') || bad[0]); return r[0].value; };
    try {
      if (!SW.mom.wide(q.N)) await ui.wake(); if (S[0]) throw Error('stopped');
      if (ui.onCard(q.N, !!q.layers, 2 * q.tx.length)) {
        room.done = new Int32Array(new SharedArrayBuffer(4 * Math.ceil(q.N / SW.card.rows))); const far = ask('solve', { A: room.A, X: room.X, N: q.N, sides: 2 * q.tx.length, S, done: room.done }).then((t) => ({ t }), (e) => ({ e }));
        await all(1); S[6] = 0; S[7] = 1000; S[8] = 2; Atomics.store(S, 9, 1); const { t, e } = await far;
        if (t) { card.last = t; card.pace = t.solve / 1000 / SW.card.work(q.N); await all(3); return { X: room.X, out: room.out, card: true }; }
        if (S[0] || /single answer/.test(e.message)) throw e; if (/enough memory/.test(e.message)) card.most = q.N - 1; else card.ok = false; SW.say(`${e.message} The processor took over.`); await all(2); return { X: room.X, out: room.out };
      }
      const one = await all(0); return ui.crew > 1 ? { X: room.X, out: room.out } : one;
    } finally { clearInterval(tick); live = null; }
  }, p = line.then(go); line = p.catch(() => {}); return p; };

  /* The graphics card, if there is a usable one. It is looked up and timed once, when a full-wave solve is first in sight, and has a worker to itself. */
  const card = (ui.card = { ok: false, off: false, most: Infinity, pace: 1, name: '' }), asked = new Map(); let cw = null, awake = null;
  const ask = (fn, a) => new Promise((ok, no) => { if (!cw) { cw = new Worker('js/cardworker.js'); cw.onmessage = (e) => { const j = asked.get(e.data.id); asked.delete(e.data.id); if (e.data.error) j.no(Error(e.data.error)); else j.ok(e.data.r); }; cw.onerror = (e) => { for (const j of asked.values()) j.no(Error(e.message || 'The graphics card stopped answering.')); asked.clear(); }; } const id = ++seq; asked.set(id, { ok, no }); cw.postMessage({ id, fn, a }); });
  ui.ask = ask;
  ui.wake = () => { if (card.off || ui.crew === 1) return Promise.resolve(card); return (awake = awake || (async () => { let m = null; try { m = (await (await fetch('system.json')).json()).card; } catch (e) { /* a plain web page can't tell */ } try { const c = await ask('wake'); Object.assign(card, c, { bytes: (m && m.bytes) || 4e9, name: (m && m.name) || c.name }); } catch (e) { card.why = e.message; } if (ui.woke) ui.woke(); return card; })()); };
  /* whether a solve goes to the card: it has to fit with room to spare, and be quicker there */
  ui.onCard = (N, coated, sides) => card.ok && !card.off && !SW.mom.wide(N) && N <= card.most && SW.card.bytes(N, sides) < 0.8 * card.bytes && SW.card.seconds(N, ui.crew, coated, card.pace) < SW.mom.seconds(N, ui.crew, coated);
  ui.seconds = (N, coated) => (ui.onCard(N, coated) ? SW.card.seconds(N, ui.crew, coated, card.pace) : SW.mom.seconds(N, ui.crew, coated));
  ui.call = (fn, a) => new Promise((ok, no) => {
    queue.push({ id: ++seq, fn, a, ok, no }); const idle = all.find((w) => !w.job); if (idle) return feed(idle);
    if (all.length < size) { const w = new Worker('js/worker.js'); all.push(w); if (model) w.postMessage({ id: 0, fn: 'model', a: model }); w.onmessage = (e) => { const j = w.job; feed(w); if (e.data.error) j.no(Error(e.data.error)); else j.ok(e.data.r); }; w.onerror = (e) => { const j = w.job; feed(w); if (j) j.no(Error(e.message || 'A solver worker stopped.')); }; feed(w); }
  });

  /* a dialog over the page; resolves with whatever done(v) is given, or null on Cancel or Escape */
  ui.dialog = (title, make) => new Promise((ok) => {
    const was = document.activeElement, done = (v) => { veil.remove(); if (was && was.focus) was.focus(); ok(v); }, box = h('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: -1 }), { body, foot } = make(done);
    box.append(h('div', { class: 'head' }, h('h2', null, title)), h('div', { class: 'body' }, body), h('div', { class: 'foot' }, h('button', { class: 'btn', type: 'button', on: { click: () => done(null) } }, 'Cancel'), foot));
    const veil = h('div', { class: 'veil', on: { keydown(e) { if (e.key === 'Escape') done(null); if (e.key === 'Tab') { const f = [...box.querySelectorAll('button,input,select')], a = f[0], z = f[f.length - 1]; if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } } } } }, box); document.body.append(veil); (box.querySelector('select,input') || box).focus();
  });

  const NS = 'http://www.w3.org/2000/svg', el = (t, a, txt) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; return e; };
  const key = (series) => h('div', { class: 'key' }, series.map((s) => { const i = h('i'); i.style.borderTop = '2px ' + (s.dash ? 'dashed ' : 'solid ') + s.color; return h('span', null, i, s.name); }));
  /* polar plot in dB. deg: angles; top: 0 degrees at the top and counting left (azimuth from above), else 0 at the right and counting up (elevation) */
  ui.polar = ({ deg, series, unit, mark, pick, tip, top, arrow }) => {
    const box = h('div', { class: 'chart', role: 'img', 'aria-label': 'Polar plot of ' + series.map((s) => s.name).join(' and ') });
    const draw = () => {
      const W = box.clientWidth, H = box.clientHeight; if (W < 120 || H < 100) return; const svg = el('svg', { viewBox: `0 0 ${W} ${H}` }), R = Math.max(30, Math.min(W / 2 - 40, H / 2 - 20)), cx = W / 2, cy = H / 2;
      let hi = -Infinity; for (const s of series) for (const v of s.y) if (isFinite(v)) hi = Math.max(hi, v); hi = Math.ceil(hi / 10 - 1e-9) * 10; const span = 50, lo = hi - span, turn = top ? Math.PI / 2 : 0;
      const at = (a, v) => { const q = (a * Math.PI) / 180 + turn, r = (R * Math.max(0, Math.min(1, (v - lo) / span))); return [cx + r * Math.cos(q), cy - r * Math.sin(q)]; };
      for (let i = 1; i <= 5; i++) svg.append(el('circle', { class: 'grid ring', cx, cy, r: (R * i) / 5 })); for (let a = 0; a < 360; a += 30) { const p = at(a, hi), q = [cx + ((p[0] - cx) * (R + 15)) / R, cy + ((p[1] - cy) * (R + 15)) / R]; svg.append(el('line', { class: 'grid', x1: cx, y1: cy, x2: p[0], y2: p[1] }), el('text', { x: q[0], y: q[1] + 4, 'text-anchor': 'middle' }, (a > 180 ? '−' + (360 - a) : a) + '°')); }
      const lab = 15; for (let i = 1; i <= 5; i++) { const p = at(-lab - 90 * (top ? 0 : 0), lo + 10 * i); svg.append(el('text', { class: 'halo', x: p[0], y: p[1] + 4, 'text-anchor': 'middle' }, ui.fix(lo + 10 * i, 0) + (i === 5 ? ' ' + unit : ''))); }
      for (const s of series) { let d = '', on = false; s.y.forEach((v, i) => { const p = at(deg[i], isFinite(v) ? v : lo); d += (on ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); on = true; }); const e = el('path', { class: 'ln', d }); e.style.stroke = s.color; if (s.dash) e.style.strokeDasharray = s.dash; svg.append(e); }
      if (mark != null) { const p = at(mark, hi); svg.append(el('line', { class: 'mark', x1: cx, y1: cy, x2: p[0], y2: p[1] })); }
      if (arrow != null) { const p = at(arrow, hi), u = [(cx - p[0]) / R, (cy - p[1]) / R], a = [p[0] + 14 * u[0], p[1] + 14 * u[1]]; svg.append(el('path', { class: 'arrowhead', d: `M${a[0]} ${a[1]}L${p[0] - 5 * u[1]} ${p[1] + 5 * u[0]}L${p[0] + 5 * u[1]} ${p[1] - 5 * u[0]}Z` })); }
      const cross = el('line', { class: 'cross', x1: cx, y1: cy, visibility: 'hidden' }), pop = h('div', { class: 'tip', hidden: true }); svg.append(cross);
      const near = (e) => { const b = box.getBoundingClientRect(), a = ((Math.atan2(cy - (e.clientY - b.top), e.clientX - b.left - cx) - turn) * 180) / Math.PI; let k = 0, best = 1e9; deg.forEach((v, i) => { const q = Math.abs(((((v - a) % 360) + 540) % 360) - 180); if (q < best) { best = q; k = i; } }); return k; };
      svg.addEventListener('pointermove', (e) => { const k = near(e), p = at(deg[k], hi); cross.setAttribute('x2', p[0]); cross.setAttribute('y2', p[1]); cross.setAttribute('visibility', 'visible'); pop.hidden = false; pop.replaceChildren(...tip(k).map((q, i) => h('div', null, i ? q : h('b', null, q)))); pop.style.left = (p[0] > cx ? 6 : W - pop.offsetWidth - 6) + 'px'; pop.style.top = '30px'; });
      svg.addEventListener('pointerleave', () => { pop.hidden = true; cross.setAttribute('visibility', 'hidden'); }); if (pick) svg.addEventListener('click', (e) => pick(near(e)));
      box.replaceChildren(svg, key(series), pop);
    };
    new ResizeObserver(draw).observe(box); return box;
  };

  /* line chart. series: [{ name, color, y[] , dash }]   angle: x is degrees on an even scale, else frequency on a log scale */
  ui.chart = ({ x, series, unit, mark, tip, pick, zero, angle, depth, label }) => {
    const box = h('div', { class: 'chart', role: 'img', 'aria-label': series.map((s) => s.name).join(' and ') + ' against ' + label.toLowerCase() });
    const draw = () => {
      const W = box.clientWidth, H = box.clientHeight; if (W < 120 || H < 60) return; const l = 52, r = 14, t = 26, b = 40, svg = el('svg', { viewBox: `0 0 ${W} ${H}` });
      let lo = Infinity, hi = -Infinity; for (const s of series) for (const v of s.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } if (zero) { lo = Math.min(lo, -1); hi = Math.max(hi, 1); } if (depth) lo = Math.max(lo, hi - depth); if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
      const raw = (hi - lo || 1) / Math.max(2, (H - t - b) / 34), p = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 5, 10].map((q) => q * p).find((q) => q >= raw); lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
      const x0 = x[0], x9 = x[x.length - 1], X = (f) => l + (W - l - r) * (x9 === x0 ? 0.5 : angle ? (f - x0) / (x9 - x0) : Math.log(f / x0) / Math.log(x9 / x0)), Y = (v) => t + ((H - t - b) * (hi - Math.max(lo, v))) / (hi - lo);
      for (let v = lo; v <= hi + step / 2; v += step) svg.append(el('line', { class: Math.abs(v) < step / 9 && zero ? 'axis' : 'grid', x1: l, x2: W - r, y1: Y(v), y2: Y(v) }), el('text', { x: l - 7, y: Y(v) + 4, 'text-anchor': 'end' }, step < 0.01 || v >= 1e5 ? ui.num(v, 2) : ui.fix(v, step < 0.1 ? 2 : step < 1 ? 1 : 0)));
      let last = -99; if (angle) { const st = [1, 2, 5, 10, 15, 30, 45, 90].find((q) => ((x9 - x0) / q) * 46 <= W - l - r) || 90; for (let a = Math.ceil(x0 / st) * st; a <= x9 + 1e-9; a += st) svg.append(el('line', { class: 'grid', x1: X(a), x2: X(a), y1: t, y2: H - b }), el('text', { x: X(a), y: H - b + 16, 'text-anchor': 'middle' }, ui.num(a) + '°')); } else for (let d = Math.floor(Math.log10(x[0])); d <= Math.log10(x[x.length - 1]) + 1; d++) for (const m of [1, 2, 5]) { const f = m * Math.pow(10, d); if (f < x[0] * 0.9999 || f > x[x.length - 1] * 1.0001) continue; const px = X(f); svg.append(el('line', { class: 'grid', x1: px, x2: px, y1: t, y2: H - b })); if (px - last > 58) { svg.append(el('text', { x: px, y: H - b + 16, 'text-anchor': 'middle' }, ui.freq(f))); last = px; } }
      svg.append(el('text', { x: 2, y: 14 }, unit), el('text', { x: (l + W - r) / 2, y: H - 5, 'text-anchor': 'middle' }, label));
      for (const s of series) { let d = '', on = false; s.y.forEach((v, i) => { if (!isFinite(v)) { on = false; return; } d += (on ? 'L' : 'M') + X(x[i]).toFixed(1) + ' ' + Y(v).toFixed(1); on = true; }); const e = el('path', { class: 'ln', d }); e.style.stroke = s.color; if (s.dash) e.style.strokeDasharray = s.dash; svg.append(e); }
      if (mark != null) { const e = el('line', { class: 'mark', x1: X(mark), x2: X(mark), y1: t, y2: H - b }); svg.append(e); }
      const cross = el('line', { class: 'cross', y1: t, y2: H - b, visibility: 'hidden' }); svg.append(cross);
      const pop = h('div', { class: 'tip', hidden: true }), at = (e) => { const px = e.clientX - box.getBoundingClientRect().left, k0 = 0; let k = k0, best = Infinity; x.forEach((v, i) => { const q = Math.abs(X(v) - px); if (q < best) { best = q; k = i; } }); return k; };
      svg.addEventListener('pointermove', (e) => { const k = at(e), px = X(x[k]); cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible'); pop.hidden = false; pop.replaceChildren(...tip(k).map((q, i) => h('div', null, i ? q : h('b', null, q)))); pop.style.left = Math.min(W - pop.offsetWidth - 4, px + 10) + 'px'; pop.style.top = t + 4 + 'px'; });
      svg.addEventListener('pointerleave', () => { pop.hidden = true; cross.setAttribute('visibility', 'hidden'); }); if (pick) svg.addEventListener('click', (e) => pick(at(e)));
      box.replaceChildren(svg, key(series), pop);
    };
    new ResizeObserver(draw).observe(box); return box;
  };
})();
