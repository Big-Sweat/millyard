/* Solves a full-wave case on every thread, as the app does. await team(id) -> [HH, VV, HV, VH] in square metres for each angle asked */
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads'), os = require('os'), SW = require('./load'), look = (a) => SW.look(a[0], a[1]);
if (!isMainThread) { const { q, rank } = workerData; try { SW.mom.run(SW.mom.ready(q.mesh, q.closed), { ...q, tx: q.tx.map(look), asks: q.asks.map(([i, r]) => [i, look(r)]) }, rank); parentPort.postMessage(''); } catch (e) { parentPort.postMessage(e.message); } }
else module.exports = async function (id, size = os.availableParallelism()) {
  const c = SW.cases[id], M = SW.mesh.prepare(c.make()), mesh = SW.remesh(M, SW.meshSize(M, SW.c0 / c.f, c.per)), N = SW.mom.basis(mesh).N, room = SW.mom.room(N, 2 * c.tx.length, size, c.asks.length), q = { mesh, closed: M.closed, k: (2 * Math.PI * c.f) / SW.c0, tx: c.tx, asks: c.asks, layers: c.layers, room, S: new Int32Array(new SharedArrayBuffer(64)) };
  const bad = (await Promise.all(Array.from({ length: size }, (_, rank) => new Promise((ok) => { const w = new Worker(__filename, { workerData: { q, rank } }); w.on('message', ok); w.on('error', (e) => ok(e.message)); })))).find(Boolean); if (bad) throw Error(bad);
  return { N, got: c.asks.map((_, i) => Array.from(room.out.subarray(4 * i, 4 * i + 4))) };
};
