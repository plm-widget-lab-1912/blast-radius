/*
 * Lesson 8: app.js. Lesson 7's screen, with one new idea: it holds a SOURCE
 * (live.js or demo.js) and hands it to the engine. A switch picks the source,
 * and the choice is saved as a preference (Lesson 1).
 *
 * In a plain browser only the demo source is available, so this lesson runs
 * fully outside 3DDashboard.
 */
(function () {
  'use strict';

  const { createApp, reactive, ref, computed, onMounted } = Vue;
  let current = null;

  const TreeNode = {
    name: 'tree-node',
    props: ['g', 'hits', 'id', 'qty'],
    computed: {
      item() { return this.g.items[this.id] || { label: this.id }; },
      parents() { return this.g.parents[this.id] || []; },
      isTop() { return this.g.top.includes(this.id); },
      cas() { return this.hits[this.id] || []; }
    },
    template: `
      <li class="lx-node">
        <b>{{ item.label }}</b>
        <span class="lx-muted"> {{ item.title }} · {{ item.state }}</span>
        <span v-if="qty" class="lx-tag">x{{ qty }}</span>
        <span v-if="isTop" class="lx-tag lx-top">top-level</span>
        <span v-for="ca in cas" :key="ca.id" class="lx-tag lx-ca" :title="ca.title">{{ ca.name }} · {{ ca.state }} · {{ ca.owner }}</span>
        <ul v-if="parents.length" class="lx-tree">
          <tree-node v-for="p in parents" :key="p.id" :g="g" :hits="hits" :id="p.id" :qty="p.qty" />
        </ul>
      </li>`
  };

  const SummaryBar = {
    props: ['result'],
    computed: {
      items() { return Object.keys(this.result.graph.items).length; },
      top() { return this.result.graph.top.length; },
      colliding() { return Object.keys(this.result.hits).length; }
    },
    template: `
      <div class="lx-sum">
        <div><b>{{ items }}</b>items affected</div>
        <div><b>{{ top }}</b>top-level products</div>
        <div><b>{{ colliding }}</b>items in open Change Actions</div>
        <div><b>{{ result.casChecked }}</b>open Change Actions checked</div>
      </div>`
  };

  // NEW: which source to use. "auto" = live inside 3DDashboard, demo elsewhere.
  function pickSource(choice) {
    if (choice === 'demo' || !LiveSource.available()) return DemoSource;
    return LiveSource;
  }

  window.Lesson8 = function (body) {
    DX.setTitle('Lesson 8: Adapters');
    if (current) current.unmount();
    body.innerHTML = '<div class="lx" id="l8-app"></div>';

    const store = reactive({
      sourceKind: pickSource(DX.getPref('dataSource', 'auto')).kind,
      contexts: [], context: '', query: 'BRK-042', hits: [],
      busy: '', error: '', result: null, calls: []
    });
    DX.onCall = (c) => store.calls.push(c);
    const source = () => (store.sourceKind === 'demo' ? DemoSource : LiveSource);

    const app = createApp({
      components: { SummaryBar },
      setup() {
        const zone = ref(null);
        const liveAvailable = LiveSource.available();

        async function analyze(id) {
          store.hits = []; store.error = ''; store.result = null;
          try {
            // The only line that changed in spirit: the engine is handed the source.
            store.result = await Engine.analyze(source(), id, {
              maxDepth: parseInt(DX.getPref('maxDepth', '6'), 10),
              caScan: parseInt(DX.getPref('caScan', '50'), 10),
              onStep: (text) => { store.busy = text; }
            });
          } catch (e) { store.error = e.message; }
          store.busy = '';
        }

        async function search() {
          store.error = '';
          try { store.hits = await source().search(store.query); } catch (e) { store.error = e.message; }
        }

        async function start() {
          store.result = null; store.hits = []; store.error = '';
          try {
            const r = await source().init();
            store.contexts = r.contexts; store.context = r.context;
          } catch (e) { store.error = e.message; }
        }

        function useSource(kind) {
          store.sourceKind = kind;
          DX.setPref('dataSource', kind);   // remembered with the tile
          start();
        }

        onMounted(async () => {
          await start();
          // Drops only make sense for live data; the demo source ignores them.
          try { await LiveSource.droppable(zone.value, (items) => { if (items[0] && store.sourceKind === 'live') analyze(items[0].objectId); }); } catch (e) { /* browser */ }
        });

        const lastCalls = computed(() => store.calls.slice(-12));
        return { store, zone, liveAvailable, analyze, search, useSource, lastCalls,
          chooseContext: () => source().useContext(store.context) };
      },
      template: `
        <h3>One engine, two sources</h3>
        <div class="lx-row">
          <span class="lx-muted">Data:</span>
          <button type="button" :disabled="!liveAvailable" @click="useSource('live')" :style="{ fontWeight: store.sourceKind === 'live' ? 'bold' : 'normal' }">3DSpace</button>
          <button type="button" @click="useSource('demo')" :style="{ fontWeight: store.sourceKind === 'demo' ? 'bold' : 'normal' }">Demo data</button>
          <select v-if="store.contexts.length" v-model="store.context" @change="chooseContext">
            <option v-for="c in store.contexts" :key="c.value" :value="c.value">{{ c.label }}</option>
          </select>
        </div>
        <div class="lx-drop" ref="zone">{{ store.sourceKind === 'live' ? 'Drop a physical product here, or search below' : 'Demo data: search BRK-042, CTRL-100 or FRM-200' }}</div>
        <div class="lx-row">
          <input type="text" v-model="store.query" @keydown.enter="search" />
          <button type="button" @click="search">Search</button>
        </div>
        <div class="lx-results">
          <div v-for="it in store.hits" :key="it.id" class="lx-hit" @click="store.hits = []; analyze(it.id)">
            <b>{{ it.label }}</b> {{ it.title }} <span class="lx-muted">{{ it.state }}</span>
          </div>
        </div>
        <div v-if="store.busy" class="lx-muted">{{ store.busy }}...</div>
        <div v-if="store.error" class="lx-err">{{ store.error }}</div>
        <template v-if="store.result">
          <summary-bar :result="store.result" />
          <div v-if="store.result.warning" class="lx-err">{{ store.result.warning }}</div>
          <h4>Where-used</h4>
          <ul class="lx-tree lx-root">
            <tree-node :g="store.result.graph" :hits="store.result.hits" :id="store.result.graph.root" :qty="0" />
          </ul>
        </template>
        <h4>3DSpace calls made ({{ store.calls.length }}), last 12</h4>
        <div class="lx-log"><div v-for="(c, i) in lastCalls" :key="i">{{ c.method }} {{ c.path.replace('/resources/v1/modeler', '…') }}  {{ c.status }}  {{ c.ms }} ms</div><div v-if="!store.calls.length">None: the demo source never calls the platform.</div></div>`
    });
    app.component('tree-node', TreeNode);
    app.mount(body.querySelector('#l8-app'));
    current = app;
  };
})();
