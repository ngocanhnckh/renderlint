// `renderlint hook`: Claude Code Stop hook. Runs the check when UI files
// changed since the last clean run; exit code 2 + stderr makes Claude keep
// working on the reported defects instead of ending its turn.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';

const UI_EXT = /\.(html?|jsx|tsx|vue|svelte|astro|css|scss|sass|less|mdx|js|ts|php|twig|blade\.php|liquid|hbs|ejs|njk|erb)$|^theme\.json$/;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.output', '.svelte-kit', '.astro', '.renderlint', 'coverage', '.turbo', '.vercel', '.cache', '.claude', 'vendor']);
const MAX_BLOCKS = 4;

// The block message when the gate failed on assertion budgets alone (0 errors in the findings).
// one failed budget:  `assert "dead-link" failed: dead-link: 3 found, budget 0`
// several:            `assertion budgets failed: dead-link: 3 found, budget 0; dead-link: 2 found, budget 0`
function budgetSummary(failed) {
  const budget = (r) => { const m = r.message.match(/: (.*)$/) || [null, r.message]; return m[1]; };
  return failed.length === 1
    ? `assert "${failed[0].pattern}" failed: ${budget(failed[0])}`
    : `assertion budgets failed: ${failed.map(budget).join('; ')}`;
}

function fingerprint(cwd) {
  const h = createHash('sha1');
  let n = 0;
  const walk = (d, depth) => {
    if (depth > 8 || n > 5000) return;
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP.has(e.name) || (e.name.startsWith('.') && depth === 0 && e.isDirectory())) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (UI_EXT.test(e.name) && !/\.config\.|\.test\.|\.spec\./.test(e.name)) {
        try { const s = statSync(p); h.update(p + s.mtimeMs + ':' + s.size); n++; } catch { /* ignore */ }
      }
    }
  };
  walk(cwd, 0);
  return h.digest('hex');
}

// { result, scope } for a run limited to the affected routes; { skip } when the edit renders nowhere;
// null for a full run (no page map yet, or the edit can affect every route).
async function incremental(cwd, check) {
  if (process.env.RENDERLINT_HOOK_FULL) return null;
  const { loadConfig } = await import('./config.js');
  const { config } = await loadConfig(cwd);
  const { readPageMap, planIncremental, updatePageMap } = await import('./routes/incremental.js');
  const map = readPageMap(config.outputDir);
  if (!map) return null;
  const plan = planIncremental(cwd, map);
  if (plan.mode === 'all') return null;
  if (plan.mode === 'none' && !plan.failing.length) {
    updatePageMap(config.outputDir, map, plan, { issues: [] });
    return { skip: true };
  }
  // Count budgets see only the re-checked routes here and would fire on the partial count,
  // so they are dropped from this run (a full run checks them again). Bare-level assertions
  // and the preset stay in force.
  const budgets = (config.assert && Object.entries(config.assert.assertions || {}).filter(([, a]) => a.maxCount !== null).map(([p]) => p)) || [];
  if (budgets.length) {
    const { assertions, ...rest } = config.assert;
    config = { ...config, assert: { ...rest, assertions: Object.fromEntries(Object.entries(assertions || {}).filter(([, a]) => a.maxCount === null)) } };
  }
  // routes that still had errors are checked again too (only their instances), so the agent sees those errors
  const affected = plan.routes.length;
  const extra = plan.failing.filter((r) => !plan.routes.includes(r.pattern));
  plan.paths = Array.from(new Set([...plan.paths, ...extra.flatMap((r) => r.checked)]));
  plan.routes = [...plan.routes, ...extra.map((r) => r.pattern)];
  const result = await check({ cwd, log: () => {}, config: { ...config, pages: plan.paths, crawl: false, routes: false, lighthouse: false } });
  const stale = updatePageMap(config.outputDir, map, plan, result);
  // routes not checked again that still had errors in the last run keep the hook blocking, as a full run would
  if (stale.length) {
    result.ok = false;
    result.stats.errors += stale.reduce((n, r) => n + r.errors, 0);
  }
  const scope = ` (re-checked ${affected} of ${map.routes.length} route(s) affected by ${plan.changed.length} changed file(s)` +
    (extra.length ? `, and ${extra.map((r) => r.pattern).join(', ')}, which had errors in the last run` : '') +
    (stale.length ? `; ${stale.map((r) => r.pattern).join(', ')} still had errors in the last run` : '') +
    (budgets.length ? `; count budgets ${budgets.map((p) => JSON.stringify(p)).join(', ')} skipped here, a full run checks them` : '') + ')';
  return { result, scope };
}

async function readStdin() {
  if (process.stdin.isTTY) return {};
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  try { return JSON.parse(data || '{}'); } catch { return {}; }
}

