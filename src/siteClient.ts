import { DiskCache } from "./cache.js";
import { BlockedError, RobotsDisallowedError, UserFacingError } from "./errors.js";
import { RateLimiter } from "./rateLimiter.js";
import { Robots } from "./robots.js";
import { NAME, USER_AGENT } from "./version.js";

export const MIN_INTERVAL_MS = 2000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface FetchResult {
  status: number;
  url: string;
  body: string;
}

/** Network seam. Production uses global fetch; tests inject fixtures here. */
export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<FetchResult>;

export const nodeFetcher: Fetcher = async (url, init) => {
  const res = await fetch(url, { headers: init.headers, signal: init.signal, redirect: "follow" });
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) throw new UserFacingError(`Response from ${url} is too large.`);
  return { status: res.status, url: res.url || url, body: new TextDecoder().decode(buf) };
};

const CHALLENGE_MARKERS = [
  /<title>\s*Just a moment/i,
  /cf-challenge|challenge-platform|cf_chl_/i,
  /captcha/i,
  /Access denied|Attention Required/i,
];

export function looksLikeChallenge(body: string): boolean {
  // Real Awwwards pages are large; challenge pages are small. Only inspect the head of small pages.
  if (body.length > 60_000) return false;
  return CHALLENGE_MARKERS.some((re) => re.test(body));
}

/** Stricter check for sites whose real pages can be small and may mention CAPTCHAs in their content. */
export function hasChallengeTitle(body: string): boolean {
  return /<title>\s*(?:Just a moment|Attention Required|Access denied)/i.test(body.slice(0, 20_000));
}

export interface SiteClientOptions {
  fetcher?: Fetcher;
  cache?: DiskCache;
  limiter?: RateLimiter;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

export interface SiteIdentity {
  /** e.g. "https://www.awwwards.com" */
  origin: string;
  /** Human name used in messages. */
  label: string;
  isChallenge?: (body: string) => boolean;
}

/**
 * The only way this server reads Awwwards and the component libraries (one client per site). Every request:
 * - is checked against robots.txt (fetched once, cached 24h),
 * - waits for that site's 1-request-per-2-seconds limiter,
 * - uses the honest User-Agent,
 * - is cached on disk for 24h,
 * - and trips a session-wide stop for that site if it blocks us.
 */
export class SiteClient {
  private readonly fetcher: Fetcher;
  private readonly cache: DiskCache;
  private readonly limiter: RateLimiter;
  private readonly timeoutMs: number;
  private readonly log: (msg: string) => void;
  private robots?: Promise<Robots>;
  private blocked?: string;

  readonly origin: string;
  readonly label: string;
  private readonly host: string;
  private readonly isChallenge: (body: string) => boolean;

  constructor(site: SiteIdentity, opts: SiteClientOptions = {}) {
    this.origin = site.origin;
    this.label = site.label;
    this.host = new URL(site.origin).hostname.replace(/^www\./, "");
    this.isChallenge = site.isChallenge ?? hasChallengeTitle;
    this.fetcher = opts.fetcher ?? nodeFetcher;
    this.cache = opts.cache ?? new DiskCache();
    this.limiter = opts.limiter ?? new RateLimiter(MIN_INTERVAL_MS);
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.log = opts.log ?? (() => undefined);
  }

  private async rawGet(url: string): Promise<FetchResult> {
    if (this.blocked) throw new BlockedError(this.blocked);
    return this.limiter.schedule(async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        this.log(`GET ${url}`);
        return await this.fetcher(url, {
          headers: { "User-Agent": USER_AGENT, Accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
          signal: ctrl.signal,
        });
      } catch (e) {
        if (e instanceof UserFacingError) throw e;
        throw new UserFacingError(`Network error fetching ${url}: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    });
  }

  private checkBlocked(res: FetchResult, url: string): void {
    const blocked =
      res.status === 403 || res.status === 429 || res.status === 503 || this.isChallenge(res.body);
    if (blocked) {
      this.blocked =
        `${this.label} appears to be blocking automated requests (HTTP ${res.status} for ${url}). ` +
        `design-inspo-mcp has stopped contacting ${this.host} for this session and will not retry, ` +
        `solve CAPTCHAs or evade the block. Try again later, or browse ${this.host} manually.`;
      throw new BlockedError(this.blocked);
    }
  }

  private loadRobots(): Promise<Robots> {
    if (!this.robots) {
      this.robots = (async () => {
        const url = `${this.origin}/robots.txt`;
        const cached = await this.cache.get(url);
        if (cached !== undefined) return new Robots(cached);
        const res = await this.rawGet(url);
        if (res.status === 404 || res.status === 410) return new Robots("");
        this.checkBlocked(res, url);
        if (res.status !== 200) {
          throw new UserFacingError(
            `Could not read ${this.host}/robots.txt (HTTP ${res.status}); refusing to fetch pages without it.`,
          );
        }
        await this.cache.set(url, res.body);
        return new Robots(res.body);
      })();
      // Do not memoise failures.
      this.robots.catch(() => {
        this.robots = undefined;
      });
    }
    return this.robots;
  }

  /** Throws if robots.txt disallows the path. May fetch robots.txt, never the path itself. */
  async assertAllowed(pathWithQuery: string): Promise<void> {
    const robots = await this.loadRobots();
    if (!robots.isAllowed(pathWithQuery, NAME)) throw new RobotsDisallowedError(pathWithQuery, this.host);
  }

  /** Fetches a path on this site, such as `/websites/3d/`. */
  async getPage(pathWithQuery: string): Promise<{ url: string; html: string; fromCache: boolean }> {
    if (!pathWithQuery.startsWith("/")) throw new Error("path must start with /");
    const url = this.origin + pathWithQuery;
    const robots = await this.loadRobots();
    if (!robots.isAllowed(pathWithQuery, NAME)) throw new RobotsDisallowedError(pathWithQuery, this.host);

    const cached = await this.cache.get(url);
    if (cached !== undefined) return { url, html: cached, fromCache: true };

    const res = await this.rawGet(url);
    this.checkBlocked(res, url);
    if (res.status === 404) throw new UserFacingError(`Not found on ${this.label}: ${url}`);
    if (res.status !== 200) throw new UserFacingError(`${this.label} returned HTTP ${res.status} for ${url}`);
    const finalUrl = new URL(res.url || url);
    if (finalUrl.origin !== this.origin) {
      throw new UserFacingError(`${this.label} redirected ${url} to another site (${finalUrl.origin}); not following.`);
    }
    if (!robots.isAllowed(finalUrl.pathname + finalUrl.search, NAME)) {
      throw new RobotsDisallowedError(finalUrl.pathname + finalUrl.search, this.host);
    }
    await this.cache.set(url, res.body);
    return { url, html: res.body, fromCache: false };
  }
}
