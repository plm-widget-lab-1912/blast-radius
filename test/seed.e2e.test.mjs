// End-to-end: seed a fake 3DEXPERIENCE platform, then point the widget's live
// adapter at it and check the analysis matches the widget's Demo mode.
// Run: node --test test/seed.e2e.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startMock } from './mock-3dx.mjs';
import { main } from '../seed/seed.mjs';
import { CookieJar, passwordLogin, http, errorText, cloudUrls } from '../seed/lib/client.mjs';

const require = createRequire(import.meta.url);
require('../src/br-core.js');
require('../src/br-engine.js');
require('../src/br-demo-data.js');
require('../src/br-adapter-demo.js');
const BR = require('../src/br-adapter-3dspace.js');
const E = BR.engine;

const CS = 'Common Space';
const USERS = {
  keman: { password: 'pw-keman', firstname: 'Keman', lastname: 'Singh', contexts: [
    { role: 'VPLMViewer', org: 'Volt Mobility', cs: 'Sandbox' },
    { role: 'VPLMProjectLeader', org: 'Volt Mobility', cs: CS }] },
  priya: { password: 'pw-priya', firstname: 'Priya', lastname: 'Nair', contexts: [{ role: 'VPLMCreator', org: 'Volt Mobility', cs: CS }] },
  arjun: { password: 'pw-arjun', firstname: 'Arjun', lastname: 'Mehta', contexts: [{ role: 'VPLMCreator', org: 'Volt Mobility', cs: CS }] },
  outsider: { password: 'pw-out', firstname: 'Out', lastname: 'Sider', contexts: [{ role: 'VPLMCreator', org: 'Other Org', cs: 'Elsewhere' }] }
};
process.env.BR_PW_MAIN = 'pw-keman';
process.env.BR_PW_COLLEAGUE = 'pw-priya';
process.env.BR_PW_ARJUN = 'pw-arjun';
process.env.BR_PW_OUTSIDER = 'pw-out';

const quiet = { step() {}, ok() {}, info() {}, warn() {}, fail() {} };
const noPrompt = (env) => (process.env[env] ? Promise.resolve(process.env[env]) : Promise.reject(new Error(`no ${env}`)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'br-seed-'));
const sorted = (a) => a.slice().sort();

function writeConfig(dir, mock, extra = {}) {
  const cfg = {
    platform: { passportUrl: mock.passportUrl, spaceUrl: mock.spaceUrl },
    users: {
      main: { username: 'keman', collabSpace: CS },
      colleague: { username: 'priya', collabSpace: CS },
      arjun: { username: 'arjun', collabSpace: CS }
    },
    dataOwner: 'main',
    changeActions: { default: 'colleague', 'CA-00455': 'arjun' },
    options: { waitForIndexMinutes: 1, pollSeconds: 0.2 },
    ...extra
  };
  const f = path.join(dir, 'config.json');
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2));
  return f;
}

async function run(mock, args, cfgExtra) {
  const dir = tmp();
  const cfg = writeConfig(dir, mock, cfgExtra);
  const r = await main(['--config', cfg, '--state-dir', path.join(dir, 'state'), '--out-dir', dir, ...args], quiet, { prompt: noPrompt });
  return { report: r, dir, cfg };
}
const runIn = (dir, cfg, args) => main(['--config', cfg, '--state-dir', path.join(dir, 'state'), '--out-dir', dir, ...args], quiet, { prompt: noPrompt });

// The widget's live adapter, signed in like a browser would be.
async function widgetAdapter(mock, login, password) {
  const jar = new CookieJar();
  await passwordLogin(jar, mock.passportUrl, login, password);
  const platform = {
    getServiceUrl: async () => mock.spaceUrl,
    request: async (url, o) => {
      const r = await http(jar, url, { method: o.method, headers: o.headers, body: o.data });
      if (!r.ok) { const e = new Error(errorText(r)); e.status = r.status; e.detail = errorText(r); throw e; }
      return { body: r.data };
    }
  };
  const mem = {};
  const a = new BR.SpaceAdapter({ platform, prefs: { get: (k) => mem[k] ?? null, set: (k, v) => { mem[k] = v; } } });
  await a.init();
  return a;
}

