// Programmatic API.
//   import { check } from '@yitec/renderlint';
//   const result = await check({ url: 'http://localhost:5173' });
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, basename } from 'node:path';
import { loadConfig, normalize, DEFAULTS } from './config.js';
import { launchBrowser, reachApp } from './browser.js';
import { serveStatic, startAndWait, waitForUrl, probe } from './server.js';
import { runChecks, pruneScreens } from './runner.js';
import { lighthousePass } from './lighthouse.js';
import { trackProgress, readBaseline, baselinePath, applyBaseline, relPath } from './baseline.js';
import { mergeIssues, formatPretty, formatMarkdown, formatGithub, formatHtml } from './report.js';
import { applyAssertions } from './assertions.js';
import { scanSources } from './scan.js';
import { serverPlan } from './server-plan.js';
import { detectProject, detectWordPress, looksLikeWordPress, COMMON_PORTS } from './detect.js';
import { resolveStorybook, storyIndex, storybookConfig } from './storybook.js';
import { startCoverage, finishCoverage } from './routes/index.js';

export { RULES, RULE_IDS } from './rules-meta.js';
export { analyzerSource } from './analyzer/bundle.js';
export { formatPretty, formatMarkdown, formatGithub, formatHtml };

function htmlFilesIn(dir, max = 50) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 6 || out.length >= max) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.html?$/.test(e.name) && e.name !== '404.html') out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

async function reachable(url) {
  const r = await probe(url, { timeout: 1500 });
  return !!r && r.status < 500;
}

// Is the server on this port really *this project's* dev server (and not some
// other app, or another project's Vite)? Vite only serves /@fs/ paths inside its
// own workspace, so asking for our package.json through it is a reliable check.
async function looksLikeDevServer(url, fw, cwd) {
  if (!['vite', 'sveltekit', 'astro', 'remix', 'react-router', 'qwik', 'nuxt', 'solid-start'].includes(fw.id)) return false;
  try {
    const r = await fetch(url + '/@fs' + cwd.split('\\').join('/') + '/package.json', { signal: AbortSignal.timeout(2000) });
    return r.status === 200;
  } catch { return false; }
}

// The first of these URLs that serves a WordPress page (following one redirect, e.g. to the canonical host).
export async function findWordPress(urls) {
  for (const url of urls) {
    let res = await probe(url, { timeout: 1500 });
    let at = url;
    if (res && res.status >= 300 && res.status < 400 && res.headers.location) {
      at = new URL(res.headers.location, url).href.replace(/\/$/, '');
      res = await probe(at, { timeout: 2500 });
    }
    if (looksLikeWordPress(res)) return new URL(at).origin + new URL(at).pathname.replace(/\/$/, '');
  }
  return null;
}

export async function resolveTargets(targets, config, cwd, log, { env } = {}) {
  const cleanup = [];
  try {
    return await resolveTargetsInner(targets, config, cwd, log, cleanup, env);
  } catch (e) {
    for (const fn of cleanup.reverse()) await Promise.resolve(fn()).catch(() => {});
    throw e;
  }
}

