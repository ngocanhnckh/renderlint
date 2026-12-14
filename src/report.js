// Merges raw findings and formats them for humans and coding agents.
import { readFileSync, openSync, readSync, closeSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { RULES, IGNORE_HELP } from './rules-meta.js';
import { formatAssertions } from './assertions.js';
import { effectiveSeverity, groupKey } from './runner.js';

export function mergeIssues(raw, config) {
  const groups = new Map();
  for (const i of raw) {
    const severity = effectiveSeverity(i, config);
    if (severity === 'off') continue;
    if ((config.ignore || []).some((ig) => !ig.selector && (!ig.rule || ig.rule === i.rule) && (!ig.page || globLike(ig.page, i.page || '')) && (!ig.message || new RegExp(ig.message).test(i.message)))) continue;
    const key = groupKey(i);
    let g = groups.get(key);
    if (!g) {
      g = { ...i, severity, viewports: [], pages: [], markers: [], schemes: [] };
      delete g.viewport; delete g.page; delete g.url; delete g.marker; delete g.scheme;
      groups.set(key, g);
    }
    if (i.scheme && !g.schemes.includes(i.scheme)) g.schemes.push(i.scheme);
    if (i.viewport && !g.viewports.includes(i.viewport)) g.viewports.push(i.viewport);
    if (i.page && !g.pages.includes(i.page)) g.pages.push(i.page);
    if (i.marker && i.screenshot) g.markers.push({ screenshot: i.screenshot, n: i.marker, viewport: i.viewport });
  }
  // Collapse repeats of the same defect in list items/cards (selectors that
  // differ only by :nth-of-type) into one finding with a count.
  const similar = new Map();
  for (const g of groups.values()) {
    const shape = (sel) => (sel || '').replace(/:nth-of-type\(\d+\)/g, '');
    const msgShape = g.message.replace(/"[^"]*"/g, '""').replace(/\d+(\.\d+)?/g, '#');
    const key = g.selector ? [g.rule, shape(g.selector), shape(g.related && g.related.selector), msgShape, g.schemes.join()].join('|') : 'u|' + similar.size;
    const first = similar.get(key);
    if (!first) { g.count = 1; similar.set(key, g); continue; }
    first.count++;
    for (const v of g.viewports) if (!first.viewports.includes(v)) first.viewports.push(v);
    for (const p of g.pages) if (!first.pages.includes(p)) first.pages.push(p);
    (first.similar = first.similar || []).push(g.selector);
  }
  const order = { error: 0, warn: 1 };
  return Array.from(similar.values()).sort((a, b) => order[a.severity] - order[b.severity] || a.rule.localeCompare(b.rule));
}

function globLike(p, s) { return new RegExp('^' + p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(s); }

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = (s) => c('31', s), yellow = (s) => c('33', s), dim = (s) => c('2', s), bold = (s) => c('1', s), cyan = (s) => c('36', s), green = (s) => c('32', s);

// Where to make the fix in the Elementor editor, shown when a finding comes from an Elementor widget.
const RESPONSIVE = 'switch the editor to Mobile/Tablet view and set a smaller size there (Style > Typography > Size), replace fixed px widths with % or "Full Width" (Advanced > Layout > Width), and set the container\'s Direction to Column on mobile.';
const ELEMENTOR_FIX = {
  'text-overflow': RESPONSIVE + ' Long words: Advanced > Custom CSS `selector { overflow-wrap: anywhere; hyphens: auto; }` (Pro), or the site\'s custom CSS.',
  'text-clipped': RESPONSIVE,
  'text-crowding': RESPONSIVE,
  'fragile-layout': RESPONSIVE,
  'viewport-overflow': RESPONSIVE + ' Also check negative margins and Advanced > Position on each device.',
  'content-overflow': 'check the widget\'s Advanced > Layout width and negative margins on each device, and Advanced > Position (absolute) offsets.',
  'element-overlap': 'check negative margins, Advanced > Position (absolute) and Z-index on each device, or use container Gap instead of margins.',
  'text-overlap': 'check negative margins and Advanced > Position on each device; on mobile set the container\'s Direction to Column.',
  contrast: 'change the widget\'s Style > Text Color, or fix the Global Colors in Site Settings once (Elementor\'s default Primary #6EC1E4 and Text #7A7A7A both fail on white).',
  'image-distortion': 'in the Image widget set only Width and leave Height on auto, or set Object Fit to Cover.',
  emoji: 'use an Icon, Icon Box or Icon List widget (Font Awesome or an uploaded SVG) instead of emoji in the text.',
  'placeholder-text': 'edit the widget and replace the default text.',
  'dead-link': 'set the button\'s Link field, or remove the button.',
  'font-size-min': 'raise Style > Typography > Size for Mobile.',
  'tap-target': 'increase the button\'s Padding (Style) or Size for Mobile.',
  'icon-misaligned': 'set Vertical Align / Icon Position in the widget, or Align Items: Center on the container.',
};

// The gate results of the assert block (LHCI-style budgets): one line each.
export function assertionsSection(result, colors) {
  if (!result.assertions || !result.assertions.length) return [];
  return [bold('Assertions') + dim(` (${result.config.assert.preset})`), ...formatAssertions(result.assertions, colors)];
}

function sourceStr(src) {
  if (!src) return '';
  if (src.elementor) {
    const e = src.elementor;
    return `Elementor ${e.type} ${e.id}` + (e.doc ? ` in ${e.docType} #${e.doc} — edit: ${e.edit}` : '');
  }
  const file = src.file ? src.file.replace(/^.*?\/(src|app|pages|components)\//, '$1/') : '';
  const block = src.block && `block ${src.block}` + (src.templatePart ? ` in the ${src.templatePart} template part` : '');
  return [src.component, file && (file + (src.line ? ':' + src.line : '')), !src.component && !file && block].filter(Boolean).join(' — ');
}

// Route coverage: one line, then every route that was not checked, with the reason.
export function formatCoverage(cov, { max = 30 } = {}) {
  if (!cov) return [];
  const lines = [];
  const bad = cov.list.filter((r) => r.status !== 'checked' && r.status !== 'excluded');
  lines.push((bad.length ? yellow('◐ ') : green('✔ ')) + bold('Coverage') + ' ' + cov.line + dim(` (${cov.percent}% of routes; up to ${cov.perRoute} instance(s) per route)`));
  const label = { 'needs-auth': 'needs sign-in', 'needs-role': 'needs a role', 'needs-params': 'needs param values', redirected: 'redirects', unreachable: 'not reachable', error: 'failed', 'not-checked': 'not checked' };
  for (const r of bad.slice(0, max)) lines.push(`  ${yellow(label[r.status] || r.status)} ${r.pattern}${r.file ? dim('  ' + r.file) : r.inferred ? dim('  (seen, no route in the source)') : ''}${r.reason ? dim(' — ' + r.reason) : ''}`);
  if (bad.length > max) lines.push(dim(`  … ${bad.length - max} more in .renderlint/coverage.json`));
  for (const g of cov.gate || []) lines.push(red('  ✖ ' + g));
  return lines;
}

// Which page was checked as which role, and which ones the app didn't show.
function roleCoverageLines(c) {
  const out = [];
  const rows = (c.pages || []).slice().sort((a, b) => a.route.localeCompare(b.route));
  const roles = c.roles.length ? c.roles : ['default'];
  if (rows.length && (c.roles.length || rows.some((r) => Object.values(r.roles).some((v) => v !== 'checked')))) {
    const w = Math.min(36, Math.max(5, ...rows.map((r) => r.route.length)));
    out.push(dim(`${c.roles.length ? 'Pages by role' : 'Pages'}${c.framework ? ` (routes from the ${c.framework} router)` : ''}:`));
    const cw = roles.map((name) => Math.min(48, Math.max(name.length, 7, ...rows.map((r) => (r.roles[name] || '').length))));
    if (c.roles.length) out.push(dim('  ' + 'route'.padEnd(w) + '  ' + roles.map((r, i) => r.padEnd(cw[i])).join('  ')));
    for (const r of rows) {
      const cells = roles.map((name, i) => {
        const v = r.roles[name], t = (v || '—').slice(0, cw[i]).padEnd(cw[i]);
        return v === undefined ? dim(t) : v === 'checked' ? green(t) : /\((expected|ordinary redirect|not a finding)\)$/.test(v) ? dim(t) : yellow(t);
      });
      out.push('  ' + r.route.slice(0, w).padEnd(w) + '  ' + cells.join('  '));
    }
  }
  const skipped = c.skipped || [];
  for (const s of skipped.slice(0, 10)) out.push(yellow('  not checked: ') + s.route + dim(` (${s.reason})`));
  if (skipped.length > 10) out.push(dim(`  … ${skipped.length - 10} more not checked (roleCoverage.skipped in report.json)`));
  if (c.overLimit) out.push(yellow(`  ${c.overLimit.count} more page(s) found but not checked`) + dim(` (maxPages ${c.overLimit.maxPages}${c.roles.length ? ' per role' : ''}): ${c.overLimit.routes.join(', ')}${c.overLimit.count > c.overLimit.routes.length ? ', …' : ''}. Raise "maxPages" to check them.`));
  if (out.length) out.push('');
  return out;
}

export function formatPretty(result, { maxPerRule = 12, cwd = process.cwd() } = {}) {
  const { pages, config, stats } = result;
  const issues = result.issues.filter((i) => !i.known); // baselined findings: counted below, not listed
  const lines = [];
  const vps = config.viewports.map((v) => v.width + 'px').join(', ');
  lines.push(bold('renderlint') + dim(` — ${pages.length} page(s) × viewports ${vps}${stats.schemes.length > 1 ? ' × ' + stats.schemes.join('/') : ''}${stats.scanned ? ` + source scan (${stats.scanned} findings)` : ''}`));
  if (result.coverage) lines.push(...formatCoverage(result.coverage));
  if (result.roleCoverage) lines.push(...roleCoverageLines(result.roleCoverage));
  if (!issues.length) {
    lines.push(green(stats.baseline ? '✔ No new UI defects.' : '✔ No UI defects found.'));
    lines.push(...progressLines(stats));
    const assertions = assertionsSection(result, { red, yellow, green, dim, bold });
    if (assertions.length) lines.push('', ...assertions);
    return lines.join('\n');
  }
  lines.push('');
  const byRule = new Map();
  for (const i of issues) { if (!byRule.has(i.rule)) byRule.set(i.rule, []); byRule.get(i.rule).push(i); }
  let n = 0;
  for (const [rule, list] of byRule) {
    const sev = list[0].severity;
    lines.push((sev === 'error' ? red('✖ ') : yellow('⚠ ')) + bold(rule) + dim(` (${list.length})  `) + dim(RULES[rule] ? RULES[rule].summary : ''));
    for (const i of list.slice(0, maxPerRule)) {
      n++;
      const tag = i.severity === 'error' ? red('error') : yellow('warn ');
      lines.push(`  ${tag} ${i.message}` + (i.count > 1 ? bold(` (×${i.count} similar elements)`) : ''));
      if (i.file) {
        lines.push(dim('        at ') + cyan(`${i.file}:${i.line}:${i.column}`) + dim('  ' + (i.text || '')));
      } else if (i.selector) {
        lines.push(dim('        at ') + cyan(i.selector) + (i.text ? dim(`  "${i.text}"`) : ''));
        if (i.related && i.related.selector !== i.selector) lines.push(dim('      with ') + i.related.selector + (i.related.text ? dim(`  "${i.related.text.slice(0, 50)}"`) : ''));
        const src = sourceStr(i.source);
        if (src) lines.push(dim('        in ') + src);
      }
      const where = [];
      if (i.pages.length) where.push('page ' + i.pages.slice(0, 4).join(', ') + (i.pages.length > 4 ? ` +${i.pages.length - 4}` : ''));
      const vws = (i.viewports || []).slice().sort((a, b) => a - b);
      const allVps = config.viewports.every((v) => vws.includes(typeof v === 'object' ? v.width : v));
      if (vws.length && allVps) where.push('all viewports');
      else if (vws.length) where.push('at ' + (vws.length > 6 ? vws.slice(0, 5).map((v) => v + 'px').join(', ') + ` +${vws.length - 5} more` : vws.map((v) => v + 'px').join(', ')));
      if (i.schemes && i.schemes.length === 1 && i.schemes[0] === 'dark') where.push('dark mode only');
      if (i.markers.length) where.push('see ' + relative(cwd, i.markers[0].screenshot) + ' #' + i.markers[0].n);
      if (where.length) lines.push(dim('        ' + where.join(' · ')));
      if (i.details && i.details.suggestion) lines.push(dim('       fix ') + `use ${i.details.suggestion} (currently ${i.details.fg} on ${i.details.bg})`);
    }
    if (list.length > maxPerRule) lines.push(dim(`  … ${list.length - maxPerRule} more ${rule} finding(s) in .renderlint/report.json`));
    lines.push('');
  }
  lines.push(bold('How to fix'));
  for (const [rule, list] of byRule) {
    if (!RULES[rule]) continue;
    lines.push(`  ${bold(rule)}: ${RULES[rule].fix}`);
    if (ELEMENTOR_FIX[rule] && list.some((i) => i.source && i.source.elementor)) lines.push(`    ${dim('In Elementor:')} ${ELEMENTOR_FIX[rule]}`);
  }
  lines.push('');
  lines.push(dim(IGNORE_HELP));
  const e = stats.errors, w = stats.warnings;
  // only a failed error-level budget makes the gate fail without errors in the findings themselves
  // (a failed warn-level budget fails the run under failOn: "warn", where w is then non-zero anyway)
  const budgetFailed = config.failOn !== 'never' && (result.assertions || []).some((r) => !r.passed && r.level === 'error');
  lines.push('');
  lines.push(...progressLines(stats));
  const assertions = assertionsSection(result, { red, yellow, green, dim, bold });
  if (assertions.length) lines.push(...assertions, '');
  lines.push((e ? red(bold(`✖ ${e} error(s)`)) : budgetFailed ? red(bold('✖ 0 errors · budget failed')) : green('✔ 0 errors')) + ', ' + (w ? yellow(`${w} warning(s)`) : '0 warnings') +
    (stats.suppressed ? dim(` · ${stats.suppressed} element(s) marked data-renderlint-ignore`) : '') +
    dim(' · screenshots in ' + relative(cwd, config.outputDir) + '/screens'));
  return lines.join('\n');
}

// "Since the last run: 3 fixed, 1 new" and the baseline's state.
export function progressLines(stats) {
  const out = [];
  const p = stats.progress;
  if (p) out.push(dim('Since the last run: ') + (p.fixed ? green(`${p.fixed} fixed`) : '0 fixed') + ', ' + (p.new ? yellow(`${p.new} new`) : '0 new') + dim('.'));
  const b = stats.baseline;
  if (b && b.known) out.push(dim(`${b.known} known finding(s) in ${b.file} not shown (--no-baseline shows them).`));
  if (b && b.fixed) out.push(green(`${b.fixed} finding(s) in ${b.file} are fixed:`) + dim(' run `npx renderlint baseline` to drop them from the file.'));
  return out;
}

export function formatMarkdown(result) {
  const { stats } = result;
  const issues = result.issues.filter((i) => !i.known);
  const p = stats.progress, b = stats.baseline;
  const out = ['# renderlint report', '', `**${stats.errors} error(s), ${stats.warnings} warning(s)** across ${result.pages.length} page(s).` +
    (p ? ` Since the last run: ${p.fixed} fixed, ${p.new} new.` : '') +
    (b && b.known ? ` ${b.known} known finding(s) in \`${b.file}\` not listed${b.fixed ? `; ${b.fixed} of the baselined ones are fixed` : ''}.` : ''), ''];
  if (result.coverage) {
    const cov = result.coverage;
    out.push(`**Coverage:** ${cov.line} (${cov.percent}% of routes).`, '', '| Route | Status | Instances | Checked | File |', '|---|---|---|---|---|');
    for (const r of cov.list) out.push(`| \`${r.pattern}\` | ${r.status}${r.reason ? ': ' + r.reason.replace(/\|/g, '\\|') : ''} | ${r.instances} | ${(r.checked || []).length} | ${r.file ? '`' + r.file + '`' : ''} |`);
    for (const g of cov.gate || []) out.push('', `**Coverage gate failed:** ${g}`);
    out.push('');
  }
  for (const i of issues) {
    out.push(`- **${i.severity}** \`${i.rule}\` — ${i.message}`);
    if (i.file) out.push(`  - at \`${i.file}:${i.line}\``);
    if (i.selector) out.push(`  - element \`${i.selector}\`${i.text ? ` "${i.text}"` : ''}${i.source ? ` — ${sourceStr(i.source)}` : ''}`);
    if (i.pages.length) out.push(`  - pages ${i.pages.join(', ')} · viewports ${i.viewports.join(', ')}${i.schemes && i.schemes.length === 1 && i.schemes[0] === 'dark' ? ' · dark mode only' : ''}`);
    if (i.markers.length) out.push(`  - screenshot \`${i.markers[0].screenshot}\` marker #${i.markers[0].n}`);
  }
  if (result.assertions && result.assertions.length) {
    out.push('', `## Assertions (${result.config.assert.preset})`, '');
    for (const a of result.assertions) out.push(`- ${a.passed ? '✔' : a.level === 'error' ? '✖' : '⚠'} ${a.message}`);
  }
  return out.join('\n');
}

export function formatGithub(result) {
  const findings = result.issues.filter((i) => !i.known).map((i) => {
    const level = i.severity === 'error' ? 'error' : 'warning';
    const loc = i.file ? `file=${i.file},line=${i.line},col=${i.column},` : (i.source && i.source.file && !/^https?:/.test(i.source.file) ? `file=${i.source.file.replace(/^\//, '')},line=${i.source.line || 1},` : '');
    return `::${level} ${loc}title=renderlint ${i.rule}::${i.message}${i.selector ? ` (${i.selector}${i.pages.length ? ' on ' + i.pages.join(', ') : ''})` : ''}`;
  });
  const asserts = (result.assertions || []).filter((a) => !a.passed).map((a) => `::${a.level === 'error' ? 'error' : 'warning'} title=renderlint assert ${a.pattern}::${a.message}`);
  return [...findings, ...asserts].join('\n');
}

// ---------------------------------------------------------------------------
// Self-contained HTML report (Lighthouse-style): one file, no external
// requests, works offline, filterable. Everything page-derived is HTML-escaped;
// the JSON driving the filters has every `<` escaped so it can sit in a
// <script type="application/json"> block. Quoted defect text (which may look
// like markup or contain the literal words the content rules flag) is wrapped
// in elements with data-renderlint-ignore so the report passes renderlint itself.
// Screenshots are shown once per distinct file (figure#shot-N) and findings
// link to them, so multi-scheme / multi-viewport runs still reference every shot.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const escJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
// Report-internal paths (screenshot hrefs, link labels) are always posix,
// even when the report is generated on Windows.
const posix = (p) => String(p ?? '').split(sep).join('/');

function shotDataUri(file) {
  try {
    return 'data:image/png;base64,' + readFileSync(file).toString('base64');
  } catch {
    return null; // missing or unreadable screenshot: fall back to the relative path
  }
}

// A PNG's pixel size from its header (IHDR), so each screenshot <img> carries width/height and
// reserves its box before it loads: the report must not shift while the images arrive.
function pngSize(file) {
  try {
    const b = Buffer.alloc(24);
    const fd = openSync(file, 'r');
    let n;
    try { n = readSync(fd, b, 0, 24, 0); } finally { closeSync(fd); }
    if (n < 24 || b.toString('latin1', 1, 4) !== 'PNG') return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  } catch {
    return null;
  }
}

const HTML_CSS = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#17202a;--muted:#5c6875;--line:#d8dde4;--chip:#eef1f5;--code:#f0f2f5;--err:#b3261e;--errbg:#fdeceb;--warnbg:#fff6e0;--accent:#0b57d0;--ok:#137333}
@media (prefers-color-scheme:dark){:root{--bg:#14171b;--card:#1d2127;--fg:#e3e7ec;--muted:#9aa5b1;--line:#333a44;--chip:#2a3038;--code:#262c34;--err:#f2b8b5;--errbg:#3a2120;--warnbg:#33290f;--accent:#a8c7fa;--ok:#81c995}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{max-width:1000px;margin:0 auto;padding:28px 20px 0}
main{max-width:1000px;margin:0 auto;padding:0 20px 64px}
h1{font-size:1.6rem;margin:0 0 4px}
h2{font-size:1.15rem;margin:0 0 12px}
#sub{color:var(--muted);margin:4px 0 0}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-top:20px}
#summary ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:10px}
#summary li{background:var(--chip);border-radius:8px;padding:8px 14px}
#summary b{font-size:1.2rem;display:block}
#summary .err b{color:var(--err)}
#summary p{margin:12px 0 0;color:var(--muted)}
/* The verdict: whether the run passed (the exit code), before the counts. */
#summary .verdict{margin:0 0 12px;font-size:1.05rem;font-weight:600;color:var(--fg)}
#summary .verdict.pass{color:var(--ok)}
#summary .verdict.fail{color:var(--err)}
#summary .gate{margin:0 0 12px;font-weight:600;color:var(--err)}
#summary .budget{margin:2px 0 0}
#summary .budget.fail{color:var(--err)}
#summary .budget.warn-b{color:var(--fg)}
#summary .note{margin:6px 0 0}
#filters .row{display:flex;flex-wrap:wrap;gap:14px;align-items:end}
#filters label{display:block;color:var(--muted)}
/* Native select arrows hug the border regardless of padding (dropdown-arrow): use our own chevron. */
#filters select{margin-top:4px;display:block;padding:8px 40px 8px 10px;border:1px solid var(--line);border-radius:8px;color:var(--fg);font:inherit;appearance:none;background:var(--card) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%235c6875' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 12px center}
@media (prefers-color-scheme:dark){#filters select{background:var(--card) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%239aa5b1' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 12px center}}
#filters button{margin-top:4px;padding:9px 16px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font:inherit;cursor:pointer}
#count{margin:0;color:var(--muted)}
table{border-collapse:collapse}
/* The summary table must never scroll sideways on a phone (accidental-scrollbar),
   with any fallback font: cells wrap anywhere, and on narrow screens each row
   stacks — the rule id, then "errors: n · warnings: n", then what it catches. */
.tablewrap{margin-top:12px}
th,td{text-align:left;padding:6px 14px 6px 0;border-bottom:1px solid var(--line);vertical-align:top}
td:last-child,th:last-child{padding-right:0}
td{overflow-wrap:anywhere}
@media (max-width:600px){
.tablewrap thead{display:none}
.tablewrap tr{display:block;padding:8px 0}
.tablewrap td{display:block;border:0;padding:0}
.tablewrap td:first-child{padding-bottom:2px}
.tablewrap td:nth-child(2),.tablewrap td:nth-child(3){display:inline}
.tablewrap td:nth-child(2)::before{content:"errors: ";color:var(--muted)}
.tablewrap td:nth-child(3)::before{content:" · warnings: ";color:var(--muted)}
.tablewrap td:last-child{padding-top:2px}
}
th{color:var(--muted);font-weight:600}
caption{text-align:left;color:var(--muted);padding-bottom:6px}
ul#list{list-style:none;margin:0;padding:0;display:grid;gap:14px}
li.f{border:1px solid var(--line);border-radius:10px;padding:14px 16px;background:var(--card);overflow-wrap:anywhere}
li.f[hidden]{display:none}
.f-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.f-head>*{min-width:0}
.f-head code{font-size:1rem;background:none;padding:0}
.sev{border-radius:6px;padding:2px 8px;font-size:.85rem;font-weight:600}
.sev.error{background:var(--errbg);color:var(--err)}
.sev.warn{background:var(--warnbg);color:var(--fg)}
.sim{color:var(--muted)}
.f-msg{margin:8px 0 0;overflow-wrap:anywhere}
.f-src{margin:4px 0 0;color:var(--muted);overflow-wrap:anywhere}
.f-where{margin:6px 0 0;color:var(--muted)}
.f-fix{margin:6px 0 0;color:var(--muted)}
.f-shot{margin:10px 0 0;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
code{background:var(--code);border-radius:5px;padding:1px 5px;overflow-wrap:anywhere}
.shotnum{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;border-radius:50%;background:var(--errbg);color:var(--err);font-weight:700;padding:0 4px}
a{color:var(--accent)}
figcaption{color:var(--muted);margin-top:6px}
figure{margin:12px 0 0}
img{max-width:100%;height:auto;border:1px solid var(--line);border-radius:8px}
#filters button:focus-visible,a:focus-visible,select:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
`;

// Plain JS, no page-derived content: filter the findings rendered below.
const HTML_JS = `
(function(){
var data=JSON.parse(document.getElementById('renderlint-data').textContent);
var list=document.getElementById('list');
function $(id){return document.getElementById(id)}
function fill(id,values,label){
  var sel=$(id);
  values.forEach(function(v){
    var o=document.createElement('option');
    o.value=v;
    o.textContent=label?label(v):v;
    sel.appendChild(o);
  });
}
fill('f-sev',data.severities,function(v){return v==='error'?'Errors':'Warnings'});
fill('f-rule',data.rules);
fill('f-page',data.pages);
function apply(){
  var sev=$('f-sev').value,rule=$('f-rule').value,page=$('f-page').value,shown=0;
  Array.prototype.forEach.call(list.children,function(li){
    var ok=(!sev||li.getAttribute('data-severity')===sev)&&(!rule||li.getAttribute('data-rule')===rule)&&(!page||(li.getAttribute('data-pages')||'').split('\\n').indexOf(page)>=0);
    li.hidden=!ok;
    if(ok)shown++;
  });
  $('count').textContent=shown+' of '+data.total+' finding(s) shown';
}
$('f-sev').addEventListener('change',apply);
$('f-rule').addEventListener('change',apply);
$('f-page').addEventListener('change',apply);
$('f-reset').addEventListener('click',function(){
  $('f-sev').value='';$('f-rule').value='';$('f-page').value='';
  apply();
});
apply();
})();
`;

export function formatHtml(result, { embedScreenshots = false, cwd = process.cwd() } = {}) {
  const { pages, config, stats } = result;
  const issues = result.issues.filter((i) => !i.known);
  const p = stats.progress, b = stats.baseline;

  const allPages = [];
  for (const i of issues) for (const pg of i.pages || []) if (!allPages.includes(pg)) allPages.push(pg);
  allPages.sort();
  const allRules = Array.from(new Set(issues.map((i) => i.rule))).sort();
  const severities = ['error', ...(issues.some((i) => i.severity === 'warn') ? ['warn'] : [])];

  const findings = issues.map((i) => {
    const meta = RULES[i.rule] || {};
    const where = [];
    if (i.pages && i.pages.length) where.push('page ' + i.pages.join(', '));
    if (i.viewports && i.viewports.length) where.push('at ' + i.viewports.slice().sort((a, b) => a - b).map((v) => v + 'px').join(', '));
    if (i.schemes && i.schemes.length) where.push(i.schemes.join(' + '));
    const parts = [];
    if (i.file) parts.push({ code: i.file + ':' + i.line + (i.column ? ':' + i.column : ''), text: i.text });
    if (i.selector) parts.push({ code: i.selector, text: i.text });
    if (i.related && i.related.selector && i.related.selector !== i.selector) parts.push({ code: i.related.selector, text: i.related.text, prefix: 'with ' });
    const src = sourceStr(i.source);
    return {
      rule: i.rule,
      severity: i.severity,
      summary: meta.summary || '',
      message: i.message,
      count: i.count || 1,
      parts,
      source: src,
      where: where.join(' · '),
      pages: i.pages || [],
      fix: meta.fix || '',
      suggestion: i.details && i.details.suggestion ? `use ${i.details.suggestion} (currently ${i.details.fg} on ${i.details.bg})` : '',
      markers: (i.markers || []).filter((m, idx, arr) => arr.findIndex((x) => x.screenshot === m.screenshot) === idx),
    };
  });

  // Each distinct screenshot is shown once, as <figure id="shot-N">, and the
  // findings that have a marker on it link to it: without this dedupe every
  // finding on the same page repeats the same full-page image (and embed
  // mode would inline the whole PNG once per <img> plus once per <a href>,
  // blowing the single file up many-fold).
  const shotIndex = new Map();
  for (const f of findings) for (const m of f.markers) if (m.screenshot && !shotIndex.has(m.screenshot)) shotIndex.set(m.screenshot, shotIndex.size + 1);
  const shots = Array.from(shotIndex.entries()).map(([file, id]) => {
    // href is relative to report.html (which sits in outputDir), so the file
    // stays portable next to report.json; embed inlines the PNG instead.
    const rel = posix(relative(config.outputDir || cwd, file));
    const ms = findings.flatMap((f) => f.markers.filter((m) => m.screenshot === file).map((m) => ({ n: m.n, viewport: m.viewport })));
    return { id, file, href: embedScreenshots ? (shotDataUri(file) || rel) : rel, label: rel, size: pngSize(file), markers: ms.slice(0, 8), more: ms.length > 8 ? ms.length - 8 : 0 };
  });
  const shotRef = (m) => {
    const id = shotIndex.get(m.screenshot);
    return { n: m.n, id, label: shots[id - 1].label };
  };

  const errCount = findings.filter((f) => f.severity === 'error').length;
  const warnCount = findings.length - errCount;
  const vps = config.viewports.map((v) => (typeof v === 'object' ? v.width : v) + 'px').join(', ');

  const summaryBits = [
    `${pages.length} page(s) × ${vps}${stats.schemes.length > 1 ? ' × ' + stats.schemes.join('/') : ''}, checked in ${(stats.ms / 1000).toFixed(1)}s`,
  ];
  if (p) summaryBits.push(`since the last run: ${p.fixed || 0} fixed, ${p.new || 0} new`);
  // known (baselined) findings get their own note in the summary, with how to show them
  if (stats.suppressed) summaryBits.push(`${stats.suppressed} element(s) marked data-renderlint-ignore`);

  // Pass/fail verdict, mirroring the exit code (result.ok). The reasons say why
  // a run failed beyond the raw counts: the coverage gate, the assertion
  // budgets (#38's result.assertions, handled when present), or the findings.
  const gate = (result.coverage && result.coverage.gate) || [];
  const assertions = result.assertions || [];
  const failedBudgets = assertions.filter((a) => !a.passed);
  const failReasons = [];
  if (stats.errors) failReasons.push(`${stats.errors} error(s)`);
  if (config.failOn === 'warn' && stats.warnings) failReasons.push(`${stats.warnings} warning(s) (failOn: warn)`);
  // the budgets that fail the run, as in index.js: error-level ones, and warn-level ones under failOn: "warn"
  const failingBudgets = failedBudgets.filter((a) => a.level === 'error' || (a.level === 'warn' && config.failOn === 'warn'));
  if (failingBudgets.length) failReasons.push(`${failingBudgets.length} assertion budget(s) exceeded`);
  if (gate.length) failReasons.push('coverage gate failed');
  const budgetLines = assertions.length
    ? `<p class="note">Assertion budgets (${esc(config.assert && config.assert.preset || '')}): ${assertions.filter((a) => a.passed).length} of ${assertions.length} passed</p>\n` +
      failedBudgets.map((a) => `<p class="budget ${a.level === 'error' ? 'fail' : 'warn-b'}">${a.level === 'error' ? '✖' : '⚠'} ${esc(a.message)}</p>`).join('\n')
    : '';

  const itemHtml = (f, idx) => {
    const srcLines = f.parts.map((part) => {
      // Quoted element text is data: never interpreted as markup or linted.
      const text = part.text ? ` <span class="f-text" data-renderlint-ignore>“${esc(part.text)}”</span>` : '';
      return `<p class="f-src">${part.prefix || 'at '}<code>${esc(part.code)}</code>${text}</p>`;
    }).join('\n');
    // A finding is renderlint's own structure; only the strings quoted from
    // the checked page (message, element text) are data and exempt from linting.
    return `<li class="f" data-rule="${esc(f.rule)}" data-severity="${esc(f.severity)}" data-pages="${esc(f.pages.join('\n'))}" id="f${idx}">
<div class="f-head"><span class="sev ${esc(f.severity)}">${f.severity === 'error' ? 'error' : 'warn'}</span><code>${esc(f.rule)}</code><span data-renderlint-ignore>${esc(f.summary)}</span>${f.count > 1 ? `<span class="sim">×${f.count} similar elements</span>` : ''}</div>
<p class="f-msg" data-renderlint-ignore>${esc(f.message)}</p>
${srcLines}
${f.source ? `<p class="f-src">in ${esc(f.source)}</p>` : ''}
${f.where ? `<p class="f-where">${esc(f.where)}</p>` : ''}
${f.suggestion ? `<p class="f-fix">fix: ${esc(f.suggestion)}</p>` : ''}
${f.fix ? `<p class="f-fix" data-renderlint-ignore>fix: ${esc(f.fix)}</p>` : ''}
${f.markers.length ? `<p class="f-shot">${f.markers.map((m) => { const s = shotRef(m); return `<span class="shotnum" aria-hidden="true">${s.n}</span> <a href="#shot-${s.id}">${esc(s.label.split('/').pop())} #${s.n}</a>`; }).join(' ')}</p>` : ''}
</li>`;
  };

  const filterData = { total: findings.length, severities, rules: allRules, pages: allPages };
  const hasFilters = findings.length > 0;

  // Per-rule error/warning counts for the summary table.
  const byRule = new Map();
  for (const f of findings) {
    const r = byRule.get(f.rule) || { errors: 0, warnings: 0, count: 0 };
    if (f.severity === 'error') r.errors += f.count; else r.warnings += f.count;
    r.count++;
    byRule.set(f.rule, r);
  }
  // Rule summaries are renderlint's own catalogue text, quoted as data: they
  // mention the exact strings the content rules flag (e.g. "[object Object]"),
  // so the table is exempt from the content rules.
  const ruleRows = Array.from(byRule.entries()).map(([rule, r]) => {
    const summary = RULES[rule] ? RULES[rule].summary : '';
    return `<tr><td><code>${esc(rule)}</code></td><td>${r.errors || '—'}</td><td>${r.warnings || '—'}</td><td data-renderlint-ignore>${esc(summary)}</td></tr>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: file: 'self'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(HTML_JS).digest('base64')}'; base-uri 'none'; form-action 'none'">
<title>renderlint report — ${stats.errors} error(s), ${stats.warnings} warning(s)</title>
<style>${HTML_CSS}</style>
</head>
<body>
<header>
<h1>renderlint report</h1>
<p id="sub">${esc(summaryBits.join(' · '))}</p>
</header>
<main>
<section id="summary" aria-labelledby="summary-h">
<h2 id="summary-h">Summary</h2>
<p class="verdict ${result.ok ? 'pass' : 'fail'}">${result.ok ? '✔ Passed' : '✖ Failed'}${result.ok ? '' : failReasons.length ? ' — ' + esc(failReasons.join(' · ')) : ''}</p>
${gate.map((g) => `<p class="gate">✖ Coverage gate failed: ${esc(g)}</p>`).join('\n')}
${budgetLines}
${b && b.known ? `<p class="note">${b.known} known finding(s) in ${esc(b.file)} not shown (run with --no-baseline to show them)${b.fixed ? `; ${b.fixed} of the baselined ones are fixed` : ''}.</p>` : ''}
<ul>
<li><b>${pages.length}</b> page(s) checked</li>
<li class="err"><b>${stats.errors}</b> error(s)</li>
<li><b>${stats.warnings}</b> warning(s)</li>
<li><b>${findings.length}</b> finding(s)</li>
</ul>
${findings.length ? '' : '<p>No UI defects found.</p>'}
${ruleRows ? `<div class="tablewrap"><table>
<caption>Findings per rule</caption>
<thead><tr><th scope="col">Rule</th><th scope="col">Errors</th><th scope="col">Warnings</th><th scope="col">What it catches</th></tr></thead>
<tbody>
${ruleRows}
</tbody>
</table></div>` : ''}
</section>
${hasFilters ? `<section id="filters" aria-labelledby="filters-h">
<h2 id="filters-h">Filter findings</h2>
<div class="row">
<div><label for="f-sev">Severity</label><select id="f-sev"><option value="">All severities</option></select></div>
<div><label for="f-rule">Rule</label><select id="f-rule"><option value="">All rules</option></select></div>
<div><label for="f-page">Page</label><select id="f-page" data-renderlint-ignore><option value="">All pages</option></select></div>
<button id="f-reset" type="button">Clear filters</button>
</div>
<p id="count" role="status">${findings.length} of ${findings.length} finding(s) shown</p>
</section>
<section id="findings" aria-labelledby="findings-h">
<h2 id="findings-h">Findings</h2>
<ul id="list">
${findings.map(itemHtml).join('\n')}
</ul>
</section>${shots.length ? `
<section id="screenshots" aria-labelledby="screenshots-h">
<h2 id="screenshots-h">Screenshots</h2>
${shots.map((s) => {
  const ms = s.markers.map((m) => '#' + m.n + (m.viewport ? ' at ' + m.viewport + 'px' : '')).join(', ');
  const cap = esc(s.label) + ' — marker' + (s.markers.length > 1 ? 's' : '') + ' ' + ms + (s.more ? `, +${s.more} more` : '');
  return `<figure id="shot-${s.id}"><img src="${esc(s.href)}"${s.size ? ` width="${s.size.w}" height="${s.size.h}"` : ''} alt="${cap}" loading="lazy"><figcaption>${cap}</figcaption></figure>`;
}).join('\n')}
</section>` : ''}` : ''}
</main>
${hasFilters ? `<script type="application/json" id="renderlint-data">${escJson(filterData)}</script>
<script>${HTML_JS}</script>` : ''}
</body>
</html>\n`;
}
