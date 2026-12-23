#!/usr/bin/env python3
"""Checks the signatures of a Mac program without a Mac: every page of code against its hash, and every file in every bundle
against the seal of that bundle, the way macOS does before it runs or opens it. Usage: check-mac.py <Rillwork.app>"""
import hashlib, os, plistlib, re, struct, sys

app = sys.argv[1].rstrip('/')
bad, seen = [], []


def machos(b):
    """slices of a program file as (offset, size)"""
    m = b[:4]
    if m == b'\xcf\xfa\xed\xfe':
        return [(0, len(b))]
    if m == b'\xca\xfe\xba\xbe':
        n = struct.unpack('>I', b[4:8])[0]
        if n > 20:
            return []
        return [struct.unpack('>5I', b[8 + 20 * i:28 + 20 * i])[2:4] for i in range(n)]
    return []


def signature(b, name):
    """returns {cdhash, ident, flags, special, team} of a thin Mach-O file after checking its code"""
    ncmd, at = struct.unpack('<I', b[16:20])[0], 32
    sig = None
    for _ in range(ncmd):
        cmd, size = struct.unpack('<II', b[at:at + 8])
        if cmd == 0x1d:
            sig = struct.unpack('<II', b[at + 8:at + 16])
        if cmd == 0x32:  # build version: platform, lowest system
            v = struct.unpack('<I', b[at + 12:at + 16])[0]
        at += size
    if not sig:
        bad.append(name + ': not signed')
        return None
    s = b[sig[0]:sig[0] + sig[1]]
    magic, _, count = struct.unpack('>III', s[:12])
    if magic != 0xfade0cc0:
        bad.append(name + ': the signature cannot be read')
        return None
    blobs = {}
    for i in range(count):
        t, o = struct.unpack('>II', s[12 + 8 * i:20 + 8 * i])
        blobs[t] = s[o:o + struct.unpack('>I', s[o + 4:o + 8])[0]]
    best = None
    for t, cd in blobs.items():
        if t != 0 and not 0x1000 <= t < 0x1005:
            continue
        _, _, ver, flags, hoff, ioff, nspec, ncode, limit, hsize, htype, plat, pshift = struct.unpack('>IIIIIIIIIBBBB', cd[:40])
        algo = {1: 'sha1', 2: 'sha256', 3: 'sha256', 4: 'sha384'}[htype]
        if ver >= 0x20400:
            limit = struct.unpack('>Q', cd[56:64])[0] or limit
        H = lambda d: hashlib.new(algo, d).digest()[:hsize]
        slot = lambda i: cd[hoff + i * hsize:hoff + (i + 1) * hsize]
        page = 1 << pshift
        if limit != sig[0]:
            bad.append(name + ': the signature does not cover the whole program')
        for i in range(ncode):
            if H(b[i * page:min((i + 1) * page, limit)]) != slot(i):
                bad.append(f'{name}: page {i} does not match its hash')
                break
        special = {i: slot(-i) for i in range(1, nspec + 1) if any(slot(-i))}
        for i, kind in ((2, 2), (5, 5), (7, 7)):
            if i in special and H(blobs.get(kind, b'')) != special[i]:
                bad.append(f'{name}: part {i} of the signature does not match')
        ident = cd[ioff:cd.index(b'\0', ioff)].decode()
        r = {'cdhash': hashlib.new(algo, cd).digest()[:20], 'ident': ident, 'flags': flags, 'special': special, 'H': H, 'ent': blobs.get(5, b'')[8:]}
        if htype == 2 or best is None:
            best = r
    return best


def code(path, name):
    b = open(path, 'rb').read()
    out = [signature(b[o:o + n], name) for o, n in machos(b)]
    if out:
        seen.append((name, out[0]))
    return out


def main_program(bundle):
    """(folder holding Info.plist, folder that is sealed, main program)"""
    if bundle.endswith('.framework'):
        v = os.path.join(bundle, 'Versions', os.readlink(os.path.join(bundle, 'Versions', 'Current')))
        info = os.path.join(v, 'Resources', 'Info.plist')
        exe = plistlib.load(open(info, 'rb')).get('CFBundleExecutable') or os.path.basename(bundle)[:-10]
        return info, v, os.path.join(v, exe)
    info = os.path.join(bundle, 'Contents', 'Info.plist')
    exe = plistlib.load(open(info, 'rb')).get('CFBundleExecutable') or os.path.basename(bundle)[:-4]
    return info, os.path.join(bundle, 'Contents'), os.path.join(bundle, 'Contents', 'MacOS', exe)


