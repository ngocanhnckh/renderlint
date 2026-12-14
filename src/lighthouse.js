// The optional Lighthouse pass (`--lighthouse` / `lighthouse: true` in the config): run Lighthouse's
// SEO, best-practices and accessibility audits on renderlint's own browser and merge what they find
// into the report, as findings of the `lighthouse` rule. `lighthouse` is an optional peer dependency:
// imported lazily, and one clear line when it isn't installed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Audits renderlint already covers better (from the rendered geometry or pixels), or that misfire on
// a dev server / a test fixture: reporting them again as `lighthouse` findings would duplicate
// renderlint's own or add noise. `tap-targets`, `viewport` and `font-size` are gone in Lighthouse v12
// (Lighthouse 13.8 in devDependencies); the renderlint rules that cover them (`tap-target`,
// missing-viewport-meta / zoom-disabled, font-size-min / input-zoom) are the ones that fire.
const COVERED = new Set([
  'color-contrast',      // contrast: measured on the real pixels behind each glyph (gradients, images, opacity)
  'tap-targets',         // tap-target (Lighthouse ≤ v11 only; renamed target-size in v12)
  'target-size',         // tap-target
  'image-alt',           // missing-alt
  'input-image-alt',     // missing-alt (alt of <input type=image>, read as its accessible name)
  'svg-img-alt',         // missing-alt (role=img without a name, in unlabeled-control)
  'viewport',            // missing-viewport-meta / zoom-disabled (Lighthouse ≤ v11 only; meta-viewport in v12)
  'meta-viewport',       // zoom-disabled
  'html-has-lang',       // html-lang
  'html-lang-valid',     // html-lang
  'font-size',           // font-size-min / input-zoom (Lighthouse ≤ v11 only)
  'errors-in-console',   // console-error
  'http-status-code',    // page-error (renderlint reports the page's HTTP status itself; the pass also skips httpStatus ≥ 400)
  'image-aspect-ratio',  // image-distortion
  'label-content-name-mismatch', // label-in-name
  'button-name',         // unlabeled-control
  'link-name',           // unlabeled-control
  'label',               // unlabeled-control
  'input-button-name',   // unlabeled-control
  'select-name',         // unlabeled-control
  'valid-source-maps',   // dev-only noise on a dev server
  'inspector-issues',    // generic catch-all (mixed content, deprecation notices); per-case noise
  'robots-txt',          // dev servers (and SPAs) serve index.html for /robots.txt: a false alarm, once per page
  // kept on purpose: aria-valid-attr-value (aria-* with a value of the wrong kind; renderlint's
  // aria-reference checks only id references), aria-deprecated-role, crawlable-anchors, …
]);

// Lighthouse's mobile form factor is a phone; desktop covers tablets and monitors.
const DESKTOP_CONFIG = {
  extends: 'lighthouse:default',
  settings: { formFactor: 'desktop', screenEmulation: { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false } },
};

const CATEGORIES = ['seo', 'best-practices', 'accessibility'];
const MAX_NODE_FINDINGS = 25; // per audit
const STARTUP_TIMEOUT = 15000; // ms for a spawned Chromium to print its DevTools port

// Normalize the config value: false | true | { categories, onlyAudits, skipAudits } →
// null (off) or { categories, onlyAudits, skipAudits }. Throws on nonsense.
export function normalizeLighthouse(v) {
  if (v === undefined || v === null || v === false) return null;
  if (v === 'true') v = true;
  if (v === 'false') return null;
  if (v === true) return { categories: CATEGORIES, onlyAudits: undefined, skipAudits: undefined };
  if (typeof v === 'string') return { categories: v.split(',').map((s) => s.trim()).filter(Boolean), onlyAudits: undefined, skipAudits: undefined };
  if (typeof v === 'object' && !Array.isArray(v)) {
    const categories = v.categories === undefined ? CATEGORIES : v.categories;
    if (!Array.isArray(categories) || categories.some((c) => typeof c !== 'string')) throw new Error('renderlint: "lighthouse.categories" must be a list of categories, e.g. ["seo", "best-practices", "accessibility"]');
    for (const k of ['onlyAudits', 'skipAudits']) if (v[k] !== undefined && !(Array.isArray(v[k]) && v[k].every((a) => typeof a === 'string'))) throw new Error(`renderlint: "lighthouse.${k}" must be a list of audit ids`);
    return { categories, onlyAudits: v.onlyAudits, skipAudits: v.skipAudits };
  }
  throw new Error(`renderlint: "lighthouse" must be true, false or { categories, onlyAudits, skipAudits } (got ${JSON.stringify(v)})`);
}

