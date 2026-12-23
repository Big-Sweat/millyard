/* The launcher's page: draws what the shell says is there (window.yard) and passes on what is pressed. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id), yard = window.yard, rows = new Map(); let now = null, asked = false, told = 0;
  const el = (tag, o, ...kids) => { const e = document.createElement(tag); for (const k in o || {}) { if (k === 'on') for (const n in o.on) e.addEventListener(n, o.on[n]); else if (k in e && k !== 'style') e[k] = o[k]; else e.setAttribute(k, o[k]); } e.append(...kids.filter((x) => x != null)); return e; };
  const size = (b) => (b >= 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB');
  const ago = (t) => { const m = Math.floor((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + (m === 1 ? ' minute ago' : ' minutes ago') : m < 1440 ? Math.floor(m / 60) + (m < 120 ? ' hour ago' : ' hours ago') : Math.floor(m / 1440) + (m < 2880 ? ' day ago' : ' days ago'); };

  function row(p) {
    const r = { root: el('section', { className: 'prog', 'aria-label': p.name }), pic: el('div', { className: 'pic' }), h: el('h2'), img: el('img', { alt: '', width: 46, height: 46 }), more: el('button', { type: 'button', className: 'more', 'aria-label': 'More for ' + p.name, 'aria-haspopup': 'menu', on: { click: () => menu(p.id, r.more) } }), about: el('p', { className: 'about' }), ver: el('p', { className: 'ver' }), err: el('p', { className: 'err', role: 'alert' }), act: el('div', { className: 'do' }), tools: el('div', { className: 'tools' }), key: '' };
    r.root.append(r.pic, el('div', { className: 'say' }, el('div', { className: 'name' }, r.img, r.h, r.more), r.about, r.ver, r.err, r.act, r.tools));
    r.more.innerHTML = '<svg width="18" height="4" aria-hidden="true"><circle cx="2" cy="2" r="2"/><circle cx="9" cy="2" r="2"/><circle cx="16" cy="2" r="2"/></svg>';
    if (p.color) r.root.style.setProperty('--own', p.color);
    r.img.src = 'icons/' + p.id + '.png'; r.img.onerror = () => { r.img.hidden = true; }; (window.pictures[p.id] || window.pictures.other)(r.pic); return r;
  }
  const button = (label, cls, fn) => el('button', { type: 'button', className: cls || '', on: { click: fn } }, label);
  /* a program takes a few seconds to show itself the first time, so say that the press was heard */
  function open(id, tool) {
    const r = rows.get(id), b = r.act.querySelector('.go'); if (r.wait) return; yard.open(id, tool); b.textContent = 'Opening…'; r.wait = setTimeout(() => { r.wait = 0; if (b.isConnected) b.textContent = 'Open'; }, 4000);
  }
  function draw(s) {
    if (asked && now && now.checking && !s.checking) { asked = false; if (!s.problem && !s.self && !s.programs.some((p) => p.update)) { told = Date.now() + 4000; setTimeout(() => draw(now), 4050); } }
    now = s; const list = $('list');
    for (const p of s.programs) {
      let r = rows.get(p.id); if (!r) { rows.set(p.id, (r = row(p))); list.append(r.root); }
      r.h.textContent = p.name; r.about.replaceChildren(...(p.question ? [el('b', {}, p.question), ' '] : []), p.about + '.'); r.more.hidden = !p.installed;
      r.ver.textContent = p.installed ? 'Version ' + p.installed + (p.update ? ', and ' + p.available + (p.here ? ' is ready to install' : ' is out') : '') : p.available ? 'Version ' + p.available + (p.here ? ', ready to install' : ', ' + size(p.download) + ' to download') : s.checking ? 'Looking it up…' : 'Not available to download yet';
      r.err.textContent = p.error; r.err.hidden = !p.error;
      const b = p.busy, key = JSON.stringify([p.installed, p.available, p.update, !!b, b && b.step]); // the buttons are only rebuilt when they change, so focus stays put
      if (key !== r.key) {
        const had = r.act.contains(document.activeElement); r.key = key; r.bar = null;
        if (b) { r.bar = el('div', { className: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Getting ' + p.name }, el('span'), el('i')); r.act.replaceChildren(r.bar, ...(b.step === 'download' ? [button('Cancel', '', () => yard.cancel(p.id))] : [])); }
        else if (p.installed) r.act.replaceChildren(button('Open', 'go', () => open(p.id)), ...(p.update ? [button('Update to ' + p.available, 'strong', () => yard.install(p.id))] : []));
        else { const i = button('Install', 'go', () => yard.install(p.id)); i.disabled = !p.available; r.act.replaceChildren(i); }
        r.tools.hidden = !p.installed || !p.tools.length || !!b; r.tools.replaceChildren('Open in', ...p.tools.map((t) => el('button', { type: 'button', className: 'link', title: t.about, on: { click: () => open(p.id, t.id) } }, t.name)));
        if (had) { const f = r.act.querySelector('button'); if (f) f.focus(); }
      }
      if (r.bar) { const n = b.total ? Math.min(100, Math.round((100 * b.done) / b.total)) : 0; r.bar.style.setProperty('--done', n + '%'); r.bar.setAttribute('aria-valuenow', n); r.bar.firstChild.textContent = b.step === 'unpack' ? 'Installing' : 'Downloading, ' + size(b.done) + ' of ' + size(b.total); }
    }
    for (const [id, r] of rows) if (!s.programs.some((p) => p.id === id)) { r.root.remove(); rows.delete(id); }
    const due = s.programs.filter((p) => p.update && !p.busy).length; $('all').hidden = due < 2; $('all').textContent = 'Update all ' + due;
    $('check').disabled = s.checking; $('check').textContent = s.checking ? 'Checking…' : told > Date.now() ? 'No updates' : 'Check for updates'; $('auto').checked = s.auto;
    const n = $('note'), say = (t, label, fn) => { n.hidden = !t; if (n.dataset.t !== t + label) { n.dataset.t = t + label; n.replaceChildren(t, ...(label ? [button(label, '', fn)] : [])); } };
    if (s.problem) say(s.problem + (s.programs.some((p) => p.installed) ? ' The programs you have still open.' : s.programs.some((p) => p.here) ? ' You can still install the programs below.' : ''), 'Try again', () => yard.check()); else if (s.self) say('Millyard ' + s.self.version + ' is out. You have ' + s.version + '.', 'Get it', () => yard.page('self')); else if (s.empty) say('No programs have been released yet.', 'See the project page', () => yard.page('home')); else say('', '');
    clock();
  }
  const clock = () => { if (now) $('when').textContent = 'Millyard ' + now.version + (now.checkedAt ? '. Checked for updates ' + ago(now.checkedAt) : '') + (now.used ? '. Programs take up ' + size(now.used) : '') + '.'; };

  /* the menu behind … */
  const box = $('menu'); let from = null;
  const shut = (back) => { if (box.hidden) return; box.hidden = true; if (back && from) from.focus(); from = null; };
  function menu(id, at) {
    if (from === at) return shut(true); const p = now.programs.find((q) => q.id === id), item = (t, f, c) => el('button', { type: 'button', role: 'menuitem', className: c || '', on: { click: f } }, t), go = (f) => () => { shut(true); f(); };
    box.replaceChildren(...(now.news ? [item('What’s new', go(() => yard.page('news')))] : []), item('Show its files', go(() => yard.folder(id))), ...(now.platform === 'win32' ? [p.shortcut ? item('Remove the desktop shortcut', go(() => yard.shortcut(id, false))) : item('Put a shortcut on the desktop', go(() => yard.shortcut(id, true)))] : []),
      item('Remove ' + p.name + '…', () => { box.replaceChildren(el('p', {}, 'Remove ' + p.name + '? Your projects stay on this computer.'), item('Remove', go(() => yard.remove(id)), 'bad'), item('Keep it', () => shut(true))); box.querySelector('button').focus(); }, 'bad'));
    from = at; box.hidden = false; const a = at.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight; box.style.left = Math.max(8, a.right - w) + 'px'; box.style.top = (a.bottom + h + 8 > innerHeight ? a.top - h - 4 : a.bottom + 4) + 'px'; box.querySelector('button').focus();
  }
  addEventListener('pointerdown', (e) => { if (!box.contains(e.target) && !(from && from.contains(e.target))) shut(false); }); addEventListener('blur', () => shut(false)); $('list').addEventListener('scroll', () => shut(false));
  addEventListener('keydown', (e) => { if (box.hidden) return; const b = [...box.querySelectorAll('button')], i = b.indexOf(document.activeElement); if (e.key === 'Escape') shut(true); else if (e.key === 'ArrowDown') b[(i + 1) % b.length].focus(); else if (e.key === 'ArrowUp') b[(i - 1 + b.length) % b.length].focus(); else return; e.preventDefault(); });

  $('check').addEventListener('click', () => { asked = true; told = 0; yard.check(); }); $('all').addEventListener('click', () => yard.updateAll()); $('page').addEventListener('click', () => yard.page('home')); $('auto').addEventListener('change', (e) => yard.auto(e.target.checked));
  yard.onState(draw); yard.state().then(draw); setInterval(clock, 3e4);
})();
