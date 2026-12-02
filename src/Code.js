/**
 * SWDI Scoring Test Runner — Apps Script back end (standalone web app, deployed with clasp).
 * Data lives in the Google Sheet below; testers only use the web app.
 */
var SHEET_ID = '__SHEET_ID__';   // replaced at build time from config.json
var DRIVE_FOLDER_ID = '__DRIVE_FOLDER_ID__';   // test-record PDFs; the Config tab's drive_folder_id overrides it

var SCHEMA = {
  Runs: ['Run ID', 'Family ID (HHID)', 'Mode', 'Tester', 'Interview date', 'Food threshold', 'Poverty threshold', 'Status', 'Members', 'Expected total (target)', 'Expected LOWB',
    'Stata total', 'Stata LOWB', 'Rule conflicts', 'N/A indicators', 'SWDI App total', '4Ps Forward total', 'Checks passed', 'Checks not passed',
    'Scenarios exercised', 'Notes', 'Created at', 'Updated at',
    'Household head', 'Created by', 'Last saved by', 'Environment', '4Ps Forward link', 'Progress', 'Revision',
    'SWDI App version', 'SWDI App used (date & time)', '4Ps Forward used (date & time)', '4Ps Forward assessment', 'Exported record link', 'Threshold period'],
  Roster: ['Key', 'Run ID', 'Member #', 'Name', 'Age', 'Sex', 'Relationship', 'Member status'],
  Entries: ['Key', 'Run ID', 'Member #', 'Member', 'Section', 'Variable', 'Question', 'Value', 'Meaning', 'Suggested value', 'Target scenarios', 'Changed from suggestion'],
  Scores: ['Key', 'Run ID', 'Code', 'Indicator', 'Weight', 'Expected level (target)', 'Expected weighted', 'Stata level', 'Rule conflict',
    'How graded (target)', 'Member breakdown', 'Stata as written', 'SWDI App observed (level)', 'SWDI App verdict', '4Ps Forward observed (level)',
    '4Ps Forward verdict', 'Final verdict', 'Scenarios exercised', 'Notes', 'Updated at'],
  Log: ['Timestamp', 'Tester', 'Run ID', 'Action', 'Details'],
  // Field pool: raw values the 4Ps Forward Assessment Review shows, kept to design validation rules (engine/swdi-pool.js).
  Captures: ['Capture ID', 'Assessment key', 'Household ID', 'Environment', 'Period', 'Interview date', 'Assessment status', 'C/ML', 'Origin',
    '4Ps Forward link', 'Captured at', 'Stored at', 'Stored by', 'Members', 'Answers', 'Redacted answers', 'Not read',
    'SWDI total', 'LOWB', 'Partial', 'ES (re-scaled)', 'SA (re-scaled)', 'Indicator levels'],
  'Capture Members': ['Capture ID', 'Member #', 'Age', 'Age source', 'Member status'],
  'Capture Values': ['Capture ID', 'Member #', 'Code', 'Value'],
  'Panel Fields': ['Key', 'Scope', 'Code', 'Label', 'Section', 'In BRVD form', 'First seen', 'Last seen', 'Notes'],
  // Validation rules designed from the field pool, for the SWDI CMS Assistant reviewer extension. Rule JSON is the source; Summary is for reading.
  'Validation Rules': ['Rule ID', 'Enabled', 'Summary', 'Severity', 'Message', 'Rule JSON', 'Created by', 'Created at', 'Updated by', 'Updated at']
};

