/**
 * Readers for the public, machine-readable indexes of four component libraries.
 * Only names, links and short descriptions are read; component source code never is.
 */
import { ParseError } from "../errors.js";

export const LIBRARY_KEYS = ["beui", "horizonx", "affectui", "originkit"] as const;
export type LibraryKey = (typeof LIBRARY_KEYS)[number];

export interface CatalogEntry {
  library: LibraryKey;
  name: string;
  slug: string;
  category: string;
  url: string;
  description?: string;
  /** true = free, false = paid/membership, undefined = the index does not say. */
  free?: boolean;
  install?: string;
  /** Set instead of `install` when one page holds several separately installed variants. */
  installVariants?: string[];
  docsUrl?: string;
  previewImage?: string;
  /** Used for matching only, never returned. */
  keywords?: string[];
  /** The index has no title, so the name was derived from the URL. */
  nameFromUrl?: boolean;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const codePoint = (n: number): string => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");

export function decodeXml(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex: string, dec: string, named: string) =>
    hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : ENTITIES[named.toLowerCase()]!,
  );
}

export const clip = (s: string, max = 300): string => {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const nameFromSlug = (slug: string): string =>
  slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");

const INSTALL_SLUG = /^[a-z0-9][a-z0-9-]*$/i;

export interface SitemapUrl {
  loc: string;
  imageTitle?: string;
  image?: string;
}

export function parseSitemap(xml: string, url: string): SitemapUrl[] {
  if (!/<urlset[\s>]/.test(xml)) throw new ParseError("the sitemap", url);
  const out: SitemapUrl[] = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const pick = (tag: string) => {
      const t = new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`).exec(m[1]!)?.[1];
      return t === undefined ? undefined : decodeXml(t);
    };
    const loc = pick("loc");
    if (loc) out.push({ loc, imageTitle: pick("image:title"), image: pick("image:loc") });
  }
  if (out.length === 0) throw new ParseError("the sitemap", url);
  return out;
}

/** Path segments of a URL on `origin`, or undefined for another site. */
function segments(loc: string, origin: string): string[] | undefined {
  let u: URL;
  try {
    u = new URL(loc);
  } catch {
    return undefined;
  }
  return u.origin === origin ? u.pathname.split("/").filter(Boolean) : undefined;
}

/** beUI: https://beui.dev/r (JSON index of the web components). */
export function parseBeuiIndex(body: string, url: string, origin: string): CatalogEntry[] {
  let data: { components?: unknown };
  try {
    data = JSON.parse(body) as { components?: unknown };
  } catch {
    throw new ParseError("the beUI component index", url);
  }
  if (!Array.isArray(data?.components)) throw new ParseError("the beUI component index", url);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const out: CatalogEntry[] = [];
  for (const raw of data.components as Record<string, unknown>[]) {
    const [name, slug, page] = [str(raw?.name), str(raw?.slug), str(raw?.page_url)];
    if (!name || !slug || !page || !segments(page, origin)) continue;
    const installs = (Array.isArray(raw.install_slugs) ? raw.install_slugs : [])
      .filter((s): s is string => typeof s === "string" && INSTALL_SLUG.test(s))
      .map((s) => `npx shadcn@latest add @beui/${s}`);
    const docs = str(raw.markdown_url);
    out.push({
      library: "beui",
      name: clip(name, 120),
      slug,
      category: str(raw.category) ?? "components",
      url: page,
      description: raw.description ? clip(String(raw.description)) : undefined,
      free: true,
      install: installs.length === 1 ? installs[0] : undefined,
      installVariants: installs.length > 1 ? installs : undefined,
      docsUrl: docs && segments(docs, origin) ? docs : undefined,
      keywords: Array.isArray(raw.keywords) ? raw.keywords.filter((k): k is string => typeof k === "string") : undefined,
    });
  }
  if (out.length === 0) throw new ParseError("the beUI component index", url);
  return out;
}

/** beUI's React Native components are only listed in the sitemap, without titles. */
export function parseBeuiNative(xml: string, url: string, origin: string): CatalogEntry[] {
  return parseSitemap(xml, url).flatMap(({ loc }): CatalogEntry[] => {
    const seg = segments(loc, origin);
    if (seg?.length !== 2 || seg[0] !== "react-native") return [];
    return [{ library: "beui", name: nameFromSlug(seg[1]!), slug: seg[1]!, category: "react-native", url: loc, free: true, nameFromUrl: true }];
  });
}

const AFFECT_SECTIONS = new Set(["components", "screens", "blocks", "illustrations", "motion"]);

/** affectUI: https://www.affectui.com/llms.txt, lines like `- [Name](url): text (Free, Inputs)`. */
export function parseAffectUi(body: string, url: string, origin: string): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const line of body.split("\n")) {
    const m = /^- \[([^\]]+)\]\(([^)\s]+)\):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const seg = segments(m[2]!, origin);
    if (seg?.length !== 2 || !AFFECT_SECTIONS.has(seg[0]!)) continue;
    const tier = /\s*\((Free|Pro), ([^()]+)\)$/.exec(m[3]!);
    const free = tier ? tier[1] === "Free" : undefined;
    const slug = seg[1]!;
    out.push({
      library: "affectui",
      name: clip(m[1]!, 120),
      slug,
      category: tier ? `${seg[0]} / ${tier[2]}` : seg[0]!,
      url: m[2]!,
      description: clip(tier ? m[3]!.slice(0, tier.index) : m[3]!) || undefined,
      free,
      install: free && INSTALL_SLUG.test(slug) ? `npx shadcn@latest add ${origin}/r/${slug}.json` : undefined,
    });
  }
  if (out.length === 0) throw new ParseError("the affectUI catalog", url);
  return out;
}

/** HorizonX: titles come from the image sitemap, categories from the per-category product sitemaps. */
export function parseHorizonX(
  imagesXml: string,
  imagesUrl: string,
  categorySitemaps: { category: string; xml: string; url: string }[],
  origin: string,
): CatalogEntry[] {
  const titles = new Map(parseSitemap(imagesXml, imagesUrl).map((u) => [u.loc, u]));
  const entry = (loc: string, slug: string, category: string): CatalogEntry => {
    const t = titles.get(loc);
    return {
      library: "horizonx",
      name: t?.imageTitle ? clip(t.imageTitle, 120) : nameFromSlug(slug),
      slug,
      category,
      url: loc,
      previewImage: t?.image,
      nameFromUrl: t?.imageTitle ? undefined : true,
    };
  };
  const out: CatalogEntry[] = [];
  for (const { category, xml, url } of categorySitemaps) {
    for (const { loc } of parseSitemap(xml, url)) {
      const seg = segments(loc, origin);
      if (seg?.length === 2 && seg[0] === "explore") out.push(entry(loc, seg[1]!, category));
    }
  }
  // Editors (tools, textures, mockups) have their own paths in the image sitemap.
  for (const loc of titles.keys()) {
    const seg = segments(loc, origin);
    if (seg?.length === 2 && ["tools", "textures", "mockups"].includes(seg[0]!)) out.push(entry(loc, seg[1]!, seg[0]!));
  }
  return out;
}

/** OriginKit: only the public sitemap is used (its terms rule out extracting the library). */
export function parseOriginKit(xml: string, url: string, origin: string): CatalogEntry[] {
  const out = parseSitemap(xml, url).flatMap(({ loc }): CatalogEntry[] => {
    const seg = segments(loc, origin);
    if (seg?.length !== 2 || !["components", "sections", "functional"].includes(seg[0]!)) return [];
    return [{ library: "originkit", name: nameFromSlug(seg[1]!), slug: seg[1]!, category: seg[0]!, url: loc, nameFromUrl: true }];
  });
  if (out.length === 0) throw new ParseError("the OriginKit component list", url);
  return out;
}

const tokenize = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));

const STOP = new Set(["a", "an", "the", "for", "with", "and", "or", "of", "to", "in", "component", "effect"]);

/**
 * Ranks entries by how many query words they match, then by where the match is
 * (name > category > keywords > description). Entries matching under half the words are dropped.
 */
export function rankEntries(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const all = [...new Set(tokenize(query))];
  const meaningful = all.filter((t) => !STOP.has(t));
  const words = meaningful.length ? meaningful : all;
  if (words.length === 0) return entries;
  const scored = entries.map((entry, i) => {
    const fields: [string[], number][] = [
      [tokenize(entry.name), 8],
      [tokenize(entry.category), 3],
      [(entry.keywords ?? []).flatMap(tokenize), 2],
      [tokenize(entry.description ?? ""), 1],
    ];
    let hits = 0;
    let score = 0;
    for (const w of words) {
      let best = 0;
      for (const [toks, weight] of fields) {
        if (toks.includes(w)) best = Math.max(best, weight);
        else if (w.length >= 4 && toks.some((t) => t.startsWith(w))) best = Math.max(best, weight * 0.6);
      }
      if (best > 0) hits++;
      score += best;
    }
    return { entry, i, hits, score };
  });
  return scored
    .filter((s) => s.hits > 0 && s.hits * 2 >= words.length)
    .sort((a, b) => b.hits - a.hits || b.score - a.score || a.i - b.i)
    .map((s) => s.entry);
}

export function matchesCategory(e: CatalogEntry, category: string): boolean {
  const want = tokenize(category);
  // Name words count too: OriginKit's sitemap has no fine-grained categories.
  const have = new Set([...tokenize(e.category), ...tokenize(e.name)]);
  return want.length > 0 && want.every((w) => have.has(w));
}

/** Takes one item from each list in turn, so every library is represented. */
export function interleave<T>(lists: T[][], limit: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length && out.length < limit) out.push(l[i]!);
  }
  return out;
}
