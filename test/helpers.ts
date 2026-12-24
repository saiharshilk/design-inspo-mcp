import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchResult, Fetcher } from "../src/awwwards/client.js";

// Compiled tests live in build-test/test/, fixtures stay in test/fixtures/.
const FIXTURES = fileURLToPath(new URL("../../test/fixtures/", import.meta.url));

export function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

export function tempDir(prefix = "dimcp-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface RecordingFetcher {
  fetcher: Fetcher;
  calls: { url: string; headers: Record<string, string> }[];
}

/** Test-only fetcher: serves fixture responses by URL. */
export function fixtureFetcher(routes: Record<string, Partial<FetchResult> & { body: string }>): RecordingFetcher {
  const calls: RecordingFetcher["calls"] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const r = routes[url];
    if (!r) return { status: 404, url, body: "not found" };
    return { status: r.status ?? 200, url: r.url ?? url, body: r.body };
  };
  return { fetcher, calls };
}
