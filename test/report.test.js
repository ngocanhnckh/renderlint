// Feature 8: the self-contained HTML report.
// Acceptance: formatHtml escapes every page-derived string (nothing in it can
// execute), every run writes .renderlint/report.html, and the report itself
// passes renderlint (dogfood).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, formatHtml } from '../src/index.js';
import { launchBrowser } from '../src/browser.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures/report/escaping.html');
const out = join(here, '.tmp');
let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

const run = (file, extra = {}) => check({
  targets: [file], browser, scan: false, configFile: false, cwd: out,
  config: { crawl: false, outputDir: out, viewports: [1280], colorSchemes: ['light'], sweep: false, stress: false, ...extra },
});

test('formatHtml escapes page-derived strings; nothing injected can execute', async () => {
  const res = await run(fixture, { screenshots: false });
  assert.ok(res.issues.length >= 3, 'the fixture should produce findings: ' + res.issues.map((i) => i.rule).join(', '));
  const html = formatHtml(res, { cwd: out });
  // The fixture's defect text is shown literally, escaped.
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped img text present');
  assert.ok(html.includes('&lt;/script&gt;&lt;script&gt;alert(2)&lt;/script&gt;'), 'escaped script text present');
  // Nothing raw: no injected markup, no executable payload.
  assert.ok(!/<img src=x/.test(html), 'no raw <img src=x');
  assert.ok(!/<script>alert/.test(html), 'no raw <script>alert');
  assert.ok(!html.includes('</script><script>alert'), 'no script breakout');
  // One file, no external requests, CSP locked down.
  assert.ok(/<meta http-equiv="Content-Security-Policy" content="default-src 'none'/.test(html), 'CSP meta present');
  assert.ok(!/src="https?:/.test(html) && !/href="https?:/.test(html), 'no external URLs');
  // Accessibility basics.
  assert.ok(html.includes('<html lang="en">'), 'lang attribute');
  assert.ok(html.includes('<main>'), 'main landmark');
  assert.ok(html.includes('<h1>'), 'h1');
});

test('every run writes .renderlint/report.html next to report.json', async () => {
  const res = await run(fixture, { screenshots: false });
  const file = join(out, 'report.html');
  assert.ok(existsSync(file), 'report.html written');
  assert.ok(existsSync(join(out, 'report.json')), 'report.json written');
  const html = readFileSync(file, 'utf8');
  assert.ok(html.startsWith('<!doctype html>'), 'is an HTML document');
  assert.equal(html, formatHtml(res, { cwd: out }), 'the file is exactly what formatHtml returns');
});

test('report.html passes renderlint itself (dogfood)', async () => {
  // Build a report from the escaping fixture, then lint the report file on
  // phone and desktop widths, light and dark.
  const res = await run(fixture, { screenshots: true });
  const file = join(out, 'report.html');
  assert.ok(existsSync(file), 'report.html written');
  const dog = await run(file, { screenshots: false, viewports: [375, 1280], colorSchemes: ['light', 'dark'] });
  const errors = dog.issues.filter((i) => i.severity === 'error');
  assert.equal(errors.length, 0, errors.map((i) => `${i.rule}: ${i.message} @ ${i.selector} [${i.viewports}]`).join('\n'));
});

test('filters work offline from file:// (severity, rule, page, clear)', async () => {
  const res = await run(fixture, { screenshots: false });
  // Add a warning on another page so every filter dimension is exercised.
  res.issues.push({ rule: 'tap-target', severity: 'warn', message: 'Tap target is 20px tall; the minimum is 24px.', selector: 'a.home', text: 'Home', pages: ['/other'], viewports: [375], schemes: ['light'], markers: [], count: 1 });
  const { writeFileSync } = await import('node:fs');
  const file = join(out, 'filter-report.html');
  writeFileSync(file, formatHtml(res, { cwd: out }));
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto('file://' + file);
    const items = page.locator('ul#list > li');
    const total = await items.count();
    const errors = await page.locator('ul#list > li[data-severity="error"]').count();
    assert.ok(total >= 3 && errors >= 1 && errors < total, `total ${total}, errors ${errors}`);
    await page.selectOption('#f-sev', 'error');
    assert.equal(await page.locator('ul#list > li:not([hidden])').count(), errors, 'severity filter hides the rest');
    await page.selectOption('#f-sev', '');
    await page.selectOption('#f-rule', 'emoji');
    assert.equal(await page.locator('ul#list > li:not([hidden])').count(), await page.locator('ul#list > li[data-rule="emoji"]').count());
    await page.selectOption('#f-rule', '');
    await page.selectOption('#f-page', '/other');
    assert.equal(await page.locator('ul#list > li:not([hidden])').count(), 1, 'page filter shows only that page');
    await page.click('#f-reset');
    assert.equal(await page.locator('ul#list > li:not([hidden])').count(), total, 'clear restores everything');
    assert.match(await page.locator('#count').textContent(), new RegExp(`^${total} of ${total} `));
  } finally { await ctx.close(); }
});

test('formatHtml embeds each screenshot once; findings link to it', async () => {
  const res = await run(fixture, { screenshots: true });
  assert.ok(res.issues.some((i) => i.markers && i.markers.length), 'findings have screenshot markers');
  const html = formatHtml(res, { embedScreenshots: true, cwd: out });
  const dataUris = html.match(/data:image\/png;base64,/g) || [];
  const files = new Set(res.issues.flatMap((i) => (i.markers || []).map((m) => m.screenshot)));
  assert.equal(dataUris.length, files.size, 'one inline copy per distinct screenshot');
  assert.ok(!html.includes('href="data:'), 'no data: links (browsers block navigating to them)');
  assert.ok(/<figure id="shot-1">/.test(html), 'screenshots are figure anchors');
  assert.ok(html.includes('href="#shot-1"'), 'findings link to the figure');
});
