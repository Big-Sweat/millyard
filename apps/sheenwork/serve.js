#!/usr/bin/env node
/* Runs Sheenwork on this computer: node serve.js [port]   Needs only Node, nothing to install. */
const http = require('http'), fs = require('fs'), path = require('path');
const root = __dirname, port = +process.argv[2] || 8644;
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', wasm: 'application/wasm', json: 'application/json', png: 'image/png', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8' };
http.createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400).end(); return; }
  if (p === '/system.json') { const os = require('os'); const g = require('./desktop/graphics'); Promise.all([g.card(), g.free()]).then(([card, free]) => res.writeHead(200, { 'Content-Type': types.json, 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' }).end(JSON.stringify({ total: os.totalmem(), free, card }))); return; }
  const file = path.normalize(path.join(root, p.endsWith('/') ? p + 'index.html' : p));
  if (!file.startsWith(root + path.sep) || path.relative(root, file).startsWith('.git')) { res.writeHead(403).end('Not allowed'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file).slice(1)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' }).end(data);
  });
}).listen(port, '127.0.0.1', () => console.log('Sheenwork is running. Open http://localhost:' + port));
