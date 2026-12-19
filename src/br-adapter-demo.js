/*
 * Blast Radius — demo adapter.
 *
 * Same interface as the 3DSpace adapter, backed by br-demo-data.js.
 * Every call is written to the API trace with the REAL endpoint the live
 * adapter would hit, so the demo doubles as a map of the web services.
 *
 * Adapter interface (both adapters):
 *   init()                       -> { label, detail }
 *   search(text)                 -> [item]
 *   getItems(ids)                -> [item]
 *   getParents(id)               -> [{ parentId, qty, instances }]
 *   getChangeControl(ids)        -> { id: [changeActionId] }
 *   getChangeActions(ids)        -> [{ id, name, title, state, owner, severity }]
 *   getDocuments(ids)            -> { id: [doc] }
 *   createChangeAction(spec, onStep) -> { id, name, state, proposedCount }
 *   resolveDrop(items)           -> [itemId]   (items from a 3DXContent drop)
 *   dragPayload(item)            -> 3DXContent object for dragging an item out
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius || (typeof require === 'function' ? require('./br-core.js') : null);
  var ENG = '/resources/v1/modeler/dseng/dseng:EngItem';
  var CA = '/resources/v1/modeler/dslc/changeaction';

  function DemoAdapter(options) {
    options = options || {};
    this.kind = 'demo';
    this.trace = options.trace || function () {};
    this.prefs = options.prefs || { get: function () { return null; }, set: function () {} };
    this.user = options.user || 'You';
    this.latency = options.latency == null ? [40, 140] : options.latency;
    var d = BR.demoData;
    this.items = {};
    d.items.forEach(function (it) { this.items[it.id] = it; }, this);
    this.links = d.links;
    this.docs = d.docs;
    this.cas = d.changeActions.map(function (c) { return Object.assign({}, c); });
    // Change Actions you create in the demo survive a page reload.
    this.created = [];
    try { this.created = JSON.parse(this.prefs.get('demoState') || '[]') || []; } catch (e) { this.created = []; }
  }

  DemoAdapter.prototype._call = function (method, path, fn, note) {
    var self = this, t0 = BR.now();
    var ms = Array.isArray(this.latency) ? this.latency[0] + Math.random() * (this.latency[1] - this.latency[0]) : this.latency;
    return BR.sleep(ms).then(function () {
      var res = fn();
      self.trace({ mode: 'demo', method: method, path: path, status: 200, ms: Math.round(BR.now() - t0), note: note || '' });
      return res;
    });
  };

  DemoAdapter.prototype._allCAs = function () { return this.cas.concat(this.created); };

  DemoAdapter.prototype.init = function () {
    return this._call('GET', '/resources/v1/application/CSRF', function () {
      return { label: 'Demo data', detail: 'Volt E-Bikes sample portfolio (no platform data is read or written)' };
    }, 'CSRF token for write calls');
  };

  DemoAdapter.prototype.search = function (text) {
    var q = String(text || '').trim().toLowerCase();
    var self = this;
    return this._call('GET', ENG + '/search?$searchStr=' + encodeURIComponent(text) + '&$mask=dsmveng:EngItemMask.Details', function () {
      return Object.keys(self.items).map(function (k) { return self.items[k]; }).filter(function (it) {
        return !q || (it.name + ' ' + it.title).toLowerCase().indexOf(q) >= 0;
      }).slice(0, 20);
    });
  };

  DemoAdapter.prototype.getItems = function (ids) {
    var self = this;
    return this._call('POST', ENG + '/bulkfetch?$mask=dsmveng:EngItemMask.Details', function () {
      return ids.map(function (id) { return self.items[id]; }).filter(Boolean).map(function (it) { return Object.assign({}, it); });
    }, ids.length + ' id(s)');
  };

  DemoAdapter.prototype.getParents = function (id) {
    var self = this;
    return this._call('POST', ENG + '/locate', function () {
      return self.links.filter(function (l) { return l[0] === id; }).map(function (l) {
        return { parentId: l[1], qty: l[2], instances: [id + '.' + 1] };
      });
    }, 'where-used of ' + id);
  };

  DemoAdapter.prototype.getChangeControl = function (ids) {
    var self = this;
    return this._call('GET', ENG + '/{id}/dslc:changeControl', function () {
      var out = {};
      ids.forEach(function (id) {
        var list = self._allCAs().filter(function (c) { return c.proposed.indexOf(id) >= 0; }).map(function (c) { return c.id; });
        if (list.length) out[id] = list;
      });
      return out;
    }, 'x' + ids.length + ' (one call per item, 4 in parallel)');
  };

  DemoAdapter.prototype.getChangeActions = function (ids) {
    var self = this;
    return this._call('GET', CA + '/{id}?$fields=members', function () {
      return self._allCAs().filter(function (c) { return ids.indexOf(c.id) >= 0; }).map(function (c) {
        return { id: c.id, name: c.name, title: c.title, state: c.state, owner: c.owner, severity: c.severity, mine: !!c.mine };
      });
    }, 'x' + ids.length);
  };

  DemoAdapter.prototype.getDocuments = function (ids) {
    var self = this;
    return this._call('POST', '/resources/v1/modeler/dsdo/dsdo:DerivedOutputs/Locate', function () {
      var out = {};
      ids.forEach(function (id) { if (self.docs[id]) out[id] = self.docs[id].map(function (d) { return Object.assign({}, d); }); });
      return out;
    }, ids.length + ' item(s); drawings come from the demo set');
  };

  DemoAdapter.prototype.createChangeAction = function (spec, onStep) {
    var self = this;
    onStep = onStep || function () {};
    var n = 501 + this.created.length;
    var ca = { id: 'CA-00' + n, name: 'CA-00' + n, title: spec.title, description: spec.description,
      state: 'Prepare', owner: this.user, severity: spec.severity || 'Medium', mine: true,
      proposed: spec.proposed.map(function (p) { return p.id; }) };
    onStep({ key: 'create', text: 'Creating Change Action' });
    return this._call('POST', CA, function () { return ca; }, 'title, description, severity').then(function () {
      onStep({ key: 'create', done: true, text: 'Created ' + ca.name + ' (Prepare)' });
      var batches = BR.chunk(spec.proposed, 150);
      return batches.reduce(function (p, batch, i) {
        return p.then(function () {
          onStep({ key: 'add' + i, text: 'Adding ' + batch.length + ' proposed change(s)' });
          return self._call('PATCH', CA + '/' + ca.id, function () { return true; }, 'add.proposedChanges x' + batch.length).then(function () {
            onStep({ key: 'add' + i, done: true, text: 'Added ' + batch.length + ' proposed change(s)' });
          });
        });
      }, Promise.resolve());
    }).then(function () {
      self.created.push(ca);
      try { self.prefs.set('demoState', JSON.stringify(self.created)); } catch (e) { /* storage full or blocked */ }
      return { id: ca.id, name: ca.name, state: ca.state, proposedCount: ca.proposed.length };
    });
  };

  DemoAdapter.prototype.resetDemo = function () {
    this.created = [];
    try { this.prefs.set('demoState', '[]'); } catch (e) { /* ignore */ }
  };

  // Something was dropped from another widget. In demo mode we match by name,
  // so dropping a real platform object explains itself instead of failing silently.
  DemoAdapter.prototype.resolveDrop = function (dropped) {
    var self = this;
    return Promise.resolve((dropped || []).map(function (d) {
      var key = String(d.displayName || d.objectId || '').toUpperCase();
      return self.items[key] ? key : null;
    }).filter(Boolean));
  };

  DemoAdapter.prototype.dragPayload = function (item) {
    return {
      protocol: '3DXContent', version: '1.1', source: 'BLASTRADIUS', widgetId: 'blast-radius',
      data: { items: [{ envId: 'DEMO', serviceId: '3DSpace', contextId: '', objectId: item.id,
        objectType: 'VPMReference', displayName: item.name, displayType: item.type || 'Physical Product' }] }
    };
  };

  BR.DemoAdapter = DemoAdapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = BR;
})(typeof window !== 'undefined' ? window : globalThis);
