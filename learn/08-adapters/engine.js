/*
 * Lesson 8: engine.js. The same logic as Lesson 7, with one change: it no
 * longer calls DX (3DSpace) itself. It is handed a "source", an object with
 * these five functions, and only ever talks to that:
 *
 *   source.getItems(ids)          -> [item]
 *   source.getParents(id)         -> [{ id, qty }]
 *   source.openChangeActions(n)   -> [{ id, name, title, state, owner, items: [itemId] }]
 *   source.search(text)           -> [item]        (used by the screen)
 *   source.init()                 -> { contexts }  (used by the screen)
 *   source.warning                -> text, when an answer came back incomplete
 *
 * live.js answers them from 3DSpace, demo.js from a small made-up product.
 * The engine can't tell which one it has. That interface is called an
 * adapter; Blast Radius has two (br-adapter-3dspace.js, br-adapter-demo.js),
 * and that is why its Demo mode needs no platform.
 */
(function () {
  'use strict';

  // At most n calls at once (DX.pool from Lesson 5, copied here so the engine
  // needs nothing from the platform side).
  async function pool(list, n, fn) {
    const out = new Array(list.length);
    let next = 0;
    const worker = async () => { while (next < list.length) { const i = next++; out[i] = await fn(list[i]); } };
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
    return out;
  }

  // Same walk as Lesson 7; source.getParents replaces parentsOf.
  async function walk(source, rootId, maxDepth, onStep) {
    const g = { root: rootId, items: {}, parents: {}, top: [] };
    const [root] = await source.getItems([rootId]);
    if (!root) throw new Error('Item not found, or you cannot read it.');
    g.items[rootId] = root;
    let level = [rootId];
    for (let depth = 1; level.length && depth <= maxDepth; depth++) {
      onStep && onStep(`Where-used, level ${depth} (${level.length} item${level.length > 1 ? 's' : ''})`);
      const results = await pool(level, 4, (id) => source.getParents(id));
      const next = [];
      level.forEach((id, k) => {
        g.parents[id] = results[k];
        for (const p of results[k]) if (!g.items[p.id] && !next.includes(p.id)) next.push(p.id);
      });
      if (!next.length) break;
      for (const it of await source.getItems(next)) g.items[it.id] = it;
      for (const id of next) if (!g.items[id]) g.items[id] = { id, label: id, title: '(no read access)' };
      level = next;
    }
    g.top = Object.keys(g.items).filter((id) => id !== rootId && g.parents[id] && !g.parents[id].length);
    return g;
  }

  // Simpler than Lesson 7: each source already lists the item ids a Change Action changes.
  function collisions(g, cas) {
    const out = {};
    for (const ca of cas) for (const id of ca.items) if (g.items[id]) (out[id] = out[id] || []).push(ca);
    return out;
  }

  async function analyze(source, rootId, opts) {
    const g = await walk(source, rootId, opts.maxDepth || 6, opts.onStep);
    opts.onStep && opts.onStep('Checking open Change Actions');
    const cas = await source.openChangeActions(opts.caScan || 50);
    return { graph: g, hits: collisions(g, cas), casChecked: cas.length, warning: source.warning || '' };
  }

  window.Engine = { walk, collisions, analyze };
})();
