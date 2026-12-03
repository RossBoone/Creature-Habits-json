// Pure chapter planning. Keep book bounds and aliases aligned with tools/build_catalog.py.
const SHEET_BOOKS = Object.freeze({"Genesis":50,"Exodus":40,"Leviticus":27,"Numbers":36,"Deuteronomy":34,"Joshua":24,"Judges":21,"Ruth":4,"1 Samuel":31,"2 Samuel":24,"1 Kings":22,"2 Kings":25,"1 Chronicles":29,"2 Chronicles":36,"Ezra":10,"Nehemiah":13,"Esther":10,"Job":42,"Psalms":150,"Proverbs":31,"Ecclesiastes":12,"Song of Songs":8,"Isaiah":66,"Jeremiah":52,"Lamentations":5,"Ezekiel":48,"Daniel":12,"Hosea":14,"Joel":3,"Amos":9,"Obadiah":1,"Jonah":4,"Micah":7,"Nahum":3,"Habakkuk":3,"Zephaniah":3,"Haggai":2,"Zechariah":14,"Malachi":4,"Matthew":28,"Mark":16,"Luke":24,"John":21,"Acts":28,"Romans":16,"1 Corinthians":16,"2 Corinthians":13,"Galatians":6,"Ephesians":6,"Philippians":4,"Colossians":4,"1 Thessalonians":5,"2 Thessalonians":3,"1 Timothy":6,"2 Timothy":4,"Titus":3,"Philemon":1,"Hebrews":13,"James":5,"1 Peter":5,"2 Peter":3,"1 John":5,"2 John":1,"3 John":1,"Jude":1,"Revelation":22});
const SHEET_ALIASES = Object.fromEntries(Object.keys(SHEET_BOOKS).map(book => [book.toLowerCase(), book]));
Object.assign(SHEET_ALIASES, {'psalm':'Psalms','ps':'Psalms','song of solomon':'Song of Songs',
  'matt':'Matthew','mt':'Matthew','mk':'Mark','lk':'Luke','jn':'John','rom':'Romans','phil':'Philippians',
  'rev':'Revelation','1 cor':'1 Corinthians','2 cor':'2 Corinthians','heb':'Hebrews'});
const SHEET_BOOK_TOKEN = Object.keys(SHEET_ALIASES).sort((a, b) => b.length - a.length).join('|');
const SHEET_REFERENCE = new RegExp('^(?:(' + SHEET_BOOK_TOKEN +
  ')\\.?\\s+)?(\\d+)(?::(\\d+)[a-z]?)?(?:\\s*-\\s*(\\d+)[a-z]?(?::(\\d+)[a-z]?)?)?[a-z]?$', 'i');
const SHEET_KINDS = {'AI art':'aiArt','BibleProject':'bibleProject','Commentary':'commentary',
  'Street View / 3D':'location','Music':'music','Podcast':'podcast','Sketchnote':'sketchnote','Video':'video'};
const SHEET_ASSIGNMENTS = {'Editorial move applied':'curated','Manually assigned':'curated',
  'Filename':'filename','Publisher title':'publisher-title','Chapter in URL':'commentary-url',
  'Lectionary slot · unreviewed':'lectionary-slot'};
const SHEET_ACTIONS = ['Keep','Move','Add passage','Hide here','Set art verse'];

function parseSheetReference_(text) {
  const segments = [];
  let book, chapter, verseContext = false;
  for (const raw of text.replace(/[–—]/g, '-').split(/[,;]/)) {
    const match = raw.trim().match(SHEET_REFERENCE);
    if (!match) throw new Error('Unrecognized passage: ' + raw.trim());
    const [, label, a, b, c, d] = match;
    if (label) {
      book = SHEET_ALIASES[label.toLowerCase()];
      verseContext = false;
    }
    if (!book) throw new Error('Include the Bible book in the passage.');
    let firstChapter, lastChapter, first, last;
    if (b) {
      firstChapter = Number(a); lastChapter = Number(d ? c : a);
      first = Number(b); last = Number(d || c || b);
    } else if (verseContext || (SHEET_BOOKS[book] === 1 && (Number(a) !== 1 || c))) {
      firstChapter = lastChapter = verseContext ? chapter : 1;
      first = Number(a); last = Number(c || a);
    } else {
      firstChapter = Number(a); lastChapter = Number(c || a); first = last = null;
    }
    if (!(firstChapter >= 1 && lastChapter >= firstChapter && lastChapter <= SHEET_BOOKS[book]) ||
        [first,last].some(v => v !== null && !(v >= 1 && v <= 176)) ||
        (firstChapter === lastChapter && first !== null && last < first)) {
      throw new Error('Passage is out of bounds: ' + raw.trim());
    }
    for (let n = firstChapter; n <= lastChapter; n++) {
      segments.push([book,n,n === firstChapter ? first : (first === null ? null : 1), n === lastChapter ? last : null]);
    }
    chapter = lastChapter;
    verseContext = first !== null;
  }
  return segments;
}

