# Decisions

Defaults chosen while building this unattended (2026-12-24), with the reason for each.

## Scope and data source

1. **HTML inspected before writing parsers.** I fetched robots.txt, `/websites/`, `/websites/sites_of_the_day/` and one `/sites/{slug}` page (5 requests, at least 2-3 s apart, honest User-Agent). Then I wrote the parsers against that markup and checked them on those pages. The pages were kept only in a temporary scratch folder and never committed. The test fixtures are small hand-written HTML files that copy the structure only.
2. **Listing parser** reads each `li.js-collectable` card. It takes the slug, title, tags and date from the card's JSON `data-collectable-model-value`, the creator from `.avatar-name__title`, awards from the `.card-site__awards` tooltips, and the live URL from the first http(s) `a.figure-rollover__bt`. Cards whose model `type` is not `submission` (for example banners) are skipped.
3. **One filter per listing URL.** Awwwards only links single-segment filter URLs (`/websites/{filter}/`), and robots.txt disallows `/websites/?`. The tool fetches one path, chosen by the priority award > colour > technology > category > tag (most selective first). It matches the remaining category/tag/technology filters against card tags, and reports which filters were applied where. Colour can only be applied through the path, so when an award is also given, colour is ignored and the result says so.
4. **Award values** come from Awwwards' filter menu: `sotd` → `sites_of_the_day`, `sotm`, `soty`, `developer`, `honorable`, `nominee` → `nominees`.
5. **Colours** map to the nearest of the 27 swatches in Awwwards' colour filter (weighted RGB distance). Simple names such as "blue" are accepted.
6. **No pagination.** It would need `/websites/?page=N`, which robots.txt disallows. `limit` is capped at 30, about one page.

## Politeness and safety

7. **robots.txt is evaluated at runtime** with RFC 9309 semantics: most specific user-agent group, longest match, Allow wins ties, `*` and `$` supported. The product token `design-inspo-mcp` is matched, so today the `*` group applies. If robots.txt fails to load (anything other than 200/404/410), the client refuses to fetch other pages. A redirect to a disallowed path is refused too.
8. **Rate limit:** one shared `RateLimiter` serialises every Awwwards request, 2,000 ms apart, robots.txt included. Cache hits do not use a slot.
9. **Cache:** one JSON file per URL (sha256 file name) in `~/.cache/design-inspo-mcp` (or `$XDG_CACHE_HOME`, or `DESIGN_INSPO_CACHE_DIR`), 24 h TTL. Only HTTP 200 bodies are cached. Writes are atomic (write to a temp file, then rename).
10. **Block handling:** HTTP 403, 429 or 503, or a small page with challenge markers, trips a session-wide stop. Later calls fail immediately without a request. It never retries, solves CAPTCHAs or changes identity.
11. **User-Agent** for Awwwards: `design-inspo-mcp/0.1.0 (+https://github.com/saiharshilk/design-inspo-mcp; design inspiration MCP server)`. For live sites, the browser uses a normal Chrome/Safari UA string with that same token appended, so sites see who is visiting without the request looking like an unknown bot.
12. **URL guard:** only http/https, no credentials, no `localhost`, `*.local`, `*.internal`, `*.lan`, `*.home.arpa`, `*.corp`, or single-label hosts. Every resolved IP must be in ipaddr.js range `unicast`, which excludes private, loopback, link-local, CGNAT, multicast, reserved, ULA, IPv4-mapped, NAT64, 6to4 and Teredo. The WHATWG URL parser normalises numeric forms such as `2130706433` and `0x7f000001` first.
13. **Redirects are followed by the server, never by Chromium.** The integration test showed that a 3xx fulfilled through `route.fulfill` is followed natively by Chromium without passing through the route handler again. So the handler now follows each hop itself through Playwright's request API with `maxRedirects: 0`, checks every hop, and hands the browser only final responses. The main document's redirect chain is resolved before `page.goto`, so the page gets the correct base URL. Service workers are blocked so every request passes the handler. WebSockets are checked through `routeWebSocket`.
14. **Untrusted page text:** the analyzer returns no body text, only a title clipped to 120 characters with control characters removed. Page-derived strings carry an `_untrusted` suffix or are listed in `untrustedFields`. Every result includes a note telling the model to treat them as data.

## Analysis

