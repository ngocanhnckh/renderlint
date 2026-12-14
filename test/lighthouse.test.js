// The optional Lighthouse pass (--lighthouse): Lighthouse's SEO / best-practices / accessibility audits
// run on renderlint's browser and merge into the findings as the `lighthouse` rule. Skipped when the
// lighthouse package isn't installed (it's an optional peer dependency).
// One real run of the fixture feeds several assertions (a run is ~10s); the missing-package,
// redirect/auth and launch-failure paths are tested with a simulated lighthouse/browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../src/index.js';
import { launchBrowser } from '../src/browser.js';
import { lighthousePass, normalizeLighthouse, samePage } from '../src/lighthouse.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, 'fixtures/lighthouse/index.html');

let available = true;
try { await import('lighthouse'); } catch { available = false; }
const opts = available ? {} : { skip: 'the lighthouse package is not installed (npm i -D lighthouse)' };

let browser;
before(async () => { if (available) browser = await launchBrowser(); });
after(async () => { if (browser) await browser.close(); });

const run = (extra = {}) => check({
  targets: [FIXTURE], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
  config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false, lighthouse: true, ...extra },
});
const lh = (res) => res.issues.filter((i) => i.rule === 'lighthouse');
const audits = (res) => Array.from(new Set(lh(res).map((i) => i.details && i.details.audit))).sort();

// One real pass over the fixture (and one at desktop width, for the covered set) feeds all the
// assertions that need real Lighthouse output.
let mobileRes, desktopRes;
before(async () => {
  if (!available) return;
  [mobileRes, desktopRes] = await Promise.all([run(), run({ viewports: [1280] })]);
});

test('lighthouse findings are merged for the defect fixture', opts, async () => {
  const found = audits(mobileRes);
  for (const audit of ['document-title', 'meta-description', 'link-text', 'heading-order', 'is-crawlable']) {
    assert.ok(found.includes(audit), `expected a lighthouse finding for ${audit}, got: ${found.join(', ')}`);
  }
  for (const i of lh(mobileRes)) {
    assert.equal(i.severity, 'warn');
    assert.ok(i.message.length > 10, 'a readable message: ' + i.message);
    assert.ok(!i.message.includes(']('), 'markdown links are made plain: ' + i.message);
  }
  const meta = lh(mobileRes).find((i) => i.details.audit === 'meta-description');
  assert.ok(meta, 'a finding for meta-description');
  const perNode = lh(mobileRes).filter((i) => i.selector);
  assert.ok(perNode.every((i) => i.details.audit !== 'link-text'), 'link-text names no nodes: one finding, no invented selector');
});

test('audits renderlint already covers better are not duplicated', opts, async () => {
  for (const covered of ['color-contrast', 'tap-targets', 'target-size', 'image-alt', 'viewport', 'html-has-lang', 'font-size', 'errors-in-console']) {
    assert.ok(!audits(desktopRes).includes(covered), `no lighthouse finding for ${covered}`);
  }
});

test('without the flag nothing changes', opts, async () => {
  const res = await check({
    targets: [FIXTURE], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
    config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false },
  });
  assert.deepEqual(lh(res), []);
});

test('rules.lighthouse configures the severity (and off skips the pass)', opts, async () => {
  const asError = await run({ rules: { lighthouse: 'error' } });
  assert.ok(lh(asError).length > 0 && lh(asError).every((i) => i.severity === 'error'));
  const off = await run({ rules: { lighthouse: 'off' } });
  assert.deepEqual(lh(off), []);
});

// The tests below use a simulated lighthouse/browser: no real pass, so they run even when the
// lighthouse package isn't installed.

const fakeBrowser = { port: 1, close: async () => { fakeBrowser.closed = true; } };

test('a missing lighthouse package logs one line and skips the pass', async () => {
  const lines = [];
  const r = await lighthousePass({
    urls: ['http://localhost:1/'], config: { lighthouse: true },
    log: (m) => lines.push(m), _import: () => Promise.reject(new Error("Cannot find package 'lighthouse'")),
  });
  assert.equal(r.missing, true);
  assert.deepEqual(r.findings, []);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /npm i -D lighthouse/);
});

