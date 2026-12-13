// browser-issue: problems Chrome itself proves and reports in DevTools > Issues (the CDP
// Audits domain; Lighthouse surfaces them as `inspector-issues`): form markup the autofill
// agent rejects (duplicate input ids, a <label for> pointing nowhere, an empty autocomplete
// attribute, an input with no id and no name), quirks mode, deprecated APIs, heavy ads,
// mixed content, bounced trackers. A CDP session is opened per page, Audits.enable is sent
// before navigation, and Audits.issueAdded is collected during the load.
//
// Empirically (Chromium 156): the form issues fire only in a full Chrome, not in the
// headless shell renderlint launches, and only while Audits is enabled before the page's
// DOMContentLoaded. Every kind fires more than once (repeated extractions, reloads), so
// findings are deduped on (error type, node).

// Which Audits issue codes renderlint reports, and what it says. Anything not listed here is
// skipped on purpose: cookie, CORS, CSP, attribution-reporting and shared-array-buffer issues
// are the server's or a third party's to fix, not the page markup's; client-hint and
// navigator-user-agent ones are noise for a linter an agent must obey.
// `overlaps`: a renderlint rule that reports the same markup; the finding is dropped when
// that rule already fired, so nothing is reported twice.
export const AUDIT_MESSAGES = {
  FormDuplicateIdForInputError: {
    message: (n) => `Two form fields share id="${n.id || ''}"${n.label ? ` (${n.label})` : ''}: their labels and autofill can point at only one of them. Give each field a unique id and point each <label for> at its own field.`,
  },
  FormLabelForMatchesNonExistingIdError: {
    message: (n) => `A <label for="${n.attrValue || ''}"> points at no element on the page, so its field gets no label. Point the label at the id of the field it names, or remove it.`,
    overlaps: 'aria-reference', // aria-reference reports the same <label for> pointing nowhere
  },
  FormAriaLabelledByToNonExistingIdError: {
    message: (n) => `${field(n)} has aria-labelledby="${n.attrValue || ''}", but no element has that id. Point it at the id of the element that names the field (React: build ids with useId() and pass the same value to both sides).`,
    overlaps: 'aria-reference',
  },
  FormLabelForNameError: {
    message: (n) => `A <label for="${n.attrValue || ''}"> matches the name of a field, not an id, so clicking the label doesn't reach the field. Point for at the field's id.`,
    overlaps: 'aria-reference', // aria-reference reports the same label (no element has that id)
  },
  FormAutocompleteAttributeEmptyError: {
    message: (n) => `${field(n)} has an empty autocomplete attribute, so the browser can't autofill it. Give autocomplete a real token ("organization", "email", "given-name"…), or remove the attribute.`,
  },
  FormEmptyIdAndNameAttributesForInputError: {
    message: (n) => `${field(n)} has neither an id nor a name, so autofill can't work on it. Give the field a name (and an id its label points at).`,
  },
  FormInputHasWrongButWellIntendedAutocompleteValueError: {
    message: (n) => `${field(n)} has autocomplete="${n.attrValue || ''}", which the browser can't make sense of. Use a token from the spec, e.g. autocomplete="email" / "street-address" / "postal-code" (a whole address is not a valid token).`,
  },
  QuirksMode: {
    message: (n) => (n.limited
      ? 'The page renders in limited-quirks mode: the doctype is almost right, so browsers use a 1990s layout for parts of the page.'
      : 'The page renders in quirks mode: it has no valid <!doctype html>, so browsers use a 1990s layout (box model, table sizing, percentages).') +
      ' Start the page (or the layout that renders it) with <!doctype html>.',
  },
  Deprecation: {
    message: (n) => (n.type === 'XMLHttpRequestSynchronousInNonWorkerOutsideBeforeUnload'
      ? 'A synchronous XMLHttpRequest blocks the page until the server answers; Chrome is removing it. Replace it with fetch.'
      : n.type === 'PrefixedRequestAnimationFrame'
        ? 'webkitRequestAnimationFrame is a long-deprecated alias Chrome is removing. Use requestAnimationFrame.'
        : `The page uses a deprecated browser feature (${n.type || 'unknown'}) Chrome is removing.`) + (n.at ? ` At ${n.at}.` : ''),
  },
  HeavyAd: {
    message: () => 'Chrome flagged an ad on this page as a "heavy ad" (too much CPU or network) and unloaded it. Reduce the ad\'s CPU and network use (compress creatives, stop polling/animation), or Chrome will keep unloading it.',
  },
  MixedContent: {
    message: (n) => `An HTTPS page loads ${n.resourceType || 'a resource'} over insecure HTTP (${n.url}). Load it over HTTPS, or from the same origin.`,
  },
  BounceTracking: {
    message: () => 'Chrome detected bounce tracking on this page (a redirect that records state to track users across sites) and will delete its storage. Remove redirect-based tracking from the navigation flow.',
  },
};

// "The <input id="company">", "The password <input>", or "A form field".
function field(n) {
  const tag = (n.tag || 'input').toLowerCase();
  if (n.id) return `The <${tag} id="${n.id}">`;
  if (n.label) return `The "${n.label}" <${tag}>`;
  if (n.type) return `The ${n.type} <${tag}>`;
  return 'A form field';
}

