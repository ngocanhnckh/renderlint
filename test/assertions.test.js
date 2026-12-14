// LHCI-style assertions: config validation, budget evaluation and the budgets fixture end to end.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, DEFAULTS } from '../src/config.js';
import { normalizeAssert, applyAssertions, formatAssertions } from '../src/assertions.js';
import { check, formatPretty, formatMarkdown, formatGithub } from '../src/index.js';
import { launchBrowser } from '../src/browser.js';

const here = dirname(fileURLToPath(import.meta.url));
const conf = (assert, extra = {}) => normalize({ ...DEFAULTS, ...extra, assert });

const issue = (o) => ({ rule: 'dead-link', severity: 'warn', message: 'Link goes nowhere (href="#") and has no click handler.', selector: 'nav > a:nth-of-type(1)', pages: ['/'], viewports: [375], count: 1, ...o });

test('assert config is validated', () => {
  assert.throws(() => conf([]), /"assert" must be an object/);
  assert.throws(() => conf({ budgets: {} }), /unknown key "budgets" in "assert"/);
  assert.throws(() => conf({ preset: 'renderlint:everything' }), /unknown assert preset/);
  assert.throws(() => conf({ assertions: ['dead-link'] }), /"assert\.assertions" must map/);
  assert.throws(() => conf({ assertions: { 'dead-link': ['loud', {}] } }), /invalid level "loud"/);
  assert.throws(() => conf({ assertions: { 'dead-link': [['error'], {}] } }), /invalid level|must be a level/);
  assert.throws(() => conf({ assertions: { 'dead-link': ['error', { maxCount: 1.5 }] } }), /maxCount must be an integer >= 0/);
  assert.throws(() => conf({ assertions: { 'dead-link': ['error', { maxCount: -1 }] } }), /maxCount must be an integer >= 0/);
  assert.throws(() => conf({ assertions: { 'dead-link': ['error', { minCount: 0 }] } }), /unknown option "minCount"/);
  assert.throws(() => conf({ assertions: { 'dead-link': { level: 'error', bogus: 1 } } }), /must be a level/);
  // a misspelt rule id would pass with "0 found" forever: it is a config error, like an unknown key
  assert.throws(() => conf({ assertions: { 'dead-lnk': ['error', { maxCount: 0 }] } }), /unknown rule "dead-lnk" in assert\.assertions/);
});

test('assert config normalizes levels, and normalizing twice keeps it intact', () => {
  const c = conf({ assertions: { 'dead-link': ['error', { maxCount: 0 }], '*': [1, { maxCount: 2 }], emoji: 0, contrast: 'warn', 'tap-target': ['error'] } });
  assert.deepEqual(c.assert, {
    preset: 'renderlint:recommended',
    assertions: {
      'dead-link': { level: 'error', maxCount: 0 },
      '*': { level: 'warn', maxCount: 2 },
      emoji: { level: 'off', maxCount: null },
      contrast: { level: 'warn', maxCount: null },
      'tap-target': { level: 'error', maxCount: null }, // ["error"], like LHCI
    },
  });
  // config is normalized once when loaded and again in check()
  assert.deepEqual(normalize({ ...DEFAULTS, assert: c.assert }).assert, c.assert);
  assert.equal(conf(null).assert, null);
  assert.equal(normalize({ ...DEFAULTS }).assert, null);
});

test('a glob matching no rule id warns (it is not a config error), and the warning names the pattern', () => {
  const warnings = [];
  const orig = console.warn;
  console.warn = (m) => warnings.push(m);
  try {
    const c = conf({ assertions: { 'zzz-*': ['error', { maxCount: 0 }] } });
    assert.deepEqual(c.assert.assertions['zzz-*'], { level: 'error', maxCount: 0 });
  } finally { console.warn = orig; }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /assertion pattern "zzz-\*" matches no rule id/);
});

test('budgets count findings as reported: a finding of ×3 similar elements counts 3', () => {
  const config = conf({ assertions: { 'dead-link': ['error', { maxCount: 0 }] } });
  const { issues, results } = applyAssertions([issue({ count: 3 })], config);
  assert.equal(results.length, 1);
  const r = results[0];
  assert.equal(r.rule, 'dead-link');
  assert.equal(r.level, 'error');
  assert.equal(r.maxCount, 0);
  assert.equal(r.count, 3);
  assert.equal(r.groups, 1);
  assert.equal(r.passed, false);
  assert.match(r.message, /assert "dead-link" \(error\): dead-link: 3 found in 1 grouped finding\(s\), budget 0/);
  // an assertion with a maxCount only gates: the finding itself keeps its severity
  // (otherwise the run would fail on the re-severed finding even when the budget passes)
  assert.equal(issues[0].severity, 'warn');
});

