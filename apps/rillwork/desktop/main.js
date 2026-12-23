/* Rillwork on the desktop: the main process. It owns the window, the menus, the files and the engine process.
   The page (index.html, app.js) runs in a sandbox without Node and reaches this side only through preload.js. */
'use strict';
const {
    app,
    BrowserWindow,
    crashReporter,
    dialog,
    ipcMain,
    Menu,
    MessageChannelMain,
    Notification,
    nativeTheme,
    powerSaveBlocker,
    protocol,
    screen,
    session,
    shell,
    utilityProcess,
  } = require('electron'),
  fs = require('fs'),
  os = require('os'),
  path = require('path');

const WIN = process.platform === 'win32',
  MAC = process.platform === 'darwin',
  HOME = 'millrace://app/',
  ROOT = path.join(__dirname, '..'),
  APP = path.join(ROOT, 'app'), // the page's own files, inside the archive
  RES = process.resourcesPath, // step/, addons/ and licenses/ stay outside it
  PKG = require(path.join(ROOT, 'package.json')),
  BAR = { light: '#0e5a5e', dark: '#0a2e32' }, // the app's own top bar doubles as the title bar
  BAR_H = 46;

app.setName('Rillwork');
if (WIN) app.setAppUserModelId('Rillwork.Desktop');
// the portable copy keeps its settings beside the program
const beside = path.join(path.dirname(app.getPath('exe')), 'Rillwork data'),
  portable = WIN && fs.existsSync(beside);
if (portable) app.setPath('userData', beside);
const { data, json, settings, note } = require('./store.js'),
  crash = require('./crash.js');

/* ---------- how Chromium runs ---------- */
for (const [k, v] of [
  ['force_high_performance_gpu'], // the picture of the flow goes to the faster graphics card
  ['disable-renderer-backgrounding'],
  ['disable-background-networking'],
  ['disable-component-update'],
  ['disable-domain-reliability'],
  ['host-resolver-rules', 'MAP * ~NOTFOUND'], // nothing in here needs the internet, so no name is ever looked up
])
  app.commandLine.appendSwitch(k, v);
crashReporter.start({ uploadToServer: false }); // reports stay on this computer; crash.js reads them
protocol.registerSchemesAsPrivileged([{ scheme: 'millrace', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);

/* ---------- the page's files ---------- */
const TYPES = {
    html: 'text/html',
    js: 'text/javascript',
    css: 'text/css',
    json: 'application/json',
    wasm: 'application/wasm',
    woff2: 'font/woff2',
    png: 'image/png',
    svg: 'image/svg+xml',
    txt: 'text/plain',
  },
  // no script but our own files; blob: is for the CAD reader's worker and for films and pictures made in the page
  POLICY =
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src blob:; connect-src 'self' blob: data:; frame-src blob:; base-uri 'none'; form-action 'none'; object-src 'none'";
async function serve(req) {
  let p = '';
  try {
    p = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
  } catch (e) {
    return new Response('', { status: 400 });
  }
  const from = p.startsWith('step/') ? RES : APP,
    file = path.join(from, p);
  if (!file.startsWith(from + path.sep)) return new Response('', { status: 403 });
  try {
    const type = TYPES[path.extname(file).slice(1)] || 'application/octet-stream';
    return new Response(await fs.promises.readFile(file), {
      headers: {
        'content-type': type + (/^text|json/.test(type) ? '; charset=utf-8' : ''),
        'content-security-policy': POLICY,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      },
    });
  } catch (e) {
    return new Response('', { status: 404 });
  }
}
function guard(ses) {
  const may = ['clipboard-sanitized-write', 'fullscreen'];
  // first of all, before Chromium fetches a dictionary for a spelling checker nobody uses here
  ses.setSpellCheckerDictionaryDownloadURL(HOME + 'none/');
  ses.setSpellCheckerLanguages([]);
  ses.setSpellCheckerEnabled(false);
  ses.protocol.handle('millrace', serve);
  ses.webRequest.onBeforeRequest((d, go) => go({ cancel: !/^(millrace|blob|data|devtools):/.test(d.url) }));
  ses.setPermissionRequestHandler((w, what, go) => go(may.includes(what)));
  ses.setPermissionCheckHandler((w, what) => may.includes(what));
  ses.setProxy({ mode: 'direct' });
  // an add-on may still save the browser's way: a link with a file name
  ses.on('will-download', (e, item) => item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('documents'), item.getFilename()) }));
}

