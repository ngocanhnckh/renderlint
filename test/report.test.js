// Feature 8: the self-contained HTML report.
// Acceptance: formatHtml escapes every page-derived string (nothing in it can
// execute), every run writes .renderlint/report.html, and the report itself
// passes renderlint (dogfood).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
  // One file, no external requests, CSP locked down: the exact policy,
  // byte for byte (a typo like an unclosed quote is a console error in Chromium),
  // and the sha256 matches the actual filter script.
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = createHash('sha256').update(script).digest('base64');
  const CSP = `default-src 'none'; img-src data: file: 'self'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`;
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`), 'exact CSP meta present');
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
  // phone and desktop widths, light and dark, with data stress on so the
  // report's own layout must survive long unbreakable words.
  const res = await run(fixture, { screenshots: true });
  const file = join(out, 'report.html');
  assert.ok(existsSync(file), 'report.html written');
  const dog = await run(file, { screenshots: false, viewports: [375, 1280], colorSchemes: ['light', 'dark'], stress: true });
  const bad = dog.issues.filter((i) => i.severity === 'error' || i.severity === 'warn');
  assert.equal(bad.length, 0, bad.map((i) => `${i.severity} ${i.rule}: ${i.message} @ ${i.selector} [${i.viewports}]`).join('\n'));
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
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  try {
    await page.goto('file://' + file);
    assert.deepEqual(consoleErrors, [], 'no console errors (CSP, syntax) on open');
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
    assert.deepEqual(consoleErrors, [], 'no console errors after filtering');
  } finally { await ctx.close(); }
});

test('formatHtml embeds each screenshot once; findings link to it', async () => {
  const res = await run(fixture, { screenshots: true });
  assert.ok(res.issues.some((i) => i.markers && i.markers.length), 'findings have screenshot markers');
  const html = formatHtml(res, { embedScreenshots: true, cwd: out });
  // Report generation drops a marker only when it points at a screenshot the
  // finding already references, so the html may contain at most as many inline
  // copies as raw distinct files — usually fewer (a light+dark pair collapses).
  const dataUris = html.match(/data:image\/png;base64,/g) || [];
  const files = new Set(res.issues.flatMap((i) => (i.markers || []).map((m) => m.screenshot)));
  assert.ok(dataUris.length >= 1 && dataUris.length <= files.size, `${dataUris.length} inline copies, ${files.size} distinct raw files`);
  assert.ok(!html.includes('href="data:'), 'no data: links (browsers block navigating to them)');
  assert.ok(/<figure id="shot-1">/.test(html), 'screenshots are figure anchors');
  assert.ok(html.includes('href="#shot-1"'), 'findings link to the figure');
});

test('the summary states whether the run passed (result.ok), and why not', () => {
  const minimal = {
    ok: true, issues: [], pages: [{ path: '/' }],
    config: { viewports: [375], outputDir: out, failOn: 'error' },
    stats: { errors: 0, warnings: 0, ms: 900, schemes: ['light'] },
  };
  const html = (over) => formatHtml({ ...minimal, ...over }, { cwd: out });
  // A passing run says so, a failing one says so and gives the reason(s).
  assert.ok(html().includes('<p class="verdict pass">✔ Passed</p>'), 'pass verdict');
  assert.ok(html({ ok: false, stats: { ...minimal.stats, errors: 2 } }).includes('<p class="verdict fail">✖ Failed — 2 error(s)</p>'), 'fail on errors');
  assert.ok(html({ ok: false, config: { ...minimal.config, failOn: 'warn' }, stats: { ...minimal.stats, warnings: 3 } }).includes('✖ Failed — 3 warning(s) (failOn: warn)'), 'failOn warn');
  const gate = html({ ok: false, coverage: { gate: ['route coverage 40% is below the minimum of 80%'] } });
  assert.ok(gate.includes('✖ Failed — coverage gate failed'), 'verdict names the coverage gate');
  assert.ok(gate.includes('✖ Coverage gate failed: route coverage 40% is below the minimum of 80%'), 'gate message shown');
  // Assertion budgets (#38's result.assertions): shown when present, pass or fail.
  const budgets = html({
    ok: false,
    config: { ...minimal.config, assert: { preset: 'renderlint:recommended', assertions: { '*': ['error', { maxCount: 0 }] } } },
    assertions: [
      { pattern: '*', level: 'error', maxCount: 0, count: 2, passed: false, message: 'assert "*" (error): all rules: 2 found, budget 0' },
      { pattern: 'contrast', level: 'warn', maxCount: 5, count: 3, passed: true, message: 'assert "contrast" (warn): contrast: 3 found, budget 5 — ok' },
      { pattern: 'emoji', level: 'warn', maxCount: 0, count: 1, passed: false, message: 'assert "emoji" (warn): emoji: 1 found, budget 0' },
    ],
  });
  // a failed warn-level budget is listed, but it doesn't fail the run, so the verdict counts only the error-level one
  assert.ok(budgets.includes('⚠ assert &quot;emoji&quot; (warn): emoji: 1 found, budget 0'), 'failed warn budget listed');
  assert.ok(budgets.includes('✖ Failed — 1 assertion budget(s) exceeded'), 'verdict names the budgets');
  assert.ok(budgets.includes('Assertion budgets (renderlint:recommended): 1 of 3 passed'), 'budget tally');
  // under failOn: "warn" a failed warn-level budget fails the run too (as in index.js), so the verdict counts it
  const warnGate = html({
    ok: false,
    config: { ...minimal.config, failOn: 'warn', assert: { preset: 'renderlint:recommended' } },
    assertions: [{ pattern: 'emoji', level: 'warn', maxCount: 0, count: 1, passed: false, message: 'assert "emoji" (warn): emoji: 1 found, budget 0' }],
  });
  assert.ok(warnGate.includes('✖ Failed — 1 assertion budget(s) exceeded'), 'warn-level budget fails under failOn warn');
  assert.ok(budgets.includes('✖ assert &quot;*&quot; (error): all rules: 2 found, budget 0'), 'failed budget line, escaped');
  assert.ok(!budgets.includes('budget 5 — ok<'), 'passed budgets are not listed one by one');
  // The baseline note appears in the summary when findings are known, and stays out otherwise.
  const bl = html({ stats: { ...minimal.stats, baseline: { file: 'renderlint-baseline.json', known: 5, fixed: 2 } } });
  assert.ok(bl.includes('5 known finding(s) in renderlint-baseline.json not shown'), 'baseline note');
  assert.ok(bl.includes('2 of the baselined ones are fixed'), 'fixed baselined count');
  assert.ok(!html().includes('known finding(s)'), 'no baseline note without a baseline');
});

test('the report fits a phone width with wide fallback fonts and long rule ids (no scrollbar)', async () => {
  // The maintainer's machine (different fallback fonts) hit a 19px scrollbar on
  // the summary table at 375px. Force a wide font and long rule ids, then the
  // page and the table wrapper must not overflow at all.
  const res = await run(fixture, { screenshots: false });
  res.issues.push(
    { rule: 'unreachable-content', severity: 'error', message: 'x', pages: ['/a'], viewports: [375], schemes: ['light'], markers: [], count: 1 },
    { rule: 'missing-viewport-meta', severity: 'error', message: 'x', pages: ['/a'], viewports: [375], schemes: ['light'], markers: [], count: 1 },
    { rule: 'control-height-mismatch', severity: 'warn', message: 'x', pages: ['/a'], viewports: [375], schemes: ['light'], markers: [], count: 1 },
  );
  const { writeFileSync } = await import('node:fs');
  const file = join(out, 'wide-report.html');
  writeFileSync(file, formatHtml(res, { cwd: out }));
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await ctx.newPage();
  try {
    await page.goto('file://' + file);
    await page.addStyleTag({ content: '* { font-family: "DejaVu Sans", Verdana, sans-serif !important; letter-spacing: .02em }' });
    const m = await page.evaluate(() => {
      const w = document.querySelector('.tablewrap');
      return { page: document.documentElement.scrollWidth, wrapClient: w.clientWidth, wrapScroll: w.scrollWidth, table: w.querySelector('table').getBoundingClientRect().width };
    });
    assert.equal(m.page, 375, 'the page itself does not scroll sideways');
    assert.equal(m.wrapScroll, m.wrapClient, `table wrapper must not overflow: ${JSON.stringify(m)}`);
    assert.ok(m.table <= m.wrapClient, `table ${m.table} fits wrapper ${m.wrapClient}`);
    // The narrow layout stacks: header hidden, every row a block under its rule.
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.tablewrap thead')).display), 'none', 'table stacks under 600px');
  } finally { await ctx.close(); }
});
