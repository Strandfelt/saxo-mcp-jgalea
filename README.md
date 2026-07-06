# saxo-mcp

Read-only stdio MCP server for the Saxo Bank OpenAPI. Exposes accounts, balances, net positions, open orders, instrument search/details, and snapshot prices. No trading surface by design.

Credentials and tokens live in the macOS Keychain under the same service names the finance-dashboard Saxo provider uses (`claude-saxo-*`, account `rebelcode`), so one OAuth serves both.

## Setup

1. Register an app at https://www.developer.saxo/openapi/portal
   - Grant type: Code
   - Redirect URI: `http://localhost:3247/callback`
   - Service groups: Portfolio, Reference Data, Trading (needed for info prices only)
   - Access level: read-only — leave trading/write access disabled on the app
2. Store the app credentials (each command prompts for the value, hidden):
   ```
   security add-generic-password -U -s claude-saxo-app-key -a rebelcode -w
   security add-generic-password -U -s claude-saxo-app-secret -a rebelcode -w
   security add-generic-password -U -s claude-saxo-env -a rebelcode -w   # "live" or "sim"
   ```
3. Run the one-time OAuth flow (opens a browser, captures the callback):
   ```
   npm run build && node dist/cli.js auth
   ```
4. Register with Claude Code:
   ```
   claude mcp add --scope user saxo -- node ~/code/tools/saxo-mcp/dist/cli.js
   ```

Access tokens (~20 min) refresh automatically from the stored refresh token. When the refresh token itself expires, re-run `node dist/cli.js auth`.

## Security posture

Read-only by design: every tool is a GET against hardcoded Saxo hosts; there is no order-placement surface. The OAuth flow uses PKCE, a 127.0.0.1-bound callback with state validation and timeout, and refreshes are serialized in-process and across processes (mkdir lock) because Saxo rotates refresh tokens. Accepted risk: Keychain items written via the `security` CLI are silently readable by any same-user process (standard CLI-managed-Keychain behavior); register the Saxo app with read-only access (no write/trade permission — this is separate from service-group selection) so a stolen token means data disclosure, not trading.

## Env overrides

- `SAXO_ENV` — `live` or `sim` (defaults to Keychain value, then live)
- `SAXO_CALLBACK_PORT` / `SAXO_REDIRECT_URI` — must stay on localhost
- `SAXO_KEYCHAIN_ACCOUNT` — Keychain account name (default `rebelcode`)

## Tools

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
