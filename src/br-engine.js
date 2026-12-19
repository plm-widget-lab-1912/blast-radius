/*
 * Blast Radius — impact engine.
 *
 * Two halves:
 *   1. collect()   async, talks to an adapter (demo data or 3DSpace) and builds
 *                  the where-used graph plus conflicts and documents.
 *   2. everything else is PURE: layout, ripple rules, summary, proposed changes,
 *                  report. No network, no DOM — so it is unit-tested in Node and
 *                  recomputed instantly when the user flips a toggle.
 *
 * Graph shape:
 *   { rootId,
 *     nodes:    { id: { id, name, title, revision, state, type, owner, modified, depth, truncated, extraParents } },
 *     edges:    [ { from: childId, to: parentId, qty, instances: [names] } ],
 *     parents:  { childId: [parentId] },
 *     children: { parentId: [childId] },
 *     topLevel: [ids],
 *     conflicts:{ id: [ { id, name, title, state, owner, severity, level } ] },
 *     docs:     { id: [ { id, name, kind, state, revision, format, isSync } ] },
 *     meta:     { maxDepth, closedIgnored, docsAvailable, conflictsAvailable, ms } }
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius || (typeof require === 'function' ? require('./br-core.js') : null);
  var E = BR.engine = {};

  // ---------------------------------------------------------------------------
  // 1. Collect
  // ---------------------------------------------------------------------------
  E.collect = function (adapter, rootId, opts) {
    opts = opts || {};
    var maxDepth = opts.maxDepth || 6;
    var concurrency = opts.concurrency || 4;
    var progress = opts.onProgress || function () {};
    var t0 = BR.now();

    var g = {
      rootId: rootId, nodes: {}, edges: [], parents: {}, children: {},
      topLevel: [], conflicts: {}, docs: {},
      meta: { maxDepth: maxDepth, closedIgnored: 0, docsAvailable: true, conflictsAvailable: true, ms: 0 }
    };

    function addEdge(childId, p) {
      g.edges.push({ from: childId, to: p.parentId, qty: p.qty || 1, instances: p.instances || [] });
      (g.parents[childId] = g.parents[childId] || []).push(p.parentId);
      (g.children[p.parentId] = g.children[p.parentId] || []).push(childId);
    }

    function placeholder(id, depth) {
      return { id: id, name: id, title: '(no read access)', revision: '?', state: 'UNKNOWN', type: '', depth: depth };
    }

    progress({ phase: 'item', text: 'Reading the changed item' });

    return adapter.getItems([rootId]).then(function (items) {
      if (!items || !items[0]) throw new Error('Item ' + rootId + ' was not found or you cannot read it.');
      g.nodes[rootId] = Object.assign({}, items[0], { depth: 0 });

      // Breadth-first walk UP the structure (where-used), one level at a time.
      function level(frontier, depth) {
        if (!frontier.length) return Promise.resolve();
        progress({ phase: 'where-used', text: 'Where-used, level ' + depth + ' (' + frontier.length + ' item' + (frontier.length > 1 ? 's' : '') + ')' });
        return BR.pool(frontier, concurrency, function (id) { return adapter.getParents(id); }).then(function (results) {
          // Past the depth limit we only ask to know whether there is MORE above,
          // so the UI can say "3 more levels hidden" instead of lying about the top.
          if (depth > maxDepth) {
            frontier.forEach(function (id, k) {
              var hidden = 0;
              (results[k] || []).forEach(function (p) {
                // A parent we already have (reached by a shorter path) is not hidden.
                if (g.nodes[p.parentId]) {
                  if ((g.parents[id] || []).indexOf(p.parentId) < 0) addEdge(id, p);
                } else hidden++;
              });
              if (hidden) { g.nodes[id].truncated = true; g.nodes[id].extraParents = hidden; }
            });
            return;
          }
          var newIds = [];
          frontier.forEach(function (childId, k) {
            (results[k] || []).forEach(function (p) {
              if (p.parentId === childId) return; // defensive: no self loops
              var dup = (g.parents[childId] || []).indexOf(p.parentId) >= 0;
              if (dup) return;
              addEdge(childId, p);
              if (!g.nodes[p.parentId] && newIds.indexOf(p.parentId) < 0) newIds.push(p.parentId);
            });
          });
          if (!newIds.length) return;
          return adapter.getItems(newIds).then(function (parents) {
            (parents || []).forEach(function (it) { if (it && !g.nodes[it.id]) g.nodes[it.id] = Object.assign({}, it, { depth: depth }); });
            newIds.forEach(function (id) { if (!g.nodes[id]) g.nodes[id] = placeholder(id, depth); });
            return level(newIds, depth + 1);
          });
        });
      }
      return level([rootId], 1);
    }).then(function () {
      g.topLevel = Object.keys(g.nodes).filter(function (id) {
        return !(g.parents[id] && g.parents[id].length) && !g.nodes[id].truncated && id !== rootId;
      });
      if (!g.topLevel.length && !g.nodes[rootId].truncated && !(g.parents[rootId] || []).length) g.topLevel = [rootId];

      var ids = Object.keys(g.nodes);
      progress({ phase: 'conflicts', text: 'Checking open Change Actions on ' + ids.length + ' items' });
      return adapter.getChangeControl(ids).then(function (control) {
        var caIds = BR.unique([].concat.apply([], ids.map(function (id) { return control[id] || []; })));
        return (caIds.length ? adapter.getChangeActions(caIds) : Promise.resolve([])).then(function (cas) {
          var byId = {};
          (cas || []).forEach(function (ca) { byId[ca.id] = ca; });
          var closed = {};
          ids.forEach(function (id) {
            var list = [];
            (control[id] || []).forEach(function (caId) {
              var ca = byId[caId];
              if (!ca) return;
              if (!BR.caIsOpen(ca)) { closed[caId] = true; return; }
              list.push(Object.assign({}, ca, { level: BR.caLevel(ca) }));
            });
            if (list.length) g.conflicts[id] = list;
          });
          g.meta.closedIgnored = Object.keys(closed).length;
        });
      }).catch(function (err) {
        // Conflict detection is best effort: the impact graph is still valid.
        g.meta.conflictsAvailable = false;
        g.meta.conflictsError = err && err.message;
      }).then(function () {
        progress({ phase: 'docs', text: 'Finding drawings and derived outputs' });
        return adapter.getDocuments(ids).then(function (docs) { g.docs = docs || {}; }).catch(function (err) {
          g.meta.docsAvailable = false;
          g.meta.docsError = err && err.message;
        });
      });
    }).then(function () {
      g.meta.ms = Math.round(BR.now() - t0);
      return g;
    });
  };

  // ---------------------------------------------------------------------------
  // 2. Topology helpers
  // ---------------------------------------------------------------------------
  // Order nodes so every child comes before its parents (Kahn's algorithm on
  // child -> parent edges). The root has no children inside the graph.
  E.topoOrder = function (g) {
    var indeg = {}, ids = Object.keys(g.nodes), order = [], queue = [];
    ids.forEach(function (id) { indeg[id] = (g.children[id] || []).filter(function (c) { return g.nodes[c]; }).length; });
    ids.forEach(function (id) { if (indeg[id] === 0) queue.push(id); });
    // Root first for stable output.
    queue.sort(function (a, b) { return a === g.rootId ? -1 : b === g.rootId ? 1 : 0; });
    while (queue.length) {
      var n = queue.shift();
      order.push(n);
      (g.parents[n] || []).forEach(function (p) {
        if (!(p in indeg)) return;
        indeg[p]--;
        if (indeg[p] === 0) queue.push(p);
      });
    }
    // A cycle should be impossible in a product structure; if data is broken,
    // append the rest instead of hanging.
    if (order.length < ids.length) ids.forEach(function (id) { if (order.indexOf(id) < 0) order.push(id); });
    return order;
  };

  // Column = longest path from the root, so every parent sits to the right of
  // all of its children even when one assembly uses the part at two depths.
  E.layers = function (g) {
    var layer = {};
    E.topoOrder(g).forEach(function (id) {
      if (layer[id] == null) layer[id] = 0;
      (g.parents[id] || []).forEach(function (p) {
        layer[p] = Math.max(layer[p] == null ? 0 : layer[p], layer[id] + 1);
      });
    });
    return layer;
  };

  // ---------------------------------------------------------------------------
  // 3. Layout (layered, left -> right: changed item to top-level products)
  // ---------------------------------------------------------------------------
  E.layout = function (g, o) {
    o = Object.assign({ nodeW: 184, nodeH: 60, colGap: 88, rowGap: 20, pad: 24 }, o || {});
    var layer = E.layers(g);
    var cols = [];
    Object.keys(layer).forEach(function (id) { (cols[layer[id]] = cols[layer[id]] || []).push(id); });
    cols = cols.map(function (c) { return (c || []).sort(function (a, b) { return String(g.nodes[a].name).localeCompare(String(g.nodes[b].name)); }); });

    // Barycenter sweeps to reduce edge crossings.
    function index() { var ix = {}; cols.forEach(function (c) { c.forEach(function (id, i) { ix[id] = i / Math.max(1, c.length - 1); }); }); return ix; }
    function bary(list, ix) {
      if (!list || !list.length) return null;
      var s = 0, n = 0;
      list.forEach(function (x) { if (ix[x] != null) { s += ix[x]; n++; } });
      return n ? s / n : null;
    }
    for (var pass = 0; pass < 6; pass++) {
      var ix = index();
      var down = pass % 2 === 0;
      var range = [];
      for (var c = 1; c < cols.length; c++) range.push(c);
      if (!down) range = range.reverse().map(function (c) { return c - 1; }).filter(function (c) { return c >= 0; });
      range.forEach(function (ci) {
        var keyed = cols[ci].map(function (id, i) {
          var b = down ? bary(g.children[id], ix) : bary(g.parents[id], ix);
          return { id: id, k: b == null ? i / Math.max(1, cols[ci].length - 1) : b, i: i };
        });
        keyed.sort(function (a, b) { return a.k - b.k || a.i - b.i; });
        cols[ci] = keyed.map(function (x) { return x.id; });
        ix = index();
      });
    }

    var maxRows = Math.max.apply(null, cols.map(function (c) { return c.length; }).concat([1]));
    var colH = maxRows * (o.nodeH + o.rowGap) - o.rowGap;
    var pos = {};
    cols.forEach(function (c, ci) {
      var h = c.length * (o.nodeH + o.rowGap) - o.rowGap;
      var top = o.pad + 28 + (colH - h) / 2;
      c.forEach(function (id, ri) {
        pos[id] = { x: o.pad + ci * (o.nodeW + o.colGap), y: top + ri * (o.nodeH + o.rowGap), layer: ci };
      });
    });

    var edges = g.edges.filter(function (e) { return pos[e.from] && pos[e.to]; }).map(function (e) {
      var a = pos[e.from], b = pos[e.to];
      var x1 = a.x + o.nodeW, y1 = a.y + o.nodeH / 2, x2 = b.x, y2 = b.y + o.nodeH / 2;
      var dx = Math.max(40, (x2 - x1) / 2);
      return {
        from: e.from, to: e.to, qty: e.qty,
        d: 'M' + x1 + ',' + y1 + ' C' + (x1 + dx) + ',' + y1 + ' ' + (x2 - dx) + ',' + y2 + ' ' + x2 + ',' + y2,
        lx: x1 + 16, ly: y1 - 6
      };
    });

    return {
      pos: pos, edges: edges, cols: cols, opts: o,
      width: o.pad * 2 + cols.length * o.nodeW + (cols.length - 1) * o.colGap,
      height: o.pad * 2 + 28 + colH
    };
  };

  // ---------------------------------------------------------------------------
  // 4. Ripple rules (form-fit-function / interchangeability)
  // ---------------------------------------------------------------------------
  // opts.interchangeable  true  -> the changed item stays interchangeable: it
  //                                gets a new revision, parents keep using it.
  //                       false -> parents must be updated to take the new item,
  //                                and that update climbs until interchangeability
  //                                is restored (a "firewall") or the top is reached.
  // opts.policy           'revise' -> keep part numbers, bump revisions
  //                       'newpn'  -> non-interchangeable items get a NEW part number
  // opts.firewalls        { id: true } -> "interchangeable at this level": the item
  //                                is updated but its own parents are not.
  E.actionFor = function (node, releasedAction) {
    switch (node.state) {
      case 'RELEASED': return releasedAction;
      case 'OBSOLETE': return 'blocked';
      default: return 'modify'; // Private, In Work, Frozen (demote first), Unknown
    }
  };

  E.ripple = function (g, opts) {
    opts = opts || {};
    var interchangeable = !!opts.interchangeable;
    var policy = opts.policy === 'newpn' ? 'newpn' : 'revise';
    var firewalls = opts.firewalls || {};
    var act = {}, reason = {}, propagating = {};
    var root = g.nodes[g.rootId];
    var name = function (id) { return (g.nodes[id] && g.nodes[id].name) || id; };

    var rootRel = (!interchangeable && policy === 'newpn' && !firewalls[g.rootId]) ? 'supersede' : 'revise';
    act[root.id] = E.actionFor(root, rootRel);
    reason[root.id] = 'Originating change' + (interchangeable ? ' (interchangeable: form, fit and function kept)' : ' (not interchangeable)');
    if (root.state === 'FROZEN') reason[root.id] += '. Frozen: demote to In Work first.';
    if (act[root.id] === 'blocked') reason[root.id] = 'Obsolete items cannot be changed. Pick its replacement instead.';
    if (!interchangeable && !firewalls[g.rootId] && BR.isChange(act[root.id])) propagating[root.id] = true;

    E.topoOrder(g).forEach(function (id) {
      if (id === g.rootId) return;
      var n = g.nodes[id];
      var kids = (g.children[id] || []).filter(function (k) { return g.nodes[k]; });
      var hot = kids.filter(function (k) { return propagating[k]; });
      if (hot.length) {
        var fw = !!firewalls[id];
        act[id] = E.actionFor(n, (policy === 'newpn' && !fw) ? 'supersede' : 'revise');
        reason[id] = 'Must take the new ' + hot.map(name).join(', ');
        if (fw) reason[id] += '. Interchangeable at this level, so the ripple stops here.';
        if (n.state === 'FROZEN') reason[id] += '. Frozen: demote to In Work first.';
        if (act[id] === 'blocked') reason[id] = 'Obsolete but still uses the changed item. Resolve before releasing.';
        if (!fw && BR.isChange(act[id])) propagating[id] = true;
      } else {
        act[id] = 'review';
        var changedKids = kids.filter(function (k) { return BR.isChange(act[k]); });
        reason[id] = changedKids.length
          ? 'Uses ' + changedKids.map(name).join(', ') + '. Interchangeable change, so no update needed.'
          : 'Affected indirectly through a lower assembly.';
      }
    });

    var docActions = {};
    Object.keys(g.docs || {}).forEach(function (id) {
      if (!BR.isChange(act[id])) return;
      (g.docs[id] || []).forEach(function (d) {
        docActions[d.id] = d.kind === 'Derived output' ? 'regenerate' : (d.state === 'RELEASED' ? 'revise' : 'update');
      });
    });

    return { act: act, reason: reason, propagating: propagating, docActions: docActions };
  };

  // ---------------------------------------------------------------------------
  // 5. Summary and risk score
  // ---------------------------------------------------------------------------
  E.summarize = function (g, r) {
    var s = { total: 0, topLevel: g.topLevel.length, revise: 0, supersede: 0, modify: 0, review: 0, blocked: 0,
      releasedTouched: 0, docs: 0, high: 0, medium: 0, info: 0, truncated: 0, conflictItems: 0 };
    Object.keys(g.nodes).forEach(function (id) {
      var a = r.act[id];
      s.total++;
      s[a] = (s[a] || 0) + 1;
      if (BR.isChange(a) && g.nodes[id].state === 'RELEASED') s.releasedTouched++;
      if (g.nodes[id].truncated) s.truncated++;
      var cs = g.conflicts[id] || [];
      if (cs.length) s.conflictItems++;
      cs.forEach(function (c) {
        if (!BR.isChange(a)) s.info++;
        else if (c.level === 'high') s.high++;
        else s.medium++;
      });
    });
    s.docs = Object.keys(r.docActions).length;
    s.changes = s.revise + s.supersede + s.modify;
    // Transparent, deliberately simple weighting. Shown in the UI tooltip so
    // nobody mistakes it for a validated model.
    var raw = s.releasedTouched * 6 + s.topLevel * 5 + s.supersede * 4 + s.high * 15 + s.medium * 6
      + s.docs * 1.5 + s.blocked * 20 + s.truncated * 5;
    // Saturating curve: big changes approach 100 without slamming into it, so
    // a stop point or an interchangeable decision still visibly lowers the score.
    s.riskPoints = Math.round(raw * 10) / 10;
    s.risk = Math.round(100 * (1 - Math.exp(-raw / 60)));
    s.riskLabel = s.risk >= 70 ? 'High' : s.risk >= 40 ? 'Medium' : 'Low';
    s.riskFormula = 'points = released items changed x6 + top-level products x5 + new part numbers x4 + active collisions x15 + draft collisions x6 + documents x1.5 + blocked x20 + hidden levels x5; score = 100 x (1 - e^(-points/60))';
    return s;
  };

  // ---------------------------------------------------------------------------
  // 6. Proposed changes for the Change Action (dslc proposedChanges input)
  // ---------------------------------------------------------------------------
  E.TARGET = { revise: 'NewVersion', supersede: 'NewBranch', modify: 'CurrentVersion' };

  E.proposedChanges = function (g, r) {
    return E.topoOrder(g).filter(function (id) { return BR.isChange(r.act[id]); }).map(function (id) {
      var n = g.nodes[id];
      return {
        id: id, name: n.name, title: n.title, revision: n.revision, state: n.state, type: n.type,
        action: r.act[id], target: E.TARGET[r.act[id]], what: 'Modify', why: r.reason[id], include: true
      };
    });
  };

  // ---------------------------------------------------------------------------
  // 7. Plain-text impact report (CA description, clipboard, CSV)
  // ---------------------------------------------------------------------------
  E.report = function (g, r, s, opts) {
    opts = opts || {};
    var root = g.nodes[g.rootId];
    var L = [];
    L.push('IMPACT ANALYSIS: ' + root.name + ' rev ' + root.revision + ' (' + BR.stateLabel(root.state) + ')' + (root.title ? ' - ' + root.title : ''));
    L.push('Change is ' + (opts.interchangeable ? 'INTERCHANGEABLE' : 'NOT interchangeable') + '; policy: ' + (opts.policy === 'newpn' ? 'new part number' : 'revise'));
    L.push('Risk ' + s.risk + '/100 (' + s.riskLabel + '). ' + s.total + ' items in blast radius, ' + s.topLevel + ' top-level product(s).');
    L.push('To change: ' + s.revise + ' revise, ' + s.supersede + ' new P/N, ' + s.modify + ' modify. Documents to update: ' + s.docs + '.');
    L.push('');
    L.push('PROPOSED CHANGES');
    E.proposedChanges(g, r).forEach(function (p) {
      L.push('- ' + p.name + ' rev ' + p.revision + ' [' + BR.stateLabel(p.state) + '] -> ' + BR.ACTIONS[p.action].verb + ': ' + p.why);
    });
    var conf = [];
    Object.keys(g.conflicts).forEach(function (id) {
      g.conflicts[id].forEach(function (c) { conf.push('- ' + g.nodes[id].name + ' is already in ' + c.name + ' (' + c.state + ', owner ' + (c.owner || '?') + ')' + (c.title ? ': ' + c.title : '')); });
    });
    if (conf.length) { L.push(''); L.push('COLLISIONS WITH OPEN CHANGE ACTIONS'); L = L.concat(conf); }
    var tops = g.topLevel.map(function (id) { return g.nodes[id].name + (g.nodes[id].title ? ' (' + g.nodes[id].title + ')' : ''); });
    if (tops.length) { L.push(''); L.push('TOP-LEVEL PRODUCTS AFFECTED'); tops.forEach(function (t) { L.push('- ' + t); }); }
    L.push('');
    L.push('Generated by Blast Radius ' + BR.version + (opts.user ? ' for ' + opts.user : '') + ' on ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
    return L.join('\n');
  };

  E.csv = function (g, r) {
    var esc = function (v) { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var rows = [['Item', 'Title', 'Revision', 'Maturity', 'Level', 'Action', 'Reason', 'Open Change Actions', 'Documents']];
    var layer = E.layers(g);
    E.topoOrder(g).forEach(function (id) {
      var n = g.nodes[id];
      rows.push([n.name, n.title, n.revision, BR.stateLabel(n.state), layer[id], BR.ACTIONS[r.act[id]].label, r.reason[id],
        (g.conflicts[id] || []).map(function (c) { return c.name + ' (' + c.state + ')'; }).join('; '),
        (g.docs[id] || []).map(function (d) { return d.name; }).join('; ')]);
    });
    return rows.map(function (row) { return row.map(esc).join(','); }).join('\r\n');
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = BR;
})(typeof window !== 'undefined' ? window : globalThis);
