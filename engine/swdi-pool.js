/* SWDI Field pool — keeps the raw values the 4Ps Forward Assessment Review shows, so validation rules can be designed from real data.
   Shared by the web app (builds the rows it sends; preview mode), the Apps Script back end (catalog + comparison) and the tests.
   - toRows:   capture package → rows for the Captures, Capture Members, Capture Values and Panel Fields tabs (identity fields redacted).
   - catalog:  stored rows → one entry per panel field: label, section, how often shown, blank / zero counts, min–max, most common values. */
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

  var api = { DEFAULT_REDACT: DEFAULT_REDACT, FILLED: FILLED, BLANK: BLANK, PSEUDO: PSEUDO,
    assessmentKey: assessmentKey, redactor: redactor, toRows: toRows, catalog: catalog };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SWDIPool = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