// Chromium executables, in the order launchBrowser tries them (RENDERLINT_CHROME, the bundled
// Chromium, an installed Chrome/Edge, a cached Playwright one). No install on demand: the main
// checks already have a browser by the time the pass runs.
async function chromiumCandidates() {
  const out = [];
  if (process.env.RENDERLINT_CHROME) out.push(process.env.RENDERLINT_CHROME);
  try {
    const { chromium } = await import('playwright');
    const exe = chromium.executablePath();
    if (exe && existsSync(exe)) out.push(exe);
  } catch { /* no playwright bundled path */ }
  try {
    const { systemChromes, cachedChromiums } = await import('./browser.js');
    out.push(...systemChromes(), ...cachedChromiums());
  } catch { /* older browser.js without the exports */ }
  return Array.from(new Set(out)).filter((p) => p && existsSync(p));
}

// --no-sandbox only where it's needed: as root (CI containers) Chromium refuses to start without it,
// and on hosts that block the sandbox's user namespaces (Ubuntu 23.10+'s AppArmor restriction, or a
// distro with unprivileged user namespaces off) it aborts with "No usable sandbox!".
function needsNoSandbox() {
  if (process.platform !== 'linux') return false;
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  const read = (p) => { try { return readFileSync(p, 'utf8').trim(); } catch { return null; } };
  return read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1' || read('/proc/sys/kernel/unprivileged_userns_clone') === '0';
}

