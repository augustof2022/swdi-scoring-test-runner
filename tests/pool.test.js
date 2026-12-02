'use strict';
/* Field pool: capture → sheet rows (with identity fields redacted), field catalog and two-field comparison. */
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../engine/swdi-pool');
const { FIELDS } = require('../engine/swdi-fields');

const cap = (over = {}) => Object.assign({
  kind: 'swdi-4psf-capture', v: 1, capturedAt: '2026-12-01T02:00:00.000Z', env: 'Preprod', hhid: '0123456789012', period: '2026 Q4', interviewDate: '2026-11-20',
  status: 'For Review', url: 'https://4ps-dp-preprod.dswd.gov.ph/x',
  score: { total: 2.31, lowb: 2, partial: null, es_rescaled: 2.1, sa_rescaled: 2.4, indicators: { A: 2, C: null } },
  members: [{ memberIndex: 1, name: 'Juan', age: 40, ageSource: 'age at interview', status: 'active' }, { memberIndex: 2, name: 'Ana', age: 12, status: 'active' }],
  answers: [
    { scope: 'household', memberIndex: 0, code: 'radio', value: '0', label: 'Radio/Radio cassette', section: 'Assets' },
    { scope: 'household', memberIndex: 0, code: 'own_radio', value: 'Yes', label: 'Owns a radio?', section: 'Assets' },
    { scope: 'household', memberIndex: 0, code: 'hh_address', value: 'Purok 3, Real St.', label: 'Address', section: 'Location' },
    { scope: 'member', memberIndex: 1, code: 'first_name', value: 'Juan', label: 'First name', section: 'Demography' },
    { scope: 'member', memberIndex: 1, code: 'sickind', value: '2', label: 'Sick in the past 30 days?', section: 'Health' },
    { scope: 'member', memberIndex: 2, code: 'sickind', value: '1', label: 'Sick in the past 30 days?', section: 'Health' },
    { scope: 'member', memberIndex: 2, code: 'jobind_specify', value: '', label: 'Specify', section: 'Employment' }
  ], scan: { unopenedSections: [], incompleteMembers: [] }
}, over);

test('toRows keeps every panel value, marks BRVD form fields and redacts identity and free text', () => {
  const r = P.toRows(cap(), { fields: FIELDS });
  assert.equal(r.values.length, 7);
  assert.equal(r.redacted, 2);
  const v = Object.fromEntries(r.values.map(x => [x['Member #'] + ':' + x.Code, x.Value]));
  assert.equal(v['0:radio'], '0'); assert.equal(v['0:own_radio'], 'Yes');
  assert.equal(v['0:hh_address'], '(filled)'); assert.equal(v['1:first_name'], '(filled)');
  assert.equal(v['2:jobind_specify'], '', 'a blank free-text answer stays blank');
  assert.doesNotMatch(JSON.stringify(r), /Juan|Ana|Purok|Real St/);
  const panel = Object.fromEntries(r.panel.map(p => [p.Key, p]));
  assert.equal(panel['household:radio']['In BRVD form'], 'Yes');
  assert.equal(panel['household:own_radio']['In BRVD form'], 'No');
  assert.equal(panel['member:sickind'].Section, 'Health');
  assert.equal(r.capture['Assessment key'], 'Preprod|0123456789012|2026 Q4|2026-11-20');
  assert.equal(r.capture['Indicator levels'], 'A=2; C=N/A');
  assert.deepEqual(r.members.map(m => [m['Member #'], m.Age, m['Member status']]), [[1, 40, 'active'], [2, 12, 'active']]);
  assert.equal(P.toRows(cap(), { redact: 'none' }).redacted, 0);
});

