"""Read Concepts .concepts files (Android/Windows) and export them for the web viewer."""

import math
import re
import struct
import uuid
import zipfile

import msgpack
from msgpack import ExtType

IDENTITY = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
IMAGE_TYPES = {'png', 'jpg', 'jpeg', 'webp', 'gif'}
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
# A placed PDF page renders at PDF_PX_PER_UNIT pixels per canvas unit, so it stays sharp when zoomed in, within
UNPACK = dict(
    raw=False,
    strict_map_key=False,
    max_bin_len=2**31 - 1,
    max_str_len=2**31 - 1,
    max_array_len=2**31 - 1,
    max_map_len=2**31 - 1,
    max_ext_len=2**31 - 1,
)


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
        self.strokes, self.images, self.layers = [], [], []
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
        self.strokes.append(
            dict(
                brush=brush,
                tool=tool,
                raw_points=buf,
                dynamics=d[4],
                pts=pts,
                scale=scale,
                width=width,
                straight=straight,
                wash=wash,
                dash=width * DOT_SPACING if tool == DOTTED_TOOL else 0.0,
                rgba=(*rgba[:3], rgba[3] * opacity),
                time=head_time(head),
            )
        )

    def add_image(self, body, parent, names):
        rid = uuid_text(body[2])
        member = next((n for n in names if re.fullmatch(rf'resources/{rid}\.\w+', n)), None)
        ext = member.rsplit('.', 1)[1].lower() if member else ''
        page = None
        if ext == 'pdf':
            # A placed PDF page: body[3] is the 0-based page number and body[4] the size. It's rendered at export.
            page, size, uv = body[3], body[4], [0.0, 0.0, 1.0, 1.0]
            if not isinstance(page, int):
                self.pdf_missing += 1
                return
            name = str(uuid.uuid5(uuid.NAMESPACE_URL, f'{rid}/{page}'))  # render_page adds the extension
        elif ext in IMAGE_TYPES:
            size, uv, name = body[3], list(struct.unpack('<4f', body[4].data)), f'{rid}.{ext}'
        else:
            self.skipped += 1
            return
        w, h = struct.unpack('<2f', size.data)
        a, b, c, e, tx, ty = compose(parent, head_matrix(body[1]))
        # Images and PDF pages are anchored at their centre.
        quad = [
            (a * x + c * y + tx, -(b * x + e * y + ty))
            for x, y in ((-w / 2, h / 2), (w / 2, h / 2), (w / 2, -h / 2), (-w / 2, -h / 2))
        ]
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
    if (
        o
        and all(looks_like_item(x) for x in o)
        and any(isinstance(x[1][0], int) and x[1][0] in (0, 1) and len(x[1]) > 1 for x in o)
    ):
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
    """Decode a drawing without a web server or PDF renderer."""
    with open_archive(path) as archive:
        return decode(archive)


def open_archive(path):
    try:
        z = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError):
        raise ConceptsError('This isn’t a Concepts file. Upload a .concepts file exported from Concepts.') from None
    return z


def decode(z):
    names = z.namelist()
    if 'Strokes.plist' in names:
        raise ConceptsError('iPad .concept files aren’t supported. Upload a .concepts file from Android or Windows.')
    if 'tree.pack' not in names:
        raise ConceptsError('This isn’t a Concepts file. Upload a .concepts file exported from Concepts.')
    try:
        tree = msgpack.unpackb(read_member(z, 'tree.pack'), **UNPACK)
        layers = tree[1][4]
    except (ValueError, IndexError, TypeError, msgpack.UnpackException):
        raise ConceptsError('This .concepts file is damaged or uses a format this viewer doesn’t know yet.') from None
    note = Note()
    pending, ids = [], set()
    for index, layer in enumerate(layers):
        try:
            info, items = layer[1], layer[2]
            uid, label, visible = info[1], info[2], info[6] is not False
            opacity = info[7] if isinstance(info[7], (int, float)) else 1
            key = f'layer-{index}'
            if isinstance(uid, ExtType) and uid.code == 5 and len(uid.data) == 16 and uuid_text(uid) not in ids:
                key = uuid_text(uid)
            ids.add(key)
            name = label.strip() if isinstance(label, str) else ''
            desc = dict(
                id=key, name=name or f'Layer {index + 1}', visible=visible, locked=info[5] is True, opacity=opacity
            )
            note.layers.append(desc)
            note.hidden_layers += int(not visible)
            pending.append((desc, items, affine(info[4])))
        except (IndexError, TypeError):
            note.skipped += 1

    # Format 6 numbered only visible content. Append hidden items so old edits
    # keep their indices, while note.layers retains the file's stacking order.
    for desc, items, matrix in sorted(pending, key=lambda entry: not entry[0]['visible']):
        start, first_image = len(note.strokes), len(note.images)
        note.walk(items, matrix, desc['opacity'], names)
        desc.update(start=start, count=len(note.strokes) - start)
        for im in note.images[first_image:]:
            im['layer'] = desc['id']
    if not note.strokes and not note.images and not note.pdf_missing:
        raise ConceptsError('No strokes or images were found in this file.')
    return note
