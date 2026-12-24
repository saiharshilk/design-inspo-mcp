// Runs compiled tests with node:test. Explicit file paths work the same on Node 20, 22 and 24.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function find(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return find(p);
    return name.endsWith(".test.js") ? [p] : [];
  });
}

const files = find("build-test/test").sort();
if (files.length === 0) {
  console.error("No compiled test files found in build-test/test");
  process.exit(1);
}
const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
