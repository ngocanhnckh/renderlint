import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSources } from '../src/scan.js';
import { normalize, DEFAULTS, defaultConcurrency } from '../src/config.js';
import { pruneScreens, slugFor } from '../src/runner.js';
import { mergeIssues } from '../src/report.js';
import { suggestColor, contrast } from '../src/color.js';
import { upsertSection, agentSection } from '../src/agent-instructions.js';
import { check } from '../src/index.js';
import { analyzerSource } from '../src/analyzer/bundle.js';
import { launchBrowser } from '../src/browser.js';

const here = dirname(fileURLToPath(import.meta.url));

test('static scan finds emoji and honours ignore comments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'App.jsx'), [
    'export default () => <h1>🚀 Launch</h1>;',
    '// comment with emoji 🎉 is fine',
    'const a = "✨"; // renderlint-ignore emoji',
    '// renderlint-ignore emoji -- chat demo',
    'const b = "👋";',
    'console.log("✅ done");',
    'const c = "★ ✓ © → ok";',
    'const d = "lorem ipsum dolor";',
  ].join('\n'));
  const issues = scanSources({ cwd: dir });
  assert.deepEqual(issues.map((i) => [i.rule, i.line]), [['emoji', 1], ['placeholder-text', 8]]);
});

test('config normalizes viewports and severities', () => {
  const c = normalize({ ...DEFAULTS, viewports: '1280,375x700', rules: { 'line-length': 0, contrast: 'warn' } });
  assert.deepEqual(c.viewports, [{ width: 375, height: 700 }, { width: 1280, height: 800 }]);
  assert.equal(c.rules['line-length'], 'off');
  assert.equal(c.rules.contrast, 'warn');
  assert.throws(() => normalize({ ...DEFAULTS, rules: { contrast: 'loud' } }));
});

test('config validates cpuThrottle: a number from 1 (off) to 20, or false for off', () => {
  assert.equal(normalize({ ...DEFAULTS }).cpuThrottle, 1);
  assert.equal(normalize({ ...DEFAULTS, cpuThrottle: '4' }).cpuThrottle, 4);
  assert.equal(normalize({ ...DEFAULTS, cpuThrottle: false }).cpuThrottle, 1);
  assert.throws(() => normalize({ ...DEFAULTS, cpuThrottle: 0 }));
  assert.throws(() => normalize({ ...DEFAULTS, cpuThrottle: 21 }));
  assert.throws(() => normalize({ ...DEFAULTS, cpuThrottle: 'fast' }));
  assert.throws(() => normalize({ ...DEFAULTS, cpuThrottle: true }), /false for off/);
});

test('similar findings in repeated cards are grouped', () => {
  const config = normalize({ ...DEFAULTS });
  const mk = (n, vp) => ({ rule: 'contrast', message: `Low text contrast: 3.${n}:1`, selector: `main > div.card:nth-of-type(${n}) > span`, page: '/', viewport: vp });
  const merged = mergeIssues([mk(1, 375), mk(2, 375), mk(3, 1280), mk(1, 1280)], config);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].count, 3);
  assert.deepEqual(merged[0].viewports.sort((a, b) => a - b), [375, 1280]);
});

test('contrast suggestion meets the target', () => {
  const s = suggestColor({ r: 255, g: 255, b: 255 }, { r: 34, g: 197, b: 94 }, 4.6);
  const hex = s.split(' ')[1];
  const c = { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
  const ratio = s.startsWith('text') ? contrast(c, { r: 34, g: 197, b: 94 }) : contrast({ r: 255, g: 255, b: 255 }, c);
  assert.ok(ratio >= 4.6, s + ' ' + ratio);
});

test('agent section upsert is idempotent', () => {
  const once = upsertSection('# Notes\n', agentSection());
  const twice = upsertSection(once, agentSection());
  assert.equal(once, twice);
  assert.ok(once.startsWith('# Notes'));
});

test('removing ignore directives makes intentional defects fire', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-'));
  const html = readFileSync(join(here, 'fixtures/clean/ignored.html'), 'utf8')
    .replace(/ data-renderlint-ignore(="[^"]*")?/g, '').replace('--renderlint-ignore: contrast', '');
  writeFileSync(join(dir, 'index.html'), html);
  const res = await check({ targets: [join(dir, 'index.html')], scan: false, configFile: false, cwd: dir, config: { crawl: false, screenshots: false, viewports: [375], outputDir: join(dir, '.out') } });
  const rules = Array.from(new Set(res.issues.filter((i) => i.severity === 'error').map((i) => i.rule))).sort();
  assert.deepEqual(rules, ['contrast', 'emoji', 'text-clipped']);
});

test('static server survives malformed URLs and blocks traversal', async () => {
  const { serveStatic } = await import('../src/server.js');
  const dir = mkdtempSync(join(tmpdir(), 'rl-'));
  writeFileSync(join(dir, 'index.html'), '<p>hi</p>');
  const srv = await serveStatic(dir, { base: '/repo/' });
  try {
    assert.equal((await fetch(srv.url + '/100%.png')).status, 400);
    assert.equal((await fetch(srv.url.replace('/repo', '') + '/repo/index.html')).status, 200);
    assert.equal((await fetch(srv.url + '/..%2F..%2Fetc%2Fpasswd')).status, 403);
  } finally { await srv.close(); }
});

test('cli keeps the target after a bare --stress', async () => {
  const { parseArgs } = await import('node:util');
  const argv = ['--stress', 'dist', '--no-scan'].flatMap((a, i, all) => (a === '--stress' && !/^\d+(\.\d+)?$/.test(all[i + 1] || '') ? ['--stress', '1.5'] : [a]));
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: false, options: { stress: { type: 'string' }, 'no-scan': { type: 'boolean' } } });
  assert.equal(values.stress, '1.5');
  assert.deepEqual(positionals, ['dist']);
  assert.equal(values['no-scan'], true);
});

