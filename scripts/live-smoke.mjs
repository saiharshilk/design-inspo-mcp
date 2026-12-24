// Manual live check (not run in CI): starts the built server over stdio with a real MCP
// client and calls search_inspiration, get_site and analyze_site against the real web.
// Makes 3 Awwwards requests at most (robots.txt, one listing, one site page), 2s apart.
// Usage: npm run build && node scripts/live-smoke.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  env: { ...process.env, DESIGN_INSPO_DEBUG: "1" },
  stderr: "inherit",
});
const client = new Client({ name: "live-smoke", version: "0.0.0" });
await client.connect(transport);

const show = (label, r) => {
  console.log(`\n=== ${label} (isError=${r.isError === true}) ===`);
  for (const c of r.content) {
    if (c.type === "text") console.log(c.text.length > 4000 ? c.text.slice(0, 4000) + "\n…[truncated for display]" : c.text);
    else if (c.type === "image") console.log(`[image ${c.mimeType}, ${Buffer.from(c.data, "base64").length} bytes]`);
  }
};

try {
  const search = await client.callTool({ name: "search_inspiration", arguments: { award: "sotd", limit: 3 } });
  show("search_inspiration", search);
  if (search.isError) process.exit(1);
  const first = JSON.parse(search.content[0].text).results[0];

  const site = await client.callTool({ name: "get_site", arguments: { slug: first.slug } });
  show("get_site", site);
  if (site.isError) process.exit(1);
  const live = JSON.parse(site.content[0].text).liveUrl;

  const analysis = await client.callTool({ name: "analyze_site", arguments: { url: live } });
  show("analyze_site", analysis);
  if (analysis.isError) process.exit(1);
} finally {
  await client.close();
}