function stored(caps) {
  const db = { captures: [], members: [], values: [], panel: {} };
  caps.forEach((c, i) => {
    const r = P.toRows(c, { fields: FIELDS }), id = 'CAP-' + (i + 1);
    db.captures.push(Object.assign({ 'Capture ID': id }, r.capture));
    r.members.forEach(m => db.members.push(Object.assign({ 'Capture ID': id }, m)));
    // Values come back from the sheet as text.
    r.values.forEach(x => db.values.push({ 'Capture ID': id, 'Member #': String(x['Member #']), Code: x.Code, Value: x.Value }));
    r.panel.forEach(p => { db.panel[p.Key] = p; });
  });
  db.panel = Object.values(db.panel);
  return db;
}
const second = () => cap({ hhid: '0999', answers: [
  { scope: 'household', memberIndex: 0, code: 'radio', value: '2', label: 'Radio', section: 'Assets' },
  { scope: 'household', memberIndex: 0, code: 'own_radio', value: 'Yes', label: 'Owns a radio?', section: 'Assets' },
  { scope: 'member', memberIndex: 1, code: 'sickind', value: '1', label: 'Sick?', section: 'Health' }] });
const third = () => cap({ hhid: '0777', env: 'Preprod load test', answers: [
  { scope: 'household', memberIndex: 0, code: 'radio', value: '0', label: 'Radio', section: 'Assets' }] });

test('catalog lists each field with how often it was shown, blanks, zeros, range and the values seen', () => {
  const db = stored([cap(), second(), third()]);
  const c = Object.fromEntries(P.catalog(db.values, db.panel, db.members).map(f => [f.key, f]));
  assert.equal(c['household:radio'].captures, 3); assert.equal(c['household:radio'].zero, 2);
  assert.equal(c['household:radio'].min, 0); assert.equal(c['household:radio'].max, 2);
  assert.deepEqual(c['household:radio'].top, [['0', 2], ['2', 1]]);
  assert.equal(c['household:own_radio'].form, 'No');
  assert.equal(c['member:sickind'].answers, 3); assert.equal(c['member:sickind'].scope, 'member');
  assert.equal(c['member:jobind_specify'].blank, 1);
  assert.equal(c['@age'].scope, 'member'); assert.equal(c['@age'].answers, 6);   // 2 members in each of 3 captures
  assert.equal(P.catalog(db.values, db.panel, db.members)[0].key.charAt(0), '@', 'roster pseudo-fields come first');
});

test('crosstab counts value pairs per household, per member, and household × member', () => {
  const db = stored([cap(), second(), third()]);
  const x = P.crosstab(db.values, db.members, db.captures, { a: 'household:radio', b: 'household:own_radio', groupA: 'zero' });
  assert.equal(x.unit, 'household'); assert.equal(x.pairs, 3);
  assert.equal(x.counts['0\u0001Yes'], 1); assert.equal(x.counts['> 0\u0001Yes'], 1); assert.equal(x.counts['0\u0001(not shown)'], 1);
  assert.equal(x.examples['0\u0001Yes'][0].hhid, '0123456789012');
  const only = P.crosstab(db.values, db.members, db.captures, { a: 'household:radio', b: 'household:own_radio', env: 'Preprod load test' });
  assert.equal(only.pairs, 1); assert.equal(only.counts['0\u0001(not shown)'], 1);
  const m = P.crosstab(db.values, db.members, db.captures, { a: '@age', b: 'member:sickind', groupA: 'range' });
  assert.equal(m.unit, 'member');
  assert.equal(m.counts['30–59\u00012'], 1); assert.equal(m.counts['10–14\u00011'], 1);
  assert.equal(m.examples['10–14\u00011'][0].member, 2); assert.equal(m.examples['10–14\u00011'][0].age, '12');
  const hm = P.crosstab(db.values, db.members, db.captures, { a: 'household:radio', b: 'member:sickind' });
  assert.equal(hm.unit, 'member');
  assert.equal(hm.counts['0\u00012'], 1); assert.equal(hm.counts['0\u00011'], 1); assert.equal(hm.counts['2\u00011'], 1);
});
