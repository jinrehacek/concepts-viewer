"""Drawings started in the viewer, and PDF pages placed on them. No HTTP here: the server's routes only adapt."""

import base64
import gzip
import io
import json
import math
import os
import shutil
import struct
import tempfile
import time
import uuid

import pypdfium2 as pdfium
from PIL import Image

import exporter
import storage
from storage import build_lock, write_json

# A canvas unit is a millimetre. A PDF point is 1/72 inch.
MM_PER_POINT = 25.4 / 72
# A blank drawing starts as an A4 sheet, so "show everything" has something to frame.
SHEET = [0.0, 0.0, 210.0, 297.0]
PDF_LAYER = dict(id='pdf', name='PDF pages', visible=True, locked=False, opacity=1)
# Placed pages render at PAGE_PX_PER_UNIT (about 200 dpi), PAGE_MIN_PX..PAGE_MAX_PX on the longest side. Every
# placed page in a drawing shares PAGE_BUDGET_PX, which bounds GPU memory on phones. Past the budget, new pages shrink
# alike but never below PAGE_FLOOR_PX, and MAX_PAGES caps how many floors there can be.
PAGE_PX_PER_UNIT = 8
PAGE_MAX_PX = 4096
PAGE_MIN_PX = 1024
PAGE_FLOOR_PX = 512
PAGE_BUDGET_PX = 32_000_000
MAX_PAGES = 120
THUMB_PX = 160
MAX_THUMBS = 300
MAX_COORD = 1e7
# Pages outside these sizes, in points, or longer than MAX_ASPECT times their width, can't be drawn sensibly.
PAGE_POINTS = (1.0, 14400.0)
MAX_GAP = 2 * PAGE_POINTS[1] * MM_PER_POINT  # the dialog offers up to twice the largest page
MAX_ASPECT = 50


class CanvasError(Exception):
    """A request the person can fix, worded for them."""


def create_blank(title):
    """Create an empty drawing and return its id. It has no source file, so uploads and upgrades never touch it."""
    title = ' '.join(str(title).split())[:120]
    if not title:
        raise CanvasError('The name can’t be empty.')
    ident = str(uuid.uuid4())
    work = tempfile.mkdtemp(dir=storage.TMP)
    try:
        note = f'{work}/note'
        os.makedirs(f'{note}/images')
        blob = struct.pack('<II', 0, 0)
        with open(f'{note}/notes.bin', 'wb') as f:
            f.write(blob)
        with open(f'{note}/notes.bin.gz', 'wb') as f:
            f.write(gzip.compress(blob, 6))
        now = time.time()
        meta = dict(
            format=exporter.FORMAT,
            layers=[],
            id=ident,
            title=title,
            bg='#F9F9F9',
            bounds=SHEET,
            images=[],
            t0=now,
            fingerprint=ident,
            generation=ident,
            modified=None,
            created=now,
            blank=True,
            stats=dict(strokes=0, points=0, images=0, skipped=0, pdfPages=0, pdfMissing=0, hiddenLayers=0),
        )
        write_json(f'{note}/notes.json', meta)
        storage.sync_tree(note)
        with build_lock:
            os.rename(note, f'{storage.NOTES}/{ident}')
            storage.sync_dir(storage.NOTES)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return dict(id=ident, url=f'/n/{ident}/', title=title)


def open_pdf(path):
    try:
        return pdfium.PdfDocument(path)
    except pdfium.PdfiumError:
        raise CanvasError('This PDF can’t be opened. It may be damaged or protected by a password.') from None


def page_size(pg, index):
    """Width and height in canvas units, with the page's own rotation applied."""
    w, h = pg.get_size()
    low, high = PAGE_POINTS
    if not (low <= min(w, h) and max(w, h) <= high and max(w, h) <= MAX_ASPECT * min(w, h)):
        raise CanvasError(f'Page {index + 1} of this PDF has a size that can’t be shown.')
    return w * MM_PER_POINT, h * MM_PER_POINT


def picture(pg, longest):
    """The page as an RGB picture, longest pixels on its longest side. The PDFium objects are closed here, so none
    outlives the lock to be finalised on another thread."""
    bitmap = pg.render(scale=longest / max(pg.get_size()), fill_color=(255, 255, 255, 255))
    try:
        return bitmap.to_pil().convert('RGB')
    finally:
        bitmap.close()


def inspect_pdf(path):
    """Each page's size, and a small picture of the first MAX_THUMBS pages to choose from."""
    # PDFium isn't thread-safe, even across documents. build_lock already serialises the exporter's use of it.
    with build_lock:
        doc = open_pdf(path)
        try:
            pages = []
            for i in range(len(doc)):
                pg = doc[i]
                try:
                    w, h = page_size(pg, i)
                    row = dict(w=round(w, 2), h=round(h, 2))
                    if i < MAX_THUMBS:
                        try:
                            img = picture(pg, THUMB_PX)
                        except pdfium.PdfiumError:
                            img = Image.new('RGB', (2, 2), 'white')
                        out = io.BytesIO()
                        img.save(out, 'JPEG', quality=70)
                        row['thumb'] = 'data:image/jpeg;base64,' + base64.b64encode(out.getvalue()).decode()
                finally:
                    pg.close()
                pages.append(row)
        finally:
            doc.close()
    if not pages:
        raise CanvasError('This PDF has no pages.')
    return dict(pages=pages)


def parse_pages(text, count):
    """'0,2,5' -> [0, 2, 5]. Pages are 0-based and may repeat, in the order given."""
    try:
        pages = [int(p) for p in str(text).split(',') if p.strip()]
    except ValueError:
        raise CanvasError('Those pages couldn’t be read.') from None
    if not pages:
        raise CanvasError('Choose at least one page.')
    if any(not 0 <= p < count for p in pages):
        raise CanvasError('This PDF doesn’t have that page.')
    return pages


