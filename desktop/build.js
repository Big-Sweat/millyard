/* Puts one app from ../apps into ./app with everything it needs to run offline, and writes the installer settings.
   node build.js [cribwork|rillwork|millyard]     or set APP=...     millyard is the launcher */
const fs = require('fs'), path = require('path');
const id = process.argv[2] || process.env.APP || 'cribwork', all = JSON.parse(fs.readFileSync(path.join(__dirname, 'apps.json'), 'utf8')), info = all[id];
if (!info) { console.error('No app called ' + id + '. Choose from: ' + Object.keys(all).join(', ')); process.exit(1); }
const src = info.launcher ? path.join(__dirname, 'launcher') : path.join(__dirname, '..', 'apps', id), out = path.join(__dirname, 'app');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });

/* the app's own files: everything the page loads, nothing used only for development */
const skip = new Set(['tests', 'src', 'tools', 'samples', 'desktop', 'dist', 'docs', 'node_modules', 'README.md', 'CONTRACT.md', 'HANDOVER.md', 'core', 'gpu', 'serve.js']);
const copy = (a, b) => { const s = fs.statSync(a); if (s.isDirectory()) { fs.mkdirSync(b, { recursive: true }); for (const f of fs.readdirSync(a)) copy(path.join(a, f), path.join(b, f)); } else fs.copyFileSync(a, b); };
for (const f of fs.readdirSync(src)) if (!skip.has(f) && !f.startsWith('.')) copy(path.join(src, f), path.join(out, f));

/* fonts from the package folder in place of the web font link */
let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8'), css = '';
const want = [...html.matchAll(/https:\/\/fonts\.googleapis\.com\/css2\?([^"']+)/g)].flatMap((m) => [...m[1].replace(/&amp;/g, '&').matchAll(/family=([^:&]+)(?::[^&]*?wght@([\d;.]+))?/g)].map((q) => [decodeURIComponent(q[1].replace(/\+/g, ' ')), (q[2] || '400').split(';')]));
fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
for (const [family, weights] of want) {
  const pkg = path.join(__dirname, 'node_modules', '@fontsource', family.toLowerCase().replace(/ /g, '-')); if (!fs.existsSync(pkg)) { console.warn('No offline copy of ' + family + '; the system font is used instead.'); continue; }
  for (const w of weights) for (const set of ['latin', 'latin-ext']) {
    const f = `${path.basename(pkg)}-${set}-${w}-normal.woff2`, from = path.join(pkg, 'files', f); if (!fs.existsSync(from)) continue;
    fs.copyFileSync(from, path.join(out, 'fonts', f));
    css += `@font-face{font-family:"${family}";font-weight:${w};font-display:swap;src:url(${f}) format("woff2");unicode-range:${set === 'latin' ? 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF' : 'U+0100-02BA,U+1E00-1E9F,U+1EF2-1EFF,U+2070-209C,U+20A0-20AB,U+2113'}}\n`;
  }
  if (fs.existsSync(path.join(pkg, 'LICENSE'))) fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(out, 'fonts', path.basename(pkg) + '-LICENSE.txt'));
}
fs.writeFileSync(path.join(out, 'fonts', 'fonts.css'), css);
html = html.replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>\s*/g, '').replace('</head>', '<link rel="stylesheet" href="fonts/fonts.css">\n</head>');
/* files double-clicked in the file manager arrive as if they had been dropped on the page */
if (!info.launcher) html = html.replace('</body>', `<script>if (window.shellApp) window.shellApp.onOpen((name, bytes) => { const d = new DataTransfer(); d.items.add(new File([bytes], name)); window.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); });</script>\n</body>`);
fs.writeFileSync(path.join(out, 'index.html'), html);
fs.writeFileSync(path.join(out, 'shell.json'), JSON.stringify({ id, name: info.name, about: info.about, appId: info.appId, native: info.native, launcher: !!info.launcher, open: info.open, tools: info.tools, preferences: info.preferences }, null, 1));
if (info.launcher) { fs.copyFileSync(path.join(__dirname, 'apps.json'), path.join(out, 'apps.json')); copy(path.join(__dirname, 'icons'), path.join(out, 'icons')); }

/* the multi-core engine, built beforehand in the app's own folder */
const native = path.join(src, 'desktop', 'native'), built = path.join(native, 'build', 'Release'); let has = false;
if (info.native && fs.existsSync(built)) {
  const to = path.join(__dirname, 'native'); fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(path.join(to, 'build', 'Release'), { recursive: true });
  for (const f of fs.readdirSync(native)) if (/^(index\.js|package\.json)$/.test(f)) fs.copyFileSync(path.join(native, f), path.join(to, f));
  for (const f of fs.readdirSync(built)) if (f.endsWith('.node')) { fs.copyFileSync(path.join(built, f), path.join(to, 'build', 'Release', f)); has = true; }
  copy(to, path.join(out, 'native')); // for `npm start`
}
if (info.launcher && !fs.existsSync(path.join(__dirname, 'packages'))) console.warn('No packages/ folder, so this launcher only offers what has been released. node pack.js makes one.');
if (info.native && !has) console.warn('The multi-core engine isn’t built, so this copy runs on one core. See apps/' + id + '/desktop/native.');
const icon = path.join(__dirname, 'icons', id + '.png'); if (fs.existsSync(icon)) { fs.copyFileSync(icon, path.join(__dirname, 'icon.png')); fs.copyFileSync(icon, path.join(out, 'icon.png')); }

const name = info.name + '-${version}-${os}-${arch}.${ext}';
fs.writeFileSync(path.join(__dirname, 'builder.json'), JSON.stringify({
  appId: info.appId, productName: info.name, copyright: 'Copyright © 2026 the Millyard contributors', artifactName: name, asar: true, npmRebuild: false, publish: null,
  extraMetadata: { name: id, productName: info.name, description: info.about, homepage: 'https://github.com/Big-Sweat/millyard', desktopName: id + '.desktop' },
  directories: { output: 'out/' + id, buildResources: 'icons' }, files: ['main.js', 'programs.js', 'zip.js', 'preload.js', 'icon.png', ...(info.launcher ? ['preload-launcher.js', 'launcher-test.js'] : []), 'app/**/*', '!app/native/**'],
  extraResources: [...(has ? [{ from: 'native', to: 'native' }] : []), ...(info.launcher && fs.existsSync(path.join(__dirname, 'packages')) ? [{ from: 'packages', to: 'packages' }] : [])], fileAssociations: info.files.map((f) => ({ ext: f.ext, name: f.name, role: f.role })),
  win: { executableName: id, target: ['nsis'], icon: 'icons/' + id + '.png' }, nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, shortcutName: info.name },
  mac: { target: ['dmg'], category: 'public.app-category.developer-tools', icon: 'icons/' + id + '.png', identity: '-', hardenedRuntime: false, gatekeeperAssess: false }, // '-' signs it for this machine only: Apple silicon refuses to start anything without a signature
  linux: { executableName: id, target: info.launcher ? ['AppImage', 'deb'] : ['AppImage'], syncDesktopName: true, category: 'Science', icon: 'icons/' + id + '.png', maintainer: 'Millyard contributors <noreply@users.noreply.github.com>', synopsis: info.about }
}, null, 2));
console.log(info.name + ' is ready in desktop/app' + (has ? ', with the multi-core engine.' : '.'));
