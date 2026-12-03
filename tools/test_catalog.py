import json
import unittest
from collections import defaultdict

from build_catalog import ROOT, art_passage, reference, url_for
from editorial_decisions import apply_decisions
from sheet_catalog import load_sheet_locations


class CatalogTests(unittest.TestCase):
    def test_cross_chapter_and_discontinuous_passages(self):
        self.assertEqual(reference('1 Samuel 15:34–16:13'),
                         [('1 Samuel', 15, 34, None), ('1 Samuel', 16, 1, 13)])
        self.assertEqual(reference('1 John 5:1-5, 13-21'),
                         [('1 John', 5, 1, 5), ('1 John', 5, 13, 21)])
        self.assertEqual(reference('3 John 1-8'), [('3 John', 1, 1, 8)])
        with self.assertRaises(ValueError):
            reference('#VALUE!')

    def test_comma_in_art_filename_and_youtube_identity(self):
        self.assertEqual(art_passage('https://example.com/John_3%2C16-21.jpg'), 'John 3:16-21')
        self.assertIsNone(art_passage('https://example.com/a07ded_123~mv2.jpg'))
        self.assertEqual(url_for('https://youtu.be/k8P-x34iYRE?t=10'),
                         'https://www.youtube.com/watch?v=k8P-x34iYRE')

    def test_sheet_move_is_scoped_to_original_chapter(self):
        resource_id = 'd0b0190c76fa0f99fd2d2875'
        original = dict(id=resource_id, kind='music', url='https://www.youtube.com/watch?v=xZ9cXmZCXe0',
                        ranges={(1, 19)}, assignment='lectionary-slot', sources=1)
        locations = defaultdict(dict, {('Genesis', 1): {resource_id: original.copy()},
                                       ('Psalms', 119): {resource_id: original.copy()}})
        apply_decisions(locations, {'version': 1, 'decisions': [
            dict(book='Genesis', chapter=1, id=resource_id, action='move', passages=['Psalm 118'])
        ]}, reference)
        self.assertNotIn(resource_id, locations['Genesis', 1])
        self.assertIn(resource_id, locations['Psalms', 119])
        self.assertEqual(locations['Psalms', 118][resource_id]['ranges'], {(None, None)})

    def test_invalid_target_does_not_mutate_assignments(self):
        resource_id = 'd0b0190c76fa0f99fd2d2875'
        locations = defaultdict(dict, {('Genesis', 1): {resource_id: {'kind': 'music'}}})
        with self.assertRaises(ValueError):
            apply_decisions(locations, {'version': 1, 'decisions': [
                dict(book='Genesis', chapter=1, id=resource_id, action='move', passages=['Psalm 999'])
            ]}, reference)
        self.assertIn(resource_id, locations['Genesis', 1])

    def test_sheet_snapshot_replaces_original_placements_without_a_move_record(self):
        resource_id = 'a6455ffcc80465a8071f5a38'
        original = {('Exodus', 25): {resource_id: {'sources': 1}}}
        payload = {'version': 2, 'resources': [
            [resource_id, 'music', 'https://www.youtube.com/watch?v=ani4M9sPebs'],
        ], 'chapters': [['Psalms', 20, [[resource_id, [[None, None]], None, 'curated', '']]]]}
        placements = load_sheet_locations(payload, {'Exodus': 40, 'Psalms': 150}, original)
        self.assertNotIn(('Exodus', 25), placements)
        self.assertEqual(placements['Psalms', 20][resource_id]['ranges'], {(None, None)})
        payload['chapters'][0][2].append(payload['chapters'][0][2][0])
        with self.assertRaises(ValueError):
            load_sheet_locations(payload, {'Psalms': 150}, original)

    def test_all_art_indices_resolve_to_distinct_resources_at_that_verse(self):
        for path in (ROOT / 'catalog' / 'chapters').rglob('*.json'):
            chapter = json.loads(path.read_text())
            items = {entry['id']: entry for entry in chapter['resources']}
            with self.subTest(path=path):
                self.assertEqual(len(items), len(chapter['resources']))
                for verse, ids in chapter['artByVerse'].items():
                    self.assertEqual(len(ids), len(set(ids)))
                    for item_id in ids:
                        self.assertEqual(items[item_id]['kind'], 'aiArt')
                        self.assertEqual(items[item_id]['displayVerse'], int(verse))


if __name__ == '__main__':
    unittest.main()
