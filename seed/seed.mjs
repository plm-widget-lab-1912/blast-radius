#!/usr/bin/env node
// Blast Radius demo-data seeder.
// Creates the widget's showcase data (Volt E-Bikes: items, structure, documents,
// maturity, Change Actions owned by other users) on any 3DEXPERIENCE platform:
// cloud or on-premise, any tenant, any URL. Node 18+, no npm install needed.
//
//   node seed/seed.mjs --config seed/my-platform.json            (reuse the "DEMO" set, create what's missing)
//   node seed/seed.mjs --config seed/my-platform.json --mode fresh   (a brand-new tagged set)
//
// Run with --help for every option.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  CookieJar, SpaceClient, SeedError, passwordLogin, batchLogin,
  cloudUrls, discoverPassport, discoverSpace, http, setDebug
} from './lib/client.mjs';
import { buildDataset, DEFAULT_CA_OWNERS } from './lib/dataset.mjs';
import { Seeder, StateFile, autoTag } from './lib/seeder.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const HELP = `
Blast Radius demo-data seeder

Usage: node seed/seed.mjs --config <file> [options]

  -c, --config <file>        Platform + users config (see seed/config.example.json)
      --mode reuse|fresh     reuse (default): keep one set (tag "DEMO"), create only
                             what is missing, move states forward.
                             fresh: a brand-new set with a new tag every run.
      --tag <name>           Set name. Default: DEMO (reuse) or BRyymmdd-hhmm (fresh)
      --ca-owner <CA=user>   Who owns a Change Action, e.g. --ca-owner CA-00431=alice.
                             Repeatable. "all=<user>" sets the default owner.
      --data-owner <user>    User who owns items/structure/documents (default: config)
      --reviewer <user>      User set as reviewer on the Change Actions
      --max-instances <n>    Cap instances per link (the full set has 169)
      --no-docs              Skip documents
      --no-derived           Skip the placeholder STEP/PDF derived outputs
      --no-change-control    Don't activate change control on released items
      --no-wait              Don't wait for the where-used index
      --reset-demo-cas       reuse mode: cancel other open Change Actions on the set's
                             items (e.g. ones made with the widget in earlier demos)
      --dry-run              Sign in, check roles and print the plan; write nothing
      --debug                Print every HTTP hop (tickets, tokens and passwords redacted)
  -h, --help

