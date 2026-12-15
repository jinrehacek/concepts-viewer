"""Blank drawings, placed PDF pages and paper settings, without a browser."""

import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from PIL import Image

import canvases
import edits
import storage
from pdf_fixtures import COLORS, make_pdf, with_boxes
from test_viewer import IDENT, drawing

A4 = (595, 842)  # points
LETTER_LANDSCAPE = (792, 612)


class Storage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        paths = {k: str(self.root / k) for k in ('NOTES', 'ARCHIVE', 'PENDING', 'TMP')}
        self.enterContext(patch.multiple(storage, **paths))
        storage.initialize()

    def pdf(self, sizes, rotations=()):
        path = self.root / f'in-{len(sizes)}-{len(rotations)}.pdf'
        path.write_bytes(make_pdf(sizes, rotations))
        return str(path)

    def blank(self, title='Sketch'):
        return canvases.create_blank(title)['id']

    def meta(self, ident):
        return json.loads((self.root / 'NOTES' / ident / 'notes.json').read_text())


class Blank(Storage):
    def test_blank_drawing_is_listed_and_has_no_source(self):
        made = canvases.create_blank('  Lecture   4 ')
        self.assertEqual(made['title'], 'Lecture 4')
        self.assertEqual(made['url'], f'/n/{made["id"]}/')
        folder = self.root / 'NOTES' / made['id']
        self.assertEqual((folder / 'notes.bin').read_bytes(), bytes(8))
        self.assertFalse((folder / 'source.concepts').exists())
        meta = self.meta(made['id'])
        self.assertTrue(meta['blank'])
        self.assertEqual(meta['layers'], [])
        self.assertEqual(meta['generation'], meta['fingerprint'])
        self.assertLess(meta['bounds'][0], meta['bounds'][2])
        [row] = storage.library()
        self.assertEqual(row['id'], made['id'])
        self.assertEqual(row['uploaded'], meta['created'])

    def test_empty_name_is_refused(self):
        with self.assertRaises(canvases.CanvasError):
            canvases.create_blank('   ')

    def test_uploads_never_replace_a_blank_drawing(self):
        made = canvases.create_blank('Test')
        # Even a file whose identifier and name match the drawing gets an id of its own.
        self.assertNotEqual(storage.pick_id(made['id'], 'Test'), made['id'])

    def test_upgrade_leaves_blank_drawings_alone(self):
        ident = self.blank()
        before = self.meta(ident)
        with patch.object(storage.exporter, 'FORMAT', before['format'] + 1):
            storage.upgrade_notes()
        self.assertEqual(self.meta(ident), before)

    def test_blank_drawing_takes_edits(self):
        ident = self.blank()
        folder = self.root / 'NOTES' / ident
        stroke = dict(id='a', p=[0, 0, 5, 5], w=1, c=0)
        rev, _ = edits.save_edits(folder, edits.clean_edits({'ink': [stroke], 'layers': {}}), 0, ident)
        self.assertEqual(rev, 1)


