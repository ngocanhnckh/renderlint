// browser-issue: problems Chrome itself proves and reports in DevTools > Issues (the CDP
// Audits domain; Lighthouse surfaces them as `inspector-issues`): quirks mode, deprecated
// APIs the page's own scripts use, heavy ads, mixed content, bounced trackers. A CDP session
// is opened per page, Audits.enable is sent before navigation, and Audits.issueAdded is
// collected during the load.
//
// Empirically (Chromium 1255–156, headless shell vs full Chrome, probe in
// test/browser-issues.test.js): QuirksMode, Deprecation, MixedContent issues fire in both;
// the form GenericIssues (duplicate input ids, a <label for> pointing at a name, an empty
// autocomplete) fire only in a full Chrome, so reporting them here would give different
// findings on different machines. Those checks run in-page instead
// (src/analyzer/rules/form-markup.js), where the DOM proves them in every browser. Chrome's
// FormEmptyIdAndNameAttributesForInputError is not mirrored anywhere: it fires on ordinary
// wrapped-label, aria-labeled, hidden and honeypot fields (see reviews/5-browser-issues.md),
// and unlabeled-control covers the visible case that matters. Every kind fires more than
// once (repeated extractions, reloads), so findings are deduped. A blocked mixed-content
// resource is already reported as broken-resource by the runner, so the MixedContentIssue
// for the same URL stays silent (skip below).

// Deprecations worth reporting, with what to do instead. Anything not listed here (and any
// deprecation without an own-origin source location) is skipped: third-party scripts are
// not the page's to fix, and a bare "Chrome is removing X" message gives the agent nothing
// to act on.
const DEPRECATIONS = {
  XMLHttpRequestSynchronousInNonWorkerOutsideBeforeUnload:
    'A synchronous XMLHttpRequest blocks the page until the server answers; Chrome is removing it. Replace it with fetch.',
  PrefixedRequestAnimationFrame:
    'webkitRequestAnimationFrame is a long-deprecated alias Chrome is removing. Use requestAnimationFrame.',
  PrefixedStorageInfo:
    'A webkit-prefixed storage API is a long-deprecated alias Chrome is removing. Use navigator.storage.',
  // UnloadHandler is not listed on purpose: over HTTP the headless shell reports it and a
  // full Chrome doesn't, so the finding would depend on the browser renderlint launched.
};

const MESSAGES = {
  QuirksMode: (n) => (n.limited
    ? 'The page renders in limited-quirks mode: the doctype is almost right, so browsers use a 1990s layout for parts of the page.'
    : 'The page renders in quirks mode: it has no valid <!doctype html>, so browsers use a 1990s layout (box model, table sizing, percentages).') +
    ' Start the page (or the layout that renders it) with <!doctype html>.',
  HeavyAd: () => 'Chrome flagged an ad on this page as a "heavy ad" (too much CPU or network) and unloaded it. Reduce the ad\'s CPU and network use (compress creatives, stop polling/animation), or Chrome will keep unloading it.',
  MixedContent: (n) => {
    if (n.resourceType === 'form') {
      return `A form on this HTTPS page submits to insecure HTTP (${n.url}). Give the form an HTTPS action.`;
    }
    // Blocked subresources never get here (the runner's broken-resource finding stands for
    // them); what remains is media Chrome let through by upgrading it.
    const upgraded = n.resolution === 'MixedContentAutomaticallyUpgraded';
    return `An HTTPS page loads ${n.resourceType || 'a resource'} over HTTP${upgraded ? ' (Chrome upgraded it to HTTPS)' : ''}: ${n.url}. Serve it over HTTPS, or from the same origin.`;
  },
  BounceTracking: () => 'Chrome detected bounce tracking on this page (a redirect that records state to track users across sites) and will delete its storage. Remove redirect-based tracking from the navigation flow.',
};

// One Audits collector per page. collectAudits(page, { origin }) before the navigation (it
// attaches the CDP session and enables Audits; null when the browser can't: a session that
// fails to attach, a browser without the Audits domain); findings() after the page settled:
// it resolves each violating node to the element the analyzer describes (selector, text,
// rect), dedupes, and returns renderlint findings. Failures are silent: the rule is
// best-effort and must never break a run.
export async function collectAudits(page, { origin } = {}) {
  let client;
  try { client = await page.context().newCDPSession(page); } catch { return null; }
  const issues = [];
  client.on('Audits.issueAdded', ({ issue }) => { if (issue) issues.push(issue); });
  try { await client.send('Audits.enable'); } catch { await client.detach().catch(() => {}); return null; }
  return {
    // skip({ url }): the runner already reported this resource (a broken-resource finding),
    // so browser-issue stays silent on it.
    async findings({ skip = () => false } = {}) {
      try {
        await client.send('Audits.disable').catch(() => {});
        const out = [];
        const seen = new Set();
        for (const issue of issues) {
          const parsed = parseIssue(issue, origin);
          if (!parsed || seen.has(parsed.key)) continue;
          seen.add(parsed.key);
          if (parsed.url && skip({ url: parsed.url })) continue; // already reported as a broken resource
          // The violating node resolved (the quirks-mode document node, mapped to <html>); a
          // node id that no longer resolves (the page navigated again since the issue fired)
          // would produce a finding that points at nothing, so it is dropped.
          const info = parsed.nodeId ? await describeNode(client, page, parsed.nodeId).catch(() => null) : null;
          if (parsed.nodeId && !info) continue;
          // No violating node (deprecations, heavy ads, mixed content, bounce tracking):
          // the finding is page-level, so it points at <body>, like the analyzer's own
          // page-level findings (missing-viewport-meta reports document.body). An undefined
          // selector shows up as '@ undefined' and breaks grouping/baseline keys.
          out.push({
            rule: 'browser-issue',
            severity: 'warn',
            message: parsed.msg(parsed.node),
            ...(info && info.selector ? { selector: info.selector, text: info.text, rect: info.rect, source: info.source } : { selector: 'body' }),
            details: { code: issue.code, ...parsed.details },
          });
        }
        return out;
      } finally {
        // The session must be released even when navigation or node resolution throws,
        // or it leaks a CDP attachment for the rest of the browser's life.
        await client.detach().catch(() => {});
      }
    },
  };
}

