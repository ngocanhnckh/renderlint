// The Claude Code hook (src/hook.js) as the agent sees it: what it prints and what it blocks on.
// Runs `renderlint hook` against a stub `check`, over a temp project whose config file is an
// empty object, so the repo's own renderlint.config.json can never leak into the hook's config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const entry = join(here, 'fixtures/hook-test-entry.mjs'); // registers the stub, then runs the real CLI

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'rl-hook-'));
  mkdirSync(join(dir, '.renderlint'), { recursive: true });
  writeFileSync(join(dir, 'renderlint.config.json'), '{}');
  writeFileSync(join(dir, 'index.html'), '<html></html>\n'); // one UI file, so the fingerprint is never empty
  return dir;
}

// One hook invocation: stdin carries the Claude Code fields, RENDERLINT_HOOK_STUB the JSON result.
function runHook(dir, stub, { stopHookActive = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [entry, 'hook'], {
      cwd: dir,
      env: { ...process.env, RENDERLINT_HOOK_STUB: JSON.stringify(stub) },
      timeout: 30000,
    }, (error, stdout, stderr) => {
      if (error && error.killed) return reject(new Error('hook timed out'));
      resolve({ status: error ? error.code : 0, stdout, stderr });
    }).stdin.end(JSON.stringify({ cwd: dir, stop_hook_active: stopHookActive }));
  });
}

test('hook: a clean result unblocks and prints nothing', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await runHook(dir, { ok: true, stats: { errors: 0, warnings: 0 }, issues: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

test('hook: errors block with exit 2 and the "fix every error" message', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await runHook(dir, { ok: false, stats: { errors: 2, warnings: 0 }, issues: [] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /renderlint found 2 UI defect\(s\) in the rendered app/);
  assert.match(r.stderr, /fix every error below/);
  assert.doesNotMatch(r.stderr, /budget/i);
});

test('hook: failed budgets with 0 errors block on the budgets, not on "fix every error"', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = {
    ok: false, stats: { errors: 0, warnings: 3 }, issues: [],
    assertions: [
      { pattern: 'dead-link', level: 'error', maxCount: 0, count: 3, passed: false, message: 'assert "dead-link" (error): dead-link: 3 found in 1 grouped finding(s), budget 0' },
      { pattern: 'tap-target', level: 'error', maxCount: 0, count: 2, passed: false, message: 'assert "tap-target" (error): tap-target: 2 found, budget 0' },
    ],
  };
  const r = await runHook(dir, result);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /renderlint found 0 UI error\(s\) in the rendered app, but assertion budgets failed: dead-link: 3 found in 1 grouped finding\(s\), budget 0; tap-target: 2 found, budget 0\./);
  assert.match(r.stderr, /fix the budgeted finding\(s\) in the source code to bring them under their budget/);
  assert.doesNotMatch(r.stderr, /raising the budget/);
  assert.doesNotMatch(r.stderr, /fix every error below/);
});

test('hook: failOn warn with warnings and 0 errors keeps the fix-the-warnings message, no empty budget list', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await runHook(dir, { ok: false, stats: { errors: 0, warnings: 2 }, issues: [], assertions: [] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /renderlint found 0 UI error\(s\) but 2 warning\(s\) in the rendered app/);
  assert.match(r.stderr, /fix every warning below/);
  assert.doesNotMatch(r.stderr, /assertion budgets failed/);
});

test('hook: a run failing with no errors, warnings or budgets (coverage gate) keeps the general message', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await runHook(dir, { ok: false, stats: { errors: 0, warnings: 0 }, issues: [], assertions: [] });
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.stderr, /failOn is "warn"/);
  assert.doesNotMatch(r.stderr, /assertion budgets failed/);
});

test('hook: one failed budget is worded as "assert <pattern> failed"', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await runHook(dir, {
    ok: false, stats: { errors: 0, warnings: 1 }, issues: [],
    assertions: [{ pattern: '*', level: 'warn', maxCount: 0, count: 1, passed: false, message: 'assert "*" (warn): all rules: 1 found, budget 0' }],
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /but assert "\*" failed: all rules: 1 found, budget 0\./);
  assert.doesNotMatch(r.stderr, /assertion budgets failed/);
});

test('hook: after the last attempt with budgets still failing, it stops and says the budgets remain', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.renderlint/hook-state.json'), JSON.stringify({ blocks: 4 })); // the 5th block gives up
  const result = {
    ok: false, stats: { errors: 0, warnings: 3 }, issues: [],
    assertions: [
      { pattern: 'dead-link', level: 'error', maxCount: 0, count: 3, passed: false, message: 'assert "dead-link" (error): dead-link: 3 found, budget 0' },
      { pattern: 'tap-target', level: 'error', maxCount: 0, count: 2, passed: false, message: 'assert "tap-target" (error): tap-target: 2 found, budget 0' },
    ],
  };
  const r = await runHook(dir, result, { stopHookActive: true });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /renderlint: 0 UI error\(s\) remain, but assertion budgets failed: dead-link: 3 found, budget 0; tap-target: 2 found, budget 0 after 4 attempts; letting you stop\./);
});

test('hook: after the last attempt with errors only, the message is unchanged', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.renderlint/hook-state.json'), JSON.stringify({ blocks: 4 }));
  const r = await runHook(dir, { ok: false, stats: { errors: 2, warnings: 0 }, issues: [] }, { stopHookActive: true });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /renderlint: 2 UI error\(s\) remain after 4 attempts; letting you stop\./);
});

test('hook: a stub that throws never traps the agent', async (t) => {
  const dir = project();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await runHook(dir, { throw: 'no server on http://localhost:3000' });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /renderlint could not run: no server on http:\/\/localhost:3000/);
});
