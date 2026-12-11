/**
 * HTTP entry point. ChatGPT (developer mode) connects to https://<tunnel>/mcp.
 *
 * Streamable HTTP in stateless mode: each POST gets a fresh McpServer + transport.
 * All app state lives in src/session (keyed by the user's openai/subject), so nothing is lost
 * between requests, and the shared Repliers queue/cache live in the provider singleton.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { config } from "./config.js";
import { getProvider, getProviderStats } from "./provider/RepliersProvider.js";
import { storeStats } from "./session/store.js";
import { registerHomeFinder } from "./tools/register.js";
import { WIDGET_BUILD_PATH } from "./widget/resource.js";
import { existsSync } from "node:fs";

const provider = getProvider();

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "austin-home-finder", version: "0.1.0" });
  registerHomeFinder(server, provider);
  return server;
}

function cors(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type,mcp-session-id,mcp-protocol-version,authorization");
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    // Stateless server: no standalone SSE stream or session teardown.
    res.writeHead(405, { "content-type": "application/json", allow: "POST" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
    return;
  }
  let body: unknown;
  try {
    body = await readJson(req);
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }));
    return;
  }
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

const http = createServer(async (req, res) => {
  cors(res);
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
    } else if (url.pathname === "/mcp") {
      await handleMcp(req, res);
    } else if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          repliers_key_set: Boolean(config.repliersApiKey),
          widget: existsSync(WIDGET_BUILD_PATH) ? "built" : "stub",
          ...getProviderStats(),
          sessions: storeStats(),
        }),
      );
    } else {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("Austin home finder MCP server. Connect ChatGPT to /mcp.");
    }
  } catch (err) {
    console.error("[http]", err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }));
  }
});

http.listen(config.port, () => {
  console.log(`Austin home finder MCP server on http://localhost:${config.port}/mcp`);
  if (!config.repliersApiKey) console.warn("REPLIERS_API_KEY is not set; searches will fail. Copy .env.example to .env.");
});
