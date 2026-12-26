#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AwwwardsClient } from "./awwwards/client.js";
import { Libraries } from "./libraries/library.js";
import { createServer } from "./server.js";
import { NAME, VERSION } from "./version.js";

const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`${NAME} needs Node.js 20 or newer (found ${process.versions.node}).`);
  process.exit(1);
}

// stdout is the MCP channel; all logging goes to stderr.
const debug = process.env.DESIGN_INSPO_DEBUG === "1";
const log = debug ? (m: string) => console.error(`[${NAME}] ${m}`) : undefined;
const { server, close } = createServer({ client: new AwwwardsClient({ log }), libraries: new Libraries(() => ({ log })) });

const shutdown = async () => {
  await close().catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
process.stdin.on("close", () => void shutdown());

await server.connect(new StdioServerTransport());
console.error(`${NAME} ${VERSION} running on stdio`);