class PlacePdf(Storage):
    def test_inspect_lists_sizes_in_millimetres_with_rotation(self):
        pages = canvases.inspect_pdf(self.pdf([A4, LETTER_LANDSCAPE, A4], rotations=[0, 0, 90]))['pages']
        self.assertEqual([(round(p['w']), round(p['h'])) for p in pages], [(210, 297), (279, 216), (297, 210)])
        self.assertTrue(all(p['thumb'].startswith('data:image/jpeg;base64,') for p in pages))

    def test_selected_pages_stack_with_the_gap(self):
        ident = self.blank()
        placed = canvases.place_pdf(ident, self.pdf([A4, LETTER_LANDSCAPE, A4]), '2,0', 10, 20, 150)
        self.assertEqual(placed['first'], 0)
        first, second = placed['images']
        self.assertEqual([first['page'], second['page']], [2, 0])
        self.assertEqual(first['quad'][0], [10, 20])
        self.assertAlmostEqual(first['quad'][2][1], 20 + 297, places=0)
        self.assertAlmostEqual(second['quad'][0][1], 20 + 297 + 150, places=0)
        meta = self.meta(ident)
        self.assertEqual(meta['images'], placed['images'])
        self.assertEqual(meta['layers'][-1]['id'], 'pdf')
        self.assertEqual(meta['stats']['images'], 2)
        # The viewer measures pages where they are now. The manifest keeps the starting sheet.
        self.assertEqual(meta['bounds'], canvases.SHEET)
        # The rendered picture is page 2: its colour, with the marker in the top-left corner.
        with Image.open(self.root / 'NOTES' / ident / first['src']) as img:
            img = img.convert('RGB')
            self.assertEqual(max(img.size), canvases.PAGE_PX_PER_UNIT * 297)
            self.assertLess(sum(img.getpixel((2, 2))), 60)
            near = img.getpixel((img.width - 5, img.height - 5))
            self.assertTrue(all(abs(a - b) < 30 for a, b in zip(near, COLORS[2], strict=True)), near)

    def test_rotated_page_lands_upright_and_sideways(self):
        ident = self.blank()
        placed = canvases.place_pdf(ident, self.pdf([A4], rotations=[90]), '0', 0, 0, 0, 'right')
        quad = placed['images'][0]['quad']
        self.assertAlmostEqual(quad[1][0], 297, places=0)
        self.assertAlmostEqual(quad[3][1], 210, places=0)
        with Image.open(self.root / 'NOTES' / ident / placed['images'][0]['src']) as img:
            self.assertGreater(img.width, img.height)
            # Turned a quarter clockwise, the marker that was top-left is now top-right.
            img = img.convert('RGB')
            self.assertLess(sum(img.getpixel((img.width - 3, 2))), 60)
            self.assertGreater(sum(img.getpixel((2, 2))), 150)

    def test_gap_reaches_twice_the_largest_page(self):
        ident = self.blank()
        placed = canvases.place_pdf(ident, self.pdf([A4, A4]), '0,1', 0, 0, 10160)
        self.assertAlmostEqual(placed['images'][1]['quad'][0][1], 297 + 10160, places=0)

    def test_side_by_side(self):
        ident = self.blank()
        placed = canvases.place_pdf(ident, self.pdf([A4, A4]), '0,1', 0, 0, 40, 'right')
        self.assertAlmostEqual(placed['images'][1]['quad'][0][0], 210 + 40, places=0)
        self.assertEqual(placed['images'][1]['quad'][0][1], 0)

    def test_later_pages_append_and_keep_image_indices(self):
        ident = self.blank()
        canvases.place_pdf(ident, self.pdf([A4, A4]), '0,1', 0, 0, 100)
        before = self.meta(ident)['images']
        placed = canvases.place_pdf(ident, self.pdf([A4]), '0', 0, 900, 100)
        after = self.meta(ident)['images']
        self.assertEqual(after[:2], before)
        self.assertEqual(placed['first'], 2)
        self.assertEqual(len([layer for layer in self.meta(ident)['layers'] if layer['id'] == 'pdf']), 1)

    def test_bad_requests(self):
        ident = self.blank()
        pdf = self.pdf([A4])
        for args in [('', 0, 0, 0), ('3', 0, 0, 0), ('x', 0, 0, 0), ('0', 'nan', 0, 0), ('0', 0, 0, 'big')]:
            with self.subTest(args=args), self.assertRaises(canvases.CanvasError):
                canvases.place_pdf(ident, pdf, *args)
        with self.assertRaises(canvases.CanvasError):
            canvases.place_pdf(ident, pdf, '0', 0, 0, 0, 'up')
        junk = self.root / 'junk.pdf'
        junk.write_bytes(b'not a pdf')
        with self.assertRaises(canvases.CanvasError):
            canvases.inspect_pdf(str(junk))
        self.assertEqual(self.meta(ident)['images'], [])
        self.assertEqual(os.listdir(self.root / 'NOTES' / ident / 'images'), [])

    def test_imported_notes_take_no_pages(self):
        path = self.root / 'upload'
        path.write_bytes(drawing())
        built = self.root / 'built'
        storage.exporter.export(path, 'Test', built)
        path.rename(built / 'source.concepts')
        storage.install(IDENT, built)
        before = self.meta(IDENT)
        with self.assertRaises(canvases.CanvasError):
            canvases.place_pdf(IDENT, self.pdf([A4]), '0', 0, 0, 0)
        self.assertEqual(self.meta(IDENT), before)

    def test_extreme_page_sizes_clamp_or_refuse(self):
        ident = self.blank()
        path = self.root / 'sizes.pdf'
        path.write_bytes(with_boxes(make_pdf([A4, A4]), [(14400, 14400), (72, 36)]))
        placed = canvases.place_pdf(ident, str(path), '0,1', 0, 0, 10)
        sides = []
        for im in placed['images']:
            with Image.open(self.root / 'NOTES' / ident / im['src']) as img:
                sides.append(max(img.size))
        self.assertEqual(sides, [canvases.PAGE_MAX_PX, canvases.PAGE_MIN_PX])
        self.assertAlmostEqual(placed['images'][0]['quad'][1][0], 14400 * canvases.MM_PER_POINT, places=0)
        for box in [(0.01, 0.01), (20000, 300), (3000, 20)]:
            path.write_bytes(with_boxes(make_pdf([A4]), [box]))
            with self.subTest(box=box):
                with self.assertRaises(canvases.CanvasError):
                    canvases.inspect_pdf(str(path))
                with self.assertRaises(canvases.CanvasError):
                    canvases.place_pdf(ident, str(path), '0', 0, 0, 0)
        self.assertEqual(len(self.meta(ident)['images']), 2)

    def test_pages_replay_first(self):
        ident = self.blank()
        placed = canvases.place_pdf(ident, self.pdf([A4]), '0', 0, 0, 0)
        self.assertEqual(placed['images'][0]['t'], 0)

    def test_page_count_is_capped(self):
        ident = self.blank()
        with patch.object(canvases, 'MAX_PAGES', 3):
            canvases.place_pdf(ident, self.pdf([A4, A4]), '0,1', 0, 0, 0)
            with self.assertRaises(canvases.CanvasError):
                canvases.place_pdf(ident, self.pdf([A4, A4]), '0,1', 0, 0, 0)

    def test_crossing_placements_share_the_cap(self):
        ident = self.blank()
        paths = [self.pdf([A4, A4]), self.pdf([A4, A4], rotations=[90])]
        with patch.object(canvases, 'MAX_PAGES', 3), ThreadPoolExecutor(2) as pool:
            jobs = [pool.submit(canvases.place_pdf, ident, path, '0,1', 0, 0, 0) for path in paths]
            outcomes = [job.exception() for job in jobs]
        self.assertEqual(sorted(type(e).__name__ for e in outcomes), ['CanvasError', 'NoneType'])
        self.assertEqual(len(self.meta(ident)['images']), 2)
        self.assertEqual(len(os.listdir(self.root / 'NOTES' / ident / 'images')), 2)

    def test_pixels_stay_within_the_budget(self):
        sizes = [(210, 297)] * 40
        longest = canvases.pixel_sizes(sizes, 0)
        area = sum(px * px * 210 / 297 for px in longest)
        self.assertLessEqual(area, canvases.PAGE_BUDGET_PX * 1.01)
        self.assertTrue(all(px >= canvases.PAGE_FLOOR_PX for px in longest))
        # Once the budget is spent, more pages get the floor, and MAX_PAGES bounds the floors.
        self.assertEqual(canvases.pixel_sizes(sizes[:2], canvases.PAGE_BUDGET_PX), [canvases.PAGE_FLOOR_PX] * 2)
        worst = canvases.PAGE_BUDGET_PX + canvases.MAX_PAGES * canvases.PAGE_FLOOR_PX**2
        self.assertLess(worst * 4 * 4 / 3, 600 * 2**20)  # RGBA with mipmaps, in bytes

    def test_placed_pixels_count_against_the_budget(self):
        ident = self.blank()
        with patch.object(canvases, 'PAGE_BUDGET_PX', 2_000_000):
            canvases.place_pdf(ident, self.pdf([A4]), '0', 0, 0, 0)
            placed = canvases.place_pdf(ident, self.pdf([A4]), '0', 0, 400, 0)
        with Image.open(self.root / 'NOTES' / ident / placed['images'][0]['src']) as img:
            self.assertEqual(max(img.size), canvases.PAGE_FLOOR_PX)


