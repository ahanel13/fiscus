#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
import { loadEnvOrExit } from '@fiscus/env';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import mcpEnv from './env.js';

// The stdio bridge (#208, assistant walkthrough A4): for MCP clients that run a command, like
// Claude Desktop. It speaks stdio to the client and passes every tool list and call to Fiscus's
// MCP endpoint, with the access token. Fiscus decides what the token may see and do.

const env = loadEnvOrExit(mcpEnv);

const remote = new Client({ name: 'fiscus-mcp-bridge', version: '1.0.0' });
await remote.connect(
  new StreamableHTTPClientTransport(new URL('/api/v1/mcp', env.FISCUS_URL), {
    requestInit: { headers: { authorization: `Bearer ${env.FISCUS_TOKEN}` } },
  }),
);

const server = new Server(
  { name: 'fiscus', title: 'Fiscus', version: '1.0.0' },
  {
    capabilities: { tools: {} },
    ...(remote.getInstructions() ? { instructions: remote.getInstructions() } : {}),
  },
);
server.setRequestHandler(ListToolsRequestSchema, (req) => remote.listTools(req.params));
server.setRequestHandler(CallToolRequestSchema, (req) => remote.callTool(req.params));
await server.connect(new StdioServerTransport());
