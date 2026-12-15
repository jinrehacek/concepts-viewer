"""Saves that a device kept offline and sends again: each save id applies once. Also the offline routes."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import edits
import exporter
import storage
from test_viewer import IDENT, drawing, ink


def with_id(state, save):
    return edits.clean_edits(dict(state, save=save))


class SaveIds(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        paths = {k: str(self.root / k) for k in ('NOTES', 'ARCHIVE', 'PENDING', 'TMP')}
        self.enterContext(patch.multiple(storage, **paths))
        storage.initialize()
        source = self.root / 'input'
        source.write_bytes(drawing())
        built = self.root / 'new'
        exporter.export(source, 'Test', built)
        source.rename(built / 'source.concepts')
        storage.install(IDENT, built)
        self.target = self.root / 'NOTES' / IDENT
        self.generation = json.loads((self.target / 'notes.json').read_text())['fingerprint']

    def save(self, data, rev, continuation=False):
        return edits.save_edits(self.target, data, rev, self.generation, continuation)

    def stored(self):
        return edits.read_edits(self.target)

    def test_resent_save_applies_once(self):
        """The answer to a save was lost and the device sends it again, after another editor saved."""
        self.assertEqual(self.save(with_id(ink('x'), 'one'), 0), (1, False))
        self.save(ink('x', 'theirs'), 1)
        self.assertEqual(self.save(with_id(ink('x'), 'one'), 0), (1, False))
        self.assertEqual(self.stored()['rev'], 2)
        self.assertEqual([i['id'] for i in self.stored()['ink']], ['x', 'theirs'])

    def test_resend_cannot_undo_a_later_delete_by_another_editor(self):
        self.save(with_id(ink('x'), 'one'), 0)
        self.save(ink(), 1)
        self.save(with_id(ink('x'), 'one'), 0)
        self.assertEqual(self.stored()['ink'], [])

    def test_id_is_not_stored_in_the_edits(self):
        self.save(with_id(ink('x'), 'one'), 0)
        self.assertNotIn('save', self.stored())
        self.assertNotIn('save', json.loads((self.target / 'history' / '1.json').read_text()))

    def test_reset_with_an_id_still_clears_layers(self):
        self.save(edits.clean_edits({'layers': {'a': 'Mine'}, 'ink': []}), 0)
        self.save(with_id({}, 'reset'), 1)
        self.assertEqual(self.stored().get('layers'), {})

    def test_reset_as_sent_clears_layers_without_the_id(self):
        """The viewer sends a reset as {"save": id, "layers": {}}. A server without save ids keeps the id as an unknown
        key, so the body is no longer empty: the empty layers still mark it as a reset."""
        self.save(edits.clean_edits({'layers': {'a': 'Mine'}, 'assignments': {'1': 'a'}, 'ink': []}), 0)
        self.save(edits.clean_edits({'unknown': 'reset', 'layers': {}}), 1)
        self.assertEqual(self.stored().get('layers'), {})
        self.assertEqual(self.stored().get('assignments'), {})
        self.save(edits.clean_edits({'layers': {'a': 'Mine'}, 'ink': []}), 2)
        self.save(edits.clean_edits({'unknown': 'reset'}), 3)
        self.assertEqual(self.stored().get('layers'), {'a': 'Mine'}, 'the old body would keep the layers')

    def test_merged_result_is_remembered(self):
        self.save(ink('a'), 0)
        first = self.save(with_id(ink('b'), 'late'), 0)
        self.assertEqual(first, (2, True))
        self.assertEqual(self.save(with_id(ink('b'), 'late'), 0), first)

    def test_replaced_drawing_still_refuses_a_known_id(self):
        self.save(with_id(ink('x'), 'one'), 0)
        with self.assertRaises(edits.Conflict):
            edits.save_edits(self.target, with_id(ink('x'), 'one'), 0, 'another drawing')

    def test_only_recent_ids_are_kept(self):
        with patch.object(edits, 'KEEP_SAVES', 3):
            for i in range(5):
                self.save(with_id(ink(str(i)), f's{i}'), i)
        kept = json.loads((self.target / 'history' / 'saves.json').read_text())
        self.assertEqual(list(kept), ['s2', 's3', 's4'])

    def test_bad_ids_are_refused(self):
        for bad in ('', 'a b', 'x' * 81, 7):
            with self.assertRaises(ValueError):
                edits.clean_edits({'save': bad})

    def test_saves_without_an_id_are_unchanged(self):
        self.assertEqual(self.save(ink('a'), 0), (1, False))
        self.assertFalse((self.target / 'history' / 'saves.json').exists())


if __name__ == '__main__':
    unittest.main()