test('a budget inside its limit passes, and the result says so', () => {
  const config = conf({ assertions: { 'dead-link': ['error', { maxCount: 3 }] } });
  const { results } = applyAssertions([issue({ count: 3 })], config);
  assert.equal(results[0].passed, true);
  assert.match(results[0].message, /dead-link: 3 found, budget 3 — ok/);
});

test('"*" counts every rule; known (baselined) findings are not counted', () => {
  const config = conf({ assertions: { '*': ['warn', { maxCount: 2 }] } });
  const live = issue({ count: 3 });
  const known = issue({ rule: 'contrast', severity: 'error', known: true, count: 5 });
  const { results } = applyAssertions([live, known], config);
  const star = results.find((r) => r.pattern === '*');
  assert.equal(star.count, 3); // the baselined contrast finding (×5) is not counted
  assert.equal(star.passed, false);
  assert.deepEqual(star.rules, ['dead-link']);
  assert.match(star.message, /assert "\*" \(warn\): dead-link: 3 found in 1 grouped finding\(s\), budget 2/);
});

test('a bare level re-severs matching findings; "off" drops them; globs match rule ids', () => {
  const config = conf({ assertions: { 'text-*': 'error', emoji: 'off' } });
  const { issues } = applyAssertions([
    issue({ rule: 'text-overflow', severity: 'error' }),
    issue({ rule: 'text-near-overlap' }),
    issue({ rule: 'emoji', severity: 'error' }),
    issue(),
  ], config);
  assert.equal(issues.find((i) => i.rule === 'text-overflow').severity, 'error');
  assert.equal(issues.find((i) => i.rule === 'text-near-overlap').severity, 'error'); // warn by default, raised by "text-*"
  assert.equal(issues.some((i) => i.rule === 'emoji'), false); // off: removed
  assert.equal(issues.find((i) => i.rule === 'dead-link').severity, 'warn'); // untouched
});

test('precedence: an assertion beats the preset and "rules"; "rules" beats the preset', () => {
  const config = conf({ preset: 'renderlint:strict', assertions: { 'dead-link': 'warn' } }, { rules: { contrast: 'warn' } });
  const { issues } = applyAssertions([issue({ rule: 'contrast' }), issue()], config);
  assert.equal(issues.find((i) => i.rule === 'contrast').severity, 'warn'); // the explicit rules entry wins over the preset
  assert.equal(issues.find((i) => i.rule === 'dead-link').severity, 'warn'); // and the explicit assertion wins over both
});

test('renderlint:strict turns findings with no rules entry or assertion into errors', () => {
  const config = conf({ preset: 'renderlint:strict' });
  const { issues } = applyAssertions([issue()], config);
  assert.equal(issues[0].severity, 'error');
});

test('a glob with maxCount only gates; it does not re-sever findings', () => {
  const config = conf({ assertions: { 'text-*': ['error', { maxCount: 2 }] } });
  const { issues } = applyAssertions([issue({ rule: 'text-near-overlap' })], config);
  assert.equal(issues[0].severity, 'warn');
});

test('an exact-rule assertion with maxCount only gates too; a passed budget leaves severities alone', () => {
  const config = conf({ assertions: { 'dead-link': ['error', { maxCount: 5 }], contrast: ['warn', { maxCount: 3 }] } });
  const { issues, results } = applyAssertions([issue({ count: 3 }), issue({ rule: 'contrast', severity: 'error', count: 100 })], config);
  assert.deepEqual(issues.map((i) => i.severity), ['warn', 'error']); // untouched: no double failure
  assert.equal(results.find((r) => r.pattern === 'dead-link').passed, true); // 3 <= 5
  assert.equal(results.find((r) => r.pattern === 'contrast').passed, false); // 100 > 3, a failed warn budget
});

test('renderlint:recommended keeps today\'s severities; no assert means no results', () => {
  const config = conf({ preset: 'renderlint:recommended' });
  const { issues, results } = applyAssertions([issue(), issue({ rule: 'contrast', severity: 'error' })], config);
  assert.deepEqual(issues.map((i) => i.severity), ['warn', 'error']);
  assert.deepEqual(results, []);
  assert.deepEqual(applyAssertions([issue()], normalize({ ...DEFAULTS })).results, []);
});

