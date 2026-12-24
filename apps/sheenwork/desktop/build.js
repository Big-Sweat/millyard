/* Copies the page into ./app with its fonts, so the window needs no internet. Cut down from desktop/build.js, which is left as it is. */
const fs = require('fs'), path = require('path'), src = path.join(__dirname, '..'), out = path.join(__dirname, 'app');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
for (const f of ['css', 'js', 'vendor']) fs.cpSync(path.join(src, f), path.join(out, f), { recursive: true });
for (const [f, d] of [['NOTICE', src], ['LICENSE-MIT', path.join(src, '..', '..')], ['LICENSE-APACHE', path.join(src, '..', '..')]]) fs.copyFileSync(path.join(d, f), path.join(out, f));
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8'), css = '';
for (const [family, weights] of [['Barlow', [400, 500, 600, 700]], ['Barlow Semi Condensed', [400, 500, 600]]]) {
  const id = family.toLowerCase().replace(/ /g, '-'), pkg = path.join(__dirname, 'node_modules', '@fontsource', id); if (!fs.existsSync(pkg)) { console.warn('No offline copy of ' + family + '. Run npm install first.'); continue; }
  for (const w of weights) for (const [set, range] of [['latin', 'U+0000-00FF,U+2000-206F,U+2122,U+2212'], ['latin-ext', 'U+0100-02BA,U+2070-209C']]) { const f = `${id}-${set}-${w}-normal.woff2`; fs.copyFileSync(path.join(pkg, 'files', f), path.join(out, 'fonts', f)); css += `@font-face{font-family:"${family}";font-weight:${w};src:url(${f}) format("woff2");unicode-range:${range}}\n`; }
  fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(out, 'fonts', id + '-LICENSE.txt'));
}
fs.writeFileSync(path.join(out, 'fonts', 'fonts.css'), css);
fs.writeFileSync(path.join(out, 'index.html'), html.replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>\s*/g, '').replace('</head>', '<link rel="stylesheet" href="fonts/fonts.css">\n</head>'));
console.log('Sheenwork is ready in desktop/app.');