// Analysis keyed by item code instead of id, to compare with Demo mode.
function byCode(g) {
  const code = (id) => g.nodes[id].name;
  const r = E.ripple(g, { interchangeable: false, policy: 'revise' });
  const s = E.summarize(g, r);
  const conflicts = {};
  Object.entries(g.conflicts).forEach(([id, list]) => { conflicts[code(id)] = list.map((c) => c.level); });
  const act = {};
  Object.entries(r.act).forEach(([id, a]) => { act[code(id)] = a; });
  return { nodes: sorted(Object.keys(g.nodes).map(code)), top: sorted(g.topLevel.map(code)), conflicts, act, s };
}
async function demoAnalysis(code) {
  const mem = {};
  const d = new BR.DemoAdapter({ latency: 0, prefs: { get: (k) => mem[k] ?? null, set: (k, v) => { mem[k] = v; } }, user: 'T' });
  return byCode(await E.collect(d, code, { maxDepth: 6 }));
}

// ------------------------------------------------------------------ tests
test('cloud dashboard URL gives the tenant and service hosts', () => {
  const u = cloudUrls('https://r1132100867374-us1-ifwe.3dexperience.3ds.com/#dashboard:23abfc37/tabId:x');
  assert.equal(u.tenant, 'R1132100867374');
  assert.equal(u.spaceGuess, 'https://r1132100867374-us1-space.3dexperience.3ds.com/enovia');
  assert.equal(u.passportGuess, 'https://us1.iam.3dexperience.3ds.com');
  assert.equal(cloudUrls('https://plm.company.com/3ddashboard'), null);
});

test('fresh seed on a cooperative platform matches Demo mode, then reuse is a no-op', async () => {
  const mock = await startMock({ users: USERS });
  try {
    const { report, dir, cfg } = await run(mock, ['--mode', 'fresh', '--tag', 'T1']);
    assert.deepEqual(report.fallbacks, []);
    assert.equal(mock.db.items.size, 20);
    assert.equal(mock.db.inst.size, 169);
    assert.equal(mock.db.docs.size, 12);   // drawings and documents
    assert.equal([...mock.db.dos.values()].reduce((n, d) => n + d.files.length, 0), 3);   // placeholder STEP/PDF derived outputs
    report.items.forEach((i) => assert.equal(i.state.replace(/\W/g, ''), i.demoState.replace(/\W/g, ''), i.code));
    report.changeActions.forEach((c) => assert.equal(c.state, c.demoState, c.key));
    const owners = Object.fromEntries(report.changeActions.map((c) => [c.key, c.owner]));
    assert.deepEqual(owners, { 'CA-00431': 'priya', 'CA-00455': 'arjun', 'CA-00460': 'priya', 'CA-00472': 'priya', 'CA-00398': 'priya' });
    assert.equal(mock.db.cc.size, report.items.filter((i) => i.demoState === 'RELEASED').length);
    assert.ok(report.indexed);
    // Data owner used the Common Space context, not the first (viewer) one.
    assert.equal(report.context, `ctx::VPLMProjectLeader.Volt Mobility.${CS}`);

    // The widget, live, sees what Demo mode shows.
    const a = await widgetAdapter(mock, 'keman', 'pw-keman');
    for (const code of ['BRK-042', 'CEL-21700', 'SCR-M5-12']) {
      const id = report.items.find((i) => i.code === code).id;
      const live = byCode(await E.collect(a, id, { maxDepth: 6 }));
      const demo = await demoAnalysis(code);
      assert.deepEqual(live.nodes, demo.nodes, code + ' nodes');
      assert.deepEqual(live.top, demo.top, code + ' top-level');
      assert.deepEqual(live.conflicts, demo.conflicts, code + ' collisions');
      assert.deepEqual(live.act, demo.act, code + ' actions');
      // Derived outputs are seeded as placeholder files, so the whole summary matches, risk included.
      assert.equal(live.s.docs, demo.s.docs, code + ' documents');
      assert.equal(live.s.risk, demo.s.risk, code + ' risk');
    }
    const g = await E.collect(a, report.items.find((i) => i.code === 'BRK-042').id, { maxDepth: 6 });
    const n = g.nodes[report.items.find((i) => i.code === 'BRK-042').id];
    assert.equal(n.name, 'BRK-042');
    assert.equal(n.title, 'Mounting bracket, 2 mm steel');
    assert.equal(g.meta.closedIgnored, 1);

    // Reuse the same set: nothing to write.
    const writesBefore = mock.db.writes;
    const again = await runIn(dir, cfg, ['--mode', 'reuse', '--tag', 'T1']);
    assert.equal(again.writes, 0);
    assert.equal(mock.db.writes, writesBefore);
    assert.deepEqual(again.fallbacks, []);
    assert.deepEqual(again.items.map((i) => i.id), report.items.map((i) => i.id));

    // Fresh with an existing tag is refused; a new fresh set is independent.
    await assert.rejects(runIn(dir, cfg, ['--mode', 'fresh', '--tag', 'T1']), /already exists/);
    const second = await runIn(dir, cfg, ['--mode', 'fresh', '--tag', 'T2']);
    assert.equal(mock.db.items.size, 40);
    assert.notEqual(second.items[0].id, report.items[0].id);
  } finally { await mock.close(); }
});

