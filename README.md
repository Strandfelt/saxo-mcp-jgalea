<div align="center">

# saxo-mcp

[![License](https://img.shields.io/badge/LICENSE-MIT-5C9E31?style=for-the-badge)](LICENSE)
[![Built by](https://img.shields.io/badge/BUILT%20BY-JEAN%20GALEA-8A2BE2?style=for-the-badge)](https://jeangalea.com)

**Read-only MCP server for the Saxo Bank OpenAPI — portfolio, balances, positions, orders, instruments, and prices for your AI assistant. No trading surface.**

</div>

## What it does

Connects MCP clients (Claude Code, Claude Desktop, or any MCP-capable client) to your Saxo Bank account, read-only. Every tool is a GET against Saxo's official OpenAPI; there is deliberately no order-placement capability.

| Tool | Endpoint |
|---|---|
| `saxo_env` | `/port/v1/users/me` (auth probe) |
| `accounts` | `/port/v1/accounts/me` |
| `client_info` | `/port/v1/clients/me` |
| `balances` | `/port/v1/balances/me` or `/port/v1/balances` |
| `positions` | `/port/v1/netpositions[/me]` |
| `orders` | `/port/v1/orders/me` |
| `instrument_search` | `/ref/v1/instruments` |
| `instrument_details` | `/ref/v1/instruments/details/{Uic}/{AssetType}` |
| `price` | `/trade/v1/infoprices/list` |

macOS only for now: credentials and tokens live in the macOS Keychain.

## Setup

1. Register an app at https://www.developer.saxo/openapi/appmanagement
   - Grant type: Code
   - Redirect URI: `http://localhost:3247/callback`
   - Service groups: Portfolio, Reference Data, Trading (needed for info prices only)
   - Access level: read-only — leave trading/write access disabled on the app
2. Store the app credentials (each command prompts for the value, hidden):
   ```
   security add-generic-password -U -s claude-saxo-app-key -a saxo-mcp -w
   security add-generic-password -U -s claude-saxo-app-secret -a saxo-mcp -w
   security add-generic-password -U -s claude-saxo-env -a saxo-mcp -w   # "live" or "sim"
   ```
3. Build and run the one-time OAuth flow (opens a browser, captures the callback):
   ```
   npm install && npm run build
   node dist/cli.js auth
   ```
4. Register with your MCP client, e.g. Claude Code:
   ```
   claude mcp add --scope user saxo -- node /path/to/saxo-mcp/dist/cli.js
   ```

Access tokens (~20 min) refresh automatically from the stored refresh token. When the refresh token itself expires, re-run `node dist/cli.js auth`.

## Env overrides

- `SAXO_ENV` — `live` or `sim` (defaults to Keychain value, then live)
- `SAXO_CALLBACK_PORT` / `SAXO_REDIRECT_URI` — must stay on localhost
- `SAXO_KEYCHAIN_ACCOUNT` — Keychain account name (default `saxo-mcp`)

## Security posture

Read-only by design: every tool is a GET against hardcoded Saxo hosts; there is no order-placement surface. The OAuth flow uses PKCE, a 127.0.0.1-bound callback with state validation and timeout, and refreshes are serialized in-process and across processes (advisory lock) because Saxo rotates refresh tokens. Secrets never appear on process command lines. Accepted risk: Keychain items written via the `security` CLI are silently readable by any same-user process (standard CLI-managed-Keychain behavior); register the Saxo app with read-only access (no write/trade permission — this is separate from service-group selection) so a stolen token means data disclosure, not trading.
