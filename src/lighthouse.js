// The optional Lighthouse pass (`--lighthouse` / `lighthouse: true` in the config): run Lighthouse's
// SEO, best-practices and accessibility audits on renderlint's own browser and merge what they find
// into the report, as findings of the `lighthouse` rule. `lighthouse` is an optional peer dependency:
// imported lazily, and one clear line when it isn't installed.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Audits renderlint already covers better (from the rendered geometry or pixels): reporting them again
// as `lighthouse` findings would only duplicate renderlint's own.
const COVERED = new Set([
  'color-contrast',      // contrast: measured on the real pixels behind each glyph (gradients, images, opacity)
  'tap-targets',         // tap-target
  'target-size',         // tap-target
  'image-alt',           // missing-alt
  'viewport',            // missing-viewport-meta / zoom-disabled
  'html-has-lang',       // html-lang
  'html-lang-valid',     // html-lang
  'font-size',           // font-size-min / input-zoom
  'errors-in-console',   // console-error
  'valid-source-maps',   // dev-only noise on a dev server
  'inspector-issues',    // generic catch-all (mixed content, deprecation notices); per-case noise
]);

// Lighthouse's mobile form factor is a phone; desktop covers tablets and monitors.
const DESKTOP_CONFIG = {
  extends: 'lighthouse:default',
  settings: { formFactor: 'desktop', screenEmulation: { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false } },
};

const CATEGORIES = ['seo', 'best-practices', 'accessibility'];
const MAX_NODE_FINDINGS = 25; // per audit

// Normalize the config value: false | true | { categories, onlyAudits, skipAudits } →
// null (off) or { categories, onlyAudits, skipAudits }. Throws on nonsense.
export function normalizeLighthouse(v) {
  if (v === undefined || v === null || v === false) return null;
  if (v === 'true') v = true;
  if (v === 'false') return null;
  if (v === true) return { categories: CATEGORIES, onlyAudits: undefined, skipAudits: undefined };
  if (typeof v === 'string') return { categories: v.split(',').map((s) => s.trim()).filter(Boolean), onlyAudits: undefined, skipAudits: undefined };
  if (typeof v === 'object' && !Array.isArray(v)) {
    const categories = v.categories === undefined ? CATEGORIES : v.categories;
    if (!Array.isArray(categories) || categories.some((c) => typeof c !== 'string')) throw new Error('renderlint: "lighthouse.categories" must be a list of categories, e.g. ["seo", "best-practices", "accessibility"]');
    for (const k of ['onlyAudits', 'skipAudits']) if (v[k] !== undefined && !(Array.isArray(v[k]) && v[k].every((a) => typeof a === 'string'))) throw new Error(`renderlint: "lighthouse.${k}" must be a list of audit ids`);
    return { categories, onlyAudits: v.onlyAudits, skipAudits: v.skipAudits };
  }
  throw new Error(`renderlint: "lighthouse" must be true, false or { categories, onlyAudits, skipAudits } (got ${JSON.stringify(v)})`);
}

// The Lighthouse audits ask for their artifacts over CDP, which a Playwright page can't serve, so the
// pass gets a Chromium of its own: the shared one when renderlint was given --cdp, else a plain one
// launched for the pass (no renderlint launch flags: it renders nothing renderlint measures).
export async function lighthouseBrowser(browser, { log }) {
  const remote = browser && browser.__renderlint;
  if (remote) {
    const m = remote.cdp.match(/:(\d+)(\/|$)/);
    if (!m) throw new Error(`renderlint: --lighthouse can't read the debugging port from ${remote.cdp}`);
    return { port: +m[1], close: async () => {} };
  }
  const { chromium } = await import('playwright');
  let exe;
  try { exe = chromium.executablePath(); } catch (e) { throw new Error(`renderlint: --lighthouse needs a Chromium it can launch: ${String(e && e.message || e).split('\n')[0]}`); }
  const dir = mkdtempSync(join(tmpdir(), 'rl-lighthouse-'));
  const proc = spawn(exe, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', '--no-first-run', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  const port = await new Promise((resolve, reject) => {
    proc.stderr.on('data', (d) => {
      err += d;
      const m = err.match(/DevTools listening on ws:\/\/\S+:(\d+)\//);
      if (m) resolve(+m[1]);
    });
    proc.once('exit', () => reject(new Error('renderlint: Chromium for --lighthouse exited: ' + err.slice(-300))));
  });
  return { port, close: async () => { proc.kill(); rmSync(dir, { recursive: true, force: true }); } };
}

