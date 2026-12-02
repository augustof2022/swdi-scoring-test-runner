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

const rule = (over = {}) => Object.assign({ id: 'VR-001', field: { scope: 'household', code: 'radio' }, when: { scope: 'household', code: 'own_radio', values: ['Yes'], match: ['Yes', '1'] },
  check: 'empty-or-zero', severity: 'review', message: 'Radio is 0 although owned.' }, over);

test('validateRule explains what is missing or inconsistent', () => {
  assert.deepEqual(P.validateRule(rule()), []);
  assert.match(P.validateRule(rule({ field: null })).join(' '), /field to flag/);
  assert.match(P.validateRule(rule({ when: { scope: 'household', code: 'own_radio', values: [], match: [] } })).join(' '), /Tick at least one value/);
  assert.match(P.validateRule(rule({ when: { scope: 'member', code: 'sickind', values: ['1'], match: ['1'] } })).join(' '), /household field cannot depend on a member field/);
  assert.match(P.validateRule(rule({ minAge: 15 })).join(' '), /age range needs a member field/);
  assert.match(P.validateRule(rule({ check: 'odd' })).join(' '), /blank, 0, or blank or 0/);
  assert.equal(P.describeRule(rule()), 'Flag radio (household) when it is blank or 0 and own_radio is Yes.');
  assert.ok(P.isZero('0') && P.isZero('0.00') && P.isZero('₱ 0') && P.isZero('1,000') === false && P.isZero('') === false);
});

test('testRule flags only where the field is shown, the condition matches (code or label) and the age fits', () => {
  const db = stored([cap(), second(), third()]);
  // cap(): radio 0, own_radio Yes → flagged; second(): radio 2 → not; third(): no own_radio shown → condition unknown, not flagged.
  const t = P.testRule(rule(), db.values, db.members, db.captures);
  assert.equal(t.checked, 3); assert.equal(t.conditionMet, 2); assert.equal(t.flagged.length, 1);
  assert.equal(t.flagged[0].hhid, '0123456789012'); assert.equal(t.flagged[0].a, 'Yes'); assert.equal(t.flagged[0].b, '0');
  // No condition: every household where radio is shown and 0.
  assert.equal(P.testRule(rule({ when: null }), db.values, db.members, db.captures).flagged.length, 2);
  // Member rule with a household condition and an age range: sickind = 1 for members aged 10–14 when the household's radio is 0.
  const m = P.testRule(rule({ field: { scope: 'member', code: 'sickind' }, when: { scope: 'household', code: 'radio', values: ['0'], match: ['0'] }, check: 'empty-or-zero', minAge: 10, maxAge: 14 }), db.values, db.members, db.captures);
  assert.equal(m.checked, 1); assert.equal(m.flagged.length, 0);
  const blank = P.testRule(rule({ field: { scope: 'member', code: 'jobind_specify' }, when: null, check: 'empty' }), db.values, db.members, db.captures);
  assert.equal(blank.flagged.length, 1); assert.equal(blank.flagged[0].member, 2); assert.equal(blank.flagged[0].age, 12);
  assert.throws(() => P.testRule(rule({ check: '' }), db.values, db.members, db.captures), /blank, 0/);
});

test('toAssistantRule writes the SWDI CMS Assistant v2.9 rule format', () => {
  assert.deepEqual(P.toAssistantRule(rule()), { id: 'VR-001', name: 'radio when own_radio is Yes', fieldCode: 'radio', scope: 'household', severity: 'review',
    message: 'Radio is 0 although owned.', type: 'conditional', expect: { op: 'nonzero' },
    when: { match: 'all', conditions: [{ fieldCode: 'own_radio', scope: 'household', op: 'in', values: ['Yes', '1'] }] }, source: 'SWDI Scoring Test Runner field pool' });
  assert.deepEqual(P.toAssistantRule(rule({ check: 'zero' })).expect, { op: 'nonzero', allowBlank: true });
  assert.deepEqual(P.toAssistantRule(rule({ when: { scope: 'household', code: 'own_radio', values: ['Yes'], match: ['Own house;', '1', 'Own house'] } })).when.conditions[0].values, ['Own house', '1']);
  assert.deepEqual(P.toAssistantRule(rule({ check: 'empty' })).expect, { op: 'not-blank' });
  const old = P.toAssistantRule(rule({ field: { scope: 'member', code: 'orgmem' }, when: null, check: 'empty', minAge: 15, maxAge: '' }));
  assert.equal(old.type, 'empty', 'an unconditional blank check uses the type older Assistant versions understand');
  assert.equal(old.name, 'orgmem not blank check');
  assert.equal(old.minAge, 15); assert.equal('maxAge' in old, false); assert.equal('when' in old, false);
  const file = JSON.parse(P.toRuleFile([rule()], '2026-12-02T00:00:00.000Z'));
  assert.equal(file.format, 'swdi-validation-rules'); assert.equal(file.version, 1); assert.equal(file.count, 1);
  assert.equal(file.rules[0].type, 'conditional');
});
