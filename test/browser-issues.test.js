// browser-issue: findings from Chrome's own Issues (CDP Audits domain).
// The bundled headless shell emits quirks-mode and deprecation issues; the form issues
// (duplicate input ids, a <label for> pointing nowhere, an empty autocomplete attribute, an
// input without id or name) fire only in a full Chrome, which is exercised when one is
// installed (channel "chromium").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { check } from '../src/index.js';
import { launchBrowser } from '../src/browser.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, 'fixtures/defects/browser-issues.html');
const CLEAN = join(here, 'fixtures/clean/forms.html');

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

const opts = (file, b = browser, extra = {}) => ({
  targets: [file], browser: b, scan: false, configFile: false, cwd: join(here, '.tmp'),
  config: { crawl: false, screenshots: false, outputDir: join(here, '.tmp'), sweep: false, stress: false, colorSchemes: ['light'], viewports: [1280], ...extra },
});
const byCode = (res, code) => res.issues.filter((i) => i.rule === 'browser-issue' && i.details && i.details.code === code);

test('headless shell: quirks mode and deprecated APIs become browser-issue findings', async () => {
  const res = await check(opts(FIXTURE));
  const all = res.issues.filter((i) => i.rule === 'browser-issue');
  const dump = all.map((i) => `${i.details.code}: ${i.message} @ ${i.selector}`).join('\n');

  const quirks = byCode(res, 'QuirksModeIssue');
  assert.equal(quirks.length, 1, dump);
  assert.match(quirks[0].message, /quirks mode/);
  assert.match(quirks[0].message, /<!doctype html>/);
  assert.equal(quirks[0].selector, 'html', dump);

  const deps = byCode(res, 'DeprecationIssue');
  const types = deps.map((i) => i.details.type).sort();
  assert.deepEqual(types, ['PrefixedRequestAnimationFrame', 'XMLHttpRequestSynchronousInNonWorkerOutsideBeforeUnload'], dump);
  assert.ok(deps.every((i) => i.severity === 'warn'), dump);
  const xhr = deps.find((i) => i.details.type.startsWith('XMLHttpRequest'));
  assert.match(xhr.message, /synchronous XMLHttpRequest/);
  assert.match(xhr.message, /fetch/);
  assert.match(xhr.details.at, /browser-issues\.html:\d+$/, 'points at the calling line');

  // form issues fire only in a full Chrome; the headless shell must not invent them
  assert.equal(byCode(res, 'GenericIssue').length, 0, dump);
});

test('clean/forms.html produces no browser-issue', async () => {
  const res = await check(opts(CLEAN));
  assert.equal(res.issues.filter((i) => i.rule === 'browser-issue').length, 0,
    res.issues.filter((i) => i.rule === 'browser-issue').map((i) => i.message).join('\n'));
});

test('full Chrome: the form issues fire, with the violating node as selector', async (t) => {
  let full;
  try { full = await chromium.launch({ channel: 'chromium', headless: true }); } catch (e) {
    t.skip('no full Chrome installed (playwright channel "chromium" unavailable)');
    return;
  }
  try {
    const res = await check(opts(FIXTURE, full));
    const form = byCode(res, 'GenericIssue');
    const dump = res.issues.filter((i) => i.rule === 'browser-issue').map((i) => `${i.details.errorType}: ${i.message} @ ${i.selector}`).join('\n');
    const byType = (t) => form.filter((i) => i.details.errorType === t);

    const dup = byType('FormDuplicateIdForInputError');
    assert.equal(dup.length, 1, 'one finding per shared id\n' + dump);
    assert.match(dup[0].message, /id="email"/);
    assert.match(dup[0].message, /unique id/);
    assert.match(dup[0].selector || '', /^form > input/, dump); // #email matches two fields (the defect), so the selector is positional

    const ac = byType('FormAutocompleteAttributeEmptyError');
    assert.equal(ac.length, 1, dump);
    assert.match(ac[0].message, /empty autocomplete/);
    assert.match(ac[0].message, /id="company"/);
    assert.equal(ac[0].selector, '#company', dump);

    const noName = byType('FormEmptyIdAndNameAttributesForInputError');
    assert.equal(noName.length, 1, dump);
    assert.match(noName[0].message, /neither an id nor a name/);
    assert.match(noName[0].message, /Referral code/, 'named by its aria-label');
    assert.match(noName[0].selector || '', /^form > input/, dump);

    // aria-reference already reports the bad labels (<label for="pwd">, <label for="email2">): not duplicated
    assert.equal(byType('FormLabelForMatchesNonExistingIdError').length, 0, dump);
    assert.equal(byType('FormLabelForNameError').length, 0, dump);
    assert.ok(res.issues.some((i) => i.rule === 'aria-reference'), dump);

    // issues fired more than once by Chrome are reported once each
    const keys = form.map((i) => i.details.errorType + '|' + i.selector);
    assert.deepEqual(keys.sort(), Array.from(new Set(keys)).sort(), 'no duplicates\n' + dump);
  } finally {
    await full.close();
  }
});