class Paper(unittest.TestCase):
    def test_clean(self):
        clean = edits.clean_edits({'paper': {'kind': 'square', 'spacing': '5'}})
        self.assertEqual(clean['paper'], {'kind': 'square', 'spacing': 5.0})
        self.assertEqual(edits.clean_edits({'paper': {'kind': 'ruled', 'spacing': 1e9}})['paper']['spacing'], 200)
        self.assertNotIn('paper', edits.clean_edits({}))
        for bad in [{'kind': 'hex', 'spacing': 5}, {'kind': 'dotted', 'spacing': 'nan'}, {'kind': 'dotted'}, 'x']:
            with self.subTest(bad=bad), self.assertRaises((ValueError, TypeError, KeyError)):
                edits.clean_edits({'paper': bad})

    def test_merge_treats_paper_as_one_value(self):
        dots, grid = {'kind': 'dotted', 'spacing': 5.0}, {'kind': 'square', 'spacing': 8.0}
        self.assertEqual(edits.merge_edits({}, {'paper': dots}, {'paper': grid})['paper'], dots)
        self.assertEqual(edits.merge_edits({'paper': dots}, {'paper': dots}, {'paper': grid})['paper'], grid)
        self.assertNotIn('paper', edits.merge_edits({}, {}, {}))


