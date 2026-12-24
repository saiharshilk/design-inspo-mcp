import { test } from "node:test";
import assert from "node:assert/strict";
import { DiskCache } from "../src/cache.js";
import { AwwwardsClient, looksLikeChallenge } from "../src/awwwards/client.js";
import { BlockedError, RobotsDisallowedError, UserFacingError } from "../src/errors.js";
import { RateLimiter } from "../src/rateLimiter.js";
import { USER_AGENT } from "../src/version.js";
import { fixture, fixtureFetcher, tempDir } from "./helpers.js";

const O = "https://www.awwwards.com";
const fastLimiter = () => new RateLimiter(0);

function make(routes: Parameters<typeof fixtureFetcher>[0], limiter = fastLimiter()) {
  const rec = fixtureFetcher({ [`${O}/robots.txt`]: { body: fixture("robots.txt") }, ...routes });
  const client = new AwwwardsClient({ fetcher: rec.fetcher, cache: new DiskCache(tempDir()), limiter });
  return { client, calls: rec.calls };
}

test("fetches allowed pages with an honest User-Agent and caches them", async () => {
  const { client, calls } = make({ [`${O}/websites/3d/`]: { body: fixture("listing.html") } });
  const a = await client.getPage("/websites/3d/");
  assert.equal(a.fromCache, false);
  const b = await client.getPage("/websites/3d/");
  assert.equal(b.fromCache, true);
  assert.deepEqual(calls.map((c) => c.url), [`${O}/robots.txt`, `${O}/websites/3d/`]);
  assert.equal(calls[1]!.headers["User-Agent"], USER_AGENT);
  assert.match(USER_AGENT, /^design-inspo-mcp\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\//);
});

test("refuses robots-disallowed paths without requesting them", async () => {
  const { client, calls } = make({});
  await assert.rejects(client.getPage("/websites/?page=2"), RobotsDisallowedError);
  await assert.rejects(client.getPage("/inspiration/search?text=a"), RobotsDisallowedError);
  await assert.rejects(client.getPage("/gallery/x"), RobotsDisallowedError);
  assert.deepEqual(calls.map((c) => c.url), [`${O}/robots.txt`]);
});

test("every request goes through the rate limiter", async () => {
  let scheduled = 0;
  const limiter = new RateLimiter(0);
  const orig = limiter.schedule.bind(limiter);
  limiter.schedule = (fn) => {
    scheduled++;
    return orig(fn);
  };
  const { client } = make({ [`${O}/sites/a`]: { body: fixture("site.html") }, [`${O}/sites/b`]: { body: fixture("site.html") } }, limiter);
  await client.getPage("/sites/a");
  await client.getPage("/sites/b");
  assert.equal(scheduled, 3); // robots + 2 pages
});

test("HTTP 403/429 trips a session-wide stop with no retries", async () => {
  const { client, calls } = make({ [`${O}/sites/a`]: { status: 429, body: "slow down" }, [`${O}/sites/b`]: { body: fixture("site.html") } });
  await assert.rejects(client.getPage("/sites/a"), (e: unknown) => {
    assert.ok(e instanceof BlockedError);
    assert.match((e as Error).message, /blocking automated requests \(HTTP 429/);
    return true;
  });
  await assert.rejects(client.getPage("/sites/b"), BlockedError);
  assert.equal(calls.filter((c) => c.url.endsWith("/sites/b")).length, 0);
});

test("challenge pages count as blocks", async () => {
  assert.equal(looksLikeChallenge("<html><title>Just a moment...</title></html>"), true);
  assert.equal(looksLikeChallenge(fixture("listing.html")), false);
  const { client } = make({ [`${O}/sites/a`]: { body: "<html><title>Just a moment...</title><div id=cf-challenge></div></html>" } });
  await assert.rejects(client.getPage("/sites/a"), BlockedError);
});

test("404 and off-site redirects give clear errors", async () => {
  const { client } = make({ [`${O}/sites/gone`]: { status: 404, body: "" }, [`${O}/sites/moved`]: { url: "https://elsewhere.example/", body: "<html></html>" } });
  await assert.rejects(client.getPage("/sites/gone"), /Not found on Awwwards/);
  await assert.rejects(client.getPage("/sites/moved"), /redirected .* to another site/);
});

test("missing robots.txt (5xx) means no fetching", async () => {
  const rec = fixtureFetcher({ [`${O}/robots.txt`]: { status: 500, body: "" } });
  const client = new AwwwardsClient({ fetcher: rec.fetcher, cache: new DiskCache(tempDir()), limiter: fastLimiter() });
  await assert.rejects(client.getPage("/sites/a"), (e: unknown) => e instanceof UserFacingError && /robots\.txt/.test((e as Error).message));
  assert.equal(rec.calls.length, 1);
});
