// Blast Radius seeder: HTTP, login and 3DSpace client.
// Node 18+ with no dependencies: global fetch, manual redirects and a small
// cookie jar, because 3DPassport (CAS) login is a dance of cookies and redirects.

export class SeedError extends Error {
  constructor(message, extra) { super(message); Object.assign(this, extra || {}); }
}

// ---------------------------------------------------------------- cookies
export class CookieJar {
  constructor() { this.cookies = []; } // { name, value, domain, hostOnly, path }

  _store(url, line) {
    const u = new URL(url);
    const parts = line.split(';').map((s) => s.trim());
    const eq = parts[0].indexOf('=');
    if (eq < 1) return;
    const c = { name: parts[0].slice(0, eq), value: parts[0].slice(eq + 1), domain: u.hostname, hostOnly: true, path: '/' };
    let expired = false;
    for (const attr of parts.slice(1)) {
      const [k, ...rest] = attr.split('=');
      const v = rest.join('=');
      const key = k.toLowerCase();
      if (key === 'domain' && v) { c.domain = v.replace(/^\./, '').toLowerCase(); c.hostOnly = false; }
      else if (key === 'path' && v) c.path = v;
      else if (key === 'max-age' && Number(v) <= 0) expired = true;
      else if (key === 'expires' && Date.parse(v) < Date.now()) expired = true;
    }
    this.cookies = this.cookies.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path));
    if (!expired) this.cookies.push(c);
  }

  absorb(url, res) {
    const list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? res.headers.get('set-cookie').split(/,(?=\s*[^;=\s]+=)/) : []);
    list.forEach((line) => this._store(url, line));
  }

  header(url) {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return this.cookies.filter((c) => {
      const domainOk = c.hostOnly ? host === c.domain : (host === c.domain || host.endsWith('.' + c.domain));
      return domainOk && u.pathname.startsWith(c.path);
    }).map((c) => c.name + '=' + c.value).join('; ');
  }

  has(url, pattern) {
    const host = new URL(url).hostname.toLowerCase();
    return this.cookies.some((c) => pattern.test(c.name) && (host === c.domain || host.endsWith('.' + c.domain)));
  }
}

// ---------------------------------------------------------------- http
// --debug prints every hop: method, URL (tickets and tokens redacted), status,
// cookie names (never values) and the start of any error body.
let trace = null;
export function setDebug(fn) { trace = fn; }
const SECRET_PARAMS = /([?&](?:ticket|lt|tgt|password|code|state|ENO_CSRF_TOKEN)=)[^&#]*/gi;
const redactUrl = (u) => String(u).replace(SECRET_PARAMS, '$1REDACTED');
const redactText = (t) => String(t).replace(/\b(LT|ST|TGT|TT|PGT)-[\w.-]+/g, '$1-REDACTED').replace(/("(?:value|lt|password|access_token)"\s*:\s*")[^"]*/gi, '$1REDACTED');

// Cloud 3DSpace needs the tenant id on requests that don't have a session yet.
export function withTenant(url, tenant) {
  if (!tenant || /[?&]tenant=/i.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'tenant=' + encodeURIComponent(tenant);
}

export async function http(jar, url, opts = {}) {
  let method = opts.method || 'GET';
  const headers = { ...(opts.headers || {}) };
  let body;
  if (opts.json !== undefined) { body = JSON.stringify(opts.json); headers['Content-Type'] = 'application/json'; }
  if (opts.form) { body = new URLSearchParams(opts.form).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  if (opts.body !== undefined) body = opts.body;
  let current = url;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 12); hop++) {
    const h = { ...headers };
    const cookie = jar.header(current);
    if (cookie) h.Cookie = cookie;
    let res;
    try {
      res = await fetch(current, { method, headers: h, body, redirect: 'manual' });
    } catch (e) {
      const cause = e.cause ? ` (${e.cause.code || e.cause.message})` : '';
      throw new SeedError(`Cannot reach ${new URL(current).origin}${cause}. Check the URL, VPN/proxy, or set platform.insecureTls for a self-signed certificate.`);
    }
    jar.absorb(current, res);
    const loc = res.headers.get('location');
    if (trace) {
      const names = (typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []).map((c) => c.split('=')[0]);
      trace(`${method} ${redactUrl(current)} -> ${res.status}${loc ? ` -> ${redactUrl(new URL(loc, current))}` : ''}${names.length ? ` [sets ${names.join(', ')}]` : ''}`);
    }
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, current).toString();
      // Browsers turn a redirected POST into a GET; servers expect the same.
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) {
        method = 'GET'; body = undefined; delete headers['Content-Type'];
      }
      current = next;
      continue;
    }
    const text = await res.text();
    if (trace && res.status >= 400) trace(`   body: ${redactText(text.replace(/\s+/g, ' ').slice(0, 300))}`);
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    return { status: res.status, ok: res.ok, url: current, data, text };
  }
  throw new SeedError(`Too many redirects starting at ${url}`);
}

