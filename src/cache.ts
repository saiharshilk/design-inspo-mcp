import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface CacheEntry {
  url: string;
  storedAt: number;
  body: string;
}

export function defaultCacheDir(): string {
  if (process.env.DESIGN_INSPO_CACHE_DIR) return process.env.DESIGN_INSPO_CACHE_DIR;
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "design-inspo-mcp");
}

/** Small JSON-file cache on local disk, one file per key, with a fixed TTL. */
export class DiskCache {
  constructor(
    readonly dir: string = defaultCacheDir(),
    readonly ttlMs: number = DAY_MS,
    private readonly now: () => number = Date.now,
  ) {}

  private file(key: string): string {
    const h = createHash("sha256").update(key).digest("hex");
    return join(this.dir, `${h}.json`);
  }

  async get(key: string): Promise<string | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.file(key), "utf8");
    } catch {
      return undefined;
    }
    try {
      const e = JSON.parse(raw) as CacheEntry;
      if (e.url !== key || typeof e.body !== "string") return undefined;
      if (this.now() - e.storedAt > this.ttlMs) {
        await rm(this.file(key), { force: true });
        return undefined;
      }
      return e.body;
    } catch {
      return undefined; // corrupt entry: treat as miss
    }
  }

  async set(key: string, body: string): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const entry: CacheEntry = { url: key, storedAt: this.now(), body };
    const target = this.file(key);
    const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(tmp, JSON.stringify(entry), "utf8");
    await rename(tmp, target);
  }
}