function ss_() { return SpreadsheetApp.openById(SHEET_ID); }

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('SWDI Scoring Test Runner')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Creates any missing tab or header row. Safe to run repeatedly (run it once from the editor or let getBootstrap call it). */
function setupSheet() {
  var ss = ss_();
  Object.keys(SCHEMA).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var hdr = SCHEMA[name];
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, hdr.length).setValues([hdr]).setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
      sh.setFrozenRows(1);
      return;
    }
    // Newer versions only append columns: add any missing headers on the right, keep existing data where it is.
    var cur = sh.getRange(1, 1, 1, hdr.length).getValues()[0];
    var prefixOk = cur.every(function (v, i) { return v === '' || v === hdr[i]; });
    if (prefixOk && cur.some(function (v, i) { return v !== hdr[i]; }))
      sh.getRange(1, 1, 1, hdr.length).setValues([hdr]).setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff');
  });
}

function sheet_(name) { var sh = ss_().getSheetByName(name); if (!sh) { setupSheet(); sh = ss_().getSheetByName(name); } return sh; }

function table_(name) {
  var sh = sheet_(name);
  if (sh.getLastRow() < 2) return [];
  var v = sh.getDataRange().getValues(), h = v.shift(), tz = ss_().getSpreadsheetTimeZone();
  return v.filter(function (r) { return r[0] !== '' && r[0] !== null; }).map(function (r) {
    var o = {};
    h.forEach(function (k, i) { o[k] = r[i] instanceof Date ? Utilities.formatDate(r[i], tz, 'yyyy-MM-dd HH:mm') : r[i]; });
    return o;
  });
}

function config_() {
  var cfg = {}, testers = [];
  var sh = ss_().getSheetByName('Config');
  if (sh) sh.getDataRange().getValues().forEach(function (r) {
    if (r[0] === 'tester') { if (r[1]) testers.push(String(r[1])); }
    else if (r[0]) cfg[r[0]] = r[1];
  });
  return { config: cfg, testers: testers };
}

/** The signed-in Google account, when Google shares it with the script (same Workspace domain); '' otherwise. */
function user_() { try { return Session.getActiveUser().getEmail() || ''; } catch (e) { return ''; } }

function getBootstrap() {
  setupSheet();
  var c = config_(), user = user_();
  return JSON.stringify({ live: true, user: user, config: c.config, testers: c.testers, runs: table_('Runs'), scores: table_('Scores'), planningRoster: planningRoster_(table_('Roster')) });
}

// Read a consistent snapshot even when another tester is in the middle of a save.
function getPlanningHistory() {
  return withLock_(function () {
    return JSON.stringify(planningRecords_(table_('Runs'), table_('Scores'), table_('Roster'), table_('Entries'), /*PLANNING_VARIABLES*/[]));
  });
}

function getRun(runId) {
  var f = function (r) { return r['Run ID'] === runId; };
  return JSON.stringify({ roster: table_('Roster').filter(f), entries: table_('Entries').filter(f), scores: table_('Scores').filter(f) });
}

