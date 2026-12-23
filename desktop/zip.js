/* Reads and writes plain .zip files, enough for program packages: no encryption, no archives over 4 GB. */
const zlib = require('zlib'), fs = require('fs'), path = require('path');

/* files: [{ name:'js/app.js', data:Buffer }] -> Buffer */
exports.write = function (files) {
  const parts = [], dir = []; let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), packed = zlib.deflateRawSync(f.data, { level: 9 }), use = packed.length < f.data.length, body = use ? packed : f.data, crc = zlib.crc32(f.data) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(use ? 8 : 0, 8); h.writeUInt16LE(0x5b21, 12); // a fixed date, so the same files always give the same package
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    parts.push(h, name, body); dir.push(c, name); at += 30 + name.length + body.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
};

/* unpacks a zip Buffer into a folder. Refuses names that would land outside it. */
exports.extract = function (buf, to) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw Error('The package is damaged.');
  let p = buf.readUInt32LE(e + 16), n = buf.readUInt16LE(e + 10), total = 0; const root = path.resolve(to);
  for (; n--;) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw Error('The package is damaged.');
    const how = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), packed = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), skip = buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + skip;
    const file = path.resolve(root, name);
    if (file !== root && !file.startsWith(root + path.sep)) throw Error('The package holds a file that doesn’t belong in it.');
    if (name.endsWith('/')) { fs.mkdirSync(file, { recursive: true }); continue; }
    if ((total += size) > 2e9) throw Error('The package is too big.');
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), raw = buf.subarray(start, start + packed), data = how === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : raw;
    if (data.length !== size || zlib.crc32(data) >>> 0 !== crc) throw Error('The package is damaged.');
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data);
  }
};