// Runs Lighthouse on `urls` and returns renderlint findings (rule `lighthouse`, one per failing audit,
// or one per node the audit names, capped). Never throws for a single page: a failed page is logged and skipped.
export async function lighthousePass({ urls, config, log = () => {} }) {
  let mod;
  try { mod = await import('lighthouse'); } catch {
    log('--lighthouse needs the lighthouse package: npm i -D lighthouse');
    return { findings: [], missing: true };
  }
  const lighthouse = mod.default || mod;
  const opts = normalizeLighthouse(config.lighthouse);
  const browser = await lighthouseBrowser(config.browser, { log });
  try {
    const findings = [];
    // Form factor matching renderlint's first viewport: a phone width audits as mobile, anything wider as desktop.
    const firstWidth = (config.viewports && config.viewports[0] && config.viewports[0].width) || 375;
    const lhConfig = firstWidth > 600 ? DESKTOP_CONFIG : undefined;
    for (const url of urls) {
      const t0 = Date.now();
      let result;
      try {
        result = await lighthouse(url, {
          port: browser.port,
          output: 'json',
          logLevel: 'silent',
          onlyCategories: opts.categories,
          onlyAudits: opts.onlyAudits,
          skipAudits: opts.skipAudits,
          // signed-in pages: keep the cookies/storage the page already has (fresh profile: nothing to clear anyway;
          // with --cdp the profile is the user's own, so nothing is cleared)
          disableStorageReset: true,
        }, lhConfig);
      } catch (e) {
        log(`  lighthouse pass failed on ${url}: ${String(e && e.message || e).split('\n')[0]}`);
        continue;
      }
      const n0 = findings.length;
      if (result && result.lhr) for (const f of auditFindings(result.lhr, url)) { f.pageUrl = url; findings.push(f); }
      log(`  lighthouse pass on ${url}: ${findings.length - n0} finding(s) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    return { findings, missing: false };
  } finally {
    await browser.close();
  }
}

// Each failing audit → one finding, or one per node it names (selector from details.items[].node).
function auditFindings(lhr, url) {
  const out = [];
  for (const [id, a] of Object.entries(lhr.audits || {})) {
    if (COVERED.has(id)) continue;
    if (!a || a.score === null || a.score === undefined || a.score >= 0.9) continue; // passed, notApplicable, manual
    if (a.scoreDisplayMode === 'informative') continue;
    const message = `${a.title}. ${plain(a.description)}`.trim();
    const nodes = [];
    for (const item of (a.details && a.details.items) || []) {
      const sel = item && item.node && item.node.selector;
      if (sel && !nodes.includes(sel)) nodes.push(sel);
    }
    if (!nodes.length) out.push({ rule: 'lighthouse', severity: 'warn', message, html: (lhr.finalDisplayedUrl || url).replace(/^https?:\/\/[^/]+/, '') || url, details: { audit: id, score: a.score } });
    else for (const selector of nodes.slice(0, MAX_NODE_FINDINGS)) out.push({ rule: 'lighthouse', severity: 'warn', message, selector, details: { audit: id, score: a.score } });
  }
  return out;
}

// "…[Learn more](https://…)." → "… (learn more: https://…)." (and other inline markdown links → their text).
function plain(md) {
  return String(md || '')
    .replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, text, url) => (/^learn more/i.test(text) ? `(learn more: ${url})` : text))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
