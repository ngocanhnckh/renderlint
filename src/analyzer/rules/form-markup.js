// Form markup Chrome's autofill agent rejects, checked on the DOM itself so every browser
// agrees (the equivalent DevTools Issues fire only in a full Chrome, not in the headless
// shell renderlint launches): two fields sharing an id, and an empty autocomplete attribute.
// The conditions mirror what Chrome reports (GenericIssue FormDuplicateIdForInputError /
// FormAutocompleteAttributeEmptyError).
// Not covered here on purpose:
// - <label for> pointing at no element, whether it matches a field's name or nothing
//   (Chrome's FormLabelForNameError / FormLabelForMatchesNonExistingIdError), and
//   aria-labelledby pointing at no element: aria-reference already reports all of them.
// - inputs with neither id nor name (Chrome's FormEmptyIdAndNameAttributesForInputError):
//   it fires on ordinary wrapped-label, aria-labeled, hidden and honeypot fields — far too
//   noisy for a linter, and unlabeled-control covers the visible case that matters.

// Text-like types only (Chrome excludes the date/time pickers datetime-local, time and
// week from its form checks, and hidden, checkbox, radio, file and the button types).
const AUTOFILL_TYPES = /^(text|search|email|password|url|tel|number|date|month)$/;

// The fields Chrome's form checks consider: inputs that take typed input (hidden, checkbox,
// radio, file and the button types are out), plus <select> and <textarea>. Visible or not:
// Chrome reports hidden fields too (autofill still fills them).
function formFields() {
  const out = [];
  for (const el of document.querySelectorAll('input,select,textarea')) {
    if (RL.isDevTool(el)) continue;
    if (el.tagName === 'INPUT' && !AUTOFILL_TYPES.test((el.getAttribute('type') || 'text').toLowerCase())) continue;
    out.push(el);
  }
  return out;
}

function fieldName(el) {
  const tag = el.tagName.toLowerCase();
  const label = (el.getAttribute('aria-label') || '').trim() ||
    (el.labels && el.labels[0] ? (el.labels[0].textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60) : '');
  if (el.id) return `<${tag} id="${el.id}">`;
  if (label) return `the "${label}" <${tag}>`;
  return `a <${tag}>`;
}

RL.rule({
  id: 'form-markup',
  run(ctx) {
    const fields = formFields();

    // Two fields share an id. Chrome checks per form (all fields without a form count as
    // one shared group): the same form markup repeated per tab, per dialog, or per
    // breakpoint in a responsive layout is NOT a defect. One finding per shared id, on the
    // first field that has it (Chrome reports the id, not each field). A repeated id also
    // breaks every <label for> and getElementById that points at it.
    const groups = new Map(); // form element (null = the form-less group) -> id -> fields
    for (const el of fields) {
      if (!el.id) continue;
      const form = el.form || null;
      if (!groups.has(form)) groups.set(form, new Map());
      const byId = groups.get(form);
      if (!byId.has(el.id)) byId.set(el.id, []);
      byId.get(el.id).push(el);
    }
    for (const [form, byId] of groups) {
      for (const [id, els] of byId) {
        if (els.length < 2) continue;
        if (RL.isIgnored(els[0], 'form-markup')) continue;
        const where = form ? 'in the same form' : 'outside any form';
        ctx.report({
          rule: 'form-markup', el: els[0], related: els[1], severity: 'warn',
          message: `Two form fields share id="${id}" ${where}: their labels and autofill can point at only one of them. Give each field a unique id and point each <label for> at its own field.`,
          details: { id, count: els.length },
        });
      }
    }

    // An empty autocomplete attribute: the browser can't autofill the field.
    for (const el of fields) {
      if (!el.hasAttribute('autocomplete')) continue;
      if ((el.getAttribute('autocomplete') || '').trim() !== '') continue;
      if (RL.isIgnored(el, 'form-markup')) continue;
      ctx.report({
        rule: 'form-markup', el, severity: 'warn',
        message: `${fieldName(el)} has an empty autocomplete attribute, so the browser can't autofill it. Give autocomplete a real token ("organization", "email", "given-name"…), or remove the attribute.`,
        details: {},
      });
    }
  },
});
