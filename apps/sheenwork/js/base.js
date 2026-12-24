/* Sheenwork: names, constants and small helpers shared by the page, the workers and the tests.
   Every script adds to one global, SW, and runs unchanged in a page, a worker or Node.
   Conventions: SI units inside (metres, hertz, radians). Time factor e^{+jwt}, so a wave travelling along k is e^{-jk.r}.
   Radar cross-section  sigma = 4 pi |F|^2,  with F the far-field amplitude in metres: E_scattered = F e^{-jkr}/r for a 1 V/m wave. */
(function () {
  'use strict';
  const SW = globalThis.SW || (globalThis.SW = {});
  SW.name = 'Sheenwork'; SW.version = '0.1.0';
  SW.c0 = 299792458; // m/s, exact by definition of the metre
  SW.dB = (x) => 10 * Math.log10(x); SW.undB = (d) => Math.pow(10, d / 10);
  SW.dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  SW.cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  SW.unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
  /* Spherical angles as antenna engineers use them: theta from +z, phi from +x. H is horizontal (phi-hat), V is vertical (theta-hat). */
  SW.look = (theta, phi) => {
    const st = Math.sin(theta), ct = Math.cos(theta), sp = Math.sin(phi), cp = Math.cos(phi);
    return { r: [st * cp, st * sp, ct], V: [ct * cp, ct * sp, -st], H: [-sp, cp, 0] };
  };
  SW.logspace = (a, b, n) => Array.from({ length: n }, (_, i) => (n < 2 ? a : a * Math.pow(b / a, i / (n - 1))));
})();