export function errorText(r) {
  const d = r && r.data;
  let msg = '';
  if (d) {
    msg = (d.error && (d.error.message || d.error.description || (typeof d.error === 'string' ? d.error : '')))
      || d.message || d.errorMessage || d.error_description || d.errorMsg || '';
    if (!msg && Array.isArray(d.errors)) msg = d.errors.map((e) => e.message || JSON.stringify(e)).join('; ');
  }
  if (!msg && r && r.text) msg = r.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
  return msg || `HTTP ${r && r.status}`;
}

// ---------------------------------------------------------------- file server (FCS)
// Upload one file with a check-in ticket, as Dassault's SDK does: a multipart form
// with the ticket in "__fcs__jobTicket" and the file in "file". The answer is the receipt.
export async function uploadToFcs(ticketUrl, ticket, filename, bytes, { ticketField = '__fcs__jobTicket', fileField = 'file' } = {}) {
  const form = new FormData();
  form.append(ticketField, ticket);
  form.append(fileField, new Blob([bytes], { type: 'application/octet-stream' }), filename);
  let res;
  try {
    res = await fetch(ticketUrl, { method: 'POST', body: form });
  } catch (e) {
    throw new SeedError(`Cannot reach the file server at ${new URL(ticketUrl).origin} (${e.cause ? e.cause.code || e.cause.message : e.message})`);
  }
  const text = await res.text();
  if (trace) trace(`POST ${redactUrl(ticketUrl)} (file ${filename}) -> ${res.status}`);
  if (!res.ok) throw new SeedError(`The file server refused ${filename}: HTTP ${res.status} ${text.replace(/<[^>]+>/g, ' ').trim().slice(0, 160)}`, { status: res.status, detail: `HTTP ${res.status}` });
  const receipt = text.trim();
  if (!receipt || /<html/i.test(receipt)) throw new SeedError(`The file server returned no receipt for ${filename}`);
  return receipt;
}

// ---------------------------------------------------------------- platform URLs
// A cloud dashboard URL carries everything: https://r<tenant>-<region>-ifwe.3dexperience.3ds.com
export function cloudUrls(dashboardUrl) {
  if (!dashboardUrl) return null;
  const host = new URL(dashboardUrl).hostname;
  const m = /^(r\d+)-([a-z0-9]+)-ifwe\.(.+)$/i.exec(host);
  if (!m) return null;
  const [, tenant, region, rest] = m;
  return {
    tenant: tenant.toUpperCase(),
    passportGuess: `https://${region}.iam.${rest}`,
    compassUrl: `https://${tenant}-${region}-compass.${rest}/enovia`,
    spaceGuess: `https://${tenant}-${region}-space.${rest}/enovia`
  };
}

// Any protected URL redirects an anonymous caller to 3DPassport's login page;
// following that redirect tells us where 3DPassport lives (cloud or on-premise).
export async function discoverPassport(protectedUrl) {
  const r = await http(new CookieJar(), protectedUrl, { headers: { Accept: 'text/html' } }).catch(() => null);
  if (!r) return null;
  const u = new URL(r.url);
  const i = u.pathname.toLowerCase().lastIndexOf('/login');
  if (i < 0) return null;
  return u.origin + u.pathname.slice(0, i);
}