def finite(value, low, high, name):
    try:
        v = float(value)
    except (TypeError, ValueError):
        raise CanvasError(f'The {name} couldn’t be read.') from None
    if not math.isfinite(v):
        raise CanvasError(f'The {name} couldn’t be read.')
    return min(high, max(low, v))


def layout(sizes, x, y, gap, direction):
    """Top-left corners for pages of the given sizes, one after another with gap units between them."""
    out = []
    for w, h in sizes:
        out.append((x, y))
        if direction == 'right':
            x += w + gap
        else:
            y += h + gap
    return out


def pixel_sizes(sizes, used):
    """Longest side in pixels for each new page. The pages already placed keep their pixels and count as used."""
    want = [min(PAGE_MAX_PX, max(PAGE_MIN_PX, PAGE_PX_PER_UNIT * max(w, h))) for w, h in sizes]
    area = sum(px * px * min(w, h) / max(w, h) for px, (w, h) in zip(want, sizes, strict=True))
    left = max(0, PAGE_BUDGET_PX - used)
    shrink = min(1.0, math.sqrt(left / area)) if area else 1.0
    return [max(PAGE_FLOOR_PX, round(px * shrink)) for px in want]


def placed_pixels(note, images):
    used = 0
    for im in images:
        if im.get('layer') != PDF_LAYER['id']:
            continue
        try:
            with Image.open(f'{note}/{im["src"]}') as img:
                used += img.width * img.height
        except OSError:
            continue
    return used


def render(doc, index, longest, out):
    """Write the page as PNG or JPEG, whichever is smaller. Returns the file name."""
    pg = doc[index]
    try:
        img = picture(pg, longest)
    finally:
        pg.close()
    png, jpg = io.BytesIO(), io.BytesIO()
    img.save(png, 'PNG', compress_level=6)
    img.save(jpg, 'JPEG', quality=90, subsampling=0)
    ext, data = min((('png', png), ('jpg', jpg)), key=lambda e: e[1].tell())
    name = f'{uuid.uuid4()}.{ext}'
    with open(f'{out}/{name}', 'wb') as f:
        f.write(data.getvalue())
    return name


def check_room(meta, chosen):
    if sum(im.get('layer') == PDF_LAYER['id'] for im in meta['images']) + len(chosen) > MAX_PAGES:
        raise CanvasError(f'A drawing holds at most {MAX_PAGES} PDF pages.')


def read_meta(note):
    try:
        with open(f'{note}/notes.json') as f:
            return json.load(f)
    except FileNotFoundError:
        raise CanvasError('This note doesn’t exist.') from None


def sizes_of(doc, chosen):
    out = []
    for p in chosen:
        pg = doc[p]
        try:
            out.append(page_size(pg, p))
        finally:
            pg.close()
    return out


def place_pdf(ident, path, pages, x, y, gap, direction='down'):
    """Render the chosen pages and add them to a blank drawing's images, after the ones it has.
    Edits refer to images by position, so existing images never move in the list."""
    note = f'{storage.NOTES}/{ident}'
    if not read_meta(note).get('blank'):
        raise CanvasError('PDF pages can only be placed on a drawing started here.')
    direction = direction or 'down'
    if direction not in ('down', 'right'):
        raise CanvasError('The direction couldn’t be read.')
    x = finite(x, -MAX_COORD, MAX_COORD, 'position')
    y = finite(y, -MAX_COORD, MAX_COORD, 'position')
    gap = finite(gap, 0, MAX_GAP, 'gap')
    work = tempfile.mkdtemp(dir=storage.TMP)
    # One lock from the budget check to the commit: PDFium isn't thread-safe, and two placements on one drawing
    # must not both spend the same page count and pixel budget.
    try:
        with build_lock:
            doc = open_pdf(path)
            try:
                chosen = parse_pages(pages, len(doc))
                meta = read_meta(note)
                check_room(meta, chosen)
                sizes = sizes_of(doc, chosen)
                longest = pixel_sizes(sizes, placed_pixels(note, meta['images']))
                try:
                    names = [render(doc, p, px, work) for p, px in zip(chosen, longest, strict=True)]
                except pdfium.PdfiumError:
                    raise CanvasError('A page of this PDF couldn’t be drawn.') from None
            finally:
                doc.close()
            storage.sync_tree(work)
            added = []
            for name, page, (w, h), (left, top) in zip(
                names, chosen, sizes, layout(sizes, x, y, gap, direction), strict=True
            ):
                os.replace(f'{work}/{name}', f'{note}/images/{name}')
                quad = [[left, top], [left + w, top], [left + w, top + h], [left, top + h]]
                added.append(
                    dict(
                        layer=PDF_LAYER['id'],
                        src=f'images/{name}',
                        quad=[[round(v, 2) for v in p] for p in quad],
                        uv=[0.0, 0.0, 1.0, 1.0],
                        # Pages are the background, so a replay shows them first.
                        t=0.0,
                        page=page,
                    )
                )
            storage.sync_dir(f'{note}/images')
            if not any(layer['id'] == PDF_LAYER['id'] for layer in meta['layers']):
                meta['layers'].append(dict(PDF_LAYER, start=meta['stats']['strokes'], count=0))
            meta['images'].extend(added)
            # bounds stays the starting sheet. The viewer measures pages where they are now, moved or hidden.
            meta['stats']['images'] = len(meta['images'])
            meta['stats']['pdfPages'] = meta['stats'].get('pdfPages', 0) + len(added)
            write_json(f'{note}/notes.json', meta)
        return dict(first=len(meta['images']) - len(added), images=added)
    finally:
        shutil.rmtree(work, ignore_errors=True)
