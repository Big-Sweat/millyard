/* Reads the crash report that Electron leaves on this computer after a process died (nothing is sent anywhere)
   and says which piece was at work: the address that failed, or else the nearest of our add-ons on the way there. */
'use strict';
const fs = require('fs'),
  path = require('path');
const OURS = /^millrace-(core|gpu)[\w-]*\.node$/i,
  DRIVER =
    /^(nvopencl|nvcuda|nvrtc|nvoglv|nvidia-|libnvidia|libcuda|nvwgf|amdocl|libamdocl|libamdhip|amdxc|atidx|igdrcl|igc|libigdrcl|libigc|opencl|libopencl|vulkan|libvulkan|libpocl|pocl|metal|agx|applegpu)/i;

function parse(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 4) !== 'MDMP') return null;
  const streams = {},
    dir = b.readUInt32LE(12);
  for (let i = 0; i < b.readUInt32LE(8); i++) streams[b.readUInt32LE(dir + 12 * i)] = b.readUInt32LE(dir + 12 * i + 8);
  if (!streams[6] || !streams[4]) return null;
  const name = at =>
    b
      .toString('utf16le', at + 4, at + 4 + b.readUInt32LE(at))
      .split(/[\\/]/)
      .pop();
  const modules = [];
  for (let i = 0, m = streams[4] + 4; i < b.readUInt32LE(streams[4]); i++, m += 108)
    modules.push({ base: b.readBigUInt64LE(m), size: BigInt(b.readUInt32LE(m + 8)), name: name(b.readUInt32LE(m + 20)) });
  const at = a => modules.find(m => a >= m.base && a < m.base + m.size),
    x = streams[6],
    thread = b.readUInt32LE(x),
    code = b.readUInt32LE(x + 8),
    regs = b.readUInt32LE(x + 164), // the registers of that thread
    arm = streams[7] && b.readUInt16LE(streams[7]) === 12,
    // the instruction that failed; the record itself names the address it wanted, except on Windows
    failed = at(b.readBigUInt64LE(regs + (arm ? 264 : 248))) || at(b.readBigUInt64LE(x + 24));
  // go up the stack of the thread that failed and note our pieces and drivers in the order they come
  const way = failed ? [failed.name] : [];
  if (streams[3])
    for (let i = 0, t = streams[3] + 4; i < b.readUInt32LE(streams[3]); i++, t += 48) {
      if (b.readUInt32LE(t) !== thread) continue;
      const size = b.readUInt32LE(t + 32),
        from = b.readUInt32LE(t + 36);
      for (let k = 0; k + 8 <= size && from + k + 8 <= b.length; k += 8) {
        const m = at(b.readBigUInt64LE(from + k));
        if (m && (OURS.test(m.name) || DRIVER.test(m.name)) && !way.includes(m.name)) way.push(m.name);
      }
    }
  const ours = way.find(n => OURS.test(n)),
    driver = way.find(n => DRIVER.test(n));
  return { code, failed: failed ? failed.name : '', way, piece: ours ? OURS.exec(ours)[1].toLowerCase() : driver ? 'gpu' : '', driver: driver || '' };
}
function newest(dir, since) {
  let best = null;
  const look = d => {
    let list = [];
    try {
      list = fs.readdirSync(d, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) look(p);
      else if (/\.dmp$/.test(e.name)) {
        const t = fs.statSync(p).mtimeMs;
        if (t >= since && (!best || t > best.t)) best = { p, t };
      }
    }
  };
  look(dir);
  return best && best.p;
}
// the report is written while the process goes down, so give it a moment
exports.cause = async (dir, since) => {
  for (let i = 0; i < 15; i++) {
    const f = newest(dir, since);
    if (f)
      try {
        const r = parse(f);
        if (r) return r;
      } catch (e) {
        /* not complete yet */
      }
    await new Promise(r => setTimeout(r, 200));
  }
  return null;
};
exports.parse = parse;
// keep the last few reports, for whoever has to look into one
exports.tidy = (dir, keep = 5) => {
  const all = [],
    look = d => {
      try {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) look(p);
          else if (/\.dmp$/.test(e.name)) all.push([fs.statSync(p).mtimeMs, p]);
        }
      } catch (e) {
        /* no reports yet */
      }
    };
  look(dir);
  for (const [, p] of all.sort((a, b) => b[0] - a[0]).slice(keep))
    try {
      fs.unlinkSync(p);
    } catch (e) {
      /* in use */
    }
};