/* ---------- the engine process ---------- */
const engine = {
  child: null,
  n: 0,
  wait: new Map(),
  start(files, without) {
    engine.stop();
    const child = utilityProcess.fork(path.join(__dirname, 'engine.js'), [], {
        serviceName: 'Rillwork engine',
        stdio: ['ignore', 'pipe', 'pipe'],
        execArgv: ['--max-old-space-size=4096'],
      }),
      { port1, port2 } = new MessageChannelMain(),
      t0 = Date.now();
    engine.child = child;
    for (const s of ['stdout', 'stderr']) child[s] && child[s].on('data', d => note('engine ' + s + ': ' + String(d).trim()));
    child.on('message', m => {
      if (m.log !== undefined) return note('engine: ' + m.log);
      const w = engine.wait.get(m.n);
      engine.wait.delete(m.n);
      if (w) m.ok ? w[0](m.result) : w[1](Error(m.error));
    });
    child.on('exit', async code => {
      if (engine.child !== child) return; // ended on purpose
      engine.child = null;
      for (const [, no] of engine.wait.values()) no(Error('The solver process has stopped.'));
      engine.wait.clear();
      note('engine process ended, code ' + code);
      const why = await crash.cause(app.getPath('crashDumps'), Math.max(t0, Date.now() - 20000));
      if (why) note('crash report: ' + JSON.stringify(why));
      tell('engine-gone', {
        code: '0x' + (code >>> 0).toString(16),
        number: code,
        ...(why ? { piece: why.piece, failed: why.failed, driver: why.driver } : {}),
      });
    });
    child.postMessage(
      {
        do: 'start',
        files,
        folder: APP,
        addons: path.join(RES, 'addons'),
        parallel: { threads: 0, gpu: 'auto', devices: [], ...settings.get('parallel', {}) },
        without,
      },
      [port1],
    );
    win.webContents.postMessage('engine-port', null, [port2]);
  },
  stop() {
    const c = engine.child;
    engine.child = null;
    for (const [, no] of engine.wait.values()) no(Error('The solver process was restarted.'));
    engine.wait.clear();
    if (c) c.kill();
  },
  ask(what, o) {
    if (!engine.child) return Promise.reject(Error('The solver process is not running.'));
    return new Promise((ok, no) => {
      const n = ++engine.n;
      engine.wait.set(n, [ok, no]);
      engine.child.postMessage({ ...o, do: what, n });
    });
  },
};
const files = require('./files.js')(engine);

/* ---------- the window ---------- */
let win = null,
  leaving = false, // closing has been agreed
  reloaded = null, // why the page had to be loaded again, for the page to say
  falls = [], // times the page crashed
  early = []; // files to open that came before the page was ready
const now = { dirty: false, running: false, done: 0, total: 0, name: 'Untitled' };
const tell = (what, x) => win && !win.isDestroyed() && win.webContents.send('millrace', what, x);
const barColor = () => (nativeTheme.shouldUseDarkColors ? BAR.dark : BAR.light);
function placed() {
  const s = json.read(data('window.json')),
    b = s.bounds;
  // only where a screen still shows a good part of it
  if (
    b &&
    screen
      .getAllDisplays()
      .some(({ workArea: a }) => b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 60)
  )
    return { ...b, max: s.max };
  const a = screen.getPrimaryDisplay().workArea;
  return { width: Math.min(1560, Math.round(a.width * 0.9)), height: Math.min(980, Math.round(a.height * 0.92)), max: false };
}
const zoom = to => {
  const z = Math.min(2, Math.max(0.6, to === 0 ? 1 : win.webContents.getZoomFactor() * (to > 0 ? 1.1 : 1 / 1.1)));
  win.webContents.setZoomFactor(Math.abs(z - 1) < 0.04 ? 1 : z);
  settings.set({ zoom: win.webContents.getZoomFactor() });
  bar();
};
const bar = () =>
  win && !MAC && win.setTitleBarOverlay({ color: barColor(), symbolColor: '#ffffff', height: Math.round(BAR_H * win.webContents.getZoomFactor()) });

