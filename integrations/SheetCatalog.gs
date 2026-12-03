const CATALOG_SYNC = Object.freeze({
  sheet: 'Chapter Resources',
  branch: 'chapter-resource-catalog',
  endpoint: 'https://api.github.com/repos/RossBoone/Creature-Habits-json/contents/editorial/sheet-decisions.json',
  headings: ['Book','Chapter','Type','Resource','Current verses','Art verse','Assignment source',
    'Suggested passage','Decision','Correct passages','New art verse','Editor notes','Resource URL','Catalog ID'],
  actions: {'Keep':'keep','Move':'move','Add passage':'add-passage','Hide here':'hide-here','Set art verse':'set-art-verse'},
});

const CATALOG_MAPPING_SHEET = '_Catalog Sync Map';
const CATALOG_MAPPING_HEADER = ['Current book', 'Current chapter', 'Catalog ID', 'Original book',
  'Original chapter', 'Baseline decision', 'Baseline passages', 'Original verses', 'Original art verse'];

function collectMappedCatalogDecisions_(spreadsheet, visibleRows) {
  const mapping = spreadsheet.getSheetByName(CATALOG_MAPPING_SHEET);
  if (!mapping) return collectCatalogDecisions_(visibleRows);

  const values = mapping.getDataRange().getDisplayValues();
  if (JSON.stringify(values[0]) !== JSON.stringify(CATALOG_MAPPING_HEADER)) {
    throw new Error('The hidden catalog assignment mapping has unexpected headings.');
  }
  const byCurrent = new Map();
  const originalKeys = new Set();
  for (const [book, chapter, id, originalBook, originalChapter, decision, passages] of values.slice(1)) {
    const key = `${book}|${chapter}|${id}`;
    const originalKey = `${originalBook}|${originalChapter}|${id}`;
    if (originalKeys.has(originalKey) || !/^[0-9a-f]{24}$/.test(id) ||
        !book || !originalBook || !/^[1-9]\d{0,2}$/.test(chapter) ||
        !/^[1-9]\d{0,2}$/.test(originalChapter) ||
        (decision !== '' && decision !== 'Move') || (Boolean(decision) !== Boolean(passages))) {
      throw new Error('The hidden catalog assignment mapping has an invalid or duplicate source row.');
    }
    originalKeys.add(originalKey);
    if (!byCurrent.has(key)) byCurrent.set(key, []);
    byCurrent.get(key).push({originalBook, originalChapter, decision, passages});
  }

  const expanded = [];
  const used = new Set();
  for (const visible of visibleRows) {
    const key = `${visible[0]}|${visible[1]}|${visible[13]}`;
    const sources = byCurrent.get(key);
    if (!sources) {
      expanded.push(visible);
      continue;
    }
    if (used.has(key)) throw new Error('Duplicate consolidated catalog row: ' + key);
    used.add(key);
    const choice = visible[8];
    const target = String(visible[9] || '').trim();
    const displayAt = String(visible[10] || '').trim();
    if ((choice && !CATALOG_SYNC.actions[choice]) ||
        (choice && (choice === 'Move' || choice === 'Add passage') !== Boolean(target)) ||
        (choice && (choice === 'Set art verse') !== Boolean(displayAt))) {
      throw new Error('Check the decision and Scripture reference for ' + key);
    }
    for (const source of sources) {
      const row = [...visible];
      row[0] = source.originalBook;
      row[1] = source.originalChapter;
      if (!choice || (choice === 'Keep' && source.decision)) {
        row[8] = source.decision;
        row[9] = source.passages;
        row[10] = '';
      } else if (choice === 'Add passage' && source.decision === 'Move') {
        row[8] = 'Move';
        row[9] = [...new Set((source.passages + ';' + target).split(';').map(ref => ref.trim()))].join('; ');
      }
      expanded.push(row);
    }
  }
  if (used.size !== byCurrent.size) {
    throw new Error('A consolidated catalog row is missing. Use a decision to edit its chapter instead of replacing its Book, Chapter, or Catalog ID.');
  }
  return collectCatalogDecisions_(expanded);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('BibleNest Catalog')
    .addItem('Publish decisions now', 'publishCatalogDecisions')
    .addItem('Enable publishing on edit', 'installCatalogEditTrigger').addToUi();
}

function installCatalogEditTrigger() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  getCatalogSheet_(spreadsheet);
  catalogToken_();
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'catalogDecisionEdited' && t.getTriggerSourceId() === spreadsheet.getId())) {
    ScriptApp.newTrigger('catalogDecisionEdited').forSpreadsheet(spreadsheet).onEdit().create();
  }
  spreadsheet.toast('Publishing enabled. Enter the passage first and select the decision last.', 'BibleNest');
}

