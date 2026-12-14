// browser-issue: findings from Chrome's own Issues (CDP Audits domain), and form-markup:
// the deterministic form checks run in-page so every browser agrees.
// Verified empirically (Chromium 1255, see the probe in this file's history): QuirksMode,
// Deprecation and MixedContent issues fire in the bundled headless shell AND in a full
// Chrome; the form GenericIssues fire only in a full Chrome, which is why they are in-page
// (src/analyzer/rules/form-markup.js) instead of CDP-collected.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import https from 'node:https';
import { execSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { check } from '../src/index.js';
import { launchBrowser } from '../src/browser.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, 'fixtures/defects/browser-issues.html');
const CLEAN = join(here, 'fixtures/clean/forms.html');

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

const opts = (target, extra = {}) => ({
  targets: [target], browser, scan: false, configFile: false, cwd: join(here, '.tmp'),
  config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), sweep: false, stress: false, colorSchemes: ['light'], viewports: [1280], ...extra },
});
const byCode = (res, code) => res.issues.filter((i) => i.rule === 'browser-issue' && i.details && i.details.code === code);
const byRule = (res, rule) => res.issues.filter((i) => i.rule === rule);

test('headless shell: quirks mode and deprecated APIs become browser-issue findings', async () => {
  const res = await check(opts(FIXTURE));
  const all = byRule(res, 'browser-issue');
  const dump = all.map((i) => `${i.details.code}: ${i.message} @ ${i.selector}`).join('\n');

  // every finding points at an element: node-less ones (deprecations) fall back to <body>
  for (const i of all) assert.equal(typeof i.selector, 'string', `${i.details.code} has no selector\n${dump}`);

  const quirks = byCode(res, 'QuirksModeIssue');
  assert.equal(quirks.length, 1, dump);
  assert.match(quirks[0].message, /quirks mode/);
  assert.match(quirks[0].message, /<!doctype html>/);
  assert.equal(quirks[0].selector, 'html', dump);

  const deps = byCode(res, 'DeprecationIssue');
  const types = deps.map((i) => i.details.type).sort();
  assert.deepEqual(types, ['PrefixedRequestAnimationFrame', 'XMLHttpRequestSynchronousInNonWorkerOutsideBeforeUnload'], dump);
  assert.ok(deps.every((i) => i.severity === 'warn'), dump);
  assert.ok(deps.every((i) => i.selector === 'body'), 'deprecations are page-level\n' + dump);
  const xhr = deps.find((i) => i.details.type.startsWith('XMLHttpRequest'));
  assert.match(xhr.message, /synchronous XMLHttpRequest/);
  assert.match(xhr.message, /fetch/);
  assert.match(xhr.details.at, /browser-issues\.html:\d+$/, 'points at the calling line');

  // the form checks are in-page now: no CDP GenericIssue findings anywhere
  assert.equal(byCode(res, 'GenericIssue').length, 0, dump);
});

test('form-markup: duplicate ids and empty autocomplete fire in-page, in every browser', async () => {
  const res = await check(opts(FIXTURE));
  const form = byRule(res, 'form-markup');
  const dump = res.issues.map((i) => `${i.rule}: ${i.message} @ ${i.selector}`).join('\n');

  const dup = form.filter((i) => i.details.id === 'email');
  assert.equal(dup.length, 1, 'one finding per shared id\n' + dump);
  assert.match(dup[0].message, /id="email" in the same form:/);
  assert.match(dup[0].message, /unique id/);
  assert.match(dup[0].selector || '', /^form > input/, dump); // #email matches two fields, so the selector is positional

  const dupOutside = form.filter((i) => i.details.id === 'newsletter');
  assert.equal(dupOutside.length, 1, 'one finding for the form-less group\n' + dump);
  assert.match(dupOutside[0].message, /id="newsletter" outside any form:/);

  const ac = form.filter((i) => /empty autocomplete/.test(i.message));
  assert.equal(ac.length, 1, dump);
  assert.match(ac[0].message, /id="company"/);
  assert.equal(ac[0].selector, '#company', dump);

  // <label for="pwd"> / <label for="email2"> point at nothing: aria-reference's, not form-markup's
  // (Chrome splits them into FormLabelForNameError / FormLabelForMatchesNonExistingIdError,
  // but aria-reference already reports every dangling label, so form-markup stays silent).
  // The two labels merge into one aria-reference finding with a count (report.js groups
  // list-like repeats of the same defect).
  assert.equal(form.filter((i) => i.details.for).length, 0, dump);
  const aria = byRule(res, 'aria-reference');
  assert.equal(aria.length, 1, dump);
  assert.equal(aria[0].count, 2, 'both dangling labels, merged\n' + dump);
  assert.match(aria[0].message + (aria[0].similar || []).join(' '), /email2/, dump);

  // the input with neither id nor name is not reported (Chrome's check floods ordinary forms)
  assert.ok(!form.some((i) => /neither an id nor a name/.test(i.message)), dump);
});

