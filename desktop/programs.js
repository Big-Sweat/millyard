/* The launcher's work behind the window: which programs there are, which are installed, getting new ones, starting them, removing them.

   Programs come from this project's GitHub releases. A release that has a catalog.json lists its packages: { format:1, version, shell, apps:[{ id, name, about, tools, version, file, size, sha256 }] }.
   The installer carries a copy of the packages too (o.bundled), so the first install works without the internet and before anything is released.
   A package is a zip of the program's own files. It runs inside this shell, so it needs none of its own.

   On disk, under the launcher's data folder:   programs/<id>/<version>/…   programs/<id>/current.json   data/<id>/ (the program's own settings and saved work, which Remove leaves alone) */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), { spawn } = require('child_process'), zip = require('./zip');
const SHELL = 1; // goes up when packages start to need something an older launcher doesn't have
const REPO = 'Big-Sweat/millyard', PAGE = 'https://github.com/' + REPO, API = 'https://api.github.com/repos/' + REPO + '/releases?per_page=20', FILES = PAGE + '/releases/download/';
const okId = (s) => /^[a-z][a-z0-9-]{1,30}$/.test(s), okVersion = (s) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(s), okFile = (s) => /^[\w.-]{1,120}$/.test(s) && !s.startsWith('.');
/* 0.10.0 is newer than 0.9.1, 1.0.0 than 1.0.0-test.12, and that than 1.0.0-test.9 */
const newer = (a, b) => { const p = (v) => { const [n, t] = v.split(/-(.*)/s); return [...n.split('.').map(Number), t || '']; }, x = p(a), y = p(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return x[3] !== y[3] && (!x[3] || (!!y[3] && x[3].localeCompare(y[3], 'en', { numeric: true }) > 0)); };
const plain = (m) => Object.assign(Error(m), { plain: true });
const read = (f, no) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return no; } };
const weigh = (d) => { let n = 0; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); n += e.isDirectory() ? weigh(f) : fs.statSync(f).size; } return n; };

exports.SHELL = SHELL; exports.PAGE = PAGE;
/* the folder of an installed program, or null */
exports.where = function (base, id) {
  if (!okId(id)) return null; const c = read(path.join(base, 'programs', id, 'current.json'), null), d = c && okVersion(c.version) ? path.join(base, 'programs', id, c.version) : null;
  return d && fs.existsSync(path.join(d, 'shell.json')) ? d : null;
};
/* an .ico is a small header in front of a png */
exports.ico = function (png) { const h = Buffer.alloc(22); h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4); h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12); h.writeUInt32LE(png.length, 14); h.writeUInt32LE(22, 18); return Buffer.concat([h, png]); };

