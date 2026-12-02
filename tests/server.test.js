'use strict';
/* Runs src/Code.js against an in-memory fake of SpreadsheetApp to check saveRun / getRun / deleteRun. */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm'), fs = require('fs'), path = require('path');

function fakeSpreadsheet() {
  const sheets = {};
  function mkSheet(name) {
    const data = [], fmt = {};
    // Like Google Sheets: a text of digits becomes a number (losing leading zeros) unless the cell is formatted as text ('@').
    const coerce = (v, row, col) => typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v) && fmt[row + ',' + col] !== '@' ? Number(v) : v;
    const sh = {
      getName: () => name,
      getLastRow: () => { for (let i = data.length - 1; i >= 0; i--) if (data[i].some(v => v !== '' && v !== undefined)) return i + 1; return 0; },
      getLastColumn: () => Math.max(0, ...data.map(r => r.length)),
      getRange(r, c, nr = 1, nc = 1) {
        const rg = {
          getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => ((data[r - 1 + i] || [])[c - 1 + j] ?? ''))),
          setValues: vals => { vals.forEach((row, i) => { data[r - 1 + i] = data[r - 1 + i] || []; row.forEach((v, j) => { data[r - 1 + i][c - 1 + j] = coerce(v, r + i, c + j); }); }); return rg; },
          setNumberFormat: f => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) fmt[(r + i) + ',' + (c + j)] = f; return rg; },
          setFontWeight: () => rg, setBackground: () => rg, setFontColor: () => rg
        };
        return rg;
      },
      getDataRange: () => sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()),
      deleteRows: (r, n) => { data.splice(r - 1, n); }, deleteRow: r => { data.splice(r - 1, 1); },
      appendRow: row => { data[sh.getLastRow()] = row; }, setFrozenRows: () => {}, _data: data
    };
    return sh;
  }
  const ss = { getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = mkSheet(n)), getSpreadsheetTimeZone: () => 'Asia/Manila', _sheets: sheets };
  ss.insertSheet('Config').getRange(1, 1, 4, 2).setValues([['key', 'value'], ['food_threshold', 2053], ['poverty_threshold', 2647], ['tester', 'Tester 1']]);
  return ss;
}
function load() {
  const ss = fakeSpreadsheet();
  const ctx = {
    SpreadsheetApp: { openById: () => ss }, Session: { getActiveUser: () => ({ getEmail: () => 'tester@dswd.gov.ph' }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: (d, tz, f) => f === 'yyyyMMdd' ? '20261110' : d.toISOString() }, HtmlService: {}, JSON, Date
  };
  vm.createContext(ctx);
  const source = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const variables = require('../engine/swdi-coverage').variables;
  vm.runInContext(source('Code.js').replace('/*PLANNING_VARIABLES*/[]', JSON.stringify(variables)) + '\n' + source('planning-records.js') +
    '\n' + fs.readFileSync(path.join(__dirname, '../engine/swdi-pool.js'), 'utf8'), ctx);
  return { ctx, ss };
}
const payload = (id, fam, n) => ({
  run: { 'Run ID': id, 'Family ID (HHID)': fam, Mode: 'Guided', Status: 'Entering in SWDI App' },
  roster: Array.from({ length: n }, (_, i) => ({ Key: 'x|' + (i + 1), 'Member #': i + 1, Name: 'M' + (i + 1), Age: 30 })),
  entries: [{ Key: 'x|0|roof', 'Member #': 0, Variable: 'roof', Value: 1 }, { Key: 'x|1|sickind', 'Member #': 1, Variable: 'sickind', Value: 2 }],
  scores: [{ Key: 'x|A', Code: 'A', 'Expected level (target)': 2, 'Final verdict': 'PASS', 'Scenarios exercised': '|A.L1.no_skill|' }]
});

test('saveRun assigns IDs, replaces a run\'s rows on re-save and deleteRun removes them', () => {
  const { ctx, ss } = load();
  const boot = JSON.parse(ctx.getBootstrap());
  assert.equal(boot.config.food_threshold, 2053); assert.deepEqual(boot.testers, ['Tester 1']);
  const id1 = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-1', 3)), 't')).id;
  const id2 = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-2', 2)), 't')).id;
  assert.equal(id1, 'RUN-20261110-01'); assert.equal(id2, 'RUN-20261110-02');
  ctx.saveRun(JSON.stringify(payload(id1, 'FAM-1b', 4)), 't');      // re-save with a bigger roster
  const r1 = JSON.parse(ctx.getRun(id1)), r2 = JSON.parse(ctx.getRun(id2));
  assert.equal(r1.roster.length, 4); assert.equal(r2.roster.length, 2);
  assert.equal(r1.entries.length, 2); assert.equal(r1.scores[0].Key, id1 + '|A');
  const runs = JSON.parse(ctx.getBootstrap()).runs;
  assert.equal(runs.length, 2); assert.equal(runs.find(r => r['Run ID'] === id1)['Family ID (HHID)'], 'FAM-1b');
  ctx.deleteRun(id1, 't');
  const after = JSON.parse(ctx.getBootstrap());
  assert.equal(after.runs.length, 1); assert.equal(after.scores.length, 1);
  assert.equal(JSON.parse(ctx.getRun(id2)).roster.length, 2);
  assert.ok(ss._sheets.Log._data.length >= 4);
});

test('a 4Ps Forward household ID keeps its leading zero in the Runs sheet, on create and on re-save', () => {
  const { ctx } = load();
  const id = JSON.parse(ctx.saveRun(JSON.stringify(payload('', '0600015303396', 1)), 't')).id;
  const fam = () => JSON.parse(ctx.getBootstrap()).runs.find(r => r['Run ID'] === id)['Family ID (HHID)'];
  assert.equal(fam(), '0600015303396');
  ctx.saveRun(JSON.stringify(payload(id, '0600015303396', 2)), 't');
  assert.equal(fam(), '0600015303396');
});

test('getRuns returns the roster, entries and scores of several runs in one call', () => {
  const { ctx } = load();
  const id1 = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-1', 3)), 't')).id;
  const id2 = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-2', 2)), 't')).id;
  JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-3', 4)), 't'));
  const many = JSON.parse(ctx.getRuns(JSON.stringify([id1, id2, 'RUN-MISSING'])));
  assert.deepEqual(Object.keys(many).sort(), [id1, id2, 'RUN-MISSING'].sort());
  assert.equal(many[id1].roster.length, 3); assert.equal(many[id2].roster.length, 2);
  assert.equal(many[id1].entries.length, 2); assert.equal(many[id2].scores.length, 1);
  assert.ok(many[id1].roster.every(r => r['Run ID'] === id1));
  assert.deepEqual(many['RUN-MISSING'], { roster: [], entries: [], scores: [] });
});
test('multi-user: owner kept, last saver recorded, stale saves refused, old header row extended', () => {
  const { ctx, ss } = load();
  ctx.getBootstrap();
  // Simulate a sheet created by the earlier version (fewer Runs columns).
  const oldHdr = ctx.SCHEMA.Runs.slice(0, 23);
  ss._sheets.Runs._data.length = 0; ss._sheets.Runs._data.push(oldHdr.slice());
  ctx.setupSheet();
  assert.deepEqual(ss._sheets.Runs._data[0], ctx.SCHEMA.Runs);
  let who = 'ana@dswd.gov.ph';
  ctx.Session.getActiveUser = () => ({ getEmail: () => who });
  const a = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-9', 2)), 'Ana'));
  assert.equal(a.createdBy, 'ana@dswd.gov.ph'); assert.equal(a.revision, 1);
  who = 'ben@dswd.gov.ph';
  const p2 = payload(a.id, 'FAM-9', 2); p2.baseRevision = 1;
  const b = JSON.parse(ctx.saveRun(JSON.stringify(p2), 'Ben'));
  assert.equal(b.createdBy, 'ana@dswd.gov.ph'); assert.equal(b.savedBy, 'ben@dswd.gov.ph'); assert.equal(b.revision, 2);
  who = 'ana@dswd.gov.ph';
  const stale = payload(a.id, 'FAM-9', 2); stale.baseRevision = 1;
  assert.throws(() => ctx.saveRun(JSON.stringify(stale), 'Ana'), /saved by ben@dswd.gov.ph/);
  const run = JSON.parse(ctx.getBootstrap()).runs.find(r => r['Run ID'] === a.id);
  assert.equal(run['Created by'], 'ana@dswd.gov.ph'); assert.equal(run['Last saved by'], 'ben@dswd.gov.ph');
  // No Google identity (consumer accounts): fall back to the tester name typed in the app.
  who = '';
  const c = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-10', 1)), 'Carla'));
  assert.equal(c.createdBy, 'Carla');
});

test('planning reads existing scores and actual scoring inputs without changing a saved run or returning identities and free text', () => {
  const {ctx, ss} = load();
  ctx.getBootstrap();
  const input = payload('', 'PRIVATE-HOUSEHOLD', 2);
  input.run.Environment = 'Newlogic Preprod';
  input.roster[0].Name = 'Private name';
  input.roster[1]['Member status'] = 'Moved Out';
  input.entries[1]['Suggested value'] = 1;
  input.entries.push({Key:'x|1|jobind_specify', 'Member #':1, Variable:'jobind_specify', Value:'private free text'});
  ctx.saveRun(JSON.stringify(input),'example');
  const before = JSON.stringify(ss._sheets);
  const text = ctx.getPlanningHistory(), [r] = JSON.parse(text);
  assert.equal(JSON.stringify(ss._sheets),before);
  assert.doesNotMatch(text,/PRIVATE-HOUSEHOLD|Private name|private free text|@/);
  assert.equal(r.env,'Newlogic Preprod');
  assert.equal(r.household.hh.roof,1);
  assert.equal(r.household.members[0].sickind,2);
  assert.equal(r.household.members[1].status,3);
  assert.equal(r.scores[0].verdicts['Recorded platform'],'PASS');
});

test('exportRecordPdf downloads a PDF or saves it in the Drive folder and records the link on the run', () => {
  const { ctx, ss } = load();
  ctx.getBootstrap();
  const made = [];
  const blob = name => ({ name, getAs: () => blob('pdf'), setName(n) { this.name = n; return this; }, getBytes: () => [37, 80, 68, 70] });
  ctx.Utilities.newBlob = (html, type, name) => { assert.match(html, /SWDI Scoring Test Record/); return blob(name); };
  ctx.Utilities.base64Encode = bytes => 'b64:' + bytes.length;
  const id = JSON.parse(ctx.saveRun(JSON.stringify(payload('', 'FAM-7', 1)), 't')).id;
  const html = '<h1>SWDI Scoring Test Record</h1>';
  const dl = JSON.parse(ctx.exportRecordPdf(html, 'SWDI test record ' + id + ' - HH FAM-7 - 2026-11-23 14:05', id, 'download', 't'));
  assert.equal(dl.name, 'SWDI test record ' + id + ' - HH FAM-7 - 2026-11-23 14 05.pdf');   // ':' is not allowed in file names
  assert.equal(dl.base64, 'b64:4');
  // No folder configured (placeholder not replaced in this test) → clear message.
  assert.throws(() => ctx.exportRecordPdf(html, 'x', id, 'drive', 't'), /drive_folder_id/);
  // The Config tab may hold the folder link; the ID is taken from it.
  const cfg = ss._sheets.Config; cfg.appendRow(['drive_folder_id', 'https://drive.google.com/drive/folders/14egoC7xgpQc5jG9ZBPXlEgonVbxSUIaf?usp=drive_link']);
  ctx.DriveApp = { getFolderById: fid => {
    assert.equal(fid, '14egoC7xgpQc5jG9ZBPXlEgonVbxSUIaf');
    return { getName: () => 'Records', getUrl: () => 'https://drive.google.com/drive/folders/' + fid,
      createFile: b => { made.push(b.name); return { getUrl: () => 'https://drive.google.com/file/d/F1/view', getId: () => 'F1' }; } };
  } };
  const up = JSON.parse(ctx.exportRecordPdf(html, 'SWDI test record ' + id, id, 'drive', 't'));
  assert.equal(up.url, 'https://drive.google.com/file/d/F1/view');
  assert.deepEqual(made, ['SWDI test record ' + id + '.pdf']);
  const run = JSON.parse(ctx.getBootstrap()).runs.find(r => r['Run ID'] === id);
  assert.equal(run['Exported record link'], up.url);
  // A folder the deploying account cannot open → tells the tester what to share.
  ctx.DriveApp = { getFolderById: () => { throw new Error('No item with the given ID'); } };
  ctx.Session.getEffectiveUser = () => ({ getEmail: () => 'owner@dswd.gov.ph' });
  assert.throws(() => ctx.exportRecordPdf(html, 'x', id, 'drive', 't'), /Share the folder as Editor .*owner@dswd\.gov\.ph/);
});

test('planning grades saved runs with monthly thresholds: annual values are divided by 12', () => {
  const { ctx } = load();
  const runs = [
    { 'Run ID': 'RUN-A', 'Food threshold': 24636, 'Poverty threshold': 31764, 'Threshold period': 'Annual' },
    { 'Run ID': 'RUN-M', 'Food threshold': 2053, 'Poverty threshold': 2647, 'Threshold period': 'Monthly' },
    { 'Run ID': 'RUN-OLD', 'Food threshold': 2053, 'Poverty threshold': 2647 },
    { 'Run ID': 'RUN-NONE', 'Food threshold': '', 'Poverty threshold': '', 'Threshold period': 'Annual' }
  ];
  const th = JSON.parse(JSON.stringify(Object.fromEntries(ctx.planningRecords_(runs, [], [], [], []).map(r => [r.id, r.thresholds]))));
  assert.deepEqual(th['RUN-A'], { food: 2053, poverty: 2647 });
  assert.deepEqual(th['RUN-M'], { food: 2053, poverty: 2647 });
  assert.deepEqual(th['RUN-OLD'], { food: 2053, poverty: 2647 });
  assert.deepEqual(th['RUN-NONE'], { food: '', poverty: '' });
});

test('saveCapture stores a capture in the field pool, replaces a re-capture of the same assessment and keeps reviewer notes', () => {
  const { ctx, ss } = load();
  ctx.getBootstrap();
  const P = require('../engine/swdi-pool');
  const cap = (value, extra) => ({ kind: 'swdi-4psf-capture', capturedAt: '2026-12-01T02:00:00Z', env: 'Preprod', hhid: '0123456789012', period: '2026 Q4', interviewDate: '2026-11-20',
    score: { total: 2, lowb: 2, indicators: {} }, members: [{ memberIndex: 1, age: 40, status: 'active' }],
    answers: [{ scope: 'household', memberIndex: 0, code: 'radio', value, label: 'Radio', section: 'Assets' },
      { scope: 'member', memberIndex: 1, code: 'first_name', value: 'Juan', label: 'First name', section: 'Demography' }].concat(extra || []) });
  const a = JSON.parse(ctx.saveCapture(JSON.stringify(P.toRows(cap('0'))), 'Ana'));
  assert.equal(a.id, 'CAP-20261110-001'); assert.equal(a.replaced, false); assert.equal(a.answers, 2); assert.equal(a.newFields, 2);
  const panel = ss._sheets['Panel Fields']._data;
  panel[1][ctx.SCHEMA['Panel Fields'].indexOf('Notes')] = 'Rule idea: 0 but owned';
  const b = JSON.parse(ctx.saveCapture(JSON.stringify(P.toRows(cap('3', [{ scope: 'household', memberIndex: 0, code: 'own_radio', value: 'Yes', label: 'Owns a radio?', section: 'Assets' }]))), 'Ana'));
  assert.equal(b.id, a.id); assert.equal(b.replaced, true); assert.equal(b.newFields, 1);
  const c = JSON.parse(ctx.saveCapture(JSON.stringify(P.toRows(Object.assign(cap('0'), { hhid: '0999' }))), 'Ben'));
  assert.equal(c.id, 'CAP-20261110-002');
  assert.equal(ss._sheets.Captures._data.filter(r => r[0]).length, 3);   // header + 2 captures
  assert.equal(ss._sheets['Capture Values']._data.filter(r => r[0]).length, 1 + 3 + 2);
  assert.doesNotMatch(JSON.stringify(ss._sheets['Capture Values']._data), /Juan/);
  const pool = JSON.parse(ctx.getFieldPool());
  assert.equal(pool.captures.length, 2);
  const radio = pool.catalog.find(f => f.key === 'household:radio');
  assert.deepEqual(radio.top, [['0', 1], ['3', 1]]); assert.equal(radio.notes, 'Rule idea: 0 but owned');
  assert.ok(ss._sheets.Log._data.some(r => r[3] === 'Replaced capture'));
});

test('validation rules are saved in the sheet, updated in place, tested on the pool and deleted', () => {
  const { ctx, ss } = load();
  ctx.getBootstrap();
  ctx.Session.getActiveUser = () => ({ getEmail: () => '' });   // no Google identity: the typed tester name is used
  const P = require('../engine/swdi-pool');
  const cap = { kind: 'swdi-4psf-capture', capturedAt: '2026-12-01T02:00:00Z', env: 'Preprod', hhid: '0123456789012', period: '2026 Q4', interviewDate: '2026-11-20',
    score: { indicators: {} }, members: [], answers: [{ scope: 'household', memberIndex: 0, code: 'radio', value: '0' }, { scope: 'household', memberIndex: 0, code: 'own_radio', value: '1' }] };
  ctx.saveCapture(JSON.stringify(P.toRows(cap)), 'Ana');
  const r = { field: { scope: 'household', code: 'radio' }, when: { scope: 'household', code: 'own_radio', values: ['Yes'], match: ['Yes', '1'] }, check: 'zero', severity: 'warning', message: 'Owned but 0.' };
  assert.throws(() => ctx.saveValidationRule(JSON.stringify(Object.assign({}, r, { message: '' })), 'Ana'), /message/);
  const a = JSON.parse(ctx.saveValidationRule(JSON.stringify(r), 'Ana'));
  assert.equal(a.id, 'VR-001'); assert.equal(a.rules.length, 1); assert.equal(a.rules[0].enabled, true);
  const row = ss._sheets['Validation Rules']._data[1];
  assert.equal(row[2], 'Flag radio (household) when it is 0 and own_radio is Yes.');
  const b = JSON.parse(ctx.saveValidationRule(JSON.stringify(Object.assign({}, r, { id: 'VR-001', enabled: false })), 'Ben'));
  assert.equal(b.rules.length, 1); assert.equal(b.rules[0].enabled, false); assert.equal(b.rules[0].createdBy, 'Ana'); assert.equal(b.rules[0].updatedBy, 'Ben');
  assert.equal(JSON.parse(ctx.getFieldPool()).rules[0].id, 'VR-001');
  const t = JSON.parse(ctx.testValidationRule(JSON.stringify(r)));
  assert.equal(t.flagged.length, 1); assert.equal(t.flagged[0].a, '1');
  assert.equal(JSON.parse(ctx.deleteValidationRule('VR-001', 'Ana')).rules.length, 0);
});
