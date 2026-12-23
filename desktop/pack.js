/* Makes the packages the launcher installs, and the catalog that lists them.
   node pack.js [folder to write to, or packages/, which goes into the launcher's installer] [version]     The engines come from prebuilds/<system>-<processor>/*.node, or from a build made on this computer. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process'), zip = require('./zip'), { SHELL } = require('./programs');
const to = path.resolve(process.argv[2] || path.join(__dirname, 'packages')), version = (process.argv[3] || require('./package.json').version).replace(/^v/, ''), all = JSON.parse(fs.readFileSync(path.join(__dirname, 'apps.json'), 'utf8')), app = path.join(__dirname, 'app');
fs.mkdirSync(to, { recursive: true }); for (const f of fs.readdirSync(to)) if (/-package\.zip$|^catalog\.json$/.test(f)) fs.rmSync(path.join(to, f)); // an older set would go into the installer as well
const apps = [];
const walk = (d, at) => fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), at + e.name + '/') : [{ name: at + e.name, data: fs.readFileSync(path.join(d, e.name)) }]));
for (const id of Object.keys(all)) {
  const info = all[id]; if (info.launcher) continue;
  execFileSync(process.execPath, [path.join(__dirname, 'build.js'), id], { stdio: 'inherit' });
  if (info.native) {
    const from = path.join(__dirname, '..', 'apps', id, 'desktop', 'native'), n = path.join(app, 'native'), here = path.join(from, 'build', 'Release'), ready = path.join(__dirname, 'prebuilds'), sets = [];
    if (fs.existsSync(ready)) for (const tag of fs.readdirSync(ready)) sets.push([tag, path.join(ready, tag)]); else if (fs.existsSync(here)) sets.push([process.platform + '-' + process.arch, here]);
    fs.rmSync(n, { recursive: true, force: true }); fs.mkdirSync(n, { recursive: true }); for (const f of ['index.js', 'package.json']) fs.copyFileSync(path.join(from, f), path.join(n, f));
    for (const [tag, d] of sets) for (const f of fs.readdirSync(d)) if (f.endsWith('.node')) { fs.mkdirSync(path.join(n, 'prebuilds', tag), { recursive: true }); fs.copyFileSync(path.join(d, f), path.join(n, 'prebuilds', tag, f)); }
    console.log(info.name + ': engine for ' + (sets.map((s) => s[0]).join(', ') || 'no system, so it runs on one core'));
  }
  for (const f of ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']) fs.copyFileSync(path.join(__dirname, '..', f), path.join(app, f));
  const data = zip.write(walk(app, '')), file = info.name + '-' + version + '-package.zip'; fs.writeFileSync(path.join(to, file), data);
  apps.push({ id, name: info.name, question: info.question, about: info.about, color: info.color, tools: info.tools, version, shell: SHELL, file, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') });
  console.log(file + ', ' + (data.length / 1e6).toFixed(1) + ' MB');
}
fs.writeFileSync(path.join(to, 'catalog.json'), JSON.stringify({ format: 1, version, shell: SHELL, apps }, null, 1));
