"""Read Concepts .concepts files (Android/Windows) and export them for the web viewer."""
import gzip, hashlib, io, json, math, os, re, struct, uuid, zipfile
from array import array

import msgpack
import pypdfium2 as pdfium
from msgpack import ExtType

IDENTITY = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
IMAGE_TYPES = {'png', 'jpg', 'jpeg', 'webp', 'gif'}
FORMAT = 5  # bump when notes.bin or notes.json change; stored notes rebuild from their source on start
DOTTED_TOOL = 6
# Pen pressure widens or thins a stroke within this range of its stored width. The stored width is what the
# app shows at typical pressure, so the range stays narrow. Speed never changes the width.
PRESSURE_MIN, PRESSURE_MAX = 0.8, 1.2
PRESSURE_GAIN = 0.7  # width change per unit of pressure, around a typical pressure of PRESSURE_MID
PRESSURE_MID = 0.29
# The highlighter brush. Its strokes are stored opaque, but the app draws them under the writing.
HIGHLIGHTER = bytes.fromhex('a3ace4327d154464823c4294e38155a2')
DOT_SPACING = 2.4  # centre to centre, in stroke widths
MAX_MEMBER = 4 * 2**30
PDF_MAX_PX = 2048  # longest side of a rendered PDF page; bounds GPU memory on phones
PDF_MIN_PX = 800
UNPACK = dict(raw=False, strict_map_key=False, max_bin_len=2**31 - 1, max_str_len=2**31 - 1,
              max_array_len=2**31 - 1, max_map_len=2**31 - 1, max_ext_len=2**31 - 1)


class ConceptsError(Exception):
    """A problem with the uploaded file, worded for the person who uploaded it."""


def uuid_text(e):
    h = e.data.hex()
    return f'{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}'


def affine(e):
    """64-byte column-major 4x4 matrix -> (a, b, c, d, tx, ty)."""
    if not isinstance(e, ExtType) or len(e.data) != 64:
        return IDENTITY
    m = struct.unpack('<16f', e.data)
    return (m[0], m[1], m[4], m[5], m[12], m[13])


def compose(p, q):
    """Affine p applied after q."""
    a, b, c, d, e, f = p
    g, h, i, j, k, l = q
    return (a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f)


def head_matrix(head):
    return next((affine(x) for x in head if isinstance(x, ExtType) and x.code == 7), IDENTITY)


def head_time(head):
    """Seconds since 1970 when the item was drawn, or None."""
    return next((x for x in head if isinstance(x, float) and x > 1e9), None)


