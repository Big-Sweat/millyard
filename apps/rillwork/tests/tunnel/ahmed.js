/* The Ahmed body, the standard simplified car, in the published dimensions (metres): 1.044 x 0.389 x 0.288, front edges rounded with 0.1, slant 0.222 long,
   0.05 above the ground, on four round legs of 0.03. ERCOFTAC knowledge base wiki, case AC1-05. ahmed(angle, legs) -> STL file as a Buffer */
module.exports = (angle, legs) => {
  const a = (angle * Math.PI) / 180,
    [L, W, H, R, S, G] = [1.044, 0.389, 0.288, 0.1, 0.222, 0.05],
    ring = (x, d, top = H - d) => [[x, d, d - W / 2], [x, d, W / 2 - d], [x, top, W / 2 - d], [x, top, d - W / 2]],
    P = [],
    T = [],
    quad = (p, q, r, s) => T.push([p, q, r], [p, r, s]);
  for (let i = 0; i <= 40; i++) P.push(ring(R - R * Math.cos((Math.PI / 80) * i), R - R * Math.sin((Math.PI / 80) * i)));
  P.push(ring(L - S * Math.cos(a), 0), ring(L, 0, H - S * Math.sin(a)));
  quad(P[0][3], P[0][2], P[0][1], P[0][0]);
  for (let i = 1; i < P.length; i++) for (let k = 0; k < 4; k++) quad(P[i - 1][(k + 1) % 4], P[i][(k + 1) % 4], P[i][k], P[i - 1][k]);
  quad(...P[P.length - 1]);
  if (legs)
    for (const x of [0.202, 0.672])
      for (const z of [-0.16375, 0.16375])
        for (let i = 0; i < 32; i++) {
          const at = (k, y) => [x + 0.015 * Math.cos((Math.PI / 16) * k), y, z + 0.015 * Math.sin((Math.PI / 16) * k)],
            j = (i + 1) % 32;
          quad(at(i, -G), at(i, 0.004), at(j, 0.004), at(j, -G));
          T.push([[x, -G, z], at(i, -G), at(j, -G)], [[x, 0.004, z], at(j, 0.004), at(i, 0.004)]);
        }
  const b = Buffer.alloc(84 + 50 * T.length);
  b.writeUInt32LE(T.length, 80);
  T.forEach((t, i) => t.flat().forEach((v, k) => b.writeFloatLE(v, 96 + 50 * i + 4 * k)));
  return b;
};
