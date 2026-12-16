// Saxo OAuth (Authorization Code flow with PKCE) + token lifecycle.
//
// Access tokens are short-lived (~20 min); we refresh ~60s before expiry
// using the stored refresh token. The one-time `saxo-mcp auth` command runs
// a local callback server to capture the authorization code.

import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KC, STORE_NAME, readKeychain, readKeychainMany, writeKeychainMany } from './keychain.js'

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

// Refresh token first: if we crash mid-write, "old access token + new refresh
// token" recovers on the next refresh, whereas the reverse ordering would
// strand a rotated-away refresh token.
function storeTokens(json: TokenResponse): void {
  const expiresAt = Date.now() + json.expires_in * 1000
  writeKeychainMany([
    { service: KC.refreshToken, value: json.refresh_token, label: 'Saxo refresh token' },
    { service: KC.accessToken, value: json.access_token, label: 'Saxo access token' },
    { service: KC.expiresAt, value: String(expiresAt), label: 'Saxo token expiry (ms)' },
  ])
}

function readStoredAccessToken(): string | null {
  const [token, expiresAtStr] = readKeychainMany([KC.accessToken, KC.expiresAt])
  if (token && expiresAtStr && Date.now() < Number(expiresAtStr) - 60_000) return token
  return null
}

// ── refresh serialization ────────────────────────────────────────────────
//
// In-process: concurrent tool calls share one in-flight refresh promise.
// Cross-process (other saxo-mcp instances or tools sharing the store): a mkdir-based
// advisory lock, since Saxo rotates refresh tokens on use and a losing racer
// would present an already-rotated token.

let inflightRefresh: Promise<string | null> | null = null

const LOCK_DIR = join(tmpdir(), 'saxo-token-refresh.lock')
const LOCK_STALE_MS = 30_000
// Unique per process+acquisition so a process whose stale lock was stolen
// can't release the thief's lock from its own `finally`.
let lockOwnerToken: string | null = null

function ownerFile(): string {
  return join(LOCK_DIR, 'owner')
}

function acquireRefreshLock(): boolean {
  const token = randomBytes(16).toString('hex')
  try {
    mkdirSync(LOCK_DIR)
    writeFileSync(ownerFile(), token)
    lockOwnerToken = token
    return true
  } catch {
    try {
      if (Date.now() - statSync(LOCK_DIR).mtimeMs > LOCK_STALE_MS) {
        rmSync(LOCK_DIR, { recursive: true, force: true })
        mkdirSync(LOCK_DIR)
        writeFileSync(ownerFile(), token)
        lockOwnerToken = token
        return true
      }
    } catch {
      // raced on stale-lock cleanup; treat as not acquired
    }
    return false
  }
}

function releaseRefreshLock(): void {
  if (!lockOwnerToken) return
  try {
    if (readFileSync(ownerFile(), 'utf8') === lockOwnerToken) {
      rmSync(LOCK_DIR, { recursive: true, force: true })
    }
  } catch {
    // lock already gone or stolen after going stale; nothing to release
  } finally {
    lockOwnerToken = null
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export async function getValidAccessToken(env: SaxoEnv): Promise<string> {
  const token = readStoredAccessToken()
  if (token) return token

  if (!inflightRefresh) {
    inflightRefresh = refreshWithLock(env).finally(() => {
      inflightRefresh = null
    })
  }
  const refreshed = await inflightRefresh
  if (!refreshed) {
    throw new Error(
      'No valid Saxo token. From the saxo-mcp repo folder, run `node dist/cli.js auth` ' +
        '(or `saxo-mcp auth` if installed globally) to complete the OAuth flow ' +
        `(requires app key/secret in ${STORE_NAME}; see README).`,
    )
  }
  return refreshed
}

async function refreshWithLock(env: SaxoEnv): Promise<string | null> {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (acquireRefreshLock()) {
      try {
        // Another process may have refreshed while we waited for the lock.
        return readStoredAccessToken() ?? (await refreshAccessToken(env))
      } finally {
        releaseRefreshLock()
      }
    }
    await sleep(500)
    const fresh = readStoredAccessToken()
    if (fresh) return fresh
  }
  return null
}

async function refreshAccessToken(env: SaxoEnv): Promise<string | null> {
  const [appKey, appSecret, refreshToken] = readKeychainMany([KC.appKey, KC.appSecret, KC.refreshToken])
  if (!appKey || !appSecret || !refreshToken) return null

  const res = await fetch(ENDPOINTS[env].token, {
    method: 'POST',
    // Bounded well under LOCK_STALE_MS so a hung token endpoint can't make
    // waiters declare our refresh lock stale mid-refresh.
    signal: AbortSignal.timeout(20_000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(appKey, appSecret),
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      // Saxo's documented refresh example includes redirect_uri; harmless
      // when not enforced, required if it is.
      redirect_uri: getRedirectUri(),
    }),
  })
  if (!res.ok) {
    console.error(`saxo-mcp: token refresh failed: HTTP ${res.status} ${oauthErrorCode(await res.text())}`)
    return null
  }
  const json = (await res.json()) as TokenResponse
  storeTokens(json)
  return json.access_token
}

