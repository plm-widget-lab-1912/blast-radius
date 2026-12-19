/*
 * Lesson 8: live.js, the source that reads 3DSpace.
 *
 * Every function here is code you have already seen (Lessons 3, 5 and 6),
 * gathered behind the five names the engine expects. It also TRANSLATES:
 * 3DSpace describes a Change Action's changes as proposedChanges[].where.identifier;
 * the engine only wants a plain list of item ids.
 */
(function () {
  'use strict';

  const CA = '/resources/v1/modeler/dslc/changeaction';

  async function getParents(id) {
    const space = await DX.space();
    const body = await DX.call('POST', DX.ENG + '/locate', {
      referencedObjects: [{ source: space, type: 'dseng:EngItem', identifier: id, relativePath: DX.ENG + '/' + id }]
    });
    const byParent = new Map();
    for (const m of DX.members(body)) {
      const raw = m['dseng:EngInstance'];
      for (const i of Array.isArray(raw) ? raw : (raw && raw.member) || []) {
        const pid = i.parentObject && (i.parentObject.identifier || i.parentObject.id);
        if (!pid) continue;
        if (!byParent.has(pid)) byParent.set(pid, { id: pid, qty: 0 });
        byParent.get(pid).qty++;
      }
    }
    return [...byParent.values()];
  }

  // The list goes through the platform's search index, which can time out:
  // carry on with what came back and leave a warning for the screen.
  async function openChangeActions(newest) {
    window.LiveSource.warning = '';
    const idsOf = (b) => ((b && b.changeAction) || DX.members(b)).map((r) => r.identifier || r.id);
    const [all, mine] = await Promise.all([
      DX.call('GET', CA + '/search?$top=1000').then(idsOf, (e) => {
        window.LiveSource.warning = `The full Change Action list did not answer (${e.message}), so only your own Change Actions were checked.`;
        return [];
      }),
      DX.login ? DX.call('GET', CA + '/search?$top=200&$searchStr=' + encodeURIComponent(DX.login)).then(idsOf, () => []) : []
    ]);
    const ids = [...new Set(all.slice(-newest).concat(mine))];
    const cas = await DX.pool(ids, 4, (id) =>
      DX.call('GET', CA + '/' + id + '?$fields=proposedChanges').then((b) => DX.members(b)[0], () => null));
    return cas
      .filter((ca) => ca && !/^(complete|cancel|reject)/i.test(ca.state || ''))
      // The translation: the platform's shape -> the engine's shape.
      .map((ca) => ({
        id: ca.id, name: ca.name, title: ca.title, state: ca.state, owner: ca.owner,
        items: (ca.proposedChanges || []).map((p) => p.where && (p.where.identifier || p.where.id)).filter(Boolean)
      }));
  }

  window.LiveSource = {
    kind: 'live',
    label: '3DSpace',
    warning: '',
    available: () => DX.hasPlatform(),
    init: async () => ({ contexts: await DX.contexts(), context: DX.context }),
    useContext: (value) => DX.useContext(value),
    search: (text) => DX.search(text),
    getItems: (ids) => DX.getItems(ids),
    getParents: (id) => getParents(id),
    openChangeActions: (n) => openChangeActions(n),
    droppable: (el, onDrop) => DX.droppable(el, onDrop)
  };
})();
