/*
 * Blast Radius — Vue 3 user interface.
 *
 * Plain Vue global build (window.Vue) with string templates: no bundler, no
 * single-file components, so the widget can be hosted as static files.
 * State lives in one reactive store; the impact logic lives in br-engine.js.
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius;
  var html = BR.html;

  BR.createUI = function (Vue, ctx) {
    var reactive = Vue.reactive, computed = Vue.computed, ref = Vue.ref, watch = Vue.watch,
      onMounted = Vue.onMounted, onBeforeUnmount = Vue.onBeforeUnmount, nextTick = Vue.nextTick, markRaw = Vue.markRaw;
    var P = ctx.platform;
    var E = BR.engine;
    var adapter = null;

    // ------------------------------------------------------------------ state
    var store = reactive({
      phase: 'init',               // init | ready | loading | done
      mode: null,                  // demo | live
      sourceDetail: '',
      user: '',
      contexts: [], securityContext: '',
      banner: null,
      query: '', searchResults: [], searching: false, searchOpen: false, searchedFor: '', lastExternalSearch: '',
      graph: null,
      opts: { maxDepth: parseInt(P.prefs.get('maxDepth') || '6', 10), interchangeable: false, policy: P.prefs.get('revisionPolicy') === 'newpn' ? 'newpn' : 'revise' },
      firewalls: {},
      selectedId: null, hoverId: null,
      progress: '',
      trace: [], traceOpen: false, callCount: 0, runCalls: 0,
      toasts: [],
      dropActive: false,
      ca: { open: false, title: '', description: '', severity: 'Medium', rows: [], creating: false, steps: [], error: '', created: null }
    });

    var ripple = computed(function () {
      if (!store.graph) return null;
      return E.ripple(store.graph, {
        interchangeable: store.opts.interchangeable,
        policy: store.opts.policy,
        firewalls: Object.assign({}, store.firewalls)
      });
    });
    var summary = computed(function () { return store.graph && ripple.value ? E.summarize(store.graph, ripple.value) : null; });
    var layout = computed(function () { return store.graph ? E.layout(store.graph) : null; });


    // ---------------------------------------------------------------- helpers
    function trace(e) {
      e.key = BR.uid();
      e.time = new Date().toLocaleTimeString();
      store.trace.unshift(e);
      if (store.trace.length > 300) store.trace.length = 300;
      store.callCount++;
    }

    function toast(text, kind, ms) {
      var t = { id: BR.uid(), text: text, kind: kind || 'info' };
      store.toasts.push(t);
      setTimeout(function () {
        var i = store.toasts.indexOf(t);
        if (i >= 0) store.toasts.splice(i, 1);
      }, ms || (kind === 'error' ? 8000 : 4500));
    }

    function related(g, id) {
      var set = {}, stack = [id];
      set[id] = true;
      while (stack.length) { var x = stack.pop(); (g.parents[x] || []).forEach(function (p) { if (!set[p]) { set[p] = true; stack.push(p); } }); }
      stack = [id];
      while (stack.length) { var y = stack.pop(); (g.children[y] || []).forEach(function (c) { if (!set[c]) { set[c] = true; stack.push(c); } }); }
      return set;
    }

    function copyText(text) {
      var doc = P.doc;
      function fallback() {
        var ta = doc.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        doc.body.appendChild(ta); ta.select();
        var ok = false;
        try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
        doc.body.removeChild(ta);
        return ok;
      }
      var nav = P.win.navigator;
      if (nav && nav.clipboard && nav.clipboard.writeText) {
        return nav.clipboard.writeText(text).then(function () { return true; }, function () { return fallback(); });
      }
      return Promise.resolve(fallback());
    }

    // ---------------------------------------------------------------- actions
    function start() {
      var want = String(P.prefs.get('dataSource') || 'auto').toLowerCase();
      store.phase = 'init';
      return P.getUser().then(function (u) {
        if (u) store.user = u.name;
        if (want === 'demo' || !P.inDashboard) {
          if (!P.inDashboard) store.banner = { kind: 'info', text: 'Standalone mode: running outside 3DDashboard on demo data.' };
          return startDemo();
        }
        var live = new BR.SpaceAdapter({ platform: P, trace: trace, prefs: P.prefs });
        return live.init().then(function (info) {
          adapter = markRaw(live);
          store.mode = 'live';
          store.sourceDetail = info.detail;
          store.contexts = info.contexts;
          store.securityContext = info.securityContext;
          if (info.user) store.user = info.user;
          store.phase = 'ready';
        }, function (err) {
          if (err.code === 'NO_3DSPACE') {
            store.banner = { kind: 'info', text: 'This platform has no 3DSpace service, so there is no engineering data to read. Blast Radius is running on its built-in demo data. The widget itself is live: preferences, user, drag and drop and dashboard search all use the platform.' };
          } else {
            store.banner = { kind: want === 'live' ? 'error' : 'warn', text: 'Could not connect to 3DSpace (' + (err.detail || err.message) + '). Running on demo data.' };
          }
          return startDemo();
        });
      });
    }

    function startDemo() {
      var demo = new BR.DemoAdapter({ trace: trace, prefs: P.prefs, user: store.user || 'You' });
      return demo.init().then(function (info) {
        adapter = markRaw(demo);
        store.mode = 'demo';
        store.sourceDetail = info.detail;
        store.phase = 'ready';
      });
    }

    function analyze(id) {
      if (!adapter || !id) return Promise.resolve();
      var before = store.callCount;
      store.phase = 'loading';
      store.progress = 'Starting';
      store.selectedId = null;
      store.hoverId = null;
      store.firewalls = {};
      store.searchOpen = false;
      return E.collect(adapter, id, {
        maxDepth: store.opts.maxDepth,
        onProgress: function (p) { store.progress = p.text; }
      }).then(function (g) {
        store.graph = markRaw(g);
        store.runCalls = store.callCount - before;
        store.phase = 'done';
        P.prefs.set('lastRoot', id);
        P.setTitle('Blast Radius: ' + g.nodes[id].name);
      }, function (err) {
        store.phase = store.graph ? 'done' : 'ready';
        toast(err.detail || err.message || String(err), 'error');
      });
    }

    function reanalyze() { if (store.graph) return analyze(store.graph.rootId); }

    function home() {
      store.graph = null; store.selectedId = null; store.phase = 'ready'; store.query = '';
      P.setTitle('Blast Radius');
    }

    var searchTimer = null, skipWatch = false;
    function runSearch(text) {
      text = String(text != null ? text : store.query).trim();
      if (!text || !adapter) return;
      clearTimeout(searchTimer);
      store.searching = true; store.searchOpen = true;
      return adapter.search(text).then(function (res) {
        if (String(store.query).trim() !== text && text !== store.lastExternalSearch) return;
        store.searchResults = res; store.searchedFor = text;
      }, function (err) { toast('Search failed: ' + (err.detail || err.message), 'error'); })
        .then(function () { store.searching = false; });
    }

    watch(function () { return store.query; }, function (q) {
      if (skipWatch) { skipWatch = false; return; }
      clearTimeout(searchTimer);
      if (String(q).trim().length < 2) { store.searchResults = []; store.searchedFor = ''; return; }
      searchTimer = setTimeout(function () { runSearch(q); }, store.mode === 'live' ? 500 : 250);
    });

    function pick(it) {
      skipWatch = true;
      store.query = it.name;
      store.searchOpen = false;
      analyze(it.id);
    }

    function onDrop(drop) {
      if (!adapter) return;
      var items = (drop && drop.items) || [];
      if (!items.length) return;
      adapter.resolveDrop(items).then(function (ids) {
        if (ids.length) {
          if (ids.length > 1) toast('Analysing the first of ' + ids.length + ' dropped items.', 'info');
          return analyze(ids[0]);
        }
        var d = items[0];
        var what = (d.displayName || d.objectId || 'item') + (d.displayType ? ' (' + d.displayType + ')' : '');
        if (store.mode === 'demo') {
          toast('Received ' + what + (drop.source && drop.source !== 'text' ? ' from ' + drop.source : '') + ' through platform drag and drop. This platform has no engineering items, so pick a demo scenario or a demo part name.', 'info', 7000);
        } else {
          toast(what + ' is not an engineering item from 3DSpace.', 'warn');
        }
      });
    }

    function select(id) { store.selectedId = store.selectedId === id ? null : id; }

    function toggleFirewall(id) {
      if (store.firewalls[id]) delete store.firewalls[id];
      else store.firewalls[id] = true;
    }

    function openCA() {
      var g = store.graph, r = ripple.value, s = summary.value;
      if (!g || !s) return;
      var rootNode = g.nodes[g.rootId];
      store.ca.rows = E.proposedChanges(g, r);
      store.ca.title = BR.truncate('Change ' + rootNode.name + ': impact on ' + s.topLevel + ' product' + (s.topLevel === 1 ? '' : 's'), 120);
      store.ca.description = E.report(g, r, s, { interchangeable: store.opts.interchangeable, policy: store.opts.policy, user: store.user });
      store.ca.severity = s.riskLabel;
      store.ca.steps = []; store.ca.error = ''; store.ca.created = null; store.ca.creating = false;
      store.ca.open = true;
    }

    function closeCA() { if (!store.ca.creating) store.ca.open = false; }

    function createCA() {
      var rows = store.ca.rows.filter(function (r) { return r.include; }).map(function (r) { return Object.assign({}, r); });
      if (!rows.length || !adapter) return;
      store.ca.creating = true; store.ca.error = ''; store.ca.steps = [];
      return adapter.createChangeAction({
        title: store.ca.title.trim(), description: store.ca.description, severity: store.ca.severity, proposed: rows
      }, function (step) {
        var ex = store.ca.steps.filter(function (s) { return s.key === step.key; })[0];
        if (ex) Object.assign(ex, step); else store.ca.steps.push(Object.assign({}, step));
      }).then(function (res) {
        store.ca.created = res;
        toast(res.name + ' created with ' + res.proposedCount + ' proposed changes', 'ok');
      }, function (err) {
        store.ca.error = 'Could not create the Change Action: ' + (err.detail || err.message);
      }).then(function () { store.ca.creating = false; });
    }

    function copyReport() {
      var g = store.graph;
      if (!g) return;
      copyText(E.report(g, ripple.value, summary.value, { interchangeable: store.opts.interchangeable, policy: store.opts.policy, user: store.user }))
        .then(function (ok) { toast(ok ? 'Impact report copied to the clipboard' : 'Copy blocked by the browser', ok ? 'ok' : 'warn'); });
    }

    function downloadCsv() {
      var g = store.graph;
      if (!g) return;
      var blob = new Blob(['\ufeff' + E.csv(g, ripple.value)], { type: 'text/csv;charset=utf-8' });
      var a = P.doc.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'blast-radius-' + g.nodes[g.rootId].name.replace(/[^\w.-]+/g, '_') + '.csv';
      P.doc.body.appendChild(a); a.click(); P.doc.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }

    function resetDemo() {
      if (adapter && adapter.resetDemo) adapter.resetDemo();
      toast('Demo reset: Change Actions you created were removed', 'ok');
      reanalyze();
    }

    function changeContext() {
      if (adapter && adapter.setContext) adapter.setContext(store.securityContext);
      toast('Security context changed', 'ok');
      reanalyze();
    }

    watch(function () { return store.opts.maxDepth; }, function (d) { P.prefs.set('maxDepth', String(d)); });
    watch(function () { return store.opts.policy; }, function (p) { P.prefs.set('revisionPolicy', p); });

    var api = {
      store: store, ripple: ripple, summary: summary, layout: layout,
      analyze: analyze, reanalyze: reanalyze, runSearch: runSearch, pick: pick, select: select,
      toggleFirewall: toggleFirewall, openCA: openCA, closeCA: closeCA, createCA: createCA,
      copyReport: copyReport, downloadCsv: downloadCsv, resetDemo: resetDemo, changeContext: changeContext,
      home: home, ACT: BR.ACTIONS, stateLabel: BR.stateLabel, version: BR.version,
      scenarios: BR.demoData ? BR.demoData.scenarios : []
    };
    function expose() { return api; }

    // ------------------------------------------------------------- components
    var BrEmpty = {
      setup: expose,
      template: html`
<div class="br-empty">
  <div class="br-target" :class="{ active: store.dropActive }">
    <svg class="br-rings" viewBox="0 0 200 200" aria-hidden="true">
      <circle cx="100" cy="100" r="94" class="r4" /><circle cx="100" cy="100" r="70" class="r3" />
      <circle cx="100" cy="100" r="46" class="r2" /><circle cx="100" cy="100" r="20" class="r1" />
    </svg>
    <div class="br-target-text">
      <b>Drop an engineering item here</b>
      <span>from Search, a product structure or any 3DEXPERIENCE app, or search above. Blast Radius walks where-used up to every top-level product, flags collisions with open Change Actions and drafts the Change Action for you.</span>
    </div>
  </div>
  <div v-if="store.mode === 'demo'" class="br-scen">
    <div class="br-scen-title">Start with a demo scenario</div>
    <div class="br-scen-list">
      <button v-for="s in scenarios" :key="s.id" class="br-scen-card" @click="analyze(s.id)">
        <span class="br-scen-id">{{ s.id }}</span>
        <span class="br-scen-h">{{ s.headline }}</span>
        <span class="br-scen-t">{{ s.text }}</span>
      </button>
    </div>
  </div>
  <div v-if="store.mode === 'live'" class="br-muted br-center">Connected to {{ store.sourceDetail }}<template v-if="store.user"> as {{ store.user }}</template>.</div>
  <div v-if="!store.mode" class="br-muted br-center">Connecting to the platform...</div>
</div>`
    };

    var BrGraph = {
      setup: function () {
        var wrap = ref(null);
        var view = reactive({ x: 0, y: 0, k: 1 });
        var drag = null, ro = null, userMoved = false;

        function fit() {
          var el = wrap.value, L = layout.value;
          if (!el || !L) return;
          var w = el.clientWidth, h = el.clientHeight;
          if (!w || !h) return;
          var k = Math.min(1.1, Math.max(0.3, Math.min((w - 32) / L.width, (h - 56) / L.height)));
          view.k = k;
          view.x = Math.max(8, (w - L.width * k) / 2);
          view.y = Math.max(4, (h - 40 - L.height * k) / 2);
          userMoved = false;
        }
        function zoom(f, cx, cy) {
          var el = wrap.value;
          if (!el) return;
          if (cx == null) { cx = el.clientWidth / 2; cy = el.clientHeight / 2; }
          var k2 = Math.min(2.5, Math.max(0.2, view.k * f));
          view.x = cx - (cx - view.x) * (k2 / view.k);
          view.y = cy - (cy - view.y) * (k2 / view.k);
          view.k = k2;
          userMoved = true;
        }
        function onWheel(e) {
          var r = wrap.value.getBoundingClientRect();
          zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
        }
        function onDown(e) {
          if (e.button !== 0 || (e.target.closest && e.target.closest('.br-node, .br-zoom, .br-legend'))) return;
          drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
        }
        function onMove(e) {
          if (!drag) return;
          var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; userMoved = true; }
          view.x = drag.vx + dx; view.y = drag.vy + dy;
        }
        function onUp() {
          if (drag && !drag.moved) store.selectedId = null;
          drag = null;
        }

        onMounted(function () {
          nextTick(fit);
          if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(function () { if (!userMoved) fit(); });
            ro.observe(wrap.value);
          }
        });
        onBeforeUnmount(function () { if (ro) ro.disconnect(); });
        watch(layout, function () { nextTick(fit); });

        var focus = computed(function () {
          var id = store.hoverId || store.selectedId;
          return id && store.graph ? related(store.graph, id) : null;
        });

        var nodes = computed(function () {
          var L = layout.value, R = ripple.value, g = store.graph;
          if (!L || !R) return [];
          var f = focus.value;
          return Object.keys(L.pos).map(function (id) {
            var n = g.nodes[id], p = L.pos[id], a = R.act[id] || 'review';
            var conf = g.conflicts[id] || [];
            var short = BR.ACTIONS[a].short;
            return {
              id: id, n: n, x: p.x, y: p.y, layer: p.layer, act: a, short: short,
              badgeW: Math.round(12 + short.length * 6.4),
              conf: conf.length,
              confLevel: conf.some(function (c) { return c.level === 'high'; }) ? 'high' : 'medium',
              docs: (g.docs[id] || []).length,
              fw: !!store.firewalls[id], root: id === g.rootId,
              name: BR.truncate(n.name, 21), title: BR.truncate(n.title, 27),
              meta: 'Rev ' + (n.revision || '?') + '  \u00b7  ' + BR.stateLabel(n.state),
              truncated: !!n.truncated, extra: n.extraParents || 0,
              dim: !!(f && !f[id])
            };
          });
        });

        var edges = computed(function () {
          var L = layout.value, R = ripple.value;
          if (!L || !R) return [];
          var f = focus.value;
          return L.edges.map(function (e) {
            return Object.assign({}, e, {
              key: e.from + '>' + e.to,
              hot: !!R.propagating[e.from] && BR.isChange(R.act[e.to]),
              dim: !!(f && !(f[e.from] && f[e.to]))
            });
          });
        });

        var cols = computed(function () {
          var L = layout.value;
          if (!L) return [];
          var o = L.opts, last = L.cols.length - 1;
          return L.cols.map(function (c, i) {
            return { key: i, x: o.pad + i * (o.nodeW + o.colGap) + o.nodeW / 2,
              label: i === 0 ? 'CHANGED ITEM' : (i === last ? 'TOP LEVEL' : 'LEVEL ' + i) };
          });
        });

        return Object.assign({ wrap: wrap, view: view, fit: fit, zoom: zoom, onWheel: onWheel, onDown: onDown, onMove: onMove, onUp: onUp,
          nodes: nodes, edges: edges, cols: cols, W: 184, H: 60 }, api);
      },
      template: html`
<div class="br-graph" ref="wrap" @wheel.prevent="onWheel" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointerleave="onUp">
  <svg class="br-svg" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="br-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" class="br-arrow" /></marker>
      <marker id="br-arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" class="br-arrow hot" /></marker>
    </defs>
    <g :transform="'translate(' + view.x + ',' + view.y + ') scale(' + view.k + ')'">
      <text v-for="c in cols" :key="'c' + c.key" class="br-col-label" :x="c.x" :y="layout.opts.pad + 6" text-anchor="middle">{{ c.label }}</text>
      <path v-for="e in edges" :key="e.key" :d="e.d" class="br-edge" :class="{ hot: e.hot, dim: e.dim }" :marker-end="e.hot ? 'url(#br-arrow-hot)' : 'url(#br-arrow)'" />
      <text v-for="e in edges" :key="'q' + e.key" v-show="e.qty > 1" class="br-qty" :class="{ dim: e.dim }" :x="e.lx" :y="e.ly">x{{ e.qty }}</text>
      <g v-for="n in nodes" :key="n.id" class="br-node" :class="['a-' + n.act, { sel: store.selectedId === n.id, root: n.root, dim: n.dim, fw: n.fw }]"
         :transform="'translate(' + n.x + ',' + n.y + ')'" :style="{ animationDelay: (n.layer * 110) + 'ms' }"
         @click.stop="select(n.id)" @mouseenter="store.hoverId = n.id" @mouseleave="store.hoverId = null">
        <rect v-if="n.root" class="br-root-ring" x="-6" y="-6" :width="W + 12" :height="H + 12" rx="14" />
        <rect class="br-node-bg" :width="W" :height="H" rx="9" />
        <rect class="br-node-strip" x="0" y="0" width="6" :height="H" rx="3" />
        <text class="br-node-name" x="15" y="21">{{ n.name }}</text>
        <text class="br-node-title" x="15" y="37">{{ n.title }}</text>
        <circle class="br-node-dot" :class="'st-' + n.n.state" cx="18" cy="48.5" r="3.5" />
        <text class="br-node-meta" x="26" y="52">{{ n.meta }}</text>
        <g :transform="'translate(' + (W - n.badgeW - 8) + ',8)'">
          <rect class="br-badge" :width="n.badgeW" height="16" rx="8" />
          <text class="br-badge-t" :x="n.badgeW / 2" y="11.6" text-anchor="middle">{{ n.short }}</text>
        </g>
        <g v-if="n.docs" class="br-docs" :transform="'translate(' + (W - 34) + ',' + (H - 20) + ')'">
          <path d="M1 0.5h6.5l3.5 3.5v9.5H1z" /><text x="15" y="11">{{ n.docs }}</text>
        </g>
        <g v-if="n.conf" class="br-conf" :class="n.confLevel" :transform="'translate(' + (W - 2) + ',2)'">
          <circle r="10" /><text y="4" text-anchor="middle">{{ n.conf }}</text>
        </g>
        <g v-if="n.fw" class="br-fw-icon" :transform="'translate(' + (W + 8) + ',' + (H / 2 - 11) + ')'">
          <path d="M9 0 L18 3.5 V10 C18 15.5 14 19.5 9 22 C4 19.5 0 15.5 0 10 V3.5 Z" /><path class="tick" d="M5 11 L8 14 L13.5 7.5" />
        </g>
        <text v-if="n.truncated" class="br-more" :x="W + 10" :y="H / 2 + 4">+{{ n.extra }} above</text>
      </g>
    </g>
  </svg>
  <div class="br-zoom">
    <button @click="zoom(1.2)" title="Zoom in">+</button><button @click="zoom(1 / 1.2)" title="Zoom out">&#8722;</button><button @click="fit" title="Fit to view">&#9635;</button>
  </div>
  <div class="br-legend">
    <span class="lg a-revise">Revise</span><span class="lg a-supersede">New P/N</span><span class="lg a-modify">Modify</span>
    <span class="lg a-review">Review only</span><span class="lg conf">Collision</span><span class="lg hot">Ripple</span><span class="lg fw">Stop point</span>
  </div>
</div>`
    };

    var BrInspector = {
      setup: function () {
        var node = computed(function () { return store.graph && store.selectedId ? store.graph.nodes[store.selectedId] : null; });
        var act = computed(function () { return node.value && ripple.value ? ripple.value.act[node.value.id] : 'review'; });
        var reason = computed(function () { return node.value && ripple.value ? ripple.value.reason[node.value.id] : ''; });
        var conf = computed(function () { return node.value ? (store.graph.conflicts[node.value.id] || []) : []; });
        var docs = computed(function () { return node.value ? (store.graph.docs[node.value.id] || []) : []; });
        var level = computed(function () { return node.value && layout.value ? layout.value.pos[node.value.id].layer : 0; });
        function rows(ids, qtyFrom) {
          var g = store.graph, R = ripple.value;
          return (ids || []).map(function (id) {
            var e = g.edges.filter(function (x) { return qtyFrom === 'parent' ? (x.from === node.value.id && x.to === id) : (x.from === id && x.to === node.value.id); })[0];
            var a = R.act[id] || 'review';
            return { id: id, name: g.nodes[id].name, title: g.nodes[id].title, qty: e ? e.qty : 1, act: a, short: BR.ACTIONS[a].short };
          });
        }
        var usedIn = computed(function () { return node.value ? rows(store.graph.parents[node.value.id], 'parent') : []; });
        var contains = computed(function () { return node.value ? rows(store.graph.children[node.value.id], 'child') : []; });
        var canFirewall = computed(function () {
          var n = node.value;
          if (!n || n.id === store.graph.rootId) return false;
          return !!store.firewalls[n.id] || (BR.isChange(act.value) && !store.opts.interchangeable);
        });
        var rootNode = computed(function () { return store.graph ? store.graph.nodes[store.graph.rootId] : null; });
        var allConf = computed(function () {
          var g = store.graph, out = [];
          if (!g) return out;
          Object.keys(g.conflicts).forEach(function (id) {
            g.conflicts[id].forEach(function (c) { out.push(Object.assign({ itemId: id, itemName: g.nodes[id].name }, c)); });
          });
          return out.sort(function (a, b) { return (a.level === 'high' ? 0 : 1) - (b.level === 'high' ? 0 : 1); });
        });
        var tops = computed(function () {
          var g = store.graph;
          return g ? g.topLevel.map(function (id) { return g.nodes[id]; }) : [];
        });
        function docAct(d) {
          var a = ripple.value && ripple.value.docActions[d.id];
          return a ? a.toUpperCase() : '';
        }
        function dragOut(e, n) {
          if (!adapter || !e.dataTransfer) return;
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData('text', JSON.stringify(adapter.dragPayload(n)));
        }
        return Object.assign({ node: node, act: act, reason: reason, conf: conf, docs: docs, level: level, usedIn: usedIn,
          contains: contains, canFirewall: canFirewall, rootNode: rootNode, allConf: allConf, tops: tops,
          docAct: docAct, dragOut: dragOut }, api);
      },
      template: html`
<aside class="br-insp" :class="{ open: !!node }">
  <template v-if="node">
    <div class="br-insp-head" draggable="true" @dragstart="dragOut($event, node)" title="Drag this item into another 3DEXPERIENCE app">
      <div class="br-insp-row"><span class="br-insp-name">{{ node.name }}</span><button class="br-x" @click="store.selectedId = null" title="Close">&#215;</button></div>
      <div class="br-insp-title">{{ node.title }}</div>
      <div class="br-insp-tags">
        <span class="br-pill" :class="'st-' + node.state">{{ stateLabel(node.state) }}</span>
        <span class="br-pill plain">Rev {{ node.revision }}</span>
        <span class="br-pill plain">Level {{ level }}</span>
        <span class="br-drag" title="Drag into another app">&#10303; drag out</span>
      </div>
    </div>
    <div class="br-act" :class="'a-' + act">
      <div class="br-act-k">{{ ACT[act].label }}<span>{{ ACT[act].verb }}</span></div>
      <div class="br-act-r">{{ reason }}</div>
      <button v-if="canFirewall" class="br-btn br-ghost br-sm" @click="toggleFirewall(node.id)">
        {{ store.firewalls[node.id] ? 'Let the ripple continue above this item' : 'Stop the ripple here (interchangeable at this level)' }}
      </button>
    </div>
    <section>
      <h4>Collisions <span class="br-count">{{ conf.length }}</span></h4>
      <div v-if="!conf.length" class="br-muted">No open Change Action touches this item.</div>
      <div v-for="c in conf" :key="c.id" class="br-ca" :class="c.level">
        <div class="br-ca-h"><b>{{ c.name }}</b><span class="br-pill" :class="'ca-' + c.level">{{ c.state }}</span><span v-if="c.mine" class="br-pill plain">yours</span></div>
        <div class="br-ca-t">{{ c.title }}</div>
        <div class="br-ca-o">Owner {{ c.owner || 'unknown' }}<template v-if="c.severity"> &#183; severity {{ c.severity }}</template></div>
      </div>
    </section>
    <section>
      <h4>Used in <span class="br-count">{{ usedIn.length }}</span></h4>
      <div v-if="!usedIn.length" class="br-muted">{{ node.truncated ? 'More levels exist above the depth limit.' : 'Top level: nothing else uses this item.' }}</div>
      <button v-for="u in usedIn" :key="u.id" class="br-link-row" @click="select(u.id)">
        <span class="nm">{{ u.name }}</span><span class="br-muted tl">{{ u.title }}</span><span class="br-muted">x{{ u.qty }}</span><span class="br-mini" :class="'a-' + u.act">{{ u.short }}</span>
      </button>
    </section>
    <section v-if="contains.length">
      <h4>Uses, in this analysis <span class="br-count">{{ contains.length }}</span></h4>
      <button v-for="u in contains" :key="u.id" class="br-link-row" @click="select(u.id)">
        <span class="nm">{{ u.name }}</span><span class="br-muted tl">{{ u.title }}</span><span class="br-muted">x{{ u.qty }}</span><span class="br-mini" :class="'a-' + u.act">{{ u.short }}</span>
      </button>
    </section>
    <section>
      <h4>Documents <span class="br-count">{{ docs.length }}</span></h4>
      <div v-if="!docs.length" class="br-muted">{{ store.graph.meta.docsAvailable ? 'No drawings or derived outputs found.' : 'Document lookup unavailable here.' }}</div>
      <div v-for="d in docs" :key="d.id" class="br-doc">
        <span class="br-doc-k">{{ d.kind }}<template v-if="d.format"> &#183; {{ d.format }}</template></span>
        <span class="br-doc-n">{{ d.name }}</span>
        <span v-if="docAct(d)" class="br-mini a-modify">{{ docAct(d) }}</span>
      </div>
    </section>
    <section class="br-details">
      <h4>Details</h4>
      <dl>
        <dt>Type</dt><dd>{{ node.type || '-' }}</dd>
        <dt>Owner</dt><dd>{{ node.owner || '-' }}</dd>
        <dt>Modified</dt><dd>{{ node.modified || '-' }}</dd>
        <dt>ID</dt><dd class="mono">{{ node.id }}</dd>
      </dl>
    </section>
  </template>
  <template v-else-if="rootNode">
    <div class="br-insp-intro">
      <div class="br-insp-row"><span class="br-insp-name">{{ rootNode.name }}</span><span class="br-pill" :class="'st-' + rootNode.state">{{ stateLabel(rootNode.state) }}</span></div>
      <div class="br-insp-title">{{ rootNode.title }} &#183; rev {{ rootNode.revision }}</div>
      <p class="br-hint">Click any item to see why it is affected, who else is changing it and which documents go stale. Mark an assembly as a stop point when the change is interchangeable at that level.</p>
    </div>
    <section v-if="allConf.length">
      <h4>Collisions <span class="br-count">{{ allConf.length }}</span></h4>
      <div v-for="c in allConf" :key="c.itemId + c.id" class="br-ca clickable" :class="c.level" @click="select(c.itemId)">
        <div class="br-ca-h"><b>{{ c.itemName }}</b><span class="br-muted">is in</span><b>{{ c.name }}</b><span class="br-pill" :class="'ca-' + c.level">{{ c.state }}</span></div>
        <div class="br-ca-t">{{ c.title }}</div>
        <div class="br-ca-o">Owner {{ c.owner || 'unknown' }}</div>
      </div>
    </section>
    <section>
      <h4>Top-level products <span class="br-count">{{ tops.length }}</span></h4>
      <button v-for="t in tops" :key="t.id" class="br-link-row" @click="select(t.id)">
        <span class="nm">{{ t.name }}</span><span class="br-muted tl">{{ t.title }}</span>
      </button>
    </section>
    <p v-if="store.graph.meta.closedIgnored" class="br-muted br-small">{{ store.graph.meta.closedIgnored }} completed Change Action(s) on these items were ignored.</p>
    <p v-if="!store.graph.meta.conflictsAvailable" class="br-warn br-small">Collision check unavailable: {{ store.graph.meta.conflictsError }}</p>
  </template>
</aside>`
    };

    var BrCaDialog = {
      setup: function () {
        var selectedCount = computed(function () { return store.ca.rows.filter(function (r) { return r.include; }).length; });
        var conflictCount = computed(function () {
          var g = store.graph;
          return g ? store.ca.rows.filter(function (r) { return r.include && (g.conflicts[r.id] || []).length; }).length : 0;
        });
        return Object.assign({ selectedCount: selectedCount, conflictCount: conflictCount }, api);
      },
      template: html`
<div v-if="store.ca.open" class="br-modal" @click.self="closeCA">
  <div class="br-dialog" role="dialog" aria-label="Create Change Action">
    <div class="br-dialog-h">
      <b>{{ store.ca.created ? 'Change Action created' : 'Create Change Action' }}</b>
      <button class="br-x" @click="closeCA" title="Close">&#215;</button>
    </div>
    <template v-if="!store.ca.created">
      <div class="br-dialog-b">
        <div class="br-form">
          <label class="wide"><span>Title</span><input v-model="store.ca.title" maxlength="120" /></label>
          <label><span>Severity</span><select v-model="store.ca.severity"><option>Low</option><option>Medium</option><option>High</option></select></label>
          <label class="full"><span>Description (generated impact report)</span><textarea v-model="store.ca.description" rows="7"></textarea></label>
        </div>
        <div class="br-pc-h"><b>Proposed changes</b><span class="br-muted">{{ selectedCount }} of {{ store.ca.rows.length }} selected</span></div>
        <div class="br-pc">
          <label v-for="r in store.ca.rows" :key="r.id" class="br-pc-row">
            <input type="checkbox" v-model="r.include" />
            <span class="nm">{{ r.name }}</span>
            <span class="br-muted">rev {{ r.revision }} &#183; {{ stateLabel(r.state) }}</span>
            <span class="br-mini" :class="'a-' + r.action">{{ ACT[r.action].short }}</span>
            <span class="tg mono" :title="'dslc proposedChanges target'">{{ r.target }}</span>
          </label>
        </div>
        <div v-if="conflictCount" class="br-warn">{{ conflictCount }} of these items are already in other open Change Actions. Agree with their owners before work starts.</div>
        <div v-if="store.ca.steps.length" class="br-steps">
          <div v-for="s in store.ca.steps" :key="s.key" :class="{ done: s.done }"><span class="ic">{{ s.done ? '\u2713' : '\u2026' }}</span>{{ s.text }}</div>
        </div>
        <div v-if="store.ca.error" class="br-error">{{ store.ca.error }}</div>
      </div>
      <div class="br-dialog-f">
        <span class="br-muted br-small">{{ store.mode === 'demo' ? 'Demo mode: nothing is written to the platform.' : 'Creates the Change Action in 3DSpace' + (store.user ? ' as ' + store.user : '') + '.' }}</span>
        <span class="br-spacer"></span>
        <button class="br-btn br-ghost" @click="closeCA" :disabled="store.ca.creating">Cancel</button>
        <button class="br-btn br-primary" @click="createCA" :disabled="store.ca.creating || !selectedCount || !store.ca.title.trim()">
          {{ store.ca.creating ? 'Creating...' : 'Create with ' + selectedCount + ' proposed change' + (selectedCount === 1 ? '' : 's') }}
        </button>
      </div>
    </template>
    <template v-else>
      <div class="br-dialog-b">
        <div class="br-created">
          <div class="br-created-id">{{ store.ca.created.name }}</div>
          <div>{{ store.ca.created.state }} &#183; {{ store.ca.created.proposedCount }} proposed changes</div>
          <div v-if="store.ca.steps.length" class="br-steps"><div v-for="s in store.ca.steps" :key="s.key" class="done"><span class="ic">&#10003;</span>{{ s.text }}</div></div>
          <p class="br-muted">Run the analysis again: these items now collide with your own Change Action, which is exactly what the next engineer will see.</p>
        </div>
      </div>
      <div class="br-dialog-f">
        <span class="br-spacer"></span>
        <button class="br-btn br-ghost" @click="closeCA">Close</button>
        <button class="br-btn br-primary" @click="closeCA(); reanalyze()">Analyse again</button>
      </div>
    </template>
  </div>
</div>`
    };

    var App = {
      components: { BrEmpty: BrEmpty, BrGraph: BrGraph, BrInspector: BrInspector, BrCaDialog: BrCaDialog },
      setup: function () {
        var rootEl = ref(null);
        function onKey(e) {
          if (e.key !== 'Escape') return;
          if (store.ca.open) closeCA();
          else if (store.traceOpen) store.traceOpen = false;
          else if (store.searchOpen) store.searchOpen = false;
          else store.selectedId = null;
        }
        onMounted(function () {
          P.droppable(rootEl.value, {
            enter: function () { store.dropActive = true; },
            leave: function () { store.dropActive = false; },
            drop: function (d) { store.dropActive = false; onDrop(d); }
          });
          P.doc.addEventListener('keydown', onKey);
          P.on('onSearch', function (q) { skipWatch = true; store.query = q; store.lastExternalSearch = q; runSearch(q); });
          P.on('onResetSearch', function () { store.searchResults = []; store.searchOpen = false; });
          start().catch(function (err) { toast('Start-up failed: ' + err.message, 'error'); });
        });
        onBeforeUnmount(function () { P.doc.removeEventListener('keydown', onKey); });
        return Object.assign({ rootEl: rootEl }, api);
      },
      template: html`
<div class="br-root" ref="rootEl" :class="{ 'is-drop': store.dropActive }">
  <header class="br-bar">
    <button class="br-brand" @click="home" title="Start over">
      <svg class="br-logo" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="4.5" class="c1" /><circle cx="16" cy="16" r="9.5" class="c2" /><circle cx="16" cy="16" r="14.5" class="c3" /></svg>
      <span class="br-brand-txt"><span class="br-brand-name">Blast Radius</span><span class="br-brand-sub">Change impact analysis</span></span>
    </button>
    <div class="br-search">
      <svg viewBox="0 0 20 20" class="br-search-ic" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="M13 13 L18 18" /></svg>
      <input v-model="store.query" @keydown.enter="runSearch()" @focus="store.searchOpen = true" @blur="store.searchOpen = false"
             :placeholder="store.mode === 'demo' ? 'Search demo parts: bracket, BRK-042, cell...' : 'Search engineering items, or drop one anywhere'" spellcheck="false" />
      <div v-if="store.searchOpen && (store.searching || store.searchedFor)" class="br-results">
        <div v-if="store.searching && !store.searchResults.length" class="br-results-msg">Searching...</div>
        <button v-for="it in store.searchResults" :key="it.id" class="br-result" @mousedown.prevent="pick(it)">
          <span class="nm">{{ it.name }}</span><span class="tl">{{ it.title }}</span>
          <span class="br-pill" :class="'st-' + it.state">{{ stateLabel(it.state) }}</span><span class="rv">{{ it.revision }}</span>
        </button>
        <div v-if="!store.searching && store.searchedFor && !store.searchResults.length" class="br-results-msg">Nothing matches "{{ store.searchedFor }}".</div>
      </div>
    </div>
    <div class="br-controls">
      <div class="br-seg" title="Does the changed item keep form, fit and function? If not, every parent must take the new item until interchangeability is restored.">
        <button :class="{ on: !store.opts.interchangeable }" @click="store.opts.interchangeable = false">Not interchangeable</button>
        <button :class="{ on: store.opts.interchangeable }" @click="store.opts.interchangeable = true">Interchangeable</button>
      </div>
      <label class="br-select" title="What a released, non-interchangeable item gets">
        <span>Policy</span>
        <select v-model="store.opts.policy"><option value="revise">Revise</option><option value="newpn">New part no.</option></select>
      </label>
      <label class="br-select" title="Levels of where-used to walk">
        <span>Depth</span>
        <select v-model.number="store.opts.maxDepth" @change="reanalyze()"><option v-for="d in [2, 3, 4, 5, 6, 8, 10]" :key="d" :value="d">{{ d }}</option></select>
      </label>
    </div>
    <div class="br-mode" :class="store.mode || 'init'" :title="store.sourceDetail">
      <span class="dot"></span>{{ store.mode === 'live' ? 'LIVE 3DSPACE' : store.mode === 'demo' ? 'DEMO DATA' : 'CONNECTING' }}
    </div>
  </header>

  <div v-if="store.banner" class="br-banner" :class="'kind-' + store.banner.kind">
    <span>{{ store.banner.text }}</span>
    <button class="br-x" @click="store.banner = null" title="Dismiss">&#215;</button>
  </div>

  <section v-if="summary && store.phase !== 'loading'" class="br-summary">
    <div class="br-card risk" :class="'r-' + summary.riskLabel.toLowerCase()" :title="'Risk score: ' + summary.riskFormula">
      <div class="br-card-k">Change risk</div>
      <div class="br-card-v">{{ summary.risk }}<small>/100</small></div>
      <div class="br-meter"><span :style="{ width: summary.risk + '%' }"></span></div>
      <div class="br-card-s">{{ summary.riskLabel }}</div>
    </div>
    <div class="br-card">
      <div class="br-card-k">In blast radius</div>
      <div class="br-card-v">{{ summary.total }}</div>
      <div class="br-card-s">{{ summary.topLevel }} top-level product{{ summary.topLevel === 1 ? '' : 's' }}<template v-if="summary.truncated"> &#183; more above</template></div>
    </div>
    <div class="br-card">
      <div class="br-card-k">To change</div>
      <div class="br-card-v">{{ summary.changes }}</div>
      <div class="br-card-s">{{ [[summary.revise, 'revise'], [summary.supersede, 'new P/N'], [summary.modify, 'modify']].filter(p => p[0]).map(p => p[0] + ' ' + p[1]).join(' \u00b7 ') || 'nothing to change' }}</div>
    </div>
    <div class="br-card">
      <div class="br-card-k">Documents to update</div>
      <div class="br-card-v">{{ summary.docs }}</div>
      <div class="br-card-s">drawings and derived outputs</div>
    </div>
    <div class="br-card" :class="{ 'is-alert': summary.high, 'is-warn': !summary.high && summary.medium }">
      <div class="br-card-k">Collisions</div>
      <div class="br-card-v">{{ summary.high + summary.medium }}</div>
      <div class="br-card-s" :title="summary.info ? 'info only = collisions on items that need no change' : ''">{{ [[summary.high, 'active'], [summary.medium, 'draft'], [summary.info, 'info only']].filter(p => p[0]).map(p => p[0] + ' ' + p[1]).join(' \u00b7 ') || 'none found' }}</div>
    </div>
    <div class="br-card cta">
      <button class="br-btn br-primary" @click="openCA" :disabled="!summary.changes">Create Change Action</button>
      <div class="br-cta-row">
        <button class="br-btn br-ghost br-sm" @click="copyReport">Copy report</button>
        <button class="br-btn br-ghost br-sm" @click="downloadCsv">Export CSV</button>
      </div>
    </div>
  </section>

  <main class="br-main" :class="{ 'has-graph': store.graph && store.phase !== 'loading' }">
    <br-empty v-if="!store.graph && store.phase !== 'loading'" />
    <div v-if="store.phase === 'loading'" class="br-loading">
      <svg class="br-rings spin" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r="70" class="r3" /><circle cx="100" cy="100" r="46" class="r2" /><circle cx="100" cy="100" r="20" class="r1" />
      </svg>
      <div class="br-loading-text">{{ store.progress }}</div>
    </div>
    <template v-if="store.graph && store.phase !== 'loading'">
      <br-graph />
      <br-inspector />
    </template>
  </main>

  <footer class="br-foot">
    <button class="br-link" @click="store.traceOpen = !store.traceOpen">API trace ({{ store.trace.length }})</button>
    <span v-if="store.graph" class="br-muted">Analysed in {{ store.graph.meta.ms }} ms with {{ store.runCalls }} calls</span>
    <span class="br-spacer"></span>
    <label v-if="store.mode === 'live' && store.contexts.length > 1" class="br-ctx">
      <span>Context</span>
      <select v-model="store.securityContext" @change="changeContext"><option v-for="c in store.contexts" :key="c.value" :value="c.value">{{ c.label }}</option></select>
    </label>
    <span v-if="store.user" class="br-muted">{{ store.user }}</span>
    <button v-if="store.mode === 'demo'" class="br-link" @click="resetDemo">Reset demo</button>
    <span class="br-muted">v{{ version }}</span>
  </footer>

  <div v-if="store.traceOpen" class="br-trace">
    <div class="br-trace-head">
      <b>API trace</b>
      <span class="br-muted">{{ store.mode === 'demo' ? 'Demo mode: simulated responses, real 3DSpace endpoint paths' : 'Live calls to 3DSpace through DS/WAFData' }}</span>
      <span class="br-spacer"></span>
      <button class="br-link" @click="store.trace.splice(0)">Clear</button>
      <button class="br-x" @click="store.traceOpen = false" title="Close">&#215;</button>
    </div>
    <div class="br-trace-body">
      <div v-for="t in store.trace" :key="t.key" class="br-trace-row" :class="{ err: t.error }">
        <span class="tm">{{ t.time }}</span><span class="m" :class="'m-' + t.method">{{ t.method }}</span>
        <span class="p mono">{{ t.path }}</span><span class="n">{{ t.note }}</span>
        <span class="s">{{ t.status }}</span><span class="ms">{{ t.ms }} ms</span>
      </div>
      <div v-if="!store.trace.length" class="br-muted br-pad">No calls yet.</div>
    </div>
  </div>

  <div v-if="store.dropActive" class="br-drop-veil"><span>Drop to analyse</span></div>
  <br-ca-dialog />
  <div class="br-toasts"><div v-for="t in store.toasts" :key="t.id" class="br-toast" :class="'kind-' + t.kind">{{ t.text }}</div></div>
</div>`
    };

    var app = Vue.createApp(App);
    app.config.errorHandler = function (err) {
      if (root.console) root.console.error('[Blast Radius]', err);
      toast('Unexpected error: ' + (err && err.message), 'error');
    };
    var vm = app.mount(ctx.mountEl);
    return { app: app, vm: vm, api: api, unmount: function () { app.unmount(); } };
  };
})(typeof window !== 'undefined' ? window : globalThis);
