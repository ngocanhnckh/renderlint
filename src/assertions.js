// LHCI-style assertions: a named preset plus per-rule count budgets ("dead-link: at most 0",
// "at most 3 warnings of any rule"). Evaluated on the merged findings, after the baseline:
// only findings the baseline does not know are counted.
import { RULES } from './rules-meta.js';

export const ASSERT_LEVELS = ['off', 'warn', 'error'];

export const PRESETS = Object.freeze({
  'renderlint:recommended': {},  // today's defaults; with no assertions of its own it changes nothing
  'renderlint:strict': { '*': ['error', {}] },  // every finding is an error (= failOn: "warn")
});

const LEVEL_RANK = { off: 0, warn: 1, error: 2 };

// A rule an assertion applies to is unambiguous, so a misspelt rule id ("dead-lnk") is a
// config error: it would pass with "0 found" forever and the gate would never fire. A glob may
// overlap other patterns ("text-*" and "*"), so a glob matching fewer than two rule ids only warns.
function checkPattern(pattern) {
  if (checkedPatterns.has(pattern)) return;
  checkedPatterns.add(pattern);
  if (!pattern.includes('*')) {
    if (!RULES[pattern]) throw new Error(`renderlint: unknown rule "${pattern}" in assert.assertions (rule ids: ${Object.keys(RULES).join(', ')})`);
    return;
  }
  const re = globToRe(pattern);
  const hits = Object.keys(RULES).filter((id) => re.test(id));
  if (hits.length < 2) {
    console.warn(`renderlint: assertion pattern "${pattern}" matches ${hits.length ? `only "${hits[0]}"` : 'no rule id'} — globs must match at least two (use the rule id itself for one rule)`);
  }
}
const checkedPatterns = new Set(); // warn once per pattern per process (config is normalized twice)

// A pattern is a rule id or a glob over rule ids ("text-*", "*").
function globToRe(pattern) {
  return new RegExp('^' + pattern.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}

export function normalizeAssert(assert) {
  if (assert === undefined || assert === null || assert === false) return null;
  if (typeof assert !== 'object' || Array.isArray(assert)) {
    throw new Error('renderlint: "assert" must be an object: { "preset": "renderlint:recommended", "assertions": { "dead-link": ["error", { "maxCount": 0 }] } }');
  }
  const out = { preset: 'renderlint:recommended', assertions: {} };
  for (const k of Object.keys(assert)) {
    if (k !== 'preset' && k !== 'assertions') throw new Error(`renderlint: unknown key "${k}" in "assert" (use preset | assertions)`);
  }
  if (assert.preset !== undefined) {
    if (!PRESETS[assert.preset]) throw new Error(`renderlint: unknown assert preset ${JSON.stringify(assert.preset)} (use ${Object.keys(PRESETS).join(' | ')})`);
    out.preset = assert.preset;
  }
  if (assert.assertions !== undefined) {
    if (typeof assert.assertions !== 'object' || assert.assertions === null || Array.isArray(assert.assertions)) {
      throw new Error('renderlint: "assert.assertions" must map a rule (or a glob such as "text-*" or "*") to a level: { "dead-link": ["error", { "maxCount": 0 }] }');
    }
    for (const [pattern, entry] of Object.entries(assert.assertions)) {
      if (!pattern || typeof pattern !== 'string') throw new Error(`renderlint: assertion key ${JSON.stringify(pattern)} must be a rule id or a glob (e.g. "dead-link", "text-*", "*")`);
      checkPattern(pattern);
      let level, opts = {};
      if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
        level = entry === 0 || entry === false ? 'off' : entry === 1 ? 'warn' : entry === 2 || entry === true ? 'error' : entry;
      } else if (Array.isArray(entry) && entry.length >= 1 && entry.length <= 2 && (typeof entry[0] === 'string' || typeof entry[0] === 'number' || typeof entry[0] === 'boolean') && (entry.length === 1 || (entry[1] && typeof entry[1] === 'object' && !Array.isArray(entry[1])))) {
        // ["error"] (like LHCI) or ["error", { maxCount: n }]
        level = entry[0] === 0 || entry[0] === false ? 'off' : entry[0] === 1 ? 'warn' : entry[0] === 2 || entry[0] === true ? 'error' : entry[0];
        opts = entry[1] || {};
      } else if (!Array.isArray(entry) && typeof entry === 'object' && ASSERT_LEVELS.includes(entry.level) && (entry.maxCount === null || entry.maxCount === undefined || Number.isInteger(entry.maxCount)) && Object.keys(entry).every((k) => k === 'level' || k === 'maxCount')) {
        out.assertions[pattern] = { level: entry.level, maxCount: entry.maxCount ?? null }; // already normalized (config is normalized twice)
        continue;
      } else {
        throw new Error(`renderlint: assertion "${pattern}" must be a level ("off" | "warn" | "error") or [level, { "maxCount": n }] (got ${JSON.stringify(entry)})`);
      }
      if (!ASSERT_LEVELS.includes(level)) throw new Error(`renderlint: assertion "${pattern}" has invalid level ${JSON.stringify(level)} (use off | warn | error)`);
      const norm = { maxCount: null };
      if (opts.maxCount !== undefined && opts.maxCount !== null) {
        if (!(Number.isInteger(opts.maxCount) && opts.maxCount >= 0)) throw new Error(`renderlint: assertion "${pattern}" maxCount must be an integer >= 0 (got ${JSON.stringify(opts.maxCount)})`);
        norm.maxCount = opts.maxCount;
      }
      for (const k of Object.keys(opts)) {
        if (k !== 'maxCount') throw new Error(`renderlint: assertion "${pattern}" has unknown option ${JSON.stringify(k)} (only "maxCount")`);
      }
      out.assertions[pattern] = { level, maxCount: norm.maxCount };
    }
  }
  return out;
}