test('sweep adds both sides of each breakpoint within its range', async () => {
  const { breakpointWidths } = await import('../src/runner.js');
  assert.deepEqual(breakpointWidths([320, 1024, 1920], [100, 641, 1024, 2560]), [320, 640, 641, 1023, 1024, 1920]);
  const c = normalize({ ...DEFAULTS });
  assert.equal(c.sweepBreakpoints, true);
  assert.equal(normalize(c).sweepBreakpoints, true, 'normalizing twice keeps the default');
  assert.equal(normalize({ ...DEFAULTS, sweep: '1024,1366' }).sweepBreakpoints, false);
  assert.equal(normalize({ ...DEFAULTS, sweepBreakpoints: false }).sweepBreakpoints, false);
});

test('pruneScreens removes earlier runs\' screenshots of the checked pages, or all of them after a full crawl', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-prune-'));
  const a = slugFor('http://localhost:5173/orders'), b = slugFor('http://localhost:5173/team'), admin = slugFor('http://localhost:5173/orders', 'admin');
  const old = Date.now() / 1000 - 3600;
  const put = (f, stale) => { writeFileSync(join(dir, f), 'x'); if (stale) utimesSync(join(dir, f), old, old); };
  put(`${a}@375.png`, true); put(`${a}@375-ux1.png`, true); put(`${b}@375.png`, true); put(`${admin}@375.png`, true);
  put(`${a}@1280.png`, false); put('notes.txt', true);
  const since = Date.now() - 1000;
  assert.equal(pruneScreens(dir, { since, pages: [{ url: 'http://localhost:5173/orders' }] }), 2);
  assert.deepEqual(readdirSync(dir).sort(), [`${a}@1280.png`, `${admin}@375.png`, `${b}@375.png`, 'notes.txt'].sort());
  // a role's page has its own slug
  assert.equal(pruneScreens(dir, { since, pages: [{ url: 'http://localhost:5173/orders', role: 'admin' }] }), 1);
  // a full crawl: every screenshot written before it started goes; this run's and other files stay
  assert.equal(pruneScreens(dir, { since, pages: [], all: true }), 1);
  assert.deepEqual(readdirSync(dir).sort(), [`${a}@1280.png`, 'notes.txt'].sort());
  assert.equal(pruneScreens(join(dir, 'missing'), { since, pages: [], all: true }), 0);
});

test('default concurrency: half the cores (3 to 4), fewer when free memory is short; not capped on macOS', () => {
  const MB = 2 ** 20;
  assert.equal(defaultConcurrency({ cores: 16, free: 40000 * MB, os: 'linux' }), 4);
  assert.equal(defaultConcurrency({ cores: 6, free: 40000 * MB, os: 'linux' }), 3);
  assert.equal(defaultConcurrency({ cores: 8, free: 8000 * MB, os: 'linux' }), 4);
  assert.equal(defaultConcurrency({ cores: 8, free: 1800 * MB, os: 'linux' }), 3);
  assert.equal(defaultConcurrency({ cores: 8, free: 1100 * MB, os: 'linux' }), 1);
  assert.equal(defaultConcurrency({ cores: 8, free: 800 * MB, os: 'darwin' }), 4);
  assert.equal(defaultConcurrency({ cores: 2, free: 0, os: 'linux' }), 3);
});