test('reuse repairs a set: missing instances, a vanished CA, a closed CA', async () => {
  const mock = await startMock({ users: USERS });
  try {
    const { report, dir, cfg } = await run(mock, ['--tag', 'DEMO']);
    const id = (code) => report.items.find((i) => i.code === code).id;
    // Someone removed the Trail mount from the Trail frame (both still In Work / Frozen).
    for (const [k, x] of mock.db.inst) if (x.parent === id('FRM-300') && x.child === id('MNT-300')) mock.db.inst.delete(k);
    // CA-00460 got cancelled, CA-00472 deleted.
    const ca = (key) => report.changeActions.find((c) => c.key === key).id;
    mock.db.cas.get(ca('CA-00460')).state = 'Cancelled';
    mock.db.cas.delete(ca('CA-00472'));
    const fixed = await runIn(dir, cfg, ['--tag', 'DEMO']);
    assert.equal(mock.db.inst.size, 169);
    const c460 = fixed.changeActions.find((c) => c.key === 'CA-00460');
    const c472 = fixed.changeActions.find((c) => c.key === 'CA-00472');
    assert.notEqual(c460.id, ca('CA-00460'));
    assert.equal(c460.state, 'Prepare');
    assert.notEqual(c472.id, ca('CA-00472'));
    assert.deepEqual(fixed.changeActions.filter((c) => c.state !== c.demoState), []);
  } finally { await mock.close(); }
});

test('reuse finds Change Actions left over from earlier demos and can cancel them', async () => {
  const mock = await startMock({ users: USERS });
  try {
    const { report, dir, cfg } = await run(mock, ['--tag', 'DEMO']);
    // A demo created a CA on BRK-042 with the widget (as keman).
    const a = await widgetAdapter(mock, 'keman', 'pw-keman');
    const brk = report.items.find((i) => i.code === 'BRK-042').id;
    const made = await a.createChangeAction({ title: 'Demo CA', description: 'from the widget', proposed: [{ id: brk, target: 'NewVersion', why: 'demo' }] });
    const warned = [];
    const log = { ...quiet, warn: (s) => warned.push(s) };
    await main(['--config', cfg, '--state-dir', path.join(dir, 'state'), '--out-dir', dir, '--tag', 'DEMO'], log, { prompt: noPrompt });
    assert.ok(warned.some((w) => w.includes(made.name) && /reset-demo-cas/.test(w)));
    assert.equal(mock.db.cas.get(made.id).state, 'Prepare');
    await runIn(dir, cfg, ['--tag', 'DEMO', '--reset-demo-cas']);
    assert.equal(mock.db.cas.get(made.id).state, 'Cancelled');
  } finally { await mock.close(); }
});