test('a page that redirects elsewhere (a sign-in guard) is skipped, not reported', async () => {
  const lines = [];
  const asked = 'http://app.test/dashboard';
  const fakeLh = async () => ({
    lhr: {
      finalDisplayedUrl: 'http://app.test/login',
      audits: {
        'document-title': { score: 0, title: 'Document does not have a title', description: 'No title.' },
      },
    },
  });
  const r = await lighthousePass({
    urls: [asked], config: { lighthouse: true }, log: (m) => lines.push(m),
    _import: async () => ({ default: fakeLh }), _browser: fakeBrowser,
  });
  assert.deepEqual(r.findings, []);
  assert.ok(lines.some((m) => /skipped.*landed on http:\/\/app\.test\/login/.test(m)), 'the skip is logged: ' + lines.join('\n'));
  assert.ok(fakeBrowser.closed, 'the browser is always closed');
});

test('an audit on the page asked for becomes a finding', async () => {
  const fakeLh = async () => ({
    lhr: {
      finalDisplayedUrl: 'http://app.test/dashboard',
      audits: {
        'document-title': { score: 0, title: 'Document does not have a title', description: 'No [title](https://web.dev/document-title/) tag.' },
      },
    },
  });
  const r = await lighthousePass({
    urls: ['http://app.test/dashboard'], config: { lighthouse: true }, log: () => {},
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].rule, 'lighthouse');
  assert.equal(r.findings[0].details.audit, 'document-title');
  assert.match(r.findings[0].message, /title \(https:\/\/web\.dev\/document-title\/\)/, 'inline links keep their URL: ' + r.findings[0].message);
});