/** Roster, entries and scores of several runs from one read of each tab (Reports → detailed findings). runIdsJson: ["RUN-…", …]. */
function getRuns(runIdsJson) {
  var ids = JSON.parse(runIdsJson || '[]'), out = {};
  ids.forEach(function (id) { out[String(id)] = { roster: [], entries: [], scores: [] }; });
  [['Roster', 'roster'], ['Entries', 'entries'], ['Scores', 'scores']].forEach(function (t) {
    table_(t[0]).forEach(function (r) { var id = String(r['Run ID']); if (Object.prototype.hasOwnProperty.call(out, id)) out[id][t[1]].push(r); });
  });
  return JSON.stringify(out);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function nextRunId_() {
  var tz = ss_().getSpreadsheetTimeZone(), d = Utilities.formatDate(new Date(), tz, 'yyyyMMdd');
  var ids = table_('Runs').map(function (r) { return String(r['Run ID']); }).filter(function (x) { return x.indexOf('RUN-' + d) === 0; });
  var n = ids.length + 1, id;
  do { id = 'RUN-' + d + '-' + ('0' + n).slice(-2); n++; } while (ids.indexOf(id) >= 0);
  return id;
}

function replaceRows_(name, runId, rows) {
  var sh = sheet_(name), hdr = SCHEMA[name], last = sh.getLastRow();
  if (last >= 2) {
    var ids = sh.getRange(2, 2, last - 1, 1).getValues().map(function (r) { return r[0]; });
    for (var i = ids.length - 1; i >= 0; i--) {
      if (ids[i] !== runId) continue;
      var end = i; while (i - 1 >= 0 && ids[i - 1] === runId) i--;
      sh.deleteRows(i + 2, end - i + 1);
    }
  }
  if (!rows.length) return;
  var values = rows.map(function (o) { return hdr.map(function (k) { var v = o[k]; return v === undefined || v === null ? '' : v; }); });
  sh.getRange(sh.getLastRow() + 1, 1, values.length, hdr.length).setValues(values);
}

/** payload: {run:{...Runs headers}, roster:[...], entries:[...], scores:[...]}; returns the run ID. */
function saveRun(payloadJson, tester) {
  var p = typeof payloadJson === 'string' ? JSON.parse(payloadJson) : payloadJson;
  return withLock_(function () {
    var run = p.run, isNew = !run['Run ID'], who = user_() || String(tester || '').trim() || 'unknown';
    if (isNew) run['Run ID'] = nextRunId_();
    var id = run['Run ID'], now = new Date();
    var stamp = function (rows) { return rows.map(function (r) { r['Run ID'] = id; r.Key = id + '|' + r.Key.split('|').slice(1).join('|'); return r; }); };
    var sh = sheet_('Runs'), hdr = SCHEMA.Runs, last = sh.getLastRow(), rowIdx = -1;
    if (last >= 2) rowIdx = sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return r[0]; }).indexOf(id);
    run['Updated at'] = now; run['Last saved by'] = who;
    if (rowIdx < 0) { run['Created at'] = now; run['Created by'] = who; run.Revision = 1; }
    else {
      var old = sh.getRange(rowIdx + 2, 1, 1, hdr.length).getValues()[0], oldRev = Number(old[hdr.indexOf('Revision')]) || 0;
      // Two testers on the same run: refuse to overwrite a newer save the caller has not seen.
      if (p.baseRevision !== undefined && p.baseRevision !== null && Number(p.baseRevision) !== oldRev)
        throw new Error('This run was saved by ' + (old[hdr.indexOf('Last saved by')] || 'another tester') + ' after you opened it. Reopen the run to load their changes, then redo yours.');
      run['Created at'] = old[hdr.indexOf('Created at')] || now;
      run['Created by'] = old[hdr.indexOf('Created by')] || old[hdr.indexOf('Tester')] || who;
      run.Revision = oldRev + 1;
    }
    var vals = [hdr.map(function (k) { var v = run[k]; return v === undefined || v === null ? '' : v; })];
    var row = rowIdx >= 0 ? rowIdx + 2 : sh.getLastRow() + 1, famCol = hdr.indexOf('Family ID (HHID)');
    // Household IDs are text: without the text format Sheets turns 0600015303396 into the number 600015303396.
    vals[0][famCol] = String(vals[0][famCol]);
    sh.getRange(row, famCol + 1).setNumberFormat('@');
    sh.getRange(row, 1, 1, hdr.length).setValues(vals);
    replaceRows_('Roster', id, stamp(p.roster || []));
    replaceRows_('Entries', id, stamp(p.entries || []));
    replaceRows_('Scores', id, stamp((p.scores || []).map(function (s) { s['Updated at'] = now; return s; })));
    log_(who, id, isNew ? 'Created run' : 'Saved run', (p.entries || []).length + ' entries, ' + (p.scores || []).length + ' score rows');
    return JSON.stringify({ id: id, revision: run.Revision, createdBy: run['Created by'], savedBy: who });
  });
}

