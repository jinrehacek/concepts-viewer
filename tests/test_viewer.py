import io
import json
import os
import shutil
import struct
import tempfile
import threading
import unittest
import uuid
import zipfile
from pathlib import Path
from unittest.mock import patch

import msgpack

import concepts
import edits
import exporter
import storage

IDENT = '12345678-1234-1234-1234-123456789abc'


def drawing(x=10, layered=False):
    """Minimal Android/Windows file with one stroke and two samples."""
    brush = [None, [None, [None, 4096], None, 1], msgpack.ExtType(5, bytes(16)), 2, 0]
    stroke = [6, [None, [None, brush]], None, None, 1, False] + [None] * 11
    stroke.append(struct.pack('<2f4H', x, 20, 42, 0, 3, 4) + struct.pack('<2f4H', 100, 120, 1, 65535, 3, 4))
    layer = [None, [None] * 6 + [True, 1], [[0, [0, stroke]]]]
    layers = [layer]
    if layered:
        # A hidden layer precedes visible ink. Its stroke must not take index 0
        # away from existing edits when an older drawing is rebuilt.
        layer[1][2] = 'Writing'
        uid = msgpack.ExtType(5, uuid.UUID(IDENT).bytes)
        lower = [1, [4, uid, 'Draft', None, None, True, False, 0.5], [[0, [0, stroke]]]]
        empty = [1, [4, None, None, None, None, False, True, 1], []]
        layers = [lower, layer, empty]
    tree = [None, [None] * 4 + [layers]]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as archive:
        archive.writestr('metadata.json', json.dumps({'identifier': IDENT}))
        archive.writestr('tree.pack', msgpack.packb(tree))
    return buf.getvalue()


def ink(*ids):
    return edits.clean_edits({'ink': [dict(id=k, p=[0, 0, 1, 1], w=1, c=0) for k in ids]})


