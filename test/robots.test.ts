import { test } from "node:test";
import assert from "node:assert/strict";
import { Robots } from "../src/robots.js";
import { fixture } from "./helpers.js";

const UA = "design-inspo-mcp";
const r = new Robots(fixture("robots.txt"));

test("allowed Awwwards paths", () => {
  for (const p of ["/websites/", "/websites/sites_of_the_day/", "/websites/3d/", "/websites/%23FFFFFF/", "/sites/alpha-studio", "/robots.txt"]) {
    assert.equal(r.isAllowed(p, UA), true, p);
  }
});

test("disallowed Awwwards paths", () => {
  for (const p of [
    "/websites/?page=2",
    "/websites/?category=x",
    "/inspiration/search",
    "/inspiration/search?text=a",
    "/search-websites",
    "/gallery/",
    "/gallery/abc",
    "/elements/foo",
    "/feed",
    "/someone/favourites?page=2",
  ]) {
    assert.equal(r.isAllowed(p, UA), false, p);
  }
});

test("$ anchors the end of the path", () => {
  assert.equal(r.isAllowed("/alice/likes", UA), false);
  assert.equal(r.isAllowed("/alice/likes/more", UA), true);
});

test("specific user-agent groups take precedence", () => {
  assert.equal(r.isAllowed("/sites/x", "SiteSucker/2.0"), false);
});

test("longest match wins; Allow wins ties; empty Disallow allows all", () => {
  const rr = new Robots("User-agent: *\nDisallow: /a/\nAllow: /a/b/\nDisallow: /c\nAllow: /c\n\nUser-agent: other\nDisallow:\n");
  assert.equal(rr.isAllowed("/a/x", UA), false);
  assert.equal(rr.isAllowed("/a/b/x", UA), true);
  assert.equal(rr.isAllowed("/c", UA), true);
  assert.equal(rr.isAllowed("/anything", "other-bot"), true);
  assert.equal(new Robots("").isAllowed("/x", UA), true);
});