// A plain Chromium of the pass's own (renderlint's launch flags are for what renderlint measures;
// the pass renders nothing it measures). Resolves to { port, close }; on any failure close() is
// safe to call, kills nothing stray, and removes the profile dir.
function spawnChromium(exe) {
  const dir = mkdtempSync(join(tmpdir(), 'rl-lighthouse-'));
  const sandbox = needsNoSandbox() ? ['--no-sandbox'] : [];
  // detached: the browser gets its own process group, so close() can signal every child of Chromium's
  // (renderers/GPU keep writing to the profile after the main process dies: rm then leaves a dir that
  // reappears). kill(-pid) with a signal sends, with no pid it throws — spawn ENOENT hits the 'error' path.
  const proc = spawn(exe, [...sandbox, '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  let settled = false, exited = false, err = '';
  proc.stderr.on('data', (d) => { err += d; });
  const port = new Promise((resolve, reject) => {
    const fail = (why) => { if (!settled) { settled = true; reject(new Error(`renderlint: Chromium for --lighthouse ${why}: ${err.trim().split('\n').pop() || '(no output)'}`.replace(/: $/, ''))); } };
    proc.once('error', (e) => fail(`could not start (${String(e && e.message || e).split('\n')[0]})`));
    proc.once('exit', () => { exited = true; fail('exited before it was ready'); });
    const timer = setTimeout(() => fail(`didn't answer within ${STARTUP_TIMEOUT / 1000}s`), STARTUP_TIMEOUT);
    timer.unref && timer.unref();
    proc.stderr.on('data', () => {
      if (settled) return;
      const m = err.match(/DevTools listening on ws:\/\/\S+:(\d+)\//);
      if (m) { settled = true; clearTimeout(timer); resolve(+m[1]); }
    });
  });
  const close = async () => {
    try { proc.stderr.destroy(); } catch { /* gone */ } // drop our end: an undrained stderr pipe (a hung wrapper) would keep this process alive
    try { if (!exited) process.kill(-proc.pid, 'SIGTERM'); } catch { try { if (!exited) proc.kill(); } catch { /* already gone */ } }
    // Wait for the process to exit before removing the profile: Chromium still writes while it dies
    // (ENOTEMPTY on rmSync otherwise), but never block the run on a hung browser.
    if (!exited) await Promise.race([new Promise((r) => proc.once('exit', r)), new Promise((r) => setTimeout(r, 3000))]);
    // Stragglers (a renderer the main process never reaped) recreate the dir after rmSync: retry once.
    for (let i = 0; i < 5 && existsSync(dir); i++) {
      if (i) await new Promise((r) => setTimeout(r, 250));
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* leftovers in tmp are harmless */ }
    }
  };
  return { port, close };
}

// The Lighthouse audits ask for their artifacts over CDP, which a Playwright page can't serve, so the
// pass gets a debugging port of its own: the shared browser's when renderlint was given --cdp, else a
// plain Chromium launched for the pass. Never throws: returns { error } and the pass is skipped.
export async function lighthouseBrowser(browser, { log = () => {} } = {}) {
  const remote = browser && browser.__renderlint;
  if (remote) {
    if (/^ws(s)?:\/\//i.test(remote.cdp)) return { error: `--lighthouse needs the browser's debugging port; a CDP websocket endpoint (${remote.cdp}) isn't supported (pass host:port)` };
    let u;
    try { u = new URL(/^https?:\/\//i.test(remote.cdp) ? remote.cdp : 'http://' + remote.cdp); } catch { return { error: `--lighthouse can't read the debugging host:port from ${remote.cdp}` }; }
    if (!u.port) return { error: `--lighthouse can't read the debugging port from ${remote.cdp}` };
    return { port: +u.port, hostname: u.hostname, close: async () => {} };
  }
  const candidates = await chromiumCandidates();
  if (!candidates.length) return { error: 'no Chromium found (set RENDERLINT_CHROME=/path/to/chrome or run `npx playwright install chromium`)' };
  let last;
  for (const exe of candidates) {
    const b = spawnChromium(exe);
    try { return { port: await b.port, close: b.close }; } catch (e) { last = e; await b.close(); }
  }
  return { error: String(last && last.message || last || 'could not launch Chromium').split('\n')[0] };
}

// CDP cookies for the session's Playwright ones (Network.setCookies). httpOnly/expiry are not in
// the config's storage format: the values are, and the session's own cookies (from storageState or
// a real login) keep theirs.
function cdpCookies(cookies) {
  const out = [];
  for (const c of cookies || []) {
    if (!c || !c.name || typeof c.value !== 'string') continue;
    const one = { name: c.name, value: c.value, path: c.path || '/' };
    if (c.domain) one.domain = c.domain;
    else if (c.url && /^https?:/.test(c.url)) one.url = c.url;
    else continue;
    if (c.httpOnly) one.httpOnly = true;
    if (c.secure) one.secure = true;
    if (typeof c.expires === 'number' && c.expires > 0) one.expires = c.expires;
    if (c.sameSite === 'Strict' || c.sameSite === 'Lax') one.sameSite = c.sameSite;
    out.push(one);
  }
  return out;
}

// One CDP command over a fresh websocket; resolves to the result, or null on any failure.
function cdpSend(wsUrl, method, params, timeout = 5000) {
  return new Promise((resolve) => {
    let ws;
    try { ws = new WebSocket(wsUrl); } catch { return resolve(null); }
    const done = (v) => { clearTimeout(timer); try { ws.close(); } catch { /* gone */ } resolve(v); };
    const timer = setTimeout(() => done(null), timeout);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onerror = () => done(null);
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id === 1) done(m.error ? null : (m.result || {}));
    };
  });
}

// Give the pass's fresh browser profile a role's session (auth / roles): the cookies over CDP, on a page
// of the default profile, which the page Lighthouse opens shares. localStorage, sessionStorage and IndexedDB
// don't carry over: a guard reading only those is caught by the redirect check below (the page is skipped,
// not misreported). null: sign the pass's browser out (clear what an earlier role's page set). Resolves to
// true when the session was applied (or there was nothing to apply), false when it couldn't be — the caller
// skips this session's pages rather than audit them signed out.
async function applySession(port, session, log) {
  const cookies = cdpCookies(session && session.storageState && session.storageState.cookies);
  let pageWs;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
    const targets = await res.json();
    pageWs = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
  } catch (e) {
    if (log) log(`  --lighthouse couldn't reach the browser's CDP endpoint to apply the session: ${String(e && e.message || e).split('\n')[0]}`);
    return false;
  }
  if (!pageWs) {
    if (log) log('  --lighthouse could not apply the session cookies (CDP failed); pages behind a sign-in are skipped.');
    return false;
  }
  await cdpSend(pageWs, 'Network.clearBrowserCookies'); // drop the previous page's session before this one
  const ok = !cookies.length || (await cdpSend(pageWs, 'Network.setCookies', { cookies })) !== null;
  if (log) {
    if (ok) log('  --lighthouse runs with the signed-in session (cookies; localStorage and the like don\'t carry).');
    else log('  --lighthouse could not apply the session cookies (CDP failed); pages behind a sign-in are skipped.');
  }
  return ok;
}

// Lighthouse keeps process-global state (its timing marks): two runs at once in one process break each
// other ("no known mark: lh:runner:gather", and that page gets no findings). Concurrent check() calls (the
// API, parallel tests) therefore queue their Lighthouse runs, one at a time per process.
let lighthouseQueue = Promise.resolve();
function oneAtATime(fn) {
  const run = lighthouseQueue.then(fn, fn);
  lighthouseQueue = run.catch(() => {});
  return run;
}

// Runs Lighthouse on `urls` and returns renderlint findings (rule `lighthouse`, one per failing audit,
// or one per node the audit names, capped). Never throws for a single page: a failed page is logged and skipped.
// `urls` entries are `{ url, status?, session? }`: status is what the checks saw (httpStatus ≥ 400, an auth
// redirect, an access-denied screen → skipped here too), session the signed-in state of the role that saw it
// (the cookies are applied to the pass's browser per page, so pages of different roles get different cookies).
// `_import` / `_browser` are test seams (simulating the lighthouse package, present or not, and the
// browser resolution).
export async function lighthousePass({ urls, config, log = () => {}, _import, _browser }) {
  let mod;
  try { mod = await (_import || ((id) => import(id)))('lighthouse'); } catch {
    log('--lighthouse needs the lighthouse package: npm i -D lighthouse');
    return { findings: [], missing: true };
  }
  const lighthouse = mod.default || mod;
  const opts = normalizeLighthouse(config.lighthouse);
  if (!opts) return { findings: [], skipped: true };
  const remote = !!(config.browser && config.browser.__renderlint);
  const browser = _browser || await lighthouseBrowser(config.browser, { log });
  if (browser.error) {
    log(`  --lighthouse skipped: ${browser.error}`);
    return { findings: [], failed: true };
  }
  try {
    const findings = [];
    // Form factor matching renderlint's first viewport: a phone width audits as mobile, anything wider as desktop.
    const firstWidth = (config.viewports && config.viewports[0] && config.viewports[0].width) || 375;
    const lhConfig = firstWidth > 600 ? DESKTOP_CONFIG : undefined;
    let applied = null, told = false; // the cookies of which session the pass's browser currently has
    for (const raw of urls) {
      const { url, status, session } = typeof raw === 'string' ? { url: raw } : raw;
      if (status && typeof status.httpStatus === 'number' && status.httpStatus >= 400) {
        log(`  lighthouse pass on ${url}: skipped (HTTP ${status.httpStatus}: the error page's findings wouldn't be this page's)`);
        continue;
      }
      // The pass's own browser (not --cdp, whose profile already has the session) gets the cookies of the
      // role this page was checked as; pages of different roles are audited with their own session. If the
      // cookies can't be applied the page is skipped: auditing it signed out would report the sign-in
      // screen's findings against the real URL.
      if (!remote && (session || applied) && session !== applied) {
        const ok = await applySession(browser.port, session, told ? null : log);
        told = true;
        if (!ok) {
          applied = undefined; // not known what's in the browser now: try again for the next page
          log(`  lighthouse pass on ${url}: skipped (the role's session couldn't be applied to the pass's browser)`);
          continue;
        }
        applied = session || null;
      }
      const t0 = Date.now();
      let result;
      try {
        result = await oneAtATime(() => lighthouse(url, {
          port: browser.port,
          ...(browser.hostname ? { hostname: browser.hostname } : {}),
          output: 'json',
          logLevel: 'silent',
          onlyCategories: opts.categories,
          onlyAudits: opts.onlyAudits,
          skipAudits: opts.skipAudits,
          // signed-in pages: keep the cookies/storage the page already has (fresh profile: nothing to clear anyway;
          // with --cdp the profile is the user's own, so nothing is cleared)
          disableStorageReset: true,
        }, lhConfig));
      } catch (e) {
        log(`  lighthouse pass failed on ${url}: ${String(e && e.message || e).split('\n')[0]}`);
        continue;
      }
      const lhr = result && result.lhr;
      if (!lhr) { log(`  lighthouse pass on ${url}: no report`); continue; }
      const final = lhr.finalDisplayedUrl || lhr.finalUrl || url;
      if (lhr.runtimeError || !samePage(url, final)) {
        if (lhr.runtimeError) log(`  lighthouse pass on ${url}: Lighthouse reports a runtime error: ${lhr.runtimeError.code || ''} ${lhr.runtimeError.message || ''}`.trim());
        else log(`  lighthouse pass on ${url}: skipped (landed on ${final} instead — usually a sign-in redirect; findings there wouldn't be this page's)`);
        continue; // either way the LHR isn't this page's: no "0 finding(s)" line after it
      }
      const n0 = findings.length;
      for (const f of auditFindings(lhr, url)) { f.pageUrl = url; findings.push(f); }
      log(`  lighthouse pass on ${url}: ${findings.length - n0} finding(s) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    return { findings, missing: false };
  } finally {
    await browser.close();
  }
}

// Did the audit land on the page it asked for? Trailing slash, www., http→https and hash-only
// differences are the same page; ending up somewhere else (a login redirect) is not. A client-side
// router's guard shows up in the hash (#/login), so a router-style hash counts as part of the path.
export function samePage(requested, final) {
  let a, b;
  try { a = new URL(requested); b = new URL(final); } catch { return requested === final; }
  const norm = (u) => {
    const hash = /^#!?\//.test(u.hash) ? u.hash : '';
    return (u.pathname.replace(/\/+$/, '') || '/') + u.search + hash;
  };
  const host = (u) => u.hostname.replace(/^www\./, '').toLowerCase();
  if (host(a) !== host(b)) return false;
  const scheme = (u) => u.protocol.replace(':', '');
  if (scheme(a) !== scheme(b) && !(scheme(a) === 'http' && scheme(b) === 'https')) return false;
  return norm(a) === norm(b);
}

// Each failing audit → one finding, or one per node it names (selector from details.items[].node).
// details.group tells the report's grouping apart per audit: two audits naming the same node must not merge.
function auditFindings(lhr, url) {
  const out = [];
  for (const [id, a] of Object.entries(lhr.audits || {})) {
    if (COVERED.has(id)) continue;
    if (!a || a.score === null || a.score === undefined || a.score >= 0.9) continue; // passed, notApplicable, manual
    if (a.scoreDisplayMode === 'informative') continue;
    const message = `${plain(a.title).replace(/\.$/, '')}. ${plain(a.description)}`.trim();
    const nodes = [];
    for (const item of (a.details && a.details.items) || []) {
      const node = item && item.node;
      const sel = node && node.selector;
      if (sel && !nodes.some((n) => n.sel === sel)) nodes.push({ sel, snippet: node.snippet });
    }
    if (!nodes.length) out.push({ rule: 'lighthouse', severity: 'warn', message, details: { audit: id, score: a.score, group: id } });
    else for (const { sel, snippet } of nodes.slice(0, MAX_NODE_FINDINGS)) out.push({ rule: 'lighthouse', severity: 'warn', message, selector: sel, ...(snippet ? { html: snippet } : {}), details: { audit: id, score: a.score, group: id } });
  }
  return out;
}

// Markdown → one line: every inline link keeps its URL as "text (url)" (or just "(url)" for
// "Learn more"), code spans lose the backticks. Titles and descriptions both go through it.
function plain(md) {
  return String(md || '')
    .replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, text, url) => (/^learn more/i.test(text) ? `(learn more: ${url})` : `${text} (${url})`))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