test('unsized-image layout probe leaves no style attribute behind', async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<img id="i" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="width:50px;height:50px"><img id="n" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">');
    await page.addScriptTag({ content: analyzerSource() });
    const out = await page.evaluate(() => {
      const RL = window.__renderlint;
      const i = document.getElementById('i');
      const n = document.getElementById('n');
      const before = i.getAttribute('style');
      RL.heightFollowsMedia(n); // no style attribute at all
      RL.heightFollowsMedia(i); // pre-existing inline style
      RL.analyze({ noScroll: true, rules: { 'unsized-image': 'warn' } });
      return { nHas: n.hasAttribute('style'), iHas: i.hasAttribute('style'), iStyle: i.getAttribute('style'), before };
    });
    assert.equal(out.nHas, false, 'analyzed <img> without a style attribute must not have one after the probe');
    assert.equal(out.iHas, true);
    assert.equal(out.iStyle, out.before, 'pre-existing inline style must be restored exactly');
  } finally { await browser.close(); }
});

test('image-sizing-pseudo fires unsized-image on the video poster specifically', async () => {
  const browser = await launchBrowser();
  try {
    const res = await check({
      targets: [join(here, 'fixtures/defects/image-sizing-pseudo.html')], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
      config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), sweep: false },
    });
    const hits = res.issues.filter((i) => i.rule === 'unsized-image');
    assert.ok(hits.some((i) => /#tp_video/.test(i.selector) && /^<video>/.test(i.message)), 'expected the unsized <video> poster to be reported: ' + JSON.stringify(hits));
    assert.ok(hits.some((i) => /#tp_plain/.test(i.selector)), 'expected the plain unsized <img> to be reported: ' + JSON.stringify(hits));
  } finally { await browser.close(); }
});

test('probe-leniency fixture reports exactly its documented unsized media', async () => {
  // images-sized-leniency.html documents the patterns the contain-intrinsic-size probe
  // honestly reads as height-follows-media (lone height attributes, viewport-conditional
  // sizing, load-time SVG): accepted trade-offs, too risky for fixtures/clean.
  // Pin the exact set so a probe regression can't silently add one.
  const browser = await launchBrowser();
  try {
    const res = await check({
      targets: [join(here, 'fixtures/images-sized-leniency.html')], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
      config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), sweep: false, viewports: [375] },
    });
    const ids = Array.from(new Set(res.issues.filter((i) => i.rule === 'unsized-image').map((i) => (i.selector.match(/#([\w-]+)/) || [])[1]))).sort();
    assert.deepEqual(ids, ['fp_layer', 'heightattronly', 'logoattrh', 'svgunsized', 'tailwind', 'videoposter']);
  } finally { await browser.close(); }
});

test('unsized-image stays fast on deep trees (300 images at depth 20)', async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    // A blob: URL, not a data: URL: unsized-image skips data: sources (they load with
    // the page), and this test measures the probe path it would take on real files.
    const b64 = 'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAYAAABe3VzdAAAAe0lEQVR4Ac3BgQmAAAwDsAil9P8L/FTfWPLwfkVRFEVRFEVRFEVRFEVRFEVRFEVRFEVRFEVRFEVRxJwWc1rMaTGnxZwWc1rMaTGnxZwWc1rMaTGnxZwWc1rMaTGnxZwWc1rMaTGnxZwWc1rMaTGnxZwWc1rMaTGnxZz2A388A+e7isswAAAAAElFTkSuQmCC';
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width">');
    await page.evaluate(async (b) => {
      const bin = atob(b), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      document.body.innerHTML = Array.from({ length: 300 }, () => '<div>'.repeat(20) + '<img src="' + url + '" style="width:100%" alt="x">' + '</div>'.repeat(20)).join('');
    }, b64);
    await page.evaluate(() => Promise.all(Array.from(document.images).map((i) => i.complete ? 1 : new Promise((r) => { i.onload = i.onerror = r; }))));
    await page.addScriptTag({ content: analyzerSource() });
    const out = await page.evaluate(() => {
      const rules = Object.fromEntries(window.__renderlint.rules.map((r) => [r.id, r.id === 'unsized-image' ? 'warn' : 'off']));
      const res = window.__renderlint.analyze({ noScroll: true, rules });
      return { ms: res.meta.timings['unsized-image'], hits: res.issues.filter((i) => i.rule === 'unsized-image').length };
    });
    assert.equal(out.hits, 300, 'every unsized image must be found even at depth 20');
    // One contained layout per image, not two per ancestor: the per-ancestor probe took
    // ~54s on such a tree. Allow 3s — the quiet-machine figure is well under 1s but the
    // 1000ms limit was flaky under CI load; the guarded regression was ~54s.
    assert.ok(out.ms < 3000, 'unsized-image took ' + out.ms + 'ms for 300 images at depth 20 (limit 3000ms)');
  } finally { await browser.close(); }
});
