// The UX pass (--ux, or "ux": true): uses the page the way a user would and reports where it feels
// broken. On a fresh load for each action (button, tab, in-app link, form submit with test data):
//   action-feedback  the action started a request and nothing on screen changed for a second
//   loading-state    the area it fills stayed blank meanwhile (as on page load)
//   ui-freeze        the page could not respond or repaint for 500ms or more (a long task)
//   double-submit    a second click while the first was pending sent the request again
//   error-feedback   the request failed (renderlint answers HTTP 500) and nothing told the user
//   dead-control     a button that does nothing at all
//   dialog-focus     a dialog it opens doesn't take focus, ignores Escape, or loses focus on close
//   back-navigation  after an in-app link, the browser's Back button doesn't bring the page back
//   bfcache          the page can't be restored from the back/forward cache, so Back reloads it and loses scroll and state
// And for the page: slow-render (largest content later than 4s), ui-freeze while loading,
// error-feedback when its data fails to load, empty-state when its lists come back empty.
// Requests that change data (POST, PUT, PATCH, DELETE) are answered by renderlint with 200 {} and
// never reach the server, unless "ux": { "mutations": "allow" }.
import { sleep, requestControl, lookWhileWaiting, lookAfterData, blankWhileWaiting, freshContent, pixelDiff, viewportPng, describeRequests, quoteSample, sampleOf, writeComparison, writeMarked, WAIT_MS } from './waiting.js';
import { looksDestructive } from './runner.js';

export const FREEZE_MS = 500;      // a click answered later than this reads as a hang (INP "poor" starts at 500ms)
export const SLOW_LCP_MS = 4000;   // Core Web Vitals: LCP over 4s is "poor"

// Installed on the page in UX mode: long tasks, interaction latency (Event Timing), LCP (with its
// element), Long Animation Frames (script attribution for the freezes) and uncaught errors.
export const UX_PERF = () => {
  if (window.__rlUx) return;
  const ux = (window.__rlUx = { longtasks: [], loaf: [], events: [], lcp: 0, errors: [] });
  // The LCP element is named like the analyzer's findings: window.__renderlint.selector when the
  // analyzer is loaded (at LCP time it usually isn't), else an exact copy of its stepSelector
  // (src/analyzer/core.js): an id only when it isn't generated and is unique on the page, generated
  // class names filtered out, other classes kept whatever their length, steps joined with ' > '.
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, '\\$&'));
  const stepSel = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !/^\d|:|[0-9a-f]{6,}|radix|headlessui|react-aria|«|:r/.test(el.id)) {
      try { if (document.querySelectorAll('#' + esc(el.id)).length === 1) return { sel: '#' + esc(el.id), unique: true }; } catch (e) { /* ignore */ }
    }
    let sel = tag;
    const classes = (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || ''))
      .split(/\s+/).filter((c) => c && !/[:[\]/!@()%.#]/.test(c) && c.length < 40 && !/^(css|sc|jsx|svelte|emotion|chakra|s|v|astro|_?[a-z0-9]{5,}_)-[a-zA-Z0-9]{5,}$|^[a-z]{1,3}[A-Z0-9][a-zA-Z0-9]{4,}$/i.test(c) && !/^(s-|svelte-)[A-Za-z0-9_-]{6,}$/.test(c));
    if (classes.length) sel += '.' + classes.slice(0, 2).map(esc).join('.');
    const p = el.parentElement;
    if (p) {
      const same = Array.from(p.children).filter((c) => c.tagName === el.tagName);
      if (same.length > 1) sel += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
    }
    return { sel, unique: false };
  };
  const selectorOf = (el) => {
    const rl = window.__renderlint;
    if (rl && rl.selector) return rl.selector(el);
    if (!el || el.nodeType !== 1) return '';
    const parts = [];
    for (let n = el, depth = 0; n && n.nodeType === 1 && depth < 6; n = n.parentElement, depth++) {
      if (n === document.body || n === document.documentElement) break;
      const st = stepSel(n);
      parts.unshift(st.sel);
      if (st.unique) break;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 70);
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };
  const watch = (type, fn, extra) => { try { new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true, ...(extra || {}) }); } catch (e) { /* unsupported */ } };
  watch('longtask', (e) => ux.longtasks.push({ start: e.startTime, d: e.duration }));
  watch('long-animation-frame', (e) => ux.loaf.push({ start: e.startTime, d: e.duration, blocking: e.blockingDuration,
    scripts: (e.scripts || []).map((s) => ({ start: s.startTime, d: s.duration, url: s.sourceURL || '', fn: s.sourceFunctionName || '', invoker: s.invoker || '' })) }));
  watch('event', (e) => { if (e.interactionId) ux.events.push({ name: e.name, start: e.startTime, d: e.duration }); }, { durationThreshold: 16 });
  watch('largest-contentful-paint', (e) => {
    ux.lcp = e.startTime;
    ux.lcpInfo = { url: e.url || '', size: e.size, el: e.element ? { selector: selectorOf(e.element), text: textOf(e.element), rect: rectOf(e.element) } : null };
  });
  addEventListener('unhandledrejection', (e) => { ux.errors.push({ at: performance.now(), msg: 'Unhandled promise rejection: ' + String(e.reason && (e.reason.message || e.reason)).slice(0, 160) }); });
  addEventListener('error', (e) => { ux.errors.push({ at: performance.now(), msg: 'Uncaught error: ' + String(e.message).slice(0, 160) }); });
};

// actions where a second click is a mistake, not a second like or a second item
const SUBMIT_LABEL = /\b(save|submit|send|pay|purchase|checkout|check out|place order|order now|confirm|create|register|sign ?up|book|publish|post|apply|transfer|donate|subscribe|invite|upload)\b/i;
// buttons whose real effect can't be undone: skipped when writes are allowed to reach the server
const DESTRUCTIVE_LABEL = /\b(delete|remove|destroy|erase|wipe|deactivate|disable account|close account|unsubscribe|revoke|cancel (subscription|plan|order|account|membership)|refund|reset)\b/i;
const secs = (ms) => (ms / 1000).toFixed(1).replace(/\.0$/, '') + 's';