function sheetVerseRanges_(value) {
  return String(value).split(',').map(raw => {
    const part = raw.trim();
    if (/^(?:whole chapter|1[–—-]end)$/i.test(part)) return [null,null];
    const match = part.match(/^(\d+)(?:[–—-](\d+|end))?$/i);
    if (!match) throw new Error('Invalid Current verses: ' + part);
    const start = Number(match[1]), end = /^end$/i.test(match[2] || '') ? null : Number(match[2] || start);
    if (!(start >= 1 && start <= 176) || (end !== null && (end < start || end > 176))) {
      throw new Error('Invalid Current verses: ' + part);
    }
    return [start,end];
  });
}

function mergeSheetRanges_(ranges) {
  if (ranges.some(([first,last]) => (first === null || first === 1) && last === null)) return [[null,null]];
  return [...new Map(ranges.map(pair => [JSON.stringify(pair),pair])).values()]
    .sort((a,b) => (a[0] || 0) - (b[0] || 0) || (a[1] || 0) - (b[1] || 0));
}

function sheetRangeLabel_(ranges) {
  return ranges.map(([a,b]) => a === null && b === null ? '1–end' : b === null ? a + '–end' :
    (a === b ? String(a) : (a || 1) + '–' + b)).join(', ');
}

function sheetVerseCovered_(ranges, n) {
  return ranges.some(([a,b]) => (a || 1) <= n && n <= (b || 176));
}

