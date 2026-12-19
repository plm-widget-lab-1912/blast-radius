/*
 * Blast Radius — platform wrapper.
 *
 * The only file that knows about the 3DEXPERIENCE widget environment:
 *   widget (UWA)                 preferences, title, events
 *   DS/i3DXCompassServices       find the 3DSpace URL of this platform
 *   DS/WAFData                   authenticated HTTP to 3DSpace
 *   DS/PlatformAPI               current user
 *   DS/DataDragAndDrop           drop items from other apps (3DXContent)
 *
 * Outside 3DDashboard (plain browser tab) every call degrades gracefully, so
 * the same code runs as a standalone demo.
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius;

  // opts.localPrefs: keep preferences in localStorage only (used when the app is
  // loaded into somebody else's widget, e.g. a dev loader inside Run Your App).
  BR.createPlatform = function (widget, win, opts) {
    win = win || root;
    opts = opts || {};
    var hasWidget = !!(widget && typeof widget.addEvent === 'function');
    var widgetPrefs = hasWidget && !opts.localPrefs;
    var amd = (typeof win.require === 'function' && typeof win.define === 'function') ? win.require : null;

    function load(mods) {
      return new Promise(function (resolve, reject) {
        if (!amd) return reject(new Error('3DEXPERIENCE modules are only available inside 3DDashboard.'));
        var settled = false;
        var timer = setTimeout(function () { if (!settled) reject(new Error('Timed out loading ' + mods.join(', '))); }, 20000);
        amd(mods, function () {
          settled = true; clearTimeout(timer);
          resolve(Array.prototype.slice.call(arguments));
        }, function (err) {
          settled = true; clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      });
    }

    function getPref(name) {
      var v = null;
      if (widgetPrefs) { try { v = widget.getValue(name); } catch (e) { v = null; } }
      if (v == null || v === '') { try { v = win.localStorage.getItem('blastradius:' + name); } catch (e) { v = null; } }
      return (v == null || v === '') ? null : v;
    }

    function setPref(name, value) {
      if (widgetPrefs) { try { widget.setValue(name, value); } catch (e) { /* undeclared pref */ } }
      try { win.localStorage.setItem('blastradius:' + name, value); } catch (e) { /* storage blocked */ }
    }

    // i3DXCompassServices answers with a string, an array of {platformId,url}
    // or an object depending on release and on-premise vs cloud.
    function pickUrl(r, platformId) {
      if (!r) return null;
      if (typeof r === 'string') return r;
      if (Array.isArray(r)) {
        var hit = r.filter(function (x) { return x && x.url && (!platformId || !x.platformId || x.platformId === platformId); })[0];
        return hit ? hit.url : null;
      }
      return r.url || null;
    }

    function parseDrop(data) {
      var obj = null;
      if (data && typeof data === 'object') obj = data;
      else { try { obj = JSON.parse(data); } catch (e) { obj = null; } }
      if (obj && obj.protocol === '3DXContent' && obj.data && obj.data.items) {
        return { source: obj.source || '', items: obj.data.items };
      }
      var text = String(data || '').trim();
      return { source: 'text', items: text ? [{ displayName: text }] : [] };
    }

    var P = {
      hasWidget: hasWidget,
      inDashboard: hasWidget && !!amd,
      widget: widget,
      win: win,
      doc: win.document,
      platformId: hasWidget ? (function () { try { return widget.getValue('x3dPlatformId') || null; } catch (e) { return null; } })() : null,
      prefs: { get: getPref, set: setPref },
      load: load,
      parseDrop: parseDrop,

      setTitle: function (title) {
        if (hasWidget && typeof widget.setTitle === 'function') { try { widget.setTitle(title); } catch (e) { /* ignore */ } }
        else if (win.document) win.document.title = title;
      },

      on: function (event, fn) {
        if (hasWidget) { try { widget.addEvent(event, fn); } catch (e) { /* ignore */ } }
      },

      getServiceUrl: function (serviceName) {
        var platformId = P.platformId;
        return load(['DS/i3DXCompassServices/i3DXCompassServices']).then(function (m) {
          var Compass = m[0];
          return new Promise(function (resolve) {
            var timer = setTimeout(function () { resolve(null); }, 15000);
            var cfg = {
              serviceName: serviceName,
              onComplete: function (r) { clearTimeout(timer); resolve(pickUrl(r, platformId)); },
              onFailure: function () { clearTimeout(timer); resolve(null); }
            };
            if (platformId) cfg.platformId = platformId;
            Compass.getServiceUrl(cfg);
          });
        }, function () { return null; });
      },

      getPlatformServices: function () {
        return load(['DS/i3DXCompassServices/i3DXCompassServices']).then(function (m) {
          return new Promise(function (resolve) {
            m[0].getPlatformServices({ onComplete: resolve, onFailure: function () { resolve(null); } });
          });
        }, function () { return null; });
      },

      getUser: function () {
        return load(['DS/PlatformAPI/PlatformAPI']).then(function (m) {
          var u = m[0].getUser && m[0].getUser();
          if (!u) return null;
          var name = ((u.firstName || '') + ' ' + (u.lastName || '')).trim();
          return { login: u.login, name: name || u.login, email: u.email };
        }, function () { return null; });
      },

      // Promise wrapper around DS/WAFData.authenticatedRequest.
      request: function (url, o) {
        return load(['DS/WAFData/WAFData']).then(function (m) {
          var WAF = m[0];
          return new Promise(function (resolve, reject) {
            WAF.authenticatedRequest(url, {
              method: o.method || 'GET', headers: o.headers || {}, data: o.data, type: o.type || 'json',
              timeout: o.timeout || 60000,
              onComplete: function (body, headers) { resolve({ body: body, headers: headers }); },
              onFailure: function (err, body) {
                var msg = (err && err.message) || String(err);
                var m2 = /value\s+"?(\d{3})/.exec(msg);
                var e = new Error(m2 ? 'HTTP ' + m2[1] : msg);
                e.status = m2 ? parseInt(m2[1], 10) : null;
                var detail = body;
                if (detail && typeof detail === 'object') detail = detail.errorMessage || detail.message || (detail.error && detail.error.message) || JSON.stringify(detail);
                e.detail = String(detail || msg).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                reject(e);
              },
              onTimeout: function () { var e = new Error('Request timed out'); e.status = 'TIMEOUT'; reject(e); }
            });
          });
        });
      },

      // Accept drops from Search, Product Structure, Change Action and other apps.
      droppable: function (el, h) {
        var html5 = function () {
          var depth = 0;
          el.addEventListener('dragenter', function (e) { e.preventDefault(); depth++; h.enter && h.enter(); });
          el.addEventListener('dragover', function (e) { e.preventDefault(); });
          el.addEventListener('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth && h.leave) h.leave(); });
          el.addEventListener('drop', function (e) {
            e.preventDefault(); depth = 0;
            var dt = e.dataTransfer;
            h.drop(parseDrop((dt && (dt.getData('text') || dt.getData('text/plain'))) || ''));
          });
          return 'html5';
        };
        if (!P.inDashboard) return Promise.resolve(html5());
        return load(['DS/DataDragAndDrop/DataDragAndDrop']).then(function (m) {
          m[0].droppable(el, {
            enter: function () { h.enter && h.enter(); },
            leave: function () { h.leave && h.leave(); },
            drop: function (data) { h.drop(parseDrop(data)); }
          });
          return 'platform';
        }, html5);
      }
    };
    return P;
  };
})(typeof window !== 'undefined' ? window : globalThis);
