// Blast Radius seeder: writes the showcase data into a 3DEXPERIENCE platform.
// Every step has a fallback, so a platform that refuses one thing (part numbers,
// a lifecycle transition, documents...) still ends up with a usable demo and
// a report of what differs from the widget's Demo mode.
import fs from 'node:fs';
import path from 'node:path';
import { SeedError, members, norm, uploadToFcs } from './client.mjs';
import { stepFile, pdfFile, md5 } from './placeholders.mjs';
import { MATURITY_ORDER, CA_ORDER } from './dataset.mjs';

const ENG = '/resources/v1/modeler/dseng/dseng:EngItem';
const CA = '/resources/v1/modeler/dslc/changeaction';
const MAT = '/resources/v1/modeler/dslc/maturity';
const DOCS = '/resources/v1/modeler/documents';
const DO = '/resources/v1/modeler/dsdo';
const ITEM_MASK = 'dsmveng:EngItemMask.Details';
const INST_MASK = 'dsmveng:EngInstanceMask.Details';
const CLOSED_CA = /^(COMPLETE|CANCEL|REJECT)/;

export const marker = (tag) => `[blast-radius:${tag}]`;
export const autoTag = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `BR${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rankIn = (order) => (s) => order.findIndex((x) => norm(x) === norm(s));
// The lifecycle services answer { results: [...] } in the spec and { data: [...],
// status: { code } } on real cloud tenants; a non-zero code is a refusal.
const lcRows = (b) => (b && (b.results || b.data)) || [];
const lcFailure = (b) => {
  const st = b && b.status;
  if (st && st.code !== undefined && Number(st.code) !== 0) return st.message || st.description || st.error || `status code ${st.code}`;
  const bad = lcRows(b).find((x) => x && (x.error || x.errorMessage || x.message));
  return bad ? String((bad.error && (bad.error.message || bad.error)) || bad.errorMessage || bad.message) : null;
};

// ---------------------------------------------------------------- state file
export class StateFile {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, sets: {} };
    if (fs.existsSync(file)) this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  set(tag) { return this.data.sets[tag]; }
  ensure(tag, init) { this.data.sets[tag] = this.data.sets[tag] || init; return this.data.sets[tag]; }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}

// ---------------------------------------------------------------- seeder
export class Seeder {
  /**
   * @param {object} o
   * @param {Record<string, import('./client.mjs').SpaceClient>} o.clients  connected users by config key
   * @param {string} o.dataOwner      key of the user who owns items, structure and documents
   * @param {Record<string,string>} o.caOwners  CA key -> user key (with "default")
   * @param {string} [o.reviewer]     key of the user set as CA reviewer
   * @param {object} o.dataset        from buildDataset()
   * @param {StateFile} o.state
   * @param {'fresh'|'reuse'} o.mode
   * @param {string} o.tag
   * @param {object} [o.options]      partNumbers, documents, changeControl, maxInstancesPerLink, waitForIndexMinutes, resetDemoCas
   * @param {object} o.log            { step, ok, info, warn, fail }
   */
  constructor(o) {
    Object.assign(this, o);
    this.options = { derivedOutputs: true, partNumbers: true, documents: true, changeControl: true, maxInstancesPerLink: 0, waitForIndexMinutes: 10, pollSeconds: 15, lifecycleRetrySeconds: 10, ...(o.options || {}) };
    this.owner = this.clients[this.dataOwner];
    if (!this.owner) throw new SeedError(`dataOwner "${this.dataOwner}" is not a configured user`);
    this.fallbacks = [];
    this.writes = 0;
    this.items = {};   // code -> { id, title, state, partNumber }
    this.docs = {};
    this.cas = {};
  }

  fallback(msg) { this.fallbacks.push(msg); this.log.warn(msg); }

  async w(client, method, p, body) { this.writes++; return client.call(method, p, body); }

  // ------------------------------------------------------------ run
  async run() {
    const { mode, tag } = this;
    const existing = this.state.set(tag);
    if (mode === 'fresh' && existing) {
      throw new SeedError(`Set "${tag}" already exists on this platform. Use --mode reuse to update it, or a new --tag.`);
    }
    this.record = this.state.ensure(tag, {
      created: new Date().toISOString(), mode, platform: this.owner.space, dataOwner: this.owner.login,
      context: this.owner.context, items: {}, docs: {}, cas: {}, derived: {}
    });
    this.record.updated = new Date().toISOString();
    this.state.save();

    this.log.step(`Items (${this.dataset.items.length})`);
    await this.seedItems();
    this.state.save();

    this.log.step('Product structure');
    await this.seedStructure();

    if (this.options.documents) {
      this.log.step(`Documents (${this.dataset.docs.length})`);
      await this.seedDocuments();
      this.state.save();
    }

    if (this.options.derivedOutputs && this.dataset.derived.length) {
      this.log.step(`Derived outputs (${this.dataset.derived.length}, placeholder files)`);
      await this.seedDerived();
      this.state.save();
    }

    this.log.step('Maturity (bottom-up)');
    await this.seedMaturity();

    this.log.step(`Change Actions (${this.dataset.changeActions.length})`);
    await this.seedChangeActions();
    this.state.save();

    if (this.options.changeControl) {
      this.log.step('Change control on released items');
      await this.seedChangeControl();
    }

    this.log.step('Can the widget see the collisions?');
    await this.checkCollisionVisibility(this.options.widgetScanLimit || 50);

    if (mode === 'reuse') {
      this.log.step('Other open Change Actions on this set');
      await this.findStrayCAs();
    }

    if (this.options.waitForIndexMinutes > 0) {
      this.log.step('Waiting for the search index (where-used)');
      await this.waitForIndex();
    }
    this.record.updated = new Date().toISOString();
    this.state.save();
    return this.report();
  }

  // ------------------------------------------------------------ items
  async seedItems() {
    const tag = this.tag;
    const known = this.record.items;
    // Reuse: confirm the recorded ids still exist (bulkfetch returns only live ones).
    const ids = Object.values(known).map((x) => x.id);
    const alive = new Map();
    if (ids.length) {
      for (const batch of chunk(ids, 50)) {
        const b = await this.owner.call('POST', `${ENG}/bulkfetch?$mask=${ITEM_MASK}`, batch).catch(() => null);
        members(b).forEach((m) => alive.set(m.id, m));
      }
    }
    // No state file entry (state deleted, or a set made on another machine): look it up by tag.
    if (!ids.length && this.mode === 'reuse') {
      const found = await this.searchSet();
      found.forEach((m) => {
        const it = this.dataset.items.find((i) => i.title === m.title);
        if (it && !known[it.code]) { known[it.code] = { id: m.id, title: m.title }; alive.set(m.id, m); }
      });
      if (found.length) this.log.info(`Found ${found.length} item(s) of set ${tag} by search (no local state file entry).`);
    }

    const toCreate = [];
    for (const it of this.dataset.items) {
      const rec = known[it.code];
      if (rec && alive.has(rec.id)) {
        const m = alive.get(rec.id);
        this.items[it.code] = { id: rec.id, title: it.title, state: m.state, partNumber: rec.partNumber, name: m.name };
      } else {
        if (rec) this.log.warn(`${it.code}: recorded item ${rec.id} no longer exists; creating a new one.`);
        toCreate.push(it);
      }
    }
    if (!toCreate.length) { this.log.ok(`All ${this.dataset.items.length} items already exist (reused).`); return; }

    let pnMode = this.options.partNumbers ? 'plain' : 'none';
    for (const batch of chunk(toCreate, 50)) {
      let created = null;
      while (!created) {
        const body = { items: batch.map((it) => this.itemPayload(it, pnMode)) };
        try {
          created = members(await this.w(this.owner, 'POST', `${ENG}?$mask=${ITEM_MASK}`, body));
        } catch (e) {
          if (pnMode === 'plain' && e.status >= 400 && e.status < 500) {
            if (/uniq|exist|duplicate|already/i.test(e.message)) {
              pnMode = 'suffixed';
              this.fallback(`Part numbers ${batch[0].code}... are taken on this platform; using "${batch[0].code}-${tag}" style part numbers.`);
            } else {
              pnMode = 'none';
              this.fallback(`Part numbers rejected (${e.message.slice(0, 120)}); items created without a part number. The code stays in the title.`);
            }
            continue;
          }
          if (pnMode === 'suffixed' && e.status >= 400 && e.status < 500) {
            pnMode = 'none';
            this.fallback(`Suffixed part numbers rejected too (${e.message.slice(0, 120)}); items created without a part number.`);
            continue;
          }
          throw e;
        }
      }
      batch.forEach((it, i) => {
        // Members come back in request order; match by title when the count differs.
        const m = created.length === batch.length ? created[i] : created.find((x) => x.title === it.title);
        if (!m || !m.id) throw new SeedError(`Item creation returned no id for ${it.code}`);
        const pn = pnMode === 'none' ? '' : pnMode === 'suffixed' ? `${it.code}-${tag}` : it.code;
        known[it.code] = { id: m.id, title: it.title, partNumber: pn };
        this.items[it.code] = { id: m.id, title: it.title, state: m.state || 'IN_WORK', partNumber: pn, name: m.name };
      });
    }
    this.log.ok(`Created ${toCreate.length} item(s)${toCreate.length < this.dataset.items.length ? `, reused ${this.dataset.items.length - toCreate.length}` : ''}.`);
  }

  itemPayload(it, pnMode) {
    const attributes = {
      title: it.title,
      description: `${it.shortTitle}. Blast Radius showcase data ${marker(this.tag)}`,
      isManufacturable: true
    };
    if (pnMode !== 'none') attributes['dseng:EnterpriseReference'] = { partNumber: pnMode === 'suffixed' ? `${it.code}-${this.tag}` : it.code };
    return { type: 'VPMReference', attributes };
  }

  async searchSet() {
    const mk = marker(this.tag);
    const b = await this.owner.call('GET', `${ENG}/search?$searchStr=${encodeURIComponent(this.tag)}&$top=200&$mask=${ITEM_MASK}`).catch(() => null);
    return members(b).filter((m) => String(m.description || '').includes(mk));
  }

  // ------------------------------------------------------------ structure
  instanceRef(id, form) {
    return {
      source: this.owner.space, type: 'dseng:EngItem', identifier: id,
      relativePath: form === 'short' ? `/dseng:EngItem/${id}` : `${ENG}/${id}`
    };
  }

  async seedStructure() {
    const cap = this.options.maxInstancesPerLink;
    const byParent = new Map();
    this.dataset.links.forEach((l) => {
      const qty = cap > 0 ? Math.min(l.qty, cap) : l.qty;
      if (!byParent.has(l.parent)) byParent.set(l.parent, []);
      byParent.get(l.parent).push({ child: l.child, qty });
    });
    if (cap > 0) this.log.info(`Instance count capped at ${cap} per link (maxInstancesPerLink).`);
    let made = 0, kept = 0, refForm = 'full';
    for (const [parentCode, kids] of byParent) {
      const parent = this.items[parentCode];
      const have = new Map();
      // Count what's already there (reuse runs, or a fresh run resumed after a failure).
      const b = await this.owner.call('GET', `${ENG}/${parent.id}/dseng:EngInstance?$mask=${INST_MASK}&$top=2000`).catch(() => null);
      const existing = members(b);
      existing.forEach((m) => {
        const rid = m.referencedObject && (m.referencedObject.identifier || m.referencedObject.id);
        if (rid) have.set(rid, (have.get(rid) || 0) + 1);
      });
      if (existing.length && !have.size) {
        // Can't tell what the instances point to: adding more could duplicate the structure.
        this.fallback(`${parentCode}: the platform lists ${existing.length} instance(s) but not what they reference, so nothing was added under it.`);
        continue;
      }
      const todo = [];
      kids.forEach(({ child, qty }) => {
        const cid = this.items[child].id;
        const n = have.get(cid) || 0;
        kept += Math.min(n, qty);
        for (let k = n + 1; k <= qty; k++) todo.push({ child, cid, k });
      });
      if (!todo.length) continue;
      if (!/^(PRIVATE|INWORK)$/.test(norm(parent.state))) {
        this.fallback(`${parentCode} is ${parent.state}, so ${todo.length} missing instance(s) under it cannot be added. Recreate the set with --mode fresh.`);
        continue;
      }
      for (const batch of chunk(todo, 50)) {
        const body = (form) => ({
          instances: batch.map((t) => ({ referencedObject: this.instanceRef(t.cid, form), attributes: { name: `${t.child}.${t.k}` } }))
        });
        try {
          await this.w(this.owner, 'POST', `${ENG}/${parent.id}/dseng:EngInstance`, body(refForm));
        } catch (e) {
          if (refForm !== 'full' || e.status !== 400) throw e;
          refForm = 'short';   // some releases want the short relativePath form
          await this.w(this.owner, 'POST', `${ENG}/${parent.id}/dseng:EngInstance`, body(refForm));
        }
        made += batch.length;
      }
    }
    const total = this.dataset.links.reduce((s, l) => s + (cap > 0 ? Math.min(l.qty, cap) : l.qty), 0);
    this.log.ok(`${byParent.size} assemblies, ${total} instances (${made} created, ${kept} already there).`);
  }

  // ------------------------------------------------------------ documents
  async seedDocuments() {
    const known = this.record.docs;
    let made = 0, reused = 0, unlinked = 0;
    const relNames = ['PLMDocConnection', 'Reference Document'];
    for (const d of this.dataset.docs) {
      const rec = known[d.key];
      if (rec) {
        const ok = await this.owner.call('GET', `${DOCS}/${rec.id}`).then(() => true, () => false);
        if (ok) { this.docs[d.key] = { ...rec, target: d.state }; reused++; continue; }
      }
      const parentId = this.items[d.code].id;
      let res = null, rel = null;
      for (const r of (this.docRel ? [this.docRel] : relNames)) {
        try {
          res = await this.w(this.owner, 'POST', `${DOCS}?parentRelName=${encodeURIComponent(r)}`, {
            data: [{ type: 'Document', dataelements: {
              title: d.title, description: `${d.kind} for ${d.code}. ${marker(this.tag)}`,
              parentId, parentRelName: r, parentDirection: 'from'
            } }]
          });
          rel = r; this.docRel = r;
          break;
        } catch (e) {
          if (!(e.status >= 400 && e.status < 500)) throw e;   // try the next link type
        }
      }
      if (!res) {
        // Last resort: a document with no link, so the platform at least has it.
        try {
          res = await this.w(this.owner, 'POST', DOCS, { data: [{ type: 'Document', dataelements: { title: d.title, description: `${d.kind} for ${d.code}. ${marker(this.tag)}` } }] });
          unlinked++;
        } catch (e) {
          this.fallback(`Documents could not be created here (${e.message.slice(0, 120)}). The widget's document counts will be lower than in Demo mode; everything else is unaffected.`);
          this.options.documents = false;
          return;
        }
      }
      const doc = (res && res.data && res.data[0]) || members(res)[0];
      if (!doc || !doc.id) { this.fallback(`Document ${d.title}: the platform returned no id.`); continue; }
      known[d.key] = { id: doc.id, title: d.title, parent: d.code, rel };
      this.docs[d.key] = { ...known[d.key], target: d.state };
      made++;
    }
    if (unlinked) this.fallback(`${unlinked} document(s) could not be linked to their part and were created unlinked; the widget will not count them.`);
    this.log.ok(`${made} document(s) created${reused ? `, ${reused} reused` : ''}${this.docRel ? ` (linked as ${this.docRel})` : ''}.`);
  }

  // ------------------------------------------------------------ derived outputs
  // STEP and PDF files normally come from CAD. First try the real thing: a small
  // placeholder file registered through the derived-output service (ticket,
  // upload, register). Platforms that take derived outputs only from CAD-authored
  // parts refuse the last step (the cloud tenant does, for any part made through
  // the API). Then each file becomes a document on its part carrying the same
  // placeholder file, described so the widget counts it as a derived output.
  docRelName() {
    return this.docRel || Object.values(this.record.docs || {}).map((d) => d.rel).find(Boolean) || 'PLMDocConnection';
  }

  async seedDerived() {
    const known = (this.record.derived = this.record.derived || {});
    this.derivedDocs = {};
    let mode = this.record.derivedMode || 'dsdo';
    const byItem = new Map();
    this.dataset.derived.forEach((d) => { if (!byItem.has(d.code)) byItem.set(d.code, []); byItem.get(d.code).push(d); });
    let made = 0, reused = 0, withoutFile = 0;
    const target = (code) => (['RELEASED', 'FROZEN'].includes(norm(this.dataset.items.find((i) => i.code === code).state))
      ? norm(this.dataset.items.find((i) => i.code === code).state) : 'IN_WORK');
    for (const [code, list] of byItem) {
      const id = this.items[code].id;
      const ref = { source: '3DSpace', type: 'VPMReference', id, relativePath: `resource/v1/dseng/dseng:EngItem/${id}` };
      const have = new Set();
      const b = await this.owner.call('POST', `${DO}/dsdo:DerivedOutputs/Locate`, { referencedObject: [ref] }).catch(() => null);
      members(b).forEach((m) => [].concat(m.derivedOutputs || []).forEach((x) => [].concat(x.derivedoutputfiles || []).forEach((f) => have.add(f.filename))));
      for (const d of list) {
        if (have.has(d.filename)) { reused++; continue; }
        const rec = known[d.key];
        if (rec && rec.id && await this.owner.call('GET', `${DOCS}/${rec.id}`).then(() => true, () => false)) {
          this.derivedDocs[d.key] = { id: rec.id, target: target(code) };
          reused++;
          continue;
        }
        if (mode === 'dsdo') {
          try {
            await this.registerDerived(ref, code, d);
            known[d.key] = { parent: code, filename: d.filename, as: 'derived output' };
            made++;
            continue;
          } catch (e) {
            if (!e.registerStep) {
              this.fallback(`Derived outputs stopped at ${d.filename} (${String(e.detail || e.message).replace(/\s+/g, ' ').slice(0, 160)}). The widget counts fewer documents than Demo mode; the analysis is otherwise the same.`);
              return;
            }
            mode = 'document';
            this.log.info(`This platform takes derived outputs only from CAD-authored parts; adding the placeholder STEP/PDF files as documents the widget reads as derived outputs.`);
          }
        }
        try {
          const doc = await this.placeholderDoc(code, id, d);
          known[d.key] = { id: doc.id, parent: code, filename: d.filename, as: 'document', rel: doc.rel };
          this.derivedDocs[d.key] = { id: doc.id, target: target(code) };
          if (!doc.file) withoutFile++;
          made++;
        } catch (e) {
          this.fallback(`Could not add ${d.filename} to ${code} (${String(e.detail || e.message).replace(/\s+/g, ' ').slice(0, 120)}).` +
            ' The widget counts fewer documents than Demo mode; the analysis is otherwise the same.');
          this.record.derivedMode = mode;
          return;
        }
      }
    }
    this.record.derivedMode = mode;
    this.log.ok(`${made} derived output(s) added${mode === 'document' ? ' as documents with a placeholder file' : ' as placeholder files'}${reused ? `, ${reused} already there` : ''}.`);
    if (withoutFile) this.log.info(`${withoutFile} of them have no file attached (${this.fileWhy || 'the file service refused it'}); the widget counts them all the same.`);
  }

  // A document carrying the placeholder file. Linked like the other documents
  // when the part allows it; a released part may refuse new links of that kind
  // but take the other one (cloud: PLMDocConnection refused, Reference Document taken).
  async placeholderDoc(code, parentId, d) {
    const title = this.dataset.items.find((i) => i.code === code).shortTitle;
    const bytes = d.format === 'PDF' ? pdfFile(code, title) : stepFile(code, title);
    let files = null;
    try {
      const t = await this.w(this.owner, 'PUT', `${DOCS}/files/CheckinTicket`);
      const de = (t && t.data && t.data[0] && t.data[0].dataelements) || {};
      if (!de.ticketURL || !de.ticket) throw new SeedError('no check-in ticket');
      const receipt = await uploadToFcs(de.ticketURL, de.ticket, d.filename, bytes, { ticketField: de.ticketparamname || '__fcs__jobTicket', fileField: 'file_0' });
      files = [{ dataelements: { title: d.filename, receipt } }];
    } catch (e) {
      this.fileWhy = String(e.detail || e.message).replace(/\s+/g, ' ').slice(0, 100);
    }
    const first = this.docRelName();
    const rels = [first, ...['PLMDocConnection', 'Reference Document'].filter((r) => r !== first)];
    let last;
    for (const withFiles of files ? [files, null] : [null]) {
      for (const rel of rels) {
        try {
          const res = await this.w(this.owner, 'POST', `${DOCS}?parentRelName=${encodeURIComponent(rel)}`, {
            data: [{
              type: 'Document',
              dataelements: {
                title: d.filename,
                description: `Derived output placeholder (${d.format}) for ${code}. Not a real CAD export. ${marker(this.tag)}`,
                parentId, parentRelName: rel, parentDirection: 'from'
              },
              ...(withFiles ? { relateddata: { files: withFiles } } : {})
            }]
          });
          const doc = (res && res.data && res.data[0]) || members(res)[0];
          if (!doc || !doc.id) throw new SeedError('the platform returned no id');
          return { id: doc.id, rel, file: !!withFiles };
        } catch (e) {
          if (!(e.status >= 400 && e.status < 500)) throw e;
          last = e;
        }
      }
    }
    throw last;
  }

  async registerDerived(ref, code, d) {
    const title = this.dataset.items.find((i) => i.code === code).shortTitle;
    const bytes = d.format === 'PDF' ? pdfFile(code, title) : stepFile(code, title);
    const t = await this.w(this.owner, 'POST', `${DO}/CheckinTicket`, { fileCount: '1', referencedObject: ref });
    const data = t && t.data && (Array.isArray(t.data) ? t.data[0] : t.data);
    const de = (data && data.dataelements) || {};
    if (!de.ticketURL || !de.ticket) throw new SeedError('the platform returned no check-in ticket');
    this.writes++;
    const receipt = await uploadToFcs(de.ticketURL, de.ticket, d.filename, bytes);
    try {
      await this.w(this.owner, 'POST', `${DO}/dsdo:DerivedOutputs`, {
        referencedObject: ref,
        derivedoutputfiles: [{ receipt, filename: d.filename, format: d.format, checksum: md5(bytes) }]
      });
    } catch (e) {
      if (e.status >= 400 && e.status < 500) e.registerStep = true;
      throw e;
    }
  }

  // ------------------------------------------------------------ maturity
  // Moves objects toward a target state one valid transition at a time,
  // asking the platform which transitions exist (getNextStates).
  async advance(client, objs, order, what) {
    const rank = rankIn(order);
    const done = [], failed = [], beyond = [];
    let open = objs.filter((o) => o.target);
    // Already there (state known from creation or bulkfetch): nothing to ask.
    open = open.filter((o) => (o.current && norm(o.current) === norm(o.target) ? (done.push(o), false) : true));
    for (let round = 0; open.length && round < order.length + 1; round++) {
      const next = new Map();   // id -> { obj, current, nextStates }
      for (const batch of chunk(open, 50)) {
        let b;
        try {
          b = await client.call('POST', `${MAT}/getNextStates`, { data: batch.map((o) => ({ id: o.id })) });
        } catch (e) {
          batch.forEach((o) => failed.push({ obj: o, why: `the platform won't report its lifecycle (${e.detail || e.message})` }));
          continue;
        }
        const why = lcFailure(b);
        if (why) { batch.forEach((o) => failed.push({ obj: o, why: `the platform won't report its lifecycle (${why})` })); continue; }
        lcRows(b).forEach((r) => {
          const o = batch.find((x) => x.id === r.id);
          if (o) next.set(o.id, { obj: o, current: r.maturityState || r.state, nextStates: r.nextStates || [] });
        });
        batch.filter((o) => !next.has(o.id) && !failed.some((f) => f.obj === o)).forEach((o) => failed.push({ obj: o, why: 'no lifecycle info returned' }));
      }
      const moves = [];
      for (const { obj, current, nextStates } of next.values()) {
        obj.current = current;
        const cur = rank(current), tgt = rank(obj.target);
        if (norm(current) === norm(obj.target)) { done.push(obj); continue; }
        if (cur > tgt && cur >= 0) { beyond.push(obj); continue; }
        let pick = nextStates.find((s) => norm(s) === norm(obj.target));
        if (!pick) {
          pick = nextStates.filter((s) => rank(s) > cur && rank(s) <= tgt).sort((a, c) => rank(c) - rank(a))[0];
        }
        if (!pick) { failed.push({ obj, why: `no transition from ${current} toward ${obj.target} (allowed: ${nextStates.join(', ') || 'none'})` }); continue; }
        moves.push({ obj, to: pick });
      }
      // One call per target state; if the batch fails, retry one by one to find the culprit.
      const groups = new Map();
      moves.forEach((m) => { if (!groups.has(m.to)) groups.set(m.to, []); groups.get(m.to).push(m); });
      const stillOpen = [];
      for (const [to, list] of groups) {
        for (const batch of chunk(list, 50)) {
          const change = async (list) => {
            const res = await this.w(client, 'POST', `${MAT}/changeState`, { data: list.map((m) => ({ id: m.obj.id, nextState: to })) });
            const why = lcFailure(res);
            if (why) throw new SeedError(why, { detail: why });
          };
          try {
            await change(batch);
            this.transitions = (this.transitions || 0) + batch.length;
            batch.forEach((m) => { m.obj.current = to; stillOpen.push(m.obj); });
          } catch (e) {
            for (const m of batch) {
              try {
                await change([m]);
                this.transitions = (this.transitions || 0) + 1;
                m.obj.current = to; stillOpen.push(m.obj);
              } catch (e2) {
                // A rule about the children's maturity can be checked against a copy that lags a few
                // seconds behind (seen on cloud right after the children were released): wait, try once more.
                const msg = String(e2.detail || e2.message);
                if (/child/i.test(msg) && this.options.lifecycleRetrySeconds > 0 && this.transitions > 0) {
                  this.log.info(`${m.obj.code}: ${m.obj.current} -> ${to} refused over its children's maturity; retrying in ${this.options.lifecycleRetrySeconds}s.`);
                  await sleep(this.options.lifecycleRetrySeconds * 1000);
                  try { await change([m]); m.obj.current = to; stillOpen.push(m.obj); continue; } catch (e3) { /* fall through */ }
                }
                failed.push({ obj: m.obj, why: `${m.obj.current} -> ${to} refused (${msg.replace(/\s+/g, ' ').trim()})` });
              }
            }
          }
        }
      }
      open = stillOpen;
    }
    open.forEach((o) => (norm(o.current) === norm(o.target) ? done.push(o) : failed.push({ obj: o, why: 'too many steps' })));
    return { done, failed, beyond, what };
  }

  async seedMaturity() {
    // Documents first: some platforms count attached documents as children when an
    // assembly is frozen (the cloud tenant refused MNT-300 while its drawing was In Work).
    const docObjs = [
      ...(this.options.documents ? Object.entries(this.docs) : []),
      ...Object.entries(this.derivedDocs || {})
    ].map(([key, x]) => ({ id: x.id, code: key, target: x.target }));
    if (docObjs.length) {
      const r = await this.advance(this.owner, docObjs, MATURITY_ORDER, 'documents');
      if (r.failed.length) this.fallback(`${r.failed.length} document(s) not at their demo maturity (${r.failed[0].obj.code}: ${r.failed[0].why.slice(0, 100)}). Shown as In Work in the inspector; no effect on the analysis.`);
      else this.log.ok(`${r.done.length} document(s) at their demo maturity.`);
    }

    // Items in layers: leaves (no children) first, so parents are released after their parts.
    const depth = {};
    const kids = {};
    this.dataset.links.forEach((l) => { (kids[l.parent] = kids[l.parent] || []).push(l.child); });
    const d = (c) => depth[c] ?? (depth[c] = Math.max(-1, ...(kids[c] || []).map(d)) + 1);
    this.dataset.items.forEach((i) => d(i.code));
    const maxDepth = Math.max(...Object.values(depth));
    let moved = 0;
    for (let level = 0; level <= maxDepth; level++) {
      const objs = this.dataset.items.filter((i) => depth[i.code] === level).map((i) => ({
        id: this.items[i.code].id, code: i.code, target: i.state, current: this.items[i.code].state
      }));
      const before = this.writes;
      const r = await this.advance(this.owner, objs, MATURITY_ORDER, 'items');
      moved += this.writes - before;
      r.done.concat(r.failed.map((f) => f.obj), r.beyond).forEach((o) => { this.items[o.code].state = o.current; });
      r.failed.forEach((f) => this.fallback(`${f.obj.code} stays ${f.obj.current || 'as is'} instead of ${f.obj.target}: ${f.why}` +
        (/child/i.test(f.why) ? ' Its children here include attached documents; check their maturity too.' : '')));
      r.beyond.forEach((o) => this.log.warn(`${o.code} is already ${o.current}, beyond its demo state ${o.target}; left as is.`));
    }
    const ok = this.dataset.items.filter((i) => norm(this.items[i.code].state) === norm(i.state)).length;
    this.log.ok(`${ok}/${this.dataset.items.length} items at their demo maturity (${moved} transition call(s)).`);

  }

  // ------------------------------------------------------------ change actions
  ownerKeyFor(key) {
    const want = this.caOwners[key] || this.caOwners.default || this.dataOwner;
    if (this.clients[want]) return want;
    if (!this.warnedOwner) {
      this.warnedOwner = true;
      this.fallback(`User "${want}" is not configured, so Change Actions are owned by "${this.dataOwner}". Collisions will show as your own work. Add a second user to the config to show someone else's.`);
    }
    return this.dataOwner;
  }

  proposedChange(code, why, client) {
    const it = this.items[code];
    const released = ['RELEASED', 'FROZEN'].includes(norm(it.state));
    return {
      where: { source: client.space, type: 'VPMReference', identifier: it.id, relativePath: `${ENG}/${it.id}` },
      target: released ? 'NewVersion' : 'CurrentVersion',
      why, whats: [{ what: 'Modify', why }]
    };
  }

  async patchCA(client, id, cestamp, add) {
    // Documented form is an array of facets; some releases want an object.
    try {
      return members(await this.w(client, 'PATCH', `${CA}/${id}`, { cestamp, add: [add] }))[0];
    } catch (e) {
      if (e.status !== 400) throw e;
      return members(await this.w(client, 'PATCH', `${CA}/${id}`, { cestamp, add }))[0];
    }
  }

  async seedChangeActions() {
    const known = this.record.cas;
    for (const spec of this.dataset.changeActions) {
      const ownerKey = this.ownerKeyFor(spec.key);
      const client = this.clients[ownerKey];
      const rec = known[spec.key];
      let ca = null;

      if (rec && rec.ownerKey !== ownerKey) {
        this.log.warn(`${spec.key}: owner changed from "${rec.ownerKey}" to "${ownerKey}"; creating a new Change Action for the new owner.`);
      } else if (rec) {
        ca = await client.call('GET', `${CA}/${rec.id}?$fields=proposedChanges,members`).then((b) => members(b)[0], () => null);
        if (ca && CLOSED_CA.test(norm(ca.state)) && !CLOSED_CA.test(norm(spec.state))) {
          this.log.warn(`${spec.key}: ${ca.name} is ${ca.state} now; creating a replacement in ${spec.state}.`);
          ca = null;
        }
        if (!ca && rec) this.log.info(`${spec.key}: recorded Change Action ${rec.name || rec.id} is gone or closed; creating a new one.`);
      }

      if (!ca) {
        const created = await this.w(client, 'POST', CA, {
          title: spec.title,
          description: `${spec.title}. Blast Radius showcase data (${spec.key}) ${marker(this.tag)}`,
          severity: spec.severity
        });
        ca = members(created)[0] || created;
        if (!ca || !ca.id) throw new SeedError(`Change Action creation returned no id for ${spec.key}`);
        ca.proposedChanges = [];
        known[spec.key] = { id: ca.id, name: ca.name || ca.id, owner: client.login, ownerKey };
        this.state.save();
      }
      let cestamp = ca.cestamp;
      const label = `${spec.key} → ${ca.name || ca.id}`;

      // Members: owner as assignee, reviewer (if set) for the approval steps.
      const reviewerKey = this.reviewer && this.clients[this.reviewer] ? this.reviewer : null;
      const haveAssignees = ((ca.members && ca.members.assignees) || []).map(String);
      if (!haveAssignees.includes(client.login)) {
        const m = [{ assignees: [client.login] }];
        if (reviewerKey) m.push({ reviewers: [this.clients[reviewerKey].login] });
        try {
          const r = await this.patchCA(client, ca.id, cestamp, { members: m });
          if (r && r.cestamp) cestamp = r.cestamp;
        } catch (e) {
          this.fallback(`${label}: could not set assignee/reviewer (${e.message.slice(0, 100)}). Lifecycle steps that need them may stop early.`);
        }
      }

      // Proposed changes: add whatever is missing.
      const have = new Set((ca.proposedChanges || []).map((p) => p.where && p.where.identifier).filter(Boolean));
      const missing = spec.proposed.filter((code) => !have.has(this.items[code].id));
      if (missing.length) {
        if (CLOSED_CA.test(norm(ca.state)) || /APPROV/.test(norm(ca.state))) {
          this.fallback(`${label}: is ${ca.state}, so ${missing.join(', ')} cannot be added as proposed changes.`);
        } else {
          try {
            const r = await this.patchCA(client, ca.id, cestamp, { proposedChanges: missing.map((c) => this.proposedChange(c, spec.title, client)) });
            if (r && r.cestamp) cestamp = r.cestamp;
          } catch (e) {
            throw new SeedError(`${label}: adding proposed changes ${missing.join(', ')} failed: ${e.message}. ` +
              `Check that "${ownerKey}" (${client.login}) can see the items: same collaborative space and organization as "${this.dataOwner}".`);
          }
        }
      }
      this.cas[spec.key] = { id: ca.id, name: ca.name || ca.id, owner: client.login, ownerKey, state: ca.state || 'Prepare', target: spec.state, client, cestamp };
      this.log.ok(`${label} (owner ${client.login}): ${spec.proposed.join(', ')}${missing.length ? '' : ' (already proposed)'}`);
    }

    // Lifecycle, each by its owner.
    for (const spec of this.dataset.changeActions) {
      await this.caToState(spec);
    }
    const ok = this.dataset.changeActions.filter((s) => norm(this.cas[s.key].state) === norm(s.state)).length;
    this.log.ok(`${ok}/${this.dataset.changeActions.length} Change Actions in their demo state.`);
  }

  async caToState(spec) {
    const ca = this.cas[spec.key];
    const label = `${spec.key} → ${ca.name}`;
    const target = spec.state;
    const refresh = async () => {
      const b = await ca.client.call('GET', `${CA}/${ca.id}`).then((x) => members(x)[0], () => null);
      if (b) { ca.state = b.state || ca.state; ca.cestamp = b.cestamp || ca.cestamp; }
    };
    if (norm(ca.state) === norm(target)) return;
    if (norm(target) === 'COMPLETE' && /^CANCEL/.test(norm(ca.state))) {
      this.log.info(`${label} is Cancelled; the widget ignores it just like a Complete one.`);
      return;
    }
    // The way up to "In Approval" is the generic lifecycle service.
    const upTo = rankIn(CA_ORDER)(target) >= rankIn(CA_ORDER)('In Approval') ? 'In Approval' : target;
    if (rankIn(CA_ORDER)(ca.state) < rankIn(CA_ORDER)(upTo)) {
      const r = await this.advance(ca.client, [{ id: ca.id, code: spec.key, target: upTo, current: ca.state }], CA_ORDER, 'change actions');
      await refresh();
      if (r.failed.length && norm(target) !== 'COMPLETE') {
        const effect = norm(target) === 'INAPPROVAL' && norm(ca.state) === 'INWORK'
          ? 'The widget rates In Work and In Approval the same (high), so the demo is unaffected.'
          : `The widget will rate this collision ${/PREPARE/.test(norm(ca.state)) ? 'medium instead of high' : 'from its actual state'}. To fix by hand: open ${ca.name} in the Change Action app as ${ca.owner}, move it to ${target}, then re-run with --mode reuse --tag ${this.tag}.`;
        this.fallback(`${label} stays ${ca.state} instead of ${target}: ${r.failed[0].why.slice(0, 220)}. ${effect}`);
        return;
      }
    }
    if (norm(target) !== 'COMPLETE' || norm(ca.state) === 'COMPLETE') return;

    // Complete: approve as reviewer, then let the platform complete it.
    const reviewer = this.reviewer && this.clients[this.reviewer] ? this.clients[this.reviewer] : ca.client;
    if (norm(ca.state) === 'INAPPROVAL') {
      try {
        await this.w(reviewer, 'PUT', `${CA}/${ca.id}/approve`, { cestamp: ca.cestamp, comment: 'Approved (Blast Radius showcase data)' });
        await refresh();
      } catch (e) { this.log.info(`${label}: approve refused (${e.message.slice(0, 100)}).`); }
    }
    if (norm(ca.state) !== 'COMPLETE') {
      const r = await this.advance(ca.client, [{ id: ca.id, code: spec.key, target: 'Complete', current: ca.state }], CA_ORDER, 'change actions');
      await refresh();
      if (norm(ca.state) === 'COMPLETE') return;
      // Fallback: a cancelled CA is just as closed for the widget (both are ignored).
      try {
        await this.w(ca.client, 'PUT', `${CA}/${ca.id}/cancel`, { cestamp: ca.cestamp, comment: 'Closed (Blast Radius showcase data)', reasonForCancel: 'Closed (Blast Radius showcase data)' });
        await refresh();
        this.fallback(`${label} could not be completed (${(r.failed[0] && r.failed[0].why.slice(0, 220)) || 'no path'}); cancelled instead. The widget ignores Complete and Cancelled alike, so the demo is unaffected.`);
      } catch (e) {
        this.fallback(`${label} stays ${ca.state}: neither complete nor cancel worked (${e.message.slice(0, 100)}). It will show as an open collision on ${spec.proposed.join(', ')}.`);
      }
    }
  }

  // ------------------------------------------------------------ change control
  async seedChangeControl() {
    const released = this.dataset.items.filter((i) => i.state === 'RELEASED' && norm(this.items[i.code].state) === 'RELEASED');
    let on = 0, already = 0, failed = 0, lastErr = '';
    for (const it of released) {
      const id = this.items[it.code].id;
      const st = await this.owner.call('GET', `${ENG}/${id}/dslc:changeControl`).then((b) => members(b)[0] || {}, () => ({}));
      const status = String(st['Change Control Status'] || '').toUpperCase();
      if (status && status !== 'NONE') { already++; continue; }
      try { await this.w(this.owner, 'POST', `${ENG}/${id}/dslc:changeControl`, {}); on++; } catch (e) { failed++; lastErr = e.message; }
    }
    if (failed) this.fallback(`Change control not activated on ${failed} item(s) (${lastErr.slice(0, 100)}). Collisions are still found through the Change Actions themselves.`);
    this.log.ok(`Change control on ${on + already}/${released.length} released item(s)${already ? ` (${already} already on)` : ''}.`);
  }

  // ------------------------------------------------------------ CA scan
  // The same view of Change Actions the widget has: the newest N from the CA
  // list (which comes back oldest first) plus CAs found by their owner's login.
  async listCAIds() {
    const ids = [];
    for (let skip = 0; skip < 10000; skip += 1000) {
      const b = await this.owner.call('GET', `${CA}/search?$top=1000${skip ? `&$skip=${skip}` : ''}`).catch(() => null);
      const refs = ((b && b.changeAction) || members(b)).map((r) => r.identifier || r.id).filter(Boolean);
      ids.push(...refs);
      if (refs.length < 1000) break;
    }
    return ids;
  }

  async casByLogin(login) {
    const b = await this.owner.call('GET', `${CA}/search?$top=200&$searchStr=${encodeURIComponent(login)}`).catch(() => null);
    return ((b && b.changeAction) || members(b)).map((r) => r.identifier || r.id).filter(Boolean);
  }

  // Will the widget (default "CAs to scan" = 50, run by the data owner) see the open seeded CAs?
  async checkCollisionVisibility(scanLimit = 50) {
    const open = Object.entries(this.cas).filter(([, c]) => !CLOSED_CA.test(norm(c.state)));
    if (!open.length) return;
    const all = await this.listCAIds();
    const newest = new Set(all.slice(-scanLimit));
    const own = new Set(await this.casByLogin(this.owner.login));
    const hidden = open.filter(([, c]) => !newest.has(c.id) && !own.has(c.id));
    if (!hidden.length) {
      this.log.ok(`The widget will find all ${open.length} open Change Action(s) (${all.length} CAs on this platform).`);
      return;
    }
    this.fallback(`${hidden.map(([k]) => k).join(', ')} ${hidden.length > 1 ? 'are' : 'is'} not among the newest ${scanLimit} of ${all.length} Change Actions and not owned by ${this.owner.login}, ` +
      `so the widget won't show ${hidden.length > 1 ? 'their' : 'its'} collisions. Raise the widget preference "CAs to scan", or run with --mode fresh to make new ones.`);
  }

  // ------------------------------------------------------------ stray CAs
  // Change Actions created during earlier demos (e.g. with the widget's
  // "Create Change Action" button) pile up on the same items in reuse mode.
  async findStrayCAs() {
    const seeded = new Set(Object.values(this.cas).map((c) => c.id));
    const stray = new Map();
    for (const it of this.dataset.items) {
      const id = this.items[it.code].id;
      const b = await this.owner.call('GET', `${ENG}/${id}/dslc:changeControl`).catch(() => null);
      members(b).forEach((m) => (m['Controlling Changes'] || []).forEach((c) => {
        if (c && c.identifier && !seeded.has(c.identifier)) {
          if (!stray.has(c.identifier)) stray.set(c.identifier, new Set());
          stray.get(c.identifier).add(it.code);
        }
      }));
    }
    // Change control rarely lists them; also look through the CAs the widget scans.
    const setIds = new Map(this.dataset.items.map((i) => [this.items[i.code].id, i.code]));
    const logins = [...new Set(Object.values(this.clients).map((c) => c.login))];
    const candidates = new Set((await this.listCAIds()).slice(-100));
    for (const l of logins) (await this.casByLogin(l)).forEach((id) => candidates.add(id));
    for (const id of candidates) {
      if (seeded.has(id) || stray.has(id)) continue;
      const ca = await this.owner.call('GET', `${CA}/${id}?$fields=proposedChanges`).then((b) => members(b)[0], () => null);
      const codes = ((ca && ca.proposedChanges) || []).map((p) => setIds.get(p.where && p.where.identifier)).filter(Boolean);
      if (codes.length) stray.set(id, new Set(codes));
    }
    const open = [];
    for (const [id, codes] of stray) {
      const ca = await this.owner.call('GET', `${CA}/${id}`).then((b) => members(b)[0], () => null);
      if (ca && !CLOSED_CA.test(norm(ca.state))) open.push({ ca, codes: [...codes] });
    }
    if (!open.length) { this.log.ok('None.'); return; }
    if (!this.options.resetDemoCas) {
      open.forEach(({ ca, codes }) => this.log.warn(`${ca.name} (${ca.state}, owner ${ca.owner}) touches ${codes.join(', ')}. Run with --reset-demo-cas to cancel it.`));
      return;
    }
    for (const { ca, codes } of open) {
      const client = Object.values(this.clients).find((c) => c.login === ca.owner) || this.owner;
      try {
        await this.w(client, 'PUT', `${CA}/${ca.id}/cancel`, { cestamp: ca.cestamp, comment: 'Reset by Blast Radius seeder', reasonForCancel: 'Reset by Blast Radius seeder' });
        this.log.ok(`Cancelled ${ca.name} (touched ${codes.join(', ')}).`);
      } catch (e) {
        this.fallback(`Could not cancel ${ca.name} (owner ${ca.owner}): ${e.message.slice(0, 100)}`);
      }
    }
  }

  // ------------------------------------------------------------ index
  async waitForIndex() {
    const expect = {};
    this.dataset.links.forEach((l) => { (expect[l.child] = expect[l.child] || new Set()).add(l.parent); });
    const probes = this.dataset.scenarios.map((s) => s.id).filter((c) => expect[c]);
    const deadline = Date.now() + this.options.waitForIndexMinutes * 60000;
    let last = '';
    for (;;) {
      const missing = [];
      for (const code of probes) {
        const id = this.items[code].id;
        const b = await this.owner.call('POST', `${ENG}/locate`, { referencedObjects: [{ source: this.owner.space, type: 'dseng:EngItem', identifier: id, relativePath: `${ENG}/${id}` }] }).catch(() => null);
        const parents = new Set();
        members(b).forEach((m) => {
          const list = m['dseng:EngInstance'];
          (Array.isArray(list) ? list : (list && list.member) || []).forEach((i) => {
            const po = i.parentObject || i.parent;
            if (po && (po.identifier || po.id)) parents.add(po.identifier || po.id);
          });
        });
        const want = [...expect[code]].map((c) => this.items[c].id);
        if (!want.every((p) => parents.has(p))) missing.push(`${code} ${parents.size}/${want.length}`);
      }
      if (!missing.length) { this.log.ok(`Where-used is indexed for ${probes.join(', ')}. Ready to demo.`); this.indexed = true; return; }
      const msg = `waiting: ${missing.join(', ')} parents visible`;
      if (msg !== last) { this.log.info(msg); last = msg; }
      if (Date.now() > deadline) {
        this.indexed = false;
        this.fallback(`Where-used is not fully indexed yet (${missing.join(', ')}). The data is there; give the platform a few more minutes before the demo, or re-run with --mode reuse --tag ${this.tag} to check again.`);
        return;
      }
      await sleep(this.options.pollSeconds * 1000);
    }
  }

  // ------------------------------------------------------------ report
  report() {
    const items = this.dataset.items.map((i) => ({
      code: i.code, id: this.items[i.code].id, partNumber: this.items[i.code].partNumber || '',
      state: this.items[i.code].state, demoState: i.state, title: i.title
    }));
    const cas = this.dataset.changeActions.map((s) => {
      const c = this.cas[s.key];
      return { key: s.key, id: c.id, name: c.name, owner: c.owner, ownerKey: c.ownerKey, state: c.state, demoState: s.state, proposed: s.proposed };
    });
    return {
      tag: this.tag, mode: this.mode, platform: this.owner.space, context: this.owner.context,
      dataOwner: this.owner.login, writes: this.writes, indexed: this.indexed !== false,
      items, changeActions: cas,
      documents: Object.entries(this.docs).map(([k, d]) => ({ key: k, id: d.id, parent: d.parent })),
      derivedOutputs: Object.entries(this.record.derived || {}).map(([k, d]) => ({ key: k, parent: d.parent, filename: d.filename, as: d.as })),
      fallbacks: this.fallbacks,
      scenarios: this.dataset.scenarios.map((s) => ({ code: s.id, id: this.items[s.id].id, title: this.items[s.id].title, headline: s.headline }))
    };
  }
}
