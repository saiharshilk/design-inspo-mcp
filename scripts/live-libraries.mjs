// Manual live check (not run in CI): starts the built server over stdio with a real MCP client,
// searches the four component libraries, opens one component page from each, and measures one in Chromium.
// Usage: npm run build && node scripts/live-libraries.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  env: { ...process.env, DESIGN_INSPO_DEBUG: "1" },
  stderr: "inherit",
});
const client = new Client({ name: "live-libraries", version: "0.0.0" });
await client.connect(transport);

let failed = false;
const call = async (name, args) => {
  const started = Date.now();
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
  console.log(`\n=== ${name} ${JSON.stringify(args)} isError=${r.isError === true} ${Date.now() - started}ms`);
  if (r.isError) {
    failed = true;
    console.log(r.content[0].text);
    return undefined;
  }
  return { json: JSON.parse(r.content[0].text), content: r.content };
};

try {
  const all = await call("search_components", { query: "button", limit: 8 });
  if (all) {
    for (const s of all.json.searched) console.log(`${s.library}: ${s.itemsInIndex} items, ${s.matches} matches`);
    if (all.json.failures.length || all.json.searched.length !== 4) {
      failed = true;
      console.log("FAILURES", all.json.failures);
    }
    for (const r of all.json.results) console.log(`- [${r.library}] ${r.name} (${r.category}, free=${r.free}) ${r.url}`);
    // One detail page per library; different sites, so in parallel.
    const firsts = [...new Map(all.json.results.map((r) => [r.library, r])).values()].reverse();
    await Promise.all(
      firsts.map(async (r) => {
        const d = await call("get_component", { url: r.url });
        if (d) console.log(JSON.stringify(d.json, null, 2).slice(0, 1100));
      }),
    );
  }
  const a = await call("analyze_site", { url: "https://beui.dev/components/motion/particle-morph" });
  if (a) {
    console.log(JSON.stringify({ roles: a.json.typography.roles, spacing: a.json.spacing.baseUnitGuess, motion: a.json.motion.libraries }));
    for (const c of a.content) if (c.type === "image") console.log(`[image ${c.mimeType}, ${Buffer.from(c.data, "base64").length} bytes]`);
  }
} finally {
  await client.close();
}
process.exit(failed ? 1 : 0);
