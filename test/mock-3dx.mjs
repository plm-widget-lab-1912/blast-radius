// A small fake 3DEXPERIENCE platform (3DPassport CAS + 3DCompass + 3DSpace)
// for testing the seeder and the widget's live adapter end to end.
// Response shapes follow Dassault's OpenAPI specs (dseng v1, dslc change v1,
// dslc lifecycle v1, dsdoc v1); behaviour switches simulate stricter platforms.
import http from 'node:http';
import crypto from 'node:crypto';

const uid = () => crypto.randomBytes(16).toString('hex').toUpperCase();
const OPEN = new Set(['Prepare', 'In Work', 'In Approval', 'Approved']);
const ITEM_NEXT = { PRIVATE: ['IN_WORK'], IN_WORK: ['FROZEN', 'PRIVATE', 'RELEASED'], FROZEN: ['RELEASED', 'IN_WORK'], RELEASED: ['OBSOLETE'], OBSOLETE: [] };
const CA_NEXT = { Prepare: ['In Work'], 'In Work': ['In Approval'], 'In Approval': [], Approved: ['Complete'], Complete: [], Cancelled: [] };

export function startMock({ users, tenant = 'R1000000000001', options = {} } = {}) {
  const opts = {
    caMaturity: true,          // CAs can be promoted through dslc/maturity
    partNumbers: 'ok',         // 'ok' | 'reject' | 'unique'
    docs: true,                // documents service present
    docRel: 'PLMDocConnection',
    docRels: null,             // several link types accepted (cloud: both); defaults to [docRel]
    caPatchForm: 'array',      // which "add" form PATCH accepts: 'array' | 'object' | 'both'
    indexLagMs: 0,             // search/locate only see objects older than this
    releaseNeedsChildren: true,
    approveCompletes: true,    // approving moves In Approval -> Complete directly
    apiAnswers401: false,      // API calls get 401 instead of a redirect to 3DPassport
    loginFailHtml: false,      // a refused login returns the HTML login page (cloud behaviour)
    requireTenantParam: false, // cloud 3DSpace: requests without a session need ?tenant=<id>
    lifecycleShape: 'data',    // 'data' + status code (seen on cloud) or 'results' (OpenAPI spec)
    changeControlLists: false, // list "Controlling Changes" (the cloud tenant didn't)
    preexistingCAs: 0,         // other Change Actions already on the platform (older than ours)
    refuseReleaseWith200: false, // changeState to RELEASED answers 200 with a non-zero status code
    freezeNeedsChildren: true, // FROZEN needs every direct child Released or Frozen
    childCheckLagMs: 0,        // that check sees children's state changes this late (cloud: seconds)
    derivedOutputs: true,      // the derived-output service (dsdo) and its file server
    dsdoCadOnly: false,        // registering refuses parts without CAD data (seen on the cloud tenant)
    noLinksOnReleased: true,   // a released part takes no new PLMDocConnection links (Reference Document still allowed)
    ...options
  };
  const docRels = () => opts.docRels || [opts.docRel];
  const db = { items: new Map(), inst: new Map(), cas: new Map(), docs: new Map(), dos: new Map(), cc: new Set(), usedPn: new Set(), fcsTickets: new Map(), receipts: new Map(), writes: 0, calls: [] };
  const tickets = new Map(), tgts = new Map(), sessions = new Map(), lts = new Set();
  let seq = 1000;
  let server, base;

  const send = (res, status, body, headers = {}) => {
    const isJson = typeof body !== 'string';
    res.writeHead(status, { 'Content-Type': isJson ? 'application/json' : 'text/html', ...headers });
    res.end(isJson ? JSON.stringify(body) : body);
  };
  const err = (res, status, message) => send(res, status, { error: { message } });
  const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((s) => s.trim().split('=')).filter((x) => x[0]));
  const readBody = (req) => new Promise((r) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => r(Buffer.concat(parts).toString('latin1'))); });
  const indexed = (o) => Date.now() - o.created >= opts.indexLagMs;
  const stamp = () => uid().slice(0, 32);

  const itemOut = (i) => ({
    id: i.id, name: i.name, title: i.title, description: i.description, type: 'VPMReference', revision: i.revision,
    state: i.state, owner: i.owner, organization: i.org, collabspace: i.cs, cestamp: i.cestamp,
    modified: new Date(i.modified).toUTCString(), created: new Date(i.created).toUTCString()
  });
  const caOut = (c, fields = '') => {
    const o = { id: c.id, cestamp: c.cestamp, policy: 'Change Action', type: 'Change Action', title: c.title, description: c.description,
      name: c.name, state: c.state, owner: c.owner, severity: c.severity, onHold: false };
    if (/proposedChanges/.test(fields)) o.proposedChanges = c.proposed.map((p) => ({ ...p }));
    if (/members/.test(fields)) o.members = { assignees: c.members.assignees.slice(), reviewers: c.members.reviewers.slice(), followers: [] };
    return o;
  };
  const docOut = (d) => ({ id: d.id, type: 'Document', dataelements: { name: d.name, title: d.title, description: d.description, state: d.state, revision: d.revision, typeNLS: 'Document' } });

  // ---------------------------------------------------------------- 3DPassport
  async function passport(req, res, url) {
    const path = url.pathname.replace(/^\/passport/, '');
    if (path === '/login' && req.method === 'GET' && url.searchParams.get('action') === 'get_auth_params') {
      const lt = 'LT-' + uid(); lts.add(lt);
      return send(res, 200, { response: 'login', lt });
    }
    if (path === '/login' && req.method === 'GET') {
      const tgt = cookies(req).CASTGC;
      const service = url.searchParams.get('service');
      if (tgt && tgts.has(tgt) && service) {
        const st = 'ST-' + uid(); tickets.set(st, tgts.get(tgt));
        return send(res, 302, '', { Location: service + (service.includes('?') ? '&' : '?') + 'ticket=' + st });
      }
      return send(res, 200, '<html><body>3DPassport login</body></html>');
    }
    if (path === '/login' && req.method === 'POST') {
      const form = new URLSearchParams(await readBody(req));
      const lt = form.get('lt');
      const u = users[form.get('username')];
      if (!lts.has(lt)) return send(res, 400, { response: 'error', errorMsg: 'Invalid login ticket' });
      lts.delete(lt);
      if (!u || u.password !== form.get('password')) {
        // Cloud 3DPassport re-renders its HTML login page (with a fresh lt) instead of an error code.
        if (opts.loginFailHtml) return send(res, 200, `<!DOCTYPE html><html><head><title>Login | 3DEXPERIENCE ID</title></head><body><script>var c={"lt":"LT-${uid()}"}</script></body></html>`);
        return send(res, 401, { response: 'error', errorMsg: 'Invalid username or password' });
      }
      if (u.sso) return send(res, 200, { response: 'redirect', errorMsg: 'Use your identity provider to sign in' });
      const tgt = 'TGT-' + uid(); tgts.set(tgt, form.get('username'));
      return send(res, 200, { response: 'success', x3ds_service_redirect_url: '' }, { 'Set-Cookie': `CASTGC=${tgt}; Path=/passport; HttpOnly` });
    }
    if (path === '/api/v2/batch/ticket') {
      if (req.headers['ds-service-name'] !== 'seed-agent' || req.headers['ds-service-secret'] !== 'agent-secret') return err(res, 401, 'bad service credentials');
      const who = url.searchParams.get('identifier');
      if (!users[who]) return err(res, 404, 'unknown user');
      const t = 'TT-' + uid(); tickets.set(t, who);
      return send(res, 200, { access_token: t, x3ds_reauth_url: '' });
    }
    if (path === '/api/login/cas/transient') {
      const who = tickets.get(url.searchParams.get('tgt'));
      if (!who) return err(res, 401, 'bad transient ticket');
      const tgt = 'TGT-' + uid(); tgts.set(tgt, who);
      return send(res, 200, { response: 'success' }, { 'Set-Cookie': `CASTGC=${tgt}; Path=/passport; HttpOnly` });
    }
    return err(res, 404, 'no such passport route');
  }

  // A CAS-protected service: session cookie, or the ticket dance.
  function session(req, res, url, app) {
    const name = app.toUpperCase() + 'SESSION';
    const sid = cookies(req)[name];
    if (sid && sessions.has(sid)) return sessions.get(sid);
    if (opts.requireTenantParam && app === 'space' && url.searchParams.get('tenant') !== tenant) {
      err(res, 401, `tenant '${tenant.toLowerCase()}' does not exist`); return null;
    }
    const st = url.searchParams.get('ticket');
    if (st && tickets.has(st)) {
      const login = tickets.get(st); tickets.delete(st);
      const id = uid();
      sessions.set(id, { login, csrf: 'CSRF-' + uid() });
      url.searchParams.delete('ticket');
      send(res, 302, '', { Location: url.pathname + url.search, 'Set-Cookie': `${name}=${id}; Path=/${app}; HttpOnly` });
      return null;
    }
    const service = `${base}${url.pathname}${url.search}`;
    if (opts.apiAnswers401 && /json/.test(req.headers.accept || '')) { err(res, 401, 'Authentication required'); return null; }
    send(res, 302, '', { Location: `${base}/passport/login?service=${encodeURIComponent(service)}` });
    return null;
  }

  // ---------------------------------------------------------------- 3DSpace
  function ctxOk(req, s) {
    const h = String(req.headers.securitycontext || '').replace(/^ctx::/, '');
    return users[s.login].contexts.find((c) => `${c.role}.${c.org}.${c.cs}` === h);
  }

  async function space(req, res, url) {
    const s = session(req, res, url, 'space');
    if (!s) return;
    const p = decodeURIComponent(url.pathname.replace(/^\/space/, ''));
    const q = url.searchParams;
    const m = req.method;
    db.calls.push(`${m} ${p}`);
    const raw = m === 'GET' ? '' : await readBody(req);
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { return err(res, 400, 'bad JSON'); }
    if (p === '/resources/v1/application/CSRF') return send(res, 200, { success: true, csrf: { name: 'ENO_CSRF_TOKEN', value: s.csrf } });
    if (p === '/resources/modeler/pno/person') {
      const u = users[s.login];
      const byCs = {};
      u.contexts.forEach((c) => { (byCs[c.cs] = byCs[c.cs] || []).push({ organization: { name: c.org, title: c.org }, role: { name: c.role, nls: c.role } }); });
      return send(res, 200, { name: s.login, firstname: u.firstname, lastname: u.lastname,
        collabspaces: Object.entries(byCs).map(([name, couples]) => ({ name, title: name, couples })) });
    }
    if (m !== 'GET' && req.headers.eno_csrf_token !== s.csrf) return err(res, 403, 'Invalid CSRF token');
    const ctx = ctxOk(req, s);
    if (!ctx) return err(res, 403, 'Invalid security context');
    if (m !== 'GET' && !/\/(bulkfetch|locate|getNextStates|Locate)$/.test(p)) db.writes++;   // POSTs that only read don't count
    const login = s.login;

    // ---- engineering items
    const ENG = '/resources/v1/modeler/dseng/dseng:EngItem';
    if (p === ENG && m === 'POST') {
      const out = [];
      for (const spec of body.items || []) {
        const a = spec.attributes || {};
        const pn = a['dseng:EnterpriseReference'] && a['dseng:EnterpriseReference'].partNumber;
        if (pn && opts.partNumbers === 'reject') return err(res, 400, 'Attribute dseng:EnterpriseReference is not available: no Enterprise Item Numbering');
        if (pn && opts.partNumbers === 'unique' && db.usedPn.has(pn)) return err(res, 400, `Part number ${pn} already exists`);
        if (!a.title) return err(res, 400, 'title is required');
      }
      for (const spec of body.items) {
        const a = spec.attributes;
        const pn = a['dseng:EnterpriseReference'] && a['dseng:EnterpriseReference'].partNumber;
        if (pn) db.usedPn.add(pn);
        const now = Date.now();
        const it = { id: uid(), name: `prd-${tenant}-${String(++seq).padStart(8, '0')}`, title: a.title, description: a.description || '', revision: 'A.1',
          state: 'IN_WORK', owner: login, org: ctx.org, cs: ctx.cs, cestamp: stamp(), pn, created: now, modified: now };
        db.items.set(it.id, it); out.push(itemOut(it));
      }
      return send(res, 200, { totalItems: out.length, member: out });
    }
    if (p === `${ENG}/search`) {
      const t = String(q.get('$searchStr') || '').toLowerCase();
      const list = [...db.items.values()].filter((i) => indexed(i) && (`${i.title} ${i.description} ${i.name}`.toLowerCase().includes(t)));
      const top = Number(q.get('$top') || 50);
      return send(res, 200, { totalItems: list.length, member: list.slice(0, top).map(itemOut) });
    }
    if (p === `${ENG}/bulkfetch` && m === 'POST') {
      const list = (Array.isArray(body) ? body : []).map((id) => db.items.get(id)).filter(Boolean);
      return send(res, 200, { totalItems: list.length, member: list.map(itemOut) });
    }
    if (p === `${ENG}/locate` && m === 'POST') {
      const out = (body.referencedObjects || []).map((r) => {
        const inst = [...db.inst.values()].filter((x) => x.child === r.identifier && indexed(x));
        return { identifier: r.identifier, type: 'VPMReference', source: r.source, relativePath: r.relativePath,
          'dseng:EngInstance': { totalItems: inst.length, member: inst.map((x) => ({ id: x.id, name: x.name, type: 'VPMInstance',
            parentObject: { source: base + '/space', type: 'VPMReference', identifier: x.parent, relativePath: `${ENG}/${x.parent}` } })) } };
      });
      return send(res, 200, { totalItems: out.length, member: out });
    }
    let mm = /^\/resources\/v1\/modeler\/dseng\/dseng:EngItem\/([0-9A-F]+)(\/.*)?$/.exec(p);
    if (mm) {
      const [, id, rest = ''] = mm;
      const it = db.items.get(id);
      if (!it) return err(res, 404, `Object ${id} not found`);
      if (!rest && m === 'GET') return send(res, 200, { totalItems: 1, member: [itemOut(it)] });
      if (rest === '/dseng:EngInstance' && m === 'GET') {
        const list = [...db.inst.values()].filter((x) => x.parent === id);
        return send(res, 200, { totalItems: list.length, member: list.map((x) => ({ id: x.id, name: x.name, type: 'VPMInstance',
          referencedObject: { source: base + '/space', type: 'dseng:EngItem', identifier: x.child, relativePath: `${ENG}/${x.child}` } })) });
      }
      if (rest === '/dseng:EngInstance' && m === 'POST') {
        if (!['IN_WORK', 'PRIVATE'].includes(it.state)) return err(res, 400, `Modification not allowed: ${it.title} is ${it.state}`);
        const out = [];
        for (const spec of body.instances || []) {
          const ro = spec.referencedObject || {};
          if (!db.items.has(ro.identifier)) return err(res, 400, `Referenced object ${ro.identifier} not found`);
          if (!String(ro.relativePath || '').endsWith(ro.identifier)) return err(res, 400, 'relativePath does not match identifier');
        }
        for (const spec of body.instances) {
          const x = { id: uid(), parent: id, child: spec.referencedObject.identifier, name: (spec.attributes && spec.attributes.name) || 'inst', created: Date.now() };
          db.inst.set(x.id, x); out.push({ id: x.id, name: x.name, type: 'VPMInstance' });
        }
        it.modified = Date.now();
        return send(res, 200, { totalItems: out.length, member: out });
      }
      if (rest === '/dslc:changeControl' && m === 'GET') {
        const ctl = [...db.cas.values()].filter((c) => c.proposed.some((pc) => pc.where.identifier === id));
        return send(res, 200, { totalItems: 1, member: [{ 'Change Control Status': db.cc.has(id) ? 'ANY' : 'NONE',
          'Controlling Changes': (opts.changeControlLists ? ctl : []).map((c) => ({ source: base + '/space', type: 'Change Action', identifier: c.id, relativePath: `/resources/v1/modeler/dslc/changeaction/${c.id}` })) }] });
      }
      if (rest === '/dslc:changeControl' && m === 'POST') {
        if (it.state !== 'RELEASED') return err(res, 400, 'Change control can only be activated on released objects');
        db.cc.add(id); return send(res, 200, { status: 200, message: 'Change control activated' });
      }
      return err(res, 404, 'no such item route');
    }

    // ---- lifecycle
    const findObj = (id) => db.items.get(id) || db.docs.get(id) || db.cas.get(id);
    if (p === '/resources/v1/modeler/dslc/maturity/getNextStates') {
      const results = [];
      for (const { id } of body.data || []) {
        const o = findObj(id);
        if (!o) return err(res, 404, `Object ${id} not found`);
        if (db.cas.has(id)) {
          if (!opts.caMaturity) return err(res, 400, 'Maturity services do not support type Change Action');
          results.push({ id, nextStates: CA_NEXT[o.state] || [], maturityState: o.state, policy: 'Change Action' });
        } else {
          results.push({ id, nextStates: ITEM_NEXT[o.state] || [], maturityState: o.state, policy: db.docs.has(id) ? 'Document Release' : 'VPLM_SMB_Definition' });
        }
      }
      return send(res, 200, opts.lifecycleShape === 'results' ? { results } : { data: results, status: { code: 0 } });
    }
    if (p === '/resources/v1/modeler/dslc/maturity/changeState') {
      if (opts.refuseReleaseWith200 && (body.data || []).some((d) => d.nextState === 'RELEASED')) {
        return send(res, 200, { data: [], status: { code: 1, message: 'Release requires a Change Action (change control policy)' } });
      }
      // all or nothing, like a transaction
      for (const { id, nextState } of body.data || []) {
        const o = findObj(id);
        if (!o) return err(res, 404, `Object ${id} not found`);
        const isCA = db.cas.has(id);
        if (isCA && !opts.caMaturity) return err(res, 400, 'Maturity services do not support type Change Action');
        const allowed = (isCA ? CA_NEXT : ITEM_NEXT)[o.state] || [];
        if (!allowed.includes(nextState)) return err(res, 400, `Transition ${o.state} -> ${nextState} not allowed`);
        if (isCA && nextState === 'In Work' && !o.members.assignees.length) return err(res, 400, 'An assignee is required to start the Change Action');
        if (isCA && o.owner !== login) return err(res, 403, 'Only the owner can promote this Change Action');
        if (!isCA && nextState === 'RELEASED' && opts.releaseNeedsChildren) {
          const kids = [...db.inst.values()].filter((x) => x.parent === id).map((x) => db.items.get(x.child));
          const bad = kids.find((k) => !['RELEASED'].includes(k.state) && !body.data.some((d) => d.id === k.id && d.nextState === 'RELEASED'));
          if (bad) return err(res, 400, `Cannot release ${o.title}: child ${bad.title} is ${bad.state}`);
        }
        if (!isCA && nextState === 'FROZEN' && opts.freezeNeedsChildren) {
          // Cloud checks children against a copy that lags behind recent state changes.
          const seen = (k) => (Date.now() - (k.stateAt || 0) < opts.childCheckLagMs ? k.prevState : k.state);
          const kids = [...db.inst.values()].filter((x) => x.parent === id).map((x) => db.items.get(x.child))
            .concat([...db.docs.values()].filter((d) => d.parentId === id && d.rel === 'PLMDocConnection'));   // attached documents count too
          if (kids.some((k) => !['RELEASED', 'FROZEN'].includes(seen(k)))) {
            return err(res, 500, `You cannot change the maturity of "${o.title} A".\nReason: All its direct children must be in one of these maturity states: Released, Frozen.`);
          }
        }
      }
      const results = body.data.map(({ id, nextState }) => { const o = findObj(id); o.prevState = o.state; o.stateAt = Date.now(); o.state = nextState; o.cestamp = stamp(); o.modified = Date.now(); return { id, maturityState: nextState }; });
      return send(res, 200, opts.lifecycleShape === 'results' ? { results } : { data: results, status: { code: 0 } });
    }

    // ---- change actions
    const CA = '/resources/v1/modeler/dslc/changeaction';
    if (p === CA && m === 'POST') {
      if (!body.title || !body.description) return err(res, 400, 'title and description are required');
      const c = { id: uid(), name: `CA-${tenant.slice(-4)}-${String(++seq).padStart(8, '0')}`, title: body.title, description: body.description, seq,
        severity: body.severity || 'Medium', state: 'Prepare', owner: login, proposed: [], members: { assignees: [], reviewers: [] }, cestamp: stamp(), created: Date.now() };
      db.cas.set(c.id, c);
      return send(res, 200, caOut(c));
    }
    if (p === `${CA}/search`) {
      // Oldest first, like the cloud tenant; $searchStr matches owner, title, description.
      const t = String(q.get('$searchStr') || '').toLowerCase();
      const skip = Number(q.get('$skip') || 0);
      const list = [...db.cas.values()].sort((a, b) => a.seq - b.seq)
        .filter((c) => !t || `${c.owner} ${c.title} ${c.description}`.toLowerCase().includes(t))
        .slice(skip, skip + Number(q.get('$top') || 50));
      return send(res, 200, { changeAction: list.map((c) => ({ source: base + '/space', type: 'Change Action', identifier: c.id, relativePath: `${CA}/${c.id}` })) });
    }
    mm = /^\/resources\/v1\/modeler\/dslc\/changeaction\/([0-9A-F]+)(\/\w+)?$/.exec(p);
    if (mm) {
      const [, id, action] = mm;
      const c = db.cas.get(id);
      if (!c) return err(res, 404, `Change Action ${id} not found`);
      if (!action && m === 'GET') return send(res, 200, caOut(c, q.get('$fields') || ''));
      if (!action && m === 'PATCH') {
        if (body.cestamp !== c.cestamp) return err(res, 409, 'The object was modified by someone else (cestamp mismatch)');
        if (c.owner !== login) return err(res, 403, 'Only the owner can modify this Change Action');
        const isArr = Array.isArray(body.add);
        if (body.add && ((isArr && opts.caPatchForm === 'object') || (!isArr && opts.caPatchForm === 'array'))) return err(res, 400, 'Invalid payload for add');
        for (const facet of [].concat(body.add || [])) {
          for (const pc of facet.proposedChanges || []) {
            const it = db.items.get(pc.where && pc.where.identifier);
            if (!it) return err(res, 400, 'Proposed change object not found');
            const viewer = users[login].contexts.some((x) => x.cs === it.cs && x.org === it.org);
            if (!viewer) return err(res, 403, `No access to ${it.name}`);
            if (!c.proposed.some((x) => x.where.identifier === it.id)) c.proposed.push({ where: { ...pc.where }, target: pc.target, whats: pc.whats });
          }
          for (const mem of [].concat(facet.members || [])) {
            for (const a of mem.assignees || []) { if (!users[a]) return err(res, 400, `Unknown person ${a}`); if (!c.members.assignees.includes(a)) c.members.assignees.push(a); }
            for (const a of mem.reviewers || []) { if (!users[a]) return err(res, 400, `Unknown person ${a}`); if (!c.members.reviewers.includes(a)) c.members.reviewers.push(a); }
          }
        }
        c.cestamp = stamp();
        return send(res, 200, caOut(c, 'members,proposedChanges'));
      }
      if (action === '/cancel' && m === 'PUT') {
        if (!OPEN.has(c.state)) return err(res, 400, `Cannot cancel a ${c.state} Change Action`);
        c.state = 'Cancelled'; c.cestamp = stamp();
        return send(res, 200, caOut(c));
      }
      if (action === '/approve' && m === 'PUT') {
        if (c.state !== 'In Approval') return err(res, 400, 'Not in approval');
        if (!c.members.reviewers.includes(login)) return err(res, 403, 'You are not a reviewer of this Change Action');
        c.state = opts.approveCompletes ? 'Complete' : 'Approved'; c.cestamp = stamp();
        return send(res, 200, caOut(c));
      }
      return err(res, 404, 'no such change action route');
    }

    // ---- documents
    const DOCS = '/resources/v1/modeler/documents';
    if (p.startsWith(DOCS) && !opts.docs) return err(res, 404, 'Not Found');
    if (p === DOCS && m === 'POST') {
      const out = [];
      for (const spec of body.data || []) {
        const e = spec.dataelements || {};
        if (e.parentId) {
          if (!db.items.has(e.parentId)) return err(res, 400, 'parent not found');
          if (!docRels().includes(e.parentRelName)) return err(res, 400, `Relationship ${e.parentRelName} not allowed between VPMReference and Document`);
          if (opts.noLinksOnReleased && e.parentRelName === 'PLMDocConnection' && !['IN_WORK', 'PRIVATE'].includes(db.items.get(e.parentId).state)) {
            return send(res, 400, { success: false, statusCode: 400, error: 'No access to the user to perform this action' });
          }
        }
        const files = [];
        for (const f of (spec.relateddata && spec.relateddata.files) || []) {
          const up = db.receipts.get(f.dataelements && f.dataelements.receipt);
          if (!up) return err(res, 400, 'Invalid receipt');
          files.push({ id: uid(), title: f.dataelements.title, checksum: up.checksum });
        }
        const d = { id: uid(), name: `doc-${tenant}-${String(++seq).padStart(8, '0')}`, title: e.title || '', description: e.description || '',
          state: 'IN_WORK', revision: 'A', parentId: e.parentId || null, rel: e.parentRelName || null, files, created: Date.now() };
        db.docs.set(d.id, d); out.push(docOut(d));
      }
      return send(res, 200, { success: true, data: out });
    }
    if (p === `${DOCS}/files/CheckinTicket` && m === 'PUT') {
      const ticket = 'FCST-' + uid();
      db.fcsTickets.set(ticket, 'document');
      return send(res, 200, { success: true, data: [{ dataelements: { ticketURL: `${base}/fcs/servlet/fcs/checkin`, ticket, ticketparamname: '__fcs__jobTicket' } }] });
    }
    mm = /^\/resources\/v1\/modeler\/documents\/parentId\/([0-9A-F]+)$/.exec(p);
    if (mm) {
      const rel = q.get('parentRelName');
      if (!docRels().includes(rel)) return err(res, 400, 'Unknown relationship');
      const list = [...db.docs.values()].filter((d) => d.parentId === mm[1] && d.rel === rel);
      return send(res, 200, { success: true, data: list.map(docOut) });
    }
    mm = /^\/resources\/v1\/modeler\/documents\/([0-9A-F]+)$/.exec(p);
    if (mm) {
      const d = db.docs.get(mm[1]);
      return d ? send(res, 200, { success: true, data: [docOut(d)] }) : err(res, 404, 'Document not found');
    }
    // ---- derived outputs: check-in ticket, file server upload, register, locate
    const DSDO = '/resources/v1/modeler/dsdo';
    if (p.startsWith(DSDO) && !opts.derivedOutputs) return err(res, 404, 'Not Found');
    const refOf = (r) => db.items.get(r && (r.id || r.identifier));
    if (p === `${DSDO}/CheckinTicket` && m === 'POST') {
      if (!refOf(body.referencedObject)) return err(res, 400, 'referencedObject not found');
      const ticket = 'FCST-' + uid();
      db.fcsTickets.set(ticket, body.referencedObject.id);
      return send(res, 200, { success: true, statusCode: 200, data: { id: uid(), dataelements: { ticketURL: `${base}/fcs/servlet/fcs/checkin`, ticket } } });
    }
    if (p === `${DSDO}/dsdo:DerivedOutputs` && m === 'POST') {
      const it = refOf(body.referencedObject);
      if (!it) return err(res, 400, 'referencedObject not found');
      if (opts.dsdoCadOnly) return send(res, 400, { status: 400, message: 'Error in Adding Derived Outputs' });
      const files = [];
      for (const f of body.derivedoutputfiles || []) {
        const up = db.receipts.get(f.receipt);
        if (!up) return err(res, 400, 'Unknown receipt');
        if (up.checksum !== f.checksum) return err(res, 400, 'Checksum does not match the uploaded file');
        files.push({ id: f.filename, filename: f.filename, format: f.format, checksum: f.checksum, isSync: true, downloadable: true, isExternal: true });
      }
      const existing = [...db.dos.values()].find((x) => x.refId === it.id);
      const dobj = existing || { id: uid(), refId: it.id, files: [], created: Date.now() };
      dobj.files.push(...files);
      db.dos.set(dobj.id, dobj);
      return send(res, 200, { totalItems: 1, member: [{ derivedOutputs: { id: dobj.id, referencedObject: { source: '3DSpace', type: 'VPMReference', id: it.id }, derivedoutputfiles: dobj.files } }] });
    }
    if (p === `${DSDO}/dsdo:DerivedOutputs/Locate`) {
      const out = [];
      for (const r of [].concat(body.referencedObject || [])) {
        [...db.dos.values()].filter((x) => x.refId === (r.id || r.identifier)).forEach((x) => out.push({ derivedOutputs: {
          id: x.id, referencedObject: [{ source: '3DSpace', type: 'VPMReference', id: x.refId }], derivedoutputfiles: x.files } }));
      }
      return send(res, 200, { totalItems: out.length, member: out });
    }
    return err(res, 404, `No route ${m} ${p}`);
  }

  // ---------------------------------------------------------------- 3DCompass
  function compass(req, res, url) {
    const s = session(req, res, url, 'compass');
    if (!s) return;
    if (url.pathname === '/compass/resources/AppsMngt/api/v1/services') {
      return send(res, 200, { platforms: [{ id: tenant, displayName: 'Mock', services: [
        { id: '3DCompass', url: `${base}/compass` }, { id: '3DSpace', url: `${base}/space` }, { id: '3DSwym', url: `${base}/swym` }] }] });
    }
    return err(res, 404, 'no such compass route');
  }

  // Other teams' Change Actions, older than anything the tests create.
  db.addOtherCAs = (n) => {
    for (let i = 0; i < n; i++) {
      const c = { id: uid(), name: `CA-OLD-${String(++seq).padStart(6, '0')}`, title: `Unrelated change ${i}`, description: 'Other team', seq,
        severity: 'Low', state: i % 3 ? 'In Work' : 'Complete', owner: 'someone.else', proposed: [], members: { assignees: [], reviewers: [] }, cestamp: stamp(), created: Date.now() };
      db.cas.set(c.id, c);
    }
  };
  db.addOtherCAs(opts.preexistingCAs);

  // The file server (FCS): a multipart form with the ticket and the file; answers a receipt.
  async function fcs(req, res) {
    const raw = await readBody(req);
    const t = /name="__fcs__jobTicket"\r\n\r\n([^\r]+)\r\n/.exec(raw);
    const f = /name="file[^"]*"; filename="([^"]+)"\r\n(?:Content-Type:[^\r]*\r\n)?\r\n([\s\S]*?)\r\n--/.exec(raw);
    if (!t || !db.fcsTickets.has(t[1])) return send(res, 401, 'Invalid FCS ticket');
    if (!f) return send(res, 400, 'No file');
    db.fcsTickets.delete(t[1]);
    const receipt = 'RCPT-' + uid();
    db.receipts.set(receipt, { filename: f[1], checksum: crypto.createHash('md5').update(Buffer.from(f[2], 'latin1')).digest('hex') });
    return send(res, 200, `\n${receipt}\n`, { 'Content-Type': 'text/plain' });
  }

  server = http.createServer((req, res) => {
    const url = new URL(req.url, base);
    Promise.resolve().then(() => {
      if (url.pathname.startsWith('/fcs')) return fcs(req, res);
      if (url.pathname.startsWith('/passport')) return passport(req, res, url);
      if (url.pathname.startsWith('/space')) return space(req, res, url);
      if (url.pathname.startsWith('/compass')) return compass(req, res, url);
      return err(res, 404, 'unknown service');
    }).catch((e) => { if (!res.headersSent) err(res, 500, e.stack); });
  });

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({
      base, db, opts, tenant,
      passportUrl: `${base}/passport`, spaceUrl: `${base}/space`, compassUrl: `${base}/compass`,
      close: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(r); })
    });
  }));
}
