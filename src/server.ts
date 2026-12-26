import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";
import { Analyzer, type SiteAnalysis } from "./analyze/analyzer.js";
import { AWWWARDS_ORIGIN, AwwwardsClient } from "./awwwards/client.js";
import { AWARD_KEYS, AWARDS, planListing, slugify, type AwardKey } from "./awwwards/filters.js";
import { parseListing, parseSite, type SiteDetails } from "./awwwards/parsers.js";
import { UserFacingError } from "./errors.js";
import { LIBRARY_KEYS, interleave, matchesCategory, rankEntries, type CatalogEntry, type LibraryKey } from "./libraries/catalog.js";
import { LIBRARIES, Libraries } from "./libraries/library.js";
import {
  COMPONENT_NOTE,
  DISCLAIMER,
  ORIGINALITY_RULES,
  UNTRUSTED_NOTE,
  briefInstructions,
  crossSitePatterns,
  summarizeAnalysis,
} from "./evidence.js";
import { checkUrlShape } from "./security/urlGuard.js";
import { NAME, VERSION } from "./version.js";

export interface ServerDeps {
  client?: AwwwardsClient;
  analyzer?: Analyzer;
  libraries?: Libraries;
}

const json = (v: unknown) => JSON.stringify(v, null, 2);

function errorResult(e: unknown): CallToolResult {
  const msg =
    e instanceof UserFacingError
      ? e.message
      : `Unexpected error: ${(e as Error)?.message ?? String(e)}`;
  return { isError: true, content: [{ type: "text", text: msg }] };
}

async function safe(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return errorResult(e);
  }
}

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

/** Accepts "foo-bar" or "https://www.awwwards.com/sites/foo-bar". */
export function toSlug(input: string): string {
  const s = input.trim();
  const m = /^https?:\/\/(?:www\.)?awwwards\.com\/sites\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(s);
  const slug = m ? decodeURIComponent(m[1]!) : s;
  if (!SLUG_RE.test(slug)) throw new UserFacingError(`"${input}" is not a valid Awwwards site slug.`);
  return slug;
}

function isAwwwardsSiteUrl(u: string): boolean {
  return /^https?:\/\/(?:www\.)?awwwards\.com\/sites\//i.test(u.trim());
}

