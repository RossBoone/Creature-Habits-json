"""Apply scoped Google Sheet decisions to the generated chapter index."""
import re


def apply_decisions(locations, payload, reference):
    if payload.get('version') != 1 or not isinstance(payload.get('decisions'), list):
        raise ValueError('Expected a version 1 editorial decisions file')
    prepared = []
    seen = set()
    for decision in payload['decisions']:
        book, chapter = decision['book'], decision['chapter']
        resource_id, action = decision['id'], decision['action']
        key = (book, chapter, resource_id)
        if key in seen or not re.fullmatch(r'[0-9a-f]{24}', resource_id):
            raise ValueError(f'Duplicate or invalid editorial row: {key}')
        seen.add(key)
        original = locations.get((book, chapter), {}).get(resource_id)
        if original is None:
            raise ValueError(f'Chapter assignment no longer exists in source exports: {key}')
        if action not in ('keep', 'hide-here', 'move', 'add-passage', 'set-art-verse'):
            raise ValueError(f'Unexpected editorial action: {action}')
        passages = decision.get('passages', [])
        if not isinstance(passages, list) or not all(isinstance(x, str) for x in passages):
            raise ValueError(f'Invalid passages: {key}')
        if bool(passages) != (action in ('move', 'add-passage')):
            raise ValueError(f'Move and Add passage require references; other decisions omit them: {key}')
        segments = [segment for passage in passages for segment in reference(passage)]
        display = decision.get('displayAt')
        if bool(display) != (action == 'set-art-verse'):
            raise ValueError(f'Set art verse requires a display reference: {key}')
        if display:
            verse = reference(display)
            if (original['kind'] != 'aiArt' or len(verse) != 1 or verse[0][:2] != (book, chapter)
                    or verse[0][2] is None or verse[0][2] != verse[0][3]
                    or not any((start or 1) <= verse[0][2] <= (end or float('inf'))
                               for start, end in original['ranges'])):
                raise ValueError(f'Art verse must be a single verse within the current assigned passage: {key}')
            display = verse[0][2]
        prepared.append((key, action, original, segments, display))

    for (book, chapter, resource_id), action, original, _, display in prepared:
        if action in ('move', 'hide-here'):
            del locations[book, chapter][resource_id]
        elif action in ('keep', 'set-art-verse'):
            original['assignment'] = 'curated'
            if display:
                original['displayVerse'] = display

    for (_, _, resource_id), action, original, segments, _ in prepared:
        if not segments:
            continue
        for i, (book, chapter, first, last) in enumerate(segments):
            bucket = locations[book, chapter]
            if resource_id not in bucket:
                resource = {field: value for field, value in original.items() if field not in ('ranges', 'displayVerse')}
                bucket[resource_id] = dict(resource, ranges=set())
            entry = bucket[resource_id]
            entry['assignment'] = 'curated'
            entry['ranges'].add((first, last))
            if entry['kind'] == 'aiArt' and i == 0 and (action == 'move' or 'displayVerse' not in entry):
                entry['displayVerse'] = first or 1
