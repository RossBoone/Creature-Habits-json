"""Validate chapter placements published by the BibleNest spreadsheet."""

import hashlib
import re
from collections import defaultdict
from urllib.parse import urlsplit


KINDS = {'aiArt', 'bibleProject', 'commentary', 'location', 'music', 'podcast', 'sketchnote', 'video'}
ASSIGNMENTS = {'curated', 'filename', 'publisher-title', 'commentary-url', 'lectionary-slot'}


def load_sheet_locations(payload, counts, metadata):
    """Use the snapshot for placement. The exports only supply optional source counts."""
    if (not isinstance(payload, dict) or payload.get('version') != 2
            or not isinstance(payload.get('resources'), list) or not isinstance(payload.get('chapters'), list)
            or not payload['chapters']):
        raise ValueError('Expected a nonempty version 2 Sheet catalog snapshot')

    resources = {}
    for row in payload['resources']:
        if not isinstance(row, list) or len(row) != 3 or not all(isinstance(x, str) for x in row):
            raise ValueError('Invalid Sheet catalog resource metadata')
        identity, kind, url = row
        parts = urlsplit(url)
        expected = hashlib.sha256(f'{kind}\0{url}'.encode()).hexdigest()[:24]
        if (kind not in KINDS or not re.fullmatch(r'[0-9a-f]{24}', identity) or identity != expected
                or identity in resources or parts.scheme not in {'http', 'https'} or not parts.hostname
                or parts.username is not None or any(char.isspace() for char in url)):
            raise ValueError(f'Invalid or duplicate Sheet catalog resource: {identity}')
        resources[identity] = dict(id=identity, kind=kind, url=url)

    locations = defaultdict(dict)
    used = set()
    for chapter_row in payload['chapters']:
        if not isinstance(chapter_row, list) or len(chapter_row) != 3:
            raise ValueError('Invalid Sheet catalog chapter')
        book, chapter, rows = chapter_row
        key = (book, chapter)
        if (not isinstance(book, str) or type(chapter) is not int or not 1 <= chapter <= counts.get(book, 0)
                or key in locations or not isinstance(rows, list) or not rows):
            raise ValueError(f'Invalid or duplicate Sheet catalog chapter: {key}')
        for row in rows:
            if not isinstance(row, list) or len(row) != 5:
                raise ValueError(f'Invalid Sheet catalog placement: {key}')
            identity, ranges, anchor, assignment, title = row
            if (not isinstance(identity, str) or identity not in resources or identity in locations[key]
                    or not isinstance(assignment, str) or assignment not in ASSIGNMENTS
                    or not isinstance(ranges, list) or not ranges or not isinstance(title, str)):
                raise ValueError(f'Invalid or duplicate Sheet catalog placement: {key}, {identity}')
            valid_ranges = set()
            for pair in ranges:
                if not isinstance(pair, list) or len(pair) != 2:
                    raise ValueError(f'Invalid Sheet verse range: {key}, {identity}')
                start, end = pair
                if (any(v is not None and (type(v) is not int or not 1 <= v <= 176) for v in pair)
                        or (start is not None and end is not None and start > end)):
                    raise ValueError(f'Invalid Sheet verse range: {key}, {identity}')
                valid_ranges.add((start, end))
            entry = dict(resources[identity], ranges=valid_ranges, assignment=assignment)
            previous = metadata.get(key, {}).get(identity, {})
            if title:
                entry['title'] = title
            elif 'title' in previous:
                entry['title'] = previous['title']
            if 'sources' in previous:
                entry['sources'] = previous['sources']
            if anchor is not None:
                if (entry['kind'] != 'aiArt' or type(anchor) is not int or not 1 <= anchor <= 176
                        or not any((start or 1) <= anchor <= (end or 176) for start, end in valid_ranges)):
                    raise ValueError(f'Art verse is outside its Sheet assignment: {key}, {identity}')
                entry['displayVerse'] = anchor
            locations[key][identity] = entry
            used.add(identity)
    if used != resources.keys():
        raise ValueError('The Sheet snapshot contains resources without a chapter')
    return locations
