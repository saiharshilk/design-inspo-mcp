import { test } from "node:test";
import assert from "node:assert/strict";
import { ParseError } from "../src/errors.js";
import {
  decodeXml,
  interleave,
  matchesCategory,
  parseAffectUi,
  parseBeuiIndex,
  parseBeuiNative,
  parseHorizonX,
  parseOriginKit,
  parseSitemap,
  rankEntries,
} from "../src/libraries/catalog.js";
import { Libraries, parseComponentPage } from "../src/libraries/library.js";
import { hasChallengeTitle } from "../src/siteClient.js";
import { fixture } from "./helpers.js";

const BE = "https://beui.dev";
const AF = "https://www.affectui.com";
const HX = "https://horizonx.so";
const OK = "https://www.originkit.dev";

test("beUI index: official install slug, off-site and unsafe values dropped", () => {
  const e = parseBeuiIndex(fixture("beui-index.json"), `${BE}/r`, BE);
  assert.deepEqual(e.map((x) => x.slug), ["pull-button", "tiny-chart", "flip-card"]);
  assert.equal(e[0]!.install, "npx shadcn@latest add @beui/pull-button-base");
  assert.equal(e[0]!.free, true);
  assert.equal(e[1]!.install, undefined);
  // Several variants: list them all rather than guessing one.
  assert.equal(e[2]!.install, undefined);
  assert.deepEqual(e[2]!.installVariants, ["npx shadcn@latest add @beui/flip-card-x", "npx shadcn@latest add @beui/flip-card-y"]);
});

test("beUI React Native comes from the sitemap with names marked as derived", () => {
  const e = parseBeuiNative(fixture("beui-sitemap.xml"), `${BE}/sitemap.xml`, BE);
  assert.equal(e.length, 1);
  assert.equal(e[0]!.name, "Slide Button");
  assert.equal(e[0]!.nameFromUrl, true);
});

test("affectUI llms.txt: tier, group and install for free items only", () => {
  const e = parseAffectUi(fixture("affectui-llms.txt"), `${AF}/llms.txt`, AF);
  assert.deepEqual(e.map((x) => [x.name, x.free, x.category]), [
    ["Run Button", true, "components / Buttons"],
    ["Agent Tree", false, "components / Agents"],
    ["Agent / Inbox", false, "screens / App screens"],
  ]);
  assert.equal(e[0]!.description, "Starts an agent run (and stops it)");
  assert.equal(e[0]!.install, `npx shadcn@latest add ${AF}/r/run-button.json`);
  assert.equal(e[1]!.install, undefined);
});

test("HorizonX joins image titles to category sitemaps", () => {
  const e = parseHorizonX(
    fixture("horizonx-images.xml"),
    "images",
    [
      { category: "code", xml: fixture("horizonx-code.xml"), url: "code" },
      { category: "shaders", xml: fixture("horizonx-other.xml"), url: "shaders" },
    ],
    HX,
  );
  assert.deepEqual(e.map((x) => [x.name, x.category, x.nameFromUrl]), [
    ["Soft Button & Glow", "code", undefined],
    ["Wave Field", "shaders", true],
    ["Orb Maker", "tools", undefined],
  ]);
  assert.equal(e[0]!.previewImage, "https://cdn.horizonx.so/a.webp");
  assert.equal(e[0]!.free, undefined);
});

test("OriginKit uses component URLs only", () => {
  const e = parseOriginKit(fixture("originkit-sitemap.xml"), `${OK}/sitemap.xml`, OK);
  assert.deepEqual(e.map((x) => [x.name, x.category]), [["Shine Button", "components"], ["Hero Waves", "sections"]]);
});

test("changed formats raise a clear error instead of empty results", () => {
  const cases = [
    () => parseBeuiIndex("<html></html>", "u", BE),
    () => parseBeuiIndex('{"components":[]}', "u", BE),
    () => parseBeuiIndex("null", "u", BE),
    () => parseAffectUi("# moved", "u", AF),
    () => parseSitemap("<html></html>", "u"),
    () => parseOriginKit('<urlset><url><loc>https://www.originkit.dev/x</loc></url></urlset>', "u", OK),
    () => parseComponentPage("<html><body></body></html>", "u"),
  ];
  for (const c of cases) assert.throws(c, (e: unknown) => e instanceof ParseError && /No results were invented/.test(e.message));
});

test("component page: reads metadata only, survives broken JSON-LD", () => {
  const d = parseComponentPage(fixture("component-page.html"), `${OK}/components/shine-button`);
  assert.equal(d.title, "Shine Button");
  assert.equal(d.description, "A glare sweeps across the button on hover.");
  assert.equal(d.free, true);
  assert.ok(!JSON.stringify(d).includes("secretSource"));
});

test("ranking prefers names and drops weak matches", () => {
  const e = [
    ...parseBeuiIndex(fixture("beui-index.json"), "u", BE),
    ...parseAffectUi(fixture("affectui-llms.txt"), "u", AF),
  ];
  assert.deepEqual(rankEntries(e, "buttons").map((x) => x.slug), ["pull-button", "run-button"]);
  assert.equal(rankEntries(e, "magnetic button")[0]!.slug, "pull-button");
  assert.deepEqual(rankEntries(e, "agent tree")[0]!.slug, "agent-tree");
  assert.deepEqual(rankEntries(e, "zebra"), []);
  assert.equal(matchesCategory(e[1]!, "Charts"), true);
  assert.equal(matchesCategory(e[0]!, "charts"), false);
});

test("interleave gives every library a turn", () => {
  assert.deepEqual(interleave([[1, 2, 3], [], [10]], 3), [1, 10, 2]);
  assert.deepEqual(interleave([[], []], 5), []);
});

test("locate recognises only the four libraries", () => {
  assert.deepEqual(Libraries.locate("https://originkit.dev/components/a/"), { key: "originkit", path: "/components/a", query: "" });
  assert.equal(Libraries.locate("https://affectui.com/components/x")?.key, "affectui");
  assert.equal(Libraries.locate("https://beui.dev.evil.example/r"), undefined);
  assert.equal(Libraries.locate("file:///beui.dev"), undefined);
  assert.equal(Libraries.locate("nope"), undefined);
});

test("XML entities decode once, bad code points are dropped", () => {
  assert.equal(decodeXml("a &amp;lt; b &#39;c&#x27; &#x110000;"), "a &lt; b 'c' ");
});

test("challenge titles count as blocks, mentions of captcha do not", () => {
  assert.equal(hasChallengeTitle("<html><title>Just a moment...</title>"), true);
  assert.equal(hasChallengeTitle(fixture("component-page.html")), false);
});
