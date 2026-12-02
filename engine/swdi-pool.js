/* SWDI Field pool — keeps the raw values the 4Ps Forward Assessment Review shows, so validation rules can be designed from real data.
   Shared by the web app (builds the rows it sends; preview mode), the Apps Script back end (catalog + comparison) and the tests.
   - toRows:   capture package → rows for the Captures, Capture Members, Capture Values and Panel Fields tabs (identity fields redacted).
   - catalog:  stored rows → one entry per panel field: label, section, how often shown, blank / zero counts, min–max, most common values.
   - rules:    validate / describe a validation rule, test it on the stored captures, export it for the SWDI CMS Assistant. */
(function (root) {
  'use strict';

  // Identity and free-text answers are stored only as "(filled)" or blank: enough to write a rule about them, without keeping who it was.
  var DEFAULT_REDACT = '(^|_)(first|middle|last|maiden|given|sur|full|ext|suffix)?_?name(_|$)|birth|bday|dob|address|street|purok|sitio|contact|phone|mobile|cellphone|telephone|email|philsys|psn|signature|photo|image|latitude|longitude|gps|remarks|comment|specify|notes?$';
  var LABEL_REDACT = /\b(name|birth ?date|date of birth|address|contact|phone|mobile|e-?mail|philsys|specify|remarks)\b/i;
  var FILLED = '(filled)', BLANK = '(blank)';
  var PSEUDO = {
    '@age': { key: '@age', scope: 'member', code: '@age', label: 'Member age (age at interview, else the tab badge)', section: 'Roster (member tabs)' },
    '@status': { key: '@status', scope: 'member', code: '@status', label: 'Member status (tab badge / Demography)', section: 'Roster (member tabs)' }
  };

  function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }
  function isNum(v) { return str(v) !== '' && isFinite(Number(String(v).replace(/,/g, ''))); }
  function toNum(v) { return Number(String(v).replace(/,/g, '')); }
  function scopeOf(memberNo) { return Number(memberNo) > 0 ? 'member' : 'household'; }
  function keyOf(scope, code) { return (scope === 'member' ? 'member' : 'household') + ':' + code; }

  function assessmentKey(cap) {
    return [cap.env || '', String(cap.hhid || '').replace(/\D/g, '') || cap.hhid || '', cap.period || '', cap.interviewDate || ''].join('|');
  }

  function redactor(pattern) {
    if (pattern === 'none') return function () { return false; };
    var re; try { re = new RegExp(pattern || DEFAULT_REDACT, 'i'); } catch (e) { re = new RegExp(DEFAULT_REDACT, 'i'); }
    return function (code, label) { return re.test(code || '') || LABEL_REDACT.test(label || ''); };
  }

  /** cap: capture package from the extension; opts: {fields: FIELDS (BRVD form), redact: regex source | 'none' | ''}. */
  function toRows(cap, opts) {
    opts = opts || {};
    var form = {}; (opts.fields || []).forEach(function (f) { form[(f.s === 'm' ? 'member' : 'household') + ':' + f.v] = true; });
    var hide = redactor(opts.redact), sc = cap.score || {}, ind = sc.indicators || {}, redacted = 0, panel = {}, values = [];
    (cap.answers || []).forEach(function (a) {
      var scope = a.scope === 'member' ? 'member' : 'household', code = str(a.code), key = keyOf(scope, code);
      if (!code) return;
      var v = str(a.value);
      if (v !== '' && hide(code, a.label)) { v = FILLED; redacted++; }
      values.push({ 'Member #': scope === 'member' ? Number(a.memberIndex) || 0 : 0, Code: code, Value: v });
      if (!panel[key]) panel[key] = { Key: key, Scope: scope, Code: code, Label: str(a.label), Section: str(a.section), 'In BRVD form': form[key] ? 'Yes' : 'No' };
    });
    var members = (cap.members || []).map(function (m) {
      return { 'Member #': Number(m.memberIndex) || 0, Age: m.age === null || m.age === undefined ? '' : m.age, 'Age source': m.ageSource || '', 'Member status': m.status || '' };
    });
    var scan = cap.scan || {};
    var notRead = [(scan.unopenedSections || []).length ? (scan.unopenedSections || []).length + ' closed section(s)' : '',
      (scan.incompleteMembers || []).length ? 'members ' + scan.incompleteMembers.join(', ') : ''].filter(Boolean).join('; ');
    var capture = {
      'Assessment key': assessmentKey(cap), 'Household ID': str(cap.hhid), Environment: str(cap.env), Period: str(cap.period),
      'Interview date': str(cap.interviewDate), 'Assessment status': str(cap.status), 'C/ML': str(cap.cml), Origin: str(cap.origin),
      '4Ps Forward link': str(cap.url), 'Captured at': str(cap.capturedAt), Members: members.length, Answers: values.length, 'Redacted answers': redacted,
      'Not read': notRead, 'SWDI total': sc.total === null || sc.total === undefined ? '' : sc.total, LOWB: sc.lowb || '',
      Partial: sc.partial ? sc.partial.n + ' of ' + sc.partial.of : '', 'ES (re-scaled)': sc.es_rescaled === null || sc.es_rescaled === undefined ? '' : sc.es_rescaled,
      'SA (re-scaled)': sc.sa_rescaled === null || sc.sa_rescaled === undefined ? '' : sc.sa_rescaled,
      'Indicator levels': Object.keys(ind).sort().map(function (k) { return k + '=' + (ind[k] === null ? 'N/A' : ind[k]); }).join('; ')
    };
    return { capture: capture, members: members, values: values, panel: Object.keys(panel).map(function (k) { return panel[k]; }), redacted: redacted };
  }

  function sortValues(list) {
    return list.sort(function (a, b) {
      var sa = a.charAt(0) === '(' ? 1 : 0, sb = b.charAt(0) === '(' ? 1 : 0;
      if (sa !== sb) return sa - sb;
      var na = isNum(a), nb = isNum(b);
      if (na && nb) return toNum(a) - toNum(b);
      if (na !== nb) return na ? -1 : 1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  /** values: Capture Values rows; panel: Panel Fields rows; members: Capture Members rows. */
  function catalog(values, panel, members) {
    var info = {}, stats = {};
    (panel || []).forEach(function (p) { info[p.Key] = p; });
    function stat(key) {
      return stats[key] || (stats[key] = { caps: {}, answers: 0, blank: 0, zero: 0, numeric: 0, min: null, max: null, counts: {} });
    }
    function add(key, capId, v) {
      var s = stat(key); v = str(v);
      s.caps[capId] = 1; s.answers++;
      if (v === '') s.blank++;
      if (isNum(v)) { var n = toNum(v); s.numeric++; if (n === 0) s.zero++; s.min = s.min === null ? n : Math.min(s.min, n); s.max = s.max === null ? n : Math.max(s.max, n); }
      s.counts[v === '' ? BLANK : v] = (s.counts[v === '' ? BLANK : v] || 0) + 1;
    }
    (values || []).forEach(function (r) { add(keyOf(scopeOf(r['Member #']), str(r.Code)), r['Capture ID'], r.Value); });
    (members || []).forEach(function (m) { add('@age', m['Capture ID'], m.Age); add('@status', m['Capture ID'], m['Member status']); });
    return Object.keys(stats).map(function (key) {
      var s = stats[key], p = info[key] || PSEUDO[key] || {}, distinct = Object.keys(s.counts);
      var top = distinct.map(function (v) { return [v, s.counts[v]]; }).sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
      var scope = p.Scope || p.scope || (key.indexOf('member:') === 0 ? 'member' : 'household');
      return { key: key, scope: scope, code: p.Code || p.code || key.slice(key.indexOf(':') + 1), label: p.Label || p.label || '', section: p.Section || p.section || '',
        form: key.charAt(0) === '@' ? '' : p['In BRVD form'] || '', notes: p.Notes || '', captures: Object.keys(s.caps).length, answers: s.answers,
        blank: s.blank, zero: s.zero, numeric: s.numeric, min: s.min, max: s.max, distinct: distinct.length, top: top.slice(0, 12) };
    }).sort(function (a, b) {
      if ((a.key.charAt(0) === '@') !== (b.key.charAt(0) === '@')) return a.key.charAt(0) === '@' ? -1 : 1;
      if (a.scope !== b.scope) return a.scope === 'household' ? -1 : 1;
      return (a.section || '').localeCompare(b.section || '') || a.code.localeCompare(b.code);
    });
  }

  // ---------- validation rules (designed here, exported to the SWDI CMS Assistant reviewer extension) ----------
  // Rule: {id, enabled, field: {scope, code}, when: null | {scope, code, values: [as picked], match: [every token accepted: codes and labels]},
  //        check: 'empty' | 'zero' | 'empty-or-zero', minAge, maxAge, severity: 'review' | 'warning' | 'error', message}
  var CHECKS = { 'empty': 'is blank', 'zero': 'is 0', 'empty-or-zero': 'is blank or 0' };
  var SEVERITIES = ['review', 'warning', 'error'];
  var CODE_RE = /^[a-z][a-z0-9_]*$/i;

  function isZero(v) {
    var t = str(v).replace(/[₱,\s]/g, '').replace(/^P(?=[\d.])/i, '');
    return t !== '' && isFinite(Number(t)) && Number(t) === 0;
  }
  function failsCheck(check, v) {
    v = str(v);
    if (v === FILLED) return false;
    if (check === 'empty') return v === '';
    if (check === 'zero') return isZero(v);
    return v === '' || isZero(v);
  }
  function validateRule(r) {
    var e = [];
    if (!r || typeof r !== 'object') return ['The rule is empty.'];
    if (!r.field || !CODE_RE.test(r.field.code || '')) e.push('Choose the field to flag.');
    if (r.field && ['household', 'member'].indexOf(r.field.scope) < 0) e.push('The field to flag must be a household or member field.');
    if (!CHECKS[r.check]) e.push('Choose what makes the field wrong (blank, 0, or blank or 0).');
    if (SEVERITIES.indexOf(r.severity) < 0) e.push('Severity must be review, warning or error.');
    if (!str(r.message) || str(r.message).length > 1500) e.push('Write a message (1–1500 characters) for the reviewer.');
    if (r.when) {
      if (!CODE_RE.test(r.when.code || '') || ['household', 'member'].indexOf(r.when.scope) < 0) e.push('Choose the field the rule depends on.');
      else if (r.when.scope === 'member' && r.field && r.field.scope === 'household') e.push('A household field cannot depend on a member field (which member?).');
      if (!(r.when.match || []).length) e.push('Tick at least one value of ' + (r.when.code || 'the condition field') + '.');
      if (r.field && r.when.code === r.field.code && r.when.scope === r.field.scope) e.push('The condition field must differ from the field to flag.');
    }
    ['minAge', 'maxAge'].forEach(function (k) {
      if (r[k] === undefined || r[k] === null || r[k] === '') return;
      if (!(Number(r[k]) >= 0 && Number(r[k]) <= 125 && Number(r[k]) % 1 === 0)) e.push('Ages must be whole numbers from 0 to 125.');
      else if (!r.field || r.field.scope !== 'member') e.push('An age range needs a member field.');
    });
    if (r.minAge !== undefined && r.minAge !== '' && r.maxAge !== undefined && r.maxAge !== '' && Number(r.minAge) > Number(r.maxAge)) e.push('The minimum age is above the maximum age.');
    return e;
  }

  /** One sentence describing the rule. */
  function describeRule(r) {
    var who = r.field.scope === 'member' ? 'member' + (ageText(r) ? ' ' + ageText(r) : '') : 'household';
    var s = 'Flag ' + r.field.code + ' (' + who + ') when it ' + CHECKS[r.check];
    if (r.when) s += ' and ' + r.when.code + (r.when.scope !== r.field.scope ? ' (' + r.when.scope + ')' : '') + ' is ' + (r.when.values || r.when.match).join(', ');
    return s + '.';
  }
  function ageText(r) {
    var lo = r.minAge === '' || r.minAge === undefined || r.minAge === null ? null : Number(r.minAge), hi = r.maxAge === '' || r.maxAge === undefined || r.maxAge === null ? null : Number(r.maxAge);
    return lo !== null && hi !== null ? 'aged ' + lo + '–' + hi : lo !== null ? 'aged ' + lo + '+' : hi !== null ? 'aged up to ' + hi : '';
  }

  /** Runs a rule over the stored captures: which households / members it would flag. */
  function testRule(r, values, members, captures) {
    var errs = validateRule(r); if (errs.length) throw new Error(errs.join(' '));
    var capInfo = {}, caps = {};
    (captures || []).forEach(function (c) { capInfo[c['Capture ID']] = c; });
    function cap(id) { return caps[id] || (caps[id] = { hh: {}, m: {}, age: {} }); }
    (values || []).forEach(function (v) {
      var no = Number(v['Member #']) || 0, c = cap(v['Capture ID']);
      if (no > 0) (c.m[no] = c.m[no] || {})[str(v.Code)] = str(v.Value); else c.hh[str(v.Code)] = str(v.Value);
    });
    (members || []).forEach(function (m) { var a = str(m.Age); cap(m['Capture ID']).age[Number(m['Member #']) || 0] = a === '' ? null : Number(a); });
    var match = {}; ((r.when && r.when.match) || []).forEach(function (t) { match[str(t).toLowerCase()] = 1; });
    var lo = r.minAge === '' || r.minAge == null ? null : Number(r.minAge), hi = r.maxAge === '' || r.maxAge == null ? null : Number(r.maxAge);
    var out = { checked: 0, conditionMet: 0, flagged: [], captures: 0 };
    Object.keys(caps).forEach(function (id) {
      var c = caps[id], info = capInfo[id] || {}, units = [];
      out.captures++;
      if (r.field.scope === 'household') units.push({ no: 0, rec: c.hh });
      else Object.keys(c.m).map(Number).sort(function (a, b) { return a - b; }).forEach(function (no) { units.push({ no: no, rec: c.m[no] }); });
      units.forEach(function (u) {
        if (!Object.prototype.hasOwnProperty.call(u.rec, r.field.code)) return;   // the panel did not show the field
        if (lo !== null || hi !== null) {
          var age = c.age[u.no];
          if (age === null || age === undefined || isNaN(age) || (lo !== null && age < lo) || (hi !== null && age > hi)) return;   // never assume an age
        }
        out.checked++;
        var a = '';
        if (r.when) {
          var src = r.when.scope === 'household' ? c.hh : u.rec;
          if (!Object.prototype.hasOwnProperty.call(src, r.when.code)) return;
          a = src[r.when.code];
          if (!match[a.toLowerCase()]) return;
        }
        out.conditionMet++;
        var b = u.rec[r.field.code];
        if (!failsCheck(r.check, b)) return;
        out.flagged.push({ capture: id, hhid: info['Household ID'] || '', env: info.Environment || '', period: info.Period || '', member: u.no,
          age: u.no && c.age[u.no] !== null && c.age[u.no] !== undefined ? c.age[u.no] : '', a: a, b: b });
      });
    });
    return out;
  }

  /** Rule → the SWDI CMS Assistant (v2.9+) validation rule. An unconditional "is blank" rule uses the "empty" type, which every
   *  Assistant version understands; the others use "conditional": a finding when the condition holds and the answer is not as expected. */
  var EXPECT = { 'empty': { op: 'not-blank' }, 'zero': { op: 'nonzero', allowBlank: true }, 'empty-or-zero': { op: 'nonzero' } };
  function toAssistantRule(r) {
    var o = { id: r.id, name: ruleName(r), fieldCode: r.field.code, scope: r.field.scope, severity: r.severity, message: str(r.message) };
    if (!r.when && r.check === 'empty') o.type = 'empty';
    else {
      o.type = 'conditional';
      o.expect = JSON.parse(JSON.stringify(EXPECT[r.check]));
      if (r.when) o.when = { match: 'all', conditions: [{ fieldCode: r.when.code, scope: r.when.scope, op: 'in', values: uniq((r.when.match || []).map(function (v) { return str(v).replace(/[\s;,]+$/, ''); }).filter(Boolean)) }] };
    }
    if (r.field.scope === 'member') {
      if (r.minAge !== '' && r.minAge != null) o.minAge = Number(r.minAge);
      if (r.maxAge !== '' && r.maxAge != null) o.maxAge = Number(r.maxAge);
    }
    o.source = 'SWDI Scoring Test Runner field pool';
    return o;
  }
  function uniq(list) { return list.filter(function (v, i) { return list.indexOf(v) === i; }); }
  function ruleName(r) {
    var s = r.field.code + ' ' + CHECKS[r.check].replace(/^is /, 'not ') + ' check';
    if (r.when) s = r.field.code + ' when ' + r.when.code + ' is ' + (r.when.values || r.when.match || []).join(', ');
    return s.length > 120 ? s.slice(0, 117) + '...' : s;
  }
  /** The rules file the Assistant imports (Configuration → Import rules file) or ships as extension/builtin-rules.json. */
  function toRuleFile(rules, exportedAt) {
    var list = (rules || []).map(toAssistantRule);
    return JSON.stringify({ format: 'swdi-validation-rules', version: 1, title: 'SWDI validation rules from the Scoring Test Runner',
      exportedAt: exportedAt || new Date().toISOString(), count: list.length, rules: list }, null, 2) + '\n';
  }

  var api = { DEFAULT_REDACT: DEFAULT_REDACT, FILLED: FILLED, BLANK: BLANK, PSEUDO: PSEUDO, CHECKS: CHECKS, SEVERITIES: SEVERITIES,
    assessmentKey: assessmentKey, redactor: redactor, toRows: toRows, catalog: catalog,
    isZero: isZero, validateRule: validateRule, describeRule: describeRule, testRule: testRule, toAssistantRule: toAssistantRule, toRuleFile: toRuleFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SWDIPool = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
