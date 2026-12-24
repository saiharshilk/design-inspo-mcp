import { chromium, type Browser, type BrowserContext, type Route } from "playwright";
import { BlockedUrlError, UserFacingError } from "../errors.js";
import { assertPublicUrl, systemResolver, type Resolver } from "../security/urlGuard.js";
import { USER_AGENT } from "../version.js";
import { extractDesign, type ExtractResult } from "./extract.js";

export interface UpstreamRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  postData: Buffer | null;
}
export interface UpstreamResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}
/**
 * Network seam for the browser. Production uses Playwright's route.fetch (no redirect
 * following, so every hop is re-checked). Tests inject local fixtures here.
 */
export type Upstream = (req: UpstreamRequest, route: Route) => Promise<UpstreamResponse | "native">;

export interface AnalyzerOptions {
  resolver?: Resolver;
  upstream?: Upstream;
  navigationTimeoutMs?: number;
  settleMs?: number;
  launch?: () => Promise<Browser>;
}

export interface ViewportResult {
  screenshot: { mimeType: "image/jpeg"; base64: string; width: number; height: number };
  data: ExtractResult;
}

export interface SiteAnalysis {
  requestedUrl: string;
  finalUrl: string;
  analyzedAt: string;
  desktop: ViewportResult;
  mobile: ViewportResult;
  blockedRequests: string[];
  failedRequests: number;
}

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

export class Analyzer {
  private readonly resolver: Resolver;
  private readonly upstream: Upstream;
  private readonly navTimeout: number;
  private readonly settleMs: number;
  private readonly launch: () => Promise<Browser>;
  private browser?: Promise<Browser>;

