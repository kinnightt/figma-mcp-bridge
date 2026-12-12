#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Node } from "./node.js";
import { Election } from "./election.js";
import { registerTools } from "./tools.js";
import { VERSION } from "./version.js";

/** Sent to every MCP client on connect; mirrors skills/figma-bridge-design/SKILL.md. */
const DESIGN_RULES = `Design rules when you create or edit layouts (follow them unless the user explicitly asks otherwise):
1. Build with auto layout. Every container is a frame with layoutMode HORIZONTAL or VERTICAL, padding and itemSpacing; size children with layoutSizingHorizontal / layoutSizingVertical (FILL or HUG). Prefer build_tree (or create_frame with layoutMode) over positioning by x/y.
2. NEVER draw a separate rectangle as a background, card, button, chip or plate. Put the fill, corner radius, stroke and effects on the frame that holds the content. Rectangles are only for real shapes (image placeholder, divider, decoration).
3. Use absolute positions only for elements that really overlap.
4. Reuse the styles, variables and components that already exist in the file.`;

// Overridable so a fork/test instance can run beside a stock 1994 bridge
// without joining its leader election. The plugin must be built with the
// matching VITE_FIGMA_BRIDGE_WS URL (which must also be listed in the
// plugin manifest's networkAccess.allowedDomains).
function resolvePort(): number {
  const raw = process.env.FIGMA_BRIDGE_PORT;
  if (raw === undefined) return 1994;
  const port = Number(raw.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    // An explicitly set but invalid value must not silently join the stock
    // bridge on 1994 — fail loudly instead.
    console.error(`Invalid FIGMA_BRIDGE_PORT "${raw}" — expected an integer between 1 and 65535`);
    process.exit(1);
  }
  return port;
}
const PORT = resolvePort();

// The leader endpoints have no authentication and serve the open Figma
// documents, so by default only processes on this machine can reach them.
// Set an all-interfaces address (0.0.0.0 or ::) only when the plugin runs on
// another host, such as a VM or container setup. Followers reach the leader
// through localhost, so any address that localhost does not resolve to (a
// LAN IP, or another 127.x address) would leave them unable to find it.
const ALLOWED_HOSTS = ["127.0.0.1", "::1", "0.0.0.0", "::"];
function resolveHost(): string {
  const raw = process.env.FIGMA_BRIDGE_HOST;
  if (raw === undefined) return "127.0.0.1";
  const host = raw.trim();
  if (!ALLOWED_HOSTS.includes(host)) {
    console.error(
      `Invalid FIGMA_BRIDGE_HOST "${raw}" — expected one of ${ALLOWED_HOSTS.join(", ")}`
    );
    process.exit(1);
  }
  return host;
}
const HOST = resolveHost();

async function main(): Promise<void> {
  const node = new Node(PORT, HOST);
  const election = new Election(PORT, node);
  await election.start();

  let transport: StdioServerTransport | null = null;
  let shuttingDown = false;
  const shutdown = async (reason: string, code: number = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`Shutting down (${reason})...`);

    const force = setTimeout(() => {
      console.error("Shutdown timeout exceeded, forcing exit");
      process.exit(code);
    }, 5000);
    force.unref();

    election.stop();
    node.stop();
    if (transport) {
      try {
        await transport.close();
      } catch (err) {
        console.error("Transport close error:", err);
      }
    }
    process.exit(code);
  };

  process.stdin.on("end", () => void shutdown("stdin end"));
  process.stdin.on("close", () => void shutdown("stdin close"));

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGHUP", () => void shutdown("SIGHUP"));

  process.on("uncaughtException", async (err) => {
    console.error("Uncaught exception:", err);
    await shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
  });

  const server = new McpServer(
    {
      name: "figma-bridge",
      version: VERSION,
    },
    {
      instructions:
        DESIGN_RULES +
        "\n\nBridge to the Figma desktop app through a companion Figma plugin that the user has to import and run themselves. " +
        'If list_files returns no files or a call says no plugin is connected, do not just report an error: tell the user what to do, in plain words and in their language: run Plugins > Development > Figma MCP Bridge in Figma desktop (import plugin/manifest.json first if it is not in the list); if the plugin says "Disconnected", quit this AI app completely and open it again. ' +
        'Never tell the user that "the server is not running": for them the server IS the AI app, so say "open your AI app" (or "quit it and open it again"). ' +
        "Never ask the user to run commands or scripts to get changes into Figma, and do not write your own client for the bridge: use the figma-bridge tools only.",
    }
  );

  registerTools(server, node, PORT);

  console.error(`Starting MCP server (role: ${node.roleName})`);

  transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
