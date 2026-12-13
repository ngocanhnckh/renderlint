// The optional Lighthouse pass (--lighthouse): Lighthouse's SEO / best-practices / accessibility audits
// run on renderlint's browser and merge into the findings as the `lighthouse` rule. Skipped when the
// lighthouse package isn't installed (it's an optional peer dependency).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../src/index.js';
import { launchBrowser } from '../src/browser.js';
import { normalizeLighthouse } from '../src/lighthouse.js';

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

test('lighthouse findings are merged for the defect fixture', opts, async () => {
  const res = await run();
  const found = audits(res);
  for (const audit of ['document-title', 'meta-description', 'link-text', 'heading-order', 'is-crawlable']) {
    assert.ok(found.includes(audit), `expected a lighthouse finding for ${audit}, got: ${found.join(', ')}`);
  }
  for (const i of lh(res)) {
    assert.equal(i.severity, 'warn');
    assert.ok(i.message.length > 10, 'a readable message: ' + i.message);
    assert.ok(!i.message.includes(']('), 'markdown links are made plain: ' + i.message);
  }
  // an audit whose items name nodes (axe-style details.items[].node) gets one finding per node, with its selector
  const meta = lh(res).find((i) => i.details.audit === 'meta-description');
  assert.ok(meta, 'a finding for meta-description');
  const perNode = lh(res).filter((i) => i.selector);
  assert.ok(perNode.every((i) => i.details.audit !== 'link-text'), 'link-text names no nodes: one finding, no invented selector');
});

test('audits renderlint already covers better are not duplicated', opts, async () => {
  const res = await run({ viewports: [1280] });
  for (const covered of ['color-contrast', 'tap-targets', 'target-size', 'image-alt', 'viewport', 'html-has-lang', 'font-size', 'errors-in-console']) {
    assert.ok(!audits(res).includes(covered), `no lighthouse finding for ${covered}`);
  }
});

test('without the flag nothing changes', opts, async () => {
  const res = await check({
    targets: [FIXTURE], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
    config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false },
  });
  assert.deepEqual(lh(res), []);
});

test('rules.lighthouse configures the severity (and off silences the pass)', opts, async () => {
  const asError = await run({ rules: { lighthouse: 'error' } });
  assert.ok(lh(asError).length > 0 && lh(asError).every((i) => i.severity === 'error'));
  const off = await run({ rules: { lighthouse: 'off' } });
  assert.deepEqual(lh(off), []);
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