test('over HTTP: the deprecation location keeps the path, drops the origin and port', async () => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><script>
try { const x = new XMLHttpRequest(); x.open('GET', 'data:text/plain,hi', false); x.send(); } catch (e) {}
</script></head><body><p>x</p></body></html>`;
  const srv = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  await new Promise((r) => srv.listen(0, r));
  try {
    const port = srv.address().port;
    const res = await check(opts(`http://127.0.0.1:${port}/`));
    const deps = byCode(res, 'DeprecationIssue');
    assert.equal(deps.length, 1, res.issues.map((i) => `${i.rule}: ${i.message}`).join('\n'));
    assert.equal(deps[0].details.at, '/:2', 'path:line, no origin or port');
    assert.ok(!String(deps[0].details.at).includes(String(port)), 'no random port in the finding');
    assert.match(deps[0].message, /At \/:2\.$/);
  } finally {
    srv.close();
  }
});

test('clean/forms.html produces no browser-issue and no form-markup', async () => {
  const res = await check(opts(CLEAN));
  const bad = res.issues.filter((i) => i.rule === 'browser-issue' || i.rule === 'form-markup');
  assert.equal(bad.length, 0, bad.map((i) => i.message).join('\n'));
});

test('wrapped labels, aria-labeled, hidden and honeypot fields stay silent', async () => {
  // the patterns Chrome's FormEmptyIdAndNameAttributesForInputError flagged (see review probe react.html)
  const res = await check(opts(join(here, 'fixtures/clean/form-markup-spa.html')));
  const bad = res.issues.filter((i) => i.rule === 'browser-issue' || i.rule === 'form-markup');
  assert.equal(bad.length, 0, bad.map((i) => i.message).join('\n'));
});

test('the same form repeated per tab, dialog or breakpoint stays silent (Chrome checks per form)', async () => {
  // review probes tabs.html / dialog.html: duplicate ids across different forms are not a defect
  const res = await check(opts(join(here, 'fixtures/clean/form-markup-groups.html')));
  const bad = res.issues.filter((i) => i.rule === 'browser-issue' || i.rule === 'form-markup');
  assert.equal(bad.length, 0, bad.map((i) => i.message).join('\n'));
});

test('a subresource blocked as mixed content is one broken-resource finding, not three', async () => {
  // Chrome reports the same blocked request as a console error ("Mixed Content: …"), a
  // failed request and an Audits MixedContentIssue; only the broken-resource finding must
  // remain. example.invalid is used because loopback is a trustworthy origin and its
  // mixed content is not blocked.
  const tmp = join(here, '.tmp');
  mkdirSync(tmp, { recursive: true }); // a fresh clone has no .tmp yet
  execSync(`openssl req -x509 -newkey rsa:2048 -keyout "${join(tmp, 'test-k.pem')}" -out "${join(tmp, 'test-c.pem')}" -days 2 -nodes -subj "/CN=localhost"`, { stdio: 'pipe' });
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>M</title><script src="http://example.invalid/a.js"></scr` + `ipt></head><body><main><h1>M</h1></main></body></html>`;
  const srv = https.createServer({ key: readFileSync(join(tmp, 'test-k.pem')), cert: readFileSync(join(tmp, 'test-c.pem')) }, (req, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  await new Promise((r) => srv.listen(0, r));
  try {
    const res = await check(opts(`https://localhost:${srv.address().port}/`));
    const dump = res.issues.map((i) => `${i.rule}: ${i.message}`).join('\n');
    const blocked = res.issues.filter((i) => /example\.invalid/.test(i.message) || (i.details && /example\.invalid/.test(i.details.url || '')));
    assert.equal(blocked.length, 1, 'one finding for the blocked script\n' + dump);
    assert.equal(blocked[0].rule, 'broken-resource', dump);
    assert.match(blocked[0].message, /mixed content/);
  } finally {
    srv.close();
  }
});
