/* SWDI Field pool — keeps the raw values the 4Ps Forward Assessment Review shows, so validation rules can be designed from real data.
   Shared by the web app (builds the rows it sends; preview mode), the Apps Script back end (catalog + comparison) and the tests.
   - toRows:   capture package → rows for the Captures, Capture Members, Capture Values and Panel Fields tabs (identity fields redacted).
   - catalog:  stored rows → one entry per panel field: label, section, how often shown, blank / zero counts, min–max, most common values.
   - crosstab: stored rows → how the values of two fields occur together (household × household, member × member, household × member). */
(function (root) {
  'use strict';

  // Identity and free-text answers are stored only as "(filled)" or blank: enough to write a rule about them, without keeping who it was.
  var DEFAULT_REDACT = '(^|_)(first|middle|last|maiden|given|sur|full|ext|suffix)?_?name(_|$)|birth|bday|dob|address|street|purok|sitio|contact|phone|mobile|cellphone|telephone|email|philsys|psn|signature|photo|image|latitude|longitude|gps|remarks|comment|specify|notes?$';
  var LABEL_REDACT = /\b(name|birth ?date|date of birth|address|contact|phone|mobile|e-?mail|philsys|specify|remarks)\b/i;
  var FILLED = '(filled)', NOT_SHOWN = '(not shown)', BLANK = '(blank)';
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

  var AGE_BANDS = [[0, 4, '0–4'], [5, 9, '5–9'], [10, 14, '10–14'], [15, 17, '15–17'], [18, 29, '18–29'], [30, 59, '30–59'], [60, 200, '60+']];
  function grouper(mode, key) {
    if (mode === 'zero') return function (v) {
      if (v === NOT_SHOWN || v === BLANK || v === FILLED) return v;
      if (!isNum(v)) return v;
      var n = toNum(v); return n === 0 ? '0' : n > 0 ? '> 0' : '< 0';
    };
    if (mode === 'range') return function (v) {
      if (!isNum(v)) return v;
      var n = toNum(v);
      if (key === '@age' || /(^|:)age$/.test(key)) { for (var i = 0; i < AGE_BANDS.length; i++) if (n >= AGE_BANDS[i][0] && n <= AGE_BANDS[i][1]) return AGE_BANDS[i][2]; return v; }
      if (n < 0) return '< 0'; if (n === 0) return '0'; if (n < 10) return '1–9'; if (n < 100) return '10–99'; if (n < 1000) return '100–999';
      if (n < 10000) return '1,000–9,999'; if (n < 100000) return '10,000–99,999'; return '100,000+';
    };
    return function (v) { return v; };
  }

  /** How two fields' values occur together. opts: {a, b: catalog keys; groupA, groupB: 'exact' | 'zero' | 'range'; env: only this environment}. */
  function crosstab(values, members, captures, opts) {
    var A = opts.a, B = opts.b, env = opts.env || '', capInfo = {};
    (captures || []).forEach(function (c) { capInfo[c['Capture ID']] = c; });
    var keep = function (id) { return !env || (capInfo[id] && capInfo[id].Environment === env); };
    var caps = {};
    function cap(id) { return caps[id] || (caps[id] = { hh: {}, m: {} }); }
    function mem(id, no) { var c = cap(id); return c.m[no] || (c.m[no] = {}); }
    (values || []).forEach(function (r) {
      var id = r['Capture ID']; if (!keep(id)) return;
      var no = Number(r['Member #']) || 0, v = str(r.Value) === '' ? BLANK : str(r.Value);
      if (no > 0) mem(id, no)['member:' + str(r.Code)] = v; else cap(id).hh['household:' + str(r.Code)] = v;
    });
    (members || []).forEach(function (m) {
      var id = m['Capture ID']; if (!keep(id)) return;
      var rec = mem(id, Number(m['Member #']) || 0);
      rec['@age'] = str(m.Age) === '' ? BLANK : str(m.Age);
      rec['@status'] = str(m['Member status']) === '' ? BLANK : str(m['Member status']);
    });
    var scopeA = A.charAt(0) === '@' || A.indexOf('member:') === 0 ? 'member' : 'household';
    var scopeB = B.charAt(0) === '@' || B.indexOf('member:') === 0 ? 'member' : 'household';
    var gA = grouper(opts.groupA, A), gB = grouper(opts.groupB, B), counts = {}, examples = {}, rows = {}, cols = {}, pairs = 0;
    function put(id, no, va, vb) {
      if (va === undefined && vb === undefined) return;
      var ra = gA(va === undefined ? NOT_SHOWN : va), cb = gB(vb === undefined ? NOT_SHOWN : vb), k = ra + '\u0001' + cb;
      rows[ra] = 1; cols[cb] = 1; pairs++;
      counts[k] = (counts[k] || 0) + 1;
      var ex = examples[k] || (examples[k] = []);
      if (ex.length < 8) {
        var c = capInfo[id] || {}, m = no ? caps[id].m[no] : null;
        ex.push({ capture: id, hhid: c['Household ID'] || '', env: c.Environment || '', period: c.Period || '', member: no || 0,
          age: m && m['@age'] !== undefined && m['@age'] !== BLANK ? m['@age'] : '', a: va === undefined ? NOT_SHOWN : va, b: vb === undefined ? NOT_SHOWN : vb });
      }
    }
    Object.keys(caps).forEach(function (id) {
      var c = caps[id], nos = Object.keys(c.m).map(Number).filter(function (n) { return n > 0; }).sort(function (x, y) { return x - y; });
      if (scopeA === 'household' && scopeB === 'household') { put(id, 0, c.hh[A], c.hh[B]); return; }
      nos.forEach(function (no) {
        var m = c.m[no];
        put(id, no, scopeA === 'household' ? c.hh[A] : m[A], scopeB === 'household' ? c.hh[B] : m[B]);
      });
    });
    var rowList = sortValues(Object.keys(rows)), colList = sortValues(Object.keys(cols));
    var unit = scopeA === 'household' && scopeB === 'household' ? 'household' : 'member';
    return { a: A, b: B, unit: unit, pairs: pairs, rows: rowList, cols: colList, counts: counts, examples: examples,
      captures: Object.keys(caps).length };
  }

  var api = { DEFAULT_REDACT: DEFAULT_REDACT, FILLED: FILLED, NOT_SHOWN: NOT_SHOWN, BLANK: BLANK, PSEUDO: PSEUDO,
    assessmentKey: assessmentKey, redactor: redactor, toRows: toRows, catalog: catalog, crosstab: crosstab };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SWDIPool = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
