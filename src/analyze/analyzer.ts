import { chromium, type Browser, type BrowserContext } from "playwright";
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
 * Network seam for the browser. Returns ONE hop (never follows redirects).
 * "native" means: use Playwright's request API for this hop. Tests inject fixtures here.
 */
export type Upstream = (req: UpstreamRequest) => Promise<UpstreamResponse | "native">;

const MAX_REDIRECTS = 10;

export interface AnalyzerOptions {
  resolver?: Resolver;
  upstream?: Upstream;
  navigationTimeoutMs?: number;
  settleMs?: number;
  /** Max wait for network idle after load (preloaders). */
  networkIdleMs?: number;
  launch?: () => Promise<Browser>;
}

export interface ViewportResult {
  /** Missing when the screenshot could not be taken in time (data is still returned). */
  screenshot?: { mimeType: "image/jpeg"; base64: string; width: number; height: number };
  screenshotError?: string;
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
  private readonly networkIdleMs: number;
  private readonly launch: () => Promise<Browser>;
  private browser?: Promise<Browser>;

  constructor(opts: AnalyzerOptions = {}) {
    this.resolver = opts.resolver ?? systemResolver;
    this.upstream = opts.upstream ?? (async () => "native");
    this.navTimeout = opts.navigationTimeoutMs ?? 30_000;
    this.settleMs = opts.settleMs ?? 3_000;
    this.networkIdleMs = opts.networkIdleMs ?? 12_000;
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
    resolveMain: { fn?: (url: string) => Promise<{ finalUrl: string; status: number }> },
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

    // One network hop, never following redirects.
    const hop = async (req: UpstreamRequest): Promise<UpstreamResponse> => {
      const injected = await this.upstream(req);
      if (injected !== "native") return injected;
      const res = await ctx.request.fetch(req.url, {
        method: req.method,
        headers: req.headers,
        data: req.postData ?? undefined,
        maxRedirects: 0,
        timeout: this.navTimeout,
        failOnStatusCode: false,
      });
      const headers = { ...res.headers() };
      // The body we hand back is already decoded.
      delete headers["content-encoding"];
      delete headers["content-length"];
      return { status: res.status(), headers, body: await res.body() };
    };

    /**
     * Follows redirects ourselves, checking every hop against the URL guard. The browser
     * only ever receives the final non-redirect response, so Chromium never follows a
     * redirect on its own (it would not pass through this handler if it did).
     */
    const follow = async (first: UpstreamRequest): Promise<{ finalUrl: string; res: UpstreamResponse }> => {
      let req = first;
      for (let i = 0; i <= MAX_REDIRECTS; i++) {
        if (!(await isAllowed(req.url))) {
          if (blocked.length < 20) blocked.push(i === 0 ? req.url.slice(0, 200) : `redirect -> ${req.url.slice(0, 200)}`);
          throw new BlockedUrlError(first.url, `it leads to the non-public address ${req.url.slice(0, 200)}`);
        }
        const res = await hop(req);
        const loc = res.status >= 300 && res.status < 400 ? res.headers["location"] ?? res.headers["Location"] : undefined;
        if (!loc) return { finalUrl: req.url, res };
        const next = new URL(loc, req.url).toString();
        const keepBody = res.status === 307 || res.status === 308;
        req = {
          url: next,
          method: keepBody ? req.method : "GET",
          headers: req.headers,
          postData: keepBody ? req.postData : null,
        };
      }
      throw new UserFacingError(`Too many redirects starting at ${first.url}`);
    };

    const prefetched = new Map<string, UpstreamResponse>();
    resolveMain.fn = async (url: string) => {
      const { finalUrl, res } = await follow({ url, method: "GET", headers: {}, postData: null });
      prefetched.set(finalUrl, res);
      return { finalUrl, status: res.status };
    };

    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = req.url();
      try {
        const pre = prefetched.get(url);
        if (pre && req.isNavigationRequest()) {
          prefetched.delete(url);
          return await route.fulfill({ status: pre.status, headers: pre.headers, body: pre.body });
        }
        const { res } = await follow({ url, method: req.method(), headers: req.headers(), postData: req.postDataBuffer() });
        return await route.fulfill({ status: res.status, headers: res.headers, body: res.body });
      } catch (e) {
        if (!(e instanceof BlockedUrlError)) failed.n++;
        return route.abort(e instanceof BlockedUrlError ? "blockedbyclient" : "failed").catch(() => undefined);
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
    const resolveMain: { fn?: (url: string) => Promise<{ finalUrl: string; status: number }> } = {};
    const ctx = await this.guardedContext(browser, viewport, mobile, blocked, failed, resolveMain);
    try {
      // Resolve the main document's redirect chain first (every hop checked), then
      // navigate straight to the final URL so the page has the right base URL.
      let target: string;
      try {
        target = (await resolveMain.fn!(url)).finalUrl;
      } catch (e) {
        if (e instanceof UserFacingError) throw e;
        throw new UserFacingError(`Could not load ${url}: ${(e as Error).message.split("\n")[0]}`);
      }
      const page = await ctx.newPage();
      page.on("dialog", (d) => void d.dismiss().catch(() => undefined));
      page.on("popup", (p) => void p.close().catch(() => undefined));
      let response;
      try {
        response = await page.goto(target, { waitUntil: "domcontentloaded", timeout: this.navTimeout });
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
      // Award sites often show a preloader; give assets a chance to finish (capped),
      // then let intro animations settle before measuring.
      await page.waitForLoadState("networkidle", { timeout: this.networkIdleMs }).catch(() => undefined);
      await page.waitForTimeout(this.settleMs);
      const finalUrl = page.url();
      // Re-check where we ended up (client-side redirects are routed too, but be explicit).
      await assertPublicUrl(finalUrl, this.resolver);

      // Measure first (fast), then screenshot. Pages with busy WebGL canvases can make
      // screenshots slow; capture at CSS pixel scale and never let a slow one fail the call.
      const data = (await page.evaluate(extractDesign)) as ExtractResult;
      let screenshot: ViewportResult["screenshot"];
      let screenshotError: string | undefined;
      try {
        const shot = await page.screenshot({
          type: "jpeg",
          quality: mobile ? 55 : 60,
          fullPage: false,
          scale: "css",
          animations: "disabled",
          timeout: 30_000,
        });
        screenshot = { mimeType: "image/jpeg", base64: shot.toString("base64"), width: viewport.width, height: viewport.height };
      } catch (e) {
        screenshotError = `screenshot unavailable: ${(e as Error).message.split("\n")[0]}`;
      }
      return { finalUrl, result: { screenshot, screenshotError, data } };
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
