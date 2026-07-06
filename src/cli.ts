#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { runAuthFlow } from './auth.js'
import { buildServer } from './server.js'

const cmd = process.argv[2]

if (cmd === 'auth') {
  runAuthFlow().catch((e) => {
    console.error(`auth failed: ${(e as Error).message}`)
    process.exit(1)
  })
} else if (cmd === undefined || cmd === 'serve') {
  const server = buildServer()
  const transport = new StdioServerTransport()
  server.connect(transport).catch((e) => {
    console.error(`saxo-mcp: ${(e as Error).message}`)
    process.exit(1)
  })
} else {
  console.error(`unknown command "${cmd}". Usage: saxo-mcp [serve|auth]`)
  process.exit(1)
}
