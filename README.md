<div align="center">

# saxo-mcp

[![License](https://img.shields.io/badge/LICENSE-MIT-5C9E31?style=for-the-badge)](LICENSE)
[![Built by](https://img.shields.io/badge/BUILT%20BY-JEAN%20GALEA-8A2BE2?style=for-the-badge)](https://jeangalea.com)

**Read-only MCP server for the Saxo Bank OpenAPI: portfolio, balances, positions, orders, transactions, performance, instruments, and prices for your AI assistant. No trading surface.**

</div>

## What it does

Connects MCP clients (Claude Code, Claude Desktop, or any MCP-capable client) to your Saxo Bank account, read-only. Ask your assistant "what's my Saxo balance", "show my open positions", or "quote EURUSD" and it answers from the live API.

Every tool is a GET against Saxo's official OpenAPI. There is deliberately no order-placement capability, and the Saxo app itself is registered without trading permission, so even a stolen token can't move money.

## Tools

| Tool | What it returns | Endpoint |
|---|---|---|
| `saxo_env` | Active environment (live/sim) + auth status | `/port/v1/users/me` |
| `accounts` | All accounts (AccountKey, ID, currency, type) | `/port/v1/accounts/me` |
| `client_info` | Client details (ClientKey, default account) | `/port/v1/clients/me` |
| `balances` | Cash, total value, margin, unrealized P&L | `/port/v1/balances[/me]` |
| `positions` | Net positions with market value and P&L | `/port/v1/netpositions[/me]` |
| `position_lots` | Individual position records with open date, price and P&L (one per purchase under FIFO netting) | `/port/v1/positions` |
| `performance` | Account value, cash balance, transfers and return over time | `/hist/v4/performance/timeseries` |
| `orders` | Open orders | `/port/v1/orders/me` |
| `transactions` | Trades, dividends, deposits/withdrawals and fees for a date range | `/hist/v1/transactions` |
| `instrument_search` | Find instruments by keyword → Uic + AssetType | `/ref/v1/instruments` |
| `instrument_details` | Tick size, sessions, currency for one instrument | `/ref/v1/instruments/details/{Uic}/{AssetType}` |
| `price` | Snapshot quotes for one or more instruments | `/trade/v1/infoprices/list` |
| `price_history` | Historical prices for one instrument, daily by default | `/chart/v3/charts` |

Quotes are real-time or delayed depending on your account's market-data subscriptions (FX is typically real-time; stocks default to 15-minute delayed unless you subscribe to the exchange feed).

## Requirements

- macOS or Windows 10/11 (credentials and tokens live in the macOS Keychain or Windows Credential Manager)
- Node.js 20+
- A Saxo Bank account: a free [simulation account](https://www.developer.saxo/accounts/signin) works for demo data; connect your live account for real data

## Setup

### 1. Register a Saxo app

Sign in at the [Saxo Developer Portal](https://www.developer.saxo/accounts/signin) (simulation credentials), then open [App Management](https://www.developer.saxo/openapi/appmanagement).

- Simulation app: created instantly under "Simulation Apps".
- Live app: first connect your live account under "Live Apps" (this also makes your sim account permanent), then request a live app. Approval is instant.

App settings:
- Grant type: Code
- Redirect URL: `http://localhost:3247/callback`
- Leave "Allow this app to be enabled for trading" unchecked. This is permanent and it's what makes a leaked token useless for trading.

Copy the App Key and an App Secret from the app's detail page.

### 2. Build

```sh
git clone https://github.com/jgalea/saxo-mcp.git
cd saxo-mcp
npm install
npm run build
```

### 3. Store credentials

Works on macOS and Windows. Each command prompts for the value with hidden input, so nothing lands in your shell history:

```sh
node dist/cli.js set app-key
node dist/cli.js set app-secret
node dist/cli.js set env        # type "live" or "sim"
```

On macOS the items go to the login Keychain; on Windows to Credential Manager (Control Panel → Credential Manager → Web Credentials). On macOS you can also add them with `security add-generic-password -U -s claude-saxo-app-key -a saxo-mcp -w` and so on.

### 4. Authenticate

```sh
node dist/cli.js auth
```

`auth` opens your browser on Saxo's login, captures the OAuth callback on `localhost:3247`, and stores the tokens in the credential store. You have 5 minutes before it times out; run it again if you miss the window.

### 5. Register with your MCP client

Claude Code:

```sh
claude mcp add --scope user saxo -- node /path/to/saxo-mcp/dist/cli.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "saxo": {
      "command": "node",
      "args": ["/path/to/saxo-mcp/dist/cli.js"]
    }
  }
}
```

On Windows use the full path with escaped backslashes, e.g. `"C:\repos\saxo-mcp\dist\cli.js"`.

## Token lifecycle

Saxo access tokens last ~20 minutes. The server refreshes them automatically from the stored refresh token: in-process calls share a single refresh, and an advisory lock serializes refreshes across processes (Saxo rotates refresh tokens on use, so concurrent refreshes would invalidate each other). When the refresh token itself expires, tools return a clear error and you re-run `node dist/cli.js auth`.

## Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `SAXO_ENV` | `live` or `sim`, overrides the stored value | Stored value, then `live` |
| `SAXO_KEYCHAIN_ACCOUNT` | Account/user name the items are stored under | `saxo-mcp` |
| `SAXO_CALLBACK_PORT` | Local port for the OAuth callback | `3247` |
| `SAXO_REDIRECT_URI` | Full redirect URI (must stay on localhost) | `http://localhost:3247/callback` |

Switching between live and sim means swapping the stored app key/secret (they're separate apps at Saxo) and re-running auth: `node dist/cli.js logout` clears all stored items, then repeat steps 3 and 4.

## Security

- Read-only by design: the only non-GET requests in the codebase are the two OAuth token calls, both to hardcoded Saxo hosts. No tool argument can change the request host.
- The OAuth flow uses PKCE and a state check, binds its callback server to `127.0.0.1` only, and times out after 5 minutes.
- Secrets never appear on process command lines: macOS Keychain writes go through `security -i` on stdin; on Windows a fixed PowerShell script talks to Credential Manager and all values arrive as JSON on stdin.
- OAuth error bodies are reduced to their error code before logging, so raw responses never reach logs or the model.
- Accepted trade-off: items in the macOS Keychain (written via the `security` CLI) and in Windows Credential Manager are readable by other processes running as your user without a prompt. The mitigation is the untradeable app registration above: a stolen token can read your portfolio, not trade it. If that's not acceptable for you, don't run this on a shared machine.

## Troubleshooting

- `price` returns `NoAccess`: your account lacks a market-data entitlement for that exchange. Trial sim accounts have almost none; live accounts default to delayed stock quotes. FX usually works everywhere.
- "No valid Saxo token": run `node dist/cli.js auth`. If it keeps happening, the refresh token expired or the stored app credentials are wrong.
- Auth times out: the browser tab must complete Saxo's login within 5 minutes, and the callback must reach `localhost:3247`. Check nothing else is bound to the port.
- Sim account expired: trial sim accounts die after 20 days of inactivity. Connecting a live account in the developer portal makes your sim account permanent.

## License

[MIT](LICENSE)