export function createServer(deps: ServerDeps = {}): { server: McpServer; close: () => Promise<void> } {
  const client = deps.client ?? new AwwwardsClient();
  const analyzer = deps.analyzer ?? new Analyzer();
  const libraries = deps.libraries ?? new Libraries();
  const server = new McpServer(
    { name: NAME, version: VERSION },
    {
      instructions:
        "Finds award-winning sites on Awwwards and measures live sites for design evidence. " +
        "Use search_inspiration -> get_site -> analyze_site or design_brief. " +
        "For UI components, animations, shaders and blocks from beUI, HorizonX, affectUI and OriginKit, " +
        "use search_components -> get_component. " +
        UNTRUSTED_NOTE +
        " " +
        ORIGINALITY_RULES[0],
    },
  );

  async function fetchSite(slug: string): Promise<SiteDetails> {
    const page = await client.getPage(`/sites/${encodeURIComponent(slug)}`);
    return parseSite(page.html, slug, page.url);
  }

  // 1. search_inspiration ------------------------------------------------------
  server.registerTool(
    "search_inspiration",
    {
      title: "Search Awwwards inspiration",
      description:
        "List award-winning websites from Awwwards' public listing pages (/websites/{filter}/). " +
        "Returns title, creator, awards, tags, Awwwards URL and live URL. Awwwards URLs take one filter, " +
        "so one filter picks the page (priority: award > color > technology > category > tag) and the others " +
        "are matched against each card's tags. Only the first page (about 30 sites) is available because " +
        "robots.txt disallows pagination.",
      inputSchema: {
        category: z.string().max(60).optional().describe('e.g. "Portfolio", "Architecture", "E-commerce", "Fashion"'),
        tag: z.string().max(60).optional().describe('e.g. "Minimal", "Typography", "Animation", "Scrolling", "3D"'),
        technology: z.string().max(60).optional().describe('e.g. "GSAP", "Three.js", "WebGL", "Webflow", "Next.js"'),
        color: z.string().max(30).optional().describe('hex (#1981C8) or name (blue); mapped to the nearest Awwwards colour swatch'),
        award: z.enum(AWARD_KEYS as [AwardKey, ...AwardKey[]]).optional().describe("sotd, sotm, soty, developer, honorable, nominee"),
        limit: z.number().int().min(1).max(30).default(10),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) =>
      safe(async () => {
        const plan = planListing(args);
        const page = await client.getPage(plan.path);
        let items = parseListing(page.html, page.url);
        const scanned = items.length;
        if (scanned === 0) {
          throw new UserFacingError(
            `Awwwards returned no sites for ${page.url}. The filter may not exist; check the spelling ` +
              `(e.g. category "Portfolio", technology "Three.js").`,
          );
        }
        for (const f of plan.clientFilters) {
          const want = slugify(f.value);
          items = items.filter((it) => it.tags.some((t) => slugify(t) === want));
        }
        const results = items.slice(0, args.limit);
        const out = {
          source: page.url,
          appliedOnAwwwards: plan.pathFilter,
          appliedLocally: plan.clientFilters.map((f) => `${f.kind}=${f.value}`),
          colorSwatch: plan.color ? `#${plan.color}` : undefined,
          ignoredFilters: plan.ignored,
          scannedOnPage: scanned,
          returned: results.length,
          fromCache: page.fromCache,
          results,
          note:
            results.length === 0
              ? `None of the ${scanned} sites on ${page.url} matched ${plan.clientFilters.map((f) => `${f.kind}=${f.value}`).join(", ")}. Try fewer filters.`
              : "Next: call get_site(slug) for details, or analyze_site(liveUrl) to measure the live design.",
          credit: DISCLAIMER,
        };
        return { content: [{ type: "text", text: json(out) }] };
      }),
  );

  // 2. get_site ----------------------------------------------------------------
  server.registerTool(
    "get_site",
    {
      title: "Get Awwwards site details",
      description:
        "Details for one site from awwwards.com/sites/{slug}: live URL, award headline, score, credits, " +
        "description, colour palette, tags/technologies and fonts when Awwwards lists them.",
      inputSchema: {
        slug: z.string().min(1).max(200).describe('Awwwards slug like "surya-aditya-2" or the full https://www.awwwards.com/sites/... URL'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slug }) =>
      safe(async () => {
        const s = toSlug(slug);
        const site = await fetchSite(s);
        return {
          content: [
            {
              type: "text",
              text: json({ ...site, untrustedFields: ["title", "description", "credits[].name"], note: UNTRUSTED_NOTE, credit: DISCLAIMER }),
            },
          ],
        };
      }),
  );

  // 3. analyze_site ------------------------------------------------------------
  server.registerTool(
    "analyze_site",
    {
      title: "Analyze a live site's design",
      description:
        "Open a public http(s) URL in headless Chromium (desktop 1440x900 and mobile 390x844). Returns both " +
        "viewport screenshots as JPEG images plus measured fonts, type scale, colours, spacing, layout and animation libraries. " +
        "Localhost, private, link-local and other non-public addresses are refused, including after redirects.",
      inputSchema: {
        url: z.string().min(8).max(2048).describe("Public http(s) URL of the live site (not the Awwwards page)"),
        include_screenshots: z.boolean().default(true),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, include_screenshots }) =>
      safe(async () => {
        if (isAwwwardsSiteUrl(url)) {
          throw new UserFacingError(
            "That is an Awwwards page. Call get_site first and pass its liveUrl to analyze_site.",
          );
        }
        checkUrlShape(url);
        await libraries.assertRobotsAllow(url);
        const a = await analyzer.analyze(url);
        const summary = summarizeAnalysis(a);
        const content: CallToolResult["content"] = [
          { type: "text", text: json({ ...summary, note: UNTRUSTED_NOTE, originality: ORIGINALITY_RULES }) },
        ];
        if (include_screenshots) {
          for (const [label, v] of [
            ["Desktop screenshot (1440x900 viewport)", a.desktop],
            ["Mobile screenshot (390x844 viewport)", a.mobile],
          ] as const) {
            if (v.screenshot) {
              content.push({ type: "text", text: `${label} of ${a.finalUrl}:` });
              content.push({ type: "image", data: v.screenshot.base64, mimeType: v.screenshot.mimeType });
            } else {
              content.push({ type: "text", text: `${label}: ${v.screenshotError ?? "unavailable"}` });
            }
          }
        }
        return { content };
      }),
  );

  // 4. design_brief ------------------------------------------------------------
  server.registerTool(
    "design_brief",
    {
      title: "Design brief from references",
      description:
        "Analyze 2-4 reference sites (Awwwards /sites/ URLs or live URLs) and return structured evidence, " +
        "cross-site patterns, sources/credits and instructions for you (the calling model) to write an ORIGINAL " +
        "design direction. No LLM API key is used; you write the direction.",
      inputSchema: {
        project: z.string().min(3).max(600).describe("What you are building, for whom, and any constraints"),
        urls: z.array(z.string().min(8).max(2048)).min(2).max(4),
        include_screenshots: z.boolean().default(true).describe("Attach each reference's desktop screenshot"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ project, urls, include_screenshots }) =>
      safe(async () => {
        const references: Record<string, unknown>[] = [];
        const summaries = [];
        const images: CallToolResult["content"] = [];
        const failures: { input: string; error: string }[] = [];
        for (const input of urls) {
          try {
            let site: SiteDetails | undefined;
            let live = input;
            if (isAwwwardsSiteUrl(input)) {
              site = await fetchSite(toSlug(input));
              if (!site.liveUrl) throw new UserFacingError(`Awwwards page ${input} has no live URL.`);
              live = site.liveUrl;
            }
            checkUrlShape(live);
            await libraries.assertRobotsAllow(live);
            const a: SiteAnalysis = await analyzer.analyze(live);
            const summary = summarizeAnalysis(a);
            summaries.push(summary);
            references.push({
              source: {
                awwwardsUrl: site?.awwwardsUrl,
                liveUrl: a.finalUrl,
                title_untrusted: site?.title ?? summary.pageTitle_untrusted,
                creators_untrusted: site?.credits.map((c) => c.name),
                award: site?.awardHeadline,
                awwwardsPalette: site?.palette,
                awwwardsTags: site?.tags.map((t) => t.name),
              },
              evidence: summary,
            });
            if (include_screenshots && a.desktop.screenshot) {
              images.push({ type: "text", text: `Reference ${references.length} desktop screenshot: ${a.finalUrl}` });
              images.push({ type: "image", data: a.desktop.screenshot.base64, mimeType: "image/jpeg" });
            }
          } catch (e) {
            failures.push({ input, error: e instanceof UserFacingError ? e.message : (e as Error).message });
          }
        }
        if (summaries.length === 0) {
          throw new UserFacingError(
            `Could not analyze any reference: ${failures.map((f) => `${f.input}: ${f.error}`).join(" | ")}`,
          );
        }
        const out = {
          project_untrusted: project,
          references,
          failures,
          patterns: crossSitePatterns(summaries),
          originality: ORIGINALITY_RULES,
          credit: DISCLAIMER,
        };
        return {
          content: [
            { type: "text", text: json(out) },
            ...images,
            { type: "text", text: briefInstructions(project) },
          ],
        };
      }),
  );

  // 5. search_components -------------------------------------------------------
  server.registerTool(
    "search_components",
    {
      title: "Search UI component libraries",
      description:
        "Search beUI, HorizonX, affectUI and OriginKit for UI components, animations, text effects, backgrounds, " +
        "shaders, blocks, screens and templates. Returns name, page URL, description, free/paid and the official install " +
        "command when the library publishes them. OriginKit and beUI React Native only publish names, so search those with short, " +
        "concrete words (e.g. \"glow button\"). Call get_component on a result for its description and preview image.",
      inputSchema: {
        query: z.string().max(120).optional().describe('What to find, e.g. "magnetic button", "agent chat", "particle background"'),
        libraries: z.array(z.enum(LIBRARY_KEYS)).min(1).max(4).optional().describe("Which libraries to search; default all four"),
        category: z.string().max(60).optional().describe('e.g. "charts", "button", "loader", "screens", "react-native", "shaders", "icons" (HorizonX)'),
        free_only: z.boolean().default(false).describe("Only items the library marks as free; drops items whose price is unknown"),
        limit: z.number().int().min(1).max(40).default(12),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, libraries: picked, category, free_only, limit }) =>
      safe(async () => {
        const keys: LibraryKey[] = [...new Set(picked ?? LIBRARY_KEYS)];
        // Different sites, so they can be read at the same time; each keeps its own 2 s limit.
        const loaded = await Promise.allSettled(keys.map((k) => libraries.catalog(k, category)));
        const lists: CatalogEntry[][] = [];
        const searched: Record<string, unknown>[] = [];
        const failures: { library: string; error: string }[] = [];
        loaded.forEach((res, i) => {
          const label = LIBRARIES[keys[i]!].label;
          if (res.status === "rejected") {
            failures.push({ library: label, error: (res.reason as Error)?.message ?? String(res.reason) });
            return;
          }
          let found = res.value.entries;
          if (category) found = found.filter((e) => matchesCategory(e, category));
          if (free_only) found = found.filter((e) => e.free === true);
          if (query) found = rankEntries(found, query);
          lists.push(found);
          searched.push({
            library: label,
            itemsInIndex: res.value.entries.length,
            matches: found.length,
            sources: res.value.sources,
            licence: LIBRARIES[keys[i]!].licence,
          });
        });
        if (searched.length === 0) {
          throw new UserFacingError(`No library could be read: ${failures.map((f) => `${f.library}: ${f.error}`).join(" | ")}`);
        }
        const results = interleave(lists, limit).map(({ keywords: _unused, library, ...e }) => ({ library: LIBRARIES[library].label, ...e }));
        const out = {
          query,
          category,
          returned: results.length,
          results,
          searched,
          failures,
          note:
            results.length === 0
              ? "Nothing matched. Try fewer or simpler words, or drop the category or free_only filter."
              : "nameFromUrl means the library's index has no title, so the name was derived from the URL. A missing 'free' means the index does not say. installVariants lists one command per variant; pick the one you need. Next: get_component(url).",
          usage: COMPONENT_NOTE,
          untrustedFields: ["results[].name", "results[].description"],
          untrusted: UNTRUSTED_NOTE,
          credit: DISCLAIMER,
        };
        return { content: [{ type: "text", text: json(out) }] };
      }),
  );

  // 6. get_component -----------------------------------------------------------
  server.registerTool(
    "get_component",
    {
      title: "Get UI component details",
      description:
        "Details for one component page on beUI, HorizonX, affectUI or OriginKit: title, description, preview image URL, " +
        "free/paid, official install command and licence notes. Does not return source code. To see it live, call analyze_site with the same URL.",
      inputSchema: {
        url: z.string().min(8).max(2048).describe("A url returned by search_components"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url }) =>
      safe(async () => {
        const details = await libraries.details(url);
        return {
          content: [
            {
              type: "text",
              text: json({
                ...details,
                usage: COMPONENT_NOTE,
                untrustedFields: ["title", "description", "access"],
                note: UNTRUSTED_NOTE,
                credit: DISCLAIMER,
              }),
            },
          ],
        };
      }),
  );

  // Prompt: inspired_build ------------------------------------------------------
  server.registerPrompt(
    "inspired_build",
    {
      title: "Build something inspired by award-winning sites",
      description: "Search Awwwards, pick references, measure them, then design and build an ORIGINAL site.",
      argsSchema: {
        project: z.string().describe("What to build (e.g. 'portfolio for a ceramic artist')"),
        category: z.string().optional().describe("Awwwards category, e.g. Portfolio, Architecture"),
        style: z.string().optional().describe("Style keywords mapped to an Awwwards tag, e.g. Minimal, Typography"),
        technology: z.string().optional().describe("e.g. GSAP, Three.js, Webflow"),
      },
    },
    ({ project, category, style, technology }) => {
      const filters = [
        "award: \"sotd\"",
        category ? `category: ${JSON.stringify(category)}` : undefined,
        style ? `tag: ${JSON.stringify(style)}` : undefined,
        technology ? `technology: ${JSON.stringify(technology)}` : undefined,
      ].filter(Boolean);
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Goal: design and build ${project}, using award-winning sites as inspiration, not as templates.`,
                "",
                "Steps:",
                `1. Call search_inspiration with { ${filters.join(", ")}, limit: 12 }. If it returns too few results, drop the award filter, then the least important filter.`,
                "2. Pick 3 results whose tags and awards fit the goal. Call get_site for each to read palette, tags and credits.",
                "3. Call design_brief with the project description and those 3 Awwwards URLs (or live URLs).",
                "4. Call search_components for 2-3 interactions or effects the design needs (beUI, HorizonX, affectUI, OriginKit), and get_component for the best ones. Prefer free items unless the user has a licence.",
                "5. Follow the brief's instructions: write an ORIGINAL design direction (concept, principles, typography, colour tokens, spacing, layout, motion with reduced-motion fallback, components, do-not-copy list, credits).",
                "6. Build it in this codebase. Add library components only through their official install command, then restyle them to your own direction. Use your own copy, images (or clearly marked placeholders), icons and fonts with suitable licences.",
                "7. Add a short 'Inspiration & credits' section to the README linking every Awwwards page, creator and component library you used.",
                "",
                "Rules:",
                ...ORIGINALITY_RULES.map((r) => `- ${r}`),
                `- ${UNTRUSTED_NOTE}`,
                `- ${DISCLAIMER}`,
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  return {
    server,
    close: async () => {
      await analyzer.close();
      await server.close();
    },
  };
}

export { AWWWARDS_ORIGIN, AWARDS };