Passwords are never read from the config file: set the environment variable named
by each user's "passwordEnv" (default BR_PW_<USERKEY>), or type them when asked.
`;

// ---------------------------------------------------------------- log
const tty = process.stdout.isTTY;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c(2), bold = c(1), green = c(32), yellow = c(33), red = c(31), cyan = c(36);
export const consoleLog = {
  step: (s) => console.log(`\n${bold(cyan('▸ ' + s))}`),
  ok: (s) => console.log(`  ${green('✓')} ${s}`),
  info: (s) => console.log(`  ${dim('·')} ${dim(s)}`),
  warn: (s) => console.log(`  ${yellow('!')} ${s}`),
  fail: (s) => console.log(`  ${red('✗')} ${s}`),
  print: (s) => console.log(s)
};

// ---------------------------------------------------------------- input
// Reads a secret from the terminal in raw mode: nothing typed or pasted is
// echoed (one * per character), on Windows, macOS and Linux alike.
export function promptHidden(question, stdin = process.stdin, out = process.stdout) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new SeedError(`${question.trim()} No terminal to ask in: set the environment variable instead.`));
  }
  return new Promise((resolve) => {
    let buf = '';
    out.write(question);
    const cleanup = () => { stdin.removeListener('data', onData); stdin.setRawMode(false); stdin.pause(); };
    const onData = (chunk) => {
      const text = String(chunk).replace(/\x1b\[20[01]~/g, '');   // bracketed-paste markers
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') { cleanup(); out.write('\n'); resolve(buf); return; }
        if (ch === '\u0003') { cleanup(); out.write('\n'); process.exit(130); }      // Ctrl+C
        if (ch === '\u0008' || ch === '\u007f') {                                    // Backspace
          if (buf.length) { buf = [...buf].slice(0, -1).join(''); out.write('\b \b'); }
          continue;
        }
        if (ch < ' ' || ch === '\x1b') continue;
        buf += ch;
        out.write('*');
      }
    };
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function secret(envName, label) {
  if (process.env[envName]) return process.env[envName];
  return promptHidden(`  Password for ${label} (or set ${envName}): `);
}

// ---------------------------------------------------------------- config
export function loadConfig(file) {
  if (!file) throw new SeedError('Missing --config. Copy seed/config.example.json, fill it in, and pass it with --config.', { exit: 2 });
  if (!fs.existsSync(file)) throw new SeedError(`Config file not found: ${file}`, { exit: 2 });
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new SeedError(`Config is not valid JSON: ${e.message}`, { exit: 2 }); }
  const p = cfg.platform || {};
  if (!p.dashboardUrl && !p.spaceUrl) throw new SeedError('Config: set platform.dashboardUrl (cloud) or platform.spaceUrl (on-premise).', { exit: 2 });
  const users = cfg.users || {};
  const keys = Object.keys(users).filter((k) => !k.startsWith('_'));
  if (!keys.length) throw new SeedError('Config: add at least one user under "users".', { exit: 2 });
  for (const k of keys) {
    const u = users[k];
    if (!u.username) throw new SeedError(`Config: users.${k}.username is missing.`, { exit: 2 });
    if (/^(your[._-]?login|colleague[._-]?login|second[._-]?id[._-]?login|service[._-]?user)$/i.test(u.username)) {
      throw new SeedError(`Config: users.${k}.username is still the example "${u.username}". Put the username you sign in to 3DEXPERIENCE with.`, { exit: 2 });
    }
    if ('password' in u) throw new SeedError(`Config: users.${k} has a "password". Remove it; use an environment variable (passwordEnv) or the prompt.`, { exit: 2 });
    u.auth = u.auth || 'password';
    if (!['password', 'batch'].includes(u.auth)) throw new SeedError(`Config: users.${k}.auth must be "password" or "batch".`, { exit: 2 });
    if (u.auth === 'batch' && !u.serviceName) throw new SeedError(`Config: users.${k}.serviceName is required for batch login.`, { exit: 2 });
    u.passwordEnv = u.passwordEnv || `BR_PW_${k.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
    u.serviceSecretEnv = u.serviceSecretEnv || 'BR_SERVICE_SECRET';
  }
  cfg.users = Object.fromEntries(keys.map((k) => [k, users[k]]));
  cfg.dataOwner = cfg.dataOwner || (users.main ? 'main' : keys[0]);
  if (!cfg.users[cfg.dataOwner]) throw new SeedError(`Config: dataOwner "${cfg.dataOwner}" is not a user key.`, { exit: 2 });
  cfg.changeActions = { ...DEFAULT_CA_OWNERS, ...Object.fromEntries(Object.entries(cfg.changeActions || {}).filter(([k]) => !k.startsWith('_'))) };
  cfg.options = cfg.options || {};
  return cfg;
}

// ---------------------------------------------------------------- connect
export async function connectAll(cfg, log, { prompt = secret } = {}) {
  const p = cfg.platform;
  if (p.insecureTls) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    log.warn('TLS certificate checks are OFF (platform.insecureTls). Use only on a trusted network; prefer NODE_EXTRA_CA_CERTS=<your CA file>.');
  }
  const cloud = cloudUrls(p.dashboardUrl);
  let spaceUrl = p.spaceUrl ? p.spaceUrl.replace(/\/+$/, '') : null;

  let passportUrl = p.passportUrl ? p.passportUrl.replace(/\/+$/, '') : null;
  if (!passportUrl) {
    const probe = (spaceUrl || (cloud && cloud.spaceGuess));
    passportUrl = probe ? await discoverPassport(`${probe}/resources/v1/application/CSRF`) : null;
    if (!passportUrl && cloud) passportUrl = cloud.passportGuess;
    if (!passportUrl) throw new SeedError('Could not find 3DPassport. Set platform.passportUrl (e.g. https://plm.company.com/3dpassport).', { exit: 2 });
  }
  log.info(`3DPassport: ${passportUrl}`);

  const clients = {};
  for (const [key, u] of Object.entries(cfg.users)) {
    const jar = new CookieJar();
    if (u.auth === 'batch') {
      const s = process.env[u.serviceSecretEnv] || await prompt(u.serviceSecretEnv, `batch service ${u.serviceName}`);
      await batchLogin(jar, passportUrl, u.serviceName, s, u.username);
    } else {
      const pw = await prompt(u.passwordEnv, `${key} (${u.username})`);
      await passwordLogin(jar, passportUrl, u.username, pw);
    }
    if (!spaceUrl) {
      if (cloud) {
        const d = await discoverSpace(jar, p.compassUrl || cloud.compassUrl, p.tenant || cloud.tenant);
        spaceUrl = d.url || cloud.spaceGuess;
        if (!d.url) log.info(`3DCompass lookup: ${d.reason}; trying ${spaceUrl}`);
      } else {
        throw new SeedError('Set platform.spaceUrl (e.g. https://plm.company.com/3dspace) for an on-premise platform.', { exit: 2 });
      }
      log.info(`3DSpace: ${spaceUrl}`);
    }
    const client = new SpaceClient({ jar, spaceUrl, passportUrl, tenant: p.tenant || (cloud && cloud.tenant), label: `${key} (${u.username})` });
    await client.connect({ collabSpace: u.collabSpace, organization: u.organization, securityContext: u.securityContext });
    clients[key] = client;
    log.ok(`${key}: ${client.displayName} (${client.login}) as ${client.context.replace('ctx::', '')}`);
  }
  return { clients, spaceUrl, passportUrl };
}