function deleteRun(runId, tester) {
  return withLock_(function () {
    ['Roster', 'Entries', 'Scores'].forEach(function (n) { replaceRows_(n, runId, []); });
    var sh = sheet_('Runs'), last = sh.getLastRow();
    if (last >= 2) { var i = sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return r[0]; }).indexOf(runId); if (i >= 0) sh.deleteRow(i + 2); }
    log_(user_() || tester, runId, 'Deleted run', '');
    return true;
  });
}

/** Google Drive folder ID for exported test records: Config tab drive_folder_id (ID or link), else config.json driveFolderId. */
function driveFolderId_() {
  var v = String(config_().config.drive_folder_id || '').trim() || (DRIVE_FOLDER_ID.indexOf('__') === 0 ? '' : DRIVE_FOLDER_ID);
  var m = v.match(/folders\/([-\w]{10,})/) || v.match(/[?&]id=([-\w]{10,})/) || v.match(/^([-\w]{10,})$/);
  return m ? m[1] : '';
}
function safeFileName_(name) {
  return String(name || 'SWDI test record').replace(/[\\\/:*?"<>|#%\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'SWDI test record';
}

/**
 * Converts the test-record HTML built by the web app to a PDF.
 * target 'download' → {name, base64}; target 'drive' → saves it in the Drive folder → {name, url, id, folderUrl}
 * and records the link in the run's 'Exported record link' column.
 */
function exportRecordPdf(html, fileName, runId, target, tester) {
  var who = user_() || String(tester || '').trim() || 'unknown', name = safeFileName_(fileName);
  var pdf = Utilities.newBlob(String(html || ''), 'text/html', name + '.html').getAs('application/pdf').setName(name + '.pdf');
  if (target !== 'drive') {
    log_(who, runId, 'Downloaded record PDF', name + '.pdf');
    return JSON.stringify({ name: name + '.pdf', base64: Utilities.base64Encode(pdf.getBytes()) });
  }
  var id = driveFolderId_();
  if (!id) throw new Error('No Google Drive folder is set for test records. Add drive_folder_id to the Config tab of the sheet.');
  var folder;
  try { folder = DriveApp.getFolderById(id); folder.getName(); }
  catch (e) {
    var owner = ''; try { owner = Session.getEffectiveUser().getEmail(); } catch (x) {}
    throw new Error('The web app cannot open the Google Drive folder ' + id + '. Share the folder as Editor with the account that deployed the web app' + (owner ? ' (' + owner + ')' : '') + ', then try again.');
  }
  var file = folder.createFile(pdf), url = file.getUrl();
  if (runId) withLock_(function () {
    var sh = sheet_('Runs'), hdr = SCHEMA.Runs, last = sh.getLastRow();
    if (last < 2) return;
    var i = sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return r[0]; }).indexOf(runId);
    if (i >= 0) sh.getRange(i + 2, hdr.indexOf('Exported record link') + 1).setValues([[url]]);
  });
  log_(who, runId, 'Uploaded record PDF to Drive', name + '.pdf ' + url);
  return JSON.stringify({ name: name + '.pdf', url: url, id: file.getId(), folderUrl: folder.getUrl() });
}

// ---------- field pool ----------
function deleteRowsById_(name, id) {
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2) return 0;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }), n = 0;
  for (var i = ids.length - 1; i >= 0; i--) {
    if (ids[i] !== id) continue;
    var end = i; while (i - 1 >= 0 && ids[i - 1] === id) i--;
    sh.deleteRows(i + 2, end - i + 1); n += end - i + 1;
  }
  return n;
}
// Values are written as plain text, so "0012", "1/2" or "2026-01-05" stay exactly as 4Ps Forward showed them.
function appendText_(name, rows) {
  if (!rows.length) return;
  var sh = sheet_(name), hdr = SCHEMA[name];
  var values = rows.map(function (o) { return hdr.map(function (k) { var v = o[k]; return v === undefined || v === null ? '' : String(v); }); });
  var rg = sh.getRange(sh.getLastRow() + 1, 1, values.length, hdr.length);
  rg.setNumberFormat('@'); rg.setValues(values);
}