class PaperSaves(Storage):
    def setUp(self):
        super().setUp()
        self.ident = self.blank()
        self.folder = self.root / 'NOTES' / self.ident

    def save(self, body, rev):
        return edits.save_edits(self.folder, edits.clean_edits(body), rev, self.ident)

    def stored(self):
        return json.loads((self.folder / 'edits.json').read_text())

    def test_saves_without_paper_keep_it(self):
        grid = {'kind': 'square', 'spacing': 5.0}
        self.save({'paper': grid, 'layers': {}}, 0)
        stroke = dict(id='a', p=[0, 0, 5, 5], w=1, c=0)
        _, merged = self.save({'ink': [stroke], 'layers': {}}, 1)  # a viewer that hasn't seen the paper
        self.assertTrue(merged, 'the sender is told to catch up on the paper it lacks')
        self.assertEqual(self.stored()['paper'], grid)
        _, merged = self.save({'ink': [stroke], 'layers': {}, 'paper': grid}, 2)
        self.assertFalse(merged)
        self.save({}, 3)  # put everything back as uploaded: the paper stays
        self.assertEqual(self.stored()['paper'], grid)
        self.assertEqual(self.stored()['ink'], [])
        self.save({'paper': {'kind': 'plain', 'spacing': 5}, 'layers': {}}, 4)
        self.assertEqual(self.stored()['paper']['kind'], 'plain')

    def test_crossing_saves_merge_paper(self):
        self.save({'layers': {}}, 0)
        self.save({'paper': {'kind': 'ruled', 'spacing': 7}, 'layers': {}}, 1)
        stroke = dict(id='b', p=[0, 0, 5, 5], w=1, c=0)
        rev, _ = self.save({'ink': [stroke], 'layers': {}}, 1)  # saved against rev 1, before the paper
        self.assertEqual(rev, 3)
        self.assertEqual(self.stored()['paper'], {'kind': 'ruled', 'spacing': 7.0})
        self.assertEqual([i['id'] for i in self.stored()['ink']], ['b'])


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Http(unittest.TestCase):
    """The routes, against the real server in its own process and data folder."""

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        port = free_port()
        cls.base = f'http://127.0.0.1:{port}'
        app = Path(__file__).resolve().parent.parent / 'app'
        env = dict(os.environ, DATA_DIR=tmp.name, PORT=str(port), PYTHONPATH=str(app))
        cls.server = subprocess.Popen(
            [sys.executable, str(app / 'server.py')], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        cls.addClassCleanup(cls.server.wait)
        cls.addClassCleanup(cls.server.terminate)
        for _ in range(100):
            try:
                urllib.request.urlopen(cls.base + '/healthz', timeout=1)
                break
            except OSError:
                time.sleep(0.1)

    def call(self, method, path, body=b'', headers=None):
        headers = {'X-Concepts-Action': '1', **(headers or {})}
        request = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b'{}')

    def test_blank_then_place(self):
        status, made = self.call('POST', '/api/notes/blank', json.dumps({'title': 'Seminar'}).encode())
        self.assertEqual(status, 201)
        status, body = self.call('POST', f'/api/notes/{made["id"]}/pdf?inspect=1', make_pdf([A4, A4]))
        self.assertEqual((status, len(body['pages'])), (200, 2))
        status, body = self.call('POST', f'/api/notes/{made["id"]}/pdf?pages=1&gap=100&x=0&y=0', make_pdf([A4, A4]))
        self.assertEqual(status, 200)
        src = body['images'][0]['src']
        with urllib.request.urlopen(f'{self.base}/n/{made["id"]}/{src}') as response:
            self.assertEqual(response.status, 200)
        status, listed = self.call('GET', '/api/notes', None)
        self.assertIn(made['id'], [row['id'] for row in listed])

    def test_refusals(self):
        status, made = self.call('POST', '/api/notes/blank', json.dumps({'title': 'X'}).encode())
        pdf = f'/api/notes/{made["id"]}/pdf?pages=0'
        for path in ('/api/notes/blank', pdf):
            with self.subTest(path=path, length=-1):
                connection = http.client.HTTPConnection(self.base.removeprefix('http://'), timeout=10)
                connection.putrequest('POST', path)
                connection.putheader('X-Concepts-Action', '1')
                connection.putheader('Content-Length', '-1')
                connection.endheaders()
                # Uvicorn rejects negative lengths before routing the request to Django.
                self.assertEqual(connection.getresponse().status, 400)
                connection.close()
        self.assertEqual(self.call('POST', '/api/notes/blank', b'{}', {'X-Concepts-Action': '0'})[0], 403)
        self.assertEqual(self.call('POST', '/api/notes/blank', b'{"title": " "}')[0], 400)
        self.assertEqual(self.call('POST', '/api/notes/blank', b'[1]')[0], 400)
        self.assertEqual(self.call('POST', pdf, b'junk')[0], 422)
        self.assertEqual(self.call('POST', f'/api/notes/{IDENT}/pdf?pages=0', b'x')[0], 404)
        self.assertEqual(self.call('POST', pdf, b'', {'Content-Length': str(2**40)})[0], 413)
        tiny = with_boxes(make_pdf([A4]), [(0.01, 0.01)])
        status, body = self.call('POST', f'/api/notes/{made["id"]}/pdf?inspect=1', tiny)
        self.assertEqual(status, 422)
        self.assertIn('size', body['error'])


if __name__ == '__main__':
    unittest.main()
