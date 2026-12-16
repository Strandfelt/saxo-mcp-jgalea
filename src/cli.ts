#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { runAuthFlow } from './auth.js'
import { KC, STORE_NAME, deleteKeychainMany, writeKeychain } from './keychain.js'
import { buildServer } from './server.js'

const cmd = process.argv[2]

const SETTABLE: Record<string, { service: string; label: string }> = {
  'app-key': { service: KC.appKey, label: 'Saxo app key' },
  'app-secret': { service: KC.appSecret, label: 'Saxo app secret' },
  env: { service: KC.env, label: 'Saxo environment (live/sim)' },
}

if (cmd === 'auth') {
  runAuthFlow().catch((e) => {
    console.error(`auth failed: ${(e as Error).message}`)
    process.exit(1)
  })
} else if (cmd === 'set') {
  runSet(process.argv[3]).catch((e) => {
    console.error(`set failed: ${(e as Error).message}`)
    process.exit(1)
  })
} else if (cmd === 'logout') {
  // Clears tokens and app credentials, e.g. before switching sim <-> live.
  deleteKeychainMany(Object.values(KC))
  console.error(`✓ Removed Saxo tokens and app credentials from ${STORE_NAME}.`)
} else if (cmd === undefined || cmd === 'serve') {
  const server = buildServer()
  const transport = new StdioServerTransport()
  server.connect(transport).catch((e) => {
    console.error(`saxo-mcp: ${(e as Error).message}`)
    process.exit(1)
  })
} else {
  console.error(`unknown command "${cmd}". Usage: saxo-mcp [serve|auth|logout|set <app-key|app-secret|env>]`)
  process.exit(1)
}

async function runSet(name: string | undefined): Promise<void> {
  const item = name ? SETTABLE[name] : undefined
  if (!item) throw new Error(`usage: node dist/cli.js set <${Object.keys(SETTABLE).join('|')}>`)
  const value = (await promptHidden(`${item.label}: `)).trim()
  if (!value) throw new Error('empty value, nothing stored')
  if (name === 'env' && value !== 'live' && value !== 'sim') throw new Error('env must be "live" or "sim"')
  writeKeychain(item.service, value, item.label)
  console.error(`✓ Stored ${name} in ${STORE_NAME}.`)
}

// Reads one line from the terminal without echoing it, so secrets stay out
// of shell history and off the screen.
function promptHidden(prompt: string): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) throw new Error('needs an interactive terminal')
  process.stderr.write(prompt)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
  return new Promise((resolve, reject) => {
    let buf = ''
    const done = (err?: Error) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      process.stderr.write('\n')
      if (err) reject(err)
      else resolve(buf)
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done()
        if (ch === '\u0003') return done(new Error('cancelled'))
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1)
        else if (ch >= ' ') buf += ch
      }
    }
    stdin.on('data', onData)
  })
}