function planSheetCatalog_(rows, editorCellNotes = []) {
  const groups = new Map();
  const originalKeys = new Set();
  const resources = new Map();
  const hidden = [];
  let hasDecisions = false;
  const bookOrder = Object.keys(SHEET_BOOKS);
  const keyFor = (book,chapter,id) => book + '|' + chapter + '|' + id;
  const add = (item, book, chapter, ranges, anchor, edited) => {
    const key = keyFor(book,chapter,item.id);
    const bucket = groups.get(key) || [];
    bucket.push({item,book,chapter,ranges,anchor,edited,local:item.book === book && item.chapter === chapter});
    groups.set(key,bucket);
  };
  rows.forEach((r,index) => {
    const row = index + 6;
    try {
      const [book, ch, type, title, verses, artVerse, source, , decision, target, at, notes, url, id] = r;
      const chapter = Number(ch), kind = SHEET_KINDS[type];
      const key = keyFor(book,chapter,id);
      if (!Object.hasOwn(SHEET_BOOKS,book) || !Number.isInteger(chapter) || chapter < 1 ||
          chapter > SHEET_BOOKS[book] || !Object.hasOwn(SHEET_KINDS,type) || !Object.hasOwn(SHEET_ASSIGNMENTS,source) ||
          !/^[0-9a-f]{24}$/.test(id) || !/^https?:\/\/[^/\s]+(?:\/[^\s]*)?$/i.test(url) ||
          originalKeys.has(key)) throw new Error('Invalid or duplicate resource identity.');
      originalKeys.add(key);
      const existing = resources.get(id);
      if (existing && (kind !== existing[1] || url !== existing[2])) {
        throw new Error('A Catalog ID identifies conflicting links or types.');
      }
      resources.set(id,[id,kind,url]);
      const ranges = sheetVerseRanges_(verses);
      const anchor = artVerse ? Number(artVerse) : null;
      if (anchor !== null && (kind !== 'aiArt' || !Number.isInteger(anchor) || !sheetVerseCovered_(ranges,anchor))) {
        throw new Error('Art verse must fall inside its chapter assignment.');
      }
      const item = {row,r,book,chapter,id,kind,title,source,notes,cellNote:editorCellNotes[index] || ''};
      if (!decision) {
        add(item,book,chapter,ranges,anchor,false);
        return;
      }
      hasDecisions = true;
      if (!SHEET_ACTIONS.includes(decision)) throw new Error('Unknown decision: ' + decision);
      const pass = String(target).trim(), display = String(at).trim();
      if ((decision === 'Move' || decision === 'Add passage') !== Boolean(pass) ||
          (decision === 'Set art verse') !== Boolean(display)) {
        throw new Error('Check Correct passages and New art verse for this decision.');
      }
      if (decision === 'Hide here') {
        hidden.push({row,r,cellNote:item.cellNote});
        return;
      }
      if (decision === 'Keep') {
        add(item,book,chapter,ranges,anchor,true);
        return;
      }
      if (decision === 'Set art verse') {
        const points = parseSheetReference_(display);
        const [pBook,pChapter,start,end] = points[0];
        if (kind !== 'aiArt' || points.length !== 1 || pBook !== book || pChapter !== chapter ||
            start === null || start !== end || !sheetVerseCovered_(ranges,start)) {
          throw new Error('Set art verse needs one verse within this art assignment.');
        }
        add(item,book,chapter,ranges,start,true);
        return;
      }
      if (decision === 'Add passage') add(item,book,chapter,ranges,anchor,false);
      parseSheetReference_(pass).forEach(([destBook,destChapter,first,last],i) => {
        add(item,destBook,destChapter,[[first,last]],kind === 'aiArt' && i === 0 ? first || 1 : null,true);
      });
    } catch (err) {
      throw new Error('Chapter Resources row ' + row + ': ' + err.message);
    }
  });

  const claimed = new Set();
  const placements = [...groups.values()].map(items => {
    const local = items.find(x => x.local);
    const selected = local || items[0];
    if (local) claimed.add(local.item.row);
    const {book,chapter,item} = selected;
    const changed = items.some(x => x.edited);
    const ranges = mergeSheetRanges_(items.flatMap(x => x.ranges));
    const anchored = items.map(x => x.anchor).filter(x => x !== null);
    const anchor = (local && local.anchor !== null) ? local.anchor : (anchored.length ? Math.min(...anchored) : null);
    const finalSource = changed ? 'Manually assigned' : item.source;
    const notes = [...new Set(items.map(x => x.item.notes).filter(Boolean))].join('\n\n');
    const cellNote = [...new Set(items.map(x => x.item.cellNote).filter(Boolean))].join('\n\n');
    const title = item.title === item.r[2] ? '' : item.title;
    let values = item.r;
    if (changed || item.r[8]) {
      values = [...item.r];
      Object.assign(values,{0:book,1:String(chapter),4:sheetRangeLabel_(ranges),5:anchor === null ? '' : String(anchor),
        6:finalSource,7:item.r[8] ? '' : item.r[7],8:'',9:item.r[8] ? '' : item.r[9],
        10:item.r[8] ? '' : item.r[10],11:notes});
    }
    return {book,chapter,item,ranges,anchor,assignment:SHEET_ASSIGNMENTS[finalSource],title,changed,local,values,cellNote};
  });
  placements.sort((a,b) => bookOrder.indexOf(a.book)-bookOrder.indexOf(b.book) || a.chapter-b.chapter ||
    Number(!a.local)-Number(!b.local) || a.item.row-b.item.row);
  for (const p of placements) {
    const row = p.item.row;
    if (p.local) p.keepRow = p.local.item.row;
    else if (!claimed.has(row)) {
      p.keepRow = row;
      claimed.add(row);
    }
  }
  const chapters = new Map();
  const activeResources = new Set();
  for (const p of placements) {
    const key = p.book + '|' + p.chapter;
    if (!chapters.has(key)) chapters.set(key,[p.book,p.chapter,[]]);
    chapters.get(key)[2].push([p.item.id,p.ranges,p.anchor,p.assignment,p.title]);
    activeResources.add(p.item.id);
  }
  if (!chapters.size) throw new Error('The Sheet has no chapter assignments to publish.');
  return {placements,hasDecisions,hidden,snapshot:JSON.stringify({version:2,
    resources:[...resources.values()].filter(r => activeResources.has(r[0])).sort((a,b) => a[0].localeCompare(b[0])),
    chapters:[...chapters.values()]}) + '\n'};
}