// ---------------------------------------------------------------- main
export async function main(argv = process.argv.slice(2), log = consoleLog, hooks = {}) {
  const { values } = parseArgs({
    args: argv, allowPositionals: false, options: {
      config: { type: 'string', short: 'c' }, mode: { type: 'string' }, tag: { type: 'string' },
      'ca-owner': { type: 'string', multiple: true }, 'data-owner': { type: 'string' }, reviewer: { type: 'string' },
      'max-instances': { type: 'string' }, 'no-docs': { type: 'boolean' }, 'no-derived': { type: 'boolean' }, 'no-change-control': { type: 'boolean' },
      'no-wait': { type: 'boolean' }, 'reset-demo-cas': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
      'state-dir': { type: 'string' }, 'out-dir': { type: 'string' }, debug: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
    }
  });
  if (values.help) { console.log(HELP); return null; }
  setDebug(values.debug ? (line) => (log.print || console.log)(`    ${dim(line)}`) : null);

  const cfg = loadConfig(values.config);
  const opt = cfg.options;
  const mode = values.mode || opt.mode || 'reuse';
  if (!['reuse', 'fresh'].includes(mode)) throw new SeedError('--mode must be "reuse" or "fresh".', { exit: 2 });
  const tag = values.tag || (mode === 'fresh' ? autoTag() : (opt.tag || 'DEMO'));
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,30}$/.test(tag)) throw new SeedError('--tag: 2-31 letters, digits, - or _.', { exit: 2 });
  for (const pair of values['ca-owner'] || []) {
    const [k, u] = pair.split('=');
    if (!k || !u) throw new SeedError(`--ca-owner "${pair}": use CA-00431=userkey or all=userkey.`, { exit: 2 });
    if (!cfg.users[u]) throw new SeedError(`--ca-owner: "${u}" is not a user key in the config (${Object.keys(cfg.users).join(', ')}).`, { exit: 2 });
    cfg.changeActions[k === 'all' ? 'default' : k] = u;
  }
  if (values['data-owner']) cfg.dataOwner = values['data-owner'];
  if (!cfg.users[cfg.dataOwner]) throw new SeedError(`dataOwner "${cfg.dataOwner}" is not a user key.`, { exit: 2 });
  const reviewer = values.reviewer || cfg.reviewer || cfg.dataOwner;
  const dataset = buildDataset();
  const unknownCA = Object.keys(cfg.changeActions).filter((k) => k !== 'default' && !dataset.changeActions.some((x) => x.key === k));
  if (unknownCA.length) throw new SeedError(`Unknown Change Action key(s): ${unknownCA.join(', ')}. Known: ${dataset.changeActions.map((x) => x.key).join(', ')}.`, { exit: 2 });

  log.step(`Blast Radius seeder · ${mode} · set ${tag}`);
  const { clients, spaceUrl } = await connectAll(cfg, log, hooks);

  // Everyone who touches the data should share the data owner's collaborative space.
  const owner = clients[cfg.dataOwner];
  const ownerCs = owner.context.split('.').slice(2).join('.');
  Object.entries(clients).forEach(([k, cl]) => {
    const cs = cl.context.split('.').slice(2).join('.');
    if (cs !== ownerCs) log.warn(`${k} works in collaborative space "${cs}", the data is in "${ownerCs}". If ${k} can't see the items, set users.${k}.collabSpace to "${ownerCs}".`);
  });

  const stateDir = values['state-dir'] || path.join(HERE, '.state');
  const host = new URL(spaceUrl).host.replace(/[^a-z0-9.-]/gi, '_');
  const state = new StateFile(path.join(stateDir, `${host}.json`));
  const options = {
    partNumbers: opt.partNumbers !== false,
    documents: !values['no-docs'] && opt.documents !== false,
    derivedOutputs: !values['no-derived'] && opt.derivedOutputs !== false,
    changeControl: !values['no-change-control'] && opt.changeControl !== false,
    maxInstancesPerLink: Number(values['max-instances'] ?? opt.maxInstancesPerLink ?? 0) || 0,
    waitForIndexMinutes: values['no-wait'] ? 0 : (opt.waitForIndexMinutes ?? 10),
    pollSeconds: opt.pollSeconds ?? 15,
    lifecycleRetrySeconds: opt.lifecycleRetrySeconds ?? 10,
    resetDemoCas: !!values['reset-demo-cas']
  };

  if (values['dry-run']) {
    const existing = state.set(tag);
    log.step('Plan (dry run, nothing written)');
    log.info(`Set ${tag}: ${existing ? `exists (from ${existing.created}), reuse will verify and complete it` : mode === 'reuse' ? 'not in the local state file; reuse will search the platform, then create what is missing' : 'new'}`);
    const inst = dataset.links.reduce((s, l) => s + (options.maxInstancesPerLink ? Math.min(l.qty, options.maxInstancesPerLink) : l.qty), 0);
    log.info(`${dataset.items.length} items, ${new Set(dataset.links.map((l) => l.parent)).size} assemblies, ${inst} instances, ${options.documents ? dataset.docs.length : 0} documents, ${options.derivedOutputs ? dataset.derived.length : 0} derived outputs, owned by ${cfg.dataOwner} (${owner.login})`);
    dataset.changeActions.forEach((s) => {
      const k = cfg.changeActions[s.key] || cfg.changeActions.default;
      const who = clients[k] ? `${k} (${clients[k].login})` : `${cfg.dataOwner} (fallback: "${k}" not configured)`;
      log.info(`${s.key} "${s.title}" → ${s.state}, owner ${who}, on ${s.proposed.join(', ')}`);
    });
    return { dryRun: true, tag, mode };
  }

  const seeder = new Seeder({
    clients, dataOwner: cfg.dataOwner, caOwners: cfg.changeActions, reviewer,
    dataset, state, mode, tag, options, log
  });
  const report = await seeder.run();

  const outDir = values['out-dir'] || path.join(HERE, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${host}-${tag}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  printSummary(report, outFile, log);
  return report;
}

