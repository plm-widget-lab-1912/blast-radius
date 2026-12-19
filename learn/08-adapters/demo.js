/*
 * Lesson 8: demo.js, the source that reads a made-up product instead of 3DSpace.
 *
 * Same five functions, same answer shapes as live.js, so the engine works on it
 * unchanged. It is a small part of the Blast Radius demo set (Volt E-Bikes):
 * BRK-042 is used in 11 items up to 4 top-level products, and two open Change
 * Actions touch that set. CA-00398 is Complete, so it is not a collision.
 *
 * A short wait on every answer makes it feel like a network, so loading states
 * get exercised too.
 */
(function () {
  'use strict';

  const item = (id, title, revision, state, owner) => ({ id, label: id, title, name: id, revision, state, owner, type: 'VPMReference' });

  const ITEMS = [
    item('EB-1000', 'Volt City e-bike', 'B', 'RELEASED', 'Lena Fischer'),
    item('EB-2000', 'Volt Cargo e-bike', 'A', 'RELEASED', 'Lena Fischer'),
    item('EB-3000', 'Volt Trail e-bike', 'A', 'IN_WORK', 'Arjun Mehta'),
    item('SVC-KIT-01', 'Battery mount service kit', 'A', 'RELEASED', 'Tomas Ruiz'),
    item('FRM-100', 'Frame assembly, City', 'C', 'RELEASED', 'Priya Nair'),
    item('FRM-200', 'Frame assembly, Cargo', 'A', 'RELEASED', 'Priya Nair'),
    item('FRM-300', 'Frame assembly, Trail', 'A', 'IN_WORK', 'Arjun Mehta'),
    item('MNT-100', 'Battery mount assembly', 'B', 'RELEASED', 'Priya Nair'),
    item('MNT-300', 'Battery mount, Trail', 'A', 'FROZEN', 'Arjun Mehta'),
    item('DRV-100', 'Drive unit assembly', 'B', 'RELEASED', 'Tomas Ruiz'),
    item('CTRL-100', 'Motor controller assembly', 'D', 'RELEASED', 'Arjun Mehta'),
    item('BRK-042', 'Mounting bracket, 2 mm steel', 'C', 'RELEASED', 'Priya Nair')
  ];

  // [child, parent, quantity]: "BRK-042 is used twice in MNT-100".
  const LINKS = [
    ['BRK-042', 'MNT-100', 2], ['BRK-042', 'MNT-300', 2], ['BRK-042', 'CTRL-100', 1], ['BRK-042', 'SVC-KIT-01', 4],
    ['MNT-100', 'FRM-100', 1], ['MNT-100', 'FRM-200', 1], ['MNT-300', 'FRM-300', 1],
    ['FRM-100', 'EB-1000', 1], ['FRM-200', 'EB-2000', 1], ['FRM-300', 'EB-3000', 1],
    ['CTRL-100', 'DRV-100', 1], ['DRV-100', 'EB-1000', 1], ['DRV-100', 'EB-2000', 1], ['DRV-100', 'EB-3000', 1]
  ];

  const CAS = [
    { id: 'CA-00431', name: 'CA-00431', title: 'Bracket corrosion fix: switch to 316 stainless', state: 'In Work', owner: 'Priya Nair', items: ['BRK-042'] },
    { id: 'CA-00455', name: 'CA-00455', title: 'Controller thermal derating update', state: 'In Approval', owner: 'Arjun Mehta', items: ['CTRL-100'] },
    { id: 'CA-00460', name: 'CA-00460', title: 'Cargo frame weld specification', state: 'Prepare', owner: 'Lena Fischer', items: ['FRM-200'] },
    { id: 'CA-00398', name: 'CA-00398', title: 'Drive unit cost-down', state: 'Complete', owner: 'Tomas Ruiz', items: ['DRV-100'] }
  ];

  const wait = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 60 + Math.random() * 120));
  const byId = (id) => ITEMS.find((it) => it.id === id);

  window.DemoSource = {
    kind: 'demo',
    label: 'Demo data',
    available: () => true,
    init: () => wait({ contexts: [], context: '' }),
    useContext: () => {},
    search: (text) => wait(ITEMS.filter((it) => (it.id + ' ' + it.title).toLowerCase().includes(String(text).toLowerCase()))),
    getItems: (ids) => wait(ids.map(byId).filter(Boolean)),
    getParents: (id) => wait(LINKS.filter((l) => l[0] === id).map((l) => ({ id: l[1], qty: l[2] }))),
    openChangeActions: () => wait(CAS.filter((ca) => !/^(complete|cancel|reject)/i.test(ca.state))),
    droppable: () => Promise.resolve(false),
    _data: { ITEMS, LINKS, CAS }   // Lesson 9 adds to CAS
  };
})();