/**
 * Stores one capture in the field pool. payload: SWDIPool.toRows(capture) → {capture, members[], values[], panel[]}.
 * A new capture of the same assessment (environment, household, period, interview date) replaces the earlier one under the same Capture ID.
 */
function saveCapture(payloadJson, tester) {
  var p = typeof payloadJson === 'string' ? JSON.parse(payloadJson) : payloadJson;
  return withLock_(function () {
    var who = user_() || String(tester || '').trim() || 'unknown', tz = ss_().getSpreadsheetTimeZone();
    var now = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'), c = p.capture || {};
    var caps = table_('Captures'), old = caps.filter(function (r) { return String(r['Assessment key']) === String(c['Assessment key']); })[0];
    var id = old ? String(old['Capture ID']) : '';
    if (!id) {
      var d = Utilities.formatDate(new Date(), tz, 'yyyyMMdd'), used = {}, n = 1;
      caps.forEach(function (r) { used[String(r['Capture ID'])] = 1; });
      do { id = 'CAP-' + d + '-' + ('00' + n).slice(-3); n++; } while (used[id]);
    }
    ['Captures', 'Capture Members', 'Capture Values'].forEach(function (t) { deleteRowsById_(t, id); });
    c['Capture ID'] = id; c['Stored at'] = now; c['Stored by'] = who;
    var stamp = function (rows) { return (rows || []).map(function (r) { r['Capture ID'] = id; return r; }); };
    appendText_('Captures', [c]);
    appendText_('Capture Members', stamp(p.members));
    appendText_('Capture Values', stamp(p.values));
    // Panel Fields: one row per field seen. Label, section and dates are refreshed; the Notes column is left to the reviewers.
    var sh = sheet_('Panel Fields'), hdr = SCHEMA['Panel Fields'], width = hdr.indexOf('Notes'), last = sh.getLastRow();
    var rows = last >= 2 ? sh.getRange(2, 1, last - 1, width).getValues() : [], at = {}, added = 0;
    rows.forEach(function (r, i) { at[String(r[0])] = i; });
    (p.panel || []).forEach(function (f) {
      var i = at[f.Key];
      if (i === undefined) {
        f['First seen'] = now; f['Last seen'] = now; at[f.Key] = rows.length; added++;
        rows.push(hdr.slice(0, width).map(function (k) { return f[k] === undefined || f[k] === null ? '' : String(f[k]); }));
      } else {
        var r = rows[i];
        if (f.Label) r[hdr.indexOf('Label')] = f.Label;
        if (f.Section) r[hdr.indexOf('Section')] = f.Section;
        r[hdr.indexOf('In BRVD form')] = f['In BRVD form'] || r[hdr.indexOf('In BRVD form')];
        r[hdr.indexOf('Last seen')] = now;
      }
    });
    if (rows.length) { var rg = sh.getRange(2, 1, rows.length, width); rg.setNumberFormat('@'); rg.setValues(rows); }
    log_(who, id, old ? 'Replaced capture' : 'Stored capture', (c['Household ID'] || '') + ' · ' + (p.values || []).length + ' answers' + (added ? ' · ' + added + ' new field(s)' : ''));
    return JSON.stringify({ id: id, replaced: !!old, answers: (p.values || []).length, members: (p.members || []).length, newFields: added });
  });
}

/** Field pool overview: stored captures (newest first) and one catalog entry per field. */
function getFieldPool() {
  var caps = table_('Captures');
  var list = caps.map(function (r) {
    return { id: r['Capture ID'], hhid: r['Household ID'], env: r.Environment, period: r.Period, status: r['Assessment status'],
      capturedAt: r['Captured at'], storedAt: r['Stored at'], storedBy: r['Stored by'], members: r.Members, answers: r.Answers, notRead: r['Not read'] };
  }).sort(function (a, b) { return String(b.storedAt).localeCompare(String(a.storedAt)); });
  return JSON.stringify({ captures: list, catalog: SWDIPool.catalog(table_('Capture Values'), table_('Panel Fields'), table_('Capture Members')), rules: rules_() });
}