// The only bfcache reason reported: the one that blocks restoration in a current full Chrome, not
// just in the headless shell, and that the page itself causes. Measured (headless Chromium shell 156,
// full Chrome 159, navigate away and back): full Chrome restores pages with an unload handler,
// WebSocket, BroadcastChannel, IndexedDB, Web Locks, SharedWorker, RTCPeerConnection, an in-flight
// request, or plain Cache-Control: no-store; only a no-store page that also changes cookies stays out
// of the cache (as CacheControlNoStoreCookieModified), and the shell reports it too. Harness or
// browser-reported reasons (BackForwardCacheDisabledByCommandLine, Circumstantial, …) never reach the
// report: the exact match below already excludes them.
const BFCACHE_REPORT = /^CacheControlNoStore(?:HTTPOnly)?CookieModified$/i;
const BFCACHE_ADVICE = [
  [/^CacheControlNoStoreHTTPOnlyCookieModified$/i, 'the page is served with `Cache-Control: no-store` and the server sets or changes an HTTP-only cookie (Set-Cookie) on page views. Serve the HTML without `no-store` where you can (`no-cache` still revalidates on every load), and don\'t change cookies on every page view. Dev servers such as `next dev` always send no-store: check the production response headers before changing anything'],
  [/^CacheControlNoStoreCookieModified$/i, 'the page is served with `Cache-Control: no-store` and it sets or changes a cookie (document.cookie, or Set-Cookie with the page). Serve the HTML without `no-store` where you can (`no-cache` still revalidates on every load), and don\'t change cookies on every page view. It is not always your own code: a third-party script that writes a first-party cookie on every view (analytics, a tag manager) blocks restoration the same way. Dev servers such as `next dev` always send no-store: check the production response headers before changing anything'],
];

// Pages whose no-store is deliberate are skipped even when Chrome reports the blocker above: a login,
// sign-in, account or checkout page keeps credentials and sensitive content out of caches on purpose,
// and the reload on Back is the price of that guarantee. Judged by the page's fields (a password or
// one-time-code field, in an open shadow root too) and by an auth-style path segment.
const BFCACHE_AUTH_PATH = /\/(log[-_]?in|sign[-_]?(in|up)|auth(entication)?|oauth|sso|accounts?|checkout|bank(ing)?)(\/|$)/i;
const bfcacheDeliberate = () => {
  const find = (root) => {
    for (const el of root.querySelectorAll('input')) {
      if (el.type === 'password') return true; // el.type: the type lowercased, unknown values read as "text"
      if ((el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).includes('one-time-code')) return true;
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot && find(el.shadowRoot)) return true;
    return false;
  };
  return find(document);
};

// The bfcache check: navigate away and back, and read why Chrome couldn't restore the page from the
// back/forward cache (CDP Page.backForwardCacheNotUsed, Chrome's own list). Away goes to a data: page,
// not the app's own "/": a real page of the app could throw dialogs or start requests that renderlint
// would count against the page under test, and when the page IS "/" it wouldn't be a navigation at all.
// Pages blocked only by the harness/headless are not reported, nor are reasons a current full Chrome
// doesn't act on (see BFCACHE_REPORT).
async function checkBfcache(page, { url, config, on, origin, log, issues }) {
  if (!on('bfcache')) return;
  const startUrl = page.url();
  if (BFCACHE_AUTH_PATH.test(new URL(startUrl).pathname) || await page.evaluate(bfcacheDeliberate).catch(() => false)) {
    log(`  ux: bfcache check skipped (${startUrl.replace(origin, '') || '/'}: a password or one-time-code field, or an auth-style path, so its no-store is deliberate)`);
    return;
  }
  let session;
  const explanations = [];
  try {
    session = await page.context().newCDPSession(page);
    await session.send('Page.enable');
    session.on('Page.backForwardCacheNotUsed', (e) => explanations.push(e));
  } catch (e) {
    log(`  ux: bfcache check skipped (no CDP: ${String(e && e.message || e).split('\n')[0]})`);
    return;
  }
  try {
    // away to an inert page, then back; the not-used event fires for the page we left
    await page.goto('data:text/html,<title>away</title>', { waitUntil: 'commit', timeout: 3000 }).catch(() => {});
    await sleep(300);
    await page.goBack({ waitUntil: 'commit', timeout: 3000 }).catch(() => {});
    await sleep(500);
  } finally {
    await session.detach().catch(() => {});
  }
  const last = explanations[explanations.length - 1];
  if (!last) return; // the page restored fine, or nothing was reported
  const list = (last.notRestoredExplanations || []).map((x) => ({ type: x.type, reason: x.reason }));
  const actionable = list.filter((x) => BFCACHE_REPORT.test(x.reason));
  if (!actionable.length) return;
  // both regexes in BFCACHE_ADVICE are strict subsets of BFCACHE_REPORT, so one always matches
  const advice = (r) => BFCACHE_ADVICE.find(([re]) => re.test(r))[1];
  const parts = actionable.map((x) => advice(x.reason));
  const uniq = [...new Set(parts)];
  issues.push({ rule: 'bfcache', severity: 'warn', selector: 'body',
    message: `Back reloads the page instead of restoring it from the back/forward cache, so the user waits and loses their scroll position, filters and form state. ${uniq.map((a, i) => (uniq.length > 1 ? `${i + 1}) ` : '') + a[0].toUpperCase() + a.slice(1)).join('. ')}. Chrome DevTools → Application → Back/forward cache runs the same test on your page.`,
    details: { reasons: actionable.map((x) => x.reason), allReasons: list.map((x) => x.reason), from: startUrl.replace(origin, '') || '/' } });
}

const today = () => new Date().toISOString().slice(0, 10);

// ---- attribution: who blocked the main thread, from the LoAF script entries and, when a CPU
// profile was taken (the precise-startup path only), the samples that fell inside the freeze.
// Each sample is credited to its nearest caller in the page's own code: a leaf sample is usually a
// builtin doing the real work (JSON.parse, sort, Map.set), and blaming it names the library, not
// the function that asked for the work. Frames without a URL (builtins, the runtime, injected
// scripts) and renderlint's own harness (__playwright*) are skipped while climbing.
function profileTop(profile, monoMs, pageMs, from, to, origin) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const agg = new Map();
  let t = profile.startTime;
  const deltas = profile.timeDeltas || [];
  (profile.samples || []).forEach((id, i) => {
    const dt = deltas[i] || 0;
    const startMs = t / 1000 - monoMs + pageMs, endMs = (t + dt) / 1000 - monoMs + pageMs;
    if (endMs >= from && startMs <= to) {
      for (let n = id; n; n = parent.get(n)) {
        const node = nodes.get(n);
        if (!node || !node.callFrame) continue;
        const f = node.callFrame;
        if (f.url && !/__playwright/i.test(f.url)) {
          const key = f.functionName + '|' + f.url;
          const a = agg.get(key) || { fn: f.functionName, url: f.url, ms: 0 };
          a.ms += dt / 1000;
          agg.set(key, a);
          break;
        }
      }
    }
    t += dt;
  });
  return [...agg.values()].sort((a, b) => b.ms - a.ms).slice(0, 3).map((a) => ({ fn: a.fn, url: relUrl(a.url, origin), ms: Math.round(a.ms) }));
}
const relUrl = (u, origin) => { if (!u) return ''; try { const x = new URL(u); return x.origin === origin ? x.pathname : u; } catch (e) { return u; } };
const relScripts = (scripts, origin) => scripts.map((s) => ({ ...s, url: relUrl(s.url, origin) }));
// LoAF script entries that overlap the freeze by their own start and end time.
const scriptIn = (s, from, to) => s.start <= to && s.start + s.d >= from;
// What to call the freeze in the message: "buildSearchIndex in /freeze-lib.js" from the profile,
// else the LoAF script's function / file. Null when nothing names a culprit. Scripts without a URL
// (injected, anonymous) are ignored: they can't point the user anywhere.
function culpritOf(loafScripts, profScripts) {
  const prof = (profScripts || []).find((s) => s.url);
  if (prof) return { fn: prof.fn, url: prof.url, ms: prof.ms };
  const loaf = (loafScripts || []).filter((s) => s.url).sort((a, b) => b.d - a.d)[0];
  if (loaf) return { fn: loaf.fn, url: loaf.url, ms: Math.round(loaf.d) };
  return null;
}
async function takeProfile(cdp, cdpOn) {
  if (!cdpOn || !cdp) return null;
  try {
    const [{ profile }, { metrics }] = await Promise.all([cdp.send('Profiler.stop'), cdp.send('Performance.getMetrics')]);
    return { profile, monoMs: metrics.find((m) => m.name === 'Timestamp').value * 1000 };
  } catch (e) { return null; }
}

