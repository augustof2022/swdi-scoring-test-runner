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
  assert.match(P.validateRule(rule({ when: { scope: 'household', code: 'own_radio', values: [], match: [] } })).join(' '), /Tick or add at least one value of own_radio/);
  assert.match(P.validateRule(rule({ when: { scope: 'member', code: 'sickind', values: ['1'], match: ['1'] } })).join(' '), /household field cannot depend on a member field/);
  assert.match(P.validateRule(rule({ minAge: 15 })).join(' '), /age range needs a member field/);
  assert.match(P.validateRule(rule({ check: 'odd' })).join(' '), /Choose what makes radio wrong/);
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
  assert.throws(() => P.testRule(rule({ check: '' }), db.values, db.members, db.captures), /what makes radio wrong/);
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

// ---------- several fields to flag, value / range tests, nested AND / OR groups ----------
const hh = (hhid, vals) => cap({ hhid, members: [], answers: Object.entries(vals).map(([code, value]) => ({ scope: 'household', memberIndex: 0, code, value, label: code, section: 'S' })) });
const nested = (over = {}) => Object.assign({ id: 'VR-010', severity: 'warning', message: 'Check these answers.',
  targets: [{ scope: 'household', code: 'imprnt', op: 'empty-or-zero' }, { scope: 'household', code: 'radio', op: 'gt', value: 5, blank: true }],
  // OR( AND(f1 = 0, f2 = 0), OR(f4 > 4, f5 = "SEGREGATED") )
  when: { match: 'any', items: [
    { match: 'all', items: [{ scope: 'household', code: 'f1', op: 'zero' }, { scope: 'household', code: 'f2', op: 'in', values: ['0'], match: ['0'] }] },
    { match: 'any', items: [{ scope: 'household', code: 'f4', op: 'gt', value: 4 }, { scope: 'household', code: 'f5', op: 'in', values: ['SEGREGATED'], match: ['SEGREGATED'] }] }] } }, over);

test('nested groups, several fields to flag and range / comparison tests are graded like the Assistant', () => {
  const db = stored([
    hh('A', { f1: '0', f2: '0', f4: '1', f5: 'MIXED', imprnt: '', radio: '9' }),     // AND group holds: imprnt blank and radio 9 > 5 → both flagged
    hh('B', { f1: '0', f2: '3', f4: '7', f5: 'MIXED', imprnt: '1,200', radio: '' }), // f4 > 4 holds: radio blank is wrong (blank ticked), imprnt fine
    hh('C', { f1: '0', f2: '3', f4: '2', f5: 'segregated', imprnt: '0', radio: '2' }), // f5 matches (any case): imprnt 0 flagged
    hh('D', { f1: '1', f2: '0', f4: '2', f5: 'MIXED', imprnt: '0', radio: '9' }),     // no part holds
    hh('E', { f1: '0', imprnt: '0', radio: '9' })]);                                    // f2, f4, f5 not shown: never assumed
  assert.deepEqual(P.validateRule(nested()), []);
  const t = P.testRule(nested(), db.values, db.members, db.captures);
  assert.deepEqual(t.flagged.map(x => x.hhid + ':' + x.field), ['A:imprnt', 'A:radio', 'B:radio', 'C:imprnt']);
  assert.equal(t.checked, 10); assert.equal(t.conditionMet, 6);
  assert.equal(t.flagged[0].a, 'f1 = 0; f2 = 0; f4 = 1; f5 = MIXED');
  assert.equal(P.describeRule(nested()), 'Flag (household) imprnt when it is blank or 0; radio when it is > 5 or blank; only when (f1 is 0 and f2 is 0) or (f4 is > 4 or f5 is SEGREGATED).');
  // Without "blank is wrong", a blank answer passes a comparison.
  const noBlank = nested({ targets: [{ scope: 'household', code: 'radio', op: 'gt', value: 5 }] });
  assert.deepEqual(P.testRule(noBlank, db.values, db.members, db.captures).flagged.map(x => x.hhid), ['A']);
  // Ranges and value lists on the flagged field.
  const range = nested({ when: null, targets: [{ scope: 'household', code: 'imprnt', op: 'not-between', min: 100, max: 5000 }] });
  assert.deepEqual(P.testRule(range, db.values, db.members, db.captures).flagged.map(x => x.hhid), ['C', 'D', 'E']);
  const list = nested({ when: null, targets: [{ scope: 'household', code: 'f5', op: 'not-in', values: ['MIXED', 'SEGREGATED'], match: ['MIXED', 'SEGREGATED'] }] });
  assert.equal(P.testRule(list, db.values, db.members, db.captures).flagged.length, 0);
  assert.match(P.describeRule(range), /imprnt \(household\) when it is outside 100–5000\./);
});

