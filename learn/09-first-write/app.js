/*
 * Lesson 9: app.js. Lesson 8's screen plus a way to act on the analysis:
 * tick items in the tree, write a title and a reason, create a Change Action.
 *
 * NEW here
 *   (1) A selection in the store: which items go into the Change Action.
 *   (2) A two-step button for live writes: the first click arms it, the second
 *       one writes. A real write deserves a deliberate second click.
 *   (3) After writing, analyse again: your new Change Action is now a collision.
 *       That loop (analyse, act, see the result) is Blast Radius in one sentence.
 */
(function () {
  'use strict';

  const { createApp, reactive, ref, computed, onMounted } = Vue;
  let current = null;

  const TreeNode = {
    name: 'tree-node',
    props: ['g', 'hits', 'id', 'qty', 'picked'],
    computed: {
      item() { return this.g.items[this.id] || { label: this.id }; },
      parents() { return this.g.parents[this.id] || []; },
      isTop() { return this.g.top.includes(this.id); },
      cas() { return this.hits[this.id] || []; }
    },
    // (1) A checkbox per item, tied to the store's selection.
    template: `
      <li class="lx-node">
        <label><input type="checkbox" v-model="picked[id]" /> <b>{{ item.label }}</b></label>
        <span class="lx-muted"> {{ item.title }} · {{ item.state }}</span>
        <span v-if="qty" class="lx-tag">x{{ qty }}</span>
        <span v-if="isTop" class="lx-tag lx-top">top-level</span>
        <span v-for="ca in cas" :key="ca.id" class="lx-tag lx-ca" :title="ca.title">{{ ca.name }} · {{ ca.state }} · {{ ca.owner }}</span>
        <ul v-if="parents.length" class="lx-tree">
          <tree-node v-for="p in parents" :key="p.id" :g="g" :hits="hits" :id="p.id" :qty="p.qty" :picked="picked" />
        </ul>
      </li>`
  };

  function pickSource(choice) {
    return (choice === 'demo' || !LiveSource.available()) ? DemoSource : LiveSource;
  }

  window.Lesson9 = function (body) {
    DX.setTitle('Lesson 9: First write');
    if (current) current.unmount();
    body.innerHTML = '<div class="lx" id="l9-app"></div>';

    const store = reactive({
      sourceKind: pickSource(DX.getPref('dataSource', 'auto')).kind,
      contexts: [], context: '', query: 'BRK-042', hits: [], busy: '', error: '', result: null,
      picked: {},                                   // (1) item id -> true when ticked
      title: 'Lesson 9 test change', reason: 'Trying the Change Action API from a widget.',
      armed: false, steps: [], created: null, calls: []
    });
    DX.onCall = (c) => store.calls.push(c);
    const source = () => (store.sourceKind === 'demo' ? DemoSource : LiveSource);

    const app = createApp({
      setup() {
        const zone = ref(null);
        const liveAvailable = LiveSource.available();
        const pickedItems = computed(() => store.result
          ? Object.keys(store.picked).filter((id) => store.picked[id] && store.result.graph.items[id]).map((id) => store.result.graph.items[id])
          : []);

        async function analyze(id) {
          store.hits = []; store.error = ''; store.result = null; store.picked = {}; store.armed = false;
          try {
            store.result = await Engine.analyze(source(), id, {
              maxDepth: parseInt(DX.getPref('maxDepth', '6'), 10),
              caScan: parseInt(DX.getPref('caScan', '50'), 10),
              onStep: (text) => { store.busy = text; }
            });
          } catch (e) { store.error = e.message; }
          store.busy = '';
        }

        async function create() {
          // (2) Live writes need a second click.
          if (store.sourceKind === 'live' && !store.armed) { store.armed = true; return; }
          store.armed = false; store.steps = []; store.created = null; store.error = '';
          try {
            store.created = await source().createChangeAction(
              { title: store.title, description: store.reason, items: pickedItems.value },
              (text) => store.steps.push(text));
            // (3) Analyse again to see it as a collision. Live search indexes can take a minute.
            await analyze(store.result.graph.root);
          } catch (e) { store.error = e.message; }
        }

        async function search() {
          store.error = '';
          try { store.hits = await source().search(store.query); } catch (e) { store.error = e.message; }
        }

        async function start() {
          store.result = null; store.hits = []; store.error = ''; store.created = null; store.steps = [];
          try { const r = await source().init(); store.contexts = r.contexts; store.context = r.context; } catch (e) { store.error = e.message; }
        }

        function useSource(kind) { store.sourceKind = kind; DX.setPref('dataSource', kind); start(); }

        onMounted(async () => {
          await start();
          try { await LiveSource.droppable(zone.value, (items) => { if (items[0] && store.sourceKind === 'live') analyze(items[0].objectId); }); } catch (e) { /* browser */ }
        });

        return { store, zone, liveAvailable, pickedItems, analyze, create, search, useSource,
          chooseContext: () => source().useContext(store.context) };
      },
      template: `
        <h3>Analyse, then act</h3>
        <div class="lx-row">
          <span class="lx-muted">Data:</span>
          <button type="button" :disabled="!liveAvailable" @click="useSource('live')" :style="{ fontWeight: store.sourceKind === 'live' ? 'bold' : 'normal' }">3DSpace</button>
          <button type="button" @click="useSource('demo')" :style="{ fontWeight: store.sourceKind === 'demo' ? 'bold' : 'normal' }">Demo data</button>
          <select v-if="store.contexts.length" v-model="store.context" @change="chooseContext">
            <option v-for="c in store.contexts" :key="c.value" :value="c.value">{{ c.label }}</option>
          </select>
        </div>
        <div class="lx-drop" ref="zone">{{ store.sourceKind === 'live' ? 'Drop a physical product here, or search below' : 'Demo data: search BRK-042' }}</div>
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
          <div v-if="store.result.warning" class="lx-err">{{ store.result.warning }}</div>
          <h4>Tick the items to change</h4>
          <ul class="lx-tree lx-root">
            <tree-node :g="store.result.graph" :hits="store.result.hits" :id="store.result.graph.root" :qty="0" :picked="store.picked" />
          </ul>
          <h4>New Change Action ({{ pickedItems.length }} item{{ pickedItems.length === 1 ? '' : 's' }})</h4>
          <div class="lx-row"><input type="text" v-model="store.title" style="width:320px" /></div>
          <div class="lx-row"><input type="text" v-model="store.reason" style="width:320px" /></div>
          <div v-if="store.sourceKind === 'live'" class="lx-muted">
            This writes to your platform. Use a part outside the Blast Radius demo set, or the demo will show your test as a collision.
          </div>
          <div class="lx-row">
            <button type="button" @click="create" :disabled="!store.title">{{ store.armed ? 'Click again to create it on 3DSpace' : 'Create Change Action' }}</button>
          </div>
          <ol v-if="store.steps.length"><li v-for="(s, i) in store.steps" :key="i">{{ s }}</li></ol>
          <div v-if="store.created"><b>{{ store.created.name }}</b> created, state {{ store.created.state }}.</div>
        </template>
        <h4>3DSpace calls made ({{ store.calls.length }})</h4>
        <div class="lx-log"><div v-for="(c, i) in store.calls.slice(-12)" :key="i">{{ c.method }} {{ c.path.replace('/resources/v1/modeler', '…') }}  {{ c.status }}  {{ c.ms }} ms</div></div>`
    });
    app.component('tree-node', TreeNode);
    app.mount(body.querySelector('#l9-app'));
    current = app;
  };
})();
