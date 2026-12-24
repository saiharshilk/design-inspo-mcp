import { test } from "node:test";
import assert from "node:assert/strict";
import { nearestAwwwardsColor, planListing, slugify } from "../src/awwwards/filters.js";
import { UserFacingError } from "../src/errors.js";

test("slugify matches Awwwards link slugs", () => {
  assert.equal(slugify("Web & Interactive"), "web-interactive");
  assert.equal(slugify("Gestures / Interaction"), "gestures-interaction");
  assert.equal(slugify("Three.js"), "three-js");
  assert.equal(slugify("  3D "), "3d");
  assert.equal(slugify("Art & Illustration"), "art-illustration");
});

test("nearestAwwwardsColor maps to the fixed swatches", () => {
  assert.equal(nearestAwwwardsColor("#1981C8"), "1981C8");
  assert.equal(nearestAwwwardsColor("1981c8"), "1981C8");
  assert.equal(nearestAwwwardsColor("#000"), "404040");
  assert.equal(nearestAwwwardsColor("#fff"), "FFFFFF");
  assert.equal(nearestAwwwardsColor("blue"), "1981C8");
  assert.equal(nearestAwwwardsColor("#ff0000"), "B42625");
  assert.throws(() => nearestAwwwardsColor("blurple"), UserFacingError);
});

test("planListing: no filters -> /websites/", () => {
  assert.deepEqual(planListing({}), { path: "/websites/", pathFilter: "none (latest honoured sites)", clientFilters: [], color: undefined });
});

test("planListing: one filter per path with priority award > color > technology > category > tag", () => {
  const p = planListing({ award: "sotd", category: "Portfolio", technology: "Three.js", tag: "Minimal", color: "blue" });
  assert.equal(p.path, "/websites/sites_of_the_day/");
  assert.deepEqual(p.clientFilters, [
    { kind: "technology", value: "Three.js" },
    { kind: "category", value: "Portfolio" },
    { kind: "tag", value: "Minimal" },
  ]);
  assert.match(p.ignored![0]!, /^color=#1981C8 \(Awwwards can only filter colour through the URL/);
  assert.equal(planListing({ color: "#49abe8", tag: "Minimal" }).ignored, undefined);
  assert.equal(planListing({ color: "#49abe8", tag: "Minimal" }).path, "/websites/%2349ABE8/");
  assert.equal(planListing({ technology: "Three.js", category: "Portfolio" }).path, "/websites/three-js/");
  assert.equal(planListing({ category: "Portfolio", tag: "Minimal" }).path, "/websites/portfolio/");
  assert.equal(planListing({ tag: "Minimal" }).path, "/websites/minimal/");
});

test("planListing never produces query strings or disallowed paths", () => {
  const p = planListing({ tag: "../../search?x=1" });
  assert.equal(p.path, "/websites/search-x-1/");
  assert.ok(!p.path.includes("?"));
  assert.throws(() => planListing({ tag: "!!!" }), UserFacingError);
});