test('strict platform: every refusal has a fallback and the run still finishes', async () => {
  const mock = await startMock({ users: USERS, options: { caMaturity: false, partNumbers: 'reject', docs: false, caPatchForm: 'object', derivedOutputs: false } });
  try {
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'S1']);
    const f = report.fallbacks.join('\n');
    assert.match(f, /Part numbers rejected/);
    assert.match(f, /Documents could not be created/);
    assert.match(f, /Derived outputs stopped at BRK-042\.stp \(HTTP 404/);
    assert.match(f, /CA-00431 .* stays Prepare instead of In Work/);
    assert.match(f, /CA-00398 .* cancelled instead/);
    assert.equal(report.changeActions.find((c) => c.key === 'CA-00398').state, 'Cancelled');
    report.items.forEach((i) => assert.equal(i.state.replace(/\W/g, ''), i.demoState.replace(/\W/g, ''), i.code));
    assert.equal(mock.db.items.size, 20);
    // Proposed changes went in through the object form of "add".
    assert.equal(mock.db.cas.get(report.changeActions[0].id).proposed.length, 2);
    // The widget still works: collisions are there, rated medium (Prepare).
    const a = await widgetAdapter(mock, 'keman', 'pw-keman');
    const live = byCode(await E.collect(a, report.items.find((i) => i.code === 'BRK-042').id, { maxDepth: 6 }));
    assert.deepEqual(live.conflicts['BRK-042'], ['medium']);
    assert.equal(live.s.docs, 0);
  } finally { await mock.close(); }
});

test('taken part numbers: retried with set-suffixed part numbers', async () => {
  const mock = await startMock({ users: USERS, options: { partNumbers: 'unique' } });
  try {
    mock.db.usedPn.add('EB-1000');
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'P1']);
    assert.match(report.fallbacks.join('\n'), /taken on this platform/);
    assert.equal(report.items.find((i) => i.code === 'BRK-042').partNumber, 'BRK-042-P1');
  } finally { await mock.close(); }
});

test('only one user: Change Actions fall back to the data owner; --ca-owner overrides', async () => {
  const mock = await startMock({ users: USERS });
  try {
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'U1', '--no-docs', '--max-instances', '2'], {
      users: { main: { username: 'keman', collabSpace: CS } }, changeActions: {}
    });
    assert.ok(report.changeActions.every((c) => c.owner === 'keman'));
    assert.match(report.fallbacks.join('\n'), /"colleague" is not configured/);
    assert.equal(mock.db.inst.size, BR.demoData.links.reduce((n, l) => n + Math.min(l[2], 2), 0));   // every link capped at 2
    const two = await run(mock, ['--mode', 'fresh', '--tag', 'U2', '--no-docs', '--no-change-control', '--ca-owner', 'all=arjun', '--ca-owner', 'CA-00431=colleague']);
    const owners = Object.fromEntries(two.report.changeActions.map((c) => [c.key, c.owner]));
    assert.equal(owners['CA-00431'], 'priya');
    assert.equal(owners['CA-00455'], 'arjun');
    assert.equal(owners['CA-00460'], 'arjun');
  } finally { await mock.close(); }
});

test('a CA owner outside the collaborative space gets a clear error', async () => {
  const mock = await startMock({ users: USERS });
  try {
    await assert.rejects(run(mock, ['--mode', 'fresh', '--tag', 'X1', '--no-docs'], {
      users: { main: { username: 'keman', collabSpace: CS }, colleague: { username: 'outsider', passwordEnv: 'BR_PW_OUTSIDER' } }, changeActions: {}
    }), /can see the items: same collaborative space/);
  } finally { await mock.close(); }
});