// ---------------------------------------------------------------- login
// Interactive-user login, the same CAS flow as Dassault's ws3dx SDK (UserPassport).
export async function passwordLogin(jar, passportUrl, username, password) {
  const p = passportUrl.replace(/\/+$/, '');
  const t = await http(jar, `${p}/login?action=get_auth_params`, { headers: { Accept: 'application/json' } });
  if (!t.data || !t.data.lt) {
    throw new SeedError(`3DPassport at ${p} did not return a login ticket (HTTP ${t.status}). Check platform.passportUrl.`);
  }
  const r = await http(jar, `${p}/login`, {
    method: 'POST', headers: { Accept: 'application/json' },
    form: { lt: t.data.lt, username, password, rememberMe: 'no' }
  });
  if (!jar.has(p, /^CASTGC/)) {
    // A refused login re-renders 3DPassport's HTML login page; say that instead of dumping it.
    const page = /<(!doctype|html|head|body)\b/i.test(r.text || '') || /\"lt\"\s*:/.test(r.text || '');
    const why = page ? 'the username or password was not accepted (3DPassport showed its login page again)' : errorText(r);
    throw new SeedError(`Login refused for "${username}": ${why}. Check the username (the one on your 3DEXPERIENCE ID profile, or your email) and password. ` +
      'If this platform uses SSO or two-factor sign-in, password login cannot work: use a batch service ' +
      '(auth: "batch" in the config) or a local account without SSO.');
  }
}

