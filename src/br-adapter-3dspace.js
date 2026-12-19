/*
 * Blast Radius — live adapter for 3DSpace (ENOVIA) web services.
 *
 * Endpoints used (checked against Dassault's current OpenAPI specs dseng v1,
 * dslc Change Action v1 and dsdo v1; verify details on your release, the
 * API trace panel shows every call and its status):
 *
 *   GET   /resources/v1/application/CSRF                              CSRF token for writes
 *   GET   /resources/modeler/pno/person?current=true&select=collabspaces  security contexts
 *   GET   /resources/v1/modeler/dseng/dseng:EngItem/search             item search
 *   POST  /resources/v1/modeler/dseng/dseng:EngItem/bulkfetch          item details (mask Details)
 *   POST  /resources/v1/modeler/dseng/dseng:EngItem/locate             WHERE-USED (parents)
 *   GET   /resources/v1/modeler/dseng/dseng:EngItem/{id}/dslc:changeControl   CAs controlling an item
 *   GET   /resources/v1/modeler/dslc/changeaction/search               CA list (newest N) + the user's own CAs
 *   GET   /resources/v1/modeler/dslc/changeaction/{id}                 CA details (+ proposedChanges)
 *   POST  /resources/v1/modeler/dslc/changeaction                      create CA
 *   PATCH /resources/v1/modeler/dslc/changeaction/{id}                 add proposed changes (max 150 per call)
 *   POST  /resources/v1/modeler/dsdo/dsdo:DerivedOutputs/Locate        derived outputs (STEP, PDF...)
 *   GET   /resources/v1/modeler/documents/parentId/{id}                documents attached to an item
 *
 * All calls go through DS/WAFData (platform.request), which handles 3DPassport
 * authentication and cross-domain access from the widget frame.
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius || (typeof require === 'function' ? require('./br-core.js') : null);
  var ENG = '/resources/v1/modeler/dseng/dseng:EngItem';
  var CA = '/resources/v1/modeler/dslc/changeaction';
  var MASK = 'dsmveng:EngItemMask.Details';

  function SpaceAdapter(options) {
    this.kind = 'live';
    this.platform = options.platform;
    this.trace = options.trace || function () {};
    this.prefs = options.prefs || { get: function () { return null; }, set: function () {} };
    this.concurrency = options.concurrency || 4;
    this.caScanLimit = parseInt(this.prefs.get('caScanLimit') || '50', 10);
    this.space = null;
    this.csrf = null;
    this.securityContext = null;
    this.contexts = [];
    this._caIndex = null;
  }

  // Platforms autoname items (prd-R1132...-00001234), so the label comes from
  // the part number or the title. A title that starts with a code ("BRK-042
  // Mounting bracket") is split into label and subtitle.
  var CODE_TITLE = /^((?=\S*\d)(?=\S*[-_.])[A-Za-z0-9][\w.\/-]{2,})\s+(\S.*)$/;
  function toItem(m) {
    var ref = m['dseng:EnterpriseReference'] || {};
    var pn = m.partNumber || ref.partNumber || '';
    var title = m.title || '';
    var split = CODE_TITLE.exec(title);
    var name = pn || (split && split[1]) || title || m.name || m.id;
    var sub = split ? split[2] : (title && name !== title ? title : (name !== m.name ? m.name || '' : ''));
    return {
      id: m.id, name: name, title: sub, dbName: m.name || '', revision: m.revision || '',
      state: BR.normState(m.state), type: m.type || '', owner: m.owner || '', modified: m.modified || '',
      organization: m.organization || '', collabspace: m.collabspace || '', cestamp: m.cestamp || ''
    };
  }

  function members(body) {
    if (!body) return [];
    if (Array.isArray(body)) return body;
    if (Array.isArray(body.member)) return body.member;
    return [body];
  }

  SpaceAdapter.prototype.ref = function (id, type) {
    return { source: this.space, type: type || 'dseng:EngItem', identifier: id, relativePath: ENG + '/' + id };
  };

  // One place for every HTTP call: headers, tracing, CSRF refresh.
  SpaceAdapter.prototype._req = function (method, path, body, opts) {
    var self = this, t0 = BR.now();
    opts = opts || {};
    var headers = { Accept: 'application/json' };
    if (this.securityContext && !opts.noContext) headers.SecurityContext = this.securityContext;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf) headers.ENO_CSRF_TOKEN = this.csrf;
    return this.platform.request(this.space + path, {
      method: method, headers: headers, type: 'json',
      data: body === undefined ? undefined : JSON.stringify(body)
    }).then(function (res) {
      self.trace({ mode: 'live', method: method, path: path, status: 200, ms: Math.round(BR.now() - t0), note: opts.note || '' });
      return res.body;
    }, function (err) {
      self.trace({ mode: 'live', method: method, path: path, status: err.status || 'ERR', ms: Math.round(BR.now() - t0), note: (err.detail || err.message || '').slice(0, 160), error: true });
      // CSRF tokens expire with the session: fetch a new one and retry once.
      if (!opts.retried && method !== 'GET' && (err.status === 403 || /csrf/i.test(err.detail || ''))) {
        return self._csrf().then(function () { return self._req(method, path, body, Object.assign({}, opts, { retried: true })); });
      }
      throw err;
    });
  };

  SpaceAdapter.prototype._csrf = function () {
    var self = this;
    return this._req('GET', '/resources/v1/application/CSRF', undefined, { noContext: true, note: 'CSRF token' }).then(function (b) {
      self.csrf = b && b.csrf ? b.csrf.value : null;
      return self.csrf;
    });
  };

  SpaceAdapter.prototype.init = function () {
    var self = this;
    return this.platform.getServiceUrl('3DSpace').then(function (url) {
      if (!url) {
        var e = new Error('This platform has no 3DSpace service.');
        e.code = 'NO_3DSPACE';
        throw e;
      }
      self.space = String(url).replace(/\/+$/, '');
      return self._csrf();
    }).then(function () {
      return self._req('GET', '/resources/modeler/pno/person?current=true&select=collabspaces&select=firstname&select=lastname', undefined, { noContext: true, note: 'security contexts' });
    }).then(function (p) {
      var ctx = [];
      ((p && p.collabspaces) || []).forEach(function (cs) {
        (cs.couples || []).forEach(function (c) {
          if (!c.role || !c.organization) return;
          ctx.push({
            value: 'ctx::' + c.role.name + '.' + c.organization.name + '.' + cs.name,
            label: (c.role.nls || c.role.name) + ' \u00b7 ' + (c.organization.title || c.organization.name) + ' \u00b7 ' + (cs.title || cs.name),
            role: c.role.name
          });
        });
      });
      self.contexts = ctx;
      self.login = (p && p.name) || null;
      var saved = self.prefs.get('securityContext');
      var rank = function (r) { return /Leader|Owner|Admin/i.test(r) ? 0 : /Author|Creator|Editor/i.test(r) ? 1 : 2; };
      var best = ctx.slice().sort(function (a, b) { return rank(a.role) - rank(b.role); })[0];
      self.securityContext = (saved && ctx.some(function (c) { return c.value === saved; })) ? saved : (best && best.value) || null;
      if (!self.securityContext) throw new Error('No security context (role) found for your user in 3DSpace.');
      var who = p && (p.firstname || p.lastname) ? (p.firstname + ' ' + p.lastname).trim() : (p && p.name) || '';
      return { label: '3DSpace', detail: self.space, user: who, contexts: ctx, securityContext: self.securityContext };
    });
  };

  SpaceAdapter.prototype.setContext = function (value) {
    this.securityContext = value;
    this._caIndex = null;
    this.prefs.set('securityContext', value);
  };

  SpaceAdapter.prototype.search = function (text) {
    return this._req('GET', ENG + '/search?$searchStr=' + encodeURIComponent(text) + '&$top=20&$mask=' + MASK).then(function (b) {
      return members(b).map(toItem);
    });
  };

  SpaceAdapter.prototype.getItems = function (ids) {
    var self = this;
    return Promise.all(BR.chunk(ids, 50).map(function (batch) {
      return self._req('POST', ENG + '/bulkfetch?$mask=' + MASK, batch, { note: batch.length + ' id(s)' }).then(function (b) {
        return members(b).map(toItem);
      }, function () {
        // Older releases without bulkfetch: fall back to one GET per item.
        return BR.pool(batch, self.concurrency, function (id) {
          return self._req('GET', ENG + '/' + id + '?$mask=' + MASK).then(function (b) { return members(b).map(toItem)[0]; }, function () { return null; });
        });
      });
    })).then(function (lists) { return [].concat.apply([], lists).filter(Boolean); });
  };

  // Where-used. Returns instances; each instance's parentObject is a parent item.
  // Several instances of the child under one parent = quantity.
  SpaceAdapter.prototype.getParents = function (id) {
    var self = this, byParent = {}, order = [], pages = 0;
    function page(next) {
      var path = ENG + '/locate' + (next ? '?$nextPage=' + encodeURIComponent(next) : '');
      return self._req('POST', path, { referencedObjects: [self.ref(id)] }, { note: 'where-used' }).then(function (b) {
        var nextToken = b && b.nextPage;
        members(b).forEach(function (m) {
          var list = m['dseng:EngInstance'];
          var inst = Array.isArray(list) ? list : (list && list.member) || [];
          if (m.nextPage) nextToken = m.nextPage;
          inst.forEach(function (i) {
            var po = i.parentObject || i.parent;
            var pid = po && (po.identifier || po.id);
            if (!pid) return;
            if (!byParent[pid]) { byParent[pid] = { parentId: pid, qty: 0, instances: [] }; order.push(pid); }
            byParent[pid].qty++;
            if (i.name) byParent[pid].instances.push(i.name);
          });
        });
        pages++;
        if (nextToken && pages < 10) return page(nextToken);
      });
    }
    return page(null).then(function () { return order.map(function (k) { return byParent[k]; }); });
  };

  // Which Change Actions already have their hands on these items?
  // 1) dslc:changeControl per item (CAs controlling it)
  // 2) plus a scan of recent CAs' proposed changes (catches items proposed in a
  //    CA without change control). Both are merged.
  SpaceAdapter.prototype.getChangeControl = function (ids) {
    var self = this, out = {}, failures = 0, lastErr = null;
    function add(id, caId) {
      out[id] = out[id] || [];
      if (out[id].indexOf(caId) < 0) out[id].push(caId);
    }
    return BR.pool(ids, this.concurrency, function (id) {
      return self._req('GET', ENG + '/' + id + '/dslc:changeControl', undefined, { note: 'change control' }).then(function (b) {
        members(b).forEach(function (m) {
          (m['Controlling Changes'] || []).forEach(function (c) { if (c && c.identifier) add(id, c.identifier); });
        });
      }, function (err) { failures++; lastErr = err; });
    }).then(function () {
      var scanFailed = !self.caScanLimit;
      return self._scanRecentCAs().catch(function (err) { scanFailed = true; lastErr = lastErr || err; return {}; }).then(function (index) {
        ids.forEach(function (id) { (index[id] || []).forEach(function (caId) { add(id, caId); }); });
        // Only give up if BOTH sources failed; one working source is still useful.
        if (failures === ids.length && scanFailed) throw lastErr || new Error('Change Action services unavailable');
        return out;
      });
    });
  };

  // Index of item id -> [CA id] over the newest CAs plus the user's own
  // (cached 5 minutes). The CA search returns references oldest first (seen
  // on a cloud tenant with 431 CAs), so read the reference list, which is
  // cheap, and keep its tail. The user's own CAs come from a search on their
  // login, so they are found however old they are.
  SpaceAdapter.prototype._scanRecentCAs = function () {
    var self = this;
    if (!this.caScanLimit) return Promise.resolve({});
    if (this._caIndex && (Date.now() - this._caIndex.at) < 5 * 60 * 1000) return Promise.resolve(this._caIndex.map);
    var idOf = function (r) { return r && (r.identifier || r.id); };
    function page(skip, acc) {
      return self._req('GET', CA + '/search?$top=1000' + (skip ? '&$skip=' + skip : ''), undefined, { note: 'CA list' }).then(function (b) {
        var refs = (b && b.changeAction) || members(b);
        acc = acc.concat(refs.map(idOf).filter(Boolean));
        return refs.length >= 1000 && skip < 9000 ? page(skip + 1000, acc) : acc;
      });
    }
    var mine = !this.login ? Promise.resolve([]) :
      this._req('GET', CA + '/search?$top=200&$searchStr=' + encodeURIComponent(this.login), undefined, { note: 'my CAs' }).then(function (b) {
        return ((b && b.changeAction) || members(b)).map(idOf).filter(Boolean);
      }, function () { return []; });
    return Promise.all([page(0, []), mine]).then(function (r) {
      var caIds = BR.unique(r[0].slice(-self.caScanLimit).concat(r[1]));
      return BR.pool(caIds, self.concurrency, function (caId) {
        return self._req('GET', CA + '/' + caId + '?$fields=proposedChanges', undefined, { note: 'proposed changes' }).then(function (ca) {
          ca = members(ca)[0] || {};
          self._remember(ca);
          return { caId: caId, items: (ca.proposedChanges || []).map(function (p) { return p.where && p.where.identifier; }).filter(Boolean) };
        }, function () { return { caId: caId, items: [] }; });
      });
    }).then(function (rows) {
      var map = {};
      rows.forEach(function (r) { r.items.forEach(function (id) { (map[id] = map[id] || []).push(r.caId); }); });
      self._caIndex = { at: Date.now(), map: map };
      return map;
    });
  };

  SpaceAdapter.prototype._remember = function (ca) {
    if (!ca || !ca.id) return;
    this._caCache = this._caCache || {};
    this._caCache[ca.id] = {
      id: ca.id, name: ca.name || ca.id, title: ca.title || '', state: ca.state || '',
      owner: ca.owner || '', severity: ca.severity || ''
    };
  };

  SpaceAdapter.prototype.getChangeActions = function (ids) {
    var self = this;
    return BR.pool(ids, this.concurrency, function (id) {
      if (self._caCache && self._caCache[id]) return self._caCache[id];
      return self._req('GET', CA + '/' + id + '?$fields=members', undefined, { note: 'CA details' }).then(function (b) {
        var ca = members(b)[0] || {};
        self._remember(ca);
        return self._caCache && self._caCache[ca.id];
      }, function () { return null; });
    }).then(function (list) { return list.filter(Boolean); });
  };

  // Derived outputs (STEP, PDF, ...) attached to the items. They go stale when
  // the item changes. Drawings are a separate service (dsdrw) and are not
  // linked back to parts by a public "locate" call in R2023x.
  SpaceAdapter.prototype.getDocuments = function (ids) {
    var self = this, out = {};
    var derived = Promise.all(BR.chunk(ids, 20).map(function (batch) {
      var body = { referencedObject: batch.map(function (id) {
        return { source: '3DSpace', type: 'VPMReference', id: id, relativePath: 'resource/v1/dseng/dseng:EngItem/' + id };
      }) };
      return self._req('POST', '/resources/v1/modeler/dsdo/dsdo:DerivedOutputs/Locate', body, { note: batch.length + ' item(s)' }).then(function (b) {
        members(b).forEach(function (m) {
          var dos = [].concat(m.derivedOutputs || []);
          dos.forEach(function (d) {
            // The spec shows referencedObject both as an object and as an array.
            var ro = [].concat(d.referencedObject || [])[0];
            var refId = ro && (ro.id || ro.identifier);
            if (!refId) return;
            [].concat(d.derivedoutputfiles || []).forEach(function (f) {
              (out[refId] = out[refId] || []).push({
                id: (d.id || refId) + ':' + (f.id || f.filename), name: f.filename || f.id, kind: 'Derived output',
                state: 'RELEASED', revision: '', format: f.format || '', isSync: f.isSync !== false
              });
            });
          });
        });
      });
    })).then(function () { return true; }, function (err) { return err; });
    return Promise.all([derived, this._attachedDocs(ids, out)]).then(function (r) {
      // Only an error if neither source answered.
      if (r[0] !== true && r[1] !== true) throw r[0];
      return out;
    });
  };

  // Documents attached to the items (drawings, specifications, placeholder
  // derived outputs). Platforms link them in different ways, and one platform can
  // use both (a released part refuses new PLMDocConnection links but takes a
  // Reference Document), so every link type that answers is read.
  var DOC_RELS = ['PLMDocConnection', 'Reference Document'];
  SpaceAdapter.prototype._attachedDocs = function (ids, out) {
    var self = this, seen = {};
    if ((this._docRels && !this._docRels.length) || !ids.length) return Promise.resolve(this._docRels && !this._docRels.length ? new Error('no document service') : true);
    function fetch(id, rel) {
      return self._req('GET', '/resources/v1/modeler/documents/parentId/' + id + '?parentRelName=' + encodeURIComponent(rel), undefined, { note: 'documents' }).then(function (b) {
        ((b && b.data) || []).forEach(function (d) {
          if (seen[id + '|' + d.id]) return;
          seen[id + '|' + d.id] = true;
          var e = d.dataelements || {};
          // A document described as a derived output (the seeder's STEP/PDF placeholders
          // on platforms without CAD) is counted as one.
          var derived = /derived output/i.test(e.description || '');
          var ext = /\.(stp|step|pdf|jt|3dxml|igs|iges|stl)$/i.exec(e.title || '');
          (out[id] = out[id] || []).push({
            id: d.id, name: e.title || e.name || d.id,
            kind: derived ? 'Derived output' : /drw|drawing/i.test((e.title || '') + ' ' + (e.typeNLS || '')) ? 'Drawing' : (e.typeNLS || 'Document'),
            state: BR.normState(e.state), revision: e.revision || '',
            format: derived && ext ? ext[1].toUpperCase().replace('STP', 'STEP') : (e.fileExtension || ''), isSync: true
          });
        });
      });
    }
    // The first item is asked through every link type; the ones that answer are kept.
    function probe() {
      if (self._docRels) return Promise.resolve(false);
      return Promise.all(DOC_RELS.map(function (rel) {
        return fetch(ids[0], rel).then(function () { return rel; }, function () { return null; });
      })).then(function (r) { self._docRels = r.filter(Boolean); return true; });
    }
    return probe().then(function (probed) {
      if (!self._docRels.length) throw new Error('no document service');
      var jobs = [];
      (probed ? ids.slice(1) : ids).forEach(function (id) { self._docRels.forEach(function (rel) { jobs.push([id, rel]); }); });
      return BR.pool(jobs, self.concurrency, function (j) { return fetch(j[0], j[1]).catch(function () {}); });
    }).then(function () { return true; }, function (err) { return err; });
  };

  SpaceAdapter.prototype._proposed = function (p, spec) {
    var x = {
      where: { source: this.space, type: 'VPMReference', identifier: p.id, relativePath: ENG + '/' + p.id },
      target: p.target,
      why: BR.truncate(p.why, 250),
      whats: [{ what: 'Modify', why: BR.truncate(p.why, 250) }]
    };
    if (p.target === 'NewBranch') x.arguments = { duplicationString: spec.duplicationString || 'NEW-' };
    return x;
  };

  SpaceAdapter.prototype.createChangeAction = function (spec, onStep) {
    var self = this, ca;
    onStep = onStep || function () {};
    onStep({ key: 'create', text: 'Creating Change Action' });
    return this._req('POST', CA, { title: spec.title, description: spec.description, severity: spec.severity || 'Medium' }, { note: 'create' }).then(function (b) {
      ca = members(b)[0] || b;
      onStep({ key: 'create', done: true, text: 'Created ' + (ca.name || ca.id) + ' (' + (ca.state || 'Prepare') + ')' });
      var cestamp = ca.cestamp;
      var batches = BR.chunk(spec.proposed, 150);
      return batches.reduce(function (p, batch, i) {
        return p.then(function () {
          onStep({ key: 'add' + i, text: 'Adding ' + batch.length + ' proposed change(s)' });
          var list = batch.map(function (x) { return self._proposed(x, spec); });
          // The spec types "add" as an array of facets; some releases expect an
          // object. Try the documented form first, then the other one.
          return self._req('PATCH', CA + '/' + ca.id, { cestamp: cestamp, add: [{ proposedChanges: list }] }, { note: 'add proposed x' + list.length })
            .catch(function (err) {
              if (err.status !== 400) throw err;
              return self._req('PATCH', CA + '/' + ca.id, { cestamp: cestamp, add: { proposedChanges: list } }, { note: 'add proposed (object form)' });
            })
            .then(function (res) {
              var r = members(res)[0] || res || {};
              if (r.cestamp) cestamp = r.cestamp;
              onStep({ key: 'add' + i, done: true, text: 'Added ' + batch.length + ' proposed change(s)' });
            });
        });
      }, Promise.resolve());
    }).then(function () {
      self._caIndex = null;
      return { id: ca.id, name: ca.name || ca.id, state: ca.state || 'Prepare', proposedCount: spec.proposed.length };
    });
  };

  SpaceAdapter.prototype.resolveDrop = function (dropped) {
    var self = this;
    var ids = (dropped || []).filter(function (d) {
      return (!d.serviceId || /3dspace/i.test(d.serviceId)) && d.objectId;
    }).map(function (d) {
      if (!self.securityContext && d.contextId) self.securityContext = d.contextId;
      return d.objectId;
    });
    return Promise.resolve(ids);
  };

  SpaceAdapter.prototype.dragPayload = function (item) {
    return {
      protocol: '3DXContent', version: '1.1', source: 'BLASTRADIUS', widgetId: 'blast-radius',
      data: { items: [{ envId: this.platform.platformId || 'OnPremise', serviceId: '3DSpace', contextId: this.securityContext,
        objectId: item.id, objectType: 'VPMReference', displayName: item.name, displayType: item.type || 'Physical Product' }] }
    };
  };

  BR.SpaceAdapter = SpaceAdapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = BR;
})(typeof window !== 'undefined' ? window : globalThis);
