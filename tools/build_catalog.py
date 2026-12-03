#!/usr/bin/env python3
"""Build BibleNest's public chapter catalog from the existing Sheet exports."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, unquote, urlencode, urlsplit
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from editorial_decisions import apply_decisions
from sheet_catalog import load_sheet_locations


ROOT = Path(__file__).resolve().parents[1]
COUNTS = {
    'Genesis': 50, 'Exodus': 40, 'Leviticus': 27, 'Numbers': 36, 'Deuteronomy': 34,
    'Joshua': 24, 'Judges': 21, 'Ruth': 4, '1 Samuel': 31, '2 Samuel': 24, '1 Kings': 22,
    '2 Kings': 25, '1 Chronicles': 29, '2 Chronicles': 36, 'Ezra': 10, 'Nehemiah': 13,
    'Esther': 10, 'Job': 42, 'Psalms': 150, 'Proverbs': 31, 'Ecclesiastes': 12,
    'Song of Songs': 8, 'Isaiah': 66, 'Jeremiah': 52, 'Lamentations': 5, 'Ezekiel': 48,
    'Daniel': 12, 'Hosea': 14, 'Joel': 3, 'Amos': 9, 'Obadiah': 1, 'Jonah': 4, 'Micah': 7,
    'Nahum': 3, 'Habakkuk': 3, 'Zephaniah': 3, 'Haggai': 2, 'Zechariah': 14, 'Malachi': 4,
    'Matthew': 28, 'Mark': 16, 'Luke': 24, 'John': 21, 'Acts': 28, 'Romans': 16,
    '1 Corinthians': 16, '2 Corinthians': 13, 'Galatians': 6, 'Ephesians': 6, 'Philippians': 4,
    'Colossians': 4, '1 Thessalonians': 5, '2 Thessalonians': 3, '1 Timothy': 6, '2 Timothy': 4,
    'Titus': 3, 'Philemon': 1, 'Hebrews': 13, 'James': 5, '1 Peter': 5, '2 Peter': 3,
    '1 John': 5, '2 John': 1, '3 John': 1, 'Jude': 1, 'Revelation': 22,
}
BOOKS = list(COUNTS)
ALIASES = {book.lower(): book for book in BOOKS}
ALIASES.update({'psalm': 'Psalms', 'ps': 'Psalms', 'song of solomon': 'Song of Songs',
                'matt': 'Matthew', 'mt': 'Matthew', 'mk': 'Mark', 'lk': 'Luke', 'jn': 'John',
                'rom': 'Romans', 'phil': 'Philippians', 'rev': 'Revelation',
                '1 cor': '1 Corinthians', '2 cor': '2 Corinthians', 'heb': 'Hebrews'})
BOOK_TOKEN = '|'.join(re.escape(word) for word in sorted(ALIASES, key=len, reverse=True))
PART = re.compile(rf'^(?:(?P<book>{BOOK_TOKEN})\.?\s+)?(?P<a>\d+)(?::(?P<b>\d+)[a-z]?)?(?:\s*-\s*(?P<c>\d+)[a-z]?(?::(?P<d>\d+)[a-z]?)?)?[a-z]?$', re.I)
ART_REFERENCE = re.compile(rf'\b(?:{BOOK_TOKEN})\s+\d+\s*[:,]\s*\d+(?:\s*-\s*\d+)?\b', re.I)
URL_FIELDS = (
    ('aiArt', r'AI art\s*([1-4])[ab]'), ('sketchnote', r'Sketchnotes([1-4])[ab]'),
    ('bibleProject', r'Bible Project ([1-4])'), ('commentary', r'Research\s*([1-4])\s*-\s*link'),
    ('location', r'3dLink([1-4])'), ('video', r'The Chosen ([1-4])'),
    ('music', r'(?:Bible in )?Song\s*([1-4])?'), ('podcast', r'Bema ([1-4])'),
)


def slug(book):
    return book.lower().replace(' ', '-')


def reference(text):
    """Return explicit chapter segments, or raise on unresolved syntax."""
    normalized = str(text).strip().replace('–', '-').replace('—', '-')
    normalized = re.sub(r'\s*:\s*,?\s+Verse\s+', ':', normalized, flags=re.I)
    normalized = re.sub(r'(?<=\d):\s*$', '', normalized)
    if not normalized:
        raise ValueError('empty passage')
    book = chapter = None
    verse_context = False
    segments = []
    for raw in re.split('[,;]', normalized):
        part = raw.strip().strip('()').strip()
        match = PART.fullmatch(part)
        if not match:
            raise ValueError(f'unparsed passage part: {part}')
        label, a, b, c, d = match.groups()
        a, b, c, d = (int(n) if n else None for n in (a, b, c, d))
        if label:
            book = ALIASES[label.lower()]
            verse_context = False
        if not book:
            raise ValueError(f'missing book: {part}')
        if b is not None:
            start_chapter, start, end_chapter, end = a, b, c if d else a, d or c or b
        elif verse_context:
            start_chapter, start, end_chapter, end = chapter, a, chapter, c or a
        elif COUNTS[book] == 1 and (a != 1 or c):
            start_chapter, start, end_chapter, end = 1, a, 1, c or a
        else:
            start_chapter, start, end_chapter, end = a, None, c or a, None
        if not (1 <= start_chapter <= end_chapter <= COUNTS[book]):
            raise ValueError(f'chapter out of bounds: {part}')
        if start == 0 or end == 0 or (start_chapter == end_chapter and start and end and end < start):
            raise ValueError(f'invalid verse interval: {part}')
        for number in range(start_chapter, end_chapter + 1):
            first = start if number == start_chapter else (1 if start else None)
            last = end if number == end_chapter else None
            segments.append((book, number, first, last))
        chapter, verse_context = end_chapter, start is not None
    return list(dict.fromkeys(segments))


def url_for(value):
    try:
        parts = urlsplit(value)
        if parts.scheme not in ('http', 'https') or not parts.hostname or parts.username or parts.password:
            return None
        if parts.hostname in ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'):
            code = parts.path.lstrip('/') if parts.hostname == 'youtu.be' else parse_qs(parts.query).get('v', [''])[0]
            if re.fullmatch(r'[A-Za-z0-9_-]{11}', code):
                return f'https://www.youtube.com/watch?v={code}'
            # Legacy links can still work in a browser; never guess an ID.
        return value if not any(c.isspace() for c in value) else None
    except ValueError:
        return None


def art_passage(value):
    basename = unquote(urlsplit(value).path.rsplit('/', 1)[-1])
    basename = re.sub(r'-+(?=[A-Za-z])', ' ', basename.replace('–', '-').replace('_', ' '))
    matches = [re.sub(r'\s*,\s*', ':', match.group()) for match in ART_REFERENCE.finditer(basename)]
    return matches[0] if len(matches) == 1 else None


def commentary_chapter(value):
    parsed = urlsplit(value)
    if parsed.hostname != 'enduringword.com' or not parsed.path.startswith('/bible-commentary/'):
        return None
    title = unquote(parsed.path.removeprefix('/bible-commentary/').strip('/')).replace('-', ' ')
    chapter = re.fullmatch(rf'({BOOK_TOKEN})\s+(\d+)(?:\s*(?:[:,]|\s)\s*\d+(?:\s+\d+)?)?', title, re.I)
    if chapter:
        book = ALIASES[chapter[1].lower()]
        number = int(chapter[2])
        if 1 <= number <= COUNTS[book]:
            return book, number
    return None


def refresh_bibleproject():
    path = ROOT / 'bibleproject-metadata.json'
    snapshot = json.loads(path.read_text()) if path.exists() else {}
    rows = json.loads((ROOT / 'Scripture2.json').read_text())
    videos = {url_for(row.get(f'Bible Project {slot}', '').strip())
              for row in rows for slot in range(1, 5) if isinstance(row.get(f'Bible Project {slot}'), str)}
    videos = sorted(video for video in videos if video and re.fullmatch(r'https://www.youtube.com/watch\?v=[A-Za-z0-9_-]{11}', video))

    def fetch(video):
        query = urlencode({'url': video, 'format': 'json'})
        try:
            request = Request(f'https://www.youtube.com/oembed?{query}', headers={'User-Agent': 'Mozilla/5.0'})
            with urlopen(request, timeout=7) as response:
                metadata = json.load(response)
            return video, {key: metadata[key] for key in ('title', 'author_name') if metadata.get(key)}
        except (HTTPError, URLError, TimeoutError, ValueError):
            return video, None

    with ThreadPoolExecutor(max_workers=4) as workers:
        for video, metadata in workers.map(fetch, [v for v in videos if v not in snapshot]):
            if metadata:
                snapshot[video] = metadata
    path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2, sort_keys=True) + '\n')
    print(f'Metadata available for {sum(v in snapshot for v in videos)} of {len(videos)} canonical BibleProject-column URLs')


def video_passage(metadata):
    if re.sub(r'\s+', '', metadata.get('author_name', '').lower()) != 'bibleproject':
        return None
    # Only infer a passage from a title consisting of the reference itself.
    title = metadata.get('title', '').strip()
    try:
        return title if title and reference(title) else None
    except ValueError:
        return None


def video_overview(metadata):
    if re.sub(r'\s+', '', metadata.get('author_name', '').lower()) != 'bibleproject':
        return []
    title = metadata.get('title', '').strip()
    combined = {'Books of 1-2 Chronicles Summary': ['1 Chronicles', '2 Chronicles'],
                'Books of Ezra-Nehemiah Summary': ['Ezra', 'Nehemiah']}
    for prefix, books in combined.items():
        if title.startswith(prefix + ':'):
            return books
    match = re.match(rf'^(?:(?:Book|Gospel) of )?({BOOK_TOKEN}) Summary:', title, re.I)
    return [ALIASES[match[1].lower()]] if match else []


def build():
    overrides = json.loads((ROOT / 'catalog-overrides.json').read_text())
    commentary_index = set(json.loads((ROOT / 'enduring-word-chapters.json').read_text()))
    video_metadata = json.loads((ROOT / 'bibleproject-metadata.json').read_text())
    locations = defaultdict(dict)
    review = defaultdict(dict)
    topics = {}
    overviews = defaultdict(dict)

    def flag(reason, kind, value, source, assigned, metadata=None):
        key = (kind, value)
        item = review[reason].setdefault(key, dict(kind=kind, url=value, count=0, examples=[]))
        item['count'] += 1
        if len(item['examples']) < 4:
            item['examples'].append(dict(source, passage=assigned))
        if metadata:
            item['metadata'] = metadata

    for file, date_key in [('All_daily_scriptures.json', 'C. Date'), ('Scripture2.json', 'Date')]:
        data = json.loads((ROOT / file).read_text())
        for row_number, row in enumerate(data, 1):
            for field, val in row.items():
                item_type = next(((kind, match) for kind, pattern in URL_FIELDS
                                  if (match := re.fullmatch(pattern, field, re.I))), None)
                if not item_type or not isinstance(val, str) or not val.strip():
                    continue
                kind, match = item_type
                slot = match[1] or '1'
                source = dict(file=file, record=row_number, date=row.get(date_key, ''), field=field)
                assigned = str(row.get(f'Scripture {slot} address') or '')
                raw = val.strip()
                clean = url_for(raw)
                target = commentary_chapter(raw) if kind == 'commentary' else None
                if target:
                    book, number = target
                    chapter_slug = 'psalm' if book == 'Psalms' else slug(book)
                    canonical = f'https://enduringword.com/bible-commentary/{chapter_slug}-{number}/'
                    if canonical in commentary_index:
                        clean = canonical
                    elif not clean:
                        flag('commentary-url-needs-canonical-link', kind, raw, source, assigned)
                if not clean:
                    if not target:
                        flag('url-cannot-be-used', kind, raw, source, assigned)
                    continue
                if 'youtube.com/' in clean or 'youtu.be/' in clean:
                    if not re.fullmatch(r'https://www.youtube.com/watch\?v=[A-Za-z0-9_-]{11}', clean):
                        flag('nonstandard-youtube-url-preserved-for-review', kind, clean, source, assigned)
                rule = overrides.get(kind, {}).get(clean, {})
                if rule.get('exclude'):
                    flag('known-unavailable-url', kind, clean, source, assigned)
                    continue
                identity = hashlib.sha256(f'{kind}\0{clean}'.encode()).hexdigest()[:24]
                metadata = video_metadata.get(clean, {}) if kind == 'bibleProject' else {}
                name = rule.get('title') or metadata.get('title') or (str(row.get(f'3dNotes{slot}') or '').strip() if kind == 'location' else '')
                resource = dict(id=identity, kind=kind, url=clean)
                if name:
                    resource['title'] = name
                if rule.get('topic'):
                    topics[identity] = dict(resource, topic=rule['topic'])
                    if not rule.get('passages') and not rule.get('books'):
                        continue
                overview_books = rule.get('books') or (video_overview(metadata) if not rule.get('passages') else [])
                if overview_books:
                    for overview_book in overview_books:
                        if overview_book not in COUNTS:
                            raise ValueError(f'unknown overview book: {overview_book}')
                        overviews[overview_book][identity] = dict(resource, assignment='curated' if rule.get('books') else 'publisher-title')
                    continue
                filename_ref = art_passage(clean) if kind == 'aiArt' else None
                video_ref = video_passage(metadata) if kind == 'bibleProject' else None
                inferred = filename_ref or video_ref
                explicit = rule.get('passages') or ([inferred] if inferred else [])
                if kind == 'bibleProject' and not explicit:
                    flag('bibleproject-needs-editorial-assignment', kind, clean, source, assigned, metadata)
                    continue
                try:
                    if explicit:
                        segments = list(dict.fromkeys(segment for ref in explicit for segment in reference(ref)))
                    else:
                        segments = reference(assigned)
                except ValueError:
                    flag('unparsed-passage', kind, clean, source, assigned)
                    continue
                confidence = ('curated' if rule.get('passages') else 'filename' if filename_ref
                              else 'publisher-title' if video_ref else 'lectionary-slot')
                if not explicit and kind == 'commentary' and target:
                    if target not in {(book, chapter) for book, chapter, *_ in segments}:
                        flag('commentary-chapter-conflicts-with-slot', kind, clean, source, assigned)
                        continue
                    segments = [(*target, None, None)]
                    confidence = 'commentary-url'
                elif not explicit and re.search('[,;]', assigned):
                    flag('multiple-passage-parts-need-review', kind, clean, source, assigned)
                    continue
                if kind == 'sketchnote' and not explicit:
                    flag('sketchnote-needs-all-cited-passages', kind, clean, source, assigned)
                if kind == 'aiArt' and not explicit:
                    flag('ai-art-source-title-missing', kind, clean, source, assigned)
                if kind == 'location' and not explicit:
                    note_book = re.search(rf'\bin\s+the\s+({BOOK_TOKEN})\s+reading', name, re.I)
                    if note_book and ALIASES[note_book[1].lower()] not in {s[0] for s in segments}:
                        flag('location-note-conflicts-with-slot', kind, clean, source, assigned)
                        continue
                anchor = None
                if kind == 'aiArt':
                    try:
                        anchor = reference(rule['displayAt'])[0] if rule.get('displayAt') else segments[0]
                    except ValueError as error:
                        raise ValueError(f'invalid displayAt for {clean}: {error}') from error
                    if not any(anchor[:2] == match[:2] and (match[2] or 1) <= (anchor[2] or 1)
                               and (match[3] is None or (anchor[2] or 1) <= match[3]) for match in segments):
                        raise ValueError(f'displayAt falls outside the assigned passage: {clean}')
                for book, number, first, last in segments:
                    bucket = locations[book, number]
                    entry = bucket.setdefault(identity, dict(resource, ranges=set(), assignment=confidence, sources=0))
                    entry['ranges'].add((first, last))
                    entry['sources'] += 1
                    if anchor and (book, number) == anchor[:2]:
                        verse = anchor[2] or 1
                        entry['displayVerse'] = min(verse, entry.get('displayVerse', verse))

    sheet_file = ROOT / 'editorial' / 'sheet-decisions.json'
    if sheet_file.exists():
        published = json.loads(sheet_file.read_text())
        if published.get('version') == 2:
            locations = load_sheet_locations(published, COUNTS, locations)
        else:
            apply_decisions(locations, published, reference)

    files = {}
    manifest = dict(version=1, books={})
    for (book, chapter), items in sorted(locations.items(), key=lambda pair: (BOOKS.index(pair[0][0]), pair[0][1])):
        if not items:
            continue
        chapter_path = f'chapters/{slug(book)}/{chapter}.json'
        manifest['books'].setdefault(slug(book), dict(name=book, chapters=[]))['chapters'].append(chapter)
        by_verse = defaultdict(list)
        for item in items.values():
            ranges = item['ranges']
            item['ranges'] = [[None, None]] if (None, None) in ranges else sorted(ranges, key=lambda pair: (pair[0] or 0, pair[1] or 0))
            if 'displayVerse' in item:
                by_verse[item['displayVerse']].append(item['id'])
        files[chapter_path] = dict(version=1, book=book, chapter=chapter,
                                   resources=list(items.values()),
                                   artByVerse={verse: ids for verse, ids in sorted(by_verse.items())})
    for book, resources in overviews.items():
        manifest['books'].setdefault(slug(book), dict(name=book, chapters=[]))['overviews'] = list(resources.values())
    files['index.json'] = manifest
    files['topics.json'] = dict(version=1, resources=list(topics.values()))
    files['review.json'] = dict(version=1, groups={key: list(items.values()) for key, items in sorted(review.items())})
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='verify committed generated files')
    parser.add_argument('--prune', action='store_true', help='remove obsolete generated chapter files')
    parser.add_argument('--refresh-commentary-index', action='store_true', help='refresh English URLs from the publisher before building')
    parser.add_argument('--refresh-bibleproject', action='store_true', help='fetch titles for BibleProject-column YouTube URLs missing from the snapshot')
    args = parser.parse_args()
    if args.refresh_bibleproject:
        if args.check:
            parser.error('metadata refresh writes data and cannot be combined with --check')
        refresh_bibleproject()
    if args.refresh_commentary_index:
        if args.check:
            parser.error('index refresh writes data and cannot be combined with --check')
        request = Request('https://enduringword.com/commentary-sitemap.xml', headers={'User-Agent': 'Mozilla/5.0'})
        with urlopen(request, timeout=20) as response:
            sitemap = response.read().decode()
        chapters = sorted(set(re.findall(r'https://enduringword\.com/bible-commentary/[a-z0-9-]+-\d+/', sitemap)))
        if len(chapters) < 1000:
            raise SystemExit('Publisher index incomplete; preserved the last snapshot')
        (ROOT / 'enduring-word-chapters.json').write_text(json.dumps(chapters, indent=2) + '\n')
    directory = ROOT / 'catalog'
    files = build()
    existing = {path.relative_to(directory).as_posix() for path in directory.rglob('*.json')}
    stale = existing - files.keys()
    if stale and (args.check or not args.prune or any(not re.fullmatch(r'chapters/[a-z0-9-]+/\d+\.json', p) for p in stale)):
        raise SystemExit(f'Generated files are stale; review and remove before publishing: {sorted(stale)}')
    changed = []
    for filename, value in files.items():
        output = json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n'
        path = directory / filename
        if path.exists() and path.read_text() == output:
            continue
        changed.append(filename)
        if not args.check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(output)
    for filename in stale:
        (directory / filename).unlink()
    if args.check and changed:
        raise SystemExit(f'{len(changed)} generated files differ; run tools/build_catalog.py')
    print(f'{len(files)-3} chapter files; {len(changed)} generated files changed')


if __name__ == '__main__':
    main()