async function resolveTargetsInner(targets, config, cwd, log, cleanup, env) {
  const pages = [];
  let base, started = false, staticFiles = false; // staticFiles: served by renderlint, no routes to discover
  const urls = targets.filter((t) => /^https?:\/\//.test(t));
  const paths = targets.filter((t) => !/^https?:\/\//.test(t));

  if (urls.length) {
    base = new URL(urls[0]).origin;
    pages.push(...urls);
  } else if (paths.length) {
    const p = resolve(cwd, paths[0]);
    if (!existsSync(p)) throw new Error(`renderlint: ${paths[0]} does not exist`);
    const isDir = statSync(p).isDirectory();
    const root = isDir ? p : dirname(p);
    const srv = await serveStatic(root, { spa: isDir && existsSync(join(root, 'index.html')), base: config.base });
    cleanup.push(srv.close); staticFiles = true;
    base = srv.url;
    if (isDir) {
      const files = htmlFilesIn(root, config.maxPages || 12);
      const idx = files.find((f) => f === join(root, 'index.html'));
      const ordered = idx ? [idx, ...files.filter((f) => f !== idx)] : files;
      if (!ordered.length) throw new Error(`renderlint: no .html files found in ${paths[0]}`);
      for (const f of ordered) pages.push(base + '/' + relative(root, f).split('\\').join('/'));
      for (const extra of paths.slice(1)) pages.push(base + '/' + relative(root, resolve(cwd, extra)));
    } else {
      for (const f of paths) pages.push(base + '/' + relative(root, resolve(cwd, f)).split('\\').join('/'));
    }
    log(`Serving ${relative(cwd, root) || '.'} at ${base}`);
  } else if (config.url) {
    base = config.url.replace(/\/$/, '');
    if (config.serve && !(await reachable(base))) {
      const s = await startAndWait(config.serve, { url: base, cwd, timeout: config.serverTimeout, log, env });
      cleanup.push(s.stop);
      started = true;
    } else if (!(await reachable(base))) {
      await waitForUrl(base, { timeout: 15000 });
    }
  } else if (config.serve) {
    const s = await startAndWait(config.serve, { cwd, timeout: config.serverTimeout, log, env });
    cleanup.push(s.stop);
    started = true;
    base = new URL(s.url).origin;
    log(`Server ready at ${base}`);
  } else if (config.dir) {
    const srv = await serveStatic(resolve(cwd, config.dir), { base: config.base });
    cleanup.push(srv.close); staticFiles = true;
    base = srv.url;
  } else {
    // Zero-config: running dev server → dev script → static build → index.html
    const proj = detectProject(cwd);
    if (proj.wordpress) {
      // PHP renders the pages: find the local site (a theme's `npm run dev` usually only builds assets).
      const wp = proj.wordpress;
      base = await findWordPress(wp.urls);
      if (!base && wp.devCommand) {
        log(`Starting the local WordPress site: ${wp.devCommand}`);
        const s = await startAndWait(wp.devCommand, { url: wp.urls[0], cwd, timeout: config.serverTimeout, log });
        cleanup.push(s.stop);
        base = wp.urls[0];
      }
      if (!base) {
        throw new Error(`renderlint: this looks like a WordPress ${wp.kind} (${wp.name}), but no local WordPress site answered at ${wp.urls.slice(0, 4).join(', ')}.\n` +
          'Start your local site (wp-env, LocalWP, DDEV, Docker…) and pass its URL: `npx renderlint https://mysite.local`, or set "url" in renderlint.config.json.');
      }
      log(`Checking the WordPress site at ${base}`);
    }
    const ports = proj.framework ? [proj.framework.port, ...COMMON_PORTS.filter((p) => p !== proj.framework.port)] : [];
    for (const port of proj.pkg && !base ? ports.slice(0, 1) : []) {
      if (await looksLikeDevServer(`http://localhost:${port}`, proj.framework, cwd)) { base = `http://localhost:${port}`; log(`Using the dev server already running at ${base}`); break; }
    }
    if (!base && proj.devCommand) {
      log(`Starting ${proj.framework ? proj.framework.name + ' ' : ''}dev server: ${proj.devCommand}`);
      const s = await startAndWait(proj.devCommand, { cwd, timeout: config.serverTimeout, log, env });
      cleanup.push(s.stop);
      started = true;
      base = new URL(s.url).origin + new URL(s.url).pathname.replace(/\/$/, '');
    }
    if (!base && proj.staticDirs.length) {
      const srv = await serveStatic(join(cwd, proj.staticDirs[0]), { base: config.base });
      cleanup.push(srv.close); staticFiles = true;
      base = srv.url;
      log(`Serving static build ${proj.staticDirs[0]}/ at ${base}`);
    }
    if (!base && proj.hasIndexHtml) {
      const srv = await serveStatic(cwd);
      cleanup.push(srv.close); staticFiles = true;
      base = srv.url;
      const files = htmlFilesIn(cwd, config.maxPages || 12).filter((f) => !/[\\/](dist|build|out)[\\/]/.test(f));
      for (const f of files) pages.push(base + '/' + relative(cwd, f).split('\\').join('/'));
      log(`Serving ${basename(cwd)}/ at ${base}`);
    }
    if (!base) {
      throw new Error('renderlint: nothing to check. Pass a URL (renderlint http://localhost:3000), an HTML file/dir (renderlint dist), ' +
        'or set "url"/"serve" in renderlint.config.json (run `npx renderlint init`).');
    }
  }
  if (!pages.length) for (const p of config.pages) pages.push(/^https?:/.test(p) ? p : base + (p.startsWith('/') ? p : '/' + p));
  return { base, pages: Array.from(new Set(pages)), cleanup, started, staticFiles };
}

export async function check(options = {}) {
  const cwd = options.cwd || process.cwd();
  const log = options.log || (() => {});
  const { config: fileConfig } = options.configFile === false ? { config: normalize({ ...DEFAULTS }, cwd) } : await loadConfig(cwd, options.configFile);
  const config = normalize({ ...fileConfig, ...stripUndefined(options.config || {}), rules: { ...fileConfig.rules, ...((options.config || {}).rules || {}) } }, cwd);
  // The "--cpu-throttle without --ux" warning can only be decided after the merge (ux may come from the config file).
  if (options.cpuThrottleCli && !config.ux) console.warn('renderlint: --cpu-throttle applies to the --ux performance checks; without --ux it does nothing.');
  const started = Date.now();
  const targets = options.targets || (options.url ? [options.url] : []);
  // SSR apps fetch on the server: a server renderlint starts gets the preload that serves "mock" there too.
  const plan = options.storybook ? null : serverPlan(config);
  let urls, cleanup, base, startedServer = false, staticFiles = false;
  if (options.storybook) {
    // Every story of a Storybook, each in its own iframe page (src/storybook.js).
    const sb = await resolveStorybook(options.storybook.target, cwd, log);
    cleanup = sb.close ? [sb.close] : [];
    try {
      const stories = await storyIndex(sb.base);
      const variants = ['', ...((options.storybook.globals || config.storybook && config.storybook.globals) || [])];
      log(`Storybook at ${sb.base}: ${stories.length} stor${stories.length === 1 ? 'y' : 'ies'}${variants.length > 1 ? ' × ' + variants.length + ' globals variants' : ''}`);
      const r = storybookConfig(config, stories, sb.base, { globals: variants, include: options.storybook.stories || (config.storybook && config.storybook.stories) });
      if (!r.urls.length) throw new Error('renderlint: no story matches ' + JSON.stringify(options.storybook.stories || config.storybook.stories));
      urls = r.urls;
      base = sb.base;
      Object.assign(config, r.config);
    } catch (e) { for (const fn of cleanup) await Promise.resolve(fn()).catch(() => {}); throw e; }
  } else ({ pages: urls, cleanup, base, started: startedServer, staticFiles } = await resolveTargets(targets, config, cwd, log, { env: plan ? plan.env : undefined }));
  if (plan) {
    plan.setSelf(base || urls[0]);
    if (startedServer) log('Server-side mocks: the server renderlint started answers its own requests from "mock" too.');
  }
  // Make sure dev servers we started die with us (Ctrl+C, hook timeout, SIGTERM).
  const onSignal = (sig) => { for (const fn of cleanup) { try { fn(); } catch { /* ignore */ } } process.exit(sig === 'SIGINT' ? 130 : 143); };
  const onExit = () => { for (const fn of cleanup) { try { fn(); } catch { /* ignore */ } } };
  process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal); process.once('exit', onExit);
  let browser;
  try {
    browser = options.browser || await launchBrowser({ log, cdp: config.cdp });
    await reachApp(browser, base || urls[0], { log });
    log(`Checking ${urls.length} page(s)${config.crawl ? ' (+ crawling links)' : ''} at ${config.viewports.map((v) => v.width).join('/')}px…`);
    // Route coverage: every route of the app (source, sitemap, build output), a few instances per dynamic route.
    const coverage = staticFiles || options.storybook ? null : await startCoverage({ cwd, base, config, log, pagesGiven: false });
    // Roles: every role checks the entry pages plus its own pages (relative to the base, like "pages").
    const root = (base || new URL(urls[0]).origin).replace(/\/$/, '');
    const abs = (p) => (/^https?:/.test(p) ? p : root + (p.startsWith('/') ? p : '/' + p));
    const runConfig0 = config.roles ? { ...config, roles: Object.fromEntries(Object.entries(config.roles).map(([n, r]) => [n, { ...r, pages: r.pages.map(abs) }])) } : config;
    const runConfig = staticFiles ? { ...runConfig0, staticBuild: true } : runConfig0; // a build renderlint serves itself: not a dev server
    const { issues: raw, pages, roleCoverage, roleSessions } = await runChecks(browser, { urls, config: runConfig, log, serverLog: plan && plan.reader, coverage });
    // The optional Lighthouse pass: SEO / best-practices / accessibility audits on the checked pages,
    // merged into the report as `lighthouse` findings (its own rule, a warning by default).
    // Skipped when the rule is off; the pages checked (entry pages + what the crawl found), minus any
    // that errored or that the app didn't show this role (a guard's redirect, an "Access denied" screen).
    // Each page is audited with the cookies of a role that actually saw it (a viewer's denied page would
    // otherwise report the denial screen's findings on the real URL). The pass talks to the real server:
    // renderlint's request mocks don't reach it — a page a mock answers differently there is caught by
    // the pass's redirect check and skipped.
    if (config.lighthouse && config.rules.lighthouse !== 'off') {
      const seen = new Map(); // url → { status, session } of a role the app showed the page to
      const skipped = new Set(); // pages a run visited but no role was shown (denied, a guard's redirect)
      for (const p of pages) {
        if (p.quick || p.status === undefined) continue; // quick check, or a UI state (its base page is in the list)
        const st = p.status;
        if (st.error || st.authRequired || st.denied || st.notShown) { if (st.authRequired || st.denied || st.notShown) skipped.add(p.url); continue; }
        if (!seen.has(p.url)) seen.set(p.url, { status: st, session: (roleSessions || {})[p.role || ''] || null });
      }
      for (const url of skipped) if (!seen.has(url)) log(`  lighthouse pass: skipped ${url} (no role was shown it)`);
      if (Object.keys(config.mock || {}).length || (config.mockFrom || []).length) {
        log('  lighthouse pass: `mock`/`mockFrom` are configured; the pass audits the unmocked page, so its findings reflect the real server\'s responses, not the mocks.');
      }
      const lhUrls = Array.from(seen, ([url, v]) => ({ url, ...v }));
      const { findings } = await lighthousePass({ urls: lhUrls, config: { ...runConfig, browser }, log, _import: options._lighthouseImport, _browser: options._lighthouseBrowser });
      const firstVp = config.viewports[0];
      for (const { pageUrl, ...issue } of findings) raw.push({ ...issue, page: pathLabel(pageUrl), viewport: firstVp.width, scheme: 'light' });
    }
    let scanned = [];
    const doScan = options.scan !== undefined ? options.scan : config.scan && !options.storybook && !targets.some((t) => /^https?:/.test(t));
    if (doScan) { const wp = detectWordPress(cwd); scanned = scanSources({ cwd, dirs: config.scanDirs, rules: config.rules, wordpress: !!wp && wp.kind !== 'site' }); }
    // A dialog that opened while checking and that the source scan found on the same line is one finding: keep the file:line one.
    const inSource = new Set(scanned.filter((i) => i.rule === 'native-dialog').map((i) => i.file.replace(/\\/g, '/') + ':' + i.line));
    const dialogLine = (i) => { const m = ((i.details && i.details.at) || '').match(/^(?:https?:\/\/[^/]+)?\/?([^?#]*?)(?:\?[^:]*)?:(\d+):\d+$/); return m ? m[1] + ':' + m[2] : null; };
    const kept = inSource.size ? raw.filter((i) => i.rule !== 'native-dialog' || !inSource.has(dialogLine(i))) : raw;
    let issues = mergeIssues([...kept, ...scanned], config);
    const schemes = Array.from(new Set(raw.map((i) => i.scheme).filter(Boolean)));
    const stats = {
      errors: issues.filter((i) => i.severity === 'error').reduce((n, i) => n + (i.count || 1), 0),
      warnings: issues.filter((i) => i.severity === 'warn').reduce((n, i) => n + (i.count || 1), 0),
      findings: issues.length,
      pages: pages.length, ms: Date.now() - started, scanned: scanned.length, sourceScan: !!doScan,
      schemes: schemes.length ? schemes : ['light'],
      suppressed: 0,
    };
    // Progress since the last run, then the baseline: known findings stay in the report but don't fail the run.
    const checkedPages = pages.map((p) => p.path);
    const progress = trackProgress(config.outputDir, issues, checkedPages, { sourceScan: !!doScan });
    if (progress && (progress.fixed || progress.new)) stats.progress = progress;
    const bl = options.writeBaseline ? null : readBaseline(baselinePath(config, cwd));
    if (bl) {
      const b = applyBaseline(issues, bl, checkedPages, { sourceScan: !!doScan });
      stats.baseline = { file: relPath(b.file, cwd), known: b.known, fixed: b.fixed };
    }
    // LHCI-style assertions: re-sever findings (bare-level assertions > rules > preset) and check count budgets
    // after the baseline, so only findings not in it count.
    let assertionResults = [];
    if (config.assert) {
      const a = applyAssertions(issues, config);
      issues = a.issues;
      assertionResults = a.results;
      stats.assertions = { preset: config.assert.preset, failed: assertionResults.filter((r) => !r.passed).length, total: assertionResults.length };
    }
    stats.errors = issues.filter((i) => i.severity === 'error' && !i.known).reduce((n, i) => n + (i.count || 1), 0);
    stats.warnings = issues.filter((i) => i.severity === 'warn' && !i.known).reduce((n, i) => n + (i.count || 1), 0);
    const cov = coverage ? finishCoverage(coverage, { pages, issues, config }) : null;
    if (cov) stats.coverage = { urls: cov.urls, routes: cov.routes, percent: cov.percent, counts: cov.counts };
    const result = { ok: config.failOn === 'never' ? true : config.failOn === 'warn' ? stats.errors + stats.warnings === 0 : stats.errors === 0, issues, pages, stats, config, coverage: cov };
    if (assertionResults.length) {
      result.assertions = assertionResults;
      // a failed error-level budget fails the run, even when failOn would let warnings pass; a failed
      // warn-level budget fails it too under failOn: "warn" (budgets only gate; findings are not re-severed)
      if (config.failOn !== 'never' && assertionResults.some((r) => !r.passed && (r.level === 'error' || (r.level === 'warn' && config.failOn === 'warn')))) result.ok = false;
    }
    // what each role was shown, page by page (and what the runtime route discovery skipped)
    if (roleCoverage && (roleCoverage.pages || roleCoverage.framework || roleCoverage.skipped.length || roleCoverage.overLimit)) result.roleCoverage = roleCoverage;
    if (cov && cov.gate.length) result.ok = false;
    mkdirSync(config.outputDir, { recursive: true });
    writeFileSync(join(config.outputDir, 'report.json'), JSON.stringify({ ok: result.ok, stats, pages, issues, ...(assertionResults.length ? { assertions: assertionResults } : {}), ...(cov ? { coverage: cov } : {}), ...(result.roleCoverage ? { roleCoverage: result.roleCoverage } : {}) }, null, 2));
    writeFileSync(join(config.outputDir, 'report.md'), formatMarkdown(result));
    writeFileSync(join(config.outputDir, 'report.html'), formatHtml(result, { cwd }));
    if (config.screenshots) pruneScreens(join(config.outputDir, 'screens'), { since: started - 2000, pages, all: !!config.crawl }); // 2s: file times rounded to the second
    return result;
  } finally {
    process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal); process.removeListener('exit', onExit);
    if (browser && !options.browser) await browser.close().catch(() => {});
    for (const fn of cleanup.reverse()) await Promise.resolve(fn()).catch(() => {});
  }
}

function stripUndefined(o) { return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)); }

// The page label a Lighthouse finding without a node belongs under ("/pricing", or the full URL when external).
function pathLabel(url) { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } }
