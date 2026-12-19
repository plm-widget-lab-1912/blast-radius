/*
 * Blast Radius — demo dataset: "Volt E-Bikes", a small but realistic
 * three-product e-bike portfolio with a service kit, shared parts,
 * mixed maturities and a few open Change Actions to collide with.
 *
 * Every name and person here is made up.
 */
(function (root) {
  'use strict';

  var BR = root.BlastRadius || (typeof require === 'function' ? require('./br-core.js') : null);

  function item(name, title, revision, state, owner, modified, type) {
    return { id: name, name: name, title: title, revision: revision, state: state,
      owner: owner, modified: modified, type: type || 'Physical Product' };
  }

  var items = [
    // Top-level products and kits
    item('EB-1000', 'Volt City e-bike', 'B', 'RELEASED', 'Lena Fischer', '2026-09-14'),
    item('EB-2000', 'Volt Cargo e-bike', 'A', 'RELEASED', 'Lena Fischer', '2026-07-02'),
    item('EB-3000', 'Volt Trail e-bike (new product)', 'A', 'IN_WORK', 'Arjun Mehta', '2026-12-09'),
    item('SVC-KIT-01', 'Battery mount service kit', 'A', 'RELEASED', 'Tomas Ruiz', '2026-05-21'),
    // Frames
    item('FRM-100', 'Frame assembly, City', 'C', 'RELEASED', 'Priya Nair', '2026-08-30'),
    item('FRM-200', 'Frame assembly, Cargo', 'A', 'RELEASED', 'Priya Nair', '2026-06-18'),
    item('FRM-300', 'Frame assembly, Trail', 'A', 'IN_WORK', 'Arjun Mehta', '2026-12-11'),
    // Sub-assemblies
    item('MNT-100', 'Battery mount assembly', 'B', 'RELEASED', 'Priya Nair', '2026-08-12'),
    item('MNT-300', 'Battery mount, Trail', 'A', 'FROZEN', 'Arjun Mehta', '2026-12-03'),
    item('DRV-100', 'Drive unit assembly', 'B', 'RELEASED', 'Tomas Ruiz', '2026-04-27'),
    item('CTRL-100', 'Motor controller assembly', 'D', 'RELEASED', 'Arjun Mehta', '2026-10-05'),
    item('BAT-500', 'Battery pack 500 Wh', 'B', 'RELEASED', 'Lena Fischer', '2026-03-16'),
    item('BAT-750', 'Battery pack 750 Wh', 'A', 'RELEASED', 'Lena Fischer', '2026-06-09'),
    // Parts
    item('BRK-042', 'Mounting bracket, 2 mm steel', 'C', 'RELEASED', 'Priya Nair', '2026-07-19'),
    item('SCR-M5-12', 'Screw M5 x 12, A2 stainless', 'A', 'RELEASED', 'Standards Library', '2025-11-03'),
    item('HSG-110', 'Controller housing', 'B', 'RELEASED', 'Arjun Mehta', '2026-09-22'),
    item('PCB-120', 'Controller PCB', 'F', 'RELEASED', 'Arjun Mehta', '2026-10-01'),
    item('CEL-21700', 'Li-ion cell 21700, 5 Ah', 'A', 'RELEASED', 'Lena Fischer', '2025-12-12'),
    item('MTR-250', 'Hub motor 250 W', 'C', 'RELEASED', 'Tomas Ruiz', '2026-02-08'),
    item('BRK-041', 'Mounting bracket, 1.5 mm (old)', 'B', 'OBSOLETE', 'Priya Nair', '2025-02-14')
  ];

  // [child, parent, quantity]
  var links = [
    ['BRK-042', 'MNT-100', 2], ['BRK-042', 'MNT-300', 2], ['BRK-042', 'CTRL-100', 1], ['BRK-042', 'SVC-KIT-01', 4],
    ['MNT-100', 'FRM-100', 1], ['MNT-100', 'FRM-200', 1],
    ['MNT-300', 'FRM-300', 1],
    ['FRM-100', 'EB-1000', 1], ['FRM-200', 'EB-2000', 1], ['FRM-300', 'EB-3000', 1],
    ['CTRL-100', 'DRV-100', 1],
    ['DRV-100', 'EB-1000', 1], ['DRV-100', 'EB-2000', 1], ['DRV-100', 'EB-3000', 1],
    ['MTR-250', 'DRV-100', 1],
    ['HSG-110', 'CTRL-100', 1], ['PCB-120', 'CTRL-100', 1],
    ['SCR-M5-12', 'MNT-100', 4], ['SCR-M5-12', 'MNT-300', 4], ['SCR-M5-12', 'CTRL-100', 6],
    ['SCR-M5-12', 'FRM-100', 8], ['SCR-M5-12', 'FRM-200', 10], ['SCR-M5-12', 'DRV-100', 4], ['SCR-M5-12', 'SVC-KIT-01', 8],
    ['CEL-21700', 'BAT-500', 40], ['CEL-21700', 'BAT-750', 60],
    ['BAT-500', 'EB-1000', 1], ['BAT-500', 'EB-3000', 1], ['BAT-750', 'EB-2000', 1]
  ];

  // Change Actions that already exist on the platform.
  var changeActions = [
    { id: 'CA-00431', name: 'CA-00431', title: 'Bracket corrosion fix: switch to 316 stainless', state: 'In Work',
      owner: 'Priya Nair', severity: 'Medium', proposed: ['BRK-042', 'BRK-041'] },
    { id: 'CA-00455', name: 'CA-00455', title: 'Controller thermal derating update', state: 'In Approval',
      owner: 'Arjun Mehta', severity: 'High', proposed: ['CTRL-100', 'PCB-120'] },
    { id: 'CA-00460', name: 'CA-00460', title: 'Cargo frame weld specification', state: 'Prepare',
      owner: 'Lena Fischer', severity: 'Low', proposed: ['FRM-200'] },
    { id: 'CA-00472', name: 'CA-00472', title: 'Cell supplier second source', state: 'Prepare',
      owner: 'Lena Fischer', severity: 'Medium', proposed: ['CEL-21700', 'BAT-750'] },
    { id: 'CA-00398', name: 'CA-00398', title: 'Drive unit cost-down', state: 'Complete',
      owner: 'Tomas Ruiz', severity: 'Low', proposed: ['DRV-100', 'MTR-250'] }
  ];

  function doc(id, name, kind, state, revision, format, isSync) {
    return { id: id, name: name, kind: kind, state: state, revision: revision, format: format || '', isSync: isSync !== false };
  }

  var docs = {
    'BRK-042': [doc('DRW-BRK-042', 'DRW-BRK-042 bracket drawing', 'Drawing', 'RELEASED', 'C'),
                doc('DO-BRK-042-STEP', 'BRK-042.stp', 'Derived output', 'RELEASED', 'C', 'STEP'),
                doc('DO-BRK-042-PDF', 'BRK-042.pdf', 'Derived output', 'RELEASED', 'C', 'PDF')],
    'MNT-100': [doc('DRW-MNT-100', 'DRW-MNT-100 mount assembly drawing', 'Drawing', 'RELEASED', 'B')],
    'MNT-300': [doc('DRW-MNT-300', 'DRW-MNT-300 mount drawing', 'Drawing', 'IN_WORK', 'A')],
    'CTRL-100': [doc('DRW-CTRL-100', 'DRW-CTRL-100 controller drawing', 'Drawing', 'RELEASED', 'D'),
                 doc('SPEC-CTRL-100', 'SPEC-CTRL-100 thermal specification', 'Document', 'RELEASED', '2')],
    'FRM-100': [doc('DRW-FRM-100', 'DRW-FRM-100 frame drawing', 'Drawing', 'RELEASED', 'C')],
    'FRM-200': [doc('DRW-FRM-200', 'DRW-FRM-200 frame drawing', 'Drawing', 'RELEASED', 'A')],
    'DRV-100': [doc('DRW-DRV-100', 'DRW-DRV-100 drive unit drawing', 'Drawing', 'RELEASED', 'B'),
                doc('DO-DRV-100-STEP', 'DRV-100.stp', 'Derived output', 'RELEASED', 'B', 'STEP')],
    'SVC-KIT-01': [doc('MAN-SVC-01', 'MAN-SVC-01 service manual', 'Document', 'RELEASED', '3')],
    'EB-1000': [doc('WI-EB-1000', 'WI-EB-1000 assembly work instruction', 'Document', 'RELEASED', '5')],
    'BAT-500': [doc('DRW-BAT-500', 'DRW-BAT-500 pack drawing', 'Drawing', 'RELEASED', 'B')],
    'CEL-21700': [doc('DS-CEL-21700', 'DS-CEL-21700 cell datasheet', 'Document', 'RELEASED', '1')]
  };

  var scenarios = [
    { id: 'BRK-042', headline: 'The "one-bolt fix"',
      text: 'A 2 mm bracket changes thickness. Looks small. Touches three products, a service kit and an open CA.' },
    { id: 'CEL-21700', headline: 'Supplier change',
      text: 'New cell supplier. Two battery packs, three bikes, and someone else is already on it.' },
    { id: 'SCR-M5-12', headline: 'Standard part',
      text: 'A screw used everywhere. The widest blast radius in the catalogue.' }
  ];

  BR.demoData = { items: items, links: links, changeActions: changeActions, docs: docs, scenarios: scenarios };

  if (typeof module !== 'undefined' && module.exports) module.exports = BR;
})(typeof window !== 'undefined' ? window : globalThis);
