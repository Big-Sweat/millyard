/* Puts one package together: Electron from the cache, our program in app.asar, and beside it what must stay as plain files
   (the CAD reader, which people may replace, the native add-ons and the licences).
   Usage: node pack.mjs <app-folder> <cache> <icons> <stage-folder> <target> [folder with native add-ons ...] */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [appDir, cache, icons, stage, target, ...addonDirs] = process.argv.slice(2),
  HERE = path.dirname(fileURLToPath(import.meta.url)),
  SHELL = path.join(HERE, '..'),
  PKG = JSON.parse(fs.readFileSync(path.join(SHELL, 'package.json'), 'utf8')),
  BUNDLE_ID = process.env.MILLRACE_BUNDLE_ID || 'org.millyard.rillwork',
  [os, arch] = target.split('-'),
  mod = n => path.join(cache, 'npm', 'node_modules', n),
  say = t => console.log('  ' + t),
  die = t => {
    console.error('Stopped: ' + t);
    process.exit(1);
  };

/* ---------- the page's files ---------- */
const NOT_OURS = /^(\.|node_modules$|desktop$|core$|gpu$|step$|tests$)/;
const FONTS = [
  ['barlow', 'Barlow', [400, 500, 600, 700]],
  ['barlow-semi-condensed', 'Barlow Semi Condensed', [400, 500, 600]],
  ['ibm-plex-mono', 'IBM Plex Mono', [400, 500]],
];
function pageFiles() {
  const out = new Map(),
    add = (name, data) => out.set(name, Buffer.isBuffer(data) ? data : Buffer.from(data));
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!rel && NOT_OURS.test(e.name)) continue;
      const p = path.join(dir, e.name),
        r = rel + e.name;
      if (e.isDirectory()) walk(p, r + '/');
      else if (/\.(html|css|js|json|wasm|png|svg|jpg|webp|woff2|txt|glsl|wgsl)$/.test(e.name)) add('app/' + r, fs.readFileSync(p));
    }
  };
  walk(appDir, '');
  // native.js and gpu.js come from the branches of the helpers until they are part of the app folder
  for (const n of ['native.js', 'gpu.js'])
    if (!out.has('app/' + n))
      for (const d of addonDirs)
        for (const p of [path.join(d, n), path.join(d, 'core', n), path.join(d, 'gpu', n)])
          if (fs.existsSync(p) && !out.has('app/' + n)) {
            add('app/' + n, fs.readFileSync(p));
            say(`${n} from ${p}`);
          }
  // nothing is loaded from the internet: the fonts travel with the program
  let css = '/* Barlow and IBM Plex Mono, SIL Open Font License 1.1: see the licenses folder */\n';
  for (const [id, name, weights] of FONTS) {
    const dir = mod('@fontsource/' + id);
    for (const w of weights) {
      const range = Object.fromEntries(
        [
          ...fs
            .readFileSync(path.join(dir, w + '.css'), 'utf8')
            .matchAll(/\/\* [\w-]+?-(latin|latin-ext)-\d+-normal \*\/[^}]*?unicode-range: ([^;]+);/g),
        ].map(m => [m[1], m[2]]),
      );
      for (const s of ['latin', 'latin-ext']) {
        const f = `${id}-${s}-${w}-normal.woff2`;
        if (!range[s]) die('no character range for ' + f);
        add('app/fonts/' + f, fs.readFileSync(path.join(dir, 'files', f)));
        css += `@font-face{font-family:'${name}';font-weight:${w};font-display:block;src:url(${f}) format('woff2');unicode-range:${range[s]}}\n`;
      }
    }
  }
  add('app/fonts/fonts.css', css);
  let html = out.get('app/index.html').toString();
  const links = /[ \t]*<link[^>]+https:\/\/fonts\.(googleapis|gstatic)\.com[^>]*>\n?/g;
  if (!links.test(html) || !html.includes('<script src="app.js"></script>'))
    die('index.html has changed: its font links or its app.js line are not where this script expects them.');
  html = html
    .replace(links, '')
    .replace(
      '<link rel="stylesheet" href="app.css">',
      '<link rel="stylesheet" href="fonts/fonts.css">\n<link rel="stylesheet" href="app.css">\n<link rel="stylesheet" href="shell.css">',
    );
  html = html.replace('<script src="app.js"></script>', '<script src="shell.js"></script>\n<script src="app.js"></script>');
  if (/(src|href)="https?:/.test(html)) die('index.html still loads something from the internet.');
  add('app/index.html', html);
  for (const f of ['shell.js', 'shell.css']) add('app/' + f, fs.readFileSync(path.join(SHELL, 'page', f)));
  return out;
}
function program() {
  const files = pageFiles();
  for (const f of fs.readdirSync(SHELL)) if (/\.js$/.test(f)) files.set('desktop/' + f, fs.readFileSync(path.join(SHELL, f)));
  files.set('desktop/icon.png', fs.readFileSync(path.join(icons, 'millrace-256.png')));
  let git = '';
  try {
    git = execFileSync('git', ['-C', appDir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    /* not a work tree */
  }
  files.set(
    'package.json',
    Buffer.from(
      JSON.stringify({
        name: PKG.name,
        productName: PKG.productName,
        version: PKG.version,
        main: PKG.main,
        author: PKG.author,
        build: git,
        built: new Date().toISOString().slice(0, 10),
      }),
    ),
  );
  return files;
}
/* the archive format of Electron: sizes, a JSON table of contents, then the files end to end */
function asar(files) {
  const top = { files: {} },
    body = [];
  let at = 0;
  for (const [name, data] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const dirs = name.split('/'),
      leaf = dirs.pop();
    let d = top;
    for (const q of dirs) d = d.files[q] || (d.files[q] = { files: {} });
    const hash = b => crypto.createHash('sha256').update(b).digest('hex'),
      blocks = [];
    for (let i = 0; i < Math.max(1, data.length); i += 4194304) blocks.push(hash(data.subarray(i, i + 4194304)));
    d.files[leaf] = { size: data.length, integrity: { algorithm: 'SHA256', hash: hash(data), blockSize: 4194304, blocks }, offset: String(at) };
    body.push(data);
    at += data.length;
  }
  const text = Buffer.from(JSON.stringify(top)),
    pad = (4 - (text.length % 4)) % 4,
    head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(8 + text.length + pad, 4);
  head.writeUInt32LE(4 + text.length + pad, 8);
  head.writeInt32LE(text.length, 12);
  return Buffer.concat([head, text, Buffer.alloc(pad), ...body]);
}

/* ---------- what stays outside the archive ---------- */
// an add-on older than its own source refuses to start beside a newer native.js, and the program then solves in JavaScript
function stale(p) {
  const git = (...a) => execFileSync('git', ['-C', path.dirname(p), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const src = path.join(path.dirname(p), '..', '..'), // <piece>/bin/<target>/ lies in <piece>/
      js = path.join(src, '..', /core/.test(path.basename(p)) ? 'native.js' : 'gpu.js'),
      code = [`${src}/*.c`, `${src}/*.h`, `${src}/*.inc`, `${src}/src`, js];
    if (+git('log', '-1', '--format=%ct', '--', ...code) > +git('log', '-1', '--format=%ct', '--', p) || (git('status', '--porcelain', '--', ...code) && !git('status', '--porcelain', '--', p)))
      console.log(`  WARNING: ${path.basename(p)} for ${target} is older than its source. Run ${path.relative(process.cwd(), path.join(src, 'build.sh'))} ${target} first, or this package may solve in JavaScript only.`);
  } catch (e) {
    /* not under git: nothing to compare */
  }
}
function beside(res) {
  fs.mkdirSync(path.join(res, 'licenses'), { recursive: true });
  const step = path.join(appDir, 'step');
  if (!fs.existsSync(path.join(step, 'occt-import-js.wasm'))) die('the CAD reader (step/) is missing from ' + appDir + '.');
  fs.cpSync(step, path.join(res, 'step'), { recursive: true });
  const L = (from, to) => fs.copyFileSync(from, path.join(res, 'licenses', to));
  L(path.join(SHELL, 'THIRD-PARTY.txt'), 'THIRD-PARTY.txt');
  for (const f of fs.readdirSync(step))
    if (/^license/i.test(f)) L(path.join(step, f), f.replace(/^license\./i, '').replace(/\.txt$/, '-LICENSE.txt'));
  for (const [id] of FONTS) L(path.join(mod('@fontsource/' + id), 'LICENSE'), 'font-' + id + '-OFL.txt');
  // the add-ons for this system from the first folder that has them, wherever it keeps them
  fs.mkdirSync(path.join(res, 'addons'), { recursive: true });
  const found = {},
    look = (dir, deep, take) => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && deep < 6 && !/^(\.git|node_modules|desktop)$/.test(e.name)) look(p, deep + 1, take);
        else if (/^millrace-[\w-]+\.node$/.test(e.name) && p.split(path.sep).includes(target)) take(e.name, p);
      }
    };
  for (const d of addonDirs) look(d, 0, (n, p) => (found[n] = found[n] || p));
  for (const n in found) {
    fs.copyFileSync(found[n], path.join(res, 'addons', n));
    say(`${n} from ${found[n]}`);
    stale(found[n]);
  }
  if (!Object.keys(found).length) say('no native add-ons for ' + target + ' yet: this package solves with JavaScript');
  return Object.keys(found);
}
/* switches inside the Electron program itself (see electronjs.org, "Electron Fuses"): our program is not a general-purpose Node */
function fuses(file, set) {
  const b = fs.readFileSync(file),
    mark = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
  let at = b.indexOf(mark),
    n = 0;
  while (at >= 0) {
    const base = at + mark.length;
    if (b[base] === 1)
      for (const i in set) {
        const k = base + 2 + +i;
        if (+i < b[base + 1] && (b[k] === 0x30 || b[k] === 0x31)) b[k] = set[i] ? 0x31 : 0x30;
      }
    n++;
    at = b.indexOf(mark, base);
  }
  if (!n) die('the switches inside ' + path.basename(file) + ' were not found.');
  fs.writeFileSync(file, b);
}
// 0 run as Node, 2 NODE_OPTIONS, 3 --inspect, 7 extra rights for file://
const FUSES = { 0: false, 2: false, 3: !!process.env.MILLRACE_INSPECT, 7: false };

