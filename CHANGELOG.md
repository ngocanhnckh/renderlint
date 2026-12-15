# Changelog

## 0.3.0 (2026-12-15)

### Lighthouse in the same report

- New optional pass `--lighthouse` (config `lighthouse`): runs [Lighthouse](https://github.com/GoogleChrome/lighthouse)'s SEO, best-practices and accessibility audits on each checked page (listed pages plus what the crawl found, minus pages that errored, failed with HTTP ≥ 400, or that the app didn't show the role being checked), on renderlint's own browser, and merges what they find as findings of the new `lighthouse` rule (warn by default, `rules.lighthouse` to change — `"off"` skips the pass; `details.audit` names the audit). The `lighthouse` package is an optional peer dependency: `npm i -D lighthouse`; without it the pass prints one line and the run goes on without it. Performance audits are off by default (dev-server timings mislead; opt in with `categories`), `onlyAudits`/`skipAudits` limit the audits, and audits renderlint already covers better (contrast, tap targets, alt text, viewport, `lang`, font size, console errors, HTTP status, aspect ratio, accessible names) plus dev-server misfires (`robots-txt`) are never duplicated. One run per page at the first viewport, about 10–20 s. Signed-in pages: each page is audited with the cookies of a role that actually saw it (a viewer's denied page never reports the denial screen's findings against the real URL); a page that redirects elsewhere (a sign-in guard) is skipped and logged, not misreported. A missing or unusable Chromium, a Lighthouse failure on one page, or a `runtimeError` in a report is logged and skipped — the run goes on.

### HTML report

- Every run writes `.renderlint/report.html` next to `report.json`: a single self-contained, Lighthouse-style report you can open from CI artifacts. No external requests (inline CSS, a small inline script), works offline, light and dark via `prefers-color-scheme`, with a summary (pages, errors/warnings per rule), filters by severity, rule and page, and each finding with its rule, severity, message, selector, source, viewports, fix and screenshot marker. Each distinct screenshot is shown once and findings link to it; screenshots are referenced relatively by default, inlined as data: URIs with the programmatic `formatHtml(result, { embedScreenshots: true })` or the CLI's `--format html --embed-screenshots`. `--format html` prints it to stdout. All page-derived strings are escaped and the file ships a Content-Security-Policy meta; the report passes renderlint itself (phone and desktop widths, light and dark).

### LHCI-style assertions

- New `assert` config block: a named preset plus per-rule count budgets, for teams adopting renderlint gradually. `{ "assert": { "preset": "renderlint:recommended", "assertions": { "dead-link": ["error", { "maxCount": 0 }], "*": ["warn", { "maxCount": 3 }] } } }` — fail as an error on any dead link, fail as a warning past 3 findings of any rule. Assertion keys are rule ids or globs over rule ids (`"text-*"`, `"*"`); values are a level (`off` | `warn` | `error`), `[level]` or `[level, { "maxCount": n }]`. A bare level re-severs matching findings; a `maxCount` only gates: it fails the run at its level when more matching elements are found than the budget, counting findings as reported (a finding shown as "×3 similar elements" counts 3, one per element), with baselined findings excluded. Unknown keys in `assert` are an error, and so is an assertion key that is a misspelt rule id (`"dead-lnk"`), which would otherwise pass with "0 found" forever; a glob matching fewer than two rule ids warns. Precedence: assertions > `rules` > preset (an explicit `rules` entry wins over the strict preset for that rule). Presets: `renderlint:recommended` (today's severities, unchanged) and `renderlint:strict` (every finding without a `rules` entry or assertion is an error, like `failOn: "warn"`). Each violated budget is listed under "Assertions" in the terminal and markdown reports, as a GitHub Actions annotation, and in `report.json` (`assertions: [{ pattern, rule, rules, level, maxCount, count, groups, passed, message }]`); a failed error-level budget fails the run even when `failOn` alone would pass it, a failed warn-level budget under `failOn: "warn"`. The Playwright `failTests` option respects budgets and re-severs findings by the preset and bare-level assertions (`renderlint:strict` fails the test on every finding), and the agent hook's incremental re-check skips count budgets (it would see only the re-checked routes); a full run checks them. Without `assert`, behaviour is unchanged.

### UX

- New rule `bfcache` (warn, `--ux`): Back reloads the page instead of restoring it from the browser's back/forward cache, so the user waits and loses scroll position, filters and form state. `--ux` navigates away and back and reads the reasons Chrome reports (CDP `Page.backForwardCacheNotUsed`, the same list as DevTools → Application → Back/forward cache). Only the blocker a current Chrome really acts on is reported: the page is sent with `Cache-Control: no-store` and changes a cookie on every view (`CacheControlNoStoreCookieModified`) — drop `no-store` on the HTML where you can (`no-cache` still revalidates) and don't change cookies on every page view. Reasons that don't keep a current Chrome out of the cache (an `unload` handler, `no-store` alone, open connections) and reasons outside the page's control (the test environment itself, a headless browser) are not reported. Pages whose `no-store` is deliberate are skipped: a page with a password or one-time-code field, or on an auth-style path (login, sign-in, account, checkout, banking), keeps credentials and sensitive content out of caches on purpose — the reload on Back is the price of that guarantee. The message also notes the cookie is not always the page's own: a third-party script that writes a first-party cookie on every view (analytics, a tag manager) blocks restoration the same way. Chromium is now launched without Playwright's `--disable-back-forward-cache` flag so the reasons reflect real browsers, and renderlint's own static server sends `no-cache` (not `no-store`) for HTML so it never puts the checked page out of the cache itself.
- `layout-shift` now names what moved and why: the element that grew or was inserted above it, unsized media behind the growth (probed with a temporary `contain: size`, so a CSS height from any selector is never blamed), or a web font that finished loading at that moment and is used by the moved element. When nothing explains the shift, it says so instead of guessing.
- `slow-render` names and boxes its element instead of blaming `body`: the finding is on the Largest Contentful Paint element (its text, or its image URL), with `details.lcpElement`. `ui-freeze` names the culprit when the browser can: the script file and function that blocked the main thread (Long Animation Frames script attribution, plus a CPU profile of the load), with `details.scripts` — "buildSearchIndex in /freeze-lib.js ran 0.7s of it on the load event" instead of only a duration.
- The load profile attributes each sample to the nearest frame in the page's own code instead of the leaf, so a function whose time is all in builtins (JSON.parse, sort) is named, not the builtin. The LCP element's box is re-measured at screenshot time (its rect at LCP time can be stale), the element is selected exactly as the analyzer names it, and `slow-render` (plus a freeze while the page loads) matches baselines as a page-level finding, independent of the page's copy — while a freeze on a specific control keeps keying on that control, so a fixed freeze can't hide a new one elsewhere.

### Images

- New warning `unsized-image`: visible images and video posters without dimensions, an aspect ratio or a fixed-height layout that can reserve their space before loading. It never reads the CSSOM: the browser itself answers, via a one-layout `contain-intrinsic-size` probe that also checks whether an ancestor already caps the height. `data:` sources are skipped (nothing arrives later, so nothing can shift), as are decorative images (aria-hidden / role=presentation with an empty alt) on request, to keep the noise down — a deliberate blind spot, since loading them can still shift the layout for sighted users. 300 images nested 20 divs deep take well under a second.
- New warning `image-resolution`: raster images enlarged far beyond their source pixels (at the run's pixel density, 1x by default), including `object-fit: cover` heroes measured at the real cover scale. Left alone: SVGs, pixel-art scaling, tiny images and spacers, broken images, responsive `srcset`/`<picture>`, `object-fit: contain`/`none`/`scale-down`, and LQIP/blur-up or lazy-loader (`data-src`) placeholders. `<picture><source width height>` reserves size like the img attributes.

### What Chrome itself sees

- New rule `browser-issue` (warn): the problems Chrome reports in DevTools > Issues (the CDP Audits domain; Lighthouse's `inspector-issues`), collected during the load: a page in quirks mode, a deprecated API the page's own scripts use (own-origin only, pointed at the line), a heavy ad, mixed content, bounce tracking. The reported deprecations are kept to the ones the bundled headless shell and a full Chrome agree on (checked on the Chrome 156 headless shell and full Chrome 159); cookie/CORS/CSP issues (the server's or a third party's to fix) are not reported. Mixed content Chrome blocks outright is reported as `broken-resource`, not duplicated here; `browser-issue` reports only what Chrome lets through: auto-upgraded media and insecure form actions.
- New rule `form-markup` (warn): the deterministic form checks Chrome's autofill agent rejects — two form fields sharing an id in the same form (all form-less fields count as one group), an empty `autocomplete` attribute — checked on the DOM itself, so every browser agrees (the equivalent DevTools Issues fire only in a full Chrome). A `<label for>` or `aria-labelledby` pointing at no element stays with aria-reference; inputs with neither id nor name are not reported (Chrome's check fires on ordinary wrapped-label, aria-labeled, hidden and honeypot fields).
- Behaviour change (can fail builds): a mixed-content subresource Chrome blocks outright (a script, stylesheet or iframe over HTTP on an HTTPS page) is now a `broken-resource` ERROR instead of a `console-error` warning. Such a request fails before any response, so it previously surfaced only as the console message "Mixed Content: … has been blocked"; now the failed request itself is reported, and the matching console error is held back so it is not reported twice (the console error still appears when the URL never becomes a broken-resource finding).

### Adopting it on an existing app

- `renderlint baseline` writes today's findings to `renderlint-baseline.json`. While that file exists, runs fail only on findings that aren't in it; known ones are counted, not shown (`--no-baseline` shows them, `baseline: false` in the config ignores the file). Each run says how many baselined findings are fixed. Findings are matched by rule, element (or source file) and text, ignoring list positions, generated class names, line numbers and numbers in text. Pages that could not be loaded are never accepted, and `renderlint baseline <page>` keeps the entries of pages it did not check.
- Every run compares itself with the previous one: `Since the last run: 3 fixed, 1 new`, in the terminal, `report.md` and the Claude Code hook. Pages a run didn't check aren't counted as fixed.
- The agent instructions, the fix skill and the hook tell agents never to rewrite the baseline themselves.

### Phones

- New option `cpuThrottle` (`--cpu-throttle <rate>`, default `1`, off): slows the CPU for the whole UX pass (page-load and per-action measurements) on phone-width viewports (≤ 480px), so work that takes 200ms on a laptop is judged by what it costs a mid-range phone. `4` matches Lighthouse's mobile preset; `false` means off. `ui-freeze` and `slow-render` findings say when the measurement was throttled and record the rate in `details.cpuThrottle`. Desktop viewports stay unthrottled. Not available when the browser is shared over CDP or on non-Chromium browsers: the checks then run unthrottled, with a one-time note in the log.
- New rule `crushed-text` (error): an ordinary word that is wider than its box, so it breaks mid-word across lines. The usual cause is a table squeezed onto a phone with `overflow-wrap: anywhere` or `hyphens: auto` on its cells. Findings are grouped per table. Not reported: hyphenation in a column wide enough for the word, URLs, IDs, code and preformatted text.
- New rule `zoom-disabled` (error): `user-scalable=no` or `maximum-scale` under 2 in the viewport meta, which stops people zooming in on phones (WCAG 1.4.4).
- New rule `input-zoom` (warn): at phone width, a text field, textarea or select the page sized below 16px, which iOS Safari zooms into when tapped. Fields left at the browser's default size are not judged, since iPhones use their own default.
- `viewport-overflow` now reports a hidden element that widens the page: when the page scrolls sideways and nothing visible explains it, renderlint finds the element with `visibility: hidden` or `opacity: 0` that still takes up space past the screen edge, usually a closed dropdown menu. This is the bug we fixed on reactnative.dev (react/react-native-website#5349), where the closed version menu made every docs page scroll sideways on phones.
- New rule `html-lang` (warn): `<html>` without a `lang` attribute (WCAG 3.1.1).
- New rule `safe-area` (warn): on a page with `viewport-fit=cover`, renderlint emulates an iPhone's status bar, notch and home indicator at phone width. It reports text and controls under them, at the top of the page or in a bar fixed to the bottom, that have no `env(safe-area-inset-*)` padding.

### Fixes

- `text-overlap` now also reports a line of visible text drawn over a button, input, select or textarea by more than 3px each way ("Live preview" dipping onto the "Again" button, a heading pulled onto a field by a negative margin), judged on each line box so a wrapped link's union box does not count. Not reported: a control's own text or label, floating labels on their field, badges and captions placed against a control-sized wrapper, text on its own background (tooltips, menus, chips), and text hidden under or over an opaque layer. (#35)
- Fewer false positives, all found on real sites:
  - **Covered text you can scroll clear of.** `obscured-content`, `element-overlap` and `contrast` no longer report text under something floating over it that scrolling moves it out from under: a code block's copy button, or a small fixed button such as a floating action button or chat bubble. Still reported: covers that are part of the layout, bars across the screen (a header over the hero, a cookie banner), and anything nothing can scroll clear of.
  - **Negative margins.** `content-overflow` no longer reports a box pulled up to 24px past its container by its own negative margin (VitePress's navbar menu). A box that is too wide, or pulled further, is still reported.
  - **Dev servers.** "Failed to fetch dynamically imported module" on a localhost dev server, usually a chunk still compiling, is now a warning with a hint, not an error. On a build renderlint serves itself it stays an error.
- Fix: findings seen only at some widths were labelled "all viewports" when their sweep widths happened to number as many as the configured viewports.
- Security docs list everything renderlint connects to and every program it runs ([docs/security.md](docs/security.md)), and a `SECURITY.md` says how to report a vulnerability privately. There is no telemetry.
- The fix skill tells agents to treat text quoted from a checked page as data, never as instructions.
- Code: regular expressions use `String.match`/`matchAll` instead of `RegExp.exec`, so security scanners stop reading them as shell commands. No change in behaviour.

## 0.2.0 (2026-11-18)

The first tagged release, and the first version for npm as `@yitec/renderlint`. Website: [renderlint.yitec.net](https://renderlint.yitec.net).

### Text that almost collides

- New rule `text-near-overlap` (warn): two pieces of text side by side, less than ¾ of the font size apart and out of line, where at least one sits in an absolutely or fixed positioned layer. The typical case is a centred empty-state message laid over a panel whose title is pinned top-left: at one width they nearly touch, at a narrower one they overlap. Text lined up with its neighbour, a label placed against the text it annotates (a "NEW" on a menu item, a unit after a price), text on its own badge, chip or tooltip, SVG charts and icon fonts are left out. On the 99 benchmark pages and every test page (201 pages in all), it reported nothing.

### Tooltips, keyboard focus, ARIA and cramped controls

Ideas taken from comparing renderlint with [lintapple](https://github.com/gholtzap/lintapple). renderlint missed 9 of the 12 defects on lintapple's demo page. The objective ones are covered now; the ones that only make sense against a design policy (font allowlist, type scale, alignment contracts) are not.

- `unreachable-content` also covers fixed panels and dialogs taller than the screen that don't scroll (the bottom and, for a centered dialog, the top are out of reach). Panels that are mostly off screen on purpose (closed drawers, sheets peeking from the bottom, toasts) are left out. While a dialog is open, only the dialog is checked.
- `popup-obscured` also covers tooltips. From 600px wide up, renderlint hovers each tooltip trigger and reports a tooltip that opens partly off the screen, is cut off, or is drawn underneath something. Triggers: controls tied to a `role="tooltip"`, the attributes tooltip libraries use, and icon-only buttons.
- New rule `tooltip-keyboard` (warn): a tooltip that doesn't open when its control gets keyboard focus, or doesn't close on Escape (WCAG 2.1.1, 1.4.13).
- New rule `focus-obscured` (warn): renderlint walks the page with Tab and Shift+Tab, and reports a focused control entirely hidden under a sticky or fixed layer (WCAG 2.4.11). Its screenshot is taken at that moment.
- New rule `aria-reference` (warn): `aria-labelledby`, `aria-describedby`, `aria-errormessage`, `aria-details`, `aria-activedescendant` or `<label for>` naming an id that doesn't exist.
- New rule `label-in-name` (warn): a button or link whose `aria-label` doesn't contain its visible text (WCAG 2.5.3). Select and combobox triggers, which show a value, are left out.
- New rule `cramped-control` (warn): a label within 3px of its button's border, two buttons 0.5–3.5px apart (or touching with rounded corners), or a button 0.5–3.5px from its card's edge. Button groups, segmented controls and input groups are left out.
- Contrast: text under a scroll container's border no longer counts as visible (overflow clips at the padding edge). This removed a false 1:1 finding in a scrolled `<dialog>`.

### Content no one can scroll to

- New rule `unreachable-content` (error). It flags content below the bottom of a box that clips (`overflow: hidden` or `clip`), or below the screen on a page that doesn't scroll, where nothing around it scrolls. Typical cases: a page or tab area that grows past a fixed-height app shell without being a scroller, a fixed-height card that hides the rest of its list, and a scroll lock left on. Before reporting, renderlint turns the mouse wheel over the box. Content that a script scrolls (custom scrollbars, scroll-jacking pages) is not reported, nor is content moved away on purpose (transformed, absolute or fixed), in small boxes, next to a "Show more" control, faded out, or behind an open dialog. `text-clipped` on the same box's bottom edge is folded into it. On 99 benchmark pages and the 50 existing test targets, it reported nothing new.

### Resource use

- `.renderlint/screens/` no longer keeps every screenshot ever written. A run removes the earlier screenshots of the pages it checks, or all earlier ones after a full crawl. In two real projects, 25 of 27 and 91 of 139 screenshots were left over from earlier runs.
- The default `concurrency` is 3 to 4 browser contexts, down from 3 to 6. More contexts finish sooner without saving any work: on a large app, 4 instead of 6 takes 61 s instead of 49 s and 1.1 GB instead of 1.4 GB at peak, for the same findings. It is also lowered when free memory is short (Linux and Windows; a container's limit with Node 20.13+). `--concurrency` still sets it.
- The contrast check builds the description of a text (selector, snippet, source) only when the text can be reported, instead of for every text on the page. A full run takes about 6% less CPU and 10% less time.

### Pages behind a login, and roles

- `auth`: check inner pages frontend-only (the token the route guard reads, plus `mock` for the API), log in through the real form, or run a script for SSO. Unsigned test tokens with `{ "$jwt": { … } }`.
- `roles`: every page is checked as each role, all roles at once. Each role takes its own sign-in settings, `mock`, `pages` it must see and paths it must not (`deny`). The report shows a route × role table.
- New rules: `auth-required` (a page sent to the sign-in page) and `page-not-shown` (a role was redirected, got 401/403, or saw "Access denied" in place of the page). Neither is ever counted as a pass.
- `mockFrom`: answer the API from the project's MSW handlers or a HAR recording.

### Every page

- Routes are read from the source (Next.js, Nuxt, SvelteKit, Astro, Remix / React Router 7, TanStack Router, Angular, Vue Router, React Router) and from the running router. They are also read from `sitemap.xml` and the build output. Dynamic routes are filled from the app's data, links or `params`.
- Coverage: every instance of a route gets a quick check, and a few varied ones get the full check. `coverage.json` gives every route a status and the reason it wasn't checked; `--min-coverage` and `--coverage-baseline` gate CI.
- The Claude Code hook re-checks only the routes an edit can affect, from each page's import graph.
- `renderlint routes` lists the routes found.

### Server-rendered apps

- `mock` also answers the requests the server makes when renderlint starts the app (`fetch`, undici, `node:http`), through a preload that only runs on a loopback address. It was tested on Next.js (App and Pages), Nuxt, SvelteKit, Remix / React Router 7 and Angular SSR, with the real login form and no backend.

### Tests and components

- Playwright Test: `withRenderlint(test)` checks the pages and states your e2e tests reach, and a reporter collects them (`@yitec/renderlint/playwright`, `/playwright/reporter`).
- `renderlint storybook`: every story, in its own iframe, after its play function.
- Content behind an open modal is skipped.

### Coding agents

- `init` installs three skills in `.claude/skills/`:
  - `renderlint-setup`: every page and every role;
  - `renderlint-fix`: fixing findings;
  - `renderlint-e2e`: Playwright and Storybook.

  It updates copies it installed earlier, and leaves edited ones alone unless you pass `--force`. Pass `--no-skills` to skip them. `AGENTS.md` points to them.

### Other changes

- `--cdp <url>` (or `RENDERLINT_CDP`, `cdp` in config): use a Chromium that is already running instead of launching one. Scrollbars are hidden on each page, only renderlint's own contexts are closed, and a browser that can't reach this machine gets the local site's requests from renderlint (#1).
- WordPress and Elementor: local site detection, crawling, PHP template scan, Elementor widget names and editor links.
- New rule `loading-state` (warning): each page that loads data in the browser is reloaded with its fetch/XHR requests held for a second, as on a slow network. An area that the data fills and that showed nothing meanwhile is reported, with the request, the container, a sample of the content and a side-by-side screenshot of both moments. Spinners, skeletons, progress bars, "Loading…" text, `aria-busy` and anything moving on screen all count. `loading: false` / `--no-loading` turns it off.
- New rule `layout-shift` (warning): content jumps when the data arrives (CLS over 0.1, measured during the same reload).
- `--ux` (`"ux": true`): a deep UX pass that clicks every kind of button, tab, in-app link and form (with test data) on each page, each on a fresh load. New warnings: `action-feedback` (nothing on screen changes for a second after a click that starts a request), `error-feedback` (renderlint answers the requests with HTTP 500 and nothing says so, or the spinner never stops; also for the page's own data), `double-submit`, `dead-control`, `ui-freeze` (a long task of 500ms or more, on load or after a click) and `slow-render` (LCP over 4s). Requests that change data are answered by renderlint and never reach the server. `alert()`/`confirm()` behind a click are reported as `native-dialog`. Filter dropdowns (`<select>` outside a form) are used too.
- `--ux` checks three more things, as warnings: `empty-state` (the page loaded with every list of records in its JSON responses emptied, as for a new account: a list that is just blank, a spinner that never stops, or a crash), `dialog-focus` (a dialog a click opens keeps focus behind it, ignores Escape, or drops focus when it closes) and `back-navigation` (after an in-app link, Back skips the page or changes only the address).
- New rule `popup-obscured`: renderlint opens each menu, dropdown and combobox trigger (two of each repeated kind) and checks that the options can be seen. It reports a menu cut off by an ancestor's overflow, following containing blocks (a transformed ancestor traps a `position: fixed` menu), and one drawn underneath a later element, naming the ancestor whose stacking context traps it. Menus already open in `states` and Playwright tests are checked too. Each finding has its own screenshot of the open menu. `menus: false` turns the opening off.
- New rule `native-dialog`: `alert()`, `confirm()` and `prompt()`, when one opens while a page is checked (with where it was called; confirm and prompt are answered Cancel) and in source files, so the ones behind a click are caught too. A `useConfirm()` hook, a component's own `confirm()` method and Angular/Vue template bindings are not flagged.
- Form-control rules: dropdown arrows, checkboxes, input icons and control heights. `viewport-overflow` also catches text that runs past the viewport out of a box that fits.
- Speed: pages are checked side by side, and identical renderings share their checks. Contrast is computed without pixels on a flat background, and the sweep covers both sides of each breakpoint.
- Destructive links (delete, cancel, unsubscribe…) and log-out links are never followed. A literal password in the config is reported.
- React Router: a hash router file next to a browser router no longer doubles every page (`/dashboard` and `/#/dashboard`). Components declared in the router file are found.

### Fixes

- A `display: contents` element is never a container boundary: it draws no box, even when its CSS has a border or background (#4).
- `dead-link`: a Bootstrap 4/5 toggle (`data-toggle` / `data-bs-toggle`) whose target is on the page is live, even though its click handler is delegated to `document` (#3).
- Elementor atomic (v4) elements are mapped to their widget and editor link: they have `data-id` and `data-e-type` but no `elementor-element` class (#2).

### Docs

- A website at [renderlint.yitec.net](https://renderlint.yitec.net) with the rules, examples and a blog. The README is shorter and links to it.
- New pages: getting started, a page per framework, roles and coverage, server mocks, Playwright, Storybook, security, and coding agents.

## 0.1.0 (2026-10-25)

- First version, not published to npm. It included:
  - the in-page analyzer, the runner and the CLI;
  - the Vite plugin, the client overlay, `init`, the Claude Code hook and `watch`;
  - reports in pretty, JSON, Markdown and GitHub formats;
  - annotated screenshots.
