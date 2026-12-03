const CATALOG_SYNC = Object.freeze({
  sheet: 'Chapter Resources',
  branch: 'chapter-resource-catalog',
  // Retain the existing Actions trigger path. Version 2 contains complete chapter placements.
  endpoint: 'https://api.github.com/repos/RossBoone/Creature-Habits-json/contents/editorial/sheet-decisions.json',
  headings: ['Book','Chapter','Type','Resource','Current verses','Art verse','Assignment source',
    'Suggested passage','Decision','Correct passages','New art verse','Editor notes','Resource URL','Catalog ID'],
});

function onOpen() {
  SpreadsheetApp.getUi().createMenu('BibleNest Catalog')
    .addItem('Publish decisions now', 'publishCatalogDecisions').addToUi();
}

// Older installations may still have this trigger. Editing stages a decision until Publish.
function catalogDecisionEdited() {}

function publishCatalogDecisions() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(spreadsheet);
    const rowCount = sheet.getLastRow() - 5;
    if (rowCount < 1) throw new Error('There are no Chapter Resources rows to publish.');
    const data = sheet.getRange(6, 2, rowCount, 14);
    const notes = sheet.getRange(6, 13, rowCount, 1);
    const rows = data.getDisplayValues(), cellNotes = notes.getNotes().flat();
    const plan = planSheetCatalog_(rows, cellNotes);
    const remote = getSheetCatalogRemote_(plan.snapshot);
    if (plan.hasDecisions) {
      const sortColumn = sheet.getRange(6,1,rowCount,1);
      if (sortColumn.getDisplayValues().some(row => row[0]) || sortColumn.getFormulas().some(row => row[0])) {
        throw new Error('Column A must be empty below the Chapter Resources header to sort the published rows.');
      }
      const id = spreadsheet.getId();
      const sheets = Sheets.Spreadsheets.get(id, {fields:'sheets(properties,tables)'}).sheets;
      const properties = sheets.find(s => s.properties.sheetId === sheet.getSheetId());
      const archive = sheets.find(s => s.properties.title === '_Retired Catalog Notes');
      const table = properties.tables && properties.tables.find(t => t.name === 'ChapterCatalog');
      if (!table || table.range.startRowIndex !== 4 || table.range.endRowIndex !== rowCount + 5 ||
          table.range.startColumnIndex !== 1 || table.range.endColumnIndex !== 15) {
        throw new Error('Include all Chapter Resources rows in the ChapterCatalog table before publishing.');
      }
      const requests = buildSheetCatalogRequests_(plan,rows.length,properties.properties,table,archive && archive.properties);
      if (JSON.stringify(data.getDisplayValues()) !== JSON.stringify(rows) ||
          JSON.stringify(notes.getNotes().flat()) !== JSON.stringify(cellNotes)) {
        throw new Error('Chapter Resources changed while preparing Publish. Try again with the latest edits.');
      }
      Sheets.Spreadsheets.batchUpdate({requests},id);
    }
    try {
      putSheetCatalog_(remote, plan.snapshot);
    } catch (err) {
      if (plan.hasDecisions) throw new Error('Rows updated in Sheets. GitHub publish is pending; retry Publish decisions now. ' + err.message);
      throw err;
    }
    spreadsheet.toast(remote.changed ? 'Catalog saved to GitHub. The rebuild runs on the catalog branch.' :
      'The GitHub chapter snapshot already matches the Sheet.', 'BibleNest', 8);
  } finally {
    lock.releaseLock();
  }
}

function getCatalogSheet_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName(CATALOG_SYNC.sheet);
  if (!sheet || JSON.stringify(sheet.getRange('B5:O5').getDisplayValues()[0]) !== JSON.stringify(CATALOG_SYNC.headings)) {
    throw new Error('The Chapter Resources tab or its headings do not match the BibleNest editing sheet.');
  }
  return sheet;
}

function githubSheetError_(label, response) {
  let message = '';
  try { message = JSON.parse(response.getContentText()).message || ''; } catch (err) {}
  return new Error(label + ' (HTTP ' + response.getResponseCode() + ')' + (message ? ': ' + message.slice(0,250) : '.'));
}

function getSheetCatalogRemote_(snapshot) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_CATALOG_TOKEN');
  if (!token) throw new Error('Add GITHUB_CATALOG_TOKEN in Apps Script project properties.');
  const headers = {Authorization:'Bearer ' + token, Accept:'application/vnd.github.object+json',
    'X-GitHub-Api-Version':'2022-11-28'};
  const {endpoint,branch} = CATALOG_SYNC;
  const response = UrlFetchApp.fetch(endpoint + '?ref=' + encodeURIComponent(branch),
    {headers,muteHttpExceptions:true,followRedirects:false});
  const status = response.getResponseCode();
  if (status !== 200 && status !== 404) throw githubSheetError_('GitHub snapshot read failed',response);
  const old = status === 200 ? JSON.parse(response.getContentText()) : null;
  if (old && !old.sha) throw new Error('GitHub did not return the expected snapshot.');
  const bytes = Utilities.newBlob(snapshot).getBytes();
  const gitHeader = Utilities.newBlob('blob ' + bytes.length + '\0').getBytes();
  const gitSha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1,gitHeader.concat(bytes))
    .map(b => ((b + 256) % 256).toString(16).padStart(2,'0')).join('');
  return {headers,sha:old && old.sha,changed:!old || old.sha !== gitSha};
}

function putSheetCatalog_(remote, snapshot) {
  if (!remote.changed) return;
  const {endpoint,branch} = CATALOG_SYNC;
  const payload = {branch,message:'Publish BibleNest chapter placements from Google Sheets',
    content:Utilities.base64Encode(snapshot,Utilities.Charset.UTF_8)};
  if (remote.sha) payload.sha = remote.sha;
  const response = UrlFetchApp.fetch(endpoint,{method:'put',headers:remote.headers,
    contentType:'application/json',payload:JSON.stringify(payload),muteHttpExceptions:true,followRedirects:false});
  if (![200,201].includes(response.getResponseCode())) throw githubSheetError_('GitHub snapshot write failed',response);
}
