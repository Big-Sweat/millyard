/* Shared controls: TR.app.ui. Signatures are listed at the top of app-core.js. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui;

  const h = (ui.h = function (tag, at, ...kids) {
    const el = document.createElement(tag);
    for (const k in at || {}) {
      const v = at[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k === 'html') el.innerHTML = v; else if (k === 'style') el.style.cssText = v;
      else if (k === 'on') for (const e in v) el.addEventListener(e, v[e]);
      else if (k in el && typeof v !== 'string') el[k] = v; else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c); };
    kids.forEach(add);
    return el;
  });

  /* ---------- redraws that never pull an element out from under a press ---------- */
  let down = false; const waiting = new Map(); let frame = 0;
  addEventListener('pointerdown', () => { down = true; }, true);
  for (const e of ['pointerup', 'pointercancel', 'blur']) addEventListener(e, () => { if (down) { down = false; setTimeout(flush, 0); } }, true);
  function flush() { frame = 0; if (down) return; const list = [...waiting.values()]; waiting.clear(); for (const fn of list) try { fn(); } catch (e) { console.error(e); } }
  ui.later = function (key, fn) { waiting.set(key, fn); if (!frame) frame = document.hidden ? setTimeout(flush, 16) : requestAnimationFrame(flush); };

  /* ---------- buttons ---------- */
  ui.button = function (o) {
    const b = h('button', { type: 'button', class: 'btn' + (o.kind ? ' ' + o.kind : '') + (o.label ? '' : ' icon'), title: o.title, 'aria-label': o.label ? null : o.title, disabled: !!o.disabled, id: o.id }, o.icon ? ui.icon(o.icon) : null, o.label ? h('span', null, o.label) : null, o.menu && o.label ? ((i) => (i.classList.add('caret'), i))(ui.icon('caret')) : null);
    if (o.pressed != null) b.setAttribute('aria-pressed', !!o.pressed);
    if (o.menu) { b.setAttribute('aria-haspopup', 'menu'); b.addEventListener('click', (e) => { e.stopPropagation(); if (b.dataset.open) return; b.dataset.open = 1; ui.menu(b, typeof o.menu === 'function' ? o.menu() : o.menu, () => setTimeout(() => delete b.dataset.open, 120)); }); }
    else if (o.onClick) b.addEventListener('click', o.onClick);
    return b;
  };

  /* ---------- menus ---------- */
  let openMenu = null;
  ui.menu = function (at, items, onClose) {
    if (openMenu) openMenu();
    const from = document.activeElement, el = h('div', { class: 'menu', role: 'menu' });
    const close = (back) => { if (openMenu !== close) return; openMenu = null; el.remove(); removeEventListener('pointerdown', away, true); removeEventListener('resize', close); if (back === true && from && from.isConnected) from.focus(); if (onClose) onClose(); };
    const away = (e) => { if (!el.contains(e.target)) close(); };
    for (const it of items) {
      if (!it) continue;
      if (it === '-') { if (el.lastChild && el.lastChild.tagName !== 'HR') el.append(h('hr')); continue; }
      if (it.head) { el.append(h('div', { class: 'h' }, it.head)); continue; }
      el.append(h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : null, disabled: !!it.disabled, title: it.title, on: { click: () => { close(true); if (it.onClick) it.onClick(); } } },
        it.checked != null ? h('span', { style: 'width:16px;flex:none;display:flex' }, it.checked ? ui.icon('check') : null) : it.icon ? ui.icon(it.icon) : null, h('span', null, it.label, it.desc ? h('span', { class: 'd' }, it.desc) : null), it.hint ? h('span', { class: 'k hint' }, it.hint) : null, it.key ? h('span', { class: 'k' }, it.key) : null));
    }
    if (el.lastChild && el.lastChild.tagName === 'HR') el.lastChild.remove();
    document.body.append(el);
    const r = at.getBoundingClientRect ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y }, w = el.offsetWidth, ht = el.offsetHeight;
    let x = r.left, y = r.bottom + 3;
    if (x + w > innerWidth - 8) x = Math.max(8, r.right - w);
    if (y + ht > innerHeight - 8) y = r.top - ht - 3 > 8 ? r.top - ht - 3 : Math.max(8, innerHeight - 8 - ht);
    el.style.left = Math.max(8, x) + 'px'; el.style.top = y + 'px';
    el.addEventListener('keydown', (e) => {
      const b = [...el.querySelectorAll('button:not(:disabled)')], i = b.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') b[(i + 1) % b.length].focus(); else if (e.key === 'ArrowUp') b[(i - 1 + b.length) % b.length].focus(); else if (e.key === 'Escape' || e.key === 'Tab') close(true);
      else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey) { const t = b.slice(i + 1).concat(b.slice(0, i + 1)).find((q) => q.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase())); if (t) t.focus(); } else return;
      e.preventDefault(); e.stopPropagation();
    });
    openMenu = close;
    setTimeout(() => { addEventListener('pointerdown', away, true); addEventListener('resize', close); }, 0);
    const f = el.querySelector('button:not(:disabled)'); if (f) f.focus({ preventScroll: true });
    return close;
  };

  /* ---------- dialogs ---------- */
  ui.dialog = function (o) {
    const from = document.activeElement, body = h('div', { class: 'body' }, o.body), veil = h('div', { class: 'veil' });
    let shut = false;
    const close = () => { if (shut) return; shut = true; veil.remove(); if (from && from.isConnected) from.focus({ preventScroll: true }); if (o.onClose) o.onClose(); };
    const el = h('div', { class: 'dlg' + (o.wide ? ' wide' : '') + (o.full ? ' full' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title },
      h('div', { class: 'head' }, h('h2', null, o.title), o.tools || null, ui.button({ icon: 'close', kind: 'quiet', title: 'Close', onClick: close })), body,
      o.actions && o.actions.length ? h('div', { class: 'foot' }, o.actions.map((a) => ui.button({ ...a, onClick: async () => { try { if (!a.onClick || (await a.onClick(api)) !== false) close(); } catch (e) { app.error(e); } } }))) : null);
    const api = { el, body, close };
    veil.append(el);
    veil.addEventListener('pointerdown', (e) => { if (e.target === veil) close(); });
    veil.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') { const f = [...el.querySelectorAll('button:not(:disabled),input:not(:disabled),select,textarea,a[href],[tabindex="0"]')].filter((q) => q.offsetParent); if (!f.length) return; const a = f[0], z = f[f.length - 1]; if (e.shiftKey && document.activeElement === a) { z.focus(); e.preventDefault(); } else if (!e.shiftKey && document.activeElement === z) { a.focus(); e.preventDefault(); } }
    });
    document.body.append(veil);
    const first = body.querySelector('[autofocus],input,select,textarea') || el.querySelector('.foot .primary') || el;
    el.tabIndex = -1; if (first) first.focus({ preventScroll: true });
    return api;
  };
  ui.confirm = (text, o) => new Promise((res) => { let v = false; ui.dialog({ title: (o && o.title) || 'Are you sure?', body: h('p', null, text), actions: [{ label: 'Cancel' }, { label: (o && o.ok) || 'OK', kind: 'primary', onClick: () => { v = true; } }], onClose: () => res(v) }); });
  ui.ask = (text, value, o) => new Promise((res) => {
    let v = null; const inp = h('input', { class: 'in', value: value || '', 'aria-label': text });
    const d = ui.dialog({ title: text, body: inp, actions: [{ label: 'Cancel' }, { label: (o && o.ok) || 'Save', kind: 'primary', onClick: () => { v = inp.value; } }], onClose: () => res(v) });
    inp.select(); inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { v = inp.value; d.close(); } });
  });

  /* ---------- short messages ---------- */
  let toasts = null;
  app.say = function (text, level, o) {
    if (!toasts) { toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toasts); }
    o = o || {};
    const el = h('div', { class: 'toast' + (level === 'bad' ? ' bad' : '') }, h('span', { class: 'grow' }, text), o.action ? h('button', { class: 'act', type: 'button', on: { click: () => { el.remove(); o.onAction(); } } }, o.action) : null, h('button', { class: 'x', type: 'button', 'aria-label': 'Dismiss', on: { click: () => el.remove() } }, ui.icon('close')));
    for (const t of [...toasts.children]) if (t.textContent === el.textContent) t.remove();
    toasts.append(el); while (toasts.children.length > 3) toasts.firstChild.remove();
    setTimeout(() => el.remove(), o.time || (level === 'bad' ? 9000 : 3500));
    app.emit('say', { text, level: level || 'info' });
    return el;
  };

  /* ---------- small controls ---------- */
  ui.segmented = function (o) {
    const el = h('div', { class: 'seg', role: 'group', 'aria-label': o.label });
    let v = o.value;
    const draw = () => { for (const b of el.children) b.setAttribute('aria-pressed', b.dataset.v === String(v)); };
    for (const [val, label, icon] of o.options) el.append(h('button', { type: 'button', 'data-v': String(val), title: icon && !label ? val : null, on: { click: () => { if (v === val) return; v = val; draw(); o.onChange(val); } } }, icon ? ui.icon(icon) : null, label));
    el.set = (x) => { v = x; draw(); }; draw();
    return el;
  };
  ui.select = function (o) {
    const s = h('select', { class: 'sel', 'aria-label': o.label, id: o.id });
    s.setOptions = (opts, v) => { s.replaceChildren(...opts.map(([val, label]) => h('option', { value: String(val) }, label))); s.set(v); };
    s.set = (v) => { s.value = v == null ? '' : String(v); if (s.selectedIndex < 0 && s.options.length) s.selectedIndex = 0; };
    s.setOptions(o.options, o.value);
    s.addEventListener('change', () => { const hit = s.opts.find((q) => String(q[0]) === s.value); o.onChange(hit ? hit[0] : s.value); });
    s.opts = o.options;
    const set = s.setOptions; s.setOptions = (opts, v) => { s.opts = opts; set(opts, v); };
    return s;
  };
  ui.toggle = function (o) { const i = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !!o.value, 'aria-label': o.label, on: { change: () => o.onChange(i.checked) } }); i.set = (v) => { i.checked = !!v; }; return i; };
  ui.progress = () => { const i = h('i'), el = h('div', { class: 'progress', role: 'progressbar' }, i); el.set = (p) => { i.style.width = Math.round(Math.max(0, Math.min(1, p || 0)) * 100) + '%'; }; return el; };
  ui.empty = (text, b) => h('div', { class: 'empty' }, h('p', null, text), b ? ui.button(b) : null);
  ui.panel = function (o) {
    const t = h('h2', null, o.title), body = h('div', { class: 'body' }, o.body);
    const el = h('section', { class: 'panel', 'aria-label': o.title }, h('div', { class: 'head' }, t, o.actions), body, o.foot ? h('div', { class: 'foot' }, o.foot) : null);
    el.body = body; el.setTitle = (x) => { t.textContent = x; el.setAttribute('aria-label', x); };
    return el;
  };

  /* a number box with its unit; set(v) takes SI. o: {value, q, onChange(v), empty:'text shown for null', min, max, int, id, label} */
  ui.num = function (o) {
    const inp = h('input', { class: 'in', type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, 'aria-label': o.label, id: o.id, placeholder: o.empty || '' }), u = h('span', { class: 'u' });
    const el = h('span', { class: 'num' }, inp, u); let val = o.value;
    const show = () => { inp.value = val == null ? '' : o.digits ? app.editText(+(+val).toPrecision(o.digits), o.q) : app.editText(val, o.q); const t = app.unit(o.q); u.textContent = val == null && o.empty ? '' : t; el.style.setProperty('--uw', t ? Math.min(90, t.length * 6.6 + 2) + 'px' : '0px'); inp.classList.remove('err'); };
    const commit = () => {
      const s = inp.value.trim(); let v;
      try {
        if (!s) { if (o.empty == null) TR.fail('Type a number.'); v = null; }
        else { v = app.parse(s, o.q); if (o.int) { if (Math.abs(v - Math.round(v)) > 1e-9) TR.fail('This must be a whole number.'); v = Math.round(v); } if (o.min != null && v < o.min) TR.fail('The smallest value is ' + app.fmt(o.min, o.q) + '.'); if (o.max != null && v > o.max) TR.fail('The largest value is ' + app.fmt(o.max, o.q) + '.'); }
      } catch (e) { inp.classList.add('err'); if (o.onError) o.onError(e.message); return; }
      if (o.onError) o.onError(null);
      const old = val; if (val != null && v != null && Math.abs(v - val) <= 1e-9 * Math.abs(val)) v = val;
      val = v; show(); if (v !== old) o.onChange(v);
    };
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); inp.select(); } else if (e.key === 'Escape' && inp.classList.contains('err')) { show(); if (o.onError) o.onError(null); e.stopPropagation(); } });
    inp.addEventListener('focus', () => setTimeout(() => { if (document.activeElement === inp) inp.select(); }, 0));
    el.set = (v) => { val = v; if (document.activeElement !== inp || !inp.classList.contains('err')) show(); };
    el.input = inp; show();
    return el;
  };

  /* ---------- schema fields ---------- */
  const sectionSizes = { circ: ['Radius'], pipe: ['Outer radius', 'Wall'], rect: ['Width', 'Height'], box: ['Width', 'Height', 'Wall'], I: ['Width', 'Height', 'Web', 'Flange'], C: ['Width', 'Height', 'Web', 'Flange'], T: ['Width', 'Height', 'Web', 'Flange'], L: ['Width', 'Height', 'Thickness'], user: [['Area', 'area'], ['Iyy', 'inertia'], ['Izz', 'inertia'], ['J', 'inertia']] };
  ui.sectionSizes = sectionSizes;
  /* section sizes are stored one per row, [[w],[h],...]; a single row [[w,h,...]] from an older file reads the same */
  ui.sizes = (d) => (!d || !d.length ? [] : d.length === 1 && Array.isArray(d[0]) && d[0].length > 1 ? d[0].slice() : d.map((r) => (Array.isArray(r) ? r[0] : r)));
  let fid = 0;
  /* the value kinds a load box can hold */
  const kindOf = (v) => (v && v.tab ? 'tab' : v && v.fn != null ? 'fn' : 'num');

  ui.field = function (def, obj, onChange, ctx) {
    ctx = ctx || {};
    const id = 'f' + ++fid, k = def.k, set = (v) => { onChange(k, v); };
    const err = h('div', { class: 'err', hidden: true }), known = ctx.scope && globalThis.TR.analyze && globalThis.TR.analyze.sw ? globalThis.TR.analyze.sw.knownText('field.' + def.k) : '', lab = h('label', { for: id, title: [def.tip, known].filter(Boolean).join(' ') || null }, def.label), ctl = h('div', { class: 'ctl' });
    const el = h('div', { class: 'field', 'data-k': k }, lab, ctl, err);
    const onError = (m) => { err.textContent = m || ''; err.hidden = !m; };
    const unitQ = () => def.q || 'none';
    const refs = () => {
      const d = app.doc;
      if (def.of === 'coords') return [['global', 'Global'], ...d.coords.map((c) => [c.id, c.name])];
      if (def.of === 'materials') return d.materials.map((m) => [m.id, m.name]);
      if (def.of === 'connections') return [...(def.d === 'all' ? [['all', 'All contacts']] : [['', 'Choose…']]), ...d.connections.filter((c) => c.kind === 'contact').map((c) => [c.id, c.name])];
      if (def.of === 'loads') { const g = ctx.analysis ? ctx.analysis.loads.filter((l) => S.load[l.kind] && (S.load[l.kind].group === 'Supports' || ['temp', 'convection', 'radiation', 'remoteDisp'].includes(l.kind))) : []; return [['', 'Choose…'], ...g.map((l) => [l.id, l.name])]; }
      return [['', 'None']];
    };
    const options = () => def.opts === 'sets' ? [['last', ctx.sets && ctx.sets.length > 1 ? 'Last (' + ctx.sets[ctx.sets.length - 1][1] + ')' : 'Last'], ['max', 'Largest over all'], ...(ctx.sets || [])] : def.opts === 'fields' ? S.fields[ctx.phys || 'struct'].map((f) => [f[0], f[1]]) : def.opts;
    let v = obj[k], update = () => {};

    if (def.t === 'num' || def.t === 'int') {
      const canVary = def.load || def.tdep, against = def.tdep ? 'temp' : ctx.owner && ctx.owner.type === 'harmonic' ? 'freq' : 'time';
      const mode = canVary ? kindOf(v) : 'num';
      const swap = canVary && ui.button({ icon: mode === 'tab' ? 'table' : mode === 'fn' ? 'formula' : 'caret', kind: 'quiet', title: 'Enter as a number, table or formula', menu: () => [
        def.free ? { label: 'Free', desc: 'Not held in this direction', checked: v == null, onClick: () => set(null) } : null,
        { label: 'Single value', checked: v != null && kindOf(v) === 'num', onClick: () => set(kindOf(v) === 'tab' ? (v.tab[v.tab.length - 1] || [0, 0])[1] : typeof v === 'number' ? v : 0) },
        { label: 'Table against ' + { temp: 'temperature', freq: 'frequency', time: 'time' }[against], checked: kindOf(v) === 'tab', onClick: () => { const n = typeof v === 'number' ? v : 0; set({ tab: against === 'temp' ? [[293.15, n], [573.15, n]] : against === 'freq' ? [[0, n], [1000, n]] : [[0, 0], [1, n]] }); } },
        def.load ? { label: 'Formula', desc: 'Of x, y, z and time', checked: kindOf(v) === 'fn', onClick: () => set({ fn: String(typeof v === 'number' ? v : 0) }) } : null
      ] });
      if (swap) swap.classList.add('fix');
      if (mode === 'num') {
        const box = ui.num({ value: v, q: unitQ(), id, label: def.label, int: def.t === 'int', min: def.min, max: def.max, empty: def.free ? 'Free' : def.d === null ? 'From material' : null, onChange: set, onError });
        ctl.append(box); if (swap) ctl.append(swap);
        update = (x) => box.set(x);
      } else if (mode === 'tab') {
        el.classList.add('wide');
        const cols = [{ label: { temp: 'Temperature', freq: 'Frequency', time: 'Time' }[against], q: against }, { label: def.label, q: unitQ() }];
        const t = ui.table({ cols, rows: v.tab, edit: true, add: true, height: 170, onChange: (rows) => set({ tab: rows }) }), c = ui.chart({ height: 110, x: { q: against, label: cols[0].label }, y: { q: unitQ() }, series: [{ name: def.label, pts: v.tab, dots: true }] });
        ctl.style.cssText = 'display:grid;gap:8px'; lab.style.cssText = 'display:flex;justify-content:space-between;align-items:center'; lab.append(swap); ctl.append(t, c);
        update = (x) => { t.set({ rows: x.tab }); c.set({ series: [{ name: def.label, pts: x.tab, dots: true }] }); };
      } else {
        const inp = h('input', { class: 'in', id, value: v.fn, spellcheck: false, autocomplete: 'off' });
        const go = () => { try { const n = TR.compileFn(inp.value)(0.01, 0.01, 0.01, 1, 1, 300); if (typeof n !== 'number') throw Error('That formula gives no number.'); onError(null); inp.classList.remove('err'); set({ fn: inp.value }); } catch (e) { onError(/^“|formula/.test(e.message) ? e.message : 'That formula isn’t complete. Check the brackets and signs.'); inp.classList.add('err'); } };
        inp.addEventListener('change', go); el.classList.add('wide'); lab.style.cssText = 'display:flex;justify-content:space-between;align-items:center'; lab.append(swap); ctl.append(inp);
        el.append(h('div', { class: 'hint' }, 'Uses x y z in metres and time in seconds. The answer is in ' + (TR.unit(unitQ(), 'm')[0].replace('°C', 'K') || 'plain numbers') + '. Example: 1e5*(1+sin(20*x))'));
        update = (x) => { if (document.activeElement !== inp) inp.value = x.fn; };
      }
    } else if (def.t === 'bool') {
      const t = ui.toggle({ value: v, label: def.label, onChange: set }); t.id = id; ctl.append(h('span', { class: 'grow' }), t); update = t.set;
    } else if (def.t === 'opt' || def.t === 'ref') {
      const s = ui.select({ id, options: def.t === 'ref' ? refs() : options(), value: v, onChange: (x) => set(x === '' ? null : x) }); ctl.append(s);
      update = (x) => { const o = def.t === 'ref' ? refs() : options(); if (JSON.stringify(o) !== JSON.stringify(s.opts)) s.setOptions(o, x); else s.set(x); };
      if (def.of === 'materials' && ctx.editMaterial) ctl.append(ui.button({ icon: 'edit', kind: 'quiet', title: 'Open the material', onClick: () => ctx.editMaterial(obj[k]) }));
    } else if (def.t === 'text') {
      const inp = h('input', { class: 'in', id, value: v || '', spellcheck: false, on: { change: () => { const t = inp.value.trim(); if (!t && k === 'name') { inp.value = v; return; } set(t); } } }); ctl.append(inp); update = (x) => { v = x; if (document.activeElement !== inp) inp.value = x || ''; };
    } else if (def.t === 'color') {
      const inp = h('input', { type: 'color', id, value: v || '#9aa5a8', style: 'width:44px;flex:none;height:var(--row);padding:2px;border:1px solid var(--line2);border-radius:var(--r);background:var(--field)', on: { change: () => set(inp.value) } }); ctl.append(h('span', { class: 'grow' }), inp); update = (x) => { inp.value = x; };
    } else if (def.t === 'vec') {
      el.classList.add('wide'); lab.style.cssText = 'display:flex;justify-content:space-between;align-items:center;min-height:24px'; lab.removeAttribute('for');
      const tools = h('span', { style: 'display:flex;gap:2px;margin:-3px 0' });
      const nullable = def.d === null || v == null;
      if (def.dir) tools.append(ui.button({ label: 'Along', kind: 'quiet', menu: () => [...[['+X', [1, 0, 0]], ['−X', [-1, 0, 0]], ['+Y', [0, 1, 0]], ['−Y', [0, -1, 0]], ['+Z', [0, 0, 1]], ['−Z', [0, 0, -1]]].map(([label, d]) => ({ label, onClick: () => set(d) })), '-', { label: 'Reverse', disabled: !v, onClick: () => set(obj[k].map((q) => (q ? -q : 0))) }, ctx.point ? { label: 'From geometry…', desc: 'Pick a face or edge', icon: 'pick', onClick: () => ctx.point(def, set) } : null, def.d === null ? { label: 'Automatic', onClick: () => set(null) } : null] }));
      else if (def.point && ctx.point) tools.append(ui.button({ icon: 'pick', kind: 'quiet', label: 'Pick', title: 'Pick a point on the model', onClick: () => ctx.point(def, set) }));
      if (def.point && def.d === null) tools.append(ui.button({ label: 'Automatic', kind: 'quiet', disabled: v == null, onClick: () => set(null) }));
      lab.append(tools);
      const box = h('div', { class: 'vec' }), boxes = [0, 1, 2].map((i) => ui.num({ value: v ? v[i] : null, q: def.dir ? 'none' : unitQ(), label: def.label + ' ' + 'XYZ'[i], empty: nullable || !v ? 'XYZ'[i] : null, onError, onChange: (x) => { const n = (obj[k] || [0, 0, 0]).slice(); n[i] = x || 0; if (def.dir && !n[0] && !n[1] && !n[2]) { onError('A direction needs at least one number that isn’t 0.'); return; } set(n); } }));
      boxes.forEach((b) => { b.style.setProperty('--uw', '0px'); b.querySelector('.u').remove(); box.append(b); }); ctl.append(box);
      if (def.q && !def.dir) lab.firstChild.textContent = def.label + ' (' + app.unit(def.q) + ')';
      update = (x) => boxes.forEach((b, i) => { b.set(x ? x[i] : null); b.style.setProperty('--uw', '0px'); });
    } else if (def.t === 'table') {
      el.classList.add('wide'); lab.removeAttribute('for');
      let cols = def.cols; const one = def.one || k === 'dims';
      if (k === 'dims' && sectionSizes[obj.sec]) cols = sectionSizes[obj.sec].map((c) => (Array.isArray(c) ? c : [c, 'length']));
      const fix = (rows) => (k === 'dims' ? [cols.map((_, i) => ui.sizes(rows)[i] || (cols[i][1] === 'length' ? [0.05, 0.1, 0.005, 0.008][i] : 0))] : rows || []);
      if (one) { // one row reads better as named boxes
        if (!v && def.d === null) { ctl.append(ui.button({ label: 'Set values', onClick: () => set([cols.map((c) => (c[1] === 'stress' ? 1e10 : 0.3))]) })); el.classList.remove('wide'); }
        else {
          const row = fix(v)[0], boxes = cols.map((c, i) => ui.num({ value: row[i] || 0, q: c[1], label: c[0], onError, onChange: (x) => { const r = fix(obj[k])[0].slice(); r[i] = x; set(k === 'dims' ? r.map((q) => [q]) : [r]); } }));
          ctl.style.cssText = 'display:grid;gap:5px'; cols.forEach((c, i) => ctl.append(h('div', { class: 'field', style: 'padding-left:10px' }, h('span', { class: 'lab' }, c[0]), boxes[i])));
          if (def.d === null) { lab.style.cssText = 'display:flex;justify-content:space-between;align-items:center'; lab.append(ui.button({ label: 'Remove', kind: 'quiet', onClick: () => set(null) })); }
          update = (x) => { const r = fix(x)[0]; boxes.forEach((b, i) => b.set(r[i])); };
        }
      } else {
        const t = ui.table({ cols: cols.map((c) => ({ label: c[0], q: c[1] })), rows: v || [], edit: true, add: true, height: 200, onChange: (rows) => set(rows.length ? rows : null) }); ctl.style.cssText = 'display:grid;gap:8px'; ctl.append(t); let c = null;
        const curve = cols.length === 2 && !/pts|members|nodes/.test(k), log = /^(sn|tab)$/.test(k) && k !== 'x';
        const pts = (r) => (k === 'curve' || !log ? r || [] : (r || []).filter((q) => q[0] > 0 && q[1] > 0));
        if (curve) { c = ui.chart({ height: 120, x: { q: cols[0][1], log, label: cols[0][0] }, y: { q: cols[1][1], log }, series: [{ name: cols[1][0], pts: pts(v), dots: true }] }); c.hidden = !(v && v.length > 1); ctl.append(c); }
        update = (x) => { t.set({ rows: x || [] }); if (c) { c.hidden = !(x && x.length > 1); c.set({ series: [{ name: cols[1][0], pts: pts(x), dots: true }] }); } };
      }
    } else if (def.t === 'scope') {
      el.classList.add('wide'); lab.removeAttribute('for');
      const chip = h('button', { type: 'button', class: 'btn grow1', style: 'justify-content:flex-start;overflow:hidden' }), text = h('span', { class: 'clip' }); chip.append(ui.icon('pick'), text);
      const paint = (x) => { const sc = x === undefined ? obj[k] : x; text.textContent = app.scopeText(sc); chip.style.color = sc ? '' : 'var(--accent)'; chip.title = 'Pick on the model: ' + def.allow.split(' ').map((q) => ({ vertex: 'vertices', body: 'bodies' }[q] || q + 's')).join(', '); };
      const more = ui.button({ icon: 'caret', kind: 'quiet', title: 'Other ways to choose', menu: () => {
        const named = app.doc.named.filter((n) => n.scope && def.allow.includes(n.scope.kind));
        return [ctx.scope ? { label: 'Use what is selected now', icon: 'check', onClick: () => { const sc = ctx.scope.apply(def); if (sc) set(sc); } } : null, def.allow.includes('body') ? { label: 'All bodies', icon: 'solid', onClick: () => set({ kind: 'all' }) } : null, named.length ? { head: 'Named selections' } : null, ...named.map((n) => ({ label: n.name, icon: 'named', onClick: () => set({ kind: 'named', id: n.id }) })), '-', { label: 'Clear', icon: 'close', disabled: !obj[k], onClick: () => set(null) }];
      } });
      if (ctx.scope) chip.addEventListener('click', () => ctx.scope.start(def, el, set)); else chip.addEventListener('click', () => more.click());
      ctl.append(chip, more); paint(v); update = paint;
    } else return h('div');
    if (def.tip) el.append(h('div', { class: 'hint' }, def.tip));
    el.update = (x) => { v = x; update(x); };
    el.def = def;
    return el;
  };

  /* A form that updates in place when it can, so typing and tabbing are never interrupted. el.refresh(obj, ctx) after a change. */
  ui.fields = function (defs, obj, onChange, ctx) {
    const el = h('div', { class: 'fields' }); let shape = null;
    const order = [...new Set(defs.map((d) => d.group || ''))], ranked = order.flatMap((g) => defs.filter((d) => (d.group || '') === g)); // a group stays together even when the schema lists its fields apart
    const shown = (o, c) => ranked.filter((d) => !d.show || d.show(o, c && c.owner));
    const sig = (o, c) => app.units + '|' + shown(o, c).map((d) => { const v = o[d.k]; return d.k + (d.load || d.tdep ? kindOf(v) : d.t === 'vec' || d.one ? (v ? 1 : 0) : d.k === 'dims' ? o.sec : ''); }).join();
    let cur = obj, cc = ctx;
    const change = (k, v) => onChange(k, v);
    const proxy = new Proxy({}, { get: (_, k) => cur[k], has: (_, k) => k in cur }); // controls always read the newest object
    const draw = () => {
      const a = document.activeElement, had = el.contains(a) && a.closest('[data-k]'), idx = had ? [...had.querySelectorAll('input,select,button')].indexOf(a) : -1, key = had && had.dataset.k;
      el.replaceChildren(); let g = null;
      for (const d of shown(cur, cc)) { if (d.group && d.group !== g) { g = d.group; el.append(h('div', { class: 'group' }, g)); } el.append(ui.field(d, proxy, change, cc)); }
      if (key) { const f = el.querySelector('[data-k="' + key + '"]'); const t = f && (f.querySelectorAll('input,select,button')[idx] || f.querySelector('input,select,button')); if (t) t.focus({ preventScroll: true }); }
    };
    el.refresh = (o, c) => { cur = o; if (c) cc = c; const s = sig(o, cc); if (s !== shape) { shape = s; draw(); } else for (const f of el.children) if (f.update) f.update(o[f.def.k]); };
    el.refresh(obj, ctx);
    return el;
  };
})();
