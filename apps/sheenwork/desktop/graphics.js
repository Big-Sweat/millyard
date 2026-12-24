/* The graphics card's name and memory, which WebGPU keeps to itself. Only reads. null when it can't tell. */
const os = require('os'), { execFile } = require('child_process');
const run = (cmd, args) => new Promise((ok) => execFile(cmd, args, { windowsHide: true, timeout: 5000 }, (e, out) => ok(e && !out ? '' : String(out))));
let kept = null;
module.exports = () => (kept = kept || (async () => {
  if (process.platform === 'darwin') return { name: (await run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'])).trim(), bytes: 0.65 * os.totalmem() }; // shared with the processor
  if (process.platform !== 'win32') return null;
  const key = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', reg = require('path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ask = (v) => run(reg, ['query', key, '/s', '/v', v]), [a, b] = await Promise.all([ask('HardwareInformation.qwMemorySize'), ask('DriverDesc')]);
  const read = (t) => { const m = new Map(); let at = ''; for (const l of t.split(/\r?\n/)) { const k = /\\(\d{4})\s*$/.exec(l), v = /REG_\w+\s+(.*\S)/.exec(l); if (k) at = k[1]; else if (v && at) m.set(at, v[1]); } return m; }, names = read(b); let best = null;
  for (const [k, v] of read(a)) { const bytes = Number(v); if (bytes > (best ? best.bytes : 0)) best = { name: names.get(k) || '', bytes }; } return best;
})().catch(() => null));
