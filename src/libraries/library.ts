import { UserFacingError, ParseError } from "../errors.js";
import { attr, byTag, findAll, findFirst, parseHtml, text } from "../html.js";
import { SiteClient, type SiteClientOptions } from "../siteClient.js";
import {
  LIBRARY_KEYS,
  clip,
  parseAffectUi,
  parseBeuiIndex,
  parseBeuiNative,
  parseHorizonX,
  parseOriginKit,
  type CatalogEntry,
  type LibraryKey,
} from "./catalog.js";

interface LibraryInfo {
  label: string;
  origin: string;
  /** Other hostnames that lead to the same site. */
  aliases: string[];
  detailPaths: RegExp;
  licence: string;
  officialMcp: string;
}

export const LIBRARIES: Record<LibraryKey, LibraryInfo> = {
  beui: {
    label: "beUI",
    origin: "https://beui.dev",
    aliases: ["www.beui.dev"],
    detailPaths: /^\/(?:components\/[^/]+|react-native|sounds|micro-interactions|charts|casino)\/[^/]+$/,
    licence: "The components listed here are free; beUI Pro (pro.beui.dev) is paid and not listed. Check https://beui.dev/terms.",
    officialMcp: "https://mcp.beui.dev/mcp",
  },
  horizonx: {
    label: "HorizonX",
    origin: "https://horizonx.so",
    aliases: ["www.horizonx.so"],
    detailPaths: /^\/(?:explore|tools|textures|mockups)\/[^/]+$/,
    licence: "Most items need a HorizonX membership. Get them only through the site, its API or its MCP server. See https://horizonx.so/terms.",
    officialMcp: "https://horizonx.so/api/mcp",
  },
  affectui: {
    label: "affectUI",
    origin: "https://www.affectui.com",
    aliases: ["affectui.com"],
    detailPaths: /^\/(?:components|screens|blocks|illustrations|motion)\/[^/]+$/,
    licence: "Free items are MIT; Pro items need a purchased access key. See https://www.affectui.com/pricing.",
    officialMcp: "https://www.affectui.com/api/mcp",
  },
  originkit: {
    label: "OriginKit",
    origin: "https://www.originkit.dev",
    aliases: ["originkit.dev"],
    detailPaths: /^\/(?:components|sections|functional)\/[^/]+$/,
    licence: "OriginKit's own licence applies: use in projects is allowed, redistributing the components is not. See https://www.originkit.dev/docs/licensing.",
    officialMcp: "See https://www.originkit.dev/docs/components",
  },
};

/** HorizonX product sitemaps read by default (design and code; not icons, sounds or game assets). */
export const HORIZONX_DEFAULT = ["code", "ui-ux", "shaders", "design-systems", "vibe-coding"];
const HORIZONX_EXTRA = ["branding", "assets", "3d-models", "3d-environments", "icons", "sounds", "game-assets"];

export interface ComponentDetails {
  library: string;
  url: string;
  title: string;
  description?: string;
  previewImage?: string;
  category?: string;
  free?: boolean;
  access?: string;
  install?: string;
  installVariants?: string[];
  docsUrl?: string;
  licence: string;
  officialMcp: string;
}

/** Reads only the page's own metadata (title, meta tags, JSON-LD), like a link preview. */
export function parseComponentPage(html: string, url: string): Pick<ComponentDetails, "title" | "description" | "previewImage" | "category" | "free" | "access"> {
  const root = parseHtml(html);
  const metas = findAll(root, byTag("meta"));
  const meta = (key: string) => {
    const el = metas.find((m) => attr(m, "property") === key || attr(m, "name") === key);
    return attr(el, "content")?.trim() || undefined;
  };
  // JSON-LD is a flat object or an @graph; the item is the creative work or source code whose url is this page.
  let item: Record<string, unknown> | undefined;
  const visit = (v: unknown, depth: number): void => {
    if (item || depth > 6 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));
    const o = v as Record<string, unknown>;
    if ((o["@type"] === "CreativeWork" || o["@type"] === "SoftwareSourceCode") && o.url === url) {
      item = o;
      return;
    }
    Object.values(o).forEach((x) => visit(x, depth + 1));
  };
  for (const s of findAll(root, (e) => e.tagName === "script" && attr(e, "type") === "application/ld+json")) {
    try {
      visit(JSON.parse(s.childNodes.map((n) => ("value" in n ? n.value : "")).join("")), 0);
    } catch {
      // Broken structured data is optional information; the meta tags still count.
    }
  }
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const title = meta("og:title") ?? text(findFirst(root, byTag("title")));
  if (!title) throw new ParseError("the component page", url);
  const image = meta("og:image");
  const description = str(item?.description) ?? meta("description") ?? meta("og:description");
  return {
    title: clip(title, 160),
    description: description ? clip(description, 500) : undefined,
    previewImage: image && /^https:\/\//.test(image) ? image : undefined,
    category: str(item?.genre),
    free: typeof item?.isAccessibleForFree === "boolean" ? item.isAccessibleForFree : undefined,
    access: str(item?.conditionsOfAccess) ? clip(str(item?.conditionsOfAccess)!) : undefined,
  };
}

