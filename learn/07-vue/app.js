/*
 * Lesson 7: app.js, the screen as a Vue app.
 *
 * Until now every screen was a string of HTML rebuilt by hand, with onclick
 * wired after each redraw. Vue turns that around:
 *
 *   (1) ONE reactive store holds everything the screen shows.
 *   (2) Templates say how the store looks. Change the store and Vue redraws
 *       exactly the parts that changed. No innerHTML, no re-wiring.
 *   (3) Components: a piece of screen with its own template, used like a tag.
 *       <tree-node> draws one item and then itself again for each parent.
 *
 * Blast Radius: br-ui.js is this file at full size (one store, many components).
 */
(function () {
  'use strict';

  const { createApp, reactive, ref, computed, onMounted } = Vue;
  let current = null;   // the mounted app, so a tile refresh can replace it

  // (3) A component that draws one item, then one tree-node per parent.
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

  // A component for the numbers row.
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

  window.Lesson7 = function (body) {
    DX.setTitle('Lesson 7: Vue');
    if (current) current.unmount();
    body.innerHTML = '<div class="lx" id="l7-app"></div>';
    if (!DX.hasPlatform()) {
      body.innerHTML = '<div class="lx lx-err">This lesson reads 3DSpace, so it needs 3DDashboard. Open it in a dashboard tile (register it as an Additional App).</div>';
      return;
    }

    // (1) The store. Every value the screen shows is in here.
    const store = reactive({
      contexts: [], context: '', query: 'BRK-042', hits: [],
      busy: '', error: '', result: null, calls: []
    });
    DX.onCall = (c) => store.calls.push(c);

    const app = createApp({
      components: { SummaryBar },
      setup() {
        const zone = ref(null);   // the drop zone element, filled in by ref="zone"

        async function analyze(id) {
          store.hits = []; store.error = ''; store.result = null;
          try {
            store.result = await Engine.analyze(id, {
              maxDepth: parseInt(DX.getPref('maxDepth', '6'), 10),
              caScan: parseInt(DX.getPref('caScan', '50'), 10),
              onStep: (text) => { store.busy = text; }
            });
          } catch (e) { store.error = e.message; }
          store.busy = '';
        }

        async function search() {
          store.error = '';
          try { store.hits = await DX.search(store.query); } catch (e) { store.error = e.message; }
        }

        function chooseContext() { DX.useContext(store.context); }

        // (2) Runs once the template is on the page: now the drop zone exists.
        onMounted(async () => {
          try {
            store.contexts = await DX.contexts();
            store.context = DX.context;
            await DX.droppable(zone.value, (items) => { if (items[0]) analyze(items[0].objectId); });
          } catch (e) { store.error = e.message; }
        });

        const lastCalls = computed(() => store.calls.slice(-12));
        return { store, zone, analyze, search, chooseContext, lastCalls };
      },
      // (2) The template reads the store. {{ }} prints, v-if shows or hides,
      //     v-for repeats, @click calls a function, v-model ties an input to the store.
      template: `
        <h3>Where-used and collisions, in Vue</h3>
        <div class="lx-row">
          <select v-model="store.context" @change="chooseContext">
            <option v-for="c in store.contexts" :key="c.value" :value="c.value">{{ c.label }}</option>
          </select>
        </div>
        <div class="lx-drop" ref="zone">Drop a physical product here, or search below</div>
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
        <h4>Calls made ({{ store.calls.length }}), last 12</h4>
        <div class="lx-log"><div v-for="(c, i) in lastCalls" :key="i">{{ c.method }} {{ c.path.replace('/resources/v1/modeler', '…') }}  {{ c.status }}  {{ c.ms }} ms</div></div>`
    });
    app.component('tree-node', TreeNode);   // registered by name, so it can use itself
    app.mount(body.querySelector('#l7-app'));
    current = app;
  };
})();
