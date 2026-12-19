/*
 * Lesson 7: engine.js, the logic of Lessons 5 and 6 moved out of the page.
 *
 * Nothing here touches the screen. app.js asks the engine for answers and
 * draws them. Blast Radius splits the same way: br-engine.js (answers) and
 * br-ui.js (screen).
 *
 * External files are fetched by your browser as they are; the dashboard server
 * never rewrites them. So modern JavaScript (const, arrow functions, template
 * strings) is fine here. Only the inline script in widget.html must stay ES5.
 */
(function () {
  'use strict';

  const CA = '/resources/v1/modeler/dslc/changeaction';

  // Lesson 5: the parents of one item, with quantities.
  async function parentsOf(id) {
    const space = await DX.space();
    const body = await DX.call('POST', DX.ENG + '/locate', {
      referencedObjects: [{ source: space, type: 'dseng:EngItem', identifier: id, relativePath: DX.ENG + '/' + id }]
    });
    const byParent = new Map();
    for (const m of DX.members(body)) {
      const raw = m['dseng:EngInstance'];
      const instances = Array.isArray(raw) ? raw : (raw && raw.member) || [];
      for (const i of instances) {
        const pid = i.parentObject && (i.parentObject.identifier || i.parentObject.id);
        if (!pid) continue;
        if (!byParent.has(pid)) byParent.set(pid, { id: pid, qty: 0 });
        byParent.get(pid).qty++;
      }
    }
    return [...byParent.values()];
  }

  // Lesson 5: walk up level by level. onStep reports progress to the screen.
  async function walk(rootId, maxDepth, onStep) {
    const g = { root: rootId, items: {}, parents: {}, top: [] };
    const [root] = await DX.getItems([rootId]);
    if (!root) throw new Error('Item not found, or you cannot read it.');
    g.items[rootId] = root;
    let level = [rootId];
    for (let depth = 1; level.length && depth <= maxDepth; depth++) {
      onStep && onStep(`Where-used, level ${depth} (${level.length} item${level.length > 1 ? 's' : ''})`);
      const results = await DX.pool(level, 4, parentsOf);
      const next = [];
      level.forEach((id, k) => {
        g.parents[id] = results[k];
        for (const p of results[k]) if (!g.items[p.id] && !next.includes(p.id)) next.push(p.id);
      });
      if (!next.length) break;
      for (const it of await DX.getItems(next)) g.items[it.id] = it;
      for (const id of next) if (!g.items[id]) g.items[id] = { id, label: id, title: '(no read access)' };
      level = next;
    }
    g.top = Object.keys(g.items).filter((id) => id !== rootId && g.parents[id] && !g.parents[id].length);
    return g;
  }

  // Lesson 6: open Change Actions among the newest N plus the user's own.
  // The list goes through the platform's search index, which can time out. Carry on
  // with what came back and say so: one slow call must not sink the analysis.
  let warning = '';
  async function openChangeActions(newest) {
    warning = '';
    const idsOf = (b) => ((b && b.changeAction) || DX.members(b)).map((r) => r.identifier || r.id);
    const [all, mine] = await Promise.all([
      DX.call('GET', CA + '/search?$top=1000').then(idsOf, (e) => {
        warning = `The full Change Action list did not answer (${e.message}), so only your own Change Actions were checked.`;
        return [];
      }),
      DX.login ? DX.call('GET', CA + '/search?$top=200&$searchStr=' + encodeURIComponent(DX.login)).then(idsOf, () => []) : []
    ]);
    const ids = [...new Set(all.slice(-newest).concat(mine))];
    const cas = await DX.pool(ids, 4, (id) =>
      DX.call('GET', CA + '/' + id + '?$fields=proposedChanges').then((b) => DX.members(b)[0], () => null));
    return cas.filter((ca) => ca && !/^(complete|cancel|reject)/i.test(ca.state || ''));
  }

  // Lesson 6: item id -> [Change Action] for the items in the graph.
  function collisions(g, cas) {
    const out = {};
    for (const ca of cas) {
      for (const p of ca.proposedChanges || []) {
        const id = p.where && (p.where.identifier || p.where.id);
        if (id && g.items[id]) (out[id] = out[id] || []).push(ca);
      }
    }
    return out;
  }

  // One call for the screen: everything about one item.
  async function analyze(rootId, opts) {
    const g = await walk(rootId, opts.maxDepth || 6, opts.onStep);
    opts.onStep && opts.onStep('Checking open Change Actions');
    const cas = await openChangeActions(opts.caScan || 50);
    return { graph: g, hits: collisions(g, cas), casChecked: cas.length, warning };
  }

  window.Engine = { parentsOf, walk, openChangeActions, collisions, analyze };
})();