export class Libraries {
  private readonly clients: Record<LibraryKey, SiteClient>;

  /** Each library gets its own client, so the 2 s rate limit and block-stop are per site. */
  constructor(optsFor: (key: LibraryKey) => SiteClientOptions = () => ({})) {
    this.clients = Object.fromEntries(
      LIBRARY_KEYS.map((k) => [k, new SiteClient({ origin: LIBRARIES[k].origin, label: LIBRARIES[k].label }, optsFor(k))]),
    ) as Record<LibraryKey, SiteClient>;
  }

  /** Which library a URL belongs to, with its normalised path. */
  static locate(input: string): { key: LibraryKey; path: string; query: string } | undefined {
    let u: URL;
    try {
      u = new URL(input.trim());
    } catch {
      return undefined;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    for (const key of LIBRARY_KEYS) {
      const info = LIBRARIES[key];
      if (u.hostname === new URL(info.origin).hostname || info.aliases.includes(u.hostname)) {
        return { key, path: u.pathname.replace(/(.)\/+$/, "$1"), query: u.search };
      }
    }
    return undefined;
  }

  /** For analyze_site: pages of these libraries must also be allowed by their robots.txt. */
  async assertRobotsAllow(url: string): Promise<void> {
    const at = Libraries.locate(url);
    if (at) await this.clients[at.key].assertAllowed(at.path + at.query);
  }

  /** `category` only changes which HorizonX sitemaps are read; filtering happens in the caller. */
  async catalog(key: LibraryKey, category?: string): Promise<{ entries: CatalogEntry[]; sources: string[] }> {
    const client = this.clients[key];
    const { origin } = client;
    const get = async (path: string) => {
      const p = await client.getPage(path);
      return { body: p.html, url: p.url };
    };
    switch (key) {
      case "beui": {
        const index = await get("/r");
        const map = await get("/sitemap.xml");
        return {
          entries: [...parseBeuiIndex(index.body, index.url, origin), ...parseBeuiNative(map.body, map.url, origin)],
          sources: [index.url, map.url],
        };
      }
      case "affectui": {
        const p = await get("/llms.txt");
        return { entries: parseAffectUi(p.body, p.url, origin), sources: [p.url] };
      }
      case "originkit": {
        const p = await get("/sitemap.xml");
        return { entries: parseOriginKit(p.body, p.url, origin), sources: [p.url] };
      }
      case "horizonx": {
        const wanted = category?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const cats = wanted && [...HORIZONX_DEFAULT, ...HORIZONX_EXTRA].includes(wanted) ? [wanted] : HORIZONX_DEFAULT;
        const images = await get("/sitemap-images.xml");
        const maps = [];
        for (const c of cats) {
          const p = await get(`/sitemap-products-${c}.xml`);
          maps.push({ category: c, xml: p.body, url: p.url });
        }
        return {
          entries: parseHorizonX(images.body, images.url, maps, origin),
          sources: [images.url, ...maps.map((m) => m.url)],
        };
      }
    }
  }

  async details(input: string): Promise<ComponentDetails> {
    const at = Libraries.locate(input);
    if (!at || !LIBRARIES[at.key].detailPaths.test(at.path)) {
      throw new UserFacingError(
        `"${input}" is not a component page on beUI, HorizonX, affectUI or OriginKit. Pass a url returned by search_components.`,
      );
    }
    const info = LIBRARIES[at.key];
    const page = await this.clients[at.key].getPage(at.path);
    const meta = parseComponentPage(page.html, page.url);
    // beUI and affectUI publish install commands in their index (one or two cached requests).
    let entry: CatalogEntry | undefined;
    if (at.key === "beui" || at.key === "affectui") {
      entry = (await this.catalog(at.key)).entries.find((e) => e.url === page.url);
    }
    return {
      library: info.label,
      url: page.url,
      ...meta,
      category: entry?.category ?? meta.category,
      free: entry?.free ?? meta.free,
      install: entry?.install,
      installVariants: entry?.installVariants,
      docsUrl: entry?.docsUrl,
      licence: info.licence,
      officialMcp: info.officialMcp,
    };
  }
}
