const TR = require('./load'); let bad = 0;
const ok = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x === undefined ? '' : ' ' + x)); if (!c) bad++; };
const v = (s, x = 2, y = 3, z = 5, t = 7) => TR.val({ fn: s }, t, x, y, z);
for (const [s, r] of [['1+2*3', 7], ['-2^2', -4], ['2^-1', 0.5], ['2^3^2', 512], ['(1+2)*3', 9], ['x*y-z', 1], ['sqrt(x^2+y^2+12)', 5], ['if(x>1,10,20)', 10], ['x>5?1:2', 2], ['x>1 && y<2 ? 1 : 0', 0], ['1e6*sin(pi/2)*time', 7e6], ['1.5e-3', 0.0015], ['.5*x', 1], ['max(1,x,y)', 3], ['10%4', 2], ['step(x-3)', 0], ['2**3', 8], ['-x', -2], ['3--2', 5], ['ln(e)', 1], ['atan2(1,1)*4/pi', 1], ['', 0]]) ok(s, Math.abs(v(s) - r) < 1e-9 * Math.max(1, Math.abs(r)), v(s));
for (const s of ['constructor', 'x=1', 'alert(1)', 'x.y', '1+', 'sin()', 'sin(1,2)', '(1', '1 2', 'toString(1)', '"a"', 'x[0]']) { let m = ''; try { v(s); } catch (e) { m = e.message; } ok('refuses ' + s, !!m, m); }
ok('extra names', TR.compileFn('sqrt(sx^2+3*sxy^2)', ['sx', 'sxy'])(0, 0, 0, 0, 0, 0, 3, 4) - Math.sqrt(57) < 1e-12);
ok('table', TR.val({ tab: [[0, 0], [2, 10]] }, 1) === 5 && TR.val({ tab: [[0, 0], [2, 10]] }, 9) === 10);
for (const q in TR.Q) for (const u of ['mm', 'm', 'in', 'ft', 'inksi']) if (Math.abs(TR.fromShown(TR.toShown(300, q, u), q, u) - 300) > 1e-9) ok('unit ' + q + ' ' + u, false);
ok('inches', Math.abs(TR.toShown(0.0254, 'length', 'in') - 1) < 1e-12); ok('psi', Math.abs(TR.toShown(6894.757293168, 'stress', 'in') - 1) < 1e-9); ok('boiling', Math.abs(TR.toShown(373.15, 'temp', 'in') - 212) < 1e-9);
process.exit(bad ? 1 : 0);
