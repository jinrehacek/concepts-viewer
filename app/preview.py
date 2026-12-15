"""Small gallery covers from stored drawing files and saved annotations."""

import io
import json
import math
import os
import struct
import threading
from functools import lru_cache

from PIL import Image, ImageDraw

from edits import read_edits

# A library visit can request many covers at once. Limit concurrent image decodes.
slots = threading.BoundedSemaphore(2)
WIDTH, HEIGHT = 1000, 600


def cover(base):
    with slots:

        def stamp(name):
            stat = os.stat(f'{base}/{name}')
            return stat.st_ino, stat.st_mtime_ns

        try:
            revision = stamp('edits.json')
        except FileNotFoundError:
            revision = None
        return render(base, stamp('notes.json'), revision)


def transform(points, matrix):
    if not matrix:
        return list(points)
    a, b, c, d, e, f = matrix if len(matrix) == 6 else [1, 0, 0, 1, *matrix]
    return [(a * x + c * y + e, b * x + d * y + f) for x, y in points]


def strokes(base, meta, edits, muted):
    hidden = set(edits.get('hidden', []))
    with open(f'{base}/notes.bin', 'rb') as file:
        # exporter.write_assets stores six parallel arrays before the packed xy pairs.
        n, _ = struct.unpack('<II', file.read(8))
        widths = memoryview(file.read(4 * n)).cast('f')
        colors = memoryview(file.read(4 * n)).cast('I')
        counts = memoryview(file.read(4 * n)).cast('I')
        file.seek(12 * n, 1)
        layers = [
            (item['start'], item['start'] + item['count'], item['id'])
            for item in meta.get('layers', [])
            if item.get('count')
        ]
        assignments = edits.get('assignments', {})
        for i, count in enumerate(counts):
            key = str(i)
            layer = assignments.get(key) or next((name for lo, hi, name in layers if lo <= i < hi), None)
            if i in hidden or layer in muted:
                file.seek(8 * count, 1)
                continue
            # Bound the amount of geometry held for an exceptionally long stroke.
            raw = file.read(8 * count)
            stride = 8 * max(1, math.ceil(count / 1024))
            points = (struct.unpack_from('<ff', raw, offset) for offset in range(0, len(raw), stride))
            matrix = edits.get('strokes', {}).get(key)
            width = edits.get('widths', {}).get(key, widths[i])
            if matrix and len(matrix) == 6:
                a, b, c, d = matrix[:4]
                width *= math.sqrt(abs(a * d - b * c))
            yield transform(points, matrix), width, edits.get('colors', {}).get(key, colors[i])
    for stroke in edits.get('ink', []):
        if stroke.get('layer') not in muted:
            p = stroke['p']
            stride = 2 * max(1, math.ceil(len(p) / 2048))
            yield list(zip(p[::stride], p[1::stride], strict=True)), stroke['w'], stroke['c']


@lru_cache(maxsize=96)
def render(base, manifest_stamp, revision):
    with open(f'{base}/notes.json') as file:
        meta = json.load(file)
    edits = read_edits(base)
    muted = {layer['id'] for layer in meta.get('layers', []) if not layer.get('visible', True)}
    canvas = Image.new('RGB', (WIDTH, HEIGHT), meta['bg'])
    draw = ImageDraw.Draw(canvas, 'RGBA')
    # Frame the opening passage. Fitting a semester of writing makes every page illegible.
    lines = []
    for points, width, color in strokes(base, meta, edits, muted):
        if points:
            lines.append((points, width, color))
        if len(lines) >= 350:
            break
    pictures = [
        (im['src'], transform(im['quad'], edits.get('images', {}).get(str(i))))
        for i, im in enumerate(meta['images'])
        if i not in edits.get('hiddenImages', []) and im.get('layer') not in muted
    ]
    focus = [p for points, _, _ in lines[:180] for p in points] or (pictures[0][1] if pictures else [])
    if focus:
        xs, ys = zip(*focus, strict=True)
        # A stray mark far from the writing should not shrink the entire thumbnail.
        if len(lines) > 40:
            edge = len(xs) // 40
            if edge:
                xs, ys = sorted(xs)[edge:-edge], sorted(ys)[edge:-edge]
        scale = min(900 / max(1, max(xs) - min(xs)), 540 / max(1, max(ys) - min(ys)), 10)
        cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2

        def project(points):
            return [(round((x - cx) * scale + WIDTH / 2), round((y - cy) * scale + HEIGHT / 2)) for x, y in points]

        for src, quad in pictures:
            xs, ys = zip(*project(quad), strict=True)
            left, top = min(xs), min(ys)
            if left >= WIDTH or top >= HEIGHT or max(xs) <= 0 or max(ys) <= 0:
                continue
            try:
                with Image.open(f'{base}/{src}') as picture:
                    picture.thumbnail((min(1600, max(1, max(xs) - left)), min(1600, max(1, max(ys) - top))))
                    tile = picture.convert('RGBA')
                    canvas.paste(tile, (left, top), tile)
            except (OSError, Image.DecompressionBombError):
                # An unsupported attachment must not obscure the rest of the drawing.
                continue
        for points, width, color in lines:
            if not math.isfinite(width):
                continue
            path = project(points)
            if all(x < -100 or x > WIDTH + 100 or y < -100 or y > HEIGHT + 100 for x, y in path):
                continue
            rgba = tuple(color >> shift & 255 for shift in (0, 8, 16, 24))
            size = max(1, min(100, round(width * scale)))
            if len(path) == 1:
                x, y = path[0]
                draw.circle((x, y), size / 2, rgba)
            else:
                draw.line(path, rgba, size, joint='curve')
    out = io.BytesIO()
    canvas.resize((600, 360), Image.Resampling.LANCZOS).save(out, 'PNG')
    return out.getvalue()