test('sign-in and config errors are explained', async () => {
  const mock = await startMock({ users: USERS });
  try {
    process.env.BR_PW_COLLEAGUE = 'wrong';
    await assert.rejects(run(mock, ['--dry-run']), /Login refused for "priya"/);
    process.env.BR_PW_COLLEAGUE = 'pw-priya';
    await assert.rejects(run(mock, ['--dry-run'], { users: { main: { username: 'keman', collabSpace: 'Nope' } } }), /no role in collaborative space "Nope"/);
    await assert.rejects(run(mock, ['--dry-run'], { users: { main: { username: 'keman', password: 'x' } } }), /Remove it/);
    await assert.rejects(run(mock, ['--ca-owner', 'CA-99999=main', '--dry-run']), /Unknown Change Action/);
    const dry = await run(mock, ['--dry-run']);
    assert.equal(dry.report.dryRun, true);
    assert.equal(mock.db.writes, 0);
  } finally { await mock.close(); }
});

test('example username and an HTML login page get plain-language errors', async () => {
  const mock = await startMock({ users: USERS, options: { loginFailHtml: true } });
  try {
    await assert.rejects(run(mock, ['--dry-run'], { users: { main: { username: 'your.login', collabSpace: CS } } }), /still the example "your.login"/);
    process.env.BR_PW_MAIN = 'wrong';
    await assert.rejects(run(mock, ['--dry-run'], { users: { main: { username: 'keman', collabSpace: CS } } }),
      (e) => /username or password was not accepted/.test(e.message) && !/<html|DOCTYPE|LT-/i.test(e.message));
  } finally { process.env.BR_PW_MAIN = 'pw-keman'; await mock.close(); }
});

test('3DPassport is found from the 3DSpace redirect; batch-service login works', async () => {
  const mock = await startMock({ users: USERS });
  try {
    process.env.BR_SERVICE_SECRET = 'agent-secret';
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'B1', '--no-docs', '--max-instances', '1'], {
      platform: { spaceUrl: mock.spaceUrl },
      users: { main: { username: 'keman', collabSpace: CS, auth: 'batch', serviceName: 'seed-agent' }, colleague: { username: 'priya', collabSpace: CS } },
      changeActions: {}
    });
    assert.equal(report.dataOwner, 'keman');
    assert.deepEqual(report.fallbacks, []);
  } finally { await mock.close(); }
});

test('3DSpace that answers 401 instead of redirecting still gets a session', async () => {
  const mock = await startMock({ users: USERS, options: { apiAnswers401: true } });
  try {
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'A1', '--no-docs', '--max-instances', '1']);
    assert.deepEqual(report.fallbacks, []);
  } finally { await mock.close(); }
});

test('cloud 3DSpace that needs ?tenant= on session setup', async () => {
  const mock = await startMock({ users: USERS, options: { requireTenantParam: true } });
  try {
    await assert.rejects(run(mock, ['--dry-run']), /tenant 'r1000000000001' does not exist/);
    const lines = [];
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'C1', '--no-docs', '--max-instances', '1'], {
      platform: { passportUrl: mock.passportUrl, spaceUrl: mock.spaceUrl, tenant: mock.tenant }
    });
    assert.deepEqual(report.fallbacks, []);
    // --debug traces hops without leaking secrets
    const dir = tmp();
    const cfg = writeConfig(dir, mock, { platform: { passportUrl: mock.passportUrl, spaceUrl: mock.spaceUrl, tenant: mock.tenant } });
    await main(['--config', cfg, '--state-dir', path.join(dir, 's'), '--out-dir', dir, '--dry-run', '--debug'], { ...quiet, print: (l) => lines.push(l) }, { prompt: noPrompt });
    const all = lines.join('\n');
    assert.match(all, /POST .*\/passport\/login -> 200 \[sets CASTGC\]/);
    assert.match(all, /ticket=REDACTED/);
    assert.doesNotMatch(all, /pw-keman|ST-[0-9A-F]{6}|TGT-[0-9A-F]{6}|CSRF-[0-9A-F]{6}/);
  } finally { await mock.close(); }
});