15. **Viewports:** desktop 1440×900 @1x, mobile 390×844 @2x with touch. Screenshots cover the viewport only (not full page), as JPEG at quality 60/55 and CSS-pixel scale, to keep MCP results small. They are returned inline and never written to disk. Measurements run before the screenshot. During the first live run, a WebGL-heavy Site of the Day took about 20 s per device-scale screenshot and hit the timeout. The same page took 2–4 s at CSS scale. A screenshot that still fails within 30 s is reported as "screenshot unavailable" and the measurements are still returned. After `load`, the analyzer waits for network idle (at most 12 s) and then 3 s more. During the live run, a 2.5 s wait captured a preloader ("090 %") instead of the page.
16. **Measurements** come from computed styles of up to 4,000 visible elements: font share weighted by text length, type scale, role samples (h1/h2/h3/p/a/button/nav), text and background colours weighted by text length and area, `:root` colour variables from same-origin stylesheets, spacing frequencies with a base-unit guess (4/5/6/8/10 when ≥70% of common values divide evenly), grid/flex counts, max-widths, radii, shadows, sticky/fixed elements, transitions, keyframes, `prefers-reduced-motion` rules, canvases and videos. Library detection uses globals, script URLs and DOM markers.
17. **WebGL is not claimed.** The analyzer reports `largeCanvases` (canvases covering ≥30% of the viewport) instead of guessing whether a canvas uses WebGL.
18. **design_brief** analyses references one at a time in one shared browser. A failing reference is reported in `failures` and does not abort the brief, unless every reference fails. Cross-site patterns are computed deterministically (themes, libraries, base units, median heading/body ratio). The tool does not write the direction itself: it returns instructions so the calling model writes it, so no LLM key is needed.

## Tooling

19. **No cheerio.** cheerio 1.2.0 pulls in parse5 7, domutils 3 and css-select 5, which have open (mostly DoS) advisories. npm overrides to patched majors break cheerio. The parsers therefore use `parse5@8.1.1` (patched) with about 80 lines of DOM helpers in `src/html.ts`. Runtime `npm audit`: 0 vulnerabilities.
20. **No vitest.** vitest 3.x has open advisories and vitest 5 needs Node ≥ 22.12, while this server targets Node 20+. Tests use the built-in `node:test` on tsc-compiled output (`build-test/`), run by `scripts/run-tests.mjs` with explicit file paths, which behaves the same on Node 20, 22 and 24. Full `npm audit`: 0 vulnerabilities.
21. **TypeScript 5.9.3**, not 7.x: typescript-eslint 8.77 supports TypeScript below 6.1. ESLint 9 with flat config.
22. **CI** runs typecheck, lint, build and tests on Node 20, 22 and 24, installing Chromium with `playwright install --with-deps chromium`.
23. **Distribution:** not published to npm (per instructions). The README documents clone → `npm ci` (the `prepare` script builds) → `npx playwright install chromium` → `claude mcp add` / `codex mcp add` with the absolute path to `dist/index.js`.
24. **Codex timeouts:** the README suggests `tool_timeout_sec = 180`, because two Chromium page loads can exceed Codex's 60 s default.

## Publishing

25. **Commit identity:** the local git config held a personal email address. To keep it out of a public history, this repo uses a repo-local GitHub noreply address (`<id>+saiharshilk@users.noreply.github.com`). Global git config was not changed.
26. **Repository:** `saiharshilk/design-inspo-mcp` (the name was free), public, MIT.

## Component libraries (0.2.0, 2026-12-26)

27. **Separate tools.** beUI, HorizonX, affectUI and OriginKit list components, not award-winning sites, so they get `search_components` and `get_component` instead of being mixed into `search_inspiration`. The `inspired_build` prompt uses both.
28. **Machine-readable indexes only.** beUI's `/r` and sitemap, affectUI's `llms.txt`, HorizonX's sitemaps, OriginKit's sitemap. These are published for tools, are far smaller than crawling pages, and are less likely to break.
29. **OriginKit is limited to its sitemap** plus one page's metadata on request. Its terms forbid to "scrape, bulk-download, or systematically extract the library outside the intended interfaces", and its robots.txt carries `Content-Signal: search=yes,ai-train=no,use=reference`. So the server returns links and short descriptions, and does not read its category pages.
30. **HorizonX:** its terms bar automated collection of paid content but allow visits to public pages. Only public titles, categories and links are read.
31. **No source code.** Results give the official install command (beUI, free affectUI items) or point to the library's page and MCP server. Install slugs are checked against a strict pattern before they go into a command. When one beUI page has several variants, all their commands are listed instead of guessing one.
32. **One client per site.** `src/siteClient.ts` holds the robots, rate-limit, cache and block-stop logic that was in the Awwwards client. Libraries are read in parallel, each at most once per 2 s. The response cap went from 5 to 10 MB because HorizonX's image sitemap is about 3 MB.
33. **Results alternate between libraries**, so one with richer descriptions does not push out the others. If one library fails, the rest are still returned and the failure is listed.
34. **`analyze_site` and `design_brief`** also check these libraries' robots.txt before opening their pages.
