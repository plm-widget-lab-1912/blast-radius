// Run: node --test test/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/br-core.js');
require('../src/br-engine.js');
require('../src/br-demo-data.js');
const BR = require('../src/br-adapter-demo.js');
const E = BR.engine;

function memPrefs() { const m = {}; return { get: k => (k in m ? m[k] : null), set: (k, v) => { m[k] = v; } }; }
function demo(prefs) { return new BR.DemoAdapter({ latency: 0, prefs: prefs || memPrefs(), user: 'Tester' }); }
const sorted = a => a.slice().sort();

test('where-used of BRK-042 reaches every product and the service kit', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  assert.deepEqual(sorted(Object.keys(g.nodes)), sorted(['BRK-042', 'MNT-100', 'MNT-300', 'CTRL-100', 'SVC-KIT-01',
    'FRM-100', 'FRM-200', 'FRM-300', 'DRV-100', 'EB-1000', 'EB-2000', 'EB-3000']));
  assert.deepEqual(sorted(g.topLevel), sorted(['EB-1000', 'EB-2000', 'EB-3000', 'SVC-KIT-01']));
  assert.equal(g.edges.find(e => e.from === 'BRK-042' && e.to === 'SVC-KIT-01').qty, 4);
});

test('collisions: open CAs flagged by level, completed CA ignored', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  assert.equal(g.conflicts['BRK-042'][0].id, 'CA-00431');
  assert.equal(g.conflicts['BRK-042'][0].level, 'high');        // In Work
  assert.equal(g.conflicts['CTRL-100'][0].level, 'high');       // In Approval
  assert.equal(g.conflicts['FRM-200'][0].level, 'medium');      // Prepare
  assert.equal(g.conflicts['DRV-100'], undefined);              // only a Complete CA
  assert.equal(g.meta.closedIgnored, 1);
});

test('not interchangeable: the change climbs to every top-level product', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  const r = E.ripple(g, { interchangeable: false, policy: 'revise' });
  assert.equal(r.act['BRK-042'], 'revise');
  assert.equal(r.act['MNT-100'], 'revise');
  assert.equal(r.act['MNT-300'], 'modify');   // Frozen -> modify after demote
  assert.match(r.reason['MNT-300'], /Frozen/);
  assert.equal(r.act['FRM-300'], 'modify');   // In Work
  assert.equal(r.act['EB-3000'], 'modify');   // In Work
  assert.equal(r.act['EB-1000'], 'revise');
  assert.equal(r.act['SVC-KIT-01'], 'revise');
  const s = E.summarize(g, r);
  assert.equal(s.review, 0);
  assert.equal(s.changes, 12);
  assert.equal(s.high, 2);
  assert.equal(s.medium, 1);
});

test('interchangeable: only the item itself changes', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  const r = E.ripple(g, { interchangeable: true });
  assert.equal(r.act['BRK-042'], 'revise');
  Object.keys(g.nodes).filter(id => id !== 'BRK-042').forEach(id => assert.equal(r.act[id], 'review', id));
  const s = E.summarize(g, r);
  assert.equal(s.changes, 1);
  assert.equal(s.info, 2);           // collisions on review-only items are informational
  assert.equal(Object.keys(r.docActions).length, 3); // bracket drawing + 2 derived outputs
});

test('stop points (firewalls) cut the ripple at that level', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  const r = E.ripple(g, { interchangeable: false, policy: 'revise', firewalls: { 'MNT-100': true, 'CTRL-100': true } });
  assert.equal(r.act['MNT-100'], 'revise');
  assert.equal(r.act['FRM-100'], 'review');
  assert.equal(r.act['FRM-200'], 'review');
  assert.equal(r.act['CTRL-100'], 'revise');
  assert.equal(r.act['DRV-100'], 'review');
  assert.equal(r.act['EB-1000'], 'review');
  assert.equal(r.act['EB-2000'], 'review');
  assert.equal(r.act['FRM-300'], 'modify'); // other branch still ripples
  assert.equal(r.act['EB-3000'], 'modify');
  assert.match(r.reason['MNT-100'], /ripple stops/);
});

test('new part number policy: supersede until the stop point, revise at it', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  const r = E.ripple(g, { interchangeable: false, policy: 'newpn', firewalls: { 'MNT-100': true } });
  assert.equal(r.act['BRK-042'], 'supersede');
  assert.equal(r.act['MNT-100'], 'revise');
  assert.equal(r.act['CTRL-100'], 'supersede');
  assert.equal(r.act['DRV-100'], 'supersede');
  const p = E.proposedChanges(g, r);
  assert.equal(p.find(x => x.id === 'BRK-042').target, 'NewBranch');
  assert.equal(p.find(x => x.id === 'MNT-100').target, 'NewVersion');
  assert.equal(p.find(x => x.id === 'MNT-300').target, 'CurrentVersion');
});