test('cloud tenant behaviour: lifecycle answers under "data", 300 older CAs, change control lists nothing', async () => {
  const mock = await startMock({ users: USERS, options: { preexistingCAs: 300 } });
  try {
    const { report, dir, cfg } = await run(mock, ['--mode', 'fresh', '--tag', 'K1', '--no-docs', '--max-instances', '1']);
    assert.deepEqual(report.fallbacks, []);
    report.items.forEach((i) => assert.equal(i.state.replace(/\W/g, ''), i.demoState.replace(/\W/g, ''), i.code));
    report.changeActions.forEach((c) => assert.equal(c.state, c.demoState, c.key));
    // The widget, signed in as the presenter, still finds the colleague's CAs (newest) and its own (by login).
    const a = await widgetAdapter(mock, 'keman', 'pw-keman');
    const live = byCode(await E.collect(a, report.items.find((i) => i.code === 'BRK-042').id, { maxDepth: 6 }));
    assert.deepEqual(live.conflicts, (await demoAnalysis('BRK-042')).conflicts);
    // 60 newer CAs from other teams push the colleague's CAs out of the widget's window: the reuse run says so.
    mock.db.addOtherCAs(60);
    const again = await runIn(dir, cfg, ['--tag', 'K1', '--no-docs', '--max-instances', '1']);
    assert.match(again.fallbacks.join('\n'), /not among the newest 50 of 365 Change Actions/);
  } finally { await mock.close(); }
});

test('spec-shaped lifecycle answers ("results") work too, and a 200 with an error status is a refusal', async () => {
  const mock = await startMock({ users: USERS, options: { lifecycleShape: 'results' } });
  try {
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'R1', '--no-docs', '--max-instances', '1']);
    assert.deepEqual(report.fallbacks, []);
    mock.opts.refuseReleaseWith200 = true;
    mock.opts.lifecycleShape = 'data';
    const { report: r2 } = await run(mock, ['--mode', 'fresh', '--tag', 'R2', '--no-docs', '--max-instances', '1'], { options: { waitForIndexMinutes: 1, pollSeconds: 0.2, lifecycleRetrySeconds: 0.2 } });
    assert.match(r2.fallbacks.join('\n'), /BRK-042 stays IN_WORK instead of RELEASED: IN_WORK -> RELEASED refused \(Release requires a Change Action/);
    // The knock-on effect is reported too: MNT-300 can't freeze over unreleased children.
    assert.match(r2.fallbacks.join('\n'), /MNT-300 stays IN_WORK instead of FROZEN/);
    assert.equal(r2.changeActions.find((c) => c.key === 'CA-00431').state, 'In Work');   // the rest still goes through
  } finally { await mock.close(); }
});

test('a children-maturity refusal right after the children were released is retried', async () => {
  const mock = await startMock({ users: USERS, options: { childCheckLagMs: 1200 } });
  try {
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'F1', '--no-docs', '--max-instances', '1'], { options: { waitForIndexMinutes: 1, pollSeconds: 0.2, lifecycleRetrySeconds: 1.5 } });
    assert.deepEqual(report.fallbacks, []);
    assert.equal(report.items.find((i) => i.code === 'MNT-300').state, 'FROZEN');
    // Without the retry it is the fallback seen on the cloud tenant.
    const { report: r2 } = await run(mock, ['--mode', 'fresh', '--tag', 'F2', '--no-docs', '--max-instances', '1'], { options: { waitForIndexMinutes: 1, pollSeconds: 0.2, lifecycleRetrySeconds: 0 } });
    assert.match(r2.fallbacks.join('\n'), /MNT-300 stays IN_WORK instead of FROZEN: .*direct children must be/);
  } finally { await mock.close(); }
});