test('lhr.runtimeError is logged, not reported as 0 findings', async () => {
  const lines = [];
  const fakeLh = async () => ({ lhr: { finalDisplayedUrl: 'http://app.test/', runtimeError: { code: 'CHROME_INTERSTITIAL_ERROR', message: 'Chrome error page.' }, audits: {} } });
  await lighthousePass({
    urls: ['http://app.test/'], config: { lighthouse: true }, log: (m) => lines.push(m),
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  assert.ok(lines.some((m) => /runtime error: CHROME_INTERSTITIAL_ERROR/.test(m)), 'the runtime error is logged: ' + lines.join('\n'));
  assert.ok(!lines.some((m) => /0 finding\(s\)/.test(m)), 'no "0 finding(s)" line after it: ' + lines.join('\n'));
});

test('concurrent passes run Lighthouse one at a time (its timing marks are process-global)', async () => {
  // Two Lighthouse runs at once in one process break each other ("no known mark: lh:runner:gather").
  let active = 0, overlapped = false;
  const fakeLh = async (url) => {
    if (active++) overlapped = true;
    await new Promise((r) => setTimeout(r, 30));
    active--;
    return { lhr: { finalDisplayedUrl: url, audits: {} } };
  };
  const pass = (url) => lighthousePass({
    urls: [url], config: { lighthouse: true },
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  await Promise.all([pass('http://app.test/a'), pass('http://app.test/b'), pass('http://app.test/c')]);
  assert.equal(overlapped, false, 'two Lighthouse runs overlapped');
});

test('a page the checks saw fail with HTTP >= 400 is skipped without a Lighthouse run', async () => {
  const lines = [];
  let calls = 0;
  const fakeLh = async () => { calls++; throw new Error('must not be called'); };
  const r = await lighthousePass({
    urls: [{ url: 'http://app.test/gone', status: { httpStatus: 404 } }], config: { lighthouse: true }, log: (m) => lines.push(m),
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  assert.equal(calls, 0);
  assert.deepEqual(r.findings, []);
  assert.ok(lines.some((m) => /skipped \(HTTP 404/.test(m)), 'the skip is logged: ' + lines.join('\n'));
});

test('two audits naming the same node stay two findings (grouping keeps them apart)', async () => {
  const fakeLh = async () => ({
    lhr: {
      finalDisplayedUrl: 'http://app.test/',
      audits: {
        'document-title': { score: 0, title: 'Document does not have a title', description: 'No title tag.' },
        'landmark-one-main': { score: 0, title: 'Document does not have a main landmark', description: 'One main landmark.', details: { items: [{ node: { selector: 'html', snippet: '<html>' } }] } },
      },
    },
  });
  const r = await lighthousePass({
    urls: ['http://app.test/'], config: { lighthouse: true }, log: () => {},
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  assert.equal(r.findings.length, 2);
  assert.ok(!r.findings.some((i) => /`/.test(i.message)), 'no backticks in messages');
  assert.ok(!r.findings.some((i) => i.html === '/'), 'a finding without a node carries no invented html');
  // mergeIssues() must keep both: they share rule + node-less fallback selector
  const { mergeIssues } = await import('../src/report.js');
  const merged = mergeIssues(r.findings.map(({ pageUrl, ...i }) => ({ ...i, page: '/', viewport: 375, scheme: 'light' })), { rules: {}, ignore: [] });
  assert.equal(merged.length, 2, 'both audits survive grouping: ' + merged.map((i) => i.details && i.details.audit).join(', '));
});

test('a page whose session cannot be applied is skipped, not audited signed out', async () => {
  const lines = [];
  let calls = 0;
  const fakeLh = async () => { calls++; throw new Error('must not be called'); };
  const r = await lighthousePass({
    // port 1 is closed: reaching its CDP endpoint to apply the session fails
    urls: [{ url: 'http://app.test/admin', session: { storageState: { cookies: [{ name: 'sid', value: 'x', url: 'http://app.test' }] } } }],
    config: { lighthouse: true }, log: (m) => lines.push(m),
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  assert.equal(calls, 0, 'Lighthouse never runs for the page');
  assert.deepEqual(r.findings, []);
  assert.ok(lines.some((m) => /skipped \(the role's session couldn't be applied/.test(m)), 'the skip is logged: ' + lines.join('\n'));
});

test("an audit title's trailing period doesn't double with the sentence join", async () => {
  const fakeLh = async () => ({
    lhr: {
      finalDisplayedUrl: 'http://app.test/',
      audits: {
        'landmark-one-main': { score: 0, title: 'Document does not have a main landmark.', description: 'One main landmark.' },
      },
    },
  });
  const r = await lighthousePass({
    urls: ['http://app.test/'], config: { lighthouse: true }, log: () => {},
    _import: async () => ({ default: fakeLh }), _browser: { port: 1, close: async () => {} },
  });
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].message, 'Document does not have a main landmark. One main landmark.');
});

test('samePage: what counts as the page asked for', () => {
  assert.ok(samePage('http://a.test/x/', 'http://a.test/x'), 'trailing slash');
  assert.ok(samePage('http://a.test/x', 'http://www.a.test/x'), 'www');
  assert.ok(samePage('http://a.test/x', 'https://a.test/x'), 'http→https');
  assert.ok(samePage('http://a.test/x', 'http://a.test/x#section'), 'a fragment');
  assert.ok(!samePage('http://a.test/dashboard', 'http://a.test/login'), 'a redirect');
  assert.ok(!samePage('http://a.test/app', 'http://a.test/app#/login'), 'a client-side guard (hash router)');
  assert.ok(!samePage('http://a.test/x', 'http://cdn.test/x'), 'another host');
});

// A hook run must never trigger the Lighthouse pass: with lighthouse on in the config it would add
// 10–35s per page to every Stop hook. hook.js hard-disables it in both check() calls — the end-to-end
// run below would fail without that, because the fake lighthouse module below gets called otherwise.
test('the agent hook never runs the Lighthouse pass, even with lighthouse on in the config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-hook-lh-'));
  writeFileSync(join(dir, 'page.html'), '<html><head><title>x</title></head><body><h1>Hello</h1></body></html>');
  writeFileSync(join(dir, 'renderlint.config.json'), JSON.stringify({
    lighthouse: true, viewports: [375], colorSchemes: ['light'],
    sweep: false, stress: false, stressData: false, loading: false, scan: false, screenshots: false,
  }));
  // `import('lighthouse')` resolves through NODE_PATH, so the pass (if wrongly run) hits this fake.
  const fake = join(dir, 'nm', 'lighthouse');
  mkdirSync(join(fake, 'core', 'config'), { recursive: true });
  writeFileSync(join(fake, 'package.json'), JSON.stringify({ name: 'lighthouse', version: '13.0.0', type: 'module', main: 'core/index.js' }));
  writeFileSync(join(fake, 'core', 'index.js'), 'export default async function lighthouse() { throw new Error("the Lighthouse pass must not run in the agent hook"); }');
  writeFileSync(join(fake, 'core', 'config', 'lr-desktop-config.js'), 'export default {};');
  const cli = resolve(here, '..', 'bin', 'renderlint.js');
  const r = spawnSync(process.execPath, [cli, 'hook'], {
    input: JSON.stringify({ cwd: dir, stop_hook_active: true }),
    env: { ...process.env, NODE_PATH: join(dir, 'nm') }, encoding: 'utf8', timeout: 120000,
  });
  assert.equal(r.status, 0, (r.stderr || '').slice(0, 500));
  assert.ok(!/the Lighthouse pass must not run/.test(r.stderr || ''), 'lighthouse ran in the hook: ' + r.stderr);
  // the incremental check() call must hard-disable the pass too (no page-map for a static page,
  // so the run above exercised the full one)
  const src = readFileSync(resolve(here, '..', 'src', 'hook.js'), 'utf8');
  const calls = src.match(/check\(\{(?:[^{}]|\{[^{}]*\})+\}\)/g) || [];
  assert.ok(calls.length >= 2, 'both check() call sites are covered: ' + calls.length);
  for (const c of calls) assert.ok(c.includes('lighthouse: false'), 'a check() call without lighthouse: false: ' + c);
});

test('with request mocks configured, the pass says it audits the unmocked page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-lh-mock-'));
  writeFileSync(join(dir, 'page.html'), '<html><head><title>x</title></head><body><h1>Hello</h1></body></html>');
  const fakeLh = async () => ({ lhr: { finalDisplayedUrl: undefined, audits: {} } });
  const logs = [];
  await check({
    targets: [join(dir, 'page.html')], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
    log: (m) => logs.push(m),
    config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false, stressData: false, loading: false, lighthouse: true, mock: { '**/api/items*': { json: [{ name: 'x' }] } } },
    _lighthouseImport: async () => ({ default: fakeLh }),
    _lighthouseBrowser: { port: 1, close: async () => {} },
  });
  assert.ok(logs.some((m) => /unmocked page/.test(m)), 'the note is logged: ' + logs.join('\n'));
  // without mocks: no note
  logs.length = 0;
  await check({
    targets: [join(dir, 'page.html')], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
    log: (m) => logs.push(m),
    config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false, stressData: false, loading: false, lighthouse: true },
    _lighthouseImport: async () => ({ default: fakeLh }),
    _lighthouseBrowser: { port: 1, close: async () => {} },
  });
  assert.ok(!logs.some((m) => /unmocked page/.test(m)), 'no note without mocks: ' + logs.join('\n'));
});

test('config normalization: true, false, objects, junk', () => {
  assert.deepEqual(normalizeLighthouse(undefined), null);
  assert.deepEqual(normalizeLighthouse(false), null);
  assert.deepEqual(normalizeLighthouse(true), { categories: ['seo', 'best-practices', 'accessibility'], onlyAudits: undefined, skipAudits: undefined });
  assert.deepEqual(normalizeLighthouse({ categories: ['seo'] }).categories, ['seo']);
  assert.deepEqual(normalizeLighthouse('seo'), { categories: ['seo'], onlyAudits: undefined, skipAudits: undefined });
  assert.throws(() => normalizeLighthouse(42), /"lighthouse" must be/);
  assert.throws(() => normalizeLighthouse({ categories: 'seo' }), /"lighthouse\.categories"/);
});
