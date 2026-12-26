/** Spawns the compiled server over stdio and lists tools/prompts (no network used). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { tempDir } from "./helpers.js";

test("stdio server starts and lists tools and prompts", async () => {
  const entry = fileURLToPath(new URL("../src/index.js", import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...process.env, DESIGN_INSPO_CACHE_DIR: tempDir() } as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name: "stdio-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools;
    assert.deepEqual(tools.map((t) => t.name).sort(), ["analyze_site", "design_brief", "get_component", "get_site", "search_components", "search_inspiration"]);
    const search = tools.find((t) => t.name === "search_inspiration")!;
    assert.ok(search.inputSchema.properties && "award" in search.inputSchema.properties);
    assert.equal((await client.listPrompts()).prompts[0]!.name, "inspired_build");
    assert.equal(client.getServerVersion()?.name, "design-inspo-mcp");
  } finally {
    await client.close();
  }
});