test('CAD-only derived outputs: documents carrying the placeholder file, read by the widget as derived outputs', async () => {
  const mock = await startMock({ users: USERS, options: { dsdoCadOnly: true } });
  try {
    const { report, dir, cfg } = await run(mock, ['--mode', 'fresh', '--tag', 'D1']);
    assert.deepEqual(report.fallbacks, []);
    assert.equal(report.derivedOutputs.filter((d) => d.as === 'document').length, 3);
    const placeholders = [...mock.db.docs.values()].filter((d) => /derived output/i.test(d.description));
    assert.equal(placeholders.length, 3);
    assert.ok(placeholders.every((d) => d.files.length === 1 && d.state === 'RELEASED'));
    // MNT-300 is frozen although the platform counts its drawing as a child.
    assert.equal(report.items.find((i) => i.code === 'MNT-300').state, 'FROZEN');
    const a = await widgetAdapter(mock, 'keman', 'pw-keman');
    const live = byCode(await E.collect(a, report.items.find((i) => i.code === 'BRK-042').id, { maxDepth: 6 }));
    const demo = await demoAnalysis('BRK-042');
    assert.equal(live.s.docs, demo.s.docs);
    assert.equal(live.s.risk, demo.s.risk);
    // Reuse finds them again: nothing written.
    const again = await runIn(dir, cfg, ['--tag', 'D1']);
    assert.equal(again.writes, 0);
  } finally { await mock.close(); }
});

test('an already released set gets its placeholders through the link type released parts still take', async () => {
  const mock = await startMock({ users: USERS, options: { derivedOutputs: false, docRels: ['PLMDocConnection', 'Reference Document'] } });
  try {
    const { dir, cfg, report: first } = await run(mock, ['--tag', 'R9', '--no-wait']);
    assert.equal(first.items.find((i) => i.code === 'BRK-042').state, 'RELEASED');
    mock.opts.derivedOutputs = true; mock.opts.dsdoCadOnly = true;
    const again = await runIn(dir, cfg, ['--tag', 'R9', '--no-wait']);
    assert.deepEqual(again.fallbacks, []);
    const placeholders = [...mock.db.docs.values()].filter((d) => /derived output/i.test(d.description));
    assert.deepEqual(placeholders.map((d) => d.rel), ['Reference Document', 'Reference Document', 'Reference Document']);
    const a = await widgetAdapter(mock, 'keman', 'pw-keman');
    const live = byCode(await E.collect(a, first.items.find((i) => i.code === 'BRK-042').id, { maxDepth: 6 }));
    assert.equal(live.s.docs, (await demoAnalysis('BRK-042')).s.docs);
  } finally { await mock.close(); }
});

test('a platform with one link type and locked released parts gets a clear note', async () => {
  const mock = await startMock({ users: USERS, options: { derivedOutputs: false } });
  try {
    const { dir, cfg } = await run(mock, ['--tag', 'R8', '--no-wait']);
    mock.opts.derivedOutputs = true; mock.opts.dsdoCadOnly = true;
    const again = await runIn(dir, cfg, ['--tag', 'R8', '--no-wait']);
    assert.match(again.fallbacks.join('\n'), /Could not add BRK-042\.stp to BRK-042/);
  } finally { await mock.close(); }
});

test('where-used index lag: the seeder waits, or says so when it gives up', async () => {
  const mock = await startMock({ users: USERS, options: { indexLagMs: 700 } });
  try {
    const { report } = await run(mock, ['--mode', 'fresh', '--tag', 'L1', '--no-docs', '--max-instances', '1']);
    assert.ok(report.indexed);
    mock.opts.indexLagMs = 60000;
    const { report: r2 } = await run(mock, ['--mode', 'fresh', '--tag', 'L2', '--no-docs', '--max-instances', '1'], { options: { waitForIndexMinutes: 0.01, pollSeconds: 0.2 } });
    assert.equal(r2.indexed, false);
    assert.match(r2.fallbacks.join('\n'), /not fully indexed/);
  } finally { await mock.close(); }
});