function buildSheetCatalogRequests_(plan, rowCount, properties, table, archive) {
  const sheetId = properties.sheetId;
  const start = 5;
  let appended = 0;
  const finalRows = plan.placements.map(p => ({p,target:p.keepRow || start + rowCount + ++appended}));
  const occupied = start + rowCount + appended;
  const requests = [];
  const range = (a,b,c,d) => ({sheetId,startRowIndex:a,endRowIndex:b,startColumnIndex:c,endColumnIndex:d});
  const value = v => v === '' ? {} : {userEnteredValue:typeof v === 'number' ? {numberValue:v} : {stringValue:v}};
  const cells = (id,row,col,rows,fields = 'userEnteredValue') => ({updateCells:{
    start:{sheetId:id,rowIndex:row,columnIndex:col}, rows:rows.map(values => ({values})),fields
  }});
  if (occupied > properties.gridProperties.rowCount) {
    requests.push({appendDimension:{sheetId,dimension:'ROWS',length:occupied-properties.gridProperties.rowCount}});
  }
  if (occupied > table.range.endRowIndex) {
    requests.push({updateTable:{table:{tableId:table.tableId,range:{...table.range,endRowIndex:occupied}},fields:'range'}});
  }
  // Copy secondary targets before editing any of their source rows. Links and dropdowns travel with the copy.
  for (const {p,target} of finalRows) {
    if (!p.keepRow) requests.push({copyPaste:{source:range(p.item.row-1,p.item.row,1,15),
      destination:range(target-1,target,1,15),pasteType:'PASTE_NORMAL',pasteOrientation:'NORMAL'}});
  }
  for (const {p,target} of finalRows) {
    if (!p.changed && !p.item.r[8]) continue;
    const v = p.values;
    requests.push(cells(sheetId,target-1,1,[[value(v[0]),value(Number(v[1]))]]));
    requests.push(cells(sheetId,target-1,5,[[value(v[4]),value(v[5] ? Number(v[5]) : ''),
      ...v.slice(6,11).map(value)]]));
    requests.push(cells(sheetId,target-1,12,[[{...value(v[11]),...(p.cellNote ? {note:p.cellNote} : {})}]],'userEnteredValue,note'));
  }
  const sortKeys = new Map(finalRows.map(({target},i) => [target, i+1]));
  requests.push(cells(sheetId,start,0,Array.from({length:occupied-start},(_,i) =>
    [value(sortKeys.get(start+i+1) || occupied+i+1)])));
  requests.push({sortRange:{range:range(start,occupied,0,15),sortSpecs:[{dimensionIndex:0,sortOrder:'ASCENDING'}]}});
  const finalEnd = start + finalRows.length;
  if (finalEnd < occupied) requests.push({deleteDimension:{range:{sheetId,dimension:'ROWS',startIndex:finalEnd,endIndex:occupied}}});
  requests.push({repeatCell:{range:range(start,finalEnd,0,1),cell:{},fields:'userEnteredValue'}});
  const archived = plan.hidden.filter(({r,cellNote}) => r[11] || cellNote);
  if (archived.length) {
    const archiveId = archive ? archive.sheetId : 1739162721;
    if (!archive) {
      requests.push({addSheet:{properties:{sheetId:archiveId,title:'_Retired Catalog Notes',hidden:true,
        gridProperties:{rowCount:1000,columnCount:6,frozenRowCount:1}}}});
      requests.push(cells(archiveId,0,0,[['Book','Chapter','Catalog ID','Resource','Editor notes','Cell note'].map(value)]));
    }
    requests.push({appendCells:{sheetId:archiveId,rows:archived.map(({r,cellNote}) =>
      ({values:[r[0],r[1],r[13],r[3],r[11],cellNote].map(value)})),fields:'userEnteredValue'}});
  }
  return requests;
}
