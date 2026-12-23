#!/usr/bin/env python3
"""Draws the Rillwork icons and writes millrace.ico, case.ico, millrace.icns, case.icns, setup.bmp and PNG files into a folder.
The picture is our own: an undershot water wheel in its race, with the stream drawn the way a flow picture shows it.
Usage: icons.py <out-folder>. Needs rsvg-convert and Pillow."""
import io, math, os, struct, subprocess, sys
from PIL import Image


def wheel(cx, cy, r, paddles, stroke, color='#ffffff', turn=0.0):
    """ring, hub and paddles; the paddles stand proud of the ring and end in a short board"""
    out = [f'<g fill="none" stroke="{color}" stroke-width="{stroke:.1f}" stroke-linecap="round">',
           f'<circle cx="{cx}" cy="{cy}" r="{r}"/>', f'<circle cx="{cx}" cy="{cy}" r="{r * 0.17:.1f}" fill="{color}"/>']
    for i in range(paddles):
        a = 2 * math.pi * i / paddles + turn
        at = lambda d, s=0.0: f'{cx + d * math.sin(a) + s * math.cos(a):.1f} {cy - d * math.cos(a) + s * math.sin(a):.1f}'
        out.append(f'<path d="M{at(r * 0.3)}L{at(r * 1.42)}M{at(r * 1.42, -r * 0.23)}L{at(r * 1.42, r * 0.23)}"/>')
    return ''.join(out) + '</g>'


def art(small):
    """the picture on a 1000 x 1000 field; small sizes get fewer, heavier strokes"""
    cx, cy, r = (500, 392, 212) if not small else (500, 396, 206)
    # the stream dips under the wheel and speeds up there, so its lines close in below the hub
    rows = [(716, 742, 7.0), (800, 806, 6.4), (890, 872, 5.6)] if not small else [(765, 792, 7.6), (892, 892, 6.6)]
    cols = ['#d9fbf6', '#7fe0d8', '#36b5b2'] if not small else ['#c9f7f1', '#5fcfc8']
    lines = ''.join(
        f'<path d="M-60 {a} C150 {a - 26} 250 {b + 34} 500 {b + 34} S850 {a - 26} 1060 {a + 8}" fill="none" stroke="{c}" stroke-width="{w * (6.4 if not small else 9)}" stroke-linecap="round"/>'
        for (a, b, w), c in zip(rows, cols))
    return wheel(cx, cy, r, 6 if small else 8, 74 if small else 47, turn=math.pi / 6 if small else 0) + lines


def app_svg(size, mac):
    small = size <= 40
    pad, rad = (100 / 1024 * 1000, 185 / 1024 * 1000) if mac else (0 if small else 22, 190 if small else 205)
    w = 1000 - 2 * pad
    k = w / 1000
    shade = '<filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="10" stdDeviation="11" flood-opacity=".32"/></filter>' if mac else ''
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1000 1000"><defs>
<linearGradient id="g" x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stop-color="#17868a"/><stop offset=".55" stop-color="#0e5a5e"/><stop offset="1" stop-color="#07363c"/></linearGradient>
<clipPath id="c"><rect x="{pad}" y="{pad}" width="{w}" height="{w}" rx="{rad}"/></clipPath>{shade}</defs>
<rect x="{pad}" y="{pad}" width="{w}" height="{w}" rx="{rad}" fill="url(#g)" {'filter="url(#s)"' if mac else ''}/>
<g clip-path="url(#c)"><g transform="translate({pad} {pad}) scale({k})">{art(small)}</g></g></svg>'''


def case_svg(size):
    """a sheet with a folded corner carrying the wheel: the icon of a case file"""
    small = size <= 40
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1000 1000"><defs>
<clipPath id="c"><path d="M170 90a50 50 0 0 1 50-50h400l210 210v660a50 50 0 0 1-50 50H220a50 50 0 0 1-50-50z"/></clipPath></defs>
<path d="M170 90a50 50 0 0 1 50-50h400l210 210v660a50 50 0 0 1-50 50H220a50 50 0 0 1-50-50z" fill="#fbfdfc" stroke="#9fb4b0" stroke-width="{34 if small else 16}"/>
<path d="M620 40l210 210H670a50 50 0 0 1-50-50z" fill="#c8d6d3"/>
<g clip-path="url(#c)"><rect x="170" y="330" width="660" height="640" fill="#0e5a5e"/><g transform="translate(190 340) scale(.62)">{art(small)}</g></g></svg>'''