function catalogDecisionEdited(event) {
  const range = event.range;
  if (range.getSheet().getName() !== CATALOG_SYNC.sheet || range.getLastRow() < 6 ||
      range.getColumn() > 12 || range.getLastColumn() < 10) return;
  publishCatalogSnapshot_(event.source);
}

function publishCatalogDecisions() {
  publishCatalogSnapshot_(SpreadsheetApp.getActiveSpreadsheet());
}

function getCatalogSheet_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(CATALOG_SYNC.sheet);
  if (!sheet || JSON.stringify(sheet.getRange('B5:O5').getDisplayValues()[0]) !== JSON.stringify(CATALOG_SYNC.headings)) {
    throw new Error('The Chapter Resources tab or its headings do not match the BibleNest editing sheet.');
  }
  return sheet;
}

function catalogToken_() {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_CATALOG_TOKEN');
  if (!token) throw new Error('Add GITHUB_CATALOG_TOKEN in Apps Script project properties.');
  return token;
}

function collectCatalogDecisions_(rows) {
  const decisions = [];
  const seen = new Set();
  const passageSyntax = /^(?:[1-3]\s+)?[A-Za-z]+(?:\s+[A-Za-z]+){0,4}\s+\d+(?:(?:\s*[:,–—-]\s*|\s+)\d+[a-z]?)*$/i;
  rows.forEach((row, index) => {
    if (!row[8]) return;
    const [book, chapter, type] = row;
    const id = row[13];
    const action = CATALOG_SYNC.actions[row[8]];
    const key = `${book}|${chapter}|${id}`;
    const pass = String(row[9] || '').trim();
    const displayAt = String(row[10] || '').trim();
    const passages = pass ? pass.split(';').map(s => s.trim()) : [];
    if (!action || seen.has(key) || !/^[0-9a-f]{24}$/.test(id) || !/^[1-9]\d{0,2}$/.test(chapter) ||
        !/^(?:[1-3] )?[A-Za-z]+(?: [A-Za-z]+){0,4}$/.test(book)) {
      throw new Error(`Check the decision or source identifiers in row ${index + 6}.`);
    }
    if ((action === 'move' || action === 'add-passage') !== Boolean(pass) || passages.some(p => !passageSyntax.test(p))) {
      throw new Error(`Enter a valid Scripture reference for Move or Add passage in row ${index + 6}.`);
    }
    if ((action === 'set-art-verse') !== Boolean(displayAt) || (displayAt && (type !== 'AI art' || !passageSyntax.test(displayAt)))) {
      throw new Error(`Set art verse requires a single Scripture reference on an AI art row (${index + 6}).`);
    }
    seen.add(key);
    const entry = {book, chapter: Number(chapter), id, action};
    if (passages.length) entry.passages = passages;
    if (displayAt) entry.displayAt = displayAt;
    decisions.push(entry);
  });
  decisions.sort((a, b) => `${a.book}|${a.chapter}|${a.id}`.localeCompare(`${b.book}|${b.chapter}|${b.id}`));
  return JSON.stringify({version: 1, decisions}, null, 2) + '\n';
}

function publishCatalogSnapshot_(spreadsheet) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(spreadsheet);
    const rows = sheet.getLastRow() >= 6 ? sheet.getRange(6, 2, sheet.getLastRow() - 5, 14).getDisplayValues() : [];
    const snapshot = collectMappedCatalogDecisions_(spreadsheet, rows);
    const headers = {Authorization: `Bearer ${catalogToken_()}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'};
    const {endpoint, branch} = CATALOG_SYNC;
    const current = UrlFetchApp.fetch(`${endpoint}?ref=${encodeURIComponent(branch)}`, {headers, muteHttpExceptions:true, followRedirects:false});
    const status = current.getResponseCode();
    if (status !== 200 && status !== 404) throw new Error(`GitHub read failed (HTTP ${status}).`);
    const old = status === 200 ? JSON.parse(current.getContentText()) : null;
    if (old && (!old.sha || old.encoding !== 'base64')) throw new Error('GitHub did not return the expected decisions file.');
    if (old && Utilities.newBlob(Utilities.base64Decode(old.content.replace(/\s/g, ''))).getDataAsString('UTF-8') === snapshot) return;
    const payload = {branch, message:'Sync BibleNest resource decisions from Google Sheets', content:Utilities.base64Encode(snapshot, Utilities.Charset.UTF_8)};
    if (old) payload.sha = old.sha;
    const saved = UrlFetchApp.fetch(endpoint, {method:'put', headers, contentType:'application/json', payload:JSON.stringify(payload), muteHttpExceptions:true, followRedirects:false});
    if (![200,201].includes(saved.getResponseCode())) throw new Error(`GitHub write failed (HTTP ${saved.getResponseCode()}). Retry from the BibleNest Catalog menu.`);
    spreadsheet.toast('Decisions saved to GitHub. The catalog rebuild runs on the catalog branch.', 'BibleNest');
  } finally {
    lock.releaseLock();
  }
}
