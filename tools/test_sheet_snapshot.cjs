const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const assert = require('node:assert/strict');

const code = readFileSync(join(__dirname, '../integrations/SheetSnapshot.gs'), 'utf8');
const {planSheetCatalog_, buildSheetCatalogRequests_} = new Function(code +
  '\nreturn {planSheetCatalog_,buildSheetCatalogRequests_};')();
const track = 'a6455ffcc80465a8071f5a38';
const url = 'https://www.youtube.com/watch?v=ani4M9sPebs';
const row = (book, chapter, verses, decision='', target='', notes='') =>
  [book,String(chapter),'Music','Music',verses,'','Lectionary slot · unreviewed','',
    decision,target,'',notes,url,track];
const move = row('Exodus',25,'1–22','Move','Psalm 20:3-7','from Exodus');
const destination = row('Psalms',20,'8–end','','','from Psalms');
let p = planSheetCatalog_([move,destination],['a','b']);
assert.equal(p.placements.length,1);
const result = p.placements[0];
assert.deepEqual(result.values.slice(0,2),['Psalms','20']);
assert.equal(result.values[4],'3–7, 8–end');
assert.deepEqual(result.values.slice(8,12),['','','','from Exodus\n\nfrom Psalms']);
assert.equal(result.cellNote,'a\n\nb');
assert.equal(result.keepRow,7);
assert(!p.snapshot.includes('from Exodus'));
assert.equal(planSheetCatalog_([result.values]).snapshot,p.snapshot);
const sheet = {sheetId:2,gridProperties:{rowCount:7}};
const table = {tableId:'fake',range:{sheetId:2,startRowIndex:4,endRowIndex:7,startColumnIndex:1,endColumnIndex:15}};
let requests = buildSheetCatalogRequests_(p,2,sheet,table);
assert(requests.some(r=>r.deleteDimension?.range.startIndex===6));
assert.equal(requests.filter(r=>r.sortRange).length,1);
assert(!requests.some(r=>r.copyPaste));

p = planSheetCatalog_([row('Exodus',25,'1–22','Move','Psalm 20; Psalm 21:1–22:4')]);
assert.deepEqual(p.placements.map(r=>r.chapter),[20,21,22]);
assert.equal(planSheetCatalog_(p.placements.map(r=>r.values)).snapshot,p.snapshot);
requests = buildSheetCatalogRequests_(p,1,{sheetId:2,gridProperties:{rowCount:6}},
  {...table,range:{...table.range,endRowIndex:6}});
assert.equal(requests.filter(r=>r.copyPaste).length,2);
assert.equal(requests[0].appendDimension.length,2);
assert(requests[1].updateTable);
assert.throws(()=>planSheetCatalog_([row('Exodus',25,'1–22','Move','Psalm 200')]),/row 6/);

p = planSheetCatalog_([row('Exodus',25,'1–22','','Psalm 20')]);
assert.equal(p.hasDecisions,false);
assert.equal(p.placements[0].book,'Exodus');

p = planSheetCatalog_([move,row('Psalms',20,'8–end','','Psalm 22')]);
assert.equal(p.placements[0].values[9],'Psalm 22');
console.log('Sheet publication tests passed.');