def png(svg):
    return subprocess.run(['rsvg-convert', '-f', 'png'], input=svg.encode(), stdout=subprocess.PIPE, check=True).stdout


def ico(path, draw):
    """small sizes as plain bitmaps, which every part of Windows reads; 128 and up as PNG"""
    items = []
    for s in (16, 20, 24, 32, 40, 48, 64, 128, 256):
        p = png(draw(s))
        if s < 128:
            im = Image.open(io.BytesIO(p)).convert('RGBA')
            px = im.transpose(Image.FLIP_TOP_BOTTOM).tobytes('raw', 'BGRA')
            row = (s + 31) // 32 * 4
            mask = bytearray(row * s)
            alpha = im.transpose(Image.FLIP_TOP_BOTTOM).getchannel('A').tobytes()
            for i, a in enumerate(alpha):
                if a < 128:
                    mask[i // s * row + (i % s) // 8] |= 128 >> (i % s) % 8
            p = struct.pack('<IiiHHIIiiII', 40, s, 2 * s, 1, 32, 0, len(px) + len(mask), 0, 0, 0, 0) + px + bytes(mask)
        items.append((s, p))
    at, head, body = 6 + 16 * len(items), struct.pack('<HHH', 0, 1, len(items)), b''
    for s, p in items:
        head += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(p), at + len(body))
        body += p
    open(path, 'wb').write(head + body)


def argb(p):
    """the two smallest Mac sizes: four planes, each in runs of literal bytes"""
    im, out = Image.open(io.BytesIO(p)).convert('RGBA'), b'ARGB'
    for ch in 'ARGB':
        d = im.getchannel(ch).tobytes()
        out += b''.join(bytes([len(d[i:i + 128]) - 1]) + d[i:i + 128] for i in range(0, len(d), 128))
    return out


def icns(path, draw):
    parts = [(b'ic04', argb(png(draw(16)))), (b'ic05', argb(png(draw(32))))]
    parts += [(t, png(draw(s))) for t, s in ((b'ic11', 32), (b'ic12', 64), (b'ic07', 128), (b'ic13', 256), (b'ic08', 256), (b'ic14', 512), (b'ic09', 512), (b'ic10', 1024))]
    body = b''.join(t + struct.pack('>I', len(d) + 8) + d for t, d in parts)
    open(path, 'wb').write(b'icns' + struct.pack('>I', len(body) + 8) + body)


out = sys.argv[1]
os.makedirs(out, exist_ok=True)
win, mac = (lambda s: app_svg(s, False)), (lambda s: app_svg(s, True))
ico(f'{out}/millrace.ico', win)
ico(f'{out}/case.ico', case_svg)
icns(f'{out}/millrace.icns', mac)
icns(f'{out}/case.icns', case_svg)
# the picture beside the first and last page of the Windows installer
side = f'''<svg xmlns="http://www.w3.org/2000/svg" width="328" height="628" viewBox="0 0 328 628"><defs><linearGradient id="g" x1="0" y1="0" x2=".3" y2="1">
<stop offset="0" stop-color="#17868a"/><stop offset=".5" stop-color="#0e5a5e"/><stop offset="1" stop-color="#07363c"/></linearGradient></defs>
<rect width="328" height="628" fill="url(#g)"/><g transform="translate(-86 96) scale(.5)">{art(False)}</g></svg>'''
Image.open(io.BytesIO(png(side))).convert('RGB').save(f'{out}/setup.bmp')
for s in (32, 64, 128, 256, 512):
    open(f'{out}/millrace-{s}.png', 'wb').write(png(win(s)))