def smooth(pts, amount):
    """Apply a brush's smoothness setting (0 to 1), which Concepts doesn't bake into the stored points.

    Most strokes are 0 and need nothing here: the viewer curves through the midpoints of the points, which is
    the app's own method at zero smoothness. High settings iron out wobble, so 100% underlines come out straight.
    This is an approximation fitted to those underlines. Endpoints stay put.
    """
    n = len(pts)
    sigma = 0.7 * amount * n
    if n < 4 or sigma < 0.75:
        return pts
    (x0, y0), (x1, y1) = pts[0], pts[-1]
    dev = [(x - (x0 + (x1 - x0) * i / (n - 1)), y - (y0 + (y1 - y0) * i / (n - 1))) for i, (x, y) in enumerate(pts)]
    reach = int(3 * sigma) + 1
    step = max(1, reach // 200)
    kernel = [(k, math.exp(-k * k / (2 * sigma * sigma))) for k in range(-reach, reach + 1, step)]
    total = sum(w for _, w in kernel)
    period = 2 * (n - 1)
    out = []
    for i in range(n):
        dx = dy = 0.0
        for k, w in kernel:
            j = (i + k) % period
            # Mirroring with a flipped sign holds the ends on the chord.
            sign = 1 if j < n else -1
            ex, ey = dev[j if j < n else period - j]
            dx += sign * ex * w
            dy += sign * ey * w
        t = i / (n - 1)
        out.append((x0 + (x1 - x0) * t + dx / total, y0 + (y1 - y0) * t + dy / total))
    return out


class Note:
    def __init__(self):
        self.strokes, self.images = [], []
        self.skipped = self.pdf_missing = self.hidden_layers = 0

    def add_stroke(self, d, parent, opacity):
        head = d[1]
        brush = head[1][1]
        rgba, width, smoothness, tool, wash = (0, 0, 0, 1), 1.0, 0.0, None, False
        if isinstance(brush, list) and len(brush) >= 4:
            wash = isinstance(brush[2], ExtType) and brush[2].data == HIGHLIGHTER
            # The stored width already includes any resizing, so the transform must not scale it again.
            width = brush[3] if isinstance(brush[3], (int, float)) else width
            if len(brush) > 4 and isinstance(brush[4], (int, float)):
                smoothness = brush[4]
            paint = brush[1]
            if isinstance(paint, list) and len(paint) >= 4:
                if isinstance(paint[1], list) and len(paint[1]) > 1:
                    tool = paint[1][1]
                c = paint[2]
                if isinstance(c, ExtType) and len(c.data) == 16:
                    rgba = struct.unpack('<4f', c.data)
                alpha = paint[3] if isinstance(paint[3], (int, float)) else 1
                rgba = (*rgba[:3], rgba[3] * alpha)
        a, b, c, e, tx, ty = compose(parent, head_matrix(head))
        buf = d[17]
        pts, press = [], []
        for i in range(len(buf) // 16):
            # Each point is x, y, then four uint16: speed, pressure, and two pen-angle values.
            x, y, _, pressure = struct.unpack_from('<2f2H', buf, i * 16)
            pts.append((a * x + c * y + tx, -(b * x + e * y + ty)))  # the file's y axis points up
            press.append(pressure / 65535)
        if not pts:
            return
        # Lines and shapes snapped by the app have no pen-dynamics value and are exact corner points.
        straight = d[4] is None
        if not straight and smoothness > 0:
            pts = smooth(pts, smoothness)
        if straight or wash or tool == DOTTED_TOOL:
            scale = [1.0] * len(pts)
        else:
            scale = [min(PRESSURE_MAX, max(PRESSURE_MIN, 1 + PRESSURE_GAIN * (p - PRESSURE_MID))) for p in press]
        if d[5] is True and len(pts) > 2:
            pts.append(pts[0])
            scale.append(scale[0])
        self.strokes.append(dict(pts=pts, scale=scale, width=width, straight=straight, wash=wash, dash=width * DOT_SPACING if tool == DOTTED_TOOL else 0.0,
                                 rgba=(*rgba[:3], rgba[3] * opacity), time=head_time(head)))

    def add_image(self, body, parent, names):
        rid = uuid_text(body[2])
        member = next((n for n in names if re.fullmatch(rf'resources/{rid}\.\w+', n)), None)
        ext = member.rsplit('.', 1)[1].lower() if member else ''
        page = None
        if ext == 'pdf':
            # A placed PDF page: body[3] is the 0-based page number and body[4] the size. It renders as a JPEG at export.
            page, size, uv = body[3], body[4], [0.0, 0.0, 1.0, 1.0]
            if not isinstance(page, int):
                self.pdf_missing += 1
                return
            name = f'{uuid.uuid5(uuid.NAMESPACE_URL, f"{rid}/{page}")}.jpg'
        elif ext in IMAGE_TYPES:
            size, uv, name = body[3], list(struct.unpack('<4f', body[4].data)), f'{rid}.{ext}'
        else:
            self.skipped += 1
            return
        w, h = struct.unpack('<2f', size.data)
        a, b, c, e, tx, ty = compose(parent, head_matrix(body[1]))
        # Images and PDF pages are anchored at their centre.
        quad = [(a * x + c * y + tx, -(b * x + e * y + ty)) for x, y in ((-w / 2, h / 2), (w / 2, h / 2), (w / 2, -h / 2), (-w / 2, -h / 2))]
        self.images.append(dict(member=member, page=page, name=name, quad=quad, uv=uv, time=head_time(body[1])))

    def walk(self, items, parent, opacity, names):
        for it in items:
            try:
                kind = it[1][0]
                if kind == 0 and it[1][1][0] == 6:
                    self.add_stroke(it[1][1], parent, opacity)
                elif kind == 1 and isinstance(it[1][2], ExtType) and it[1][2].code == 5:
                    self.add_image(it[1], parent, names)
                else:
                    nested = find_item_list(it)
                    if nested is None:
                        self.skipped += 1
                    else:
                        self.walk(nested, parent, opacity, names)
            except (IndexError, TypeError, ValueError, struct.error, AttributeError):
                self.skipped += 1


def looks_like_item(x):
    return isinstance(x, list) and len(x) >= 2 and isinstance(x[0], int) and isinstance(x[1], list)


def find_item_list(o, depth=0):
    """Find the child list inside a container item of a type this reader doesn't name (e.g. a group)."""
    if depth > 6 or not isinstance(o, list):
        return None
    if o and all(looks_like_item(x) for x in o) and any(isinstance(x[1][0], int) and x[1][0] in (0, 1) and len(x[1]) > 1 for x in o):
        return o
    for x in o:
        found = find_item_list(x, depth + 1)
        if found is not None:
            return found
    return None


def read_member(z, name):
    if z.getinfo(name).file_size > MAX_MEMBER:
        raise ConceptsError('This file is too large to read.')
    return z.read(name)


def load(path):
    try:
        z = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError):
        raise ConceptsError('This isn’t a Concepts file. Upload a .concepts file exported from Concepts.')
    names = z.namelist()
    if 'Strokes.plist' in names:
        raise ConceptsError('iPad .concept files aren’t supported. Upload a .concepts file from Android or Windows.')
    if 'tree.pack' not in names:
        raise ConceptsError('This isn’t a Concepts file. Upload a .concepts file exported from Concepts.')
    try:
        tree = msgpack.unpackb(read_member(z, 'tree.pack'), **UNPACK)
        layers = tree[1][4]
    except (ValueError, IndexError, TypeError, msgpack.UnpackException):
        raise ConceptsError('This .concepts file is damaged or uses a format this viewer doesn’t know yet.')
    note = Note()
    for layer in layers:
        try:
            info, items = layer[1], layer[2]
            if info[6] is False:
                note.hidden_layers += 1
                continue
            opacity = info[7] if isinstance(info[7], (int, float)) else 1
            note.walk(items, affine(info[4]), opacity, names)
        except (IndexError, TypeError):
            note.skipped += 1
    if not note.strokes and not note.images and not note.pdf_missing:
        raise ConceptsError('No strokes or images were found in this file.')
    return z, note


def render_page(z, docs, im, dest):
    """Rasterise one placed PDF page to dest. Returns False when the page can't be read."""
    if os.path.exists(dest):  # the same page placed twice
        return True
    try:
        if im['member'] not in docs:
            docs[im['member']] = pdfium.PdfDocument(read_member(z, im['member']))
        doc = docs[im['member']]
        if not 0 <= im['page'] < len(doc):
            return False
        pg = doc[im['page']]
        xs = [p[0] for p in im['quad']]
        ys = [p[1] for p in im['quad']]
        # Size from how large the page sits on the canvas, so small thumbnails stay cheap.
        target = min(PDF_MAX_PX, max(PDF_MIN_PX, max(max(xs) - min(xs), max(ys) - min(ys))))
        pw, ph = pg.get_size()
        img = pg.render(scale=target / max(pw, ph), fill_color=(255, 255, 255, 255)).to_pil().convert('RGB')
        img.save(dest, 'JPEG', quality=85, optimize=True)
        return True
    except (pdfium.PdfiumError, ConceptsError, OSError, ValueError, KeyError):
        return False


def export(path, title, out):
    """Write notes.json, notes.bin and images/ to out. Returns the note's stable id."""
    z, note = load(path)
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
    widths, colors, counts, flags, dashes, times, pts, scales = (array('f'), array('I'), array('I'), array('I'), array('f'), array('f'), array('f'), array('B'))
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
    pdfs, pdf_pages = {}, 0
    for im in note.images:
        if im['page'] is None:
            with open(f'{out}/images/{im["name"]}', 'wb') as f:
                f.write(read_member(z, im['member']))
        elif not render_page(z, pdfs, im, f'{out}/images/{im["name"]}'):
            note.pdf_missing += 1
            continue
        else:
            pdf_pages += 1
        for x, y in im['quad']:
            x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
        images.append(dict(src=f'images/{im["name"]}', quad=[[round(v, 2) for v in p] for p in im['quad']], uv=im['uv'], t=(im['time'] or t0) - t0))

    blob = struct.pack('<II', len(note.strokes), len(pts) // 2) + b''.join(a.tobytes() for a in (widths, colors, counts, flags, dashes, times, pts, scales))
    with open(f'{out}/notes.bin', 'wb') as f:
        f.write(blob)
    with open(f'{out}/notes.bin.gz', 'wb') as f:
        f.write(gzip.compress(blob, 6))
    manifest = dict(format=FORMAT, id=ident, title=title, bg=bg, bounds=[x0, y0, x1, y1], images=images, t0=t0,
                    fingerprint=hashlib.sha256(read_member(z, 'tree.pack')).hexdigest(), modified=meta.get('modificationTime'),
                    stats=dict(strokes=len(note.strokes), points=len(pts) // 2, images=len(images),
                               skipped=note.skipped, pdfPages=pdf_pages, pdfMissing=note.pdf_missing, hiddenLayers=note.hidden_layers))
    with open(f'{out}/notes.json', 'w') as f:
        json.dump(manifest, f, separators=(',', ':'))
    return ident
