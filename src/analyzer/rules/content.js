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
// Does the element's rendered height depend on its resource's intrinsic size?
// The browser answers this itself: size containment (contain: size) makes the
// box ignore its natural dimensions, so if the height still changes when the
// intrinsic height is set to 1px, the height comes from the media (unsized);
// if it stays put, CSS reserved it. The cascade is never read by renderlint:
// nesting, @container, shadow DOM, adopted and cross-origin stylesheets,
// specificity and !important are all applied by the engine itself.
// Width/height attributes still apply under containment via aspect-ratio: auto w/h.
//
// While the element is contained, the same forced layout also answers "could
// the resource push anything down?": the height of every block-level ancestor
// is read before (c0) and during (c1) the probe, all free once the first read
// has forced layout. contain:size does not apply to inline or table-internal
// boxes (an <a>, <span>, <picture> or <td> around the img returns equal
// heights under a per-ancestor probe and used to read as a "fixed cap"), so
// only ancestors the media can actually size are compared: display inline,
// contents, table-row/cell/group and ruby boxes are skipped over.
//
// Synchronous, no network: one forced layout per candidate, and the original
// style attribute is restored immediately (before any paint; the run's stress
// pass mutating text is the precedent for MutationObservers possibly seeing
// the toggle). Returns { tracksMedia, el, h0, caps } with tracksMedia true
// when the element's own height follows the media, h0 its rendered height,
// and caps the block-level ancestors with their before/during heights, or
// null (probe impossible: zero width).
RL.heightFollowsMedia = function heightFollowsMedia(el) {
  const r = el.getBoundingClientRect();
  const w = r.width, h0 = r.height;
  if (w <= 0 || h0 <= 0) return null;
  const caps = [];
  for (let p = RL.parentOf(el); p && p !== document.body && p !== document.documentElement; p = RL.parentOf(p)) {
    if (probeIgnores(p)) continue;
    caps.push({ el: p, c0: p.getBoundingClientRect().height, c1: 0 });
  }
  const saved = el.getAttribute('style');
  try {
    el.style.setProperty('contain', 'size', 'important');
    el.style.setProperty('contain-intrinsic-size', w + 'px 1px', 'important');
    const h1 = el.getBoundingClientRect().height;
    for (const c of caps) c.c1 = c.el.getBoundingClientRect().height;
    const tol = Math.max(1, h0 * 0.02);
    // Reserved only if the probe reproduces the rendered height: a partly
    // constrained box (e.g. only max-height) counts as tracking the media.
    return { tracksMedia: Math.abs(h1 - h0) > tol, el, h0, caps };
  } finally {
    // Read the attribute back first: Chromium syncs style attribute changes to
    // the attribute lazily, so a bare removeAttribute would leave style="" behind.
    if (saved === null) { el.getAttribute('style'); el.removeAttribute('style'); }
    else el.setAttribute('style', saved);
  }
};

// Size containment does not apply to these display types (CSS Contain 2):
// the media cannot size such a box, so its probe readings prove nothing.
function probeIgnores(el) {
  const d = RL.cs(el).display;
  return d === 'inline' || d === 'contents' || /^(table-(row|row-group|header-group|footer-group|cell)|ruby)/.test(d);
}

// Could the media still push something down, given the probe's ancestor
// readings? Silence only when the measurements prove it cannot: some
// block-level ancestor keeps the same height with the resource at its natural
// size and at 1px (a deliberate cap: a fixed-height grid track, a flex row of
// fixed height, a cropped hero), the media already fills that cap (it cannot
// grow further before overflow), and nothing the media can push sits below it
// inside the cap (a caption under the img, the next section of an app shell —
// those visibly shift on load even when the page itself does not). An
// unchanged cap whose height the media does not fill (a stretch-sized grid
// row held up by a tall sibling, a fixed box taller than the img) is not a
// deliberate reservation FOR the media and does not count. A cap that
// hard-clips (overflow-y hidden/clip) hides any push below; a scroller
// (auto/scroll) does not — content shifting inside a scrollport still shifts.
function cappedByAncestor(probe) {
  for (const c of probe.caps) {
    if (Math.abs(c.c1 - c.c0) > Math.max(1, c.c0 * 0.02)) continue; // height follows the media: not a cap
    if (probe.h0 < c.c0 - Math.max(1, c.c0 * 0.02)) continue; // room the media has not taken: the box was not sized for it
    if (!/^(hidden|clip)$/.test(RL.cs(c.el).overflowY) && pushableBelow(probe.el, c.el)) continue;
    return true;
  }
  return false;
}

// Any in-flow content after the media, inside the cap, that loading pushes
// down? Walk the media's chain up to the cap: a later sibling at any level is
// pushed when the media's height grows — but only if it sits geometrically
// below the media's bottom edge. Siblings beside the media (a flex row's next
// item, a grid column, text wrapping a float) share its vertical span and are
// not pushed down. Text counts too (an anonymous box shifts like an element,
// so measure it with a Range rect); absolutely-positioned boxes do not.
function pushableBelow(el, cap) {
  const bottom = el.getBoundingClientRect().bottom - 1;
  for (let n = el; n && n !== cap; n = RL.parentOf(n)) {
    for (let sib = n.nextSibling; sib; sib = sib.nextSibling) {
      if (sib.nodeType === 3) {
        if (sib.textContent.trim()) {
          const rg = document.createRange();
          rg.selectNodeContents(sib);
          const rr = rg.getBoundingClientRect();
          if (rr.height > 0 && rr.top >= bottom) return true;
        }
        continue;
      }
      if (sib.nodeType !== 1) continue;
      const s = RL.cs(sib);
      if (s.display === 'none' || s.position === 'absolute' || s.position === 'fixed') continue;
      const sr = sib.getBoundingClientRect();
      if (sr.height > 0 && sr.top >= bottom) return true;
    }
  }
  return false;
}