class Notes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        paths = {k: str(self.root / k) for k in ('NOTES', 'ARCHIVE', 'PENDING', 'TMP')}
        self.enterContext(patch.multiple(storage, **paths))
        storage.initialize()
        self.target = self.root / 'NOTES' / IDENT
        storage.install(IDENT, self.build())
        self.fingerprint = json.loads((self.target / 'notes.json').read_text())['fingerprint']

    def build(self, x=10):
        path = self.root / 'input'
        path.write_bytes(drawing(x))
        built = self.root / 'new'
        self.assertEqual(exporter.export(path, 'Test', built), IDENT)
        path.rename(built / 'source.concepts')
        return built

    def save(self, data, rev, continuation=False):
        return edits.save_edits(self.target, data, rev, self.fingerprint, continuation)

    def test_decode(self):
        stroke = concepts.load(self.target / 'source.concepts').strokes[0]
        self.assertEqual(stroke['pts'], [(10, -20), (100, -120)])
        self.assertEqual(stroke['scale'], [0.8, 1.2])
        self.assertEqual(stroke['tool'], 4096)
        self.assertEqual(stroke['brush'][2].data, bytes(16))
        self.assertEqual(struct.unpack_from('<4H', stroke['raw_points'], 8), (42, 0, 3, 4))
        self.assertEqual(struct.unpack_from('<II', (self.target / 'notes.bin').read_bytes()), (1, 2))

    def test_source_layer_order_and_legacy_indices(self):
        path = self.root / 'layered.concepts'
        path.write_bytes(drawing(layered=True))
        out = self.root / 'layered'
        exporter.export(path, 'Layer test', out)
        manifest = json.loads((out / 'notes.json').read_text())
        draft, writing, empty = manifest['layers']
        self.assertEqual(draft, dict(id=IDENT, name='Draft', visible=False, locked=True, opacity=0.5, start=1, count=1))
        self.assertEqual((writing['name'], writing['start'], writing['count']), ('Writing', 0, 1))
        self.assertEqual((empty['name'], empty['count']), ('Layer 3', 0))
        self.assertEqual(manifest['stats']['hiddenLayers'], 1)
        self.assertEqual(struct.unpack_from('<2I', (out / 'notes.bin').read_bytes(), 16), (0xFF000000, 0x80000000))

    def test_repeated_save_then_undo_after_merge(self):
        self.save(ink('a'), 0)
        self.save(ink('b'), 0)
        rev, merged = self.save(ink('b'), 0)
        self.assertTrue(merged)
        self.assertEqual(len(edits.read_edits(self.target)['ink']), 2)
        self.save(ink(), rev, True)
        self.assertEqual(edits.read_edits(self.target)['ink'], ink('a')['ink'])

    def test_last_move_wins(self):
        self.save({'strokes': {'1': [1, 2], '2': [2, 3]}}, 0)
        self.save({'strokes': {'1': [5, 6]}}, 0)
        self.assertEqual(edits.read_edits(self.target)['strokes'], {'1': [5, 6], '2': [2, 3]})

    def test_same_then_changed(self):
        self.save(ink('a'), 0)
        storage.install(IDENT, self.build())
        self.assertEqual(edits.read_edits(self.target)['rev'], 1)
        self.assertFalse(os.listdir(storage.ARCHIVE))
        storage.install(IDENT, self.build(50))
        with self.assertRaises(edits.Conflict):
            self.save(ink('b'), 1)
        self.assertEqual(edits.read_edits(self.target), {})
        (old,) = Path(storage.ARCHIVE).iterdir()
        self.assertEqual(edits.read_edits(old)['ink'], ink('a')['ink'])
        self.assertTrue((old / 'history/1.json').exists())
        self.assertEqual((old / 'source.concepts').read_bytes()[:2], b'PK')

    def test_replacing_embedded_resource_starts_new_history(self):
        built = self.build()
        with zipfile.ZipFile(built / 'source.concepts', 'a') as z:
            z.writestr('resources/extra.png', b'new')
        storage.install(IDENT, built)
        with self.assertRaises(edits.Conflict):
            self.save(ink('a'), 0)
        self.assertEqual(len(storage.library(storage.ARCHIVE)), 1)

    def test_swap_failure(self):
        built = self.build(50)
        rename = os.rename

        def fail(src, dest):
            if src == built:
                raise OSError('simulated installation failure')
            rename(src, dest)

        with patch('os.rename', fail), self.assertRaises(OSError):
            storage.install(IDENT, built)
        self.assertTrue((self.target / 'source.concepts').exists())
        self.assertFalse(os.listdir(storage.PENDING))

    def test_crash_recovery(self):
        self.target.rename(Path(storage.PENDING) / f'{IDENT}.{uuid.uuid4()}')
        (Path(storage.TMP) / 'tmpabc' / 'note').mkdir(parents=True)
        (Path(storage.TMP) / 'tmpspool').write_bytes(b'body')
        storage.initialize()
        self.assertTrue(self.target.exists())
        self.assertFalse(os.listdir(storage.TMP))

    def test_recovery_after_the_swap(self):
        """A crash after the new folder took the note's place: the old copy is archived, or dropped if it held
        the same drawing, whose edits were copied across before the swap."""
        self.save(ink('a'), 0)
        key = str(uuid.uuid4())
        for name in (f'{IDENT}.same', f'{IDENT}.{key}'):
            shutil.copytree(self.target, Path(storage.PENDING) / name)
        storage.initialize()
        self.assertFalse(os.listdir(storage.PENDING))
        self.assertEqual(edits.read_edits(self.target)['ink'], ink('a')['ink'])
        self.assertEqual(edits.read_edits(Path(storage.ARCHIVE) / key)['ink'], ink('a')['ink'])

    def test_replacement_is_on_disk_before_the_old_copy_goes(self):
        self.save(ink('a'), 0)
        synced, fsync = set(), os.fsync

        def record(fd):
            synced.add(os.readlink(f'/proc/self/fd/{fd}'))
            fsync(fd)

        built = self.build()
        with patch('os.fsync', record):
            storage.install(IDENT, built)
        expected = {str(p.relative_to(self.target)) for p in self.target.rglob('*')} | {'.'}
        # write_json syncs its temporary file before renaming it over notes.json
        got = {os.path.relpath(p, built) for p in synced if p.startswith(str(built)) and not p.endswith('.tmp')}
        self.assertEqual(got, expected)
        self.assertIn('edits.json', got)
        self.assertIn(storage.PENDING, synced)

    def test_upgrade_preserves_edits_and_never_downgrades(self):
        self.save(ink('a'), 0)
        manifest = self.target / 'notes.json'
        meta = json.loads(manifest.read_text())
        manifest.write_text(json.dumps(dict(meta, format=5)))
        storage.upgrade_notes()
        self.assertEqual(json.loads(manifest.read_text())['format'], exporter.FORMAT)
        self.assertEqual(edits.read_edits(self.target)['ink'], ink('a')['ink'])
        manifest.write_text(json.dumps(dict(meta, format=100)))
        storage.upgrade_notes()
        self.assertEqual(json.loads(manifest.read_text())['format'], 100)

    def test_expired_history(self):
        with patch.object(edits, 'KEEP_REVISIONS', 2):
            for i in range(3):
                self.save(ink(str(i)), i)
        with self.assertRaises(edits.Conflict):
            self.save(ink('a'), 0)

    def test_pressure_round_trip(self):
        pressed = edits.clean_edits({'ink': [dict(id='a', p=[0, 0, 1, 1], w=1, c=0, q=[60, 170])]})
        self.save(pressed, 0)
        self.assertEqual(edits.read_edits(self.target)['ink'][0]['q'], [60, 170])
        self.assertNotIn('q', ink('a')['ink'][0])
        for bad in ([60], [60, 256], [-1, 0]):
            with self.assertRaises(ValueError):
                edits.clean_edits({'ink': [dict(id='a', p=[0, 0, 1, 1], w=1, c=0, q=bad)]})

    def test_old_tab_keeps_pressure(self):
        pressed = edits.clean_edits({'ink': [dict(id='a', p=[0, 0, 1, 1], w=1, c=0, q=[60, 170])]})
        rev, _ = self.save(pressed, 0)
        moved = edits.clean_edits({'ink': [dict(id='a', p=[5, 5, 6, 6], w=1, c=0), dict(id='b', p=[0, 0], w=1, c=0)]})
        self.save(moved, rev)
        stored = {i['id']: i for i in edits.read_edits(self.target)['ink']}
        self.assertEqual(stored['a']['p'], [5, 5, 6, 6])
        self.assertEqual(stored['a']['q'], [60, 170])
        self.assertNotIn('q', stored['b'])
        self.save(edits.clean_edits({'ink': [dict(id='a', p=[1, 1, 2, 2], w=1, c=0)]}), 0)  # and through a merge
        self.assertEqual(edits.read_edits(self.target)['ink'][0]['q'], [60, 170])

    def test_legacy_ink(self):
        storage.write_json(self.target / 'edits.json', {'ink': [dict(p=[1, 2], c=0, w=1)]})
        self.assertEqual(edits.read_edits(self.target)['ink'][0]['id'], 'legacy-0')

    def test_save_waiting_for_install_checks_new_drawing(self):
        built = self.build(60)
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor() as pool, patch.object(storage, 'edits_lock', threading.RLock()) as lock:
            with patch.object(edits, 'edits_lock', lock), lock:
                future = pool.submit(self.save, ink('a'), 0)
                storage.install(IDENT, built)
            with self.assertRaises(edits.Conflict):
                future.result()

    def test_merge_layer_names_and_ink(self):
        a, b = ink('a'), ink('b')
        for state, key in [(a, 'first'), (b, 'second')]:
            state['layers'] = {key: key.title()}
            state['ink'][0]['layer'] = key
            self.save(edits.clean_edits(state), 0)
        stored = edits.read_edits(self.target)
        self.assertEqual(stored['layers'], {'first': 'First', 'second': 'Second'})
        self.assertEqual([i['layer'] for i in stored['ink']], ['first', 'second'])
        self.save(ink('a', 'b'), stored['rev'])
        self.assertEqual(edits.read_edits(self.target)['ink'], stored['ink'])
        rev, _ = self.save(ink(), stored['rev'] + 1)
        self.assertEqual(edits.read_edits(self.target)['layers'], stored['layers'])
        self.save(edits.clean_edits({}), rev)
        self.assertFalse(edits.read_edits(self.target)['layers'])
        for bad in ({'bad key': 'ok'}, {'a': ''}, {'b': 'x' * 65}):
            with self.assertRaises(ValueError):
                edits.clean_edits({'layers': bad})
