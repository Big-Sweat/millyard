/* The desktop shell. One small Electron program that runs any app in this repo from local files, with no server and no internet.
   Which app it runs is fixed when it is built (app/shell.json). Built as the launcher (Millyard) it shows the programs, gets them from this
   project's releases, and runs each one in a process of its own:  millyard --open=cribwork [--start=quick] [files] */
const electron = require('electron'), { app, BrowserWindow, protocol, shell, Menu, ipcMain, dialog } = electron;
const fs = require('fs'), os = require('os'), path = require('path'), lib = require('./programs');

const arg = (n) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.slice(n.length + 3) : ''; }, has = (n) => process.argv.includes('--' + n), testing = has('self-test');
let root = fs.existsSync(path.join(__dirname, 'app')) ? path.join(__dirname, 'app') : process.env.SHELL_APP || '';
let info = JSON.parse(fs.readFileSync(path.join(root, 'shell.json'), 'utf8')); // {name, id, open:[extensions], native:bool, launcher:bool}
app.setName(info.name);
const base = testing && arg('home') ? arg('home') : app.getPath('userData'); fs.mkdirSync(base, { recursive: true });
let guest = null; // a program running inside the launcher's shell
if (info.launcher) {
  guest = arg('open') && lib.where(base, arg('open'));
  if (guest) { root = guest; info = JSON.parse(fs.readFileSync(path.join(root, 'shell.json'), 'utf8')); app.setName(info.name); app.setPath('userData', path.join(base, 'data', info.id)); fs.mkdirSync(app.getPath('userData'), { recursive: true }); }
  else if (testing) app.setPath('userData', base);
}
const launcher = !!info.launcher, icon = guest ? path.join(root, 'icon.png') : path.join(__dirname, 'icon.png');
if (process.platform === 'win32' && info.appId) app.setAppUserModelId(info.appId);

/* use the whole computer: the fast graphics card, WebGPU, and as much memory as is sensible */
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-unsafe-webgpu');
for (const s of ['disable-component-update', 'disable-background-networking', 'no-pings']) app.commandLine.appendSwitch(s); // the program never calls out by itself
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'Vulkan');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=' + Math.max(4096, Math.floor((os.totalmem() / 1048576) * 0.75)));
const native = path.join(app.isPackaged && !guest ? process.resourcesPath : root, 'native');
if (info.native && fs.existsSync(native)) process.env.SHELL_NATIVE = native; // the app's worker loads its multi-core engine from here

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