RL.rule({
  id: 'unsized-image',
  run(ctx) {
    for (const el of ctx.elements) {
      const tag = el.tagName;
      if (!(tag === 'IMG' || (tag === 'VIDEO' && el.getAttribute('poster')))) continue;
      if (!RL.isVisible(el) || RL.isIgnored(el, 'unsized-image')) continue;
      // Inline data: sources load with the page (nothing arrives later, so
      // nothing can shift): Gatsby's aria-hidden sizer SVG, inline icons.
      if (tag === 'IMG' && /^data:/i.test(el.getAttribute('src') || '')) continue;
      if (tag === 'VIDEO' && /^data:/i.test(el.getAttribute('poster') || '')) continue;
      // Decorative images (aria-hidden / role=presentation with an empty alt)
      // are skipped on request, to keep the noise down — a deliberate blind
      // spot: they are visible to sighted users and loading them can shift the
      // layout. Gatsby's aria-hidden sizer needs no special case here: its src
      // is a data: URI, already skipped above.
      if (tag === 'IMG' && (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('role') === 'presentation') && el.getAttribute('alt') === '') continue;
      const size = imageContentSize(el);
      if (Math.max(size.w, size.h) < 48) continue;
      if (tag === 'IMG' && el.complete && !el.naturalWidth) continue; // broken: reported by broken-image
      const s = RL.cs(el);
      if (s.position === 'fixed' || s.position === 'absolute') continue; // out of flow: loads push nothing
      const ar = s.aspectRatio;
      if (ar && ar !== 'auto' && !/^auto\s/.test(ar)) continue; // CSS reserves the ratio (engine-read: nesting, @container, cross-origin sheets all covered)
      // No object-fit skip: the layout probe below already sees a sized box (fixed
      // height, letterboxing contain box) as reserved and an unsized one (Tailwind
      // w-full h-auto object-cover) as tracking the media, for <img> and <video> alike.
      // The width+height attribute pair maps to aspect-ratio: auto w/h and
      // reserves the box before load. width="100%" or height="auto" reserves
      // nothing on its own.
      const attrDim = (node, name) => {
        const v = node.getAttribute(name);
        return v !== null && v.trim() !== '' && !/%$|^auto$/i.test(v.trim());
      };
      if (tag === 'IMG' && attrDim(el, 'width') && attrDim(el, 'height')) continue;
      // <picture><source width height> sizes the img like the attributes do.
      if (tag === 'IMG' && el.parentElement && el.parentElement.tagName === 'PICTURE' &&
        Array.from(el.parentElement.querySelectorAll('source')).some((src) => attrDim(src, 'width') && attrDim(src, 'height'))) continue;
      const probe = RL.heightFollowsMedia(el);
      if (probe && probe.tracksMedia && !cappedByAncestor(probe)) {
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

// A lazy-loading script's own src: the real image lives in data-src, data-srcset,
// data-original or a data-lazy-* attribute and replaces src on scroll, so the
// current file (often a tiny spacer) says nothing about the final resolution.
function hasLazySrcAttribute(el) {
  if (el.getAttribute('data-src') || el.getAttribute('data-srcset') || el.getAttribute('data-original')) return true;
  return el.getAttributeNames().some((n) => /^data-lazy/i.test(n));
}

// Classic 1x1 spacer/tracking-pixel file names. A real photo, logo or chart
// can carry one of these names (transparent-logo.png, dot-matrix-chart.png,
// clear-skies.jpg), so the match only counts when the file is tiny in fact.
const SPACER_SRC = /(^|[\/._-])(spacer|blank|clear|transparent|tracking|dot|1x1)([\/._-]|$)/i;

RL.rule({
  id: 'image-resolution',
  run(ctx) {
    // The density this run was rendered at (1x unless the browser was configured
    // otherwise): the requirement below assumes that density.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const el of ctx.elements) {
      if (el.tagName !== 'IMG' || !RL.isVisible(el) || !el.naturalWidth || !el.naturalHeight) continue;
      if (RL.isIgnored(el, 'image-resolution') || isSvgImage(el)) continue;
      // A tracking pixel or 1px-stretch spacer (natural size <= 2px on an axis)
      // is scaled on purpose: nothing to resolve. A spacer-style file name is
      // only excused when the file is tiny in fact (both axes <= 32px) — a real
      // asset named transparent-logo.png, upscaled, must still be judged.
      const src = el.currentSrc || el.getAttribute('src') || '';
      if (el.naturalWidth <= 2 || el.naturalHeight <= 2) continue;
      if (el.naturalWidth <= 32 && el.naturalHeight <= 32 && SPACER_SRC.test(src)) continue;
      if (hasLazySrcAttribute(el)) continue;
      const s = RL.cs(el);
      if (/pixelated|crisp-edges/.test(s.imageRendering)) continue;
      const fit = s.objectFit;
      if (fit && fit !== 'fill' && fit !== 'cover') continue; // contain/none/scale-down letterbox instead of stretching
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
      // object-fit: cover crops instead of stretching: the real upscale factor is
      // the larger axis ratio (Tailwind object-cover heroes upscale that way).
      const effW = fit === 'cover' ? Math.max(size.w, size.h * (el.naturalWidth / el.naturalHeight)) : size.w;
      const effH = fit === 'cover' ? Math.max(size.h, size.w * (el.naturalHeight / el.naturalWidth)) : size.h;
      const requiredW = effW * dpr, requiredH = effH * dpr;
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
