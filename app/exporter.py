"""Convert a decoded drawing to viewer assets."""

import gzip
import hashlib
import io
import json
import math
import os
import re
import struct
from array import array

import pypdfium2 as pdfium

from concepts import ConceptsError, decode, open_archive, read_member

FORMAT = 7  # bump when notes.bin or notes.json change; stored notes rebuild from their source on start
# PDF_MIN_PX..PDF_MAX_PX on the longest side. All of a note's pages share PDF_BUDGET_PX, which bounds GPU memory on
# phones; over budget, every page shrinks alike, though never below PDF_FLOOR_PX or its canvas size.
PDF_PX_PER_UNIT = 4
PDF_MAX_PX = 4096
PDF_MIN_PX = 800
PDF_FLOOR_PX = 2048
PDF_BUDGET_PX = 32_000_000


def extent(im):
    """The longest side of an image's quad, in canvas units."""
    xs = [p[0] for p in im['quad']]
    ys = [p[1] for p in im['quad']]
    return max(max(xs) - min(xs), max(ys) - min(ys))


def page_sizes(images):
    """Longest side in pixels for each placed PDF page, by name, sharing PDF_BUDGET_PX across the note."""
    want = {}
    for im in images:
        if im['page'] is not None and im['name'] not in want:  # the same page placed twice renders once
            want[im['name']] = min(PDF_MAX_PX, max(PDF_MIN_PX, PDF_PX_PER_UNIT * extent(im))), extent(im)
    # Pages are about A4, so a page with longest side L holds about L * L / sqrt(2) pixels.
    total = sum(px * px / math.sqrt(2) for px, _ in want.values())
    shrink = min(1.0, math.sqrt(PDF_BUDGET_PX / total)) if total else 1.0
    return {
        name: round(max(px * shrink, min(px, PDF_FLOOR_PX, max(PDF_MIN_PX, units))))
        for name, (px, units) in want.items()
    }


def render_page(z, docs, im, size, out):
    """Rasterise one placed PDF page into out/images. Returns the file name, or None when the page can't be read.
    Line art keeps crisp edges as PNG, which is also smaller then; photos and scans stay JPEG."""
    try:
        if im['member'] not in docs:
            docs[im['member']] = pdfium.PdfDocument(read_member(z, im['member']))
        doc = docs[im['member']]
        if not 0 <= im['page'] < len(doc):
            return None
        pg = doc[im['page']]
        pw, ph = pg.get_size()
        img = pg.render(scale=size / max(pw, ph), fill_color=(255, 255, 255, 255)).to_pil().convert('RGB')
        png, jpg = io.BytesIO(), io.BytesIO()
        img.save(png, 'PNG', compress_level=6)
        img.save(jpg, 'JPEG', quality=90, subsampling=0)
        ext, data = min((('png', png), ('jpg', jpg)), key=lambda e: e[1].tell())
        name = f'{im["name"]}.{ext}'
        with open(f'{out}/images/{name}', 'wb') as f:
            f.write(data.getvalue())
        return name
    except (pdfium.PdfiumError, ConceptsError, OSError, ValueError, KeyError):
        return None


def export(path, title, out):
    """Write notes.json, notes.bin and images/ to out. Returns the note's stable id."""
    with open_archive(path) as z:
        return write_assets(path, title, out, z, decode(z))


def write_assets(path, title, out, z, note):
    meta = {}
    if 'metadata.json' in z.namelist():
        try:
            meta = json.loads(read_member(z, 'metadata.json'))
        except ValueError:
            pass
    ident = str(meta.get('identifier', ''))
    if not re.fullmatch(r'[0-9a-fA-F-]{36}', ident):
        with open(path, 'rb') as f:
            ident = hashlib.sha256(f.read(1 << 20)).hexdigest()[:32]
    bg = meta.get('backgroundSolidColor', '#F9F9F9')
    bg = bg if re.fullmatch(r'#[0-9a-fA-F]{6}', str(bg)) else '#F9F9F9'

    os.makedirs(f'{out}/images')
    known = [s['time'] for s in note.strokes if s['time']] + [im['time'] for im in note.images if im['time']]
    t0 = min(known) if known else 0
    widths, colors, counts, flags, dashes, times, pts, scales = (
        array('f'),
        array('I'),
        array('I'),
        array('I'),
        array('f'),
        array('f'),
        array('f'),
        array('B'),
    )
    x0 = y0 = math.inf
    x1 = y1 = -math.inf
    for s in note.strokes:
        r, g, b, a = (min(255, max(0, round(c * 255))) for c in s['rgba'])
        widths.append(s['width'])
        colors.append(r | g << 8 | b << 16 | a << 24)
        counts.append(len(s['pts']))
        flags.append((1 if s['straight'] else 0) | (2 if s['wash'] else 0))
        dashes.append(s['dash'])
        times.append((s['time'] or t0) - t0)
        scales.extend(round(v * 128) for v in s['scale'])  # width factor per point, 128 = 1
        for x, y in s['pts']:
            pts.extend((x, y))
            x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
    images = []
    pdfs, pdf_pages, rendered, sizes = {}, 0, {}, page_sizes(note.images)
    for im in note.images:
        name = im['name']
        if im['page'] is None:
            with open(f'{out}/images/{name}', 'wb') as f:
                f.write(read_member(z, im['member']))
        else:
            if name not in rendered:
                rendered[name] = render_page(z, pdfs, im, sizes[name], out)
            if rendered[name] is None:
                note.pdf_missing += 1
                continue
            name = rendered[name]
            pdf_pages += 1
        for x, y in im['quad']:
            x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
        images.append(
            dict(
                layer=im['layer'],
                src=f'images/{name}',
                quad=[[round(v, 2) for v in p] for p in im['quad']],
                uv=im['uv'],
                t=(im['time'] or t0) - t0,
            )
        )

    blob = struct.pack('<II', len(note.strokes), len(pts) // 2) + b''.join(
        a.tobytes() for a in (widths, colors, counts, flags, dashes, times, pts, scales)
    )
    with open(f'{out}/notes.bin', 'wb') as f:
        f.write(blob)
    with open(f'{out}/notes.bin.gz', 'wb') as f:
        f.write(gzip.compress(blob, 6))
    manifest = dict(
        format=FORMAT,
        layers=note.layers,
        id=ident,
        title=title,
        bg=bg,
        bounds=[x0, y0, x1, y1],
        images=images,
        t0=t0,
        fingerprint=hashlib.sha256(read_member(z, 'tree.pack')).hexdigest(),
        modified=meta.get('modificationTime'),
        stats=dict(
            strokes=len(note.strokes),
            points=len(pts) // 2,
            images=len(images),
            skipped=note.skipped,
            pdfPages=pdf_pages,
            pdfMissing=note.pdf_missing,
            hiddenLayers=note.hidden_layers,
        ),
    )
    with open(f'{out}/notes.json', 'w') as f:
        json.dump(manifest, f, separators=(',', ':'))
    return ident