def check(bundle):
    info, root, exe = main_program(bundle)
    name = os.path.relpath(bundle, os.path.dirname(app))
    sigs = code(exe, name)
    seal = os.path.join(root, '_CodeSignature', 'CodeResources')
    if not os.path.exists(seal):
        bad.append(name + ': the bundle is not sealed')
        return sigs
    raw = open(seal, 'rb').read()
    for s in sigs:
        if s and s['H'](open(info, 'rb').read()) != s['special'].get(1):
            bad.append(name + ': Info.plist was changed after signing')
        if s and s['H'](raw) != s['special'].get(3):
            bad.append(name + ': the seal was changed after signing')
    p = plistlib.loads(raw)
    files, rules = p['files2'], [(re.compile(k), v if isinstance(v, dict) else {}) for k, v in p['rules2'].items()]
    left = set(files)
    for d, dirs, names in os.walk(root):
        for n in list(dirs):
            q = os.path.join(d, n)
            r = os.path.relpath(q, root)
            if r == '_CodeSignature':
                dirs.remove(n)
            elif os.path.islink(q):
                names.append(n)
            elif re.search(r'\.(app|framework|xpc|bundle)$', n) and (os.path.exists(os.path.join(q, 'Contents', 'Info.plist')) or os.path.exists(os.path.join(q, 'Versions'))):
                dirs.remove(n)
                inner = check(q)
                want = files.get(r)
                left.discard(r)
                if not want or 'cdhash' not in want:
                    bad.append(f'{name}: {r} is not in the seal')
                elif inner and inner[0] and want['cdhash'] != inner[0]['cdhash']:
                    bad.append(f'{name}: {r} was signed again after it was sealed')
        for n in names:
            q = os.path.join(d, n)
            r = os.path.relpath(q, root)
            if os.path.samefile(q, exe) and not os.path.islink(q):
                continue
            hit = max(((v.get('weight', 1), v) for k, v in rules if k.search(r)), key=lambda t: t[0], default=(0, {}))[1]
            if hit.get('omit'):
                continue
            want = files.get(r)
            left.discard(r)
            if want is None:
                bad.append(f'{name}: {r} is not in the seal')
            elif isinstance(want, dict) and 'symlink' in want:
                if not os.path.islink(q) or os.readlink(q) != want['symlink']:
                    bad.append(f'{name}: the link {r} changed')
            elif isinstance(want, dict) and 'cdhash' in want:
                c = code(q, name + ' > ' + r)
                if not c or not c[0] or c[0]['cdhash'] != want['cdhash']:
                    bad.append(f'{name}: {r} was signed again after it was sealed')
            else:
                b = open(q, 'rb').read()
                h2 = want.get('hash2') if isinstance(want, dict) else None
                if h2 and hashlib.sha256(b).digest() != h2 or not h2 and hashlib.sha1(b).digest() != (want.get('hash') if isinstance(want, dict) else want):
                    bad.append(f'{name}: {r} was changed after signing')
                if machos(b):
                    code(q, name + ' > ' + r)
    for r in left:
        if not (isinstance(files[r], dict) and files[r].get('optional')):
            bad.append(f'{name}: {r} is in the seal but missing')
    return sigs


check(app)
for n, s in seen:
    if s:
        kind = ('ad hoc' if s['flags'] & 2 else 'signed') + (', hardened runtime' if s['flags'] & 0x10000 else '')
        rights = re.findall(rb'<key>([^<]+)</key>', s['ent'])
        print(f"  {n}: {kind}, {s['ident']}" + (', may ' + ' '.join(r.decode().split('.')[-1] for r in rights) if rights else ''))
if bad:
    print('Broken signatures:\n  ' + '\n  '.join(bad[:40]), file=sys.stderr)
    sys.exit(1)
print(f'  {len(seen)} programs and libraries checked, all seals hold')
