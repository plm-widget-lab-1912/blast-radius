/*
 * learn/lib/dx.js: everything Lessons 0 to 4 wrote by hand, in one file.
 *
 * From Lesson 5 on, each lesson loads this file and calls DX.* instead of
 * repeating the platform code. Blast Radius does the same split: br-platform.js
 * (the dashboard side) and the _req function in br-adapter-3dspace.js (the REST side).
 *
 *   Lesson 0  DX.start(main)            the widget object, or a fake one in a browser
 *   Lesson 1  DX.getPref / DX.setPref   preferences
 *   Lesson 2  DX.amd, DX.user, DX.space the DS modules, the user, the 3DSpace address
 *   Lesson 3  DX.call, DX.contexts      authenticated REST calls with a security context
 *             DX.search, DX.getItems    item search and item details
 *   Lesson 4  DX.droppable              drops from other apps (3DXContent)
 *   Lesson 5  DX.csrf                   NEW: the token every POST, PATCH or DELETE needs
 *             DX.pool                   NEW: many calls, a few at a time
 *             DX.calls                  NEW: every call made, for the call log
 *
 * Plain ES5, like the inline scripts, so it runs wherever they run.
 */
(function () {
  'use strict';

  // The tile. Normally the dashboard's global `widget`; the lesson picker
  // (learn/widget.html) runs lessons inside its own tile and hands each one a
  // stand-in through window.LESSON_WIDGET.
  var W = window.LESSON_WIDGET || (typeof widget !== 'undefined' ? widget : null);
  var inDashboard = !!W && typeof W.addEvent === 'function';
  var ENG = '/resources/v1/modeler/dseng/dseng:EngItem';
  var MASK = 'dsmveng:EngItemMask.Details';

  var DX = window.DX = {
    inDashboard: inDashboard,
    ENG: ENG,
    MASK: MASK,
    context: null,   // the security context in use
    login: null,     // the user's login, from the person service
    calls: [],       // every REST call made: { method, path, status, ms }
    onCall: null     // optional listener, called after each call
  };

  // ------------------------------------------------------------------ Lesson 0
  DX.body = function () { return inDashboard ? W.body : document.getElementById('root'); };

  DX.setTitle = function (t) {
    if (inDashboard) W.setTitle(t); else document.title = t;
  };

  DX.esc = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };

  // Run main(body) now and again on every refresh; show errors in the tile.
  DX.start = function (main) {
    function run() {
      var body = DX.body();
      var fail = function (e) { body.innerHTML = '<div class="lx lx-err">' + DX.esc((e && e.message) || e) + '</div>'; };
      try {
        var r = main(body);
        if (r && typeof r.then === 'function') r.then(null, fail);
      } catch (e) { fail(e); }
    }
    run();
    if (inDashboard) W.addEvent('onRefresh', run);
  };

  // ------------------------------------------------------------------ Lesson 1
  // Preferences: the tile's value first, then a browser copy (works outside a dashboard).
  DX.getPref = function (name, fallback) {
    var v = null;
    if (inDashboard) { try { v = W.getValue(name); } catch (e) { v = null; } }
    if (v == null || v === '') { try { v = window.localStorage.getItem('learn:' + name); } catch (e) { v = null; } }
    return (v == null || v === '') ? (fallback === undefined ? null : fallback) : v;
  };

  DX.setPref = function (name, value) {
    if (inDashboard) { try { W.setValue(name, value); } catch (e) { /* not declared */ } }
    try { window.localStorage.setItem('learn:' + name, value); } catch (e) { /* storage blocked */ }
  };

  // ------------------------------------------------------------------ Lesson 2
  DX.hasPlatform = function () {
    return typeof window.require === 'function' && typeof window.define === 'function';
  };

  // require() as a Promise: DX.amd(['DS/WAFData/WAFData']).then(function (m) { m[0]... })
  DX.amd = function (mods) {
    return new Promise(function (resolve, reject) {
      if (!DX.hasPlatform()) return reject(new Error('This needs 3DDashboard: open the lesson in a dashboard tile (registered as an Additional App).'));
      window.require(mods, function () { resolve(Array.prototype.slice.call(arguments)); }, function (e) { reject(e instanceof Error ? e : new Error(String(e))); });
    });
  };

  DX.user = function () {
    return DX.amd(['DS/PlatformAPI/PlatformAPI']).then(function (m) {
      var u = m[0].getUser() || {};
      return { login: u.login, name: ((u.firstName || '') + ' ' + (u.lastName || '')).replace(/^\s+|\s+$/g, '') || u.login, email: u.email || '' };
    });
  };

  // The tile's own platform id, if it has one.
  function tilePlatform() {
    if (!inDashboard) return null;
    try { return W.getValue('x3dPlatformId') || null; } catch (e) { return null; }
  }

  DX.platformId = function () {
    return DX.amd(['DS/PlatformAPI/PlatformAPI']).then(function (m) {
      return tilePlatform() || m[0].getTenant() || null;
    });
  };

  // The 3DSpace address, asked the way that works in every kind of tile:
  // a platform id only if the tile has one; getServiceUrl gets 10 s, then the
  // address is read from the full service list (getPlatformServices) instead.
  var spaceUrl = null;
  DX.space = function () {
    if (spaceUrl) return Promise.resolve(spaceUrl);
    return Promise.all([DX.amd(['DS/i3DXCompassServices/i3DXCompassServices']), DX.platformId()]).then(function (r) {
      var Compass = r[0][0], wanted = r[1], own = tilePlatform();
      return new Promise(function (resolve, reject) {
        var finished = false, fellBack = false;
        function finish(e, url) {
          if (finished) return;
          finished = true;
          if (e) return reject(e);
          spaceUrl = String(url).replace(/\/+$/, '');
          resolve(spaceUrl);
        }
        function fromList(why) {
          if (fellBack || finished) return;
          fellBack = true;
          var t = setTimeout(function () { finish(new Error('No 3DSpace address: getServiceUrl ' + why + ', and getPlatformServices gave no answer after 15 s.')); }, 15000);
          Compass.getPlatformServices({
            onComplete: function (all) {
              clearTimeout(t);
              var url = null;
              for (var i = 0; all && i < all.length; i++) if (all[i] && all[i]['3DSpace'] && (!wanted || all[i].platformId === wanted || !url)) url = all[i]['3DSpace'];
              if (url) finish(null, url); else finish(new Error('No 3DSpace address: getServiceUrl ' + why + ', and the service list has no 3DSpace.'));
            },
            onFailure: function (e) { clearTimeout(t); finish(new Error('No 3DSpace address: getServiceUrl ' + why + ', getPlatformServices failed (' + e + ').')); }
          });
        }
        var t1 = setTimeout(function () { fromList('gave no answer after 10 s'); }, 10000);
        var cfg = {
          serviceName: '3DSpace',
          onComplete: function (x) {
            clearTimeout(t1);
            var url = typeof x === 'string' ? x : null;
            if (x && x.length && typeof x !== 'string') { for (var i = 0; i < x.length; i++) if (x[i] && x[i].url && (!wanted || x[i].platformId === wanted || !url)) url = x[i].url; }
            else if (x && x.url) url = x.url;
            if (url) finish(null, url); else fromList('answered without an address');
          },
          onFailure: function (e) { clearTimeout(t1); fromList('failed (' + e + ')'); }
        };
        if (own) cfg.platformId = own;
        Compass.getServiceUrl(cfg);
      });
    });
  };

  // ------------------------------------------------------------------ Lesson 3
  // One function for every 3DSpace call. Adds the security context, the CSRF token
  // for writes (Lesson 5), JSON in and out, and records the call for the log.
  var csrfToken = null;

  DX.call = function (method, path, body, opts) {
    opts = opts || {};
    var t0 = Date.now();
    var needToken = method !== 'GET' && !csrfToken;
    return (needToken ? DX.csrf() : Promise.resolve()).then(function () {
      return Promise.all([DX.space(), DX.amd(['DS/WAFData/WAFData'])]);
    }).then(function (r) {
      var space = r[0], WAF = r[1][0];
      var headers = { Accept: 'application/json' };
      if (DX.context && !opts.noContext) headers.SecurityContext = DX.context;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (method !== 'GET' && csrfToken) headers.ENO_CSRF_TOKEN = csrfToken;
      return new Promise(function (resolve, reject) {
        WAF.authenticatedRequest(space + path, {
          method: method, headers: headers, type: 'json',
          data: body === undefined ? undefined : JSON.stringify(body),
          onComplete: function (res) { log(200); resolve(res); },
          onFailure: function (err, res) {
            var m = /value\s+"?(\d{3})/.exec(String(err));
            var e = new Error((res && (res.message || res.errorMessage || res.error)) || String(err));
            e.status = m ? parseInt(m[1], 10) : null;
            log(e.status || 'ERR');
            reject(e);
          }
        });
      });
    }).then(null, function (err) {
      // A CSRF token expires with the session: get a new one and try once more.
      if (!opts.retried && method !== 'GET' && err.status === 403) {
        csrfToken = null;
        return DX.call(method, path, body, { noContext: opts.noContext, retried: true });
      }
      throw err;
    });
    function log(status) {
      var entry = { method: method, path: path.split('?')[0], status: status, ms: Date.now() - t0 };
      DX.calls.push(entry);
      if (DX.onCall) { try { DX.onCall(entry); } catch (e) { /* ignore */ } }
    }
  };

  // Lesson 5: POST, PATCH and DELETE need this token as a header, even when they only read.
  DX.csrf = function () {
    return DX.call('GET', '/resources/v1/application/CSRF', undefined, { noContext: true }).then(function (b) {
      csrfToken = b && b.csrf ? b.csrf.value : null;
      return csrfToken;
    });
  };

  // Your security contexts; picks the strongest role unless one was saved before.
  DX.contexts = function () {
    return DX.call('GET', '/resources/modeler/pno/person?current=true&select=collabspaces', undefined, { noContext: true }).then(function (p) {
      var list = [], spaces = (p && p.collabspaces) || [];
      DX.login = (p && p.name) || null;
      for (var i = 0; i < spaces.length; i++) {
        var couples = spaces[i].couples || [];
        for (var j = 0; j < couples.length; j++) {
          var c = couples[j];
          if (!c.role || !c.organization) continue;
          list.push({ value: 'ctx::' + c.role.name + '.' + c.organization.name + '.' + spaces[i].name,
            label: (c.role.nls || c.role.name) + ' in ' + (spaces[i].title || spaces[i].name), role: c.role.name });
        }
      }
      var saved = DX.getPref('securityContext');
      var rank = function (r) { return /Leader|Owner|Admin/i.test(r) ? 0 : /Author|Creator/i.test(r) ? 1 : 2; };
      var found = null;
      for (i = 0; i < list.length; i++) if (list[i].value === saved) found = saved;
      DX.context = found || (list.slice().sort(function (a, b) { return rank(a.role) - rank(b.role); })[0] || {}).value || null;
      return list;
    });
  };

  DX.useContext = function (value) {
    DX.context = value;
    DX.setPref('securityContext', value);
  };

  // Every list answer from 3DSpace is { totalItems, member: [...] }.
  DX.members = function (b) {
    if (!b) return [];
    if (Array.isArray(b)) return b;
    if (Array.isArray(b.member)) return b.member;
    return [b];
  };

  // The few attributes the lessons show. Platforms autoname items (prd-R11...),
  // so a title that starts with a code ("BRK-042 Mounting bracket") gives the label.
  DX.toItem = function (m) {
    var split = /^(\S*\d\S*)\s+(.+)$/.exec(m.title || '');
    return {
      id: m.id, label: split ? split[1] : (m.title || m.name), title: split ? split[2] : '',
      name: m.name, revision: m.revision || '', state: m.state || '', owner: m.owner || '', type: m.type || ''
    };
  };

  DX.search = function (text) {
    return DX.call('GET', ENG + '/search?$searchStr=' + encodeURIComponent(text) + '&$top=20&$mask=' + MASK).then(function (b) {
      return DX.members(b).map(DX.toItem);
    });
  };

  // Details of many items in one call (bulkfetch), 50 ids at a time.
  DX.getItems = function (ids) {
    var batches = [];
    for (var i = 0; i < ids.length; i += 50) batches.push(ids.slice(i, i + 50));
    return Promise.all(batches.map(function (batch) {
      return DX.call('POST', ENG + '/bulkfetch?$mask=' + MASK, batch).then(function (b) { return DX.members(b).map(DX.toItem); });
    })).then(function (lists) { return [].concat.apply([], lists); });
  };

  // Lesson 5: run fn over a list with at most n calls in flight, results in list order.
  // Firing 60 calls at once makes the platform slow everyone down; 4 at a time is polite.
  DX.pool = function (list, n, fn) {
    var out = new Array(list.length), next = 0;
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var i = next++;
      return Promise.resolve(fn(list[i], i)).then(function (r) { out[i] = r; return worker(); });
    }
    var workers = [];
    for (var k = 0; k < Math.min(n, list.length); k++) workers.push(worker());
    return Promise.all(workers).then(function () { return out; });
  };

  // ------------------------------------------------------------------ Lesson 4
  DX.parseDrop = function (data) {
    var msg = null;
    if (data && typeof data === 'object') msg = data;
    else { try { msg = JSON.parse(data); } catch (e) { msg = null; } }
    return (msg && msg.protocol === '3DXContent' && msg.data && msg.data.items) ? msg.data.items : [];
  };

  // onDrop receives the list of dropped addresses (objectId, contextId, ...).
  DX.droppable = function (el, onDrop) {
    if (!DX.hasPlatform()) return Promise.resolve(false);
    return DX.amd(['DS/DataDragAndDrop/DataDragAndDrop']).then(function (m) {
      m[0].droppable(el, {
        enter: function () { el.className += ' lx-over'; },
        leave: function () { el.className = el.className.replace(/\s*lx-over/g, ''); },
        drop: function (data) {
          el.className = el.className.replace(/\s*lx-over/g, '');
          var items = DX.parseDrop(data);
          if (items.length && items[0].contextId && !DX.context) DX.context = items[0].contextId;
          onDrop(items);
        }
      });
      return true;
    });
  };
})();