/* ---------- each system ---------- */
const unzip = () => {
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  execFileSync('unzip', ['-q', path.join(cache, 'electron', target + '.zip'), '-d', stage]);
};
const only = (dir, keep) => {
  for (const f of fs.readdirSync(dir)) if (!keep.test(f)) fs.rmSync(path.join(dir, f), { recursive: true });
};
async function flat() {
  unzip();
  const res = path.join(stage, 'resources');
  only(path.join(stage, 'locales'), /^en-US\.pak$/);
  fs.rmSync(path.join(res, 'default_app.asar'), { force: true });
  fs.writeFileSync(path.join(res, 'app.asar'), asar(program()));
  beside(res);
  fs.renameSync(path.join(stage, 'LICENSE'), path.join(res, 'licenses', 'Electron-LICENSE.txt'));
  fs.renameSync(path.join(stage, 'LICENSES.chromium.html'), path.join(res, 'licenses', 'Chromium-LICENSES.html'));
  if (os === 'win') {
    const exe = path.join(stage, 'Rillwork.exe');
    fs.renameSync(path.join(stage, 'electron.exe'), exe);
    fuses(exe, FUSES);
    await dress(exe);
    for (const f of ['case.ico']) fs.copyFileSync(path.join(icons, f), path.join(res, f));
  } else {
    fs.renameSync(path.join(stage, 'electron'), path.join(stage, 'millrace'));
    fuses(path.join(stage, 'millrace'), FUSES);
    fs.copyFileSync(path.join(icons, 'millrace-512.png'), path.join(res, 'millrace.png'));
  }
}
// our icon, name and version in the Windows program
async function dress(exe) {
  const R = await import(pathToFileURL(path.join(mod('resedit'), 'dist', 'index.js')).href),
    pe = R.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true }),
    res = R.NtExecutableResource.from(pe),
    groups = R.Resource.IconGroupEntry.fromEntries(res.entries),
    ico = R.Data.IconFile.from(fs.readFileSync(path.join(icons, 'millrace.ico')));
  if (!groups.length) die('no icon to replace in Electron.');
  R.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    groups[0].id,
    groups[0].lang,
    ico.icons.map(i => i.data),
  );
  const v = R.Resource.VersionInfo.fromEntries(res.entries)[0],
    [a, b, c] = PKG.version.split('.').map(Number),
    lang = v.getAllLanguagesForStringValues()[0];
  v.setFileVersion(a, b, c, 0, lang.lang);
  v.setProductVersion(a, b, c, 0, lang.lang);
  v.setStringValues(lang, {
    FileDescription: 'Rillwork',
    ProductName: 'Rillwork',
    CompanyName: 'Rillwork',
    InternalName: 'Rillwork',
    OriginalFilename: 'Rillwork.exe',
    LegalCopyright: 'Contains Electron and Chromium; see the licenses folder',
    FileVersion: PKG.version,
    ProductVersion: PKG.version,
  });
  v.removeStringValue(lang, 'SquirrelAwareVersion');
  v.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  fs.writeFileSync(exe, Buffer.from(pe.generate()));
}

if (os === 'mac')
  await (
    await import('./mac.mjs')
  ).default({ stage, target, arch, icons, cache, PKG, BUNDLE_ID, unzip, only, asar, program, beside, fuses, FUSES, say, die });
else await flat();
say('Put together ' + stage);