function open() {
  const { max, ...at } = placed();
  win = new BrowserWindow({
    ...at,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Rillwork',
    icon: WIN || MAC ? undefined : path.join(__dirname, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0d1b1e' : '#ffffff',
    titleBarStyle: MAC ? 'hiddenInset' : 'hidden',
    ...(MAC ? { trafficLightPosition: { x: 14, y: 16 } } : { titleBarOverlay: { color: barColor(), symbolColor: '#ffffff', height: BAR_H } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [
        '--millrace=' +
          JSON.stringify({
            version: PKG.version,
            build: PKG.build || '',
            built: PKG.built || '',
            os: process.platform,
            arch: process.arch,
            cores: os.availableParallelism(),
            cpu: (os.cpus()[0] || {}).model || '',
            memory: os.totalmem(),
            portable,
          }),
      ],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
      backgroundThrottling: false, // a run goes on at full speed while the window is minimized
      spellcheck: false,
    },
  });
  if (max) win.maximize();
  const w = win.webContents;
  win.once('ready-to-show', () => {
    w.setZoomFactor(settings.get('zoom', 1));
    bar();
    win.show();
  });
  win.on('close', e => {
    json.write(data('window.json'), { bounds: win.getNormalBounds(), max: win.isMaximized() });
    if (leaving || !now.dirty) return; // a run the person started counts as unsaved
    e.preventDefault();
    leave();
  });
  win.on('closed', () => (win = null));
  win.on('focus', () => WIN && win.flashFrame(false));
  // the page stays where it is; links to elsewhere open in the browser
  w.on('will-navigate', (e, url) => url !== HOME && e.preventDefault());
  w.setWindowOpenHandler(({ url }) => (/^https:\/\//.test(url) && shell.openExternal(url), { action: 'deny' }));
  w.on('will-attach-webview', e => e.preventDefault());
  // keys that a browser would have on its own menu
  w.on('before-input-event', (e, k) => {
    if (k.type !== 'keyDown' || MAC) return;
    const mod = k.control && !k.alt;
    if (mod && (k.key === '+' || k.key === '=')) e.preventDefault(), zoom(1);
    else if (mod && k.key === '-') e.preventDefault(), zoom(-1);
    else if (mod && k.key === '0') e.preventDefault(), zoom(0);
    else if (k.key === 'F11') e.preventDefault(), win.setFullScreen(!win.isFullScreen());
  });
  // the page itself went down: load it again and let it bring back the autosave
  w.on('render-process-gone', (e, d) => {
    note('page process gone: ' + d.reason + ' ' + d.exitCode);
    if (d.reason === 'clean-exit' || leaving) return;
    engine.stop();
    falls = [...falls.filter(t => Date.now() - t < 60000), Date.now()];
    if (falls.length > 2) {
      dialog.showMessageBoxSync({
        type: 'error',
        message: 'Rillwork keeps stopping.',
        detail:
          'It stopped three times within a minute and will close now. Your work is in the autosave and is offered the next time you start it.\n\nNotes for finding the cause are in ' +
          data('log.txt'),
        buttons: ['Close'],
      });
      leaving = true;
      return app.exit(1);
    }
    reloaded = d.reason;
    win.loadURL(HOME);
  });
  win.loadURL(HOME);
}
nativeTheme.on('updated', () => {
  bar();
  if (win) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0d1b1e' : '#ffffff');
});

// something is unsaved, and the window or the case is about to close
let asking = null;
const question = closing =>
  (asking =
    asking ||
    dialog
      .showMessageBox(win, {
        type: 'warning',
        message: `Save the changes to “${now.name}”${closing ? ' before closing' : ''}?`,
        detail: (now.running ? 'A calculation is running and will be stopped. ' : '') + 'Without saving, the changes are lost.',
        buttons: ['Save', 'Don’t Save', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      .then(({ response: r }) => ['save', 'drop', 'cancel'][r])
      .finally(() => (asking = null)));
async function leave() {
  if (asking) return;
  const say = await question(true);
  if (say === 'save') tell('save-and-close');
  else if (say === 'drop') quit();
}
function quit() {
  leaving = true;
  files.auto.clear();
  app.quit();
}

/* ---------- a run: sleep, taskbar, notification ---------- */
let awake = 0,
  mark = '';
function show(s) {
  const was = now.running;
  Object.assign(now, s);
  if (!win) return;
  const t = (now.running ? Math.floor((100 * now.done) / (now.total || 1)) + '% ' : '') + now.name + (now.dirty ? ' *' : '') + ' - Rillwork';
  if (t !== mark) win.setTitle((mark = t));
  if (MAC) {
    win.setDocumentEdited(now.dirty);
    win.setRepresentedFilename(files.current || '');
  }
  if (now.running && !was) awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!now.running && was) powerSaveBlocker.stop(awake);
  win.setProgressBar(now.running ? Math.max(0.01, now.done / (now.total || 1)) : -1);
  if (s.ended && !win.isFocused() && settings.get('notify', true)) {
    if (WIN) win.flashFrame(true);
    if (MAC) app.dock.bounce('informational');
    if (Notification.isSupported()) {
      const n = new Notification({ title: s.ended.title, body: s.ended.text, silent: false });
      n.on('click', front);
      n.show();
      show.last = n; // keep it, or it goes with the next garbage collection and the click is lost
    }
  }
}
const front = () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
};

/* ---------- what the page may ask for ---------- */
const doors = {
  'engine.start': ({ list, without }) => {
    const ok = f => /^[\w.-]+\.js$/.test(f);
    engine.start(list.filter(ok), (without || []).filter(ok));
  },
  'engine.stop': () => engine.stop(),
  'file.ask': kind => files.ask(win, kind),
  'file.open': n => files.byNumber(n),
  'file.dropped': p => files.open(p),
  'file.taken': n => (n === null ? ((files.current = null), null) : files.taken(n)),
  'file.save': o => files.save(win, o),
  'file.write': (name, label) => files.write.start(win, name, label),
  'file.part': (n, b) => files.write.part(n, b),
  'file.end': (n, good) => files.write.end(n, good),
  'file.export': async ({ id, options, name, label }) => {
    const p = await files.place(win, name, label);
    if (!p) return null;
    tell('writing', path.basename(p));
    await engine.ask('export', { file: p, id, options });
    return { id: files.number(p), name: path.basename(p) };
  },
  'file.show': n => files.show(n),
  'file.reads': list => files.reads(list),
  'recent.list': () => files.recent.show(),
  'recent.clear': () => files.recent.clear(),
  'auto.keep': o => files.auto.keep(o),
  'auto.left': () => ({ list: files.auto.left(), own: files.auto.own() }),
  'auto.take': id => files.auto.take(id),
  'auto.drop': id => files.auto.drop(id),
  'auto.clear': () => files.auto.clearNext(),
  leave: () => (now.dirty ? question(false) : 'drop'),
  'settings.get': () => ({ parallel: {}, startSheet: true, notify: true, autosave: 5, ...settings.all() }),
  'settings.set': o => {
    const s = {};
    if (o.parallel)
      s.parallel = {
        threads: Math.max(0, Math.round(+o.parallel.threads || 0)),
        gpu: o.parallel.gpu === 'off' ? 'off' : 'auto',
        devices: (o.parallel.devices || []).map(String).slice(0, 32),
        note: String(o.parallel.note || '').slice(0, 200),
      };
    if (o.startSheet !== undefined) s.startSheet = !!o.startSheet;
    if (o.notify !== undefined) s.notify = !!o.notify;
    if (o.seen !== undefined) s.seen = !!o.seen;
    if (o.autosave !== undefined) s.autosave = Math.min(120, Math.max(1, +o.autosave || 5));
    settings.set(s);
  },
  // the page is up: hand over what was asked for on the way in
  ready: () => {
    const r = { open: (early && early[0]) || null, reloaded };
    early = null;
    reloaded = null;
    return r;
  },
  state: s =>
    show({
      dirty: !!s.dirty,
      running: !!s.running,
      done: +s.done || 0,
      total: +s.total || 0,
      name: String(s.name || 'Untitled').slice(0, 200),
      ended: s.ended && { title: String(s.ended.title).slice(0, 100), text: String(s.ended.text).slice(0, 300) },
    }),
  saved: ok => ok && quit(),
  close: () => win.close(),
  menu: m => MAC && menu(m),
  view: what => (what === 'full' ? win.setFullScreen(!win.isFullScreen()) : zoom({ in: 1, out: -1, reset: 0 }[what])),
  licenses: () => shell.openPath(path.join(RES, 'licenses', 'THIRD-PARTY.txt')),
  logs: () => shell.showItemInFolder(data('log.txt')),
};
ipcMain.handle('millrace', async (e, what, ...a) => {
  if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame !== win.webContents.mainFrame || !e.senderFrame.url.startsWith(HOME))
    throw Error('Not allowed.');
  if (!Object.prototype.hasOwnProperty.call(doors, what)) throw Error('Unknown request.');
  try {
    return { ok: true, result: await doors[what](...a) };
  } catch (err) {
    note(what + ': ' + err.message);
    return { ok: false, error: err.message };
  }
});

/* ---------- the menu bar of a Mac: the page's own menus, moved to where a Mac has them ---------- */
function menu(list) {
  const item = i =>
      i.sep
        ? { type: 'separator' }
        : {
            label: i.label,
            accelerator: i.key || undefined,
            enabled: !i.off,
            ...(i.check === undefined ? {} : { type: 'checkbox', checked: !!i.check }),
            click: () => tell('menu', i.id),
          },
    named = Object.fromEntries((list || []).map(m => [m.id, m]));
  const own = id => (named[id] ? [{ label: named[id].label, submenu: named[id].items.map(item) }] : []);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Rillwork',
        submenu: [
          { label: 'About Rillwork', click: () => tell('menu', 'about') },
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'Cmd+,', click: () => tell('menu', 'settings') },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      { label: 'File', submenu: [...(named.file ? named.file.items.map(item) : []), { type: 'separator' }, { role: 'close' }] },
      {
        label: 'Edit',
        submenu: [
          { label: 'Undo', accelerator: 'Cmd+Z', click: () => tell('menu', 'undo') },
          { label: 'Redo', accelerator: 'Shift+Cmd+Z', click: () => tell('menu', 'redo') },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      ...own('mesh'),
      ...own('setup'),
      ...own('solution'),
      ...own('results'),
      {
        label: 'View',
        submenu: [
          ...(named.view ? [...named.view.items.map(item), { type: 'separator' }] : []),
          { label: 'Larger Text', accelerator: 'Cmd+Plus', click: () => zoom(1) },
          { label: 'Smaller Text', accelerator: 'Cmd+-', click: () => zoom(-1) },
          { label: 'Normal Size', accelerator: 'Cmd+0', click: () => zoom(0) },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      ...own('parallel'),
      { role: 'windowMenu' },
      { role: 'help', submenu: [...(named.help ? named.help.items.map(item) : []), { label: 'Licenses', click: doors.licenses }] },
    ]),
  );
}

/* ---------- start ---------- */
const fileIn = (argv, cwd) =>
  argv
    .slice(1)
    .filter(a => !a.startsWith('-'))
    .map(a => path.resolve(cwd || process.cwd(), a))
    .find(p => {
      try {
        return p !== ROOT && fs.statSync(p).isFile();
      } catch (e) {
        return false;
      }
    });
function come(p) {
  if (!p) return;
  const f = { id: files.number(p), name: path.basename(p) };
  if (early) early = [f];
  else tell('open', f);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (e, argv, cwd) => {
    front();
    come(fileIn(argv, cwd));
  });
  app.on('open-file', (e, p) => {
    e.preventDefault();
    come(p);
  });
  app.on('child-process-gone', (e, d) => note(`${d.type} process gone: ${d.reason} ${d.exitCode} ${d.name || ''}`));
  app.whenReady().then(() => {
    note(
      `Rillwork ${PKG.version} ${PKG.build || ''} on ${os.type()} ${os.release()} ${process.arch}, ${os.availableParallelism()} processors, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
    );
    guard(session.defaultSession);
    if (MAC) menu();
    else Menu.setApplicationMenu(null);
    come(fileIn(process.argv));
    open();
    crash.tidy(app.getPath('crashDumps'));
    shortcut();
  });
  // there is one window, so closing it ends the program, on a Mac too
  app.on('window-all-closed', () => {
    files.auto.clear();
    engine.stop();
    app.quit();
  });
}
// Windows shows notifications only for programs whose Start menu entry carries the same name as the running program
function shortcut() {
  if (!WIN || portable) return;
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Rillwork.lnk');
  try {
    const s = shell.readShortcutLink(lnk);
    if (s.appUserModelId !== 'Rillwork.Desktop' && path.normalize(s.target).toLowerCase() === path.normalize(process.execPath).toLowerCase())
      shell.writeShortcutLink(lnk, 'update', { ...s, appUserModelId: 'Rillwork.Desktop' });
  } catch (e) {
    /* no Start menu entry: a copy that was not installed */
  }
}
