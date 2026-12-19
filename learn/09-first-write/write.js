/*
 * Lesson 9: write.js. The first call that CHANGES the platform.
 *
 * It adds one function to both sources from Lesson 8, so the screen can call
 * source.createChangeAction(...) without caring which source it has:
 *
 *   createChangeAction({ title, description, items }, onStep) -> { id, name, state }
 *
 * Live, it takes two calls:
 *   (1) POST  .../dslc/changeaction           create it (state: Prepare)
 *   (2) PATCH .../dslc/changeaction/{id}      add the proposed changes
 * Both need the CSRF token (Lesson 5); DX.call adds it. The PATCH also needs the
 * Change Action's "cestamp", a version stamp from (1): the platform refuses a
 * change made against an older version, so two people can't overwrite each other.
 */
(function () {
  'use strict';

  const CA = '/resources/v1/modeler/dslc/changeaction';

  // Released items get a new revision; anything else is modified in place.
  // (Blast Radius decides this per item with its maturity rules.)
  const targetFor = (item) => (item.state === 'RELEASED' ? 'NewVersion' : 'CurrentVersion');

  LiveSource.createChangeAction = async function (spec, onStep) {
    onStep('Creating the Change Action');
    // (1) Create. The answer is the new Change Action: id, name, state, cestamp.
    const created = DX.members(await DX.call('POST', CA, {
      title: spec.title, description: spec.description, severity: 'Medium'
    }))[0];
    onStep(`Created ${created.name} (${created.state || 'Prepare'})`);

    if (spec.items.length) {
      onStep(`Adding ${spec.items.length} proposed change(s)`);
      const space = await DX.space();
      const why = spec.description.slice(0, 250);
      // (2) Each proposed change says WHERE (the item), what happens to it (target),
      //     and why. The item's address has the same four fields as in Lesson 5.
      const proposedChanges = spec.items.map((it) => ({
        where: { source: space, type: 'VPMReference', identifier: it.id, relativePath: DX.ENG + '/' + it.id },
        target: targetFor(it),
        why,
        whats: [{ what: 'Modify', why }]
      }));
      try {
        // The API spec writes "add" as a list of facets...
        await DX.call('PATCH', CA + '/' + created.id, { cestamp: created.cestamp, add: [{ proposedChanges }] });
      } catch (e) {
        // ...some releases only take an object. Blast Radius tries both the same way.
        if (e.status !== 400) throw e;
        await DX.call('PATCH', CA + '/' + created.id, { cestamp: created.cestamp, add: { proposedChanges } });
      }
      onStep(`Added ${spec.items.length} proposed change(s)`);
    }
    return { id: created.id, name: created.name, state: created.state || 'Prepare' };
  };

  // The demo source writes into its own list, so the new Change Action shows up
  // as a collision when you analyse again. Nothing leaves the browser.
  let demoCount = 0;
  DemoSource.createChangeAction = async function (spec, onStep) {
    onStep('Creating the Change Action (demo)');
    await new Promise((r) => setTimeout(r, 300));
    const ca = {
      id: 'CA-DEMO-' + (++demoCount), name: 'CA-DEMO-' + demoCount, title: spec.title,
      state: 'Prepare', owner: 'You', items: spec.items.map((it) => it.id)
    };
    DemoSource._data.CAS.push(ca);
    onStep(`Created ${ca.name}, ${spec.items.length} proposed change(s)`);
    return ca;
  };
})();
