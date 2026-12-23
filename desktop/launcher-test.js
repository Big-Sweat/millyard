/* Used by the build machines: installs every program from a folder of packages into an empty place, opens each one, removes one.
   millyard --self-test --source=<folder made by pack.js> --home=<empty folder> */
const { app } = require('electron'), { spawn } = require('child_process'), path = require('path'), fs = require('fs');
module.exports = function ({ win, programs, base }) {
  const out = (o) => { console.log('SELF-TEST ' + JSON.stringify(o)); setTimeout(() => app.exit(o.ok ? 0 : 1), 300); }, bad = [], said = {};
  win.webContents.on('console-message', (e) => { if (e.level === 'error') bad.push(String(e.message).slice(0, 300)); }); setTimeout(() => out({ ok: false, why: 'timed out', bad, said }), 400000);
  const page = (js) => win.webContents.executeJavaScript(js), pause = (t) => new Promise((r) => setTimeout(r, t)), press = (n, t) => page(`(() => { const p = document.querySelector('[aria-label="${n}"]'), b = [...p.querySelectorAll('button')].find((x) => x.textContent === '${t}'); if (!b || b.disabled) return false; b.click(); return true; })()`);
  /* the buttons beside a program, once they read as expected or after 20 seconds */
  const shows = async (name, want) => { let t = ''; for (let i = 0; i < 100; i++) { t = await page(`document.querySelector('[aria-label="${name}"] .do').textContent`); if (want.test(t)) break; await pause(200); } return t; };
  const start = (id) => new Promise((done) => { // the program is started just as the Open button does, plus its own self-test
    const c = programs.command(id, { extra: ['--self-test', '--home=' + base] }), p = spawn(c.exe, c.args, { stdio: ['ignore', 'pipe', 'pipe'] }); let s = ''; p.stdout.on('data', (d) => { s += d; }); p.stderr.on('data', (d) => { s += d; }); const t = setTimeout(() => p.kill(), 250000);
    p.on('close', () => { clearTimeout(t); const m = /SELF-TEST (\{.*\})/.exec(s); let r = null; try { r = JSON.parse(m[1]); } catch (e) { /* below */ } done(r || { ok: false, why: 'it said nothing: ' + s.slice(-600) }); });
  });
  win.webContents.once('did-finish-load', async () => {
    try {
      await programs.check(); await pause(400); const names = programs.state().programs.map((p) => [p.id, p.name]); let ok = names.length > 0 && !programs.problem;
      for (const [id, name] of names) {
        let hit = false; for (let i = 0; i < 100 && !hit; i++) { hit = await press(name, 'Install'); if (!hit) await pause(200); } if (!hit) throw Error('no Install button for ' + name + '. It says: ' + (await page('document.body.innerText.slice(0, 600)'))); for (let i = 0; i < 600 && (!programs.installed(id) || programs.busy.has(id)); i++) await pause(100);
        const shown = await shows(name, /^Open/), r = await start(id); said[id] = { installed: (programs.installed(id) || {}).version, buttons: shown, opened: r.ok, solved: r.solved, engine: r.engine, why: r.why, bad: r.bad, cores: r.cores }; ok = ok && r.ok && /Open/.test(shown);
      }
      const [last, name] = names[names.length - 1]; programs.remove(last); const gone = /^Install$/.test(await shows(name, /^Install$/)) && !programs.installed(last) && !fs.existsSync(path.join(base, 'programs', last));
      out({ ok: ok && gone && !bad.length, platform: process.platform, arch: process.arch, removed: gone, problem: programs.problem, errors: [...programs.errors.values()], said, bad });
    } catch (e) { out({ ok: false, why: String((e && e.stack) || e), said, bad, problem: programs && programs.problem, errors: programs ? [...programs.errors.values()] : [] }); }
  });
};