  constructor(opts: AnalyzerOptions = {}) {
    this.resolver = opts.resolver ?? systemResolver;
    this.upstream = opts.upstream ?? (async () => "native");
    this.navTimeout = opts.navigationTimeoutMs ?? 30_000;
    this.settleMs = opts.settleMs ?? 2_500;
    this.launch =
      opts.launch ??
      (() =>
        chromium.launch({
          headless: true,
          args: ["--disable-dev-shm-usage", "--no-first-run", "--disable-background-networking"],
        }));
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = this.launch().catch((e: Error) => {
        this.browser = undefined;
        if (/Executable doesn't exist|browserType.launch/i.test(e.message)) {
          throw new UserFacingError(
            "Playwright Chromium is not installed. Run: npx playwright install chromium",
          );
        }
        throw new UserFacingError(`Could not start Chromium: ${e.message.split("\n")[0]}`);
      });
    }
    return this.browser;
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = undefined;
    if (b) await (await b).close().catch(() => undefined);
  }

  private async guardedContext(
    browser: Browser,
    viewport: { width: number; height: number },
    mobile: boolean,
    blocked: string[],
    failed: { n: number },
  ): Promise<BrowserContext> {
    const ctx = await browser.newContext({
      viewport,
      deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile,
      hasTouch: mobile,
      userAgent: mobile
        ? `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ${USER_AGENT}`
        : `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ${USER_AGENT}`,
      serviceWorkers: "block", // so every request goes through our route handler
      acceptDownloads: false,
      javaScriptEnabled: true,
      bypassCSP: false,
      permissions: [],
    });
    const hostOk = new Map<string, Promise<boolean>>();
    const isAllowed = (url: string): Promise<boolean> => {
      let origin: string;
      try {
        const u = new URL(url);
        if (u.protocol === "data:" || u.protocol === "blob:") return Promise.resolve(true);
        origin = `${u.protocol}//${u.host}`;
      } catch {
        return Promise.resolve(false);
      }
      if (!hostOk.has(origin)) {
        hostOk.set(
          origin,
          assertPublicUrl(origin + "/", this.resolver).then(
            () => true,
            () => false,
          ),
        );
      }
      return hostOk.get(origin)!;
    };

    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = req.url();
      if (!(await isAllowed(url))) {
        if (blocked.length < 20) blocked.push(url.slice(0, 200));
        return route.abort("blockedbyclient");
      }
      try {
        const up = await this.upstream(
          { url, method: req.method(), headers: req.headers(), postData: req.postDataBuffer() },
          route,
        );
        if (up !== "native") {
          return await route.fulfill({ status: up.status, headers: up.headers, body: up.body });
        }
        const res = await route.fetch({ maxRedirects: 0, timeout: this.navTimeout });
        const status = res.status();
        if (status >= 300 && status < 400) {
          const loc = res.headers()["location"];
          if (loc) {
            const next = new URL(loc, url).toString();
            if (!(await isAllowed(next))) {
              if (blocked.length < 20) blocked.push(`${url} -> ${next}`.slice(0, 300));
              return await route.abort("blockedbyclient");
            }
          }
        }
        return await route.fulfill({ response: res });
      } catch {
        failed.n++;
        return route.abort("failed").catch(() => undefined);
      }
    });
    await ctx.routeWebSocket(/.*/, async (ws) => {
      const httpish = ws.url().replace(/^ws/, "http");
      if (await isAllowed(httpish)) ws.connectToServer();
      else {
        if (blocked.length < 20) blocked.push(ws.url().slice(0, 200));
        await ws.close({ code: 1008, reason: "blocked by design-inspo-mcp" });
      }
    });
    return ctx;
  }

  private async capture(
    browser: Browser,
    url: string,
    viewport: { width: number; height: number },
    mobile: boolean,
    blocked: string[],
    failed: { n: number },
  ): Promise<{ result: ViewportResult; finalUrl: string }> {
    const ctx = await this.guardedContext(browser, viewport, mobile, blocked, failed);
    try {
      const page = await ctx.newPage();
      page.on("dialog", (d) => void d.dismiss().catch(() => undefined));
      page.on("popup", (p) => void p.close().catch(() => undefined));
      let response;
      try {
        response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: this.navTimeout });
      } catch (e) {
        const msg = (e as Error).message.split("\n")[0] ?? "";
        if (/ERR_BLOCKED_BY_CLIENT/.test(msg)) {
          throw new BlockedUrlError(url, `the page (or a redirect) points at a non-public address: ${blocked.join(", ")}`);
        }
        throw new UserFacingError(`Could not load ${url}: ${msg}`);
      }
      if (response && response.status() >= 400) {
        throw new UserFacingError(`${url} answered HTTP ${response.status()}; nothing to analyze.`);
      }
      await page.waitForLoadState("load", { timeout: 15_000 }).catch(() => undefined);
      await page.waitForTimeout(this.settleMs);
      const finalUrl = page.url();
      // Re-check where we ended up (client-side redirects are routed too, but be explicit).
      await assertPublicUrl(finalUrl, this.resolver);

      const shot = await page.screenshot({ type: "jpeg", quality: mobile ? 50 : 60, fullPage: false, timeout: 15_000 });
      const data = (await page.evaluate(extractDesign)) as ExtractResult;
      return {
        finalUrl,
        result: {
          screenshot: {
            mimeType: "image/jpeg",
            base64: shot.toString("base64"),
            width: viewport.width * (mobile ? 2 : 1),
            height: viewport.height * (mobile ? 2 : 1),
          },
          data,
        },
      };
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  /** Opens a public URL in desktop and mobile viewports and measures its design. */
  async analyze(url: string): Promise<SiteAnalysis> {
    const u = await assertPublicUrl(url, this.resolver);
    const browser = await this.getBrowser();
    const blocked: string[] = [];
    const failed = { n: 0 };
    const desktop = await this.capture(browser, u.toString(), DESKTOP, false, blocked, failed);
    const mobile = await this.capture(browser, desktop.finalUrl, MOBILE, true, blocked, failed);
    return {
      requestedUrl: u.toString(),
      finalUrl: desktop.finalUrl,
      analyzedAt: new Date().toISOString(),
      desktop: desktop.result,
      mobile: mobile.result,
      blockedRequests: Array.from(new Set(blocked)),
      failedRequests: failed.n,
    };
  }
}
