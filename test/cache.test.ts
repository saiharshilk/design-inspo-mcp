import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DAY_MS, DiskCache } from "../src/cache.js";
import { tempDir } from "./helpers.js";

test("cache stores and returns entries", async () => {
  const c = new DiskCache(tempDir());
  assert.equal(await c.get("https://a/"), undefined);
  await c.set("https://a/", "<html>a</html>");
  assert.equal(await c.get("https://a/"), "<html>a</html>");
  assert.equal(await c.get("https://b/"), undefined);
});

test("cache entries expire after 24h", async () => {
  let now = 1_000_000;
  const dir = tempDir();
  const c = new DiskCache(dir, DAY_MS, () => now);
  await c.set("k", "v");
  now += DAY_MS - 1;
  assert.equal(await c.get("k"), "v");
  now += 2;
  assert.equal(await c.get("k"), undefined);
  assert.equal(readdirSync(dir).length, 0, "expired file is removed");
});

test("corrupt cache files are treated as misses", async () => {
  const dir = tempDir();
  const c = new DiskCache(dir);
  await c.set("k", "v");
  const f = readdirSync(dir)[0]!;
  writeFileSync(join(dir, f), "{not json");
  assert.equal(await c.get("k"), undefined);
});

test("cache uses hashed file names (no URL in the path)", async () => {
  const dir = tempDir();
  await new DiskCache(dir).set("https://www.awwwards.com/sites/x?y=../../etc", "v");
  const [f] = readdirSync(dir);
  assert.match(f!, /^[0-9a-f]{64}\.json$/);
});