// Extract just the OAuth error code from a token-endpoint response body, so
// raw bodies never reach logs or error messages.
function oauthErrorCode(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: string }
    return typeof parsed.error === 'string' ? `(${parsed.error.slice(0, 60)})` : ''
  } catch {
    return ''
  }
}

// ── one-time interactive auth ────────────────────────────────────────────

const CALLBACK_PORT = Number(process.env.SAXO_CALLBACK_PORT ?? 3247)
const AUTH_TIMEOUT_MS = 5 * 60_000

let redirectUri: string | null = null

// Validated lazily so a malformed SAXO_REDIRECT_URI fails the call that needs
// it instead of crashing the MCP server at module load.
function getRedirectUri(): string {
  if (redirectUri) return redirectUri
  const uri = process.env.SAXO_REDIRECT_URI ?? `http://localhost:${CALLBACK_PORT}/callback`
  const u = new URL(uri)
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') {
    throw new Error(`SAXO_REDIRECT_URI must point at localhost, got ${u.hostname}`)
  }
  if (u.port !== String(CALLBACK_PORT)) {
    throw new Error(
      `SAXO_REDIRECT_URI port (${u.port || '80'}) must match SAXO_CALLBACK_PORT (${CALLBACK_PORT})`,
    )
  }
  redirectUri = uri
  return uri
}

export async function runAuthFlow(): Promise<void> {
  const env = currentEnv()
  const [appKey, appSecret] = readKeychainMany([KC.appKey, KC.appSecret])
  if (!appKey || !appSecret) {
    console.error(
      'Missing app credentials. Store them first from the repo folder (each prompts with hidden input):\n' +
        '  node dist/cli.js set app-key\n' +
        '  node dist/cli.js set app-secret\n' +
        '  node dist/cli.js set env          # "live" or "sim"\n' +
        'App registration: https://www.developer.saxo/openapi/appmanagement — grant type "Code", ' +
        `redirect URI ${getRedirectUri()}`,
    )
    process.exit(1)
  }

  const state = randomBytes(16).toString('hex')
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  const authorizeUrl =
    `${ENDPOINTS[env].authorize}?` +
    new URLSearchParams({
      response_type: 'code',
      client_id: appKey,
      redirect_uri: getRedirectUri(),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString()

  const callbackPath = new URL(getRedirectUri()).pathname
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
      const headers = { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' }
      if (gotError || !gotCode || gotState !== state) {
        res.writeHead(400, headers)
        res.end('Auth failed. Check the terminal for details.')
        clearTimeout(timer)
        server.close()
        rejectPromise(new Error(gotError ?? 'missing code or state mismatch'))
        return
      }
      res.writeHead(200, headers)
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
      console.error(`Waiting for Saxo callback on ${getRedirectUri()} ...`)
      console.error(`Opening browser: ${authorizeUrl}`)
      openBrowser(authorizeUrl)
    })
  })

  const res = await fetch(ENDPOINTS[env].token, {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(appKey, appSecret),
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: getRedirectUri(),
      code_verifier: codeVerifier,
    }),
  })
  if (!res.ok) {
    throw new Error(`Token exchange failed: HTTP ${res.status} ${oauthErrorCode(await res.text())}`)
  }
  storeTokens((await res.json()) as TokenResponse)
  console.error(`✓ Tokens stored in ${STORE_NAME} (${env}). The MCP server is ready to use.`)
}

// If launching fails the URL is already printed; the user can paste it.
function openBrowser(url: string): void {
  const ignore = () => {}
  if (process.platform === 'win32') {
    // rundll32 hands the URL straight to the default browser without going
    // through cmd.exe, so '&' in the query string needs no escaping.
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, ignore)
  } else if (process.platform === 'darwin') {
    execFile('/usr/bin/open', [url], ignore)
  } else {
    execFile('xdg-open', [url], ignore)
  }
}
