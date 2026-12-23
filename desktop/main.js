/* The desktop shell. One small Electron program that runs any app in this repo from local files, with no server and no internet.
   Which app it runs is fixed when it is built (app/shell.json). */
const { app, BrowserWindow, protocol, shell, Menu, ipcMain, dialog, net } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), { pathToFileURL } = require('url');

const root = fs.existsSync(path.join(__dirname, 'app')) ? path.join(__dirname, 'app') : process.env.SHELL_APP || '';
const info = JSON.parse(fs.readFileSync(path.join(root, 'shell.json'), 'utf8')); // {name, id, open:[extensions], native:bool}
app.setName(info.name);

/* use the whole computer: the fast graphics card, WebGPU, and as much memory as is sensible */
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-unsafe-webgpu');
for (const s of ['disable-component-update', 'disable-background-networking', 'no-pings']) app.commandLine.appendSwitch(s); // the program never calls out by itself
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'Vulkan');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=' + Math.max(4096, Math.floor((os.totalmem() / 1048576) * 0.75)));
const native = path.join(app.isPackaged ? process.resourcesPath : path.join(root), 'native');
if (info.native && fs.existsSync(native)) process.env.SHELL_NATIVE = native; // the app's worker loads its multi-core engine from here

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

if (!app.requestSingleInstanceLock()) app.quit();
let win = null, waiting = [];
const wanted = (args) => args.filter((a) => info.open.includes(path.extname(a).slice(1).toLowerCase()) && fs.existsSync(a));
const give = (files) => { waiting.push(...files); if (win && !win.webContents.isLoading()) flush(); };
function flush() {
  for (const f of waiting.splice(0)) fs.readFile(f, (e, b) => { if (!e && win) win.webContents.send('open-file', { name: path.basename(f), bytes: b }); });
}
app.on('second-instance', (e, argv) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } give(wanted(argv.slice(1))); });
app.on('open-file', (e, f) => { e.preventDefault(); give([f]); });

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const p = decodeURIComponent(new URL(req.url).pathname), file = path.normalize(path.join(root, p === '/' ? 'index.html' : p));
    if (!file.startsWith(root + path.sep)) return new Response('Not allowed', { status: 403 });
    try {
      const body = await fs.promises.readFile(file);
      return new Response(body, { headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' } });
    } catch (e) { return new Response('Not found', { status: 404 }); }
  });
  open(); give(wanted(process.argv.slice(1)));
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) open(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function open() {
  let s = {}; try { s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { /* first start */ }
  win = new BrowserWindow({
    width: s.width || 1440, height: s.height || 920, x: s.x, y: s.y, minWidth: 420, minHeight: 480, show: false, title: info.name, backgroundColor: '#f4f6f7', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: !!info.native, sandbox: false, backgroundThrottling: false, spellcheck: false }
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
  win.loadURL('app://local/index.html');
  if (process.argv.includes('--self-test')) selfTest();
  Menu.setApplicationMenu(menu());
}
/* Used by the build machines: open, wait for the first example to solve, say what the engine is and how fast it went, and leave.  app --self-test */
async function selfTest() {
  const out = (o) => { console.log('SELF-TEST ' + JSON.stringify(o)); setTimeout(() => app.exit(o.ok ? 0 : 1), 300); }, bad = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') bad.push(String(e.message).slice(0, 300)); });
  setTimeout(() => out({ ok: false, why: 'timed out', bad }), 240000);
  win.webContents.once('did-finish-load', async () => {
    try {
      const r = await win.webContents.executeJavaScript(`(async () => {
        const until = async (f) => { const t = Date.now(); while (!f()) { if (Date.now() - t > 180000) throw Error('waited too long'); await new Promise((r) => setTimeout(r, 100)); } };
        const gpu = navigator.gpu ? await Promise.race([new Promise((r) => setTimeout(r, 15000, 'no answer')), navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).then((a) => (a ? (a.info ? [a.info.vendor, a.info.architecture, a.info.description].filter(Boolean).join(' ') : 'yes') : 'none'), (e) => 'none: ' + e.message)]) : 'none';
        const w = window.TR || window.MR; let solved = null;
        if (window.TR && TR.app && TR.app.status) { await until(() => TR.app.doc && TR.app.doc.analyses[0]); await new Promise((r) => setTimeout(r, 1500)); const id = TR.app.doc.analyses[0].id; if (!TR.app.job && TR.app.status(id) !== 'solved') TR.app.run(id).catch(() => {}); await until(() => ['solved', 'failed'].includes(TR.app.status(id))); solved = TR.app.status(TR.app.doc.analyses[0].id); }
        let speed = null; if (window.TR && TR.app && TR.app.rpc && ${process.argv.includes('--speed')}) speed = await TR.app.rpc('speed', {}).catch((e) => String(e.message));
        return { loaded: !!w, solved, gpu, isolated: crossOriginIsolated, speed };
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
ipcMain.handle('about', () => ({ name: info.name, version: app.getVersion(), cores: os.cpus().length, memory: os.totalmem(), cpu: (os.cpus()[0] || {}).model || '' }));

function menu() {
  const mac = process.platform === 'darwin', dev = [{ role: 'reload' }, { role: 'toggleDevTools' }];
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [mac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { type: 'separator' }, ...dev] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Project page', click: () => shell.openExternal('https://github.com/Big-Sweat/millyard') }, { label: 'Report a problem', click: () => shell.openExternal('https://github.com/Big-Sweat/millyard/issues/new/choose') }] }
  ]);
}
