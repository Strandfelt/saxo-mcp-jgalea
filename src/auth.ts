// Saxo OAuth (Authorization Code flow) + token lifecycle.
//
// Access tokens are short-lived (~20 min); we refresh ~60s before expiry
// using the stored refresh token. The one-time `saxo-mcp auth` command runs
// a local callback server to capture the authorization code.

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { KC, readKeychain, writeKeychain } from './keychain.js'

export type SaxoEnv = 'live' | 'sim'

export const ENDPOINTS: Record<SaxoEnv, { api: string; authorize: string; token: string }> = {
  live: {
    api: 'https://gateway.saxobank.com/openapi',
    authorize: 'https://live.logonvalidation.net/authorize',
    token: 'https://live.logonvalidation.net/token',
  },
  sim: {
    api: 'https://gateway.saxobank.com/sim/openapi',
    authorize: 'https://sim.logonvalidation.net/authorize',
    token: 'https://sim.logonvalidation.net/token',
  },
}

export function currentEnv(): SaxoEnv {
  const fromEnv = process.env.SAXO_ENV
  if (fromEnv === 'live' || fromEnv === 'sim') return fromEnv
  const fromKc = readKeychain(KC.env)
  return fromKc === 'sim' ? 'sim' : 'live'
}

interface TokenResponse {
  access_token: string
  refresh_token: string
  expires_in: number
}

function basicAuth(appKey: string, appSecret: string): string {
  return `Basic ${Buffer.from(`${appKey}:${appSecret}`).toString('base64')}`
}

function storeTokens(json: TokenResponse): void {
  const expiresAt = Date.now() + json.expires_in * 1000
  writeKeychain(KC.accessToken, json.access_token, 'Saxo access token')
  writeKeychain(KC.refreshToken, json.refresh_token, 'Saxo refresh token')
  writeKeychain(KC.expiresAt, String(expiresAt), 'Saxo token expiry (ms)')
}

// Serialize refreshes: concurrent tool calls that all see an expired token
// share one in-flight refresh instead of racing (refresh tokens rotate).
let inflightRefresh: Promise<string | null> | null = null

export async function getValidAccessToken(env: SaxoEnv): Promise<string> {
  const token = readKeychain(KC.accessToken)
  const expiresAtStr = readKeychain(KC.expiresAt)
  if (token && expiresAtStr && Date.now() < Number(expiresAtStr) - 60_000) {
    return token
  }
  if (!inflightRefresh) {
    inflightRefresh = refreshAccessToken(env).finally(() => {
      inflightRefresh = null
    })
  }
  const refreshed = await inflightRefresh
  if (!refreshed) {
    throw new Error(
      'No valid Saxo token. Run `saxo-mcp auth` once to complete the OAuth flow ' +
        '(requires app key/secret in Keychain; see README).',
    )
  }
  return refreshed
}

async function refreshAccessToken(env: SaxoEnv): Promise<string | null> {
  const appKey = readKeychain(KC.appKey)
  const appSecret = readKeychain(KC.appSecret)
  const refreshToken = readKeychain(KC.refreshToken)
  if (!appKey || !appSecret || !refreshToken) return null

  const res = await fetch(ENDPOINTS[env].token, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(appKey, appSecret),
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      // Saxo's documented refresh example includes redirect_uri; harmless
      // when not enforced, required if it is.
      redirect_uri: REDIRECT_URI,
    }),
  })
  if (!res.ok) {
    console.error(`saxo-mcp: token refresh failed: HTTP ${res.status} ${await res.text()}`)
    return null
  }
  const json = (await res.json()) as TokenResponse
  storeTokens(json)
  return json.access_token
}

// ── one-time interactive auth ────────────────────────────────────────────

const CALLBACK_PORT = Number(process.env.SAXO_CALLBACK_PORT ?? 3247)
const REDIRECT_URI = validateRedirectUri(
  process.env.SAXO_REDIRECT_URI ?? `http://localhost:${CALLBACK_PORT}/callback`,
)
const AUTH_TIMEOUT_MS = 5 * 60_000

function validateRedirectUri(uri: string): string {
  const u = new URL(uri)
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') {
    throw new Error(`SAXO_REDIRECT_URI must point at localhost, got ${u.hostname}`)
  }
  if (u.port !== String(CALLBACK_PORT)) {
    throw new Error(
      `SAXO_REDIRECT_URI port (${u.port || '80'}) must match SAXO_CALLBACK_PORT (${CALLBACK_PORT})`,
    )
  }
  return uri
}

export async function runAuthFlow(): Promise<void> {
  const env = currentEnv()
  const appKey = readKeychain(KC.appKey)
  const appSecret = readKeychain(KC.appSecret)
  if (!appKey || !appSecret) {
    console.error(
      'Missing app credentials. Store them first:\n' +
        `  security add-generic-password -U -s ${KC.appKey} -a rebelcode -w\n` +
        `  security add-generic-password -U -s ${KC.appSecret} -a rebelcode -w\n` +
        `  security add-generic-password -U -s ${KC.env} -a rebelcode -w   # "live" or "sim"\n` +
        'App registration: https://www.developer.saxo/openapi/portal — grant type "Code", ' +
        `redirect URI ${REDIRECT_URI}`,
    )
    process.exit(1)
  }

  const state = randomBytes(16).toString('hex')
  const authorizeUrl =
    `${ENDPOINTS[env].authorize}?` +
    new URLSearchParams({
      response_type: 'code',
      client_id: appKey,
      redirect_uri: REDIRECT_URI,
      state,
    }).toString()

  const callbackPath = new URL(REDIRECT_URI).pathname
  const code = await new Promise<string>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      server.close()
      rejectPromise(new Error(`timed out after ${AUTH_TIMEOUT_MS / 60_000} min waiting for callback`))
    }, AUTH_TIMEOUT_MS)
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://localhost:${CALLBACK_PORT}`)
      if (url.pathname !== callbackPath) {
        res.writeHead(404).end()
        return
      }
      const gotState = url.searchParams.get('state')
      const gotCode = url.searchParams.get('code')
      const gotError = url.searchParams.get('error')
      if (gotError || !gotCode || gotState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain' })
        res.end(`Auth failed: ${gotError ?? 'missing code or state mismatch'}`)
        clearTimeout(timer)
        server.close()
        rejectPromise(new Error(gotError ?? 'missing code or state mismatch'))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('Saxo authorization complete. You can close this tab.')
      clearTimeout(timer)
      server.close()
      resolvePromise(gotCode)
    })
    server.on('error', (e) => {
      clearTimeout(timer)
      rejectPromise(e)
    })
    server.listen(CALLBACK_PORT, '127.0.0.1', () => {
      console.error(`Waiting for Saxo callback on ${REDIRECT_URI} ...`)
      console.error(`Opening browser: ${authorizeUrl}`)
      execFile('open', [authorizeUrl], () => {
        // if `open` fails the URL is already printed; user can paste it
      })
    })
  })

  const res = await fetch(ENDPOINTS[env].token, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(appKey, appSecret),
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
    }),
  })
  if (!res.ok) {
    throw new Error(`Token exchange failed: HTTP ${res.status} ${await res.text()}`)
  }
  storeTokens((await res.json()) as TokenResponse)
  console.error(`✓ Tokens stored in Keychain (${env}). The MCP server is ready to use.`)
}
