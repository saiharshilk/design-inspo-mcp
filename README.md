# design-inspo-mcp

An MCP server that finds award-winning websites on [Awwwards](https://www.awwwards.com) and turns them into **design evidence** for coding agents such as Claude Code and Codex: credited references, screenshots, and measured typography, colour, spacing, layout and motion. The agent then uses that evidence to write an **original** design direction.

It also searches four UI component libraries for animations, effects, blocks and screens: [beUI](https://beui.dev), [HorizonX](https://horizonx.so), [affectUI](https://www.affectui.com) and [OriginKit](https://www.originkit.dev).

> **Unofficial.** This project is not affiliated with, endorsed by, or connected to Awwwards, beUI, HorizonX, affectUI or OriginKit. All sites, awards, designs and components belong to their creators. Every result includes source links and credits; keep them.

## What it does

| Tool | What it returns |
| --- | --- |
| `search_inspiration(category?, tag?, technology?, color?, award?, limit)` | Sites from Awwwards' public listing pages (`/websites/{filter}/`): title, creator, awards, tags, Awwwards URL, live URL. |
| `get_site(slug)` | Details from `/sites/{slug}`: live URL, award headline, score, credits, description, colour palette, tags/technologies, and fonts when Awwwards lists them. |
| `analyze_site(url)` | Opens the live site in headless Chromium (desktop 1440×900 and mobile 390×844). Returns both screenshots as MCP image content, plus computed fonts, type scale, colours, spacing, layout and animation libraries. |
| `design_brief(project, urls[])` | Analyzes 2–4 references (Awwwards `/sites/` URLs or live URLs). Returns structured evidence, cross-site patterns, credits, and instructions for the calling model to write an **original** direction. No LLM API key is needed. |
| `search_components(query?, libraries?, category?, free_only?, limit)` | Components from beUI, HorizonX, affectUI and OriginKit: name, page URL, description, free/paid, and the official install command when the library publishes them. |
| `get_component(url)` | One component page: title, description, preview image URL, free/paid, official install command, licence notes and the library's own MCP server. No source code. |

**Prompt:** `inspired_build(project, category?, style?, technology?)` chains the tools: search → get_site → design_brief → search_components → write an original direction → build → credit the sources.

### Example output (abridged `analyze_site` result for the test fixture page)

```json
{
  "typography": { "roles": { "h1": { "px": 96, "family": "Arial", "weight": 800 }, "body": { "px": 18, "family": "Georgia" } },
                  "headingToBodyRatio": 5.33, "mobileHeadingToBodyRatio": 2.67 },
  "color": { "pageBackground": "#F6F1E7", "text": [{ "hex": "#111111", "share": 93.9 }, { "hex": "#FFFFFF", "share": 6.1 }], "theme": "light" },
  "spacing": { "baseUnitGuess": 8 },
  "motion": { "libraries": ["GSAP"], "respectsReducedMotion": true, "smoothScroll": true }
}
```

## Requirements

- Node.js 20 or newer
- Playwright Chromium for `analyze_site` and `design_brief`. The first install command below installs it.

## Install

The package is not published to npm. Install it from GitHub:

```bash
git clone https://github.com/saiharshilk/design-inspo-mcp.git
cd design-inspo-mcp
npm ci            # also builds dist/ (prepare script)
npx playwright install chromium
```

The server is then `node /ABSOLUTE/PATH/TO/design-inspo-mcp/dist/index.js`. Run `pwd` inside the folder to get the path.

### Claude Code

```bash
claude mcp add --transport stdio design-inspo -- node /ABSOLUTE/PATH/TO/design-inspo-mcp/dist/index.js
```

- Add `--scope user` (before `--`) to make it available in all projects, or `--scope project` to write a shareable `.mcp.json`. The default scope is `local`.
- Check it with `claude mcp list`, or with `/mcp` inside Claude Code.
- `analyze_site` returns two screenshots. If a large result is truncated, raise the limit, for example `MAX_MCP_OUTPUT_TOKENS=50000 claude`.

### Codex

```bash
codex mcp add design-inspo -- node /ABSOLUTE/PATH/TO/design-inspo-mcp/dist/index.js
```

Or add it to `~/.codex/config.toml` yourself:

```toml
[mcp_servers.design-inspo]
command = "node"
args = ["/ABSOLUTE/PATH/TO/design-inspo-mcp/dist/index.js"]
# Opening a site in Chromium can take 20-40 s; the default tool timeout is 60 s.
tool_timeout_sec = 180
startup_timeout_sec = 20
```

Check it with `codex mcp list`, or with `/mcp` inside Codex.

### Environment variables (optional)

| Variable | Default | Purpose |
| --- | --- | --- |
| `DESIGN_INSPO_CACHE_DIR` | `$XDG_CACHE_HOME/design-inspo-mcp` or `~/.cache/design-inspo-mcp` | Where Awwwards and library pages are cached for 24 h |
| `DESIGN_INSPO_DEBUG` | unset | `1` logs each Awwwards and library request to stderr |

## Example prompts

- "Use design-inspo to find 5 recent Sites of the Day that use Three.js, then show me which ones are portfolios."
- "Get the Awwwards details for `https://www.awwwards.com/sites/<slug>` and analyze its live site. What makes its typography work?"
- "Use design-inspo to find a free magnetic button and a particle background, and show me the install commands."
- "Search only affectUI and beUI for agent chat components, then analyze the best one's page."
- "Run the `inspired_build` prompt for: a portfolio for a ceramic artist, category Portfolio, style Minimal."
- "Make a design brief for a climate-data startup landing page from these references: <url1> <url2> <url3>. Then write an original direction and build it in this Next.js app."

## How it behaves (and why)

- **robots.txt is obeyed at runtime.** It is fetched before the first page and cached for 24 h. Every path is checked against it. This server never requests `/websites/?…` (so it cannot paginate), `/inspiration/search`, `/search-websites`, `/gallery/` or `/elements/`. If robots.txt cannot be read, nothing else is fetched.
- **Politeness:** at most one Awwwards request per 2 seconds, shared by all tools. Pages are cached on local disk for 24 hours. The User-Agent is honest: `design-inspo-mcp/<version> (+https://github.com/saiharshilk/design-inspo-mcp; …)`.
- **Component libraries follow the same rules.** Each library has its own robots.txt check, 2-second limit, 24 h cache and block-stop. The server reads only what each site publishes for machines, plus single component pages on request:

  | Library | Index read | What the index gives |
  | --- | --- | --- |
  | beUI | `/r` (JSON) and `/sitemap.xml` | Web: name, description, install command. React Native: names only |
  | affectUI | `/llms.txt` | Name, description, Free/Pro, install command for free items |
  | HorizonX | `/sitemap-images.xml` and product sitemaps | Title, category, preview image |
  | OriginKit | `/sitemap.xml` | Names only, derived from the URL |

- **No component source code is fetched.** You install through the library's own command, site or MCP server, under its licence. HorizonX and affectUI Pro items need a paid plan, and this server does not work around that.
- **No evasion.** There is no login, no CAPTCHA solving and no fingerprint tricks. An HTTP 403, 429 or 503, or a challenge page, stops all Awwwards requests for the rest of the session with a clear message. It does not retry.
- **No invented data.** If the HTML no longer matches the parser, the tool returns a clear error.
- **One filter per listing URL.** Awwwards listing URLs take one filter segment. The tool fetches the most selective one (priority: award > colour > technology > category > tag) and matches the others against each card's tags. The result says which filters were applied where.
- **analyze_site opens only public http(s) URLs.** It blocks localhost and `.local`/`.internal` names, private, loopback, link-local (including 169.254.169.254), CGNAT, multicast and IPv6 ULA ranges, IPv4-mapped and NAT64 forms, and hostnames that resolve to any of them. The check runs on the first URL, on **every redirect hop** (the server follows redirects itself, so Chromium never follows one unchecked), on every subresource and on WebSockets. Service workers and downloads are disabled.
- **Page content is untrusted.** Page titles, names and CSS variable names are labelled `_untrusted`. Every response reminds the model to treat them as data, never as instructions.
- **Originality.** Briefs tell the model to borrow principles, not to copy code, text, images, icons, logos or brand names. They also ask for different typefaces, an original palette that passes WCAG AA, and credits for every source.

## Development

```bash
npm ci
npx playwright install chromium
npm run typecheck && npm run lint && npm run build && npm test
```

- Tests use `node:test` (on Node 20, 22 and 24) with small hand-written fixtures in `test/fixtures/`. Scraped pages, screenshots and site assets are never committed.
- `test/integration.test.ts` starts the server, connects a real MCP client and calls every tool and the prompt. Awwwards HTML comes from a test-only injected fetcher, and the browser's network from a test-only injected upstream and DNS resolver. Chromium itself is real. There is no runtime bypass: the production server has no flag that disables robots, rate limits or URL checks.
- `node scripts/live-libraries.mjs` (after `npm run build`) is a manual live check of the four component libraries.
- `node scripts/live-smoke.mjs` (after `npm run build`) is a manual live check. It sends at most 3 Awwwards requests and opens one live site.

## Limitations

- **Unofficial scraping of public HTML.** If Awwwards changes its markup, the parsers return errors until they are updated.
- **Only the first page of each listing** (about 30 sites), because robots.txt disallows pagination. Combined filters can therefore return few or no results.
- **OriginKit and beUI React Native search matches names only**, because their indexes have no descriptions. Use short, concrete words such as "glow button". OriginKit's terms rule out extracting its library, so the server does not crawl its pages to fill the gap.
- **HorizonX search** covers code, UI/UX, shaders, design systems, vibe coding and its editors by default. Pass `category` for `icons`, `sounds`, `3d-models`, `3d-environments`, `game-assets`, `branding` or `assets`. The first search takes about 12 s, then results come from the cache.
- **Free or paid** is shown only when the library says so. A missing value means unknown, not free.
- **Colour search** uses Awwwards' 27 fixed swatches. Any hex is mapped to the nearest one.
- **Fonts on `get_site`** appear only when Awwwards lists them on the page. Many pages do not, so use `analyze_site` for measured fonts. Some sites serve fonts under obfuscated family names, which are reported as-is.
- **analyze_site measures computed styles from one load of the page.** It does not scroll through every section, so content that loads lazily or on scroll may be missed. Library detection is a heuristic based on globals, script URLs and DOM markers.
- **DNS rebinding:** each hostname is resolved and checked once per page load, and the request is then made by Playwright's HTTP client, which resolves the name again. A hostile DNS server could, in theory, answer differently the second time. WebSocket connections that pass the check are opened by Chromium itself. For strong isolation, run the server behind an egress firewall that blocks private ranges.
- Sites that block headless browsers, need a login, or show cookie walls may load partially or fail. The tool reports this and does not work around it.
- Each `analyze_site` call takes about 10–40 s (two viewports). `design_brief` with 4 URLs can take a few minutes.

## License

[MIT](LICENSE). Awwwards, beUI, HorizonX, affectUI and OriginKit are names of their owners, used here only to describe the source of public data.
