// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineEnv, logLevel, nodeEnv } from '@fiscus/env';
import { z } from 'zod';

export default defineEnv('mcp', {
  NODE_ENV: nodeEnv,
  LOG_LEVEL: logLevel,
  FISCUS_URL: {
    schema: z.url(),
    description:
      'Where your Fiscus is, for the MCP stdio bridge (assistant walkthrough A4): the address you ' +
      'open it at.',
    example: 'http://localhost:8080',
  },
  FISCUS_TOKEN: {
    schema: z.string().regex(/^fsc_/, 'An access token starts with fsc_'),
    description:
      'An access token for the MCP stdio bridge, from Fiscus under Settings → Access tokens. It ' +
      'acts as you, in one household.',
    secret: true,
  },
});