// The renderlint finding an Audits issue becomes, or null when renderlint stays silent on
// it. Cookie, CORS, CSP, attribution-reporting, shared-array-buffer, client-hint and
// navigator-user-agent issues are skipped on purpose: they are the server's or a third
// party's to fix, not the page markup's.
function parseIssue(issue, origin) {
  const d = issue.details || {};
  if (issue.code === 'QuirksModeIssue' && d.quirksModeIssueDetails) {
    const q = d.quirksModeIssueDetails;
    return {
      key: 'q:' + (q.isLimitedQuirksMode ? 'limited' : 'quirks'),
      nodeId: q.documentNodeId || null,
      node: { limited: !!q.isLimitedQuirksMode },
      msg: MESSAGES.QuirksMode,
      details: { limitedQuirks: !!q.isLimitedQuirksMode },
    };
  }
  if (issue.code === 'DeprecationIssue' && d.deprecationIssueDetails) {
    const dep = d.deprecationIssueDetails;
    const message = DEPRECATIONS[dep.type];
    if (!message) return null;
    // Only deprecations the page's own code triggers, pointed at the exact line (path, not
    // origin: the origin is the page's own, and a random dev port in the message is noise).
    // Compare origins parsed (http://127.0.0.1:3000 vs :3001), not by string prefix.
    const loc = dep.sourceCodeLocation;
    let own = false, path = loc && loc.url;
    try { own = !!(origin && loc && loc.url && new URL(loc.url).origin === origin); } catch { own = false; }
    if (!own) return null;
    path = loc.url.slice(origin.length);
    const at = path + (loc.lineNumber !== undefined ? ':' + (loc.lineNumber + 1) : '');
    return {
      key: 'd:' + dep.type + ':' + at,
      node: {},
      msg: () => message + (at ? ` At ${at}.` : ''),
      details: { type: dep.type, at },
    };
  }
  if (issue.code === 'HeavyAdIssue' && d.heavyAdIssueDetails) {
    const h = d.heavyAdIssueDetails;
    return { key: 'h:' + h.reason, node: {}, msg: MESSAGES.HeavyAd, details: { reason: h.reason } };
  }
  if (issue.code === 'MixedContentIssue' && d.mixedContentIssueDetails) {
    const m = d.mixedContentIssueDetails;
    const url = (m.insecureURL || m.mainResourceURL || '').slice(0, 200);
    return {
      key: 'm:' + url,
      node: { url, resourceType: m.resourceType, resolution: m.resolutionStatus },
      msg: MESSAGES.MixedContent,
      url, // the runner's broken-resource finding for the same blocked resource wins
      details: { url, ...(m.resolutionStatus ? { resolution: m.resolutionStatus } : {}) },
    };
  }
  if (issue.code === 'BounceTrackingIssue' && d.bounceTrackingIssueDetails) {
    const sites = d.bounceTrackingIssueDetails.trackingSites || [];
    return { key: 'b:' + sites.join(','), node: {}, msg: MESSAGES.BounceTracking, details: { sites } };
  }
  // GenericIssue: the form issues fire only in a full Chrome (handled in-page by the
  // form-markup rule); anything else under this code is not curated.
  return null;
}

// What the violating node is, as the analyzer would describe it. DOM.resolveNode takes a
// backendNodeId (what Audits reports; resolving a frontend nodeId fails). The quirks-mode
// node is the document itself: mapped to documentElement. Returns null when the node no
// longer exists (the page navigated again after the issue fired) or the analyzer is gone.
async function describeNode(client, page, backendNodeId) {
  const { object } = await client.send('DOM.resolveNode', { backendNodeId });
  if (!object || !object.objectId) return null;
  const { result } = await client.send('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: `function () {
      const el = this.nodeType === 9 ? this.documentElement : this;
      if (!el || el.nodeType !== 1 || !el.isConnected || !window.__renderlint) return null;
      return window.__renderlint.describe(el);
    }`,
    returnByValue: true,
  });
  return result && result.value;
}
