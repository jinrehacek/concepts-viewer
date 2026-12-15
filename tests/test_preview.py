import io
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import exporter
import preview
from storage import write_json
from test_viewer import drawing


class GalleryPreview(unittest.TestCase):
    def test_cover_tracks_edits_and_hidden_layers(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, 'file.concepts')
            source.write_bytes(drawing(layered=True))
            base = f'{tmp}/note'
            exporter.export(str(source), 'Writing', base)
            original = preview.cover(base)
            self.assertEqual(preview.cover(base), original)
            # Scaling the whole drawing also scales the pen. Framing it should produce the same cover.
            write_json(f'{base}/edits.json', {'strokes': {'0': [2, 0, 0, 2, 0, 0]}})
            self.assertEqual(preview.cover(base), original)
            write_json(f'{base}/edits.json', {'hidden': [0]})
            empty = preview.cover(base)
            self.assertNotEqual(original, empty)
            with Image.open(io.BytesIO(empty)) as cover:
                self.assertEqual(cover.size, (600, 360))
                self.assertEqual(len(cover.getcolors()), 1)
            ink = dict(id='new', w=4, c=0xFF0000FF, p=[0, 0, 100, 100])
            write_json(f'{base}/edits.json', {'hidden': [0], 'ink': [ink]})
            with Image.open(io.BytesIO(preview.cover(base))) as cover:
                self.assertEqual(cover.getpixel((300, 180)), (255, 0, 0))
