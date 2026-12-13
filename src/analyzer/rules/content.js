// renderlint-ignore-file (describes placeholder/emoji rules, so it mentions their trigger words)
// Content rules: emoji, leaked placeholders, broken / distorted images,
// dead links, invalid nesting, missing viewport meta.

RL.rule({
  id: 'emoji',
  run(ctx) {
    const seen = new Set();
    const hit = (el, chars, where) => {
      if (seen.has(el) || RL.isIgnored(el, 'emoji')) return;
      seen.add(el);
      const uniq = Array.from(new Set(chars)).slice(0, 6).join(' ');
      ctx.report({
        rule: 'emoji', el,
        message: 'Emoji used in the UI' + (where ? ' (' + where + ')' : '') + ': ' + uniq + '. Use an icon from an icon set (SVG) instead.',
        details: { emoji: Array.from(new Set(chars)) },
      });
    };
    for (const t of ctx.texts) {
      const m = t.text.match(RL.EMOJI_RE);
      if (m) hit(t.el, m);
    }
    for (const el of ctx.elements) {
      for (const pseudo of ['::before', '::after']) {
        const c = getComputedStyle(el, pseudo).content;
        if (!c || c === 'none' || c === 'normal' || c.length < 3) continue;
        const m = c.match(RL.EMOJI_RE);
        if (m && RL.isVisible(el)) hit(el, m, pseudo + ' content');
      }
      const tag = el.tagName;
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && RL.isVisible(el)) {
        const m = ((el.value || '') + ' ' + (el.placeholder || '')).match(RL.EMOJI_RE);
        if (m) hit(el, m, 'input text');
      }
    }
  },
});