test('depth limit marks hidden levels instead of inventing a top', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 1 });
  assert.deepEqual(sorted(Object.keys(g.nodes)), sorted(['BRK-042', 'MNT-100', 'MNT-300', 'CTRL-100', 'SVC-KIT-01']));
  assert.equal(g.nodes['MNT-100'].truncated, true);
  assert.equal(g.nodes['MNT-100'].extraParents, 2);
  assert.deepEqual(g.topLevel, ['SVC-KIT-01']);
  const s = E.summarize(g, E.ripple(g, {}));
  assert.equal(s.truncated, 3);
});

test('layout: parents always right of children, no overlapping cards', async () => {
  const g = await E.collect(demo(), 'SCR-M5-12', { maxDepth: 8 });
  const L = E.layout(g);
  g.edges.forEach(e => assert.ok(L.pos[e.to].x > L.pos[e.from].x, e.from + ' -> ' + e.to));
  // SCR-M5-12 is in FRM-100 directly AND through MNT-100: FRM-100 must sit right of MNT-100.
  assert.ok(L.pos['FRM-100'].layer > L.pos['MNT-100'].layer);
  const ids = Object.keys(L.pos);
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const a = L.pos[ids[i]], b = L.pos[ids[j]];
    const overlap = Math.abs(a.x - b.x) < L.opts.nodeW && Math.abs(a.y - b.y) < L.opts.nodeH;
    assert.ok(!overlap, ids[i] + ' overlaps ' + ids[j]);
  }
});

test('a Change Action created from the analysis shows up as a collision next time', async () => {
  const prefs = memPrefs();
  const a = demo(prefs);
  const g = await E.collect(a, 'CEL-21700', { maxDepth: 6 });
  const r = E.ripple(g, { interchangeable: false });
  const proposed = E.proposedChanges(g, r);
  const steps = [];
  const ca = await a.createChangeAction({ title: 'Test', description: E.report(g, r, E.summarize(g, r), {}), severity: 'Low', proposed }, s => steps.push(s));
  assert.equal(ca.name, 'CA-00501');
  assert.equal(ca.proposedCount, proposed.length);
  assert.ok(steps.some(s => s.done));
  // a fresh adapter reading the same prefs (= widget reload) still sees it
  const g2 = await E.collect(demo(prefs), 'CEL-21700', { maxDepth: 6 });
  const mine = (g2.conflicts['BAT-500'] || []).find(c => c.id === 'CA-00501');
  assert.ok(mine && mine.mine);
});

test('report and CSV contain the essentials', async () => {
  const g = await E.collect(demo(), 'BRK-042', { maxDepth: 6 });
  const r = E.ripple(g, { interchangeable: false });
  const s = E.summarize(g, r);
  const txt = E.report(g, r, s, { interchangeable: false, policy: 'revise', user: 'Tester' });
  assert.match(txt, /CA-00431/);
  assert.match(txt, /TOP-LEVEL PRODUCTS AFFECTED/);
  assert.match(txt, /SVC-KIT-01/);
  const csv = E.csv(g, r);
  assert.equal(csv.split('\r\n').length, 13);
  assert.equal(s.risk, 88);
  assert.equal(s.riskLabel, 'High');
  const fw = E.summarize(g, E.ripple(g, { interchangeable: false, firewalls: { 'MNT-100': true, 'CTRL-100': true } }));
  const ic = E.summarize(g, E.ripple(g, { interchangeable: true }));
  assert.ok(ic.risk < fw.risk && fw.risk < s.risk, [ic.risk, fw.risk, s.risk].join(' < '));
});

test('state normalisation handles display and internal names', () => {
  assert.equal(BR.normState('In Work'), 'IN_WORK');
  assert.equal(BR.normState('IN_WORK'), 'IN_WORK');
  assert.equal(BR.normState('Released'), 'RELEASED');
  assert.equal(BR.normState('FROZEN'), 'FROZEN');
  assert.equal(BR.normState('Obsolete'), 'OBSOLETE');
  assert.equal(BR.caIsOpen({ state: 'Complete' }), false);
  assert.equal(BR.caIsOpen({ state: 'In Approval' }), true);
  assert.equal(BR.caLevel({ state: 'Prepare' }), 'medium');
});