// One finding's level: the bare-level assertion whose pattern matches its rule (assertions > rules > preset);
// none: the preset's, else the rule's config severity (already applied in i.severity). An assertion with a
// maxCount only gates: it never changes severity, so a budget can't fail the run twice (finding AND budget).
function levelFor(rule, assertions) {
  let exact, star = null;
  for (const [pattern, a] of Object.entries(assertions)) {
    if (a.maxCount !== null) continue; // budgeted assertions only gate; they don't re-sever findings
    if (pattern === rule) exact = exact && LEVEL_RANK[exact.level] >= LEVEL_RANK[a.level] ? exact : a;
    else if (pattern === '*' || globToRe(pattern).test(rule)) star = star && LEVEL_RANK[star.level] >= LEVEL_RANK[a.level] ? star : a;
  }
  return exact || star || null;
}

// Effective severity of every finding, and the budget results, for the merged findings of a run.
// maxCount counts findings as reported: a finding the report shows as "×3 similar elements"
// counts 3 (one per element it summarizes), because that is the number a reader sees in the report.
export function applyAssertions(issues, config) {
  const assertions = config.assert && config.assert.assertions ? config.assert.assertions : {};
  const preset = config.assert ? PRESETS[config.assert.preset] : null;
  const presetStar = preset && preset['*'] ? { level: preset['*'][0], maxCount: preset['*'][1].maxCount ?? null } : null;
  let changed = false;
  for (const i of issues) {
    let sev;
    const a = levelFor(i.rule, assertions);
    if (a) sev = a.level === 'off' ? 'off' : a.level;
    else if (presetStar && config.rules[i.rule] === undefined) sev = presetStar.level; // an explicit "rules" entry beats the preset
    else sev = i.severity; // recommended preset or an explicit rules entry: keep
    if (sev !== i.severity) {
      if (!changed) { issues = issues.slice(); changed = true; }
      issues[issues.indexOf(i)] = { ...i, severity: sev };
    }
  }
  if (changed) issues = issues.filter((i) => i.severity !== 'off');
  const results = [];
  const patterns = new Set([...Object.keys(assertions), ...(presetStar ? ['*'] : [])]);
  for (const pattern of patterns) {
    const spec = assertions[pattern] || presetStar;
    if (spec.maxCount === null || spec.level === 'off') continue;
    const re = pattern === '*' ? null : globToRe(pattern);
    const counted = issues.filter((i) => !i.known && (re ? re.test(i.rule) : true));
    const count = counted.reduce((n, i) => n + (i.count || 1), 0);
    const groups = counted.length;
    const rules = Array.from(new Set(counted.map((i) => i.rule))).sort();
    const passed = count <= spec.maxCount;
    const r = {
      pattern,
      rule: pattern.includes('*') ? null : pattern,
      rules,
      level: spec.level,
      maxCount: spec.maxCount,
      count,
      groups,
      passed,
    };
    if (!passed) {
      const grouped = groups < count ? ` in ${groups} grouped finding(s)` : '';
      const what = pattern.includes('*') ? (rules.length ? rules.join(', ') : 'no rules') : pattern;
      r.message = `assert "${pattern}" (${spec.level}): ${what}: ${count} found${grouped}, budget ${spec.maxCount}`;
    } else {
      const what = pattern.includes('*') ? 'all rules' : pattern;
      r.message = `assert "${pattern}" (${spec.level}): ${what}: ${count} found, budget ${spec.maxCount} — ok`;
    }
    results.push(r);
  }
  results.sort((a, b) => a.pattern.localeCompare(b.pattern));
  return { issues, results };
}

// Compact summary of every assertion run, for the terminal and report.md.
export function formatAssertions(results, { failedOnly = false, red = (s) => s, yellow = (s) => s, green = (s) => s, dim = (s) => s, bold = (s) => s } = {}) {
  const out = [];
  for (const r of results) {
    if (failedOnly && r.passed) continue;
    out.push(r.passed
      ? green('  ✔ ') + dim(r.message)
      : (r.level === 'error' ? red('  ✖ ') : yellow('  ⚠ ')) + bold(r.message));
  }
  return out;
}
