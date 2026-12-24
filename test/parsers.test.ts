import { test } from "node:test";
import assert from "node:assert/strict";
import { parseListing, parseSite } from "../src/awwwards/parsers.js";
import { ParseError } from "../src/errors.js";
import { fixture } from "./helpers.js";

test("parseListing extracts cards with creator, awards, tags and live URL", () => {
  const items = parseListing(fixture("listing.html"), "https://www.awwwards.com/websites/");
  assert.deepEqual(items.map((i) => i.slug), ["alpha-studio", "beta-goods", "gamma-lab"]);
  const a = items[0]!;
  assert.equal(a.title, "Alpha Studio");
  assert.equal(a.creator, "Alpha Team");
  assert.equal(a.creatorUrl, "https://www.awwwards.com/alpha-team/");
  assert.equal(a.awwwardsUrl, "https://www.awwwards.com/sites/alpha-studio");
  assert.equal(a.liveUrl, "https://alpha-studio.example/");
  assert.equal(a.thumbnailUrl, "https://assets.example/thumb_440/alpha.jpg");
  assert.equal(a.date, "2026-12-24");
  assert.deepEqual(a.tags, ["Portfolio", "Web & Interactive", "Three.js", "Typography"]);
  assert.deepEqual(a.awards, [
    { code: "DEV", name: "Developer Award" },
    { code: "SOTD", name: "Site Of The Day", date: "Dec 24, 2026" },
  ]);
  assert.equal(items[1]!.creator, "Beta & Co");
  assert.deepEqual(items[1]!.awards, [{ code: "AH", name: "Product Honors", date: "Nov 2026" }]);
});

test("parseListing skips non-submission cards and drops non-http live links", () => {
  const items = parseListing(fixture("listing.html"), "x");
  assert.ok(!items.some((i) => i.slug === "promo-banner"));
  const g = items.find((i) => i.slug === "gamma-lab")!;
  assert.equal(g.title, "Gamma Lab");
  assert.equal(g.liveUrl, undefined);
});

test("parseListing throws a clear ParseError when the markup changed", () => {
  assert.throws(() => parseListing(fixture("listing-changed.html"), "https://www.awwwards.com/websites/x/"), (e: unknown) => {
    assert.ok(e instanceof ParseError);
    assert.match((e as Error).message, /Could not parse the site grid/);
    assert.match((e as Error).message, /No results were invented/);
    return true;
  });
});

test("parseSite extracts details, palette, tags, fonts and score", () => {
  const s = parseSite(fixture("site.html"), "alpha-studio", "https://www.awwwards.com/sites/alpha-studio");
  assert.equal(s.title, "Alpha Studio");
  assert.equal(s.liveUrl, "https://alpha-studio.example/");
  assert.equal(s.awardHeadline, "Site of the Day - Dec 24, 2026");
  assert.deepEqual(s.score, { label: "SOTD / SCORE", value: 7.42, outOf: 10 });
  assert.deepEqual(s.credits, [
    { name: "Alpha Team", profileUrl: "https://www.awwwards.com/alpha-team/" },
    { name: "Jane Doe", profileUrl: "https://www.awwwards.com/jane.doe/" },
  ]);
  assert.deepEqual(s.palette, ["#0F0F0F", "#F4EFE6"]);
  assert.deepEqual(s.tags.map((t) => t.name), ["Portfolio", "Three.js"]);
  assert.equal(s.tags[1]!.url, "https://www.awwwards.com/websites/three-js/");
  assert.deepEqual(s.fonts.map((f) => f.name), ["Neue Montreal", "Editorial New"]);
  assert.match(s.description ?? "", /^A small studio site/);
  assert.equal(s.imageUrl, "https://assets.example/submissions/alpha.jpg");
});

test("parseSite fails clearly on a page without a title", () => {
  assert.throws(() => parseSite("<html><body><p>nothing</p></body></html>", "x", "u"), ParseError);
});
