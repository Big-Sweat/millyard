/* The one worker that talks to the graphics card. The page sends { id, fn, a } and gets { id, r } or { id, error } back. */
importScripts('base.js', 'card.js');
(function () {
  'use strict';
  const { card } = globalThis.SW, jobs = {
    /* the card, and how quick it is next to the one the forecasts were measured on */
    async wake() {
      const h = await card.ready(); if (!h.ok) return { ok: false, why: h.why }; const trial = async (N) => { const A = new Float32Array(2 * N * N); let r = 11; for (let i = 0; i < A.length; i++) { r = (r * 48271) % 2147483647; A[i] = r / 2147483647 - 0.5; } return (await card.solve(A, new Float64Array(8 * N).fill(1), N, 4)).solve / 1000 / card.work(N); };
      await trial(300); return { ok: true, name: h.name, pace: Math.max(0.3, await trial(5000)) };
    },
    solve: ({ A, X, N, sides, S, done }) => card.solve(A, X, N, sides, S, done),
    lose: () => card.lose()
  };
  onmessage = async (e) => { const { id, fn, a } = e.data; try { postMessage({ id, r: await jobs[fn](a) }); } catch (x) { postMessage({ id, error: String((x && x.message) || x) }); } };
})();