/* No spelling help here, and without this the first start fetches a dictionary from Google. Port 9 of this computer answers nobody. */
app.on('session-created', (s) => { try { s.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/'); s.setSpellCheckerEnabled(false); } catch (e) { /* macOS uses its own */ } });
if (!app.requestSingleInstanceLock()) app.exit(0);
let win = null, waiting = [], programs = null;
const wanted = (args) => args.filter((a) => !a.startsWith('--') && (info.open || []).includes(path.extname(a).slice(1).toLowerCase()) && fs.existsSync(a));
const give = (files) => { waiting.push(...files); if (win && !win.webContents.isLoading()) flush(); };
function flush() {
  for (const f of waiting.splice(0)) fs.readFile(f, (e, b) => { if (!e && win) win.webContents.send('open-file', { name: path.basename(f), bytes: b }); });
}
app.on('second-instance', (e, argv) => {
  if (launcher && hand(argv.slice(1))) return; if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  const s = argv.find((a) => /^--start=[a-z-]+$/.test(a)); if (s && win) win.webContents.executeJavaScript('location.hash = ' + JSON.stringify(s.slice(2))).catch(() => {}); give(wanted(argv.slice(1)));
});
app.on('open-file', (e, f) => { e.preventDefault(); if (launcher) hand([f]) || (win || (early = f)); else give([f]); });
/* the launcher passes files on to the program that takes them */
let early = null;
function hand(args) { if (!programs) return false; let did = false; for (const f of args) if (!f.startsWith('--') && fs.existsSync(f) && fs.statSync(f).isFile()) { const id = programs.taker(f); if (id) did = programs.open(id, { files: [path.resolve(f)] }) || did; } return did; }

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const p = decodeURIComponent(new URL(req.url).pathname), file = path.normalize(path.join(root, p === '/' ? 'index.html' : p));
    if (!file.startsWith(root + path.sep)) return new Response('Not allowed', { status: 403 });
    try {
      const body = await fs.promises.readFile(file);
      return new Response(body, { headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' } });
    } catch (e) { return new Response('Not found', { status: 404 }); }
  });
  if (launcher) {
    programs = new lib.Programs({ electron, base, builtIn: JSON.parse(fs.readFileSync(path.join(root, 'apps.json'), 'utf8')), source: testing ? arg('source') : '', bundled: path.join(app.isPackaged ? process.resourcesPath : __dirname, 'packages'), tell: (s) => { if (win && !win.isDestroyed()) win.webContents.send('state', s); } });
    if (hand(early ? [early] : process.argv.slice(app.isPackaged ? 1 : 2))) return app.quit();
  }
  if (process.platform === 'darwin' && guest && app.dock) app.dock.setIcon(icon);
  open(); give(wanted(process.argv.slice(1)));
  if (launcher && !testing) { if (programs.state().auto) programs.check(); setInterval(() => { if (win && programs.state().auto && Date.now() - programs.checkedAt > 6 * 36e5) programs.check(); }, 6e5).unref(); }
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) open(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function open() {
  let s = {}; try { s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { /* first start */ }
  win = new BrowserWindow({
    width: s.width || (launcher ? 1080 : 1440), height: s.height || (launcher ? 800 : 920), x: s.x, y: s.y, minWidth: 420, minHeight: 480, show: false, title: info.name, backgroundColor: electron.nativeTheme.shouldUseDarkColors ? '#17191a' : '#f4f6f7', icon,
    webPreferences: { preload: path.join(__dirname, launcher ? 'preload-launcher.js' : 'preload.js'), contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: !!info.native, sandbox: false, backgroundThrottling: launcher, spellcheck: false }
  });
  if (s.max) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => { const b = win.getNormalBounds(); try { fs.writeFileSync(stateFile(), JSON.stringify({ ...b, max: win.isMaximized() })); } catch (e) { /* not important */ } });
  win.on('closed', () => { win = null; });
  /* the page only ever shows its own files; links open in the person's browser */
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https:/.test(url)) shell.openExternal(url); } });
  win.webContents.session.setPermissionRequestHandler((w, what, ok) => ok(['fullscreen', 'clipboard-sanitized-write', 'pointerLock'].includes(what)));
  win.webContents.on('did-finish-load', flush);
  if (process.platform === 'win32' && guest) try { const c = new lib.Programs({ electron, base, builtIn: {} }).command(info.id); win.setAppDetails({ appId: info.appId, appIconPath: path.join(root, 'icon.ico'), relaunchCommand: [c.exe, ...c.args].map((a) => '"' + a + '"').join(' '), relaunchDisplayName: info.name }); } catch (e) { /* only for pinning */ }
  win.loadURL('app://local/index.html' + (/^[a-z-]+$/.test(arg('start')) ? '#start=' + arg('start') : ''));
  if (testing) (launcher ? require('./launcher-test') : selfTest)({ win, programs, base, arg });
  Menu.setApplicationMenu(menu());
}
/* Used by the build machines: open, wait for the first example to solve, say what the engine is and how fast it went, and leave.  app --self-test */
async function selfTest() {
  const out = (o) => { console.log('SELF-TEST ' + JSON.stringify(o)); setTimeout(() => app.exit(o.ok ? 0 : 1), 300); }, bad = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') bad.push(String(e.message).slice(0, 300)); });
  setTimeout(() => out({ ok: false, why: 'timed out', bad }), 420000);
  win.webContents.once('did-finish-load', async () => {
    try {
      const r = await win.webContents.executeJavaScript(`(async () => {
        const until = async (f) => { const t = Date.now(); while (!f()) { if (Date.now() - t > 180000) throw Error('waited too long'); await new Promise((r) => setTimeout(r, 100)); } };
        const gpu = navigator.gpu ? await Promise.race([new Promise((r) => setTimeout(r, 15000, 'no answer')), navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).then((a) => (a ? (a.info ? [a.info.vendor, a.info.architecture, a.info.description].filter(Boolean).join(' ') : 'yes') : 'none'), (e) => 'none: ' + e.message)]) : 'none';
        const w = window.TR || window.MR; let solved = null;
        if (window.TR && TR.app && TR.app.status) { await until(() => TR.app.doc && TR.app.doc.analyses[0]); await new Promise((r) => setTimeout(r, 1500)); const id = TR.app.doc.analyses[0].id; if (!TR.app.job && TR.app.status(id) !== 'solved') TR.app.run(id).catch(() => {}); await until(() => ['solved', 'failed'].includes(TR.app.status(id))); solved = TR.app.status(TR.app.doc.analyses[0].id); }
        let speed = null; if (window.TR && TR.app && TR.app.rpc && ${has('speed')}) { const go = (opts) => TR.app.rpc('speed', { opts }), a = await go({ tests: ['iterative'] }), b = await go({ tests: ['direct'], mid: null, engines: ['native'] }); speed = { rows: [...a.rows, ...b.rows], info: a.info, card: a.card }; }
        const la = window.TR && TR.app && TR.app.rpc ? await TR.app.rpc('call', { doc: null, fn: 'la.info', args: [] }).catch((e) => String(e.message)) : null;
        return { loaded: !!w, solved, gpu, isolated: crossOriginIsolated, engine: la, speed };
      })()`);
      out({ ok: r.loaded && r.solved !== 'failed' && !bad.length, platform: process.platform, arch: process.arch, cores: os.cpus().length, ...r, bad });
    } catch (e) { out({ ok: false, why: String(e && e.message || e), bad }); }
  });
}
ipcMain.handle('save', async (e, { name, bytes }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name.replace(/[\\/:*?"<>|]/g, '_')) });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, Buffer.from(bytes)); return r.filePath;
});
ipcMain.handle('about', () => ({ name: info.name, version: guest ? path.basename(guest) : app.getVersion(), cores: os.cpus().length, memory: os.totalmem(), cpu: (os.cpus()[0] || {}).model || '' }));

/* what the launcher's page may ask for */
if (launcher) {
  const on = (n, f) => ipcMain.handle('launcher:' + n, (e, ...a) => { if (!programs) return null; return f(...a.map((x) => (typeof x === 'boolean' ? x : String(x)))); });
  on('state', () => programs.state()); on('check', () => { programs.check(); }); on('install', (id) => { programs.install(id); }); on('cancel', (id) => programs.cancel(id)); on('updateAll', () => { programs.updateAll(); }); on('remove', (id) => programs.remove(id));
  on('open', (id, start) => programs.open(id, { start })); on('shortcut', (id, yes) => (yes ? programs.link(id, 'desk') : programs.unlink(id))); on('auto', (yes) => programs.setAuto(yes));
  on('folder', (id) => { const h = programs.installed(id); if (h) shell.openPath(h.dir); }); on('page', (what) => shell.openExternal(what === 'news' && programs.release && programs.release.page ? programs.release.page : what === 'self' ? lib.PAGE + '/releases' : lib.PAGE));
}

function menu() {
  const mac = process.platform === 'darwin', dev = [{ role: 'reload' }, { role: 'toggleDevTools' }];
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [...(info.preferences ? [{ label: 'Preferences…', accelerator: 'CmdOrCtrl+,', registerAccelerator: false, click: () => { if (win) win.webContents.executeJavaScript(info.preferences).catch(() => {}); } }, { type: 'separator' }] : []), mac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { type: 'separator' }, ...dev] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Project page', click: () => shell.openExternal(lib.PAGE) }, { label: 'Report a problem', click: () => shell.openExternal(lib.PAGE + '/issues/new/choose') }] }
  ]);
}