test('formatAssertions renders one line per budget', () => {
  const config = conf({ assertions: { 'dead-link': ['error', { maxCount: 0 }], '*': ['warn', { maxCount: 5 }] } });
  const { results } = applyAssertions([issue({ count: 3 })], config);
  const lines = formatAssertions(results);
  assert.equal(lines.length, 2);
  assert.match(lines.find((l) => l.includes('✖')), /assert "dead-link".*budget 0/);
  assert.match(lines.find((l) => l.includes('✔')), /assert "\*".*budget 5 — ok/);
});

// End to end: the budgets fixture (3 dead-link warnings) gated by its renderlint.config.json.
const fixtureDir = join(here, 'fixtures/budgets');
let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

const e2e = (config = {}) => check({
  targets: [fixtureDir], browser, scan: false, cwd: fixtureDir,
  config: { screenshots: false, outputDir: mkdtempSync(join(tmpdir(), 'rl-assert-')), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false, ...config },
});

test('end to end: the example assert config fails the run on dead-link (3 > 0) and on "*"', async () => {
  const res = await e2e(); // renderlint.config.json of the fixture is picked up from cwd
  assert.equal(res.ok, false);
  assert.equal(res.assertions.length, 2);
  const dead = res.assertions.find((a) => a.pattern === 'dead-link');
  const star = res.assertions.find((a) => a.pattern === '*');
  assert.deepEqual({ level: dead.level, maxCount: dead.maxCount, count: dead.count, passed: dead.passed }, { level: 'error', maxCount: 0, count: 3, passed: false });
  assert.deepEqual({ level: star.level, maxCount: star.maxCount, count: star.count, passed: star.passed }, { level: 'warn', maxCount: 1, count: 3, passed: false });
  assert.match(dead.message, /assert "dead-link" \(error\): dead-link: 3 found in 1 grouped finding\(s\), budget 0/);
  // budgets only gate: the dead-link finding stays a warning, and the summary shows 3 warnings, 0 errors
  const finding = res.issues.find((i) => i.rule === 'dead-link');
  assert.equal(finding.severity, 'warn');
  assert.equal(res.stats.errors, 0);
  assert.equal(res.stats.warnings, 3);
  // every output format shows the gate results
  const pretty = formatPretty(res, { cwd: fixtureDir });
  assert.match(pretty, /Assertions \(renderlint:recommended\)/);
  assert.match(pretty, /assert "dead-link" \(error\): dead-link: 3 found in 1 grouped finding\(s\), budget 0/);
  assert.match(pretty, /assert "\*" \(warn\): dead-link: 3 found in 1 grouped finding\(s\), budget 1/);
  assert.match(formatMarkdown(res), /✖ assert "dead-link" \(error\): dead-link: 3 found.*budget 0/);
  const gh = formatGithub(res);
  assert.match(gh, /::error title=renderlint assert dead-link::assert "dead-link" \(error\): dead-link: 3 found.*budget 0/);
  assert.match(gh, /::warning title=renderlint assert \*::/);
  // report.json carries result.assertions
  const report = JSON.parse(readFileSync(join(res.config.outputDir, 'report.json'), 'utf8'));
  assert.equal(report.ok, false);
  assert.equal(report.assertions.length, 2);
  assert.match(report.assertions.find((a) => a.pattern === 'dead-link').message, /budget 0/);
});

test('end to end: a failed warn-level budget fails only under failOn: "warn"', async () => {
  const budgetsOnly = { assert: { assertions: { '*': ['warn', { maxCount: 1 }] } } }; // 3 > 1: fails at warn
  const strict = await e2e({ ...budgetsOnly, failOn: 'warn' });
  assert.equal(strict.ok, false); // failOn: "warn" fails the run on a failed warn budget
  const lax = await e2e(budgetsOnly); // default failOn: "error"
  assert.equal(lax.ok, true); // a warn budget alone does not fail it (the findings stay warnings)
  assert.equal(lax.assertions[0].passed, false);
});

test('end to end: without the assert block the same page passes unchanged (3 warnings)', async () => {
  const res = await check({
    targets: [fixtureDir], browser, scan: false, configFile: false, cwd: mkdtempSync(join(tmpdir(), 'rl-assert-')),
    config: { crawl: true, screenshots: false, outputDir: mkdtempSync(join(tmpdir(), 'rl-assert-')), viewports: [375], colorSchemes: ['light'], sweep: false, stress: false },
  });
  assert.equal(res.ok, true);
  assert.equal(res.assertions, undefined);
  assert.equal(res.stats.warnings, 3);
  assert.equal(res.stats.errors, 0);
  assert.doesNotMatch(formatPretty(res, { cwd: fixtureDir }), /Assertions/);
});