function printSummary(r, outFile, log) {
  const out = log.print || (() => {});
  log.step('Summary');
  const pad = (s, n) => String(s).padEnd(n);
  out(dim(`  ${pad('Item', 11)}${pad('State', 10)}${pad('Demo', 10)}Id`));
  r.items.forEach((i) => {
    const same = String(i.state).replace(/[^A-Z]/gi, '').toUpperCase() === i.demoState.replace(/_/g, '');
    out(`  ${pad(i.code, 11)}${(same ? (x) => x : yellow)(pad(i.state, 10))}${pad(i.demoState, 10)}${dim(i.id)}`);
  });
  const nw = Math.max(6, ...r.changeActions.map((ca) => String(ca.name).length)) + 2;
  const ow = Math.max(7, ...r.changeActions.map((ca) => String(ca.owner).length)) + 2;
  out(dim(`\n  ${pad('Change Action', 16)}${pad('Name', nw)}${pad('Owner', ow)}State`));
  r.changeActions.forEach((ca) => {
    const same = String(ca.state).replace(/\s/g, '').toUpperCase() === ca.demoState.replace(/\s/g, '').toUpperCase();
    out(`  ${pad(ca.key, 16)}${pad(ca.name, nw)}${pad(ca.owner, ow)}${(same ? (x) => x : yellow)(ca.state)}${same ? '' : dim(` (demo: ${ca.demoState})`)}`);
  });
  if (r.fallbacks.length) {
    out(`\n  ${yellow(bold(`${r.fallbacks.length} fallback(s)`))} ${dim('(the demo still works; see above for the effect of each)')}`);
  } else {
    out(`\n  ${green(bold('No fallbacks: the platform matches the widget\'s Demo mode.'))}`);
  }
  out(`\n  ${bold('In the widget')} (Data source: Live or Auto), search and open:`);
  r.scenarios.forEach((s) => out(`    ${bold(s.code)}  ${s.headline}  ${dim(s.id)}`));
  out(`  ${dim(`Set ${r.tag}, ${r.writes} write call(s). Report: ${outFile}`)}`);
  if (!r.indexed) out(`  ${yellow('Where-used was still indexing when the run ended; give it a few minutes.')}`);
}

// Run as a script.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    consoleLog.fail(e instanceof SeedError ? e.message : (e.stack || String(e)));
    process.exit(e.exit || 1);
  });
}

export { http };
