/*
 * Blast Radius — core namespace and small helpers.
 * Plain script (no build step, no modules) so it loads the same way in:
 *   - a 3DDashboard widget frame (Run Your App or a registered widget)
 *   - a normal browser tab (standalone demo)
 *   - Node.js (unit tests)
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius = root.BlastRadius || {};
  BR.version = '1.0.0';

  // Tag for Vue template strings. It only exists so editors highlight the HTML
  // and the build script can find and compact templates.
  BR.html = function (strings) {
    var out = strings.raw[0];
    for (var i = 1; i < strings.raw.length; i++) out += arguments[i] + strings.raw[i];
    return out;
  };

  // ---- Maturity states -------------------------------------------------------
  // 3DSpace returns states either as display names ("In Work") or internal
  // names ("IN_WORK"). Normalise both so the rules below don't care.
  BR.normState = function (s) {
    var k = String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (k === 'INWORK' || k === 'WIP') return 'IN_WORK';
    if (k.indexOf('FROZEN') === 0) return 'FROZEN';
    if (k.indexOf('RELEASE') === 0) return 'RELEASED';
    if (k.indexOf('OBSOLETE') === 0) return 'OBSOLETE';
    if (k === 'PRIVATE') return 'PRIVATE';
    return k || 'UNKNOWN';
  };

  BR.STATE_LABEL = {
    PRIVATE: 'Private', IN_WORK: 'In Work', FROZEN: 'Frozen',
    RELEASED: 'Released', OBSOLETE: 'Obsolete', UNKNOWN: 'Unknown'
  };

  BR.stateLabel = function (s) { return BR.STATE_LABEL[s] || s; };

  // ---- Change Action states ---------------------------------------------------
  // dslc states: Prepare, In Work, In Approval, Approved, Complete (+ Cancelled / on hold).
  BR.caIsOpen = function (ca) {
    return !/complete|cancel|reject|obsolete/i.test((ca && ca.state) || '');
  };

  // A CA that is already being worked on (or approved) is a hard collision.
  // A CA still in Prepare (draft) is a softer one: someone intends to change it.
  BR.caLevel = function (ca) {
    return /in work|in approval|approved/i.test((ca && ca.state) || '') ? 'high' : 'medium';
  };

  // ---- Change actions computed by the engine --------------------------------
  BR.ACTIONS = {
    revise:    { label: 'Revise',      short: 'REVISE',  verb: 'New revision',      changes: true },
    supersede: { label: 'New P/N',     short: 'NEW P/N', verb: 'New part number',   changes: true },
    modify:    { label: 'Modify',      short: 'MODIFY',  verb: 'Modify in place',   changes: true },
    review:    { label: 'Review only', short: 'REVIEW',  verb: 'No change needed',  changes: false },
    blocked:   { label: 'Blocked',     short: 'BLOCKED', verb: 'Cannot be changed', changes: false }
  };

  BR.isChange = function (action) { return !!(BR.ACTIONS[action] && BR.ACTIONS[action].changes); };

  // ---- Async helpers -----------------------------------------------------------
  BR.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // Run fn over items with at most `limit` in flight. Where-used on a real BOM
  // fans out fast; firing hundreds of requests at once is how demos crawl.
  BR.pool = function (items, limit, fn) {
    var out = new Array(items.length);
    var next = 0;
    function worker() {
      if (next >= items.length) return Promise.resolve();
      var k = next++;
      return Promise.resolve(fn(items[k], k)).then(function (v) { out[k] = v; return worker(); });
    }
    var workers = [];
    for (var i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
    return Promise.all(workers).then(function () { return out; });
  };

  BR.chunk = function (arr, n) {
    var out = [];
    for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };

  BR.unique = function (arr) {
    var seen = {}, out = [];
    arr.forEach(function (x) { if (x != null && !seen[x]) { seen[x] = true; out.push(x); } });
    return out;
  };

  BR.truncate = function (s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '\u2026' : s;
  };

  BR.uid = function () { return Math.random().toString(36).slice(2, 9); };

  BR.now = function () {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = BR;
})(typeof window !== 'undefined' ? window : globalThis);
