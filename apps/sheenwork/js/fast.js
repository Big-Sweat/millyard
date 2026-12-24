/* The compiled engine: C turned into WebAssembly (see src/), with 4 numbers to an instruction, the same file on Windows and Mac.
   const m = SW.fast.wave() gives a fresh copy with its own memory:  m.x = its functions, m.room(bytes) = an address, m.f32 / m.f64 / m.u32(address, count) = views.
   Views go stale when room() grows the memory, so take all the room first. */
(function () {
  'use strict';
  const SW = globalThis.SW, fast = (SW.fast = {}), made = {};
  const bytes = (s) => { if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64'); const b = atob(s), o = new Uint8Array(b.length); for (let i = 0; i < o.length; i++) o[i] = b.charCodeAt(i); return o; };
  for (const name of ['wave', 'rays']) fast[name] = () => {
    const mod = made[name] || (made[name] = new WebAssembly.Module(bytes(SW.fastWasm[name]))), x = new WebAssembly.Instance(mod).exports, mem = x.memory; let top = (x.__heap_base.value + 63) & ~63;
    return { x, room(n) { const at = top; top = Math.ceil((top + n) / 64) * 64; const more = top - mem.buffer.byteLength; if (more > 0) { try { mem.grow(Math.ceil(more / 65536)); } catch (e) { throw Error('There isn’t enough free memory for the solver’s working space.'); } } return at; },
      f32: (a, n) => new Float32Array(mem.buffer, a, n), f64: (a, n) => new Float64Array(mem.buffer, a, n), u32: (a, n) => new Uint32Array(mem.buffer, a, n), put(v) { const at = this.room(v.byteLength + 64); new v.constructor(mem.buffer, at, v.length).set(v); return at; } };
  };
})();