// ---------------------------------------------------------------------------
const LEAK_PATTERNS = [
  [/\[object (Object|Promise|Array)\]/, 'error', 'a stringified JavaScript object'],
  [/^(undefined|null|NaN|Infinity|-Infinity)$/, 'error', 'a raw JavaScript value'],
  [/(^|[\s$€£¥(])(undefined|NaN)(?=$|[\s%).,!?:])/, 'error', 'a raw JavaScript value'],
  [/\bInvalid Date\b/, 'error', '"Invalid Date"'],
  [/\{\{\s*[\w.$[\]'"]+\s*\}\}|\$\{\s*[\w.$]+\s*\}/, 'error', 'an unrendered template expression'],
  [/\blorem ipsum\b|\bdolor sit amet\b/i, 'warn', 'placeholder "lorem ipsum" copy'],
  [/^(TODO|FIXME|TBD|XXX)\b|\b(TODO|FIXME):/, 'warn', 'a TODO/FIXME note'],
  [/\b(Your|Company|Product|Brand) (Name|Logo) Here\b|^(Image|Logo|Title|Heading|Placeholder)( \d+)?$/i, 'warn', 'placeholder copy'],
];

// WordPress sample content and Elementor's default widget texts, left on a published page.
// Only checked on WordPress/Elementor pages, and the generic ones only inside the widget they come from.
const WP_DEFAULTS = [
  [/^Just another WordPress site$/, null, 'the default WordPress tagline'],
  [/^Hello world!$|^Welcome to WordPress\. This is your first post\.|^This is an example page\.|^Sample Page$|^A WordPress Commenter$|^Hi, this is a comment\./, null, 'WordPress sample content'],
  [/^Add Your Heading Text Here$|^I am a description\. Click the edit button to change this text\.$|Click edit button to change this text/, null, 'Elementor\'s default widget text'],
  [/^This is the heading$/, '.elementor-widget-icon-box,.elementor-widget-image-box', 'Elementor\'s default widget text'],
  [/^Cool Number$/, '.elementor-widget-counter', 'Elementor\'s default widget text'],
  [/^(My Skill|Web Designer)$/, '.elementor-widget-progress', 'Elementor\'s default widget text'],
  [/^This is an Alert$/, '.elementor-widget-alert', 'Elementor\'s default widget text'],
  [/^List Item #\d+$/, '.elementor-widget-icon-list', 'Elementor\'s default widget text'],
  [/^(Tab|Accordion|Toggle) #\d+$/, '.elementor-widget-tabs,.elementor-widget-accordion,.elementor-widget-toggle,.elementor-widget-n-tabs,.elementor-widget-n-accordion', 'Elementor\'s default widget text'],
  [/^(John Doe|Designer)$/, '.elementor-widget-testimonial', 'Elementor\'s default widget text'],
  [/^Click here$/, '.elementor-widget-button', 'Elementor\'s default button text'],
];

RL.rule({
  id: 'placeholder-text',
  run(ctx) {
    const seen = new Set();
    const wp = RL.platform();
    for (const t of ctx.texts) {
      if (seen.has(t.el) || RL.isIgnored(t.el, 'placeholder-text')) continue;
      const tag = t.el.tagName;
      if (tag === 'CODE' || tag === 'PRE' || tag === 'KBD' || tag === 'SAMP' || t.el.closest('pre,code,kbd,samp,[contenteditable]')) continue;
      for (const [re, sev, what] of LEAK_PATTERNS) {
        if (re.test(t.text)) {
          seen.add(t.el);
          ctx.report({ rule: 'placeholder-text', el: t.el, severity: sev, message: 'Visible text contains ' + what + ': "' + RL.snippet(t.node, 50) + '".' });
          break;
        }
      }
      if (seen.has(t.el) || !(wp.wordpress || wp.elementor)) continue;
      const full = (t.el.textContent || '').replace(/\s+/g, ' ').trim();
      for (const [re, scope, what] of WP_DEFAULTS) {
        if (re.test(full) && (!scope || t.el.closest(scope))) {
          seen.add(t.el);
          ctx.report({ rule: 'placeholder-text', el: t.el, severity: 'warn', message: 'Visible text is ' + what + ', never replaced: "' + RL.snippet(t.el, 50) + '".', details: { wordpress: true } });
          break;
        }
      }
    }
  },
});

// ---------------------------------------------------------------------------
RL.rule({
  id: 'broken-image',
  run(ctx) {
    for (const el of ctx.elements) {
      if (el.tagName !== 'IMG' || !RL.isVisible(el) || RL.isIgnored(el, 'broken-image')) continue;
      const src = el.currentSrc || el.getAttribute('src') || '';
      if (!src && !el.getAttribute('srcset')) {
        ctx.report({ rule: 'broken-image', el, message: '<img> has no src.' });
      } else if (el.complete && el.naturalWidth === 0) {
        ctx.report({ rule: 'broken-image', el, message: 'Image failed to load: ' + src.slice(0, 120), details: { src } });
      }
    }
  },
});

function isSvgImage(el) {
  const src = el.currentSrc || el.src || el.getAttribute('src') || '';
  return /\.svg(\?|#|$)|^data:image\/svg/i.test(src);
}

function imageContentSize(el) {
  const s = RL.cs(el), r = el.getBoundingClientRect();
  const x = (parseFloat(s.paddingLeft) || 0) + (parseFloat(s.paddingRight) || 0) + (parseFloat(s.borderLeftWidth) || 0) + (parseFloat(s.borderRightWidth) || 0);
  const y = (parseFloat(s.paddingTop) || 0) + (parseFloat(s.paddingBottom) || 0) + (parseFloat(s.borderTopWidth) || 0) + (parseFloat(s.borderBottomWidth) || 0);
  return { w: Math.max(0, r.width - x), h: Math.max(0, r.height - y) };
}

// ---------------------------------------------------------------------------
// Specified (cascaded) style of an element, read from the CSSOM: computed styles
// always resolve height/width to px, so they cannot tell an explicit `height:150px`
// apart from `height:auto`. Rules participate in specificity order (a later
// generic `img{max-width:100%;height:auto}` reset must NOT override a more specific
// `.thumb{height:200px}`), with inline style above every selector and !important
// above everything; within one tier the later declaration wins, which is right for
// the common case of equal-specificity rules.
//
// A rule whose selector we cannot evaluate positively (any pseudo-class, an
// unsupported selector) is not skipped: its declarations count as *maybe* applying,
// which downgrades later conflicting claims from proven to unproven. Unreadable
// (cross-origin) sheets do the same for every property (the Lighthouse stance:
// sizing we cannot see may well be there). That biases every gap in our knowledge
// toward silence rather than toward a finding.
const CSS_WILDCARD = '__any__';
function specifiedStyle(el) {
  const out = {};
  const props = ['width', 'height', 'aspect-ratio', 'position', 'inset', 'top', 'right', 'bottom', 'left', 'display', 'flex-grow', 'flex-basis', 'align-self'];
  const mqFails = (t) => {
    t = String(t || '').trim();
    if (!t) return false;
    if (!/^(all|screen)(\s|$)/i.test(t) && !/^\(/.test(t)) return true; // print, speech...
    try { return !matchMedia(t).matches; } catch (e) { return false; }
  };
  const condFails = (r) => {
    if (r.media) return mqFails(r.media.mediaText);
    if (r.conditionText) {
      if (!CSS.supports || !CSS.supports(r.conditionText)) return true;
      const m = r.conditionText.match(/\((min|max)-width\s*:\s*([\d.]+)(px|r?em)\)/);
      if (m) { const px = +m[2] * (m[3] === 'px' ? 1 : 16); if (m[1] === 'min' ? px > innerWidth : px < innerWidth) return true; }
    }
    return false;
  };
  // Specificity [a, b] = [classes/attributes/pseudo-classes, elements], good enough
  // for author CSS (no IDs in stylesheets used for layout, no :where() counts).
  const specOf = (compound) => {
    let a = 0, b = 0;
    const re = /:(not|is|has|where|matches|nth-child|nth-last-child|nth-of-type|nth-last-of-type)\(([^()]|\([^()]*\))*\)|::?[a-z-]+|\[[^\]]*\]|\.[_a-zA-Z][\w-]*|([a-zA-Z][\w-]*)/g;
    let m;
    while ((m = re.exec(compound))) {
      if (m[1]) { // functional pseudo
        if (m[1] === 'where') continue;
        if (/^nth/.test(m[1])) { a++; continue; } // nth-* counts once, its argument does not
        const inner = specOf(m[0].slice(m[0].indexOf('(') + 1, -1));
        a += inner[0]; b += inner[1]; // best argument; for the common one-compound case that is the argument itself
      } else if (m[0][0] === ':') {
        if (m[0][1] === ':') continue; // pseudo-elements add nothing here
        a++;
      } else if (m[0][0] === '[' || m[0][0] === '.') a++;
      else if (m[2]) b++;
    }
    return [a, b];
  };
  const cmpSpec = (s1, s2) => s1[0] - s2[0] || s1[1] - s2[1];
  const setProp = (p, val, spec, imp) => {
    const cur = out[p];
    if (cur) {
      if (cur.imp && !imp) return;
      if (cur.imp === imp && cmpSpec(spec, cur.spec) < 0) return;
    }
    out[p] = { v: val.trim().toLowerCase(), spec, imp };
  };
  const maybeProp = (p, v, spec, imp) => {
    // A rule that may apply: it shadows any weaker claim (the generic reset cannot
    // prove its height:auto when a stronger selector may fix the height), and an
    // unproven value is not trusted as fixed on its own.
    const cur = out[p];
    if (cur && !cur.maybe && cmpSpec(spec, cur.spec) <= 0) return; // a same/higher-specificity proven claim stands
    if (cur && cur.maybe && cmpSpec(spec, cur.spec) < 0) return; // keep the stronger unproven candidate
    out[p] = { v: v || (cur && cur.v) || '', spec, imp, maybe: true };
  };
  const visit = (rules, dead, depth) => {
    if (!rules || depth > 8) return;
    for (const r of rules) {
      if (r.cssRules && !r.selectorText) { visit(r.cssRules, dead || condFails(r), depth + 1); continue; } // media/supports/layer blocks, CSS nesting (& resolves to selectorText)
      if (dead || !r.selectorText || !r.style) continue;
      for (const sel of r.selectorText.split(',')) {
        let maybe = false, matched = false, spec = [0, 0];
        try {
          matched = el.matches(sel);
          spec = specOf(sel.replace(/^:where\((.*)\)$/i, '$1'));
        } catch (e) { maybe = true; } // selector the engine here can't parse
        if (!matched && !maybe && sel.includes(':')) maybe = true; // pseudo-class state we cannot see: it may apply now or at another moment
        if (!matched && !maybe) continue;
        for (const p of props) {
          const v = r.style.getPropertyValue(p);
          if (!v || /var\(/.test(v)) continue;
          const imp = r.style.getPropertyPriority(p) === 'important';
          if (maybe) maybeProp(p, v, spec, imp);
          else setProp(p, v, spec, imp);
        }
        break; // one matching/maybe selector per rule is enough
      }
    }
  };
  let unreadable = false;
  for (const sheet of document.styleSheets) {
    if (sheet.ownerNode && sheet.ownerNode.id === '__renderlint_pe') continue;
    if (sheet.media && mqFails(sheet.media.mediaText)) continue;
    let rules;
    try { rules = sheet.cssRules; } catch (e) { unreadable = true; continue; } // cross-origin sheet: may size anything
    visit(rules, false, 0);
  }
  for (const p of props) {
    const v = el.style.getPropertyValue(p);
    if (v && !/var\(/.test(v)) setProp(p, v, [1000, 1000], el.style.getPropertyPriority(p) === 'important');
  }
  if (unreadable) for (const p of props) maybeProp(p);
  for (const p of props) {
    const c = out[p];
    if (!c) continue;
    if (c.maybe) out[CSS_WILDCARD] = true;
    out[p] = c.v;
  }
  return out;
}
RL.specifiedStyle = specifiedStyle;

// Is the element's height reserved before its resource loads, when CSS failed to
// prove it? For a loaded raster image the geometry answers it: if the rendered
// height follows the intrinsic ratio from the rendered width, the height comes
// from the resource (not reserved); if it differs, something already fixes it.
// Returns true (reserved), false (tracks the resource), or null (can't tell).
function heightReservedByGeometry(el, size) {
  const natW = el.naturalWidth, natH = el.naturalHeight;
  if (!natW || !natH) return null;
  const s = RL.cs(el);
  if (s.objectFit && s.objectFit !== 'fill') return true; // the box is sized, the resource letterboxes inside it
  if (size.w < 16 || size.h < 16) return null;
  const predH = size.w * natH / natW;
  if (Math.abs(size.h - predH) > Math.max(2, 0.02 * predH)) return true;
  return false;
}

// The element's height is fixed by CSS, not by the loaded resource: an explicit
// height, an absolutely/fixed positioned box with both vertical insets, a flex
// item stretched across a fixed-height row, or a row track of a fixed-height grid.
// spec.unknown means the CSSOM could not prove the cascade (pseudo-class selectors,
// unreadable sheets): every value it holds is a lower bound, so only a proven
// auto/none counts against, anything unproven counts for silence.
function hasFixedHeightLayout(el, spec) {
  const unknown = !!spec[CSS_WILDCARD];
  const pos = spec.position || (unknown ? '' : RL.cs(el).position); // position from computed style: exact, and a positioned box shifts nothing
  if (pos === 'absolute' || pos === 'fixed') return true; // out of flow: loading it pushes nothing
  const h = spec.height;
  const generic = /^(auto|none|inherit|initial|unset|revert)$/.test(h);
  const p = RL.parentOf(el);
  const parentFixed = p && (() => {
    const ph = specifiedStyle(p).height;
    return ph && !/^(auto|none|inherit|initial|unset|revert)$/.test(ph);
  })();
  // The ubiquitous `img{max-width:100%;height:auto}` reset: with nothing stronger,
  // treat it as no height at all so an HTML height attribute can still reserve the box.
  const hAutoReset = !unknown && (!h || (h === 'auto' && !el.style.getPropertyValue('height')));
  const effH = hAutoReset ? '' : h;
  const maybeFixed = effH && !generic;
  if (maybeFixed && unknown) return true; // unproven (pseudo-class selector or unreadable sheet): bias to silence
  if (effH && !generic && !/%$/.test(effH)) return true; // a proven fixed length
  if (effH && /%$/.test(effH) && p) {
    if (parentFixed) return true; // resolves against a definite parent height
    if (el.getBoundingClientRect().height >= p.getBoundingClientRect().height * 0.98) return true; // already the full parent: nothing to grow into
  }
  if (unknown && (maybeFixed || pos === 'relative' || spec.inset || spec.top || spec.bottom || spec['aspect-ratio'])) return true;
  const inset = spec.inset || '';
  const top = spec.top, bottom = spec.bottom;
  const isAutoInset = (v) => !v || v === 'auto';
  const bothInset = (inset && !/\bauto\b/.test(inset)) || (!isAutoInset(top) && !isAutoInset(bottom));
  if (p && bothInset && pos === 'relative') return true; // CSS2.1: both insets honoured, height constrained
  if (p && !generic) {
    const pd = RL.cs(p).display;
    if (/^(flex|inline-flex)$/.test(pd) && RL.cs(p).flexDirection.startsWith('row') && /stretch/.test(spec['align-self'] || RL.cs(p).alignItems)) {
      if (parentFixed) return true; // stretched across a fixed-height row: the row reserves the height
    }
    if (/^(grid|inline-grid)$/.test(pd) && RL.cs(p).gridTemplateRows !== 'none') {
      if (parentFixed) return true; // row track of a fixed-height grid
    }
  }
  return false;
}

RL.rule({
  id: 'unsized-image',
  run(ctx) {
    for (const el of ctx.elements) {
      const tag = el.tagName;
      if (!((tag === 'IMG') || (tag === 'VIDEO' && el.getAttribute('poster')) || tag === 'IFRAME')) continue;
      if (!RL.isVisible(el) || RL.isIgnored(el, 'unsized-image')) continue;
      const size = imageContentSize(el);
      if (Math.max(size.w, size.h) < 48) continue;
      if (tag === 'IMG' && el.complete && !el.naturalWidth) continue; // broken: reported by broken-image, and it reserves its fallback box
      const spec = specifiedStyle(el);
      const attrDim = (node, name) => {
        const v = node.getAttribute(name);
        return v !== null && v.trim() !== '' && !/%$/.test(v.trim()); // width="100%" reserves nothing on its own
      };
      let ar = spec['aspect-ratio'];
      if (!ar && !spec[CSS_WILDCARD]) {
        const car = RL.cs(el).aspectRatio;
        if (car && car !== 'auto') ar = car; // aspect-ratio from computed style: covers unreadable sheets
      }
      if (ar && ar !== 'auto') continue;
      // A numeric HTML height attribute reserves height on its own (it maps to the
      // aspect-ratio property): width then comes from CSS or the intrinsic size.
      if (attrDim(el, 'height') && (!spec.height || /^auto$/.test(spec.height))) continue;
      if (attrDim(el, 'width') && attrDim(el, 'height')) continue;
      // <picture><source width height> sizes the img like the attributes do.
      if (tag === 'IMG' && el.parentElement && el.parentElement.tagName === 'PICTURE' &&
        Array.from(el.parentElement.querySelectorAll('source')).some((s) => attrDim(s, 'width') && attrDim(s, 'height'))) continue;
      if (hasFixedHeightLayout(el, spec)) continue;
      if (heightReservedByGeometry(el, size) === false) {
        ctx.report({
          rule: 'unsized-image', el,
          message: '<' + tag.toLowerCase() + '> has no width/height, aspect-ratio, or fixed height, so loading it can shift the layout.',
        });
      }
    }
  },
});

// ---------------------------------------------------------------------------
// An LQIP / blur-up placeholder: a blurred image, an inline data: thumbnail that
// lazy-loading scripts swap out (data-src/data-srcset), or a placeholder covered
// by a sibling image of the same box (Gatsby's blurred preview under the real one).
function isLqipPlaceholder(el) {
  if (/blur\s*\(/.test(RL.cs(el).filter || '')) return true;
  const src = el.getAttribute('src') || '';
  if (/^data:image\//.test(src) && (el.getAttribute('data-src') || el.getAttribute('data-srcset'))) return true;
  if (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('alt') === '') {
    const r = RL.rectOf(el);
    const p = RL.parentOf(el);
    const sib = p && Array.from(p.querySelectorAll('img')).find((c) => c !== el && RL.isVisible(c) && (() => {
      const i = RL.intersect(RL.rectOf(c), r);
      return i && i.w * i.h > 0.8 * r.w * r.h;
    })());
    if (sib) return true;
  }
  return false;
}

RL.rule({
  id: 'image-resolution',
  run(ctx) {
    // The density this run was rendered at (1x unless the browser was configured
    // otherwise): the requirement below assumes that density.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const el of ctx.elements) {
      if (el.tagName !== 'IMG' || !RL.isVisible(el) || !el.naturalWidth || !el.naturalHeight) continue;
      if (RL.isIgnored(el, 'image-resolution') || isSvgImage(el)) continue;
      const s = RL.cs(el);
      if (/pixelated|crisp-edges/.test(s.imageRendering)) continue;
      // object-fit contain/none/scale-down letterbox the image inside its box instead
      // of stretching it: the box can be bigger than the source without upscaling it.
      if (s.objectFit && s.objectFit !== 'fill') continue;
      if (isLqipPlaceholder(el)) continue;
      // A responsive source set may select a larger asset at another viewport/DPR.
      // Do not guess which candidate the author intended from its URL. The same goes
      // for <picture><source srcset>: a source whose media condition does not match
      // here may match at another viewport.
      if (el.getAttribute('srcset')) continue;
      const pic = el.parentElement && el.parentElement.tagName === 'PICTURE' ? el.parentElement : null;
      if (pic && Array.from(pic.querySelectorAll('source')).some((s) => s.getAttribute('srcset'))) continue;
      const size = imageContentSize(el);
      if (Math.max(size.w, size.h) < 64) continue;
      const requiredW = size.w * dpr, requiredH = size.h * dpr;
      if (el.naturalWidth >= requiredW * 0.75 && el.naturalHeight >= requiredH * 0.75) continue;
      const shownW = Math.round(size.w), shownH = Math.round(size.h);
      const density = dpr === 1 ? 'the 1x density of this run' : dpr + 'x density';
      ctx.report({
        rule: 'image-resolution', el,
        message: 'Image is ' + el.naturalWidth + '×' + el.naturalHeight + 'px but shown at ' + shownW + '×' + shownH + 'px; serve at least ' + Math.ceil(requiredW) + '×' + Math.ceil(requiredH) + ' for ' + density + ' (srcset).',
        details: { natural: [el.naturalWidth, el.naturalHeight], rendered: [shownW, shownH], required: [Math.ceil(requiredW), Math.ceil(requiredH)], dpr },
      });
    }
  },
});

RL.rule({
  id: 'image-distortion',
  run(ctx) {
    for (const el of ctx.elements) {
      if (el.tagName !== 'IMG' || !RL.isVisible(el) || !el.naturalWidth || !el.naturalHeight) continue;
      if (RL.isIgnored(el, 'image-distortion')) continue;
      if (isSvgImage(el)) continue;
      const s = RL.cs(el);
      if (s.objectFit && s.objectFit !== 'fill') continue;
      const pl = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) + parseFloat(s.borderLeftWidth) + parseFloat(s.borderRightWidth);
      const pt = parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) + parseFloat(s.borderTopWidth) + parseFloat(s.borderBottomWidth);
      const r = el.getBoundingClientRect();
      const w = r.width - pl, h = r.height - pt;
      if (w < 16 || h < 16) continue;
      const natural = el.naturalWidth / el.naturalHeight;
      const rendered = w / h;
      const diff = Math.abs(rendered - natural) / natural;
      if (diff > 0.06) {
        ctx.report({
          rule: 'image-distortion', el,
          message: 'Image is ' + (rendered > natural ? 'stretched horizontally' : 'squashed horizontally') + ' (' + Math.round(diff * 100) + '% off its natural aspect ratio ' + el.naturalWidth + '×' + el.naturalHeight + ', rendered ' + Math.round(w) + '×' + Math.round(h) + ').',
          details: { natural: [el.naturalWidth, el.naturalHeight], rendered: [Math.round(w), Math.round(h)] },
        });
      }
    }
  },
});

RL.rule({
  id: 'missing-alt',
  run(ctx) {
    for (const el of ctx.elements) {
      if (el.tagName !== 'IMG' || el.hasAttribute('alt') || el.getAttribute('role') === 'presentation' || el.getAttribute('aria-hidden') === 'true') continue;
      if (!RL.isVisible(el) || RL.isIgnored(el, 'missing-alt')) continue;
      if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) continue;
      ctx.report({ rule: 'missing-alt', el, message: '<img> has no alt attribute (use alt="" for decorative images).' });
    }
  },
});

// ---------------------------------------------------------------------------
function hasClickHandler(el) {
  for (let n = el, d = 0; n && d < 3; n = n.parentElement, d++) {
    if (n.onclick || n.hasAttribute('onclick') || n.hasAttribute('@click') || n.hasAttribute('v-on:click') || n.hasAttribute('x-on:click') || n.hasAttribute('hx-get') || n.hasAttribute('hx-post') || n.hasAttribute('data-action')) return true;
    for (const k of Object.keys(n)) {
      if (k.startsWith('__reactProps$') && n[k] && (n[k].onClick || n[k].onMouseDown || n[k].onPointerDown)) return true;
      if (k === '_vei' && n[k] && Object.keys(n[k]).some((e) => /click|mousedown|pointerdown/i.test(e))) return true;
      if (/^__(click|mousedown|pointerdown)$/.test(k)) return true; // svelte 5 delegated events
      if (k.startsWith('jQuery') || k === '__zone_symbol__clickfalse') return true;
    }
  }
  return false;
}
RL.hasClickHandler = hasClickHandler;

// Bootstrap 4/5 and similar toggles: one delegated handler on document serves every
// [data-toggle] link, so no listener on the link proves it is live. A toggle whose target
// exists on the page (data-target, data-bs-target, aria-controls, or the dropdown menu next to it) is.
function togglesTarget(el) {
  const toggle = el.getAttribute('data-bs-toggle') || el.getAttribute('data-toggle');
  if (!toggle) return false;
  for (const attr of ['data-bs-target', 'data-target']) {
    const sel = el.getAttribute(attr);
    if (!sel) continue;
    try { if (document.querySelector(sel)) return true; } catch (e) { /* not a selector */ }
  }
  const ids = (el.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean);
  if (ids.some((id) => document.getElementById(id))) return true;
  if (/^dropdown$/i.test(toggle) && el.parentElement && el.parentElement.querySelector(':scope > .dropdown-menu')) return true;
  return false;
}

RL.rule({
  id: 'dead-link',
  run(ctx) {
    for (const el of ctx.elements) {
      if (el.tagName !== 'A' || !RL.isVisible(el) || RL.isIgnored(el, 'dead-link')) continue;
      const href = el.getAttribute('href');
      const dead = href === null ? !el.hasAttribute('name') && !el.id && RL.cs(el).cursor === 'pointer'
        : href.trim() === '' || href.trim() === '#' || /^javascript:\s*(void\(0\)|;)?\s*;?$/i.test(href.trim());
      if (!dead || hasClickHandler(el) || togglesTarget(el) || el.getAttribute('role') === 'button' && hasClickHandler(el)) continue;
      ctx.report({
        rule: 'dead-link', el, needsListenerCheck: true,
        message: 'Link goes nowhere (href=' + JSON.stringify(href) + ') and has no click handler.',
      });
    }
  },
});

RL.rule({
  id: 'nested-interactive',
  run(ctx) {
    for (const el of ctx.elements) {
      const tag = el.tagName;
      if (!(tag === 'A' && el.hasAttribute('href')) && tag !== 'BUTTON') continue;
      if (RL.isIgnored(el, 'nested-interactive')) continue;
      const parent = el.parentElement && el.parentElement.closest('a[href],button');
      if (parent) {
        ctx.report({ rule: 'nested-interactive', el, related: parent, message: '<' + tag.toLowerCase() + '> is nested inside <' + parent.tagName.toLowerCase() + '>; interactive elements cannot contain each other (invalid HTML, causes hydration errors and broken clicks).' });
      }
    }
  },
});

RL.rule({
  id: 'missing-viewport-meta',
  run(ctx) {
    if (document.querySelector('meta[name="viewport" i]')) return;
    if (RL.isIgnored(document.body, 'missing-viewport-meta')) return;
    ctx.report({ rule: 'missing-viewport-meta', el: document.body, message: 'No <meta name="viewport"> tag: phones will render the page at desktop width and zoom out.' });
  },
});

RL.rule({
  id: 'oversized-icon',
  run(ctx) {
    for (const el of ctx.elements) {
      if (el.tagName.toLowerCase() !== 'svg' || (el.parentElement && el.parentElement.closest('svg'))) continue;
      const vb = el.viewBox && el.viewBox.baseVal;
      if (!vb || !vb.width || !vb.height || Math.max(vb.width, vb.height) > 48) continue; // only icon-sized artwork
      if (!RL.isVisible(el) || RL.isIgnored(el, 'oversized-icon')) continue;
      if (el.hasAttribute('width') || el.hasAttribute('height')) continue;
      const r = el.getBoundingClientRect();
      // An unsized icon stretches to its container (or its flex share); a deliberately large icon (e.g. size-28) has a CSS size.
      let unsized;
      const map = el.computedStyleMap && el.computedStyleMap();
      if (map) unsized = String(map.get('width')) === 'auto' && String(map.get('height')) === 'auto';
      else {
        const p = el.parentElement;
        const pw = p ? RL.paddingBox(p).w - (parseFloat(RL.cs(p).paddingLeft) || 0) - (parseFloat(RL.cs(p).paddingRight) || 0) : 0;
        unsized = pw > 0 && r.width >= pw * 0.9;
      }
      if (unsized && r.width >= 4 * vb.width && r.width > 96 && r.height > 64) {
        ctx.report({ rule: 'oversized-icon', el, message: 'A ' + vb.width + '×' + vb.height + ' icon is rendered at ' + Math.round(r.width) + '×' + Math.round(r.height) + 'px — it has no size, so it stretches to fill its container.', details: { viewBox: [vb.width, vb.height], rendered: [Math.round(r.width), Math.round(r.height)] } });
      }
    }
  },
});

RL.rule({
  id: 'broken-resource',
  run(ctx) {
    if (!document.fonts) return;
    const failed = new Set();
    // "X Fallback" faces (next/font, fontaine) point at local() system fonts that may not exist here.
    document.fonts.forEach((f) => { const fam = f.family.replace(/["']/g, ''); if (f.status === 'error' && !/fallback/i.test(fam)) failed.add(fam); });
    for (const family of failed) {
      ctx.report({ rule: 'broken-resource', el: document.body, message: 'Web font "' + family + '" failed to load; text falls back to a different font.', details: { font: family } });
    }
  },
});

// In-flow content that is still invisible after the page was scrolled through
// and animations finished: typically a scroll-reveal that never fires
// (IntersectionObserver threshold too high for tall sections on phones, or the
// reveal script delayed or broken, as with WordPress optimisation plugins).
// Reveal libraries hide with opacity (AOS, Framer Motion, GSAP) or with
// visibility (Elementor entrance animations, WOW.js, ScrollReveal).
const REVEAL_HIDDEN = '.elementor-invisible, .wow, [data-sr-id]';
RL.rule({
  id: 'invisible-content',
  run(ctx) {
    const reported = [];
    const vw = document.documentElement.clientWidth;
    for (const el of ctx.elements) {
      const s = RL.cs(el);
      if (s.position === 'absolute' || s.position === 'fixed' || s.display === 'none') continue;
      const hiddenByVisibility = s.visibility === 'hidden';
      if (!hiddenByVisibility && parseFloat(s.opacity) > 0.05) continue;
      if (reported.some((r) => r.contains(el))) continue;
      const p = RL.parentOf(el);
      if (hiddenByVisibility) {
        // Report the outermost hidden element only, and only when it takes up room on the page.
        if (p && p !== document.body && RL.cs(p).visibility === 'hidden') continue;
        if (el.closest('[aria-hidden="true"],[inert],details:not([open]),[role="menu"],[role="dialog"],[role="tabpanel"],[role="listbox"],[role="tooltip"],nav')) continue;
      } else if (p && p !== document.body && RL.effectiveOpacity(p) <= 0.05) continue; // report the outermost one only
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length < 20 || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 16) continue;
      if (hiddenByVisibility) {
        const reveal = el.matches(REVEAL_HIDDEN);
        // Without a reveal class: only a large block that leaves a blank gap, with nothing inside made visible again.
        if (!reveal && (r.height < 120 || r.width < vw * 0.3 || text.length < 40)) continue;
        if (Array.from(el.querySelectorAll('*')).some((d) => RL.cs(d).visibility === 'visible' && d.getBoundingClientRect().width > 0)) continue;
      }
      if (RL.isIgnored(el, 'invisible-content')) continue;
      // stacked slides/tabs: a visible sibling occupies the same box
      const sib = p ? Array.from(p.children).find((c) => c !== el && parseFloat(RL.cs(c).opacity) > 0.5 && RL.cs(c).visibility !== 'hidden' && (() => { const i = RL.intersect(RL.rectOf(c), RL.rectOf(el)); return i && i.w * i.h > 0.5 * r.width * r.height; })()) : null;
      if (sib) continue;
      reported.push(el);
      if (hiddenByVisibility) {
        const elementor = el.classList.contains('elementor-invisible');
        ctx.report({ rule: 'invisible-content', el, message: 'Content stays invisible (visibility: hidden' + (elementor ? ', class elementor-invisible' : '') + ') even after scrolling through the page, leaving a blank gap — ' +
          (elementor ? 'its Elementor entrance animation never ran (Elementor\'s script delayed or deferred by an optimisation plugin, a JavaScript error, or an animation the element doesn\'t support)?' : 'a reveal animation that never triggers?'), details: { visibility: 'hidden', elementor } });
      } else {
        ctx.report({ rule: 'invisible-content', el, message: 'Content stays invisible (opacity: ' + s.opacity + ') even after scrolling through the page — a reveal animation that never triggers?', details: { opacity: s.opacity } });
      }
    }
  },
});
