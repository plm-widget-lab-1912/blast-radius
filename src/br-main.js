/*
 * Blast Radius — entry point. widget.html calls BlastRadius.boot(widget)
 * once all scripts are loaded (and again on widget refresh / preference change).
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius;

  BR.boot = function (widget, opts) {
    opts = opts || {};
    var win = opts.win || root;
    var Vue = opts.Vue || win.Vue;
    if (!Vue) throw new Error('Vue is not loaded.');
    if (BR._instance) {
      try { BR._instance.unmount(); } catch (e) { /* already gone */ }
      BR._instance = null;
    }
    var platform = BR.createPlatform(widget, win, { localPrefs: !!opts.localPrefs });
    var host = opts.host || (widget && widget.body) || win.document.getElementById('blast-radius') || win.document.body;
    host.innerHTML = '';
    if (host.style) { host.style.padding = '0'; host.style.height = '100%'; }
    var el = win.document.createElement('div');
    el.className = 'br-host';
    host.appendChild(el);
    BR._instance = BR.createUI(Vue, { platform: platform, mountEl: el });

    // After a refresh or a preference change, pick up where the user was.
    if (opts.resume) {
      var last = platform.prefs.get('lastRoot');
      var api = BR._instance.api;
      var wait = setInterval(function () {
        if (api.store.phase === 'ready') { clearInterval(wait); if (last) api.analyze(last); }
      }, 100);
      setTimeout(function () { clearInterval(wait); }, 30000);
    }
    return BR._instance;
  };
})(typeof window !== 'undefined' ? window : globalThis);