exports.Programs = class {
  /* o: { electron, base, builtIn: apps.json, bundled: folder of packages that came with the launcher, source: a folder to use in place of GitHub (tests only), tell: called when something changed } */
  constructor(o) {
    Object.assign(this, o); this.dir = path.join(this.base, 'programs'); this.busy = new Map(); this.errors = new Map(); this.release = null; this.checkedAt = 0; this.checking = false; this.problem = '';
    fs.mkdirSync(this.dir, { recursive: true }); this.tidy();
    const seen = read(path.join(this.base, 'catalog.json'), null); if (seen && seen.catalog) this.release = seen; if (seen) this.checkedAt = seen.at || 0; this.release = this.best(this.release);
  }
  sort(c) { return c.apps.filter((a) => okId(a.id) && okVersion(a.version) && okFile(a.file) && /^[0-9a-f]{64}$/.test(a.sha256)); }
  /* the release found on GitHub, or the copy that came with the launcher when that is the only one or at least as new: it needs no download */
  best(r) {
    const c = this.bundled ? read(path.join(this.bundled, 'catalog.json'), null) : null; if (!c || c.format !== 1 || !okVersion(c.version) || !Array.isArray(c.apps) || (r && newer(r.catalog.version, c.version))) return r;
    return { catalog: Object.assign(c, { apps: this.sort(c).map((a) => Object.assign(a, { local: path.join(this.bundled, a.file) })).filter((a) => fs.existsSync(a.local)) }), page: r && r.catalog.version === c.version ? r.page : '', own: true };
  }
  /* leftovers of stopped downloads, and older versions that were still running when they were replaced */
  tidy() {
    for (const id of fs.readdirSync(this.dir)) {
      const d = path.join(this.dir, id), c = read(path.join(d, 'current.json'), null); if (!fs.statSync(d).isDirectory()) continue;
      for (const f of fs.readdirSync(d)) if (!c || (f !== 'current.json' && f !== c.version)) try { fs.rmSync(path.join(d, f), { recursive: true, force: true }); } catch (e) { /* in use: next time */ }
      if (!c) try { fs.rmdirSync(d); } catch (e) { /* next time */ }
    }
  }
  installed(id) { const d = exports.where(this.base, id); return d ? { dir: d, version: path.basename(d), info: read(path.join(d, 'shell.json'), {}) } : null; }
  offer(id) { const c = this.release && this.release.catalog; return (c && c.apps.find((a) => a.id === id)) || null; }

  state() {
    const { app } = this.electron, c = this.release && this.release.catalog, ids = new Set([...Object.keys(this.builtIn), ...(c ? c.apps.map((a) => a.id) : []), ...fs.readdirSync(this.dir).filter((d) => this.installed(d))]); let used = 0;
    const programs = [...ids].filter((id) => okId(id) && !(this.builtIn[id] && this.builtIn[id].launcher)).map((id) => {
      const have = this.installed(id), offer = this.offer(id), m = Object.assign({}, this.builtIn[id], offer, have && have.info), b = this.busy.get(id); let size = 0; if (have) { size = this.weights && this.weights[have.dir]; if (!size) { size = weigh(have.dir); (this.weights = this.weights || {})[have.dir] = size; } used += size; }
      return { id, name: m.name, about: m.about, question: m.question || '', color: m.color || '', tools: m.tools || [], installed: have ? have.version : null, available: offer ? offer.version : null, update: !!(have && offer && newer(offer.version, have.version)), download: offer ? offer.size : 0, here: !!(offer && offer.local), disk: size,
        busy: b ? { done: b.done, total: b.total, step: b.step } : null, error: this.errors.get(id) || '', shortcut: !!have && this.shortcuts(id).desk.some((f) => fs.existsSync(f)) };
    });
    const mine = app.getVersion();
    return { version: mine, platform: process.platform, page: PAGE, news: !!(this.release && this.release.page), checkedAt: this.checkedAt, checking: this.checking, problem: this.problem, empty: !!this.checkedAt && !c, used, programs, self: c && !this.release.own && newer(c.version, mine) ? { version: c.version, page: this.release.page } : null, auto: read(path.join(this.base, 'settings.json'), {}).auto !== false };
  }
  changed() { if (this.tell) this.tell(this.state()); }

  /* ---------- finding out what there is ---------- */
  async get(url, o) {
    if (this.source) return fs.readFileSync(path.join(this.source, path.basename(url)));
    let r; try { r = await this.electron.net.fetch(url, Object.assign({ headers: { accept: 'application/octet-stream, application/vnd.github+json, application/json' }, cache: 'no-store' }, o)); } catch (e) { if (e.name === 'AbortError') throw e; throw plain('Couldn’t reach GitHub. Check the internet connection.'); }
    if (r.status === 403 || r.status === 429) throw plain('Too many requests to GitHub from this network. Try again in an hour.'); if (!r.ok) throw plain('GitHub answered with an error (' + r.status + '). Try again later.'); return o && o.raw ? r : Buffer.from(await r.arrayBuffer());
  }
  async check() {
    if (this.checking) return; this.checking = true; this.problem = ''; this.changed();
    try {
      let list; if (this.source) list = [{ tag_name: 'v0', html_url: PAGE, assets: [{ name: 'catalog.json', browser_download_url: FILES + 'v0/catalog.json' }] }]; else list = JSON.parse(await this.get(API));
      const has = list.filter((r) => !r.draft && r.assets.some((a) => a.name === 'catalog.json')).sort((a, b) => (newer(a.tag_name.replace(/^v/, ''), b.tag_name.replace(/^v/, '')) ? -1 : 1)), r = has[0];
      if (r) {
        const url = (n) => { const a = r.assets.find((q) => q.name === n); return a && a.browser_download_url.startsWith(FILES) ? a.browser_download_url : null; }, c = JSON.parse(await this.get(url('catalog.json')));
        if (c.format !== 1 || !okVersion(c.version) || !Array.isArray(c.apps)) throw plain('This version of Millyard can’t read the newest catalog. Get the newest Millyard from the project page.');
        c.apps = this.sort(c).map((a) => Object.assign(a, { local: '', url: this.source ? FILES + 'v0/' + a.file : url(a.file) })).filter((a) => a.url);
        this.release = { catalog: c, page: r.html_url, at: Date.now() };
      } else this.release = null;
      this.checkedAt = Date.now(); fs.writeFileSync(path.join(this.base, 'catalog.json'), JSON.stringify(this.release || { at: this.checkedAt })); this.release = this.best(this.release);
    } catch (e) { this.problem = e.plain ? e.message : 'Checking for new versions didn’t work: ' + e.message; }
    this.checking = false; this.changed();
  }

  /* ---------- getting one ---------- */
  async install(id) {
    const a = this.offer(id); if (!a || this.busy.has(id)) return false;
    this.errors.delete(id); const b = { done: 0, total: a.size || 0, step: a.local ? 'unpack' : 'download', stop: new AbortController() }; this.busy.set(id, b); this.changed();
    const home = path.join(this.dir, id), fresh = path.join(home, '.new-' + a.version);
    try {
      if ((a.shell || 1) > SHELL) throw plain(a.name + ' ' + a.version + ' needs a newer Millyard. Get it from the project page.');
      let data; if (a.local) data = fs.readFileSync(a.local); else if (this.source) data = await this.get(a.url); else {
        const r = await this.get(a.url, { raw: true, signal: b.stop.signal }), parts = []; b.total = +r.headers.get('content-length') || b.total; let last = 0;
        for await (const p of r.body) { parts.push(Buffer.from(p)); b.done += p.length; if (b.done > 6e8) throw plain('The download is much bigger than it should be, so it was stopped.'); if (Date.now() - last > 90) { last = Date.now(); this.changed(); } } data = Buffer.concat(parts);
      }
      b.done = b.total; b.step = 'unpack'; this.changed(); await new Promise((r) => setTimeout(r, 30));
      if (crypto.createHash('sha256').update(data).digest('hex') !== a.sha256) throw plain('The download doesn’t match what was released, so it wasn’t installed. Try again.');
      fs.rmSync(fresh, { recursive: true, force: true }); fs.mkdirSync(fresh, { recursive: true }); zip.extract(data, fresh);
      const s = read(path.join(fresh, 'shell.json'), null); if (!s || s.id !== id) throw plain('The package isn’t what it says it is, so it wasn’t installed.');
      try { fs.writeFileSync(path.join(fresh, 'icon.ico'), exports.ico(this.electron.nativeImage.createFromPath(path.join(fresh, 'icon.png')).resize({ width: 256, height: 256, quality: 'best' }).toPNG())); } catch (e) { /* only shortcuts want it */ }
      const to = path.join(home, a.version); fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(fresh, to); fs.writeFileSync(path.join(home, 'current.json'), JSON.stringify({ version: a.version })); this.weights = {};
      for (const f of fs.readdirSync(home)) if (f !== a.version && f !== 'current.json') try { fs.rmSync(path.join(home, f), { recursive: true, force: true }); } catch (e) { /* still running: tidy() gets it next time */ }
      try { this.link(id, 'menu'); if (this.shortcuts(id).desk.some((f) => fs.existsSync(f))) this.link(id, 'desk'); } catch (e) { /* the launcher itself still opens it */ }
    } catch (e) {
      try { fs.rmSync(fresh, { recursive: true, force: true }); if (!fs.readdirSync(home).length) fs.rmdirSync(home); } catch (x) { /* tidy() gets it */ }
      if (e.name !== 'AbortError' && !b.stop.signal.aborted) this.errors.set(id, e.plain ? e.message : /EBUSY|EPERM|EACCES/.test(e.code) ? 'A file is in use. Close the program and try again.' : e.code === 'ENOSPC' ? 'The disk is full.' : 'Installing didn’t work: ' + e.message);
    }
    this.busy.delete(id); this.changed(); return !!this.installed(id);
  }
  cancel(id) { const b = this.busy.get(id); if (b && b.step === 'download') b.stop.abort(); }
  async updateAll() { for (const p of this.state().programs) if (p.update) await this.install(p.id); }
  remove(id) {
    const have = this.installed(id); if (!have || this.busy.has(id)) return; this.errors.delete(id); const home = path.join(this.dir, id), gone = path.join(have.dir + '-old');
    try { fs.renameSync(have.dir, gone); } catch (e) { this.errors.set(id, 'Close ' + have.info.name + ' first, then remove it.'); return this.changed(); } // Windows holds on to files in use
    const s = this.shortcuts(id); for (const f of [...s.desk, ...s.menu]) fs.rmSync(f, { force: true });
    fs.rmSync(path.join(home, 'current.json'), { force: true }); try { fs.rmSync(home, { recursive: true, force: true }); } catch (e) { /* tidy() gets it */ } this.changed();
  }

  /* ---------- starting one ---------- */
  command(id, o) {
    const { app } = this.electron, args = ['--open=' + id, ...(o && okId(o.start || '') ? ['--start=' + o.start] : []), ...(o && o.extra) || [], ...(o && o.files) || []]; if (process.argv.includes('--no-sandbox')) args.unshift('--no-sandbox');
    if (!app.isPackaged) return { exe: process.execPath, args: [app.getAppPath(), ...args] }; return { exe: process.env.APPIMAGE || process.execPath, args };
  }
  open(id, o) {
    const have = this.installed(id); if (!have) return false; const c = this.command(id, o), env = Object.assign({}, process.env); delete env.SHELL_NATIVE;
    const mac = process.platform === 'darwin' && this.electron.app.isPackaged, p = mac ? spawn('/usr/bin/open', ['-n', '-a', path.resolve(process.execPath, '../../..'), '--args', ...c.args], { detached: true, stdio: 'ignore' }) : spawn(c.exe, c.args, { detached: true, stdio: 'ignore', env });
    p.on('error', (e) => { this.errors.set(id, have.info.name + ' didn’t start: ' + e.message); this.changed(); }); p.unref(); return true;
  }
  /* which program takes a file that was opened with the launcher */
  taker(file) { const x = path.extname(file).slice(1).toLowerCase(); return Object.keys(this.builtIn).find((id) => { const h = this.installed(id); return h && (h.info.open || []).includes(x); }); }

  /* ---------- shortcuts ---------- */
  shortcuts(id) {
    const { app } = this.electron, n = ((this.installed(id) || { info: {} }).info.name || (this.builtIn[id] || {}).name || id).replace(/[^\w -]/g, '');
    if (this.source) return { desk: [], menu: [] };
    if (process.platform === 'win32') return { desk: [path.join(app.getPath('desktop'), n + '.lnk')], menu: [path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', n + '.lnk')] };
    if (process.platform === 'linux') return { desk: [], menu: [path.join(os.homedir(), '.local', 'share', 'applications', 'millyard-' + id + '.desktop')] }; return { desk: [], menu: [] };
  }
  link(id, where) {
    const have = this.installed(id), c = this.command(id), s = this.shortcuts(id)[where]; if (!have) return;
    for (const f of s) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (process.platform === 'win32') this.electron.shell.writeShortcutLink(f, fs.existsSync(f) ? 'replace' : 'create', { target: c.exe, args: c.args.map((a) => (/\s/.test(a) ? '"' + a + '"' : a)).join(' '), description: have.info.about, icon: path.join(have.dir, 'icon.ico'), iconIndex: 0, appUserModelId: have.info.appId });
      else fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=${have.info.name}\nComment=${have.info.about}\nExec=${[c.exe, ...c.args].map((a) => '"' + a.replace(/(["\\`$])/g, '\\$1') + '"').join(' ')} %F\nIcon=${path.join(have.dir, 'icon.png')}\nStartupWMClass=${have.info.name}\nCategories=Science;\n`);
    }
    this.changed();
  }
  unlink(id) { for (const f of this.shortcuts(id).desk) fs.rmSync(f, { force: true }); this.changed(); }
  setAuto(on) { fs.writeFileSync(path.join(this.base, 'settings.json'), JSON.stringify({ auto: !!on })); this.changed(); }
};