test('nested groups are exported as flat Assistant rules (OR of AND terms), one per field to flag', () => {
  const out = P.toAssistantRules(nested());
  assert.deepEqual(out.map(o => o.id), ['VR-010-imprnt-1', 'VR-010-imprnt-2', 'VR-010-radio-1', 'VR-010-radio-2']);
  assert.deepEqual(out[0].when, { match: 'any', conditions: [
    { fieldCode: 'f4', scope: 'household', op: 'not-between', max: 4 }, { fieldCode: 'f5', scope: 'household', op: 'in', values: ['SEGREGATED'] }] });
  assert.deepEqual(out[1].when, { match: 'all', conditions: [
    { fieldCode: 'f1', scope: 'household', op: 'zero' }, { fieldCode: 'f2', scope: 'household', op: 'in', values: ['0'] }] });
  assert.deepEqual(out[0].expect, { op: 'nonzero' });
  assert.deepEqual(out[2].expect, { op: 'between', max: 5, allowBlank: false });
  assert.match(out[3].name, /\(part 2 of 2\)$/);
  // AND of ORs expands: (a or b) and c → (a and c), (b and c).
  const andOr = nested({ targets: [{ scope: 'household', code: 'imprnt', op: 'empty' }], when: { match: 'all', items: [
    { match: 'any', items: [{ scope: 'household', code: 'a', op: 'blank' }, { scope: 'household', code: 'b', op: 'blank' }] }, { scope: 'household', code: 'c', op: 'nonzero' }] } });
  assert.deepEqual(P.toAssistantRules(andOr).map(o => o.when.conditions.map(c => c.fieldCode).join('+')), ['a+c', 'b+c']);
  // A flat OR stays one rule; ranges keep their ends.
  const flat = nested({ targets: [{ scope: 'household', code: 'imprnt', op: 'between', min: 1, max: 9 }], when: { match: 'any', items: [
    { scope: 'household', code: 'a', op: 'le', value: 3 }, { scope: 'household', code: 'b', op: 'not-between', min: 0, max: 10 }] } });
  const one = P.toAssistantRules(flat);
  assert.equal(one.length, 1); assert.equal(one[0].id, 'VR-010');
  assert.deepEqual(one[0].expect, { op: 'not-between', min: 1, max: 9, allowBlank: true });
  assert.deepEqual(one[0].when.conditions[0], { fieldCode: 'a', scope: 'household', op: 'between', max: 3 });
  const file = JSON.parse(P.toRuleFile([nested(), rule()], '2026-12-17T00:00:00.000Z'));
  assert.equal(file.count, 5);
});

test('rules saved in the first format still read, save and export the same', () => {
  const n = P.normalizeRule(rule());
  assert.deepEqual(n.targets, [{ scope: 'household', code: 'radio', op: 'empty-or-zero' }]);
  assert.deepEqual(n.when, { match: 'all', items: [{ scope: 'household', code: 'own_radio', op: 'in', values: ['Yes'], match: ['Yes', '1'] }] });
  const kept = P.storedRule(Object.assign(rule(), { minAge: '' }));
  assert.equal('field' in kept, false); assert.equal(kept.minAge, undefined);
  assert.deepEqual(P.toAssistantRule(kept), P.toAssistantRule(rule()));
  assert.equal(P.describeRule(kept), P.describeRule(rule()));
});

test('validateRule checks every field, condition and group, and the Assistant limits', () => {
  const v = over => P.validateRule(nested(over)).join(' ');
  assert.match(v({ targets: [{ scope: 'household', code: 'imprnt', op: 'empty' }, { scope: 'member', code: 'sickind', op: 'empty' }] }), /all household fields or all member fields/);
  assert.match(v({ targets: [{ scope: 'household', code: 'imprnt', op: 'between' }] }), /imprnt: give a minimum, a maximum, or both/);
  assert.match(v({ targets: [{ scope: 'household', code: 'imprnt', op: 'between', min: 9, max: 1 }] }), /minimum is above the maximum/);
  assert.match(v({ targets: [{ scope: 'household', code: 'imprnt', op: 'gt', value: '' }] }), /imprnt: type the number/);
  assert.match(v({ targets: [{ scope: 'household', code: 'imprnt', op: 'empty' }, { scope: 'household', code: 'imprnt', op: 'zero' }] }), /listed twice/);
  assert.match(v({ when: { match: 'all', items: [] } }), /group is empty/);
  assert.match(v({ when: { match: 'all', items: [{ scope: 'household', code: 'radio', op: 'zero' }] } }), /must differ from the fields to flag \(radio\)/);
  assert.match(v({ when: { match: 'all', items: [{ scope: 'household', code: '', op: 'zero' }] } }), /field of every condition/);
  assert.match(v({ when: { match: 'all', items: [{ match: 'any', items: [{ match: 'all', items: [{ match: 'any', items: [{ scope: 'household', code: 'a', op: 'zero' }] }] }] }] } }), /nested at most 3/);
  // 11 ANDed pairs of ORs expand past the Assistant limits.
  const big = { match: 'all', items: Array.from({ length: 6 }, (_, i) => ({ match: 'any', items: [{ scope: 'household', code: 'a' + i, op: 'zero' }, { scope: 'household', code: 'b' + i, op: 'zero' }] })) };
  assert.match(v({ when: big }), /too many for the SWDI Assistant/);
});
