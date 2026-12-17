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
  // Rule: {id, enabled, severity, message, minAge, maxAge,
  //   targets: [{scope, code, op, values?, match?, min?, max?, value?, blank?}],  the fields to flag, each checked on its own;
  //   when: null | group}   group = {match: 'all' (AND) | 'any' (OR), items: [condition | group]}, nested up to LIMITS.depth;
  //   condition = {scope, code, op, values?, match?, min?, max?, value?, flag?}.
  // flag (a condition on a field of the flagged fields' scope): "return it for correction too". When the rule flags a field, this
  // condition field is opened for correction as well, in the same review, so the encoder can fix whichever answer is wrong
  // (e.g. orgact1 = Yes pressed by mistake when the follow-ups are blank). Unticked conditions only choose who the rule applies to.
  // values are the values as picked; match is every token they accept (codes and labels). blank (targets with a value, range or
  // comparison test): a blank answer is wrong too. Rules saved before targets and groups ({field, check, when: {scope, code, values,
  // match}}) are read through normalizeRule.
  var TARGET_OPS = { 'empty': 'is blank', 'answered': 'is answered (not blank)', 'zero': 'is 0', 'nonzero': 'is not 0', 'empty-or-zero': 'is blank or 0',
    'in': 'is one of', 'not-in': 'is not one of', 'between': 'is between', 'not-between': 'is outside', 'gt': 'is more than', 'ge': 'is at least',
    'lt': 'is less than', 'le': 'is at most' };
  var COND_OPS = { 'in': 'is one of', 'not-in': 'is not one of', 'blank': 'is blank', 'not-blank': 'is answered', 'zero': 'is 0', 'nonzero': 'is not 0',
    'between': 'is between', 'not-between': 'is outside', 'gt': 'is more than', 'ge': 'is at least', 'lt': 'is less than', 'le': 'is at most' };
  var VALUE_OPS = { 'in': 1, 'not-in': 1 }, RANGE_OPS = { 'between': 1, 'not-between': 1 }, BOUND_OPS = { gt: 1, ge: 1, lt: 1, le: 1 };
  var SYMBOL = { gt: '>', ge: '≥', lt: '<', le: '≤' };
  var SEVERITIES = ['review', 'warning', 'error'];
  var CODE_RE = /^[a-z][a-z0-9_]*$/i;
  // The Assistant takes up to 10 conditions per rule and 60 values per test; nested groups are exported as several flat rules.
  var LIMITS = { targets: 10, items: 10, depth: 3, values: 60, conditions: 10, parts: 20 };

  function has(v) { return v !== undefined && v !== null && str(v) !== ''; }
  function uniq(list) { return list.filter(function (v, i) { return list.indexOf(v) === i; }); }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  // ----- answer matching, as the SWDI CMS Assistant (core.js v2.9) does it, so a test here gives what reviewers will see -----
  function numOf(v) {
    var t = str(v).replace(/[₱,\s]/g, '').replace(/^P(?=[\d.])/i, '');
    return /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
  }
  function isZero(v) { return numOf(v) === 0; }
  function low(v) { return str(v).replace(/\s+/g, ' ').toLowerCase(); }
  // Forms a shown answer can take: "1", "Yes", "1 - Yes", "Yes (1)".
  function forms(v) {
    var t = low(v), out = [t], m = t.match(/^([a-z0-9]+)\s*[-–:.]\s+(.+)$/);
    if (m) out.push(m[1], m[2]);
    m = t.match(/^(.+?)\s*\(([a-z0-9]+)\)$/);
    if (m) out.push(m[1], m[2]);
    return out;
  }
  function tokenHit(v, token) {
    var t = low(token), n = numOf(token);
    return forms(v).some(function (f) { return f === t || (n !== null && numOf(f) === n); });
  }
  var SHORT = /^[A-Za-z0-9]{1,3}$/;
  // A comma separates a multi-answer only when it reads as a list ("1, 3"), never inside a label or an amount ("24,000").
  function commaIsList(p) {
    if (p.length < 2 || p.some(function (x) { return !x; })) return false;
    if (p.every(function (x) { return /^\d+$/.test(x); }) && p.slice(1).every(function (x) { return x.length === 3; })) return false;
    return p.every(function (x) { return SHORT.test(x); }) || p.slice(1).every(function (x) { return /^[A-Z0-9]/.test(x); });
  }
  function parts(v) {
    var t = str(v), p = t.split(/\s*[;|]\s*/).filter(Boolean);
    if (p.length === 1) { var c = t.split(/\s*,\s*/); if (commaIsList(c)) p = c; }
    return p.length > 1 ? p : [];
  }
  function anyHit(v, tk) { var hit = function (x) { return tk.some(function (t) { return tokenHit(x, t); }); }; return hit(v) || parts(v).some(hit); }
  function allHit(v, tk) { var hit = function (x) { return tk.some(function (t) { return tokenHit(x, t); }); }, p = parts(v); return hit(v) || (p.length > 0 && p.every(hit)); }
  function inRange(v, s) {
    var n = numOf(v); if (n === null) return false;
    return (s.min === undefined || n >= s.min) && (s.max === undefined || n <= s.max);
  }
  // Does a condition hold? A blank answer only satisfies "is blank".
  function holds(s, v) {
    v = str(v);
    if (s.op === 'blank') return v === '';
    if (v === '') return false;
    switch (s.op) {
      case 'not-blank': return true;
      case 'zero': return isZero(v);
      case 'nonzero': return !isZero(v);
      case 'in': return anyHit(v, s.values);
      case 'not-in': return !anyHit(v, s.values);
      case 'between': return inRange(v, s);
      case 'not-between': return !inRange(v, s);
    }
    return false;
  }
  // Does an answer meet the Assistant expectation? A blank passes value tests only with allowBlank.
  function met(s, v) {
    v = str(v);
    if (s.op === 'blank') return v === '';
    if (s.op === 'not-blank') return v !== '';
    if (v === '') return Boolean(s.allowBlank);
    switch (s.op) {
      case 'zero': return isZero(v);
      case 'nonzero': return !isZero(v);
      case 'in': return allHit(v, s.values);
      case 'not-in': return !anyHit(v, s.values);
      case 'between': return inRange(v, s);
      case 'not-between': return !inRange(v, s);
    }
    return false;
  }

  // ----- rule → Assistant specs -----
  function tokens(n) {
    var list = (n.match && n.match.length ? n.match : n.values) || [];
    return uniq(list.map(function (v) { return str(v).replace(/[\s;,]+$/, ''); }).filter(Boolean));
  }
  function rangeSpec(op, n) { var s = { op: op }; if (has(n.min)) s.min = Number(n.min); if (has(n.max)) s.max = Number(n.max); return s; }
  // The Assistant ranges are inclusive: "more than 4" is "not between (up to) 4", "at least 4" is "between 4 (and up)".
  function boundSpec(op, x) {
    return op === 'gt' ? { op: 'not-between', max: x } : op === 'ge' ? { op: 'between', min: x } : op === 'lt' ? { op: 'not-between', min: x } : { op: 'between', max: x };
  }
  function condSpec(c) {
    if (VALUE_OPS[c.op]) return { op: c.op, values: tokens(c) };
    if (RANGE_OPS[c.op]) return rangeSpec(c.op, c);
    if (BOUND_OPS[c.op]) return boundSpec(c.op, Number(c.value));
    return { op: c.op };
  }
  var INVERT = { 'in': 'not-in', 'not-in': 'in', 'between': 'not-between', 'not-between': 'between' };
  // "Wrong when" → what the Assistant expects of a correct answer.
  function expectSpec(t) {
    if (t.op === 'empty') return { op: 'not-blank' };
    if (t.op === 'answered') return { op: 'blank' };
    if (t.op === 'zero') return { op: 'nonzero', allowBlank: true };
    if (t.op === 'nonzero') return { op: 'zero', allowBlank: true };
    if (t.op === 'empty-or-zero') return { op: 'nonzero' };
    var w = VALUE_OPS[t.op] || RANGE_OPS[t.op] ? condSpec(t) : boundSpec(t.op, Number(t.value)), s = { op: INVERT[w.op] };
    if (w.values) s.values = w.values;
    if (w.min !== undefined) s.min = w.min;
    if (w.max !== undefined) s.max = w.max;
    s.allowBlank = !t.blank;
    return s;
  }

  // ----- rule shape -----
  /** Reads a rule saved in the first format ({field, check, when: {scope, code, values, match}}) as {targets, when: group}. */
  function normalizeRule(r) {
    if (!r || typeof r !== 'object') return r;
    var o = {}; Object.keys(r).forEach(function (k) { o[k] = r[k]; });
    if (!o.targets && o.field !== undefined) o.targets = o.field ? [{ scope: o.field.scope, code: o.field.code, op: o.check }] : [];
    if (o.when && !o.when.items) {
      o.when = o.when.code || o.when.values ? { match: 'all', items: [{ scope: o.when.scope, code: o.when.code, op: 'in', values: o.when.values || o.when.match || [], match: o.when.match || [] }] } : null;
    }
    delete o.field; delete o.check;
    return o;
  }
  function cleanNode(n, target) {
    var o = { scope: n.scope, code: n.code, op: n.op };
    if (VALUE_OPS[n.op]) { o.values = (n.values || []).map(str); o.match = tokens(n); }
    if (RANGE_OPS[n.op]) { if (has(n.min)) o.min = Number(n.min); if (has(n.max)) o.max = Number(n.max); }
    if (BOUND_OPS[n.op]) o.value = Number(n.value);
    if (target && n.blank && (VALUE_OPS[n.op] || RANGE_OPS[n.op] || BOUND_OPS[n.op])) o.blank = true;
    if (!target && n.flag) o.flag = true;
    return o;
  }
  function cleanGroup(g) { return { match: g.match === 'any' ? 'any' : 'all', items: (g.items || []).map(function (x) { return x && x.items ? cleanGroup(x) : cleanNode(x || {}); }) }; }
  /** What is kept in the Validation Rules tab (Rule JSON): the rule in the current format, without empty parts. */
  function storedRule(r) {
    r = normalizeRule(r);
    return { id: r.id, targets: (r.targets || []).map(function (t) { return cleanNode(t, true); }), when: r.when ? cleanGroup(r.when) : null,
      minAge: has(r.minAge) ? Number(r.minAge) : undefined, maxAge: has(r.maxAge) ? Number(r.maxAge) : undefined, severity: r.severity, message: r.message };
  }
  function condFields(g, out) {
    out = out || [];
    if (g) g.items.forEach(function (x) {
      if (x.items) condFields(x, out);
      else if (!out.some(function (o) { return o.scope === x.scope && o.code === x.code; })) out.push({ scope: x.scope, code: x.code });
    });
    return out;
  }

  // ----- nested groups → flat Assistant rules -----
  // The Assistant joins the conditions of one rule with AND or OR, not both. A rule with nested groups is written as OR of AND terms
  // (each term one Assistant rule, single conditions gathered in OR rules); a field is flagged when any of them finds it.
  function terms(n, cap) {
    if (!n.items) return [[n]];
    var lists = n.items.map(function (x) { return terms(x, cap); });
    if (lists.some(function (l) { return l === null; })) return null;
    if (n.match === 'any') { var flat = [].concat.apply([], lists); return flat.length > cap ? null : flat; }
    var acc = [[]];
    for (var i = 0; i < lists.length; i++) {
      var next = [];
      acc.forEach(function (a) { lists[i].forEach(function (t) { next.push(a.concat(t)); }); });
      if (next.length > cap) return null;
      acc = next;
    }
    return acc;
  }
  function condKey(c) { return c.scope + ':' + c.code + ':' + JSON.stringify(condSpec(c)); }
  /** [null] without conditions; else [{match, conditions}] (one Assistant rule each); null when it would exceed the Assistant limits. */
  function exportParts(when) {
    if (!when) return [null];
    var list = terms(when, 200); if (!list) return null;
    var seen = {}, singles = [], out = [];
    list.forEach(function (t) {
      var keys = {}, term = t.filter(function (c) { var k = condKey(c); if (keys[k]) return false; keys[k] = 1; return true; });
      var id = term.map(condKey).sort().join('|'); if (seen[id]) return; seen[id] = 1;
      if (term.length === 1) singles.push(term[0]); else out.push({ match: 'all', conditions: term });
    });
    var anyParts = [];
    for (var i = 0; i < singles.length; i += LIMITS.conditions) {
      var chunk = singles.slice(i, i + LIMITS.conditions);
      anyParts.push({ match: chunk.length > 1 ? 'any' : 'all', conditions: chunk });
    }
    out = anyParts.concat(out);
    if (out.length > LIMITS.parts || out.some(function (p) { return p.conditions.length > LIMITS.conditions; })) return null;
    return out;
  }

  // ----- condition fields returned for correction too ("flag" ticked) -----
  // The Assistant returns only the fieldCode of each rule, so a ticked condition field gets Assistant rules of its own that fire
  // in the same review as the flagged fields: when the conditions of a part that tests it hold and a flagged field is wrong.
  // Its expectation is the opposite of its own test, which holds there, so it is always found then (the encoder may keep it).
  var NEGATE = { 'in': 'not-in', 'not-in': 'in', 'between': 'not-between', 'not-between': 'between', 'blank': 'not-blank', 'not-blank': 'blank', 'zero': 'nonzero', 'nonzero': 'zero' };
  function negateSpec(c) {
    var w = condSpec(c), s = { op: NEGATE[w.op] };
    if (w.values) s.values = w.values;
    if (w.min !== undefined) s.min = w.min;
    if (w.max !== undefined) s.max = w.max;
    return s;
  }
  /** "Field t is wrong" as conditions on t, any of which is enough. */
  function wrongConds(t) {
    var at = function (op) { return { scope: t.scope, code: t.code, op: op }; };
    if (t.op === 'empty') return [at('blank')];
    if (t.op === 'answered') return [at('not-blank')];
    if (t.op === 'zero' || t.op === 'nonzero') return [at(t.op)];
    if (t.op === 'empty-or-zero') return [at('blank'), at('zero')];
    var c = cleanNode(t, false);
    return t.blank ? [c, at('blank')] : [c];
  }
  function sameField(a, b) { return a.scope === b.scope && a.code === b.code; }
  /** The condition fields returned too: [{scope, code, parts: [{match, conditions, expect}]}]; null when too many to export. */
  function alsoParts(r0) {
    var r = normalizeRule(r0), T = r.targets || [], scope = T[0] && T[0].scope, out = [];
    if (!r.when || !T.length) return out;
    var list = terms(r.when, 200); if (!list) return null;
    var alts = [].concat.apply([], T.map(wrongConds)), bad = false;
    list.forEach(function (t) {
      var keys = {}, term = t.filter(function (c) { var k = condKey(c); if (keys[k]) return false; keys[k] = 1; return true; });
      var done = {};
      term.forEach(function (g) {
        if (!g.flag || g.scope !== scope || done[g.code]) return;
        done[g.code] = 1;   // once per term, by its first ticked test
        var f = out.filter(function (x) { return sameField(x, g); })[0];
        if (!f) { f = { scope: g.scope, code: g.code, parts: [], seen: {} }; out.push(f); }
        var others = term.filter(function (c) { return c !== g; }), expect = negateSpec(g), add = function (match, conds) {
          var id = match + '|' + JSON.stringify(expect) + '|' + conds.map(condKey).sort().join('|'); if (f.seen[id]) return; f.seen[id] = 1;
          if (conds.length > LIMITS.conditions) bad = true;
          f.parts.push({ match: conds.length > 1 ? match : 'all', conditions: conds, expect: expect });
        };
        // Only the tested field itself: one OR rule over "a flagged field is wrong" (its own test is the expectation).
        if (!others.length) for (var i = 0; i < alts.length; i += LIMITS.conditions) add('any', alts.slice(i, i + LIMITS.conditions));
        else alts.forEach(function (a) { add('all', others.concat([a])); });
      });
    });
    out.forEach(function (f) { if (f.parts.length > LIMITS.parts) bad = true; delete f.seen; });
    return bad ? null : out;
  }

  // ----- validation -----
  function argErrors(n, e) {
    var name = n.code;
    if (VALUE_OPS[n.op]) {
      var tk = tokens(n);
      if (!tk.length) e.push('Tick or add at least one value of ' + name + '.');
      else if (tk.length > LIMITS.values) e.push(name + ': at most ' + LIMITS.values + ' values (codes and labels are counted).');
      else if (tk.some(function (v) { return v.length > 200; })) e.push(name + ': a value is longer than 200 characters.');
    } else if (RANGE_OPS[n.op]) {
      var lo = has(n.min) ? Number(n.min) : null, hi = has(n.max) ? Number(n.max) : null;
      if ((lo !== null && !isFinite(lo)) || (hi !== null && !isFinite(hi))) e.push(name + ': the range must be numbers.');
      else if (lo === null && hi === null) e.push(name + ': give a minimum, a maximum, or both.');
      else if (lo !== null && hi !== null && lo > hi) e.push(name + ': the minimum is above the maximum.');
    } else if (BOUND_OPS[n.op] && (!has(n.value) || !isFinite(Number(n.value)))) e.push(name + ': type the number to compare with.');
  }
  function validateRule(r0) {
    if (!r0 || typeof r0 !== 'object') return ['The rule is empty.'];
    var e = [], r = normalizeRule(r0), T = r.targets || [], scope = null, flagged = {};
    if (!T.length) e.push('Choose the field to flag.');
    if (T.length > LIMITS.targets) e.push('A rule can flag at most ' + LIMITS.targets + ' fields.');
    T.forEach(function (t) {
      if (!t || !CODE_RE.test(t.code || '')) { e.push('Choose the field to flag' + (T.length > 1 ? ' in every row' : '') + '.'); return; }
      if (['household', 'member'].indexOf(t.scope) < 0) { e.push('The field to flag must be a household or member field.'); return; }
      if (scope && t.scope !== scope) e.push('The fields to flag must be all household fields or all member fields (make a separate rule for the others).');
      scope = scope || t.scope;
      if (flagged[t.scope + ':' + t.code]) e.push(t.code + ' is listed twice in the fields to flag.');
      flagged[t.scope + ':' + t.code] = 1;
      if (!TARGET_OPS[t.op]) e.push('Choose what makes ' + t.code + ' wrong.');
      else argErrors(t, e);
    });
    if (SEVERITIES.indexOf(r.severity) < 0) e.push('Severity must be review, warning or error.');
    if (!str(r.message) || str(r.message).length > 1500) e.push('Write a message (1–1500 characters) for the reviewer.');
    if (r.when) {
      var walk = function (g, depth) {
        if (!g || typeof g !== 'object' || !Array.isArray(g.items)) { e.push('A condition group is not valid.'); return; }
        if (['all', 'any'].indexOf(g.match) < 0) e.push('Choose AND or OR for every group.');
        if (!g.items.length) e.push('A condition group is empty: add a condition or remove the group.');
        if (g.items.length > LIMITS.items) e.push('A group can hold at most ' + LIMITS.items + ' conditions and groups.');
        if (depth > LIMITS.depth) e.push('Groups can be nested at most ' + LIMITS.depth + ' levels deep.');
        g.items.forEach(function (c) {
          if (c && c.items) { walk(c, depth + 1); return; }
          if (!c || !CODE_RE.test(c.code || '') || ['household', 'member'].indexOf(c.scope) < 0) { e.push('Choose the field of every condition.'); return; }
          if (c.scope === 'member' && scope === 'household') e.push('A household field cannot depend on a member field (which member?).');
          if (flagged[c.scope + ':' + c.code]) e.push('A condition field must differ from the fields to flag (' + c.code + ').');
          if (c.flag && scope && c.scope !== scope) e.push(c.code + ' is a ' + c.scope + ' field: only ' + scope + ' condition fields can be returned for correction with ' + scope + ' fields.');
          if (!COND_OPS[c.op]) e.push('Choose how ' + c.code + ' is tested.');
          else argErrors(c, e);
        });
      };
      walk(r.when, 1);
      if (!e.length && !exportParts(r.when)) e.push('These conditions are too many for the SWDI Assistant once the groups are expanded (at most ' + LIMITS.parts + ' parts of ' + LIMITS.conditions + ' conditions). Simplify the groups or split the rule.');
      else if (!e.length && !alsoParts(r)) e.push('Returning the ticked condition fields too needs more rules than the SWDI Assistant takes. Untick some, flag fewer fields, or simplify the groups.');
    }
    ['minAge', 'maxAge'].forEach(function (k) {
      if (!has(r[k])) return;
      if (!(Number(r[k]) >= 0 && Number(r[k]) <= 125 && Number(r[k]) % 1 === 0)) e.push('Ages must be whole numbers from 0 to 125.');
      else if (scope !== 'member') e.push('An age range needs a member field.');
    });
    if (has(r.minAge) && has(r.maxAge) && Number(r.minAge) > Number(r.maxAge)) e.push('The minimum age is above the maximum age.');
    return uniq(e);
  }

  // ----- plain-language text -----
  // opts: {meaning(node, value) → label of a code, label(node) → how to name a field}
  function valueText(n, opts) {
    var vals = (n.values && n.values.length ? n.values : n.match) || [];
    return vals.map(function (v) { var m = opts && opts.meaning ? opts.meaning(n, v) : ''; return m && m !== v ? v + ' (' + str(m).replace(/[;.]+$/, '') + ')' : v; });
  }
  function opText(n, target, opts) {
    if (VALUE_OPS[n.op]) {
      var v = valueText(n, opts), many = v.length > 1;
      return (n.op === 'in' ? (many ? 'is one of ' : 'is ') : (many ? 'is none of ' : 'is not ')) + v.join(', ');
    }
    if (RANGE_OPS[n.op]) {
      var lo = has(n.min) ? n.min : null, hi = has(n.max) ? n.max : null;
      if (n.op === 'between') return lo !== null && hi !== null ? 'is between ' + lo + ' and ' + hi : lo !== null ? 'is at least ' + lo : 'is at most ' + hi;
      return lo !== null && hi !== null ? 'is outside ' + lo + '–' + hi : lo !== null ? 'is below ' + lo : 'is above ' + hi;
    }
    if (BOUND_OPS[n.op]) return 'is ' + SYMBOL[n.op] + ' ' + n.value;
    return (target ? TARGET_OPS : COND_OPS)[n.op] || n.op;
  }
  function describeNode(n, target, opts) { return opText(n, target, opts) + (target && n.blank && TARGET_OPS[n.op] && (VALUE_OPS[n.op] || RANGE_OPS[n.op] || BOUND_OPS[n.op]) ? ' or blank' : ''); }
  function nameOf(n, opts) { return opts && opts.label ? opts.label(n) : n.code; }
  /** "a is 0 and (b > 4 or c is SEGREGATED)"; scope: the flagged fields' scope (a condition on the other scope says so). */
  function describeGroup(g, scope, opts) {
    var join = g.match === 'any' ? ' or ' : ' and ';
    return g.items.map(function (x) {
      if (x.items) return x.items.length > 1 ? '(' + describeGroup(x, scope, opts) + ')' : describeGroup(x, scope, opts);
      return nameOf(x, opts) + (scope && x.scope !== scope ? ' (' + x.scope + ')' : '') + ' ' + describeNode(x, false, opts);
    }).join(join);
  }
  /** One sentence describing the rule. */
  function describeRule(r0, opts) {
    var r = normalizeRule(r0), T = r.targets || [], scope = T[0] ? T[0].scope : '', who = scope === 'member' ? 'member' + (ageText(r) ? ' ' + ageText(r) : '') : 'household';
    var cond = r.when ? describeGroup(r.when, scope, opts) : '', also = returnedToo(r).map(function (c) { return nameOf(c, opts); });
    var tail = also.length ? ' Also return ' + also.join(', ') + ' for correction with ' + (T.length > 1 ? 'them' : 'it') + '.' : '';
    if (T.length === 1) {
      return 'Flag ' + nameOf(T[0], opts) + ' (' + who + ') when it ' + describeNode(T[0], true, opts) +
        (cond ? ' and ' + (r.when.match === 'any' && r.when.items.length > 1 ? '(' + cond + ')' : cond) : '') + '.' + tail;
    }
    return 'Flag (' + who + ') ' + T.map(function (t) { return nameOf(t, opts) + ' when it ' + describeNode(t, true, opts); }).join('; ') + (cond ? '; only when ' + cond : '') + '.' + tail;
  }
  /** The condition fields ticked "return for correction too" (of the flagged fields' scope), each once. */
  function returnedToo(r0) {
    var r = normalizeRule(r0), scope = r.targets && r.targets[0] ? r.targets[0].scope : '', out = [];
    var walk = function (g) { g.items.forEach(function (x) { if (x.items) walk(x); else if (x.flag && x.scope === scope && !out.some(function (o) { return sameField(o, x); })) out.push({ scope: x.scope, code: x.code }); }); };
    if (r.when) walk(r.when);
    return out;
  }
  function ageText(r) {
    var lo = has(r.minAge) ? Number(r.minAge) : null, hi = has(r.maxAge) ? Number(r.maxAge) : null;
    return lo !== null && hi !== null ? 'aged ' + lo + '–' + hi : lo !== null ? 'aged ' + lo + '+' : hi !== null ? 'aged up to ' + hi : '';
  }

  // ----- test on the stored captures -----
  // A redacted answer ("(filled)") is known to be answered, nothing more: it only meets blank / answered tests.
  function condTrue(c, v) { if (v === undefined) return false; if (v === FILLED) return c.op === 'not-blank'; return holds(condSpec(c), v); }
  function groupTrue(g, get) {
    var res = g.items.map(function (x) { return x.items ? groupTrue(x, get) : condTrue(x, get(x)); });
    return g.match === 'any' ? res.some(Boolean) : res.every(Boolean);
  }
  function targetWrong(t, v) { if (v === FILLED) return t.op === 'answered'; return !met(expectSpec(t), v); }
  function expectFails(s, v) { if (v === FILLED) return s.op === 'blank'; return !met(s, v); }

  /** Runs a rule over the stored captures: which households / members it would flag, field by field. */
  function testRule(r0, values, members, captures) {
    var errs = validateRule(r0); if (errs.length) throw new Error(errs.join(' '));
    var r = normalizeRule(r0), T = r.targets, scope = T[0].scope, capInfo = {}, caps = {}, cf = condFields(r.when), AP = alsoParts(r) || [];
    (captures || []).forEach(function (c) { capInfo[c['Capture ID']] = c; });
    function cap(id) { return caps[id] || (caps[id] = { hh: {}, m: {}, age: {} }); }
    (values || []).forEach(function (v) {
      var no = Number(v['Member #']) || 0, c = cap(v['Capture ID']);
      if (no > 0) (c.m[no] = c.m[no] || {})[str(v.Code)] = str(v.Value); else c.hh[str(v.Code)] = str(v.Value);
    });
    (members || []).forEach(function (m) { var a = str(m.Age); cap(m['Capture ID']).age[Number(m['Member #']) || 0] = a === '' ? null : Number(a); });
    var lo = has(r.minAge) ? Number(r.minAge) : null, hi = has(r.maxAge) ? Number(r.maxAge) : null;
    var out = { checked: 0, conditionMet: 0, flagged: [], captures: 0 };
    Object.keys(caps).forEach(function (id) {
      var c = caps[id], info = capInfo[id] || {}, units = [];
      out.captures++;
      if (scope === 'household') units.push({ no: 0, rec: c.hh });
      else Object.keys(c.m).map(Number).sort(function (a, b) { return a - b; }).forEach(function (no) { units.push({ no: no, rec: c.m[no] }); });
      units.forEach(function (u) {
        if (lo !== null || hi !== null) {
          var age = c.age[u.no];
          if (age === null || age === undefined || isNaN(age) || (lo !== null && age < lo) || (hi !== null && age > hi)) return;   // never assume an age
        }
        var get = function (x) { var src = x.scope === 'household' ? c.hh : u.rec; return own(src, x.code) ? src[x.code] : undefined; };
        var ok = null, hits = [];
        T.forEach(function (t) {
          if (!own(u.rec, t.code)) return;   // the panel did not show the field
          out.checked++;
          if (ok === null) ok = r.when ? groupTrue(r.when, get) : true;
          if (!ok) return;
          out.conditionMet++;
          var b = u.rec[t.code];
          if (!targetWrong(t, b)) return;
          hits.push(t.code);
          out.flagged.push(finding(t.code, b));
        });
        // Condition fields returned too, as the Assistant rules written for them find them.
        AP.forEach(function (f) {
          var v = get(f), with_ = [];
          if (v === undefined) return;
          f.parts.forEach(function (p) {
            var res = p.conditions.map(function (x) { return condTrue(x, get(x)); });
            if (!(p.match === 'any' ? res.some(Boolean) : res.every(Boolean)) || !expectFails(p.expect, v)) return;
            p.conditions.forEach(function (x, i) { if (T.some(function (t) { return sameField(t, x); }) && (p.match === 'all' || res[i]) && with_.indexOf(x.code) < 0) with_.push(x.code); });
          });
          if (!with_.length) return;
          var o = finding(f.code, v); o.also = true; o.with = with_; out.flagged.push(o); out.returnedToo = (out.returnedToo || 0) + 1;
        });
        function finding(code, b) {
          var seen = cf.map(function (x) { var v = get(x); return { code: x.code, scope: x.scope, value: v === undefined ? '(not shown)' : v }; });
          return { capture: id, hhid: info['Household ID'] || '', env: info.Environment || '', period: info.Period || '', member: u.no,
            age: u.no && c.age[u.no] !== null && c.age[u.no] !== undefined ? c.age[u.no] : '', field: code, b: b, cond: seen,
            a: seen.length === 1 ? seen[0].value : seen.map(function (x) { return x.code + ' = ' + (x.value === '' ? '(blank)' : x.value); }).join('; ') };
        }
      });
    });
    return out;
  }

  // ----- export for the SWDI CMS Assistant (v2.9+) -----
  /** A rule → the Assistant rules that do the same: one per field to flag (and per part of nested groups). An unconditional
   *  "is blank" check uses the "empty" type, which every Assistant version reads; the others use "conditional". */
  function toAssistantRules(r0) {
    var r = normalizeRule(r0), P = exportParts(r.when), T = r.targets || [], out = [];
    if (!P) throw new Error((r.id || 'The rule') + ': the conditions are too many to export.');
    T.forEach(function (t) {
      P.forEach(function (p, k) {
        var o = { id: r.id + (T.length > 1 ? '-' + t.code : '') + (P.length > 1 ? '-' + (k + 1) : ''), name: assistantName(t, p, k, P.length),
          fieldCode: t.code, scope: t.scope, severity: r.severity, message: str(r.message) };
        if (!p && t.op === 'empty') o.type = 'empty';
        else {
          o.type = 'conditional';
          o.expect = expectSpec(t);
          if (p) o.when = { match: p.match, conditions: p.conditions.map(function (c) { var s = condSpec(c), x = { fieldCode: c.code, scope: c.scope }; Object.keys(s).forEach(function (k2) { x[k2] = s[k2]; }); return x; }) };
        }
        if (t.scope === 'member') {
          if (has(r.minAge)) o.minAge = Number(r.minAge);
          if (has(r.maxAge)) o.maxAge = Number(r.maxAge);
        }
        o.source = 'SWDI Scoring Test Runner field pool';
        out.push(o);
      });
    });
    var A = alsoParts(r);
    if (!A) throw new Error((r.id || 'The rule') + ': the condition fields to return too need more rules than the SWDI Assistant takes.');
    var flaggedCodes = T.map(function (t) { return t.code; }).join(', ');
    A.forEach(function (f) {
      f.parts.forEach(function (p, k) {
        var tail = f.parts.length > 1 ? ' (part ' + (k + 1) + ' of ' + f.parts.length + ')' : '', nm = f.code + ' returned with ' + flaggedCodes;
        var o = { id: r.id + '-also-' + f.code + (f.parts.length > 1 ? '-' + (k + 1) : ''), name: (nm.length + tail.length > 120 ? nm.slice(0, 117 - tail.length) + '...' : nm) + tail,
          fieldCode: f.code, scope: f.scope, severity: r.severity, message: str(r.message), type: 'conditional', expect: p.expect,
          when: { match: p.match, conditions: p.conditions.map(function (c) { var s = condSpec(c), x = { fieldCode: c.code, scope: c.scope }; Object.keys(s).forEach(function (k2) { x[k2] = s[k2]; }); return x; }) } };
        if (f.scope === 'member') {
          if (has(r.minAge)) o.minAge = Number(r.minAge);
          if (has(r.maxAge)) o.maxAge = Number(r.maxAge);
        }
        o.source = 'SWDI Scoring Test Runner field pool';
        out.push(o);
      });
    });
    return out;
  }
  function toAssistantRule(r) { return toAssistantRules(r)[0]; }
  var OLD_NAMES = { 'empty': 'not blank', 'zero': 'not 0', 'empty-or-zero': 'not blank or 0' };
  function assistantName(t, p, k, n) {
    var s = p ? t.code + ' when ' + p.conditions.map(function (c) { return c.code + ' ' + describeNode(c, false); }).join(p.match === 'any' ? ' or ' : ' and ')
      : OLD_NAMES[t.op] ? t.code + ' ' + OLD_NAMES[t.op] + ' check' : t.code + ' check (wrong when ' + describeNode(t, true) + ')';
    var tail = n > 1 ? ' (part ' + (k + 1) + ' of ' + n + ')' : '';
    return s.length + tail.length > 120 ? s.slice(0, 117 - tail.length) + '...' + tail : s + tail;
  }
  /** The rules file the Assistant imports (Configuration → Import rules file) or ships as extension/builtin-rules.json. */
  function toRuleFile(rules, exportedAt) {
    var list = [].concat.apply([], (rules || []).map(toAssistantRules));
    return JSON.stringify({ format: 'swdi-validation-rules', version: 1, title: 'SWDI validation rules from the Scoring Test Runner',
      exportedAt: exportedAt || new Date().toISOString(), count: list.length, rules: list }, null, 2) + '\n';
  }

  var api = { DEFAULT_REDACT: DEFAULT_REDACT, FILLED: FILLED, BLANK: BLANK, PSEUDO: PSEUDO, CHECKS: TARGET_OPS, TARGET_OPS: TARGET_OPS, COND_OPS: COND_OPS,
    VALUE_OPS: VALUE_OPS, RANGE_OPS: RANGE_OPS, BOUND_OPS: BOUND_OPS, SEVERITIES: SEVERITIES, LIMITS: LIMITS,
    assessmentKey: assessmentKey, redactor: redactor, toRows: toRows, catalog: catalog, isZero: isZero, numOf: numOf,
    normalizeRule: normalizeRule, storedRule: storedRule, validateRule: validateRule, describeRule: describeRule, describeNode: describeNode, describeGroup: describeGroup,
    exportParts: exportParts, alsoParts: alsoParts, returnedToo: returnedToo, testRule: testRule, toAssistantRules: toAssistantRules, toAssistantRule: toAssistantRule, toRuleFile: toRuleFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SWDIPool = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