// Batch-service login (on-premise agents / SSO platforms), as in ws3dx BatchServicePassport.
export async function batchLogin(jar, passportUrl, serviceName, serviceSecret, userId) {
  const p = passportUrl.replace(/\/+$/, '');
  const t = await http(jar, `${p}/api/v2/batch/ticket?identifier=${encodeURIComponent(userId)}`, {
    headers: { Accept: 'application/json', 'DS-Service-Name': serviceName, 'DS-Service-Secret': serviceSecret }
  });
  const token = t.data && (t.data.access_token || t.data.accessToken);
  if (!token) throw new SeedError(`Batch service "${serviceName}" could not get a ticket for ${userId}: ${errorText(t)}`);
  const r = await http(jar, `${p}/api/login/cas/transient?tgt=${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' } });
  if (!jar.has(p, /^CASTGC/)) throw new SeedError(`Batch login for ${userId} failed: ${errorText(r)}`);
}

// Find 3DSpace through 3DCompass (cloud), the same lookup widgets do.
export async function discoverSpace(jar, compassUrl, tenant) {
  const r = await http(jar, `${compassUrl}/resources/AppsMngt/api/v1/services?platform=${encodeURIComponent(tenant)}`, { headers: { Accept: 'application/json' } });
  if (!r.ok || !r.data) return { url: null, reason: `3DCompass answered HTTP ${r.status}` };
  if (!tenant) return { url: null, reason: 'no tenant id' };
  const plat = (r.data.platforms || []).find((x) => (x.id || '').toUpperCase() === tenant) || (r.data.platforms || [])[0];
  const svc = plat && (plat.services || []).find((s) => /^3dspace$/i.test(s.id));
  if (!svc) return { url: null, reason: 'This platform has no 3DSpace service (no engineering data apps). Pick a tenant with engineering roles.' };
  return { url: svc.url.replace(/:443(?=\/|$)/, '').replace(/\/+$/, '') };
}

// ---------------------------------------------------------------- 3DSpace
const RANK = (role) => /Leader|Owner|Admin/i.test(role) ? 0 : /Author|Creator|Editor|Contributor/i.test(role) ? 1 : 2;

export class SpaceClient {
  constructor({ jar, spaceUrl, passportUrl, tenant, label, log }) {
    this.jar = jar;
    this.tenant = tenant || null;
    this.passport = passportUrl ? passportUrl.replace(/\/+$/, '') : null;
    this.space = spaceUrl.replace(/\/+$/, '');
    this.label = label;
    this.log = log || (() => {});
    this.csrf = null;
    this.context = null;
    this.login = null;
    this.calls = 0;
  }

  async connect(prefs = {}) {
    await this._csrf();
    const p = await this.call('GET', '/resources/modeler/pno/person?current=true&select=collabspaces&select=firstname&select=lastname', undefined, { noContext: true });
    this.login = p.name;
    this.displayName = [p.firstname, p.lastname].filter(Boolean).join(' ') || p.name;
    this.contexts = [];
    (p.collabspaces || []).forEach((cs) => (cs.couples || []).forEach((c) => {
      if (c.role && c.organization) {
        this.contexts.push({ value: `ctx::${c.role.name}.${c.organization.name}.${cs.name}`, role: c.role.name, org: c.organization.name, cs: cs.name, csTitle: cs.title || cs.name });
      }
    }));
    if (!this.contexts.length) throw new SeedError(`${this.label}: no 3DSpace roles found for ${this.login}. Grant the user a role in a collaborative space.`);
    if (prefs.securityContext) {
      const want = prefs.securityContext.startsWith('ctx::') ? prefs.securityContext : 'ctx::' + prefs.securityContext;
      if (!this.contexts.some((c) => c.value === want)) {
        throw new SeedError(`${this.label}: security context ${want} is not one of ${this.login}'s roles:\n  ${this.contexts.map((c) => c.value).join('\n  ')}`);
      }
      this.context = want;
    } else {
      const cands = this.contexts.filter((c) => (!prefs.collabSpace || c.cs === prefs.collabSpace || c.csTitle === prefs.collabSpace)
        && (!prefs.organization || c.org === prefs.organization));
      if (!cands.length) {
        throw new SeedError(`${this.label}: ${this.login} has no role in collaborative space "${prefs.collabSpace}". Available:\n  ${this.contexts.map((c) => c.value).join('\n  ')}`);
      }
      this.context = cands.sort((a, b) => RANK(a.role) - RANK(b.role))[0].value;
    }
    return this;
  }

  async _csrf() {
    const target = withTenant(`${this.space}/resources/v1/application/CSRF`, this.tenant);
    let r = await http(this.jar, target, { headers: { Accept: 'application/json' } });
    // Some servers answer API calls with 401 instead of redirecting to 3DPassport:
    // ask 3DPassport for a service ticket explicitly, then try again.
    if ((!r.ok || !r.data) && this.passport) {
      await http(this.jar, `${this.passport}/login?service=${encodeURIComponent(target)}`, { headers: { Accept: 'application/json' } });
      r = await http(this.jar, target, { headers: { Accept: 'application/json' } });
    }
    if (!r.ok || !r.data || !r.data.csrf) {
      throw new SeedError(`${this.label}: could not open a 3DSpace session at ${this.space} (HTTP ${r.status}: ${errorText(r)}). Check platform.spaceUrl and that the user has a 3DSpace role.`);
    }
    this.csrf = r.data.csrf.value;
  }

  async call(method, path, body, opts = {}) {
    const headers = { Accept: 'application/json' };
    if (this.context && !opts.noContext) headers.SecurityContext = this.context;
    if (method !== 'GET' && this.csrf) headers.ENO_CSRF_TOKEN = this.csrf;
    this.calls++;
    const r = await http(this.jar, withTenant(this.space + path, this.tenant), { method, headers, json: body });
    if (!r.ok) {
      const msg = errorText(r);
      if (!opts.retried && method !== 'GET' && (r.status === 403 || /csrf/i.test(msg))) {
        await this._csrf();
        return this.call(method, path, body, { ...opts, retried: true });
      }
      throw new SeedError(`${method} ${path.split('?')[0]} failed: HTTP ${r.status} ${msg}`, { status: r.status, path, detail: `HTTP ${r.status} ${msg}` });
    }
    return r.data;
  }
}

export const members = (b) => !b ? [] : Array.isArray(b) ? b : Array.isArray(b.member) ? b.member : [b];
export const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
