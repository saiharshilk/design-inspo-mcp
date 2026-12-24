import { DiskCache } from "../cache.js";
import { BlockedError, RobotsDisallowedError, UserFacingError } from "../errors.js";
import { RateLimiter } from "../rateLimiter.js";
import { Robots } from "../robots.js";
import { NAME, USER_AGENT } from "../version.js";

export const AWWWARDS_ORIGIN = "https://www.awwwards.com";
export const MIN_INTERVAL_MS = 2000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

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

export interface AwwwardsClientOptions {
  fetcher?: Fetcher;
  cache?: DiskCache;
  limiter?: RateLimiter;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/**
 * The only way this server talks to awwwards.com. Every request:
 * - is checked against robots.txt (fetched once, cached 24h),
 * - waits for the shared 1-request-per-2-seconds limiter,
 * - uses the honest User-Agent,
 * - is cached on disk for 24h,
 * - and trips a session-wide stop if Awwwards blocks us.
 */
export class AwwwardsClient {
  private readonly fetcher: Fetcher;
  private readonly cache: DiskCache;
  private readonly limiter: RateLimiter;
  private readonly timeoutMs: number;
  private readonly log: (msg: string) => void;
  private robots?: Promise<Robots>;
  private blocked?: string;

  constructor(opts: AwwwardsClientOptions = {}) {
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
      res.status === 403 || res.status === 429 || res.status === 503 || looksLikeChallenge(res.body);
    if (blocked) {
      this.blocked =
        `Awwwards appears to be blocking automated requests (HTTP ${res.status} for ${url}). ` +
        `design-inspo-mcp has stopped contacting awwwards.com for this session and will not retry, ` +
        `solve CAPTCHAs or evade the block. Try again later, or browse awwwards.com manually.`;
      throw new BlockedError(this.blocked);
    }
  }

  private loadRobots(): Promise<Robots> {
    if (!this.robots) {
      this.robots = (async () => {
        const url = `${AWWWARDS_ORIGIN}/robots.txt`;
        const cached = await this.cache.get(url);
        if (cached !== undefined) return new Robots(cached);
        const res = await this.rawGet(url);
        if (res.status === 404 || res.status === 410) return new Robots("");
        this.checkBlocked(res, url);
        if (res.status !== 200) {
          throw new UserFacingError(
            `Could not read awwwards.com/robots.txt (HTTP ${res.status}); refusing to fetch pages without it.`,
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

  /** Fetches an Awwwards path such as `/websites/3d/` or `/sites/foo`. */
  async getPage(pathWithQuery: string): Promise<{ url: string; html: string; fromCache: boolean }> {
    if (!pathWithQuery.startsWith("/")) throw new Error("path must start with /");
    const url = AWWWARDS_ORIGIN + pathWithQuery;
    const robots = await this.loadRobots();
    if (!robots.isAllowed(pathWithQuery, NAME)) throw new RobotsDisallowedError(pathWithQuery);

    const cached = await this.cache.get(url);
    if (cached !== undefined) return { url, html: cached, fromCache: true };

    const res = await this.rawGet(url);
    this.checkBlocked(res, url);
    if (res.status === 404) throw new UserFacingError(`Not found on Awwwards: ${url}`);
    if (res.status !== 200) throw new UserFacingError(`Awwwards returned HTTP ${res.status} for ${url}`);
    const finalUrl = new URL(res.url || url);
    if (finalUrl.origin !== AWWWARDS_ORIGIN) {
      throw new UserFacingError(`Awwwards redirected ${url} to another site (${finalUrl.origin}); not following.`);
    }
    if (!robots.isAllowed(finalUrl.pathname + finalUrl.search, NAME)) {
      throw new RobotsDisallowedError(finalUrl.pathname + finalUrl.search);
    }
    await this.cache.set(url, res.body);
    return { url, html: res.body, fromCache: false };
  }
}
