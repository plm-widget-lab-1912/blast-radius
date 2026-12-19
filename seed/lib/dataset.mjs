// The showcase data the seeder writes: the widget's own "Volt E-Bikes" demo
// set (src/br-demo-data.js), so a seeded platform tells the same story as
// the widget's Demo mode. One source of truth for both.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BR = require('../../src/br-demo-data.js');

// Who owns which Change Action by default. Keys are user keys from the config.
// "colleague" makes the collision show up as someone else's work, which is
// the point of the demo; anything not listed falls back to changeActions.default.
export const DEFAULT_CA_OWNERS = { default: 'colleague' };

// Bottom-up order (children before parents) so releases follow the structure.
function bottomUp(codes, links) {
  const children = new Map(codes.map((c) => [c, []]));
  links.forEach(([child, parent]) => children.get(parent).push(child));
  const seen = new Set();
  const out = [];
  const visit = (c) => {
    if (seen.has(c)) return;
    seen.add(c);
    children.get(c).forEach(visit);
    out.push(c);
  };
  codes.forEach(visit);
  return out;
}

export function buildDataset() {
  const d = BR.demoData;
  const items = d.items.map((it) => ({
    code: it.name,
    title: `${it.name} ${it.title}`,
    shortTitle: it.title,
    state: it.state,               // PRIVATE | IN_WORK | FROZEN | RELEASED | OBSOLETE
    demoRevision: it.revision,
    demoOwner: it.owner
  }));
  const links = d.links.map(([child, parent, qty]) => ({ child, parent, qty }));
  const codes = items.map((i) => i.code);
  links.forEach((l) => {
    if (!codes.includes(l.child) || !codes.includes(l.parent)) throw new Error(`Dataset link ${l.child} -> ${l.parent} names an unknown item`);
  });
  const order = bottomUp(codes, d.links);

  // Drawings and documents become Documents; derived outputs (STEP/PDF) are
  // registered through the derived-output service with small placeholder files.
  const docs = [];
  const derived = [];
  Object.entries(d.docs).forEach(([code, list]) => list.forEach((doc) => {
    if (doc.kind === 'Derived output') derived.push({ key: doc.id, code, filename: doc.name, format: doc.format });
    else docs.push({ key: doc.id, code, title: doc.name, kind: doc.kind, state: doc.state });
  }));

  const changeActions = d.changeActions.map((ca) => ({
    key: ca.name,
    title: ca.title,
    state: ca.state,               // Prepare | In Work | In Approval | Complete
    severity: ca.severity,
    proposed: ca.proposed.slice(),
    demoOwner: ca.owner
  }));
  return { items, links, order, docs, derived, changeActions, scenarios: d.scenarios };
}

// Maturity graph of the standard engineering policy (VPLM_SMB_Definition):
// PRIVATE -> IN_WORK -> FROZEN -> RELEASED -> OBSOLETE, with some shortcuts.
export const MATURITY_ORDER = ['PRIVATE', 'IN_WORK', 'FROZEN', 'RELEASED', 'OBSOLETE'];
export const CA_ORDER = ['Prepare', 'In Work', 'In Approval', 'Approved', 'Complete'];