function rules_() {
  return table_('Validation Rules').map(function (r) {
    var o; try { o = JSON.parse(r['Rule JSON']); } catch (e) { return null; }
    o.id = String(r['Rule ID']); o.enabled = String(r.Enabled).toLowerCase() !== 'no' && r.Enabled !== false;
    o.createdBy = r['Created by']; o.updatedBy = r['Updated by']; o.updatedAt = r['Updated at'];
    return o;
  }).filter(Boolean);
}

/** Creates (no id) or updates a validation rule. Returns {id, rules}. */
function saveValidationRule(ruleJson, tester) {
  var r = typeof ruleJson === 'string' ? JSON.parse(ruleJson) : ruleJson;
  var errs = SWDIPool.validateRule(r); if (errs.length) throw new Error(errs.join(' '));
  return withLock_(function () {
    var who = user_() || String(tester || '').trim() || 'unknown', now = Utilities.formatDate(new Date(), ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm');
    var sh = sheet_('Validation Rules'), hdr = SCHEMA['Validation Rules'], last = sh.getLastRow();
    var ids = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (x) { return String(x[0]); }) : [];
    var idx = r.id ? ids.indexOf(String(r.id)) : -1, old = idx >= 0 ? sh.getRange(idx + 2, 1, 1, hdr.length).getValues()[0] : null;
    if (!r.id || idx < 0) { var n = 1; do { r.id = 'VR-' + ('00' + n).slice(-3); n++; } while (ids.indexOf(r.id) >= 0); }
    var keep = { id: r.id, field: r.field, when: r.when || null, check: r.check, minAge: r.minAge === '' ? undefined : r.minAge, maxAge: r.maxAge === '' ? undefined : r.maxAge, severity: r.severity, message: r.message };
    var row = { 'Rule ID': r.id, Enabled: r.enabled === false ? 'No' : 'Yes', Summary: SWDIPool.describeRule(r), Severity: r.severity, Message: r.message, 'Rule JSON': JSON.stringify(keep),
      'Created by': old ? old[hdr.indexOf('Created by')] : who, 'Created at': old ? old[hdr.indexOf('Created at')] : now, 'Updated by': who, 'Updated at': now };
    var vals = [hdr.map(function (k) { return row[k] === undefined || row[k] === null ? '' : String(row[k]); })];
    var rg = idx >= 0 ? sh.getRange(idx + 2, 1, 1, hdr.length) : sh.getRange(sh.getLastRow() + 1, 1, 1, hdr.length);
    rg.setNumberFormat('@'); rg.setValues(vals);
    log_(who, r.id, old ? 'Updated validation rule' : 'Created validation rule', row.Summary);
    return JSON.stringify({ id: r.id, rules: rules_() });
  });
}

function deleteValidationRule(id, tester) {
  return withLock_(function () {
    var n = deleteRowsById_('Validation Rules', String(id));
    if (n) log_(user_() || tester, id, 'Deleted validation rule', '');
    return JSON.stringify({ rules: rules_() });
  });
}

/** Runs a rule over every stored capture: {checked, conditionMet, flagged[], captures}. */
function testValidationRule(ruleJson) {
  var r = typeof ruleJson === 'string' ? JSON.parse(ruleJson) : ruleJson;
  return JSON.stringify(SWDIPool.testRule(r, table_('Capture Values'), table_('Capture Members'), table_('Captures')));
}


function log_(tester, runId, action, details) {
  try { sheet_('Log').appendRow([new Date(), tester || '', runId || '', action, details || '']); } catch (e) {}
}