// One Audits collector per page. collectAudits() before the navigation (it attaches the CDP
// session and enables Audits; null when the browser can't: a session that fails to attach,
// a browser without the Audits domain); findings() after the page settled: it resolves each
// violating node to the element the analyzer describes (selector, text, rect), dedupes, and
// returns renderlint findings. Failures are silent: the rule is best-effort and must never
// break a run.
export async function collectAudits(page) {
  let client;
  try { client = await page.context().newCDPSession(page); } catch { return null; }
  const issues = [];
  client.on('Audits.issueAdded', ({ issue }) => { if (issue) issues.push(issue); });
  try { await client.send('Audits.enable'); } catch { await client.detach().catch(() => {}); return null; }
  return {
    async findings({ skip = () => false } = {}) {
      await client.send('Audits.disable').catch(() => {});
      const out = [];
      const seen = new Set();
      for (const issue of issues) {
        const parsed = parseIssue(issue);
        if (!parsed || seen.has(parsed.key) || (parsed.overlaps && skip(parsed.overlaps))) continue;
        const info = parsed.nodeId ? await describeNode(client, page, parsed.nodeId, parsed.node && parsed.node.attr).catch(() => null) : null;
        // duplicate id: one finding per shared id, not per field that shares it
        const dedupeKey = parsed.dedupe && info ? parsed.dedupe(info) : parsed.key;
        if (seen.has(dedupeKey)) continue;
        seen.add(parsed.key); seen.add(dedupeKey);
        const node = { ...(info || {}), ...(parsed.node || {}) };
        out.push({
          rule: 'browser-issue',
          severity: 'warn',
          message: parsed.msg(node),
          ...(info && info.selector ? { selector: info.selector, text: info.text, rect: info.rect, source: info.source } : {}),
          details: { code: issue.code, ...parsed.details },
        });
      }
      await client.detach().catch(() => {});
      return out;
    },
  };
}

// The renderlint finding an Audits issue becomes, or null when renderlint stays silent on it.
function parseIssue(issue) {
  const d = issue.details || {};
  if (issue.code === 'GenericIssue' && d.genericIssueDetails) {
    const g = d.genericIssueDetails;
    const def = AUDIT_MESSAGES[g.errorType];
    if (!def) return null;
    return {
      key: 'g:' + g.errorType + ':' + g.violatingNodeId,
      ...(g.errorType === 'FormDuplicateIdForInputError' ? { dedupe: (info) => 'g:dup:' + (info.id || g.violatingNodeId) } : {}),
      nodeId: g.violatingNodeId || null,
      node: { attr: g.violatingNodeAttribute || '' },
      msg: def.message,
      overlaps: def.overlaps,
      details: { errorType: g.errorType, ...(g.violatingNodeAttribute ? { attribute: g.violatingNodeAttribute } : {}) },
    };
  }
  if (issue.code === 'QuirksModeIssue' && d.quirksModeIssueDetails) {
    const q = d.quirksModeIssueDetails;
    return {
      key: 'q:' + (q.isLimitedQuirksMode ? 'limited' : 'quirks'),
      nodeId: q.documentNodeId || null,
      msg: () => AUDIT_MESSAGES.QuirksMode.message({ limited: !!q.isLimitedQuirksMode }),
      details: { limitedQuirks: !!q.isLimitedQuirksMode },
    };
  }
  if (issue.code === 'DeprecationIssue' && d.deprecationIssueDetails) {
    const dep = d.deprecationIssueDetails;
    const loc = dep.sourceCodeLocation;
    const at = loc && loc.url ? loc.url + (loc.lineNumber !== undefined ? ':' + (loc.lineNumber + 1) : '') : '';
    return {
      key: 'd:' + dep.type + ':' + at,
      msg: () => AUDIT_MESSAGES.Deprecation.message({ type: dep.type, at }),
      details: { type: dep.type, ...(at ? { at } : {}) },
    };
  }
  if (issue.code === 'HeavyAdIssue' && d.heavyAdIssueDetails) {
    const h = d.heavyAdIssueDetails;
    return { key: 'h:' + h.reason, msg: AUDIT_MESSAGES.HeavyAd.message, details: { reason: h.reason } };
  }
  if (issue.code === 'MixedContentIssue' && d.mixedContentIssueDetails) {
    const m = d.mixedContentIssueDetails;
    const url = (m.insecureURL || m.mainResourceURL || '').slice(0, 200);
    return {
      key: 'm:' + url,
      msg: () => AUDIT_MESSAGES.MixedContent.message({ url, resourceType: m.resourceType }),
      details: { url, ...(m.resolutionStatus ? { resolution: m.resolutionStatus } : {}) },
    };
  }
  if (issue.code === 'BounceTrackingIssue' && d.bounceTrackingIssueDetails) {
    const sites = d.bounceTrackingIssueDetails.trackingSites || [];
    return { key: 'b:' + sites.join(','), msg: AUDIT_MESSAGES.BounceTracking.message, details: { sites } };
  }
  return null;
}

// What the violating node is, as the analyzer would describe it. DOM.resolveNode takes a
// backendNodeId (what Audits reports; resolving a frontend nodeId fails). The quirks-mode
// node is the document itself: mapped to documentElement.
async function describeNode(client, page, backendNodeId, attrName) {
  const { object } = await client.send('DOM.resolveNode', { backendNodeId });
  if (!object || !object.objectId) return null;
  const { result } = await client.send('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: `function (attrName) {
      const el = this.nodeType === 9 ? this.documentElement : this;
      if (!el || el.nodeType !== 1 || !window.__renderlint) return null;
      const d = window.__renderlint.describe(el);
      return {
        ...d,
        tag: el.tagName,
        id: el.id || '',
        type: (el.getAttribute && el.getAttribute('type')) || '',
        attrValue: (attrName && el.getAttribute && el.getAttribute(attrName)) || '',
        label: (el.getAttribute && (el.getAttribute('aria-label') || (el.labels && el.labels[0] ? el.labels[0].textContent.trim().slice(0, 60) : ''))) || '',
      };
    }`,
    arguments: attrName ? [{ value: attrName }] : [],
    returnByValue: true,
  });
  return result && result.value;
}