// Test data for a form field, from its type, name, label and autocomplete; a value that matches
// the field's pattern= when there is one.
export function testValue(f) {
  const v = guessValue(f);
  if (!f.pattern) return v;
  let re; try { re = new RegExp(`^(?:${f.pattern})$`, 'u'); } catch { return v; }
  return [v, '12345', '123456', 'ABCDE', 'abcde', 'Test123', 'AB12 3CD', '1'].find((x) => re.test(x)) || v;
}
function guessValue(f) {
  const k = `${f.type} ${f.name} ${f.label} ${f.autocomplete}`.toLowerCase();
  const fit = (v) => (f.minLength && v.length < f.minLength ? v + 'x'.repeat(f.minLength - v.length) : v);
  if (f.type === 'email' || /e-?mail/.test(k)) return 'test.user@example.com';
  if (f.type === 'password' || /pass(word)?/.test(k)) return fit('Test-passw0rd!');
  if (f.type === 'tel' || /phone|mobile|\btel\b/.test(k)) return '+15550100100';
  if (f.type === 'url' || /\burl\b|website|homepage/.test(k)) return 'https://example.com';
  if (f.type === 'number' || f.type === 'range') return String(f.min != null && f.min !== '' ? f.min : f.max != null && f.max !== '' && +f.max < 1 ? f.max : 1);
  if (f.type === 'date') return f.min || today();
  if (f.type === 'datetime-local') return (f.min || today() + 'T10:00').slice(0, 16);
  if (f.type === 'time') return '10:00';
  if (f.type === 'month') return today().slice(0, 7);
  if (f.type === 'week') return today().slice(0, 4) + '-W10';
  if (f.type === 'color') return '#3366cc';
  if (/zip|postal/.test(k)) return '94105';
  if (/\bcity\b/.test(k)) return 'Springfield';
  if (/country/.test(k)) return 'United States';
  if (/(first|given).?name/.test(k)) return 'Test';
  if (/(last|family|sur).?name/.test(k)) return 'User';
  if (/\bname\b|full.?name/.test(k)) return 'Test User';
  if (/company|organi[sz]ation/.test(k)) return 'Example Inc';
  if (/search|query|\bq\b|filter/.test(k)) return 'test';
  if (/amount|price|qty|quantity/.test(k)) return '1';
  if (f.tag === 'textarea' || /message|comment|description|note|bio/.test(k)) return fit('This is a test message.');
  return fit('Test');
}

async function fillForm(page) {
  const fields = await page.evaluate(() => window.__renderlint.uxFields()).catch(() => []);
  for (const f of fields) {
    const sel = `[data-rl-ux-field="${f.i}"]`;
    try {
      if (f.tag === 'select') { const opts = await page.$$eval(sel + ' option', (o) => o.filter((x) => !x.disabled && x.value).map((x) => x.value)); if (opts.length) await page.selectOption(sel, opts[0], { timeout: 1000 }); }
      else if (f.type === 'checkbox') { if (f.required && !f.checked) await page.check(sel, { timeout: 1000 }); }
      else if (f.type === 'radio') { if (f.required) await page.check(sel, { timeout: 1000 }); }
      else if (!f.filled) await page.fill(sel, testValue(f), { timeout: 1000 });
    } catch { /* a field that won't take the value: leave it */ }
  }
  return fields.length;
}

// The "throttling unavailable" note is logged once per check() run, not per page × viewport.
let throttleUnavailable = false;
export function resetThrottleNote() { throttleUnavailable = false; }

export async function uxPass(page, args) {
  const { config, log = () => {} } = args;
  const rate = config.cpuThrottle;
  const phone = (page.viewportSize() || {}).width <= 480;
  if (!(rate > 1 && phone)) return uxPassInner(page, args, 1);
  const note = (why) => {
    if (throttleUnavailable) return;
    throttleUnavailable = true;
    log(`  ux: CPU throttling unavailable ${why}; performance checks run unthrottled`);
  };
  // A shared browser reached over CDP (--cdp, RENDERLINT_CDP, or one the caller connected) is never altered.
  if (config.cdp || page.context().browser()?.__renderlint) {
    note('with a browser shared over CDP');
    return uxPassInner(page, args, 1);
  }
  let cdp;
  try {
    cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  } catch (e) {
    note('in this browser');
    if (cdp) await cdp.detach().catch(() => {});
    return uxPassInner(page, args, 1);
  }
  try {
    return await uxPassInner(page, args, rate);
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
    await cdp.detach().catch(() => {});
  }
}

