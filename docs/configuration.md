# Configuration

renderlint looks for `renderlint.config.js`, `renderlint.config.mjs`, `renderlint.config.cjs`, `renderlint.config.json`, `.renderlintrc.json`, or a `"renderlint"` key in `package.json`. CLI flags override the file.

| Option | Default | Description |
|---|---|---|
| `url` | — | Base URL of an already-running app. Combined with `serve`, the server is only started if the URL is not reachable. |
| `serve` | — | Command that starts a server, e.g. `"npm run dev"`. The URL is detected from its output (`Local: http://localhost:5173`) unless `url` is set. The process is stopped afterwards. |
| `dir` | — | Static directory to serve (SPA fallback to `index.html`). |
| `base` | — | Public base path the build expects, e.g. `"/my-repo/"` (Vite `base`, GitHub Pages). The Vite plugin passes it automatically. CLI: `--base`. |
| `pages` | `["/"]` | Entry pages (paths or absolute URLs). |
| `crawl` | `true` | Follow same-origin links found on checked pages. |
| `maxPages` | `12` / all routes | Page limit, per role. Without routes from the source: 12. When renderlint finds the app's routes, every planned page (each route, up to `coverage.perRoute` instances of each dynamic route) is checked unless you set a limit; routes over the limit are listed as "not checked" in the coverage report. |
| `routes` | auto | Route coverage: read the app's routes from its source without running it (Next.js `app/` and `pages/`, Nuxt `pages/`, SvelteKit `src/routes`, Astro `src/pages`, React Router 7 `routes.ts` and flat routes, Remix, TanStack Router, Angular `Routes` arrays with lazy `loadChildren`, Vue Router `routes`, React Router `createBrowserRouter`/`<Routes>`), plus `sitemap.xml`/`robots.txt` and build output (`.next/prerender-manifest.json`, prerendered HTML). The route table is also read from the app's router while it runs (Vue Router, React Router, Angular Router, dev servers and production builds), which catches routes the source scan missed (a build without its source, routes built at runtime). Every route is checked or listed with the reason it wasn't. On when crawling; `false` turns it off (links only). CLI: `--no-routes`; `renderlint routes [--files]` lists what was found. |
| `params` | `{}` | Values for dynamic routes nothing links to: `{ "/products/:id": ["a1", "b2"], "/docs/:slug+": ["intro/install"] }` (or objects for several params), or by parameter name: `{ "slug": "hello-world" }`. Other sources, used automatically: literal `generateStaticParams`/`getStaticPaths`/`entries`, Astro content collections, the build manifest, the sitemap, links seen while crawling, and ids/slugs in the JSON lists the app's API returns (`/api/users` → `/users/:id`). |
| `coverage` | `{}` | `{ perRoute: 2, quick: true, quickMax: 2000, min, ignore, baseline }`. `perRoute`: instances of each route that get the full check. `quick`: every other known instance gets a quick check (narrowest viewport, light scheme, no stress, sweep or data stress), and the instances most unlike the first one by what it measured (longest unbroken word, most text, overflow, broken images, a different layout) get the remaining full checks; `"ends"` adds the widest viewport to the quick check (catches desktop-only parts of a page); `false` checks only `perRoute` instances, the first found. `quickMax`: quick checks per run. `min`: fail when fewer than this percentage of routes were checked (CLI `--min-coverage 100`). `ignore`: route patterns left out on purpose (`["/admin/*"]`). `baseline`: path of an earlier `coverage.json`; fails when a route checked there is not checked now (CLI `--coverage-baseline`). Every run writes `.renderlint/coverage.json` and `.renderlint/page-map.json` (route → files it renders, used by the agent hook to re-check only the routes an edit affects). |
| `baseline` | `renderlint-baseline.json` if it exists | Adopt renderlint on an app that already has findings. `npx renderlint baseline` writes every current finding to `renderlint-baseline.json` (commit it). From then on, findings listed there are counted but not shown, and don't fail the run; only new ones do. Each run says how many baselined findings are fixed, so the file can be rewritten to shrink it. Findings are matched by rule, element (list positions and generated class names ignored) and text, so small layout changes don't break the match. A path to use another file, `false` to ignore it (CLI: `--no-baseline`). Every run also compares itself with the previous one and prints `Since the last run: 3 fixed, 1 new` (state in `.renderlint/last-run.json`; pages not checked this time aren't counted as fixed). |
| `exclude` | `[]` | Path globs to skip while crawling, e.g. `"/blog/*"`. |
| `viewports` | `[375, 768, 1280]` | Widths, or `"WxH"` strings, or `{ width, height }`. |
| `colorSchemes` | `"auto"` | `"auto"` checks dark mode too when the app has `prefers-color-scheme: dark` CSS. Or `["light"]`, `["light","dark"]`. |
| `rules` | `{}` | Per-rule severity: `"error"`, `"warn"`, `"off"`. |
| `assert` | — | LHCI-style assertions on the merged findings: `{ "preset": "renderlint:recommended", "assertions": { "dead-link": ["error", { "maxCount": 0 }], "*": ["warn", { "maxCount": 1 }] } }`. Each assertion key is a rule id or a glob over rule ids (`"text-*"`, `"*"` = every rule); the value is a level (`"off"` \| `"warn"` \| `"error"`), `[level]` or `[level, { "maxCount": n }]`. Unknown keys in `assert` are an error (a typo like `"budgets"` must not silently disable the gate), an assertion key that is a misspelt rule id (e.g. `"dead-lnk"`) is an error too (it would pass with "0 found" forever), and a glob that matches fewer than two rule ids only warns (use the rule id itself for one rule). A bare level re-severs matching findings (`"off"` drops them). An assertion with a `maxCount` only gates — it never changes severity: it fails the run at its level when more matching elements are found than the budget, counting findings as reported (a finding shown as "×3 similar elements" counts 3, one per element), and findings the baseline knows are not counted. Precedence: assertions > `rules` > preset (an explicit `rules` entry wins over `renderlint:strict` for that rule). Presets: `renderlint:recommended` (today's default severities, no change), `renderlint:strict` (every finding without a `rules` entry or assertion is an error, like `failOn: "warn"`). A failed error-level budget fails the run even when `failOn` alone would pass it; a failed warn-level budget fails it under `failOn: "warn"` (`failOn: "never"` still disables the whole gate). A budget never relaxes `failOn` either way: a passing `*` warn budget under `failOn: "warn"` still fails the run on warnings. Gate results are listed under "Assertions" in the report and in `report.json` (`assertions: [{ pattern, rule, rules, level, maxCount, count, groups, passed, message }]`). In the agent hook's incremental re-check, count budgets are skipped (they would see only the re-checked routes) and checked again by the next full run. Example: [test/fixtures/budgets](https://github.com/ngocanhnckh/renderlint/tree/master/test/fixtures/budgets). |
| `ignore` | `[]` | `[{ rule?, selector?, page?, message? }]` — suppress matching findings. `selector` entries are applied in the page (element and descendants). |
| `failOn` | `"error"` | `"error"`, `"warn"` (warnings fail too) or `"never"`. |
| `stress` | `1.5` | Re-check with stressed content (longer text by this factor, long unbreakable words, bigger numbers, declared samples) and report `fragile-layout`. `false` disables. See [Content you didn't render](#content-you-didnt-render). |
| `sweep` | `true` | Also run the layout rules at 13 widths between 320 and 1920 px, plus both sides of every width breakpoint the page uses (each assigned to the nearest viewport). A list such as `[1024, 1366]` replaces the set and is used as is; `false` disables. CLI: `--sweep 1024,1366`, `--no-sweep`. |
| `sweepBreakpoints` | `true` | With `sweep: true`, also check the two widths around each breakpoint in the page's CSS media queries (`min-width`, `max-width`, `width >= …`, in `<link media>` and `<source media>` too) and in the media queries its JS passes to `matchMedia()`: `(min-width: 1024px)` adds 1023 and 1024. Container queries are not included (they depend on the container, not the viewport). `false` keeps only the 13 widths. |
| `stressData` | `true` | When a page fetched JSON, reload it once with every string in the API responses lengthened and re-check. CLI: `--no-stress-data`. |
| `states` | `[]` | UI states that don't render on load: `[{ name, page?, click?, hover?, fill?, press?, waitFor?, delay?, mock?, run? }]`. Each is checked like a page. |
| `mock` | `{}` | Serve these API responses instead of the real ones: `{ "**/api/orders*": "fixtures/orders.json" }`, `{ status, json }`, or the data itself. `delay` (ms) answers late, like a slow API: `{ "json": [...], "delay": 3000 }`. |
| `mockFrom` | `[]` | Answer the API from what the project already has: its MSW handlers (`"src/mocks/handlers.ts"`, msw 2.x; TypeScript is compiled with the project's esbuild) or a HAR recording (`"recordings/app.har"`: only its JSON responses, matched by method and URL, then without the query, then by path on any host). Explicit `mock` entries win. Data stress and state mocks apply to these responses too. With `mockFrom`, an API request none of them answers that then fails (4xx/5xx other than 401/403) is a `broken-resource` warning, so a page checked without its data is not passed silently. |
| `scan` | `true` | Static scan of source files (emoji, lorem ipsum) in `src/`, `app/`, `pages/`, `components/`… |
| `scanDirs` | auto | Directories for the static scan. |
| `contrastLevel` | `"AA"` | `"AA"` (4.5:1 / 3:1) or `"AAA"` (7:1 / 4.5:1). |
| `minTapTarget` | `24` | Minimum target size in px (WCAG 2.5.8). |
| `minFontSize` | `12` | Minimum font size in px. |
| `maxLineLength` | `120` | Max average characters per line for paragraphs. |
| `screenshots` | `true` | Write annotated screenshots to `.renderlint/screens/`. Each finding links to the first screenshot that marks it, so a viewport, sweep width or dark-mode run whose marked findings all appear on an earlier screenshot writes none. Screenshots from earlier runs are removed: those of the pages a run checks, or all of them after a full crawl. Other files in `.renderlint/` are left alone. |
| `outputDir` | `".renderlint"` | Where reports and screenshots go (CLI: `--out <dir>`). |
| `concurrency` | 3–4 | Browser contexts checked in parallel: each page × viewport × color scheme is one. Default: half the CPU cores, at least 3 and at most 4, and fewer when free memory is short (about 250 MB each, after 1 GB for the browser and the system; not on macOS). More contexts finish sooner but don't save work: on a large app, 6 took 49 s and 1.4 GB at peak, 4 took 61 s and 1.1 GB, 2 took 108 s and 660 MB, with the same CPU time and the same findings. Pages overlap: the next page starts while earlier ones are still in their stress and sweep passes. CLI: `--concurrency`. |
| `menus` | `true` | Open each menu, dropdown and popover trigger on a page (`aria-haspopup`, comboboxes, Bootstrap dropdowns, `<details>`; two of each repeated kind, at most 8 a page) and check that what opens can be seen (`popup-obscured`). Each is closed again with Escape. `false` checks only menus that are already open (in `states`, Playwright tests). |
| `loading` | `true` | Reload each page (at the first viewport) with its fetch/XHR requests held for a second, as on a slow network, and check that every area the data fills showed a loading state meanwhile (`loading-state`), and that the content doesn't jump when the data arrives (`layout-shift`). Only pages that load data in the browser; about 2–3s each. `false` (or `--no-loading`) skips it. |
| `ux` | `false` | The deep UX pass (`--ux`). On each page, every kind of button, tab, in-app link and form (filled with test data) is clicked on a fresh load, one per repeated kind, and judged: `action-feedback`, `loading-state`, `error-feedback` (its requests answered with HTTP 500), `double-submit`, `dead-control`, `ui-freeze` (500ms or more); and for the page `slow-render`, `ui-freeze`, `error-feedback` and `bfcache` (Back reloads the page instead of restoring it from the back/forward cache: reported only for the blocker a current Chrome really acts on, a page sent with `Cache-Control: no-store` that changes cookies on every view; pages whose no-store is deliberate are skipped — a password or one-time-code field, or an auth-style path (login, sign-in, account, checkout, banking); with `--cdp` to a browser started with `--disable-back-forward-cache`, which never restores, the rule stays silent rather than blame the page). Requests that change data (POST, PUT, PATCH, DELETE, form posts) are answered by renderlint with `200 {}` and never reach the server; links that look destructive (logout, delete) and "Sign out" buttons are skipped. `{ "maxActions": 12, "mutations": "mock" }`: actions per page, and `"allow"` to send writes to the server (a test backend only). Takes about 3 page loads per action. |
| `lighthouse` | `false` | The Lighthouse pass (`--lighthouse`): run [Lighthouse](https://github.com/GoogleChrome/lighthouse)'s SEO, best-practices and accessibility audits on each checked page (the pages you list plus what the crawl found, minus pages that errored, failed with HTTP ≥ 400, or that the app didn't show the role being checked — a guard's redirect, an access-denied screen) and merge the failures into the report as `lighthouse` findings (a warning each; `details.audit` names the audit, audits that name nodes get one finding per element). Needs the optional peer dependency: `npm i -D lighthouse` (without it the pass says so once and is skipped). `true` audits the categories `seo`, `best-practices` and `accessibility` — not `performance`: timings on a dev server mislead (opt in with `{ "categories": ["seo", "performance"] }`). `onlyAudits` / `skipAudits` limit or drop single audits, e.g. `{ "skipAudits": ["is-crawlable"] }`. Audits renderlint already covers better (contrast, tap targets, alt text, viewport, `lang`, font size, console errors, HTTP status, aspect ratio, accessible names) and dev-server misfires (`robots-txt`) are never duplicated. One run per page at the first viewport (mobile form factor at phone widths, desktop beyond), about 10–20 s per page — on a large crawl the pass's cost scales with the pages checked, so `maxPages` / `coverage.perRoute` cap it along with the checks. Setting `rules.lighthouse` to `"off"` skips the pass entirely; any other severity just relabels its findings. Note: with `failOn: "warn"` the run fails on them too — advisory audits such as `meta-description` and `landmark-one-main` included; skip those in `skipAudits` if they shouldn't gate the run. Signed-in pages: the cookies of the role that actually saw the page are set on the pass's own browser (roles: each page is audited as a role the app showed it to, so a denied page never reports the denial screen's findings against the real URL; with `--cdp` the pass shares the checks' browser, so the whole session carries over — and with `--cdp` plus roles every page is audited with that browser's own session, since role cookies can't be set per page on a browser renderlint doesn't own); localStorage, sessionStorage and IndexedDB don't carry, and a page the app redirects elsewhere (a sign-in guard) is skipped and logged, not reported against the URL you asked for. renderlint's request mocks (`mock`/`mockFrom`) are not applied to the pass — it talks to the real server, and when they are configured the run logs a reminder that the pass audits the unmocked page: findings there reflect the real server's responses, not the mocks. With `--cdp`, give the browser as `host:port`; websocket (`ws://…/devtools/…`) and token endpoints aren't supported. |
| `cpuThrottle` | `1` | CPU slowdown factor for the UX pass (`--ux`), applied for the whole pass — the page-load timings and every action check — on phone-width viewports (≤ 480px) only: work that takes 200ms on a laptop blocks a mid-range phone for 800ms or more. `4` matches Lighthouse's mobile preset. Off by default (`1`) to keep the current false-positive profile; `1`–`20`, `false` means off. Desktop viewports stay unthrottled. Only `ui-freeze` and `slow-render` messages say the measurement was throttled (they are the performance checks); the other UX checks run throttled too; their findings mostly don't hinge on timing, though one that watches the first second after a click (`action-feedback`) can fire under a heavy throttle on a page that only just responds in time unthrottled. Not available when the browser is shared over CDP (`cdp`, `RENDERLINT_CDP`) or on non-Chromium browsers: the checks then run unthrottled, with a one-time note in the log. CLI: `--cpu-throttle <rate>` (needs `--ux`). |
| `cdp` | – | Use a Chromium that is already running, over CDP (`"http://chrome:9222"`), instead of launching one: for containers with no browser of their own. CLI: `--cdp`, or `RENDERLINT_CDP`. See [a shared browser](integrations.md#a-shared-browser-over-cdp). |
| `dedupe` | `true` | A page that renders exactly like one checked before (same DOM, text, form values, element boxes, canvas pixels and loaded resources, at the same viewport and color scheme: SPA fallbacks, `/` and `/index.html`, duplicate URLs) gets the first page's contrast, dropdown, stress, sweep and data-stress findings instead of running those checks again; its own load, analysis, focus check and screenshot still run. `"template"` also checks pages that share an earlier page's skeleton (tags and classes, ignoring text and the number of repeated siblings: blog posts, product pages) with the base checks only, without stress, sweep or data stress: faster on large sites, but a per-page defect that only shows at a sweep width or with stressed content is then missed. `false` checks every page fully. CLI: `--dedupe template`, `--dedupe off`. |
| `autoScroll` | `true` | Scroll through the page first (lazy content, reveal animations). |
| `reducedMotion` | `true` | Emulate `prefers-reduced-motion: reduce`. |
| `waitFor` | — | CSS selector to wait for before checking. |
| `delay` | `0` | Extra milliseconds to wait after load. |
| `timeout` | `30000` | Navigation timeout (ms). |
| `serverTimeout` | `120000` | How long to wait for `serve` to come up (ms). |
| `maxScreenshotHeight` | `12000` | Pages taller than this are only contrast-checked down to this height. |
| `beforeCheck` | — | JS config only: `async (page, { viewport, scheme }) => {}` — log in, open a menu, set state. `page` is a Playwright page. |
| `auth` | — | Pages behind a login. `{ storage: { sessionStorage, localStorage, cookies } }` sets the token the route guard reads (frontend only, with `mock` for the API); `{ login: "/login", user: "${RENDERLINT_USER}", password: "${RENDERLINT_PASSWORD}" }` logs in once; `{ run: async (page) => {} }` (JS config) for SSO. With `roles`, the settings every role shares. A password or real-looking token written out in the config file (not `${ENV}`) gets a warning. See [authentication](authentication.md). |
| `roles` | — | Check every page as each role, all roles at once: `{ "admin": { "storage"?, "login"?, …, "mock"?, "pages"?, "deny"? }, "viewer": { … } }`. A role's sign-in settings go over the top-level `auth` (none: the top-level `auth`; `"auth": null`: signed out); its `mock` goes over the top-level `mock`, in the browser and on the server; `pages` are pages it must see (checked as that role, an error when not shown); `deny` lists paths it is not meant to see (`["/admin/**"]`). Pages are reported as `/admin [role: admin]`, and the report shows a route × role table. A page one role sees and another doesn't is `page-not-shown`. `auth: { roles: … }` is accepted too. See [roles](roles-and-coverage.md). |
| `serverMock` | `true` | When renderlint starts the server (`serve`, or the `dev` script), `mock` (and each role's and state's) also answers the requests the server makes (SSR: server components, loaders, `getServerSideProps`, Nuxt server routes), through a preload that only runs in the server renderlint starts and only answers requests to a loopback host. `false`: browser only. |
| `contextOptions` | — | Extra Playwright browser-context options (e.g. `locale`, `storageState`). |

## Content you didn't render

Most layout bugs show up with content nobody had on screen during development: a customer name twice as long, an email with no spaces, a balance with seven digits, an empty or failed API call, a dialog that only opens on click, a width between the breakpoints. renderlint generates those cases itself.

| Check | What changes | Reported as |
|---|---|---|
| Responsive sweep | Width set to 320, 360, 414, 480, 600, 720, 900, 1024, 1100, 1366, 1440, 1536, 1920 px and to both sides of each breakpoint the page uses (`max-width: 900px` → 900 and 901); layout rules re-run at each | The normal rule (error/warn), labelled `@1024px`, with its own screenshot (unless all its errors are already on an earlier one) |
| `longer` | Every text node gets `stress`× more words | `fragile-layout` (warn) |
| `long-words` | Emails, URLs, domains and IDs become 36+ character unbreakable tokens | `fragile-layout` (warn) |
| `big-numbers` | Numbers (KPIs, prices, counters) get three more digits, `12,400` → `12,400,000` | `fragile-layout` (warn) |
| `declared` | Elements with `data-renderlint-sample` / `data-renderlint-maxlength` get that content | `fragile-layout` (**error**: you declared it can happen) |
| Data stress | The page is reloaded with longer strings in every JSON response from `fetch`/XHR (names, titles, emails; ids, enums, URLs and dates are left alone) | `fragile-layout` (warn) |
| `states` / `mock` | Clicks, hovers, form input, or substituted API responses before checking | All rules, on a page labelled `path [state: name]` |

In dark mode the stress passes (not the sweep, which runs in light mode only) are skipped when they provably can't find anything new: every `prefers-color-scheme` rule only sets colors, backgrounds, shadows, outlines or custom properties holding colors, and the page has the same DOM, boxes and color opacities as in light mode. The light-mode `fragile-layout` findings are then reported for dark mode too.

### Declare your worst case

When you know a field's limit, say so in the markup. The attribute is inert in production.

```html
<h3 data-renderlint-maxlength="60">{project.name}</h3>
<span data-renderlint-sample="Aleksandra Wiśniewska-Kowalczyk">{user.name}</span>
```

### States and mocks

```js
// renderlint.config.mjs
export default {
  serve: 'npm run dev',
  states: [
    { name: 'user menu', page: '/', click: '[aria-label="Account"]', waitFor: '[role=menu]' },
    { name: 'new invoice dialog', page: '/invoices', click: 'text=New invoice', waitFor: '[role=dialog]' },
    { name: 'search filled', page: '/customers', fill: { 'input[type=search]': 'nonexistent customer' } },
    { name: 'empty inbox', page: '/inbox', mock: { '**/api/messages*': [] } },
    { name: 'orders error', page: '/orders', mock: { '**/api/orders*': { status: 500, json: { error: 'Internal error' } } } },
  ],
  mock: { '**/api/me': 'fixtures/me.json' },
};
```

A state without `page` uses the first entry page. `run: async (page) => {}` (JS config) handles anything else.

When a dialog is open (`aria-modal="true"`, or a `<dialog>` opened with `showModal()`), only the dialog is checked: the page behind it is inert and dimmed by the backdrop on purpose.

If your end-to-end tests already open these states, let them do it instead: see [Playwright](playwright.md). For API data the project already has, see `mockFrom` above:

```json
{ "mockFrom": ["src/mocks/handlers.ts"] }
```

## Example: authenticated dashboard

Frontend only: the token the route guard reads, and the API served from fixtures. No backend or credentials needed. More options in [authentication](authentication.md).

```json
{
  "serve": "npm start",
  "pages": ["/dashboard", "/settings"],
  "auth": { "storage": { "sessionStorage": { "auth.token": "test-token" } } },
  "mock": { "**/api/me": "fixtures/me.json", "**/api/projects*": "fixtures/projects.json" }
}
```

## Example: strict

```json
{ "failOn": "warn", "contrastLevel": "AAA", "minTapTarget": 44, "rules": { "focus-indicator": "error", "tap-target": "error" } }
```
