/* A fingerprint of every example after 12 iterations. Run it before and after a change that should leave ordinary cases alone, and compare the two lists:
   node tests/prints.js > before.txt      THREADS does not change them; NATIVE=0 does */
process.env.CARD = '0';
process.env.QUIET = '1';
const MR = require('./load.js'),
  H = require('crypto');
for (const x of MR.testCases()) {
  const S = MR.testSolver(x);
  for (let i = 0; i < 12; i++) S.tr ? S.advance(2) : S.iterate();
  const h = H.createHash('md5');
  for (const k of ['u', 'v', 'w', 'p', 'T', 'k', 'e', 'nt', 'mut', 'md']) h.update(Buffer.from(S[k].buffer, S[k].byteOffset, S[k].byteLength));
  console.log(x.id, S.m.nc, h.digest('hex'));
}
process.exit(0);