async function uxPassInner(page, { url, config, source, waitReady, log = () => {}, shotBase = null }, cpuThrottle) {
  const opt = { maxActions: 12, mutations: 'mock', ...(typeof config.ux === 'object' && config.ux ? config.ux : {}) };
  const on = (rule) => config.rules[rule] !== 'off';
  const origin = new URL(url).origin;
  const issues = [];
  let shots = 0;
  const shotFile = () => (shotBase ? `${shotBase}${++shots}.png` : null);
  const allowWrites = opt.mutations === 'allow';

  // ---- the page, loaded as a user gets it: before renderlint routes any request (routing turns the HTTP cache off)
  const loadData = [];
  const onLoadReq = (r) => { if (/^(fetch|xhr)$/.test(r.resourceType()) && r.method() === 'GET') loadData.push({ method: 'GET', url: r.url() }); };
  page.on('request', onLoadReq);
  let perf = null, prof = null;
  // A CPU profile of the load. On the precise-startup path (no request routing yet) V8 can resolve
  // function names, so the ui-freeze message can name the culprit function, not just its file.
  let cdp = null, cdpOn = false;
  try {
    cdp = await page.context().newCDPSession(page).catch(() => null);
    if (cdp) {
      await cdp.send('Performance.enable').catch(() => {});
      await cdp.send('Profiler.enable').catch(() => {});
      cdpOn = await cdp.send('Profiler.setSamplingInterval', { interval: 500 }).then(() => true, () => false);
      if (cdpOn) await cdp.send('Profiler.start').catch(() => { cdpOn = false; });
    }
    await page.goto(url, { waitUntil: 'load', timeout: config.timeout });
    await waitReady();
    // the main content can come with data that takes a while: wait for it (bounded) before reading LCP
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
    perf = await page.evaluate(() => {
      const u = window.__rlUx || {};
      return { lcp: u.lcp || 0, lcpInfo: u.lcpInfo || null, longtasks: u.longtasks || [], loaf: u.loaf || [] };
    }).catch(() => null);
  } finally {
    page.off('request', onLoadReq);
    // stop the profiler and detach even when goto/waitReady threw, or the session leaks
    prof = await takeProfile(cdp, cdpOn);
    if (cdp) await cdp.detach().catch(() => {});
  }
  const pageMs = perf ? await page.evaluate(() => performance.now()).catch(() => 0) : 0;
  if (perf) {
    // With the CPU throttled (cpuThrottle > 1), timings say so and the findings record the rate.
    const throttled = cpuThrottle > 1 ? ` with the CPU slowed ${cpuThrottle}x, like a mid-range phone` : '';
    const lcpEl = perf.lcpInfo && perf.lcpInfo.el;
    if (on('slow-render') && perf.lcp > SLOW_LCP_MS) {
      const what = lcpEl
        ? `${lcpEl.text ? `The main content "${lcpEl.text.length > 50 ? lcpEl.text.slice(0, 49) + '…' : lcpEl.text}"` : 'The main content'} in ${lcpEl.selector}${perf.lcpInfo.url ? ` (${relUrl(perf.lcpInfo.url, origin)})` : ''}`
        : "The page's main content";
      // The rect recorded at LCP time can be stale by the screenshot (~6s later): re-query the
      // element now. Still connected: box its current place; gone (a skeleton that was replaced,
      // a SPA re-render): no box.
      const vrect = lcpEl ? await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el || !el.isConnected) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      }, lcpEl.selector).catch(() => null) : null;
      const shot = shotFile();
      if (shot && vrect) await viewportPng(page).then((img) => writeMarked(shot, img, [vrect])).catch(() => {});
      // issue.rect / lcpElement.rect get the re-measured rect (live.js draws it); gone: no rect
      issues.push({ rule: 'slow-render', severity: 'warn', selector: lcpEl ? lcpEl.selector : 'body', ...(lcpEl ? { text: lcpEl.text, ...(vrect ? { rect: vrect } : {}) } : {}), ...(shot && vrect ? { screenshot: shot, ownShot: true } : {}),
        message: `${what} appeared only after ${secs(perf.lcp)} (Largest Contentful Paint, on a reload from the local server${throttled}). Over 4s is rated poor and users start leaving after about 3s. A development server is slower than production, so confirm it on a production build, then find what holds it back: a request waterfall (one request waiting for another), a large script bundle loaded before anything renders (split it, load routes lazily), or data fetched in the browser that the server could send with the page.`,
        details: { lcpMs: Math.round(perf.lcp), ...(cpuThrottle > 1 ? { cpuThrottle } : {}), ...(perf.lcpInfo ? { lcpElement: { ...(lcpEl ? { selector: lcpEl.selector, text: lcpEl.text, ...(vrect ? { rect: vrect } : {}) } : {}), url: perf.lcpInfo.url ? relUrl(perf.lcpInfo.url, origin) : '', size: perf.lcpInfo.size } } : {}) } });
    }
    const long = perf.longtasks.filter((t) => t.d >= FREEZE_MS).sort((a, b) => b.d - a.d)[0];
    if (on('ui-freeze') && long) {
      const loaf = (perf.loaf || []).filter((f) => f.start <= long.start + long.d && f.start + f.d >= long.start);
      const from = long.start, to = long.start + long.d;
      const loafScripts = relScripts(loaf.flatMap((f) => f.scripts || []).filter((s) => scriptIn(s, from, to)), origin).sort((a, b) => b.d - a.d);
      const profScripts = prof ? profileTop(prof.profile, prof.monoMs, pageMs, from, to, origin) : [];
      const culprit = culpritOf(loafScripts, profScripts);
      const onLoad = loafScripts.some((s) => s.url === culprit?.url && /onload/i.test(s.invoker || ''));
      const who = culprit ? ` ${culprit.fn ? `${culprit.fn} in ` : ''}${culprit.url} ran ${secs(culprit.ms)} of it${onLoad ? ' on the load event' : ''}.` : '';
      issues.push({ rule: 'ui-freeze', severity: 'warn', selector: 'body',
        message: `While loading, the page froze for ${secs(long.d)}${throttled} (one task blocked the main thread from ${secs(long.start)}): no click, scroll or typing gets a response meanwhile.${who} Find the work in the Performance panel and split it up: render long lists virtualized or in pages, move heavy computation to a Web Worker, or yield between chunks (await scheduler.yield() / setTimeout).`,
        details: { blockedMs: Math.round(long.d), atMs: Math.round(long.start), ...(cpuThrottle > 1 ? { cpuThrottle } : {}), scripts: (profScripts.length ? profScripts : loafScripts).filter((s) => s.url).slice(0, 3) } });
    }
  }

  // ---- the page's back/forward cache: navigate away and back before requestControl below starts routing
  // requests (routing turns the HTTP cache off); other routing (runner.js page.route) may already be active
  await checkBfcache(page, { url, config, on, origin, log, issues });

  const ctl = await requestControl(page, { mockMutations: !allowWrites, mockIf: allowWrites ? null : (u) => looksDestructive(u) });
  const fresh = async () => {
    ctl.mode = 'pass';
    await page.goto(url, { waitUntil: 'load', timeout: config.timeout });
    await waitReady();
    await page.evaluate(source);
  };
  try {
    await fresh();
    const normal = await page.evaluate(() => window.__renderlint.waitSnap()).catch(() => null);
    const toldNormal = await page.evaluate(() => window.__renderlint.errorShown()).catch(() => []);
    const normalShot = await viewportPng(page).catch(() => null);

    // ---- the page's data fails to load
    if (on('error-feedback') && loadData.length && normal) {
      ctl.fail();
      await page.goto(url, { waitUntil: 'load', timeout: config.timeout });
      await waitReady();
      await page.evaluate(source);
      const failed = await page.evaluate(() => window.__renderlint.waitSnap()).catch(() => null);
      const told = (await page.evaluate(() => window.__renderlint.errorShown()).catch(() => [])).filter((t) => !toldNormal.includes(t));
      ctl.mode = 'pass';
      const missing = failed ? freshContent(failed, normal) : [];
      if (failed && !told.length && missing.length) {
        const stuck = failed.ind.length > 0;
        const shot = shotFile();
        if (shot && normalShot) await writeComparison(page, shot, await viewportPng(page), normalShot, missing.map((g) => g.r), [`${describeRequests(loadData, origin)} failed (HTTP 500): ${stuck ? 'still loading' : 'no error shown'}`, 'When the data loads']).catch(() => {});
        issues.push({ rule: 'error-feedback', severity: 'warn', selector: 'body', rect: missing[0].r, ...(shot ? { screenshot: shot, ownShot: true } : {}),
          message: `When the page's data fails to load (renderlint answered ${describeRequests(loadData, origin)} with HTTP 500), ${stuck ? 'it keeps showing its loading state forever' : 'the page just shows less'}, and nothing says something went wrong: the area with ${quoteSample(sampleOf(missing[0].items))} is ${stuck ? 'still loading' : 'missing'}. Handle the failed request: show an error message where the content would be, with a "Try again" button (TanStack Query isError / error boundaries / a catch that sets error state).`,
          details: { requests: loadData.map((r) => r.method + ' ' + r.url), stuck } });
      }
    }

    // ---- the page with nothing in it yet (a new account): its lists of records come back empty
    if (on('empty-state') && loadData.length && normal) {
      try { await checkEmpty(normal, normalShot); } catch (e) { log(`  ux: empty-state check skipped: ${String(e && e.message || e).split('\n')[0]}`); }
    }

    // ---- the actions on the page
    await fresh();
    const actions = await page.evaluate((m) => window.__renderlint.uxActions(m), opt.maxActions).catch(() => []);
    log(`  ux: ${actions.length} action(s) on ${url.replace(origin, '') || '/'}`);
    for (const act of actions) {
      if (act.href && looksDestructive(new URL(act.href, url).href)) { log(`  ux: skipped "${act.label}" (looks destructive)`); continue; }
      if (allowWrites && DESTRUCTIVE_LABEL.test(act.label)) { log(`  ux: skipped "${act.label}" (writes reach the server)`); continue; }
      try { await checkAction(act); } catch (e) { log(`  ux: skipped "${act.label}": ${String(e && e.message || e).split('\n')[0]}`); }
    }
  } finally {
    await ctl.dispose();
  }
  return issues;

  async function checkEmpty(normal, normalShot) {
    // the app may cache what it fetched (a persisted query cache): put storage back afterwards
    // before the normal reload it compares against, so that reload doesn't start from the empty cache
    const stored = await page.evaluate(() => [Object.entries(localStorage), Object.entries(sessionStorage)]).catch(() => null);
    const restore = async () => {
      if (stored) await page.evaluate(([l, s]) => { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of l) localStorage.setItem(k, v); for (const [k, v] of s) sessionStorage.setItem(k, v); }, stored).catch(() => {});
    };
    try { await emptyLoad(normal, normalShot, restore); } finally { await restore(); }
  }
  async function emptyLoad(normal, normalShot, restore) {
    ctl.mode = 'empty'; ctl.emptied = [];
    let E, eInd, errs, emptyShot;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: config.timeout });
      await waitReady();
      ctl.mode = 'pass';
      if (!ctl.emptied.length || new URL(page.url()).pathname !== new URL(url).pathname) return; // nothing to empty, or it sends a new user elsewhere (onboarding)
      await page.evaluate(source);
      E = await page.evaluate(() => window.__renderlint.uxTexts());
      eInd = (await page.evaluate(() => window.__renderlint.waitSnap()).catch(() => ({ ind: [] }))).ind.length;
      errs = await page.evaluate(() => (window.__rlUx ? window.__rlUx.errors.map((e) => e.msg) : [])).catch(() => []);
      emptyShot = await viewportPng(page).catch(() => null);
    } finally { ctl.mode = 'pass'; }
    const emptied = ctl.emptied.slice();
    await restore();
    await fresh();
    const N = await page.evaluate(() => window.__renderlint.uxTexts());
    // errors the page throws anyway are not about the empty lists
    const usual = new Set(await page.evaluate(() => (window.__rlUx ? window.__rlUx.errors.map((e) => e.msg) : [])).catch(() => []));
    errs = errs.filter((m) => !usual.has(m));
    const groups = await page.evaluate((k) => window.__renderlint.uxEmptyGroups(k), E.map((x) => x.k));
    if (process.env.RENDERLINT_DEBUG) log(`    empty: ${JSON.stringify(groups.map((g) => [g.selector, g.n]))} empty page: ${JSON.stringify(E.map((x) => x.t)).slice(0, 300)} errors: ${JSON.stringify(errs)}`);
    if (!groups.length) return;
    // what the empty page shows that the full one doesn't: an empty-state message, an error, a spinner
    const have = new Map();
    for (const x of N) have.set(x.k, (have.get(x.k) || 0) + 1);
    const added = E.filter((x) => { const n = have.get(x.k) || 0; if (n) { have.set(x.k, n - 1); return false; } return !x.side; });
    // "No failed jobs", "No results. Try again with other filters", "Start by uploading a file": an
    // empty state, even with an error or loading word in it
    const EMPTY_WORDS = /\b(no|none|nothing|empty|yet|first|start|get started|create|add|zero|0 results)\b/i;
    const shownError = added.find((x) => x.err && !EMPTY_WORDS.test(x.t));
    const stuck = eInd > 0 && !normal.ind.length;
    const near = (x, g) => !!x.p && (x.p === g.card || x.p.startsWith(g.card + '>'));
    const reqs = describeRequests(emptied, origin);
    for (const g of groups.slice(0, 2)) {
      const told = added.filter((x) => (EMPTY_WORDS.test(x.t) || (!x.err && !x.load)) && /\p{L}{2}/u.test(x.t) && (groups.length === 1 || near(x, g)));
      const broken = !!(shownError || errs.length);
      if (told.length && !broken && !stuck) continue;
      const what = broken
        ? `the page breaks: ${shownError ? `it shows "${shownError.t}"` : 'the content is gone'}${errs.length ? ` (${errs[0]})` : ''}. Code that assumes at least one record fails for every new user (items[0].name, reduce() with no initial value, a chart given no points): guard it, then show an empty state`
        : stuck
          ? 'the page keeps showing its loading state, as if the data never came: an empty list is a finished load. Treat it as one and show an empty state'
          : `the area with ${quoteSample(g.sample)} is just empty: nothing says there is nothing yet, so the page looks broken or still loading. Show an empty state there`;
      const shot = shotFile();
      if (shot && emptyShot && normalShot) await writeComparison(page, shot, emptyShot, normalShot, [g.rect], [`${reqs} with empty lists: ${broken ? 'the page breaks' : stuck ? 'still loading' : 'no empty state'}`, 'With data']).catch(() => {});
      issues.push({ rule: 'empty-state', severity: 'warn', selector: g.selector, text: g.text, source: g.source, rect: g.rect, ...(shot ? { screenshot: shot, ownShot: true } : {}),
        message: `With no records yet (renderlint answered ${reqs} with ${emptied.length > 1 ? 'their' : 'its'} lists of records empty, as for a new account), ${what}: a short message ("No orders yet") and, when the user can add one, the action that does it ("Create order").`,
        details: { requests: emptied.map((r) => r.method + ' ' + r.url), broken, stuck, ...(errs.length ? { errors: errs.slice(0, 3) } : {}), sample: g.sample } });
      if (broken) break;
    }
  }

  // What a user does with the control: clicks it, or for a dropdown picks another option.
  function perform(el, act, at, timeout = 2000) {
    if (act.kind === 'select') return at.option ? el.selectOption(at.option.value, { timeout, noWaitAfter: true }) : Promise.resolve();
    return el.click({ timeout, noWaitAfter: true });
  }

  // Clicks one action on a fresh load, holding the requests it starts, and judges what the user sees.
  async function checkAction(act) {
    await fresh();
    let at = await page.evaluate((k) => window.__renderlint.uxMark(k), act.key);
    if (!at) return;
    const filled = act.kind === 'submit' ? await fillForm(page) : 0;
    if (act.kind === 'submit' && !(await page.evaluate(() => window.__renderlint.uxFormValid()))) return; // the browser's own validation stops it
    at = await page.evaluate((k) => window.__renderlint.uxMark(k), act.key) || at;
    const el = page.locator('[data-rl-ux="1"]').first();
    await el.hover({ timeout: 1000 }).catch(() => {});
    await sleep(120);
    const s0 = await page.evaluate(() => window.__renderlint.waitSnap());
    // the field focused now loses its focus ring when the click moves focus: not a response
    const focusBox = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body || a.hasAttribute('data-rl-ux')) return null;
      const r = a.getBoundingClientRect();
      return { x: Math.floor(r.left) - 8, y: Math.floor(r.top) - 8, w: Math.ceil(r.width) + 16, h: Math.ceil(r.height) + 16 };
    }).catch(() => null);
    const skip = focusBox ? [focusBox] : [];
    // a dropdown shows the option picked: not a response either
    if (act.kind === 'select') skip.push({ x: at.vrect.x - 8, y: at.vrect.y - 8, w: at.vrect.w + 16, h: at.vrect.h + 16 });
    const token = 'rl' + Math.random().toString(36).slice(2);
    await page.evaluate((t) => { window.__rlDoc = t; window.__rlHist = window.navigation && navigation.currentEntry ? navigation.currentEntry.index : -1; window.__renderlint.uxDialogMark(); }, token).catch(() => {});
    const z = await viewportPng(page);
    const told0 = await page.evaluate(() => window.__renderlint.errorShown()).catch(() => []);
    const t0 = await page.evaluate(() => performance.now());
    const startUrl = page.url();
    let reacted = '';
    const onDoc = (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) reacted = reacted || 'navigation'; };
    const onDialog = () => { reacted = reacted || 'dialog'; };
    const onPopup = () => { reacted = reacted || 'popup'; };
    const onDownload = () => { reacted = reacted || 'download'; };
    page.on('request', onDoc); page.on('dialog', onDialog); page.on('popup', onPopup); page.on('download', onDownload);
    const what = act.kind === 'select'
      ? `"${at.option ? at.option.text : 'another option'}" in the dropdown "${act.label || at.selector}"`
      : `${act.kind === 'link' ? 'the link' : act.kind === 'tab' ? 'the tab' : 'the button'} "${act.label || at.selector}"${filled ? ' (form filled with test data)' : ''}`;
    const verb = act.kind === 'select' ? 'Choosing' : 'Clicking';
    try {
      ctl.hold();
      const clickAt = Date.now();
      await perform(el, act, at);
      // double submit: a second click while a request that changes data is pending
      let doubled = null;
      await sleep(150);
      const writes = () => ctl.held.filter((r) => r.method !== 'GET' && r.method !== 'HEAD');
      if (on('double-submit') && act.kind !== 'select' && (act.kind === 'submit' || SUBMIT_LABEL.test(act.label)) && writes().length && !reacted) {
        const first = writes().length;
        await el.click({ timeout: 300, noWaitAfter: true }).catch(() => {});
        await sleep(200);
        const again = writes();
        if (again.length > first) doubled = again[0];
      }
      const left = clickAt + WAIT_MS - Date.now();
      if (left > 0) await sleep(left);
      // renderlint's own work in the page starts here: long tasks after this are not the app's
      const tLook = await page.evaluate(() => performance.now()).catch(() => Infinity);
      if (reacted === 'navigation' || page.url() !== startUrl && !(await sameDocument(page))) { ctl.release(); return; }
      const look = await lookWhileWaiting(page);
      const held = ctl.held.slice();
      ctl.release();
      await waitReady();
      const after = await lookAfterData(page);
      const perf = await page.evaluate((t) => {
        const u = window.__rlUx || {};
        const inWindow = (list) => (list || []).filter((e) => e.start >= t[0] - 5 && e.start < t[1]);
        return { events: inWindow(u.events), longtasks: inWindow(u.longtasks), loaf: inWindow(u.loaf) };
      }, [t0, tLook]).catch(() => ({ events: [], longtasks: [], loaf: [] }));
      const rect = at.rect;
      const base = { selector: at.selector, text: at.text, source: at.source, rect };

      // ui-freeze: the click wasn't answered with a frame for FREEZE_MS
      const worst = Math.max(0, ...perf.events.map((e) => e.d), ...perf.longtasks.map((e) => e.d));
      if (on('ui-freeze') && worst >= FREEZE_MS) {
        const wEntry = [...perf.events, ...perf.longtasks].find((e) => e.d === worst) || { start: 0 };
        const loaf = perf.loaf.filter((f) => f.start <= wEntry.start + worst && f.start + f.d >= wEntry.start);
        const from = wEntry.start, to = wEntry.start + worst;
        const loafScripts = relScripts(loaf.flatMap((f) => f.scripts || []).filter((s) => scriptIn(s, from, to)), origin).sort((a, b) => b.d - a.d);
        const culprit = culpritOf(loafScripts, []);
        const who = culprit ? ` ${culprit.fn ? `${culprit.fn} in ` : ''}${culprit.url} ran ${secs(culprit.ms)} of it.` : '';
        issues.push({ rule: 'ui-freeze', severity: 'warn', ...base,
          message: `${verb} ${what} froze the page for ${secs(worst)}${cpuThrottle > 1 ? ` with the CPU slowed ${cpuThrottle}x, like a mid-range phone` : ''}: the main thread was busy, so nothing could respond or repaint (over 500ms reads as a hang; Interaction to Next Paint over 500ms is rated poor).${who} Find the work in the Performance panel and move it off the click: a Web Worker for heavy computation, chunks that yield (await scheduler.yield() / setTimeout), a virtualized list instead of rendering thousands of rows, or startTransition so React can paint feedback first.`,
          details: { blockedMs: Math.round(worst), action: act.label, ...(cpuThrottle > 1 ? { cpuThrottle } : {}), scripts: loafScripts.filter((s) => s.url).slice(0, 3) } });
      }
      if (doubled) {
        issues.push({ rule: 'double-submit', severity: 'warn', ...base,
          message: `Clicking ${what} twice while the first request was still pending sent ${doubled.method} ${doubled.url.replace(origin, '')} twice: an impatient user creates duplicates (two orders, two payments, two messages). Disable the button (or ignore clicks) while the request is in flight, and show that it is working ("Saving…").`,
          details: { request: doubled.method + ' ' + doubled.url, action: act.label } });
      }
      const textsOf = (sn) => sn.texts.map((x) => x.t).join('\n');
      const during = pixelDiff(z, look.a, skip).px > 30 || textsOf(s0) !== textsOf(look.s1) || look.s1.ind.length > s0.ind.length;
      const changedAfter = pixelDiff(look.a, after.c).px > 30;
      if (held.length) {
        const reqs = describeRequests(held, origin);
        if (!during && changedAfter && !reacted && on('action-feedback')) {
          const shot = shotFile();
          if (shot) await writeComparison(page, shot, z, look.a, [at.vrect], [`Before ${verb.toLowerCase()} "${act.label}"`, `${secs(WAIT_MS)} later: nothing changed`], 1).catch(() => {});
          issues.push({ rule: 'action-feedback', severity: 'warn', ...base, ...(shot ? { screenshot: shot, ownShot: true } : {}),
            message: `After ${verb.toLowerCase()} ${what}, nothing on screen changed for ${secs(WAIT_MS)} while ${reqs} was loading (renderlint held it, as on a slow network): the page looks frozen and users click again or leave. Respond at once: show the pending state on the control (spinner, "Saving…", disabled) or where the result will appear (skeleton, dimmed old content, a top progress bar for page changes), then the result.`,
            details: { requests: held.map((r) => r.method + ' ' + r.url), waitedMs: WAIT_MS, action: act.label } });
        } else if (during && on('loading-state')) {
          const { blank } = blankWhileWaiting(look, after);
          const shot = blank.length ? shotFile() : null;
          if (shot) await writeComparison(page, shot, look.a, after.c, blank.map((b) => b.rect), [`${secs(WAIT_MS)} after ${verb.toLowerCase()} "${act.label}": nothing shown`, 'After the data arrived']).catch(() => {});
          for (const b of blank) {
            issues.push({ rule: 'loading-state', severity: 'warn', selector: b.container ? b.container.selector : at.selector, text: b.container ? b.container.text : '', source: b.container ? b.container.source : at.source, rect: b.rect, ...(shot ? { screenshot: shot, ownShot: true } : {}),
              message: `After ${verb.toLowerCase()} ${what}, the area where ${quoteSample(b.sample)} appears stayed empty while ${reqs} was loading (held ${secs(WAIT_MS)}, as on a slow network): no spinner, skeleton or "Loading…" text. Render a loading state there until the data arrives.`,
              details: { requests: held.map((r) => r.method + ' ' + r.url), action: act.label, area: b.rect, sample: b.sample } });
          }
        }
      } else if (!reacted && act.kind !== 'link' && act.kind !== 'select' && on('dead-control') && page.url() === startUrl && pixelDiff(z, after.c, skip).px <= 30 && pixelDiff(z, look.a, skip).px <= 30) {
        const shot = shotFile();
        if (shot) writeMarked(shot, z, [at.vrect]);
        issues.push({ rule: 'dead-control', severity: 'warn', ...base, ...(shot ? { screenshot: shot, ownShot: true } : {}),
          message: `Clicking ${what} does nothing a user can see: no request, no change on screen, no navigation. Either it is broken (a missing or failing handler, a handler on the wrong element) or its result is invisible (copied to the clipboard, saved in the background): then confirm it ("Copied", a toast). If it is a placeholder, disable it or remove it.`,
          details: { action: act.label } });
      }
      if (!reacted && on('dialog-focus')) await checkDialog(act, what, base, after.c);
      if (act.kind === 'link' && on('back-navigation')) await checkBack(act, what, base, startUrl, token, s0, after.s2);
      if (held.length && changedAfter && on('error-feedback')) await checkActionFailure(act, what, base, held, told0);
    } finally {
      page.off('request', onDoc); page.off('dialog', onDialog); page.off('popup', onPopup); page.off('download', onDownload);
    }
  }

  // A dialog the action opened: focus moves into it, Escape closes it, focus comes back when it closes
  // (WAI-ARIA dialog pattern; WCAG 2.4.3 Focus Order).
  async function checkDialog(act, what, base, shotImg) {
    const d = await page.evaluate(() => window.__renderlint.uxDialog()).catch(() => null);
    if (!d) return;
    const problems = [];
    if (!d.focusIn) problems.push('focus stays on the page behind it, so keyboard and screen-reader users are left outside the dialog');
    // closing can be animated: give it up to 1.2s
    const closed = async () => {
      let s = null;
      for (const end = Date.now() + 1200; ;) {
        s = await page.evaluate(() => window.__renderlint.uxDialogState()).catch(() => null);
        if (!s || Date.now() > end) return s;
        // closed: let the browser move focus off what was hidden before reading where it went
        if (!s.open) { await sleep(200); return (await page.evaluate(() => window.__renderlint.uxDialogState()).catch(() => null)) || s; }
        await sleep(150);
      }
    };
    await page.keyboard.press('Escape').catch(() => {});
    let st = await closed();
    if (!st) return;
    let how = 'Escape';
    if (st.open && d.closer) {
      problems.push('Escape doesn\'t close it');
      await page.locator('[data-rl-ux-closer]').first().click({ timeout: 1500 }).catch(() => {});
      st = (await closed()) || st;
      how = `"${d.closer}"`;
    }
    if (!st.open && st.focus === 'body' && st.triggerFocusable) problems.push(`when it closes (${how}), focus is dropped to the top of the page instead of going back to "${act.label}", so keyboard users lose their place`);
    if (!problems.length) return;
    const shot = shotFile();
    if (shot && shotImg) writeMarked(shot, shotImg, [d.vrect]);
    issues.push({ rule: 'dialog-focus', severity: 'warn', selector: d.selector, text: d.text, source: d.source || base.source, rect: d.rect, ...(shot ? { screenshot: shot, ownShot: true } : {}),
      message: `The dialog that clicking ${what} opens: ${problems.join('; ')}. Use a dialog that handles focus (the <dialog> element opened with showModal(), Radix / Headless UI / MUI Dialog), or do it by hand: move focus into the dialog when it opens (its first field, or its close button), close it on Escape, and when it closes, focus the control that opened it.`,
      details: { action: act.label, focusIn: d.focusIn, problems } });
  }

  // After an in-app link (a client-side route change), the browser's Back button brings the page back.
  async function checkBack(act, what, base, startUrl, token, s0, target) {
    if (!(await sameDocument(page)) || routeOf(page.url()) === routeOf(startUrl)) return;
    const there = page.url().replace(origin, '');
    const from = startUrl.replace(origin, '') || '/';
    // a push moves to a new history entry, a replace stays on the same one (Navigation API)
    const hist = await page.evaluate(() => [window.__rlHist, window.navigation && navigation.currentEntry ? navigation.currentEntry.index : -1]).catch(() => [-1, -1]);
    let problem = '';
    if (hist[0] >= 0 && hist[1] === hist[0]) {
      problem = `the route change replaced the page's history entry instead of adding one (navigate(…, { replace: true }), router.replace, history.replaceState), so Back skips ${from}: it goes to whatever came before, and a user who arrived from a search or another site leaves the app. Use a normal push for links; keep replace for redirects`;
    } else {
      await page.goBack({ timeout: 3000, waitUntil: 'commit' }).catch(() => {});
      await sleep(300);
      await waitReady().catch(() => {});
      const back = page.url();
      if (routeOf(back) !== routeOf(startUrl)) {
        problem = `Back goes to ${back.startsWith(origin) ? back.replace(origin, '') || '/' : back} instead of ${from}: the route change added more than one history entry (a redirect pushed instead of replaced)`;
      } else if (await page.evaluate((t) => window.__rlDoc === t, token).catch(() => false)) {
        await page.evaluate(source).catch(() => {});
        const bag = (sn) => { const m = new Map(); for (const x of sn.texts) m.set(x.t, (m.get(x.t) || 0) + 1); return m; };
        const only = (a, b) => { const m = bag(b); return a.texts.filter((x) => { const n = m.get(x.t) || 0; if (n) { m.set(x.t, n - 1); return false; } return true; }).map((x) => x.t); };
        const startOnly = only(s0, target), targetOnly = only(target, s0);
        const stale = async () => {
          const now = await page.evaluate(() => window.__renderlint.waitSnap()).catch(() => null);
          if (!now) return false;
          const has = bag(now);
          const share = (list) => list.filter((t) => has.get(t)).length / list.length;
          return startOnly.length >= 3 && targetOnly.length >= 3 && share(startOnly) < 0.3 && share(targetOnly) > 0.6;
        };
        // a router loader can keep the old view while it fetches: look again a second later
        if (await stale() && (await sleep(1000), await stale())) {
          problem = `pressing Back changes the address to ${from} again, but the page still shows ${there}: the app doesn't listen for history changes (popstate). Route with the router's own links and navigation (Link / router.push / navigate), or re-render on popstate`;
        }
      }
    }
    if (!problem) return;
    issues.push({ rule: 'back-navigation', severity: 'warn', ...base,
      message: `After clicking ${what} (to ${there}), ${problem}. Users rely on Back more than on any link on the page.`,
      details: { action: act.label, from: startUrl, to: there } });
  }

  // The same action with its requests failing: does the page say so?
  async function checkActionFailure(act, what, base, held, told0) {
    await fresh();
    if (!(await page.evaluate((k) => window.__renderlint.uxMark(k), act.key))) return;
    if (act.kind === 'submit') await fillForm(page);
    await page.evaluate((k) => window.__renderlint.uxMark(k), act.key);
    const before = await viewportPng(page);
    const t0 = await page.evaluate(() => performance.now());
    // told: an error the user saw, even briefly: new error text or an alert, or a native alert() (which native-dialog reports)
    let told = false;
    const onDialog = () => { told = true; };
    page.on('dialog', onDialog);
    let snap = null;
    try {
      ctl.fail();
      const at = await page.evaluate((k) => window.__renderlint.uxMark(k), act.key).catch(() => null);
      if (at) await perform(page.locator('[data-rl-ux="1"]').first(), act, at).catch(() => {});
      const newError = async () => (await page.evaluate(() => window.__renderlint.errorShown()).catch(() => [])).some((t) => !told0.includes(t));
      // a toast can come and go: look a few times while the failure plays out
      for (const end = Date.now() + 2500; !told && Date.now() < end;) {
        if (await newError()) told = true;
        else await sleep(150);
      }
      if (!told) {
        await waitReady();
        if (await newError()) told = true;
      }
      ctl.mode = 'pass';
      if (!told) snap = await page.evaluate(() => window.__renderlint.waitSnap()).catch(() => null);
    } finally {
      ctl.mode = 'pass';
      page.off('dialog', onDialog);
    }
    if (told || !snap) return;
    const errs = await page.evaluate((t) => (window.__rlUx ? window.__rlUx.errors.filter((e) => e.at >= t).map((e) => e.msg) : []), t0).catch(() => []);
    const stuck = snap.ind.length > 0;
    const reqs = describeRequests(held, origin);
    const shot = shotFile();
    if (shot) await writeComparison(page, shot, before, await viewportPng(page), [base.rect && { ...base.rect, y: base.rect.y - (await page.evaluate(() => scrollY)) }].filter(Boolean), [`Before clicking "${act.label}"`, `${reqs} failed (HTTP 500): ${stuck ? 'still loading' : 'no error shown'}`], 1).catch(() => {});
    issues.push({ rule: 'error-feedback', severity: 'warn', ...base, ...(shot ? { screenshot: shot, ownShot: true } : {}),
      message: `When ${reqs} fails after ${act.kind === 'select' ? 'choosing' : 'clicking'} ${what} (renderlint answered HTTP 500), ${stuck ? 'the page keeps showing its loading state forever' : 'nothing on the page says so'}: the user thinks it worked, or waits. Catch the failure and show it: an inline error or a toast with what went wrong and a way to retry, and re-enable the control.${errs.length ? ` The failure is also unhandled in the code: ${errs[0]}.` : ''}`,
      details: { requests: held.map((r) => r.method + ' ' + r.url), action: act.label, stuck, ...(errs.length ? { unhandled: errs } : {}) } });
  }
}

const routeOf = (u) => { const x = new URL(u); return x.pathname + (x.hash.startsWith('#/') ? x.hash : ''); };

async function sameDocument(page) {
  // a client-side route change keeps the document (and the UX_PERF state on it)
  return page.evaluate(() => !!window.__rlUx).catch(() => false);
}
