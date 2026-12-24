import { attr, byClass, byTag, byTagClass, findAll, findFirst, parseHtml, text, type Element } from "../html.js";
import { ParseError } from "../errors.js";
import { AWWWARDS_ORIGIN } from "./client.js";

export interface Award {
  /** Badge code shown on Awwwards, e.g. SOTD, DEV, AH. */
  code: string;
  /** Full name from the badge tooltip, e.g. "Site Of The Day". */
  name: string;
  /** Date text from the tooltip when present, e.g. "Dec 24, 2026". */
  date?: string;
}

export interface ListingItem {
  title: string;
  slug: string;
  creator?: string;
  creatorUrl?: string;
  awards: Award[];
  tags: string[];
  awwwardsUrl: string;
  liveUrl?: string;
  thumbnailUrl?: string;
  /** ISO date of the submission, from Awwwards' card data. */
  date?: string;
}

function absolute(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, AWWWARDS_ORIGIN).toString();
  } catch {
    return undefined;
  }
}

function httpUrl(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    const u = new URL(href);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

interface CardModel {
  slug?: string;
  title?: string;
  tags?: unknown;
  createdAt?: number;
  type?: string;
  images?: { thumbnail?: string };
}

function parseAwards(container: Element | undefined): Award[] {
  if (!container) return [];
  return findAll(container, byClass("has-tooltip")).map((tip) => {
    const badge = findFirst(tip, byClass("budget-tag"));
    const content = findFirst(tip, byClass("tooltip__content"));
    const name = text(content ? findFirst(content, byTag("strong")) : undefined);
    const date = content ? text(findFirst(content, byTag("span"))) : "";
    return { code: text(badge), name, ...(date ? { date } : {}) };
  }).filter((a) => a.code || a.name);
}

/** Parses an Awwwards listing page (/websites/ or /websites/{filter}/). */
export function parseListing(html: string, pageUrl: string): ListingItem[] {
  const root = parseHtml(html);
  const grid = findFirst(root, byClass("grid-cards"));
  if (!grid) throw new ParseError("the site grid (ul.grid-cards)", pageUrl);
  const cards = findAll(grid, (el) => el.tagName === "li" && (attr(el, "class") ?? "").includes("js-collectable"));
  const items: ListingItem[] = [];
  for (const li of cards) {
    let model: CardModel = {};
    const raw = attr(li, "data-collectable-model-value");
    if (raw) {
      try {
        model = JSON.parse(raw) as CardModel;
      } catch {
        model = {};
      }
    }
    if (model.type && model.type !== "submission") continue;
    const link = findFirst(li, byTagClass("a", "figure-rollover__link"));
    const href = attr(link, "href");
    const slug = model.slug ?? /^\/sites\/([^/?#]+)/.exec(href ?? "")?.[1];
    if (!slug) continue;
    const title = model.title ?? attr(link, "aria-label") ?? slug;
    const live = findAll(li, byTagClass("a", "figure-rollover__bt"))
      .map((a) => httpUrl(attr(a, "href")))
      .find(Boolean);
    const avatar = findFirst(li, byClass("avatar-name__link"));
    const creator = text(findFirst(li, byClass("avatar-name__title"))) || undefined;
    const tags = Array.isArray(model.tags) ? model.tags.filter((t): t is string => typeof t === "string") : [];
    const img = findFirst(li, byClass("figure-rollover__file"));
    const srcset = attr(img, "data-srcset");
    const thumb = srcset ? srcset.split(",")[0]?.trim().split(/\s+/)[0] : undefined;
    items.push({
      title,
      slug,
      creator,
      creatorUrl: absolute(attr(avatar, "href")),
      awards: parseAwards(findFirst(li, byClass("card-site__awards"))),
      tags,
      awwwardsUrl: `${AWWWARDS_ORIGIN}/sites/${slug}`,
      liveUrl: live,
      thumbnailUrl: httpUrl(thumb),
      date: typeof model.createdAt === "number" ? new Date(model.createdAt * 1000).toISOString().slice(0, 10) : undefined,
    });
  }
  if (cards.length > 0 && items.length === 0) throw new ParseError("site cards", pageUrl);
  return items;
}

export interface SiteCredit {
  name: string;
  profileUrl?: string;
}

export interface SiteDetails {
  title: string;
  slug: string;
  awwwardsUrl: string;
  liveUrl?: string;
  /** e.g. "Site of the Day - Dec 24, 2026" */
  awardHeadline?: string;
  /** e.g. "SOTD / SCORE" with value 7.42 */
  score?: { label: string; value: number; outOf: number };
  credits: SiteCredit[];
  description?: string;
  palette: string[];
  tags: { name: string; url: string }[];
  fonts: { name: string; url: string }[];
  imageUrl?: string;
}

function meta(root: Element, key: string): string | undefined {
  const m = findFirst(root, (el) => el.tagName === "meta" && (attr(el, "property") === key || attr(el, "name") === key));
  return attr(m, "content") || undefined;
}

/** Parses an Awwwards site detail page (/sites/{slug}). */
export function parseSite(html: string, slug: string, pageUrl: string): SiteDetails {
  const root = parseHtml(html);
  const h1 = findFirst(root, byTag("h1"));
  const title = text(h1) || meta(root, "og:title")?.replace(/\s+-\s+Awwwards.*$/, "");
  if (!title) throw new ParseError("the site title", pageUrl);

  const h1Link = h1 ? findFirst(h1, byTag("a")) : undefined;
  const visit = findFirst(root, (el) => el.tagName === "a" && attr(el, "data-visit-count-identifier-value") === slug);
  const liveUrl = httpUrl(attr(h1Link, "href")) ?? httpUrl(attr(visit, "href"));

  const heading = findFirst(root, byClass("c-heading"));
  const awardHeadline = heading ? text(findFirst(findFirst(heading, byClass("c-heading__top")) ?? heading, byTag("h2"))) : "";

  let score: SiteDetails["score"];
  const scoreBox = findFirst(root, byClass("c-heading-score"));
  if (scoreBox) {
    const h2 = findFirst(scoreBox, byTag("h2"));
    const note = findFirst(scoreBox, byClass("c-heading-score__note"));
    const m = /([0-9]+(?:\.[0-9]+)?)\s*\/\s*([0-9]+)/.exec(text(note));
    if (h2 && m) {
      const label = text(h2).replace(text(note), "").trim();
      score = { label, value: Number(m[1]), outOf: Number(m[2]) };
    }
  }

  const creditsBox = findFirst(root, byClass("users-credits__details"));
  const credits: SiteCredit[] = creditsBox
    ? findAll(creditsBox, byClass("avatar-name__link")).map((a) => ({
        name: attr(a, "aria-label") || text(a),
        profileUrl: absolute(attr(a, "href")),
      }))
    : [];

  const palette: string[] = [];
  for (const name of findAll(root, byClass("list-palette__name"))) {
    const m = /#([0-9a-f]{3,8})\b/i.exec(text(name));
    if (m) {
      const hex = `#${m[1]!.toUpperCase()}`;
      if (!palette.includes(hex)) palette.push(hex);
    }
  }

  const tagList = findFirst(root, byClass("list-tags"));
  const tags = tagList
    ? findAll(tagList, byTag("a")).map((a) => ({ name: text(a), url: absolute(attr(a, "href")) ?? "" })).filter((t) => t.name)
    : [];

  // Fonts: a "Typography"/"Fonts" section, when Awwwards shows one, links each font to /websites/{Font}/.
  const fonts: { name: string; url: string }[] = [];
  for (const title of findAll(root, (el) => /^h[2-4]$/.test(el.tagName) && /typograph|fonts?\b/i.test(text(el)))) {
    const block = findSectionBlock(title);
    if (!block) continue;
    for (const a of findAll(block, byTag("a"))) {
      const href = attr(a, "href") ?? "";
      if (/^\/websites\/[^/]+\/$/.test(href) && text(a)) fonts.push({ name: text(a), url: absolute(href)! });
    }
  }

  let description: string | undefined;
  for (const h2 of findAll(root, byTag("h2"))) {
    if (text(h2) === "Description") {
      const block = findSectionBlock(h2);
      const h3 = block ? findFirst(block, byTag("h3")) : undefined;
      if (h3) description = text(h3);
    }
  }
  description = description || meta(root, "og:description") || meta(root, "description");

  return {
    title,
    slug,
    awwwardsUrl: `${AWWWARDS_ORIGIN}/sites/${slug}`,
    liveUrl,
    awardHeadline: awardHeadline || undefined,
    score,
    credits,
    description,
    palette,
    tags,
    fonts,
    imageUrl: httpUrl(meta(root, "og:image")),
  };
}

/** Walks up from a heading to the nearest ancestor with class "block" (Awwwards' section wrapper). */
function findSectionBlock(el: Element): Element | undefined {
  let cur: Element | undefined = el;
  for (let i = 0; i < 6 && cur; i++) {
    cur = (cur as Element & { parentNode?: Element }).parentNode;
    if (cur && (attr(cur, "class") ?? "").split(/\s+/).some((c) => c === "block" || c === "c-heading")) {
      if ((attr(cur, "class") ?? "").includes("c-heading")) {
        const parent: Element | undefined = (cur as Element & { parentNode?: Element }).parentNode;
        return parent ?? cur;
      }
      return cur;
    }
  }
  return undefined;
}