export async function hook() {
  // A hook must never trap the agent because of renderlint's own failures.
  try { return await runHook(); } catch (e) {
    process.stderr.write(`renderlint hook error (ignored): ${String(e && e.message || e).split('\n')[0]}\n`);
    return 0;
  }
}

async function runHook() {
  const input = await readStdin();
  const cwd = input.cwd || process.cwd();
  process.chdir(cwd);
  const stateDir = join(cwd, '.renderlint');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'hook-state.json');
  let state = {};
  try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* first run */ }
  const fp = fingerprint(cwd);
  if (state.cleanFingerprint === fp) return 0; // nothing changed since the last clean check
  if (!input.stop_hook_active) {
    if (state.lastSeen === fp) return 0; // no UI files touched during this turn
    state.blocks = 0;
  }
  state.lastSeen = fp;
  writeFileSync(statePath, JSON.stringify(state)); // saved before checking, so a crash doesn't re-run every turn

  const { check, formatPretty } = await import('./index.js');
  let result, scope = '';
  try {
    // After a full run (page-map.json), re-check only the routes the changed files render in.
    const inc = await incremental(cwd, check);
    if (inc && inc.skip) { state = { cleanFingerprint: fp, lastSeen: fp, blocks: 0 }; writeFileSync(statePath, JSON.stringify(state)); return 0; }
    if (inc) { result = inc.result; scope = inc.scope; } else result = await check({ cwd, log: () => {}, config: { lighthouse: false } });
  } catch (e) {
    // Can't check (no server, etc.): never trap the agent, just tell it.
    process.stderr.write(`renderlint could not run: ${String(e.message || e).split('\n')[0]}\n`);
    return 0;
  }
  if (result.ok) {
    state = { cleanFingerprint: fp, lastSeen: fp, blocks: 0 };
    writeFileSync(statePath, JSON.stringify(state));
    return 0;
  }
  state.blocks = (state.blocks || 0) + 1;
  writeFileSync(statePath, JSON.stringify(state));
  if (state.blocks > MAX_BLOCKS) {
    const failedBudgets = (result.assertions || []).filter((r) => !r.passed);
    const budgeted = failedBudgets.length ? `, but ${budgetSummary(failedBudgets)}` : '';
    process.stderr.write(`renderlint: ${result.stats.errors} UI error(s) remain${budgeted} after ${MAX_BLOCKS} attempts; letting you stop. Tell the user what is unresolved.\n`);
    return 0;
  }
  if (result.stats.errors === 0) {
    const failedBudgets = (result.assertions || []).filter((r) => !r.passed);
    if (failedBudgets.length) {
      // Failed budgets alone blocked the run: the findings stay warnings, so don't tell the agent to "fix every error".
      process.stderr.write(
        `renderlint found 0 UI error(s) in the rendered app${scope}, but ${budgetSummary(failedBudgets)}. You are not done: fix the budgeted finding(s) in the source code to bring them under their budget, ` +
        'then finish. Don\'t edit the budgets, run `renderlint baseline` or edit renderlint-baseline.json to get done: only the user changes budgets or the baseline.\n\n' +
        formatPretty(result, { maxPerRule: 8, cwd }) + '\n');
      return 2;
    }
    // ok is false with no errors and no failed budget: failOn "warn" with warnings left. (Anything else,
    // e.g. a failed coverage gate, falls through to the general message below.)
    if (result.stats.warnings) {
      process.stderr.write(
        `renderlint found 0 UI error(s) but ${result.stats.warnings} warning(s) in the rendered app${scope}, and failOn is "warn". You are not done: fix every warning below (in the source code), ` +
        'then finish. Each finding says what to change; "How to fix" at the end has more. Don\'t silence a finding to get done: ' +
        'only if the user wants it that way, mark the element with data-renderlint-ignore="<rule>" and data-renderlint-reason="…", ' +
        'or, for a finding at a source line, put `// renderlint-ignore <rule> -- <reason>` on the line above. ' +
        'Don\'t run `renderlint baseline` or edit renderlint-baseline.json either: only the user decides what it accepts.\n\n' +
        formatPretty(result, { maxPerRule: 8, cwd }) + '\n');
      return 2;
    }
  }
  process.stderr.write(
    `renderlint found ${result.stats.errors} UI defect(s) in the rendered app${scope}. You are not done: fix every error below (in the source code), ` +
    'then finish. Each finding says what to change; "How to fix" at the end has more. Don\'t silence a finding to get done: ' +
    'only if the user wants it that way, mark the element with data-renderlint-ignore="<rule>" and data-renderlint-reason="…", ' +
    'or, for a finding at a source line, put `// renderlint-ignore <rule> -- <reason>` on the line above. ' +
    'Don\'t run `renderlint baseline` or edit renderlint-baseline.json either: only the user decides what it accepts.\n\n' +
    formatPretty(result, { maxPerRule: 8, cwd }) + '\n');
  return 2;
}
