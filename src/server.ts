// MCP server: read-only Saxo Bank OpenAPI tools.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { currentEnv } from './auth.js'
import { positionsNote, priceNote, transactionsNote } from './notes.js'
import { saxoGet } from './saxo.js'

// An optional note goes first as its own text block so the assistant reads
// it before the raw JSON.
const asResult = (data: unknown, note?: string | null) => ({
  content: [
    ...(note ? [{ type: 'text' as const, text: note }] : []),
    { type: 'text' as const, text: JSON.stringify(data, null, 1) },
  ],
})

export function buildServer(): McpServer {
  const server = new McpServer({ name: 'saxo', version: '0.1.0' })

  server.registerTool(
    'saxo_env',
    {
      description:
        'Show which Saxo environment is active (live or sim) and whether a token is available.',
      inputSchema: {},
    },
    async () => {
      const env = currentEnv()
      try {
        await saxoGet('/port/v1/users/me')
        return asResult({ env, authenticated: true })
      } catch (e) {
        return asResult({ env, authenticated: false, error: (e as Error).message })
      }
    },
  )

  server.registerTool(
    'accounts',
    {
      description: 'List all Saxo accounts for the authenticated user (AccountKey, AccountId, currency, type).',
      inputSchema: {},
    },
    async () => asResult(await saxoGet('/port/v1/accounts/me')),
  )

  server.registerTool(
    'client_info',
    {
      description: 'Get the authenticated Saxo client (ClientKey, name, default account, currency).',
      inputSchema: {},
    },
    async () => asResult(await saxoGet('/port/v1/clients/me')),
  )

  server.registerTool(
    'balances',
    {
      description:
        'Account balances: cash, total value, margin available, unrealized P&L. ' +
        'With no arguments returns balances for the whole client (all accounts).',
      inputSchema: {
        accountKey: z.string().optional().describe('AccountKey to scope to one account'),
        clientKey: z.string().optional().describe('ClientKey filter (optional, independent of accountKey)'),
      },
    },
    async ({ accountKey, clientKey }) => {
      if (accountKey || clientKey) {
        const params: Record<string, string> = {}
        if (accountKey) params.AccountKey = accountKey
        if (clientKey) params.ClientKey = clientKey
        return asResult(await saxoGet('/port/v1/balances', params))
      }
      return asResult(await saxoGet('/port/v1/balances/me'))
    },
  )

  server.registerTool(
    'positions',
    {
      description:
        'Net positions (symbol, quantity, market value, P&L). With no arguments returns all positions for the user. ' +
        'CurrentPrice 0 with CurrentPriceType "None" means the account has no market-data access for that ' +
        'instrument (price unknown, not zero); P&L is then approximated.',
      inputSchema: {
        accountKey: z.string().optional().describe('AccountKey to scope to one account'),
        clientKey: z.string().optional().describe('ClientKey filter (optional, independent of accountKey)'),
      },
    },
    async ({ accountKey, clientKey }) => {
      const fieldGroups = 'NetPositionBase,NetPositionView,DisplayAndFormat'
      if (accountKey || clientKey) {
        const params: Record<string, string> = { FieldGroups: fieldGroups }
        if (accountKey) params.AccountKey = accountKey
        if (clientKey) params.ClientKey = clientKey
        const data = await saxoGet('/port/v1/netpositions', params)
        return asResult(data, positionsNote(data))
      }
      const data = await saxoGet('/port/v1/netpositions/me', { FieldGroups: fieldGroups })
      return asResult(data, positionsNote(data))
    },
  )

  server.registerTool(
    'orders',
    {
      description: 'Open orders for the authenticated user.',
      inputSchema: {},
    },
    async () =>
      asResult(await saxoGet('/port/v1/orders/me', { FieldGroups: 'DisplayAndFormat' })),
  )

  server.registerTool(
    'transactions',
    {
      description:
        'Historical transactions, newest first: trades, corporate actions (dividends), deposits/withdrawals and fees, ' +
        'with booked amounts and costs. Covers all accounts unless accountKey is given. ' +
        'Responses are large (about 2 KB per transaction), so use a short date range or filter by account or type.',
      inputSchema: {
        fromDate: z.iso.date().describe('Start date, YYYY-MM-DD'),
        toDate: z.iso.date().describe('End date, YYYY-MM-DD'),
        accountKey: z.string().optional().describe('AccountKey to scope to one account'),
        clientKey: z.string().optional().describe('ClientKey, defaults to the authenticated client'),
        transactionType: z
          .string()
          .regex(/^[A-Za-z]+$/, 'TransactionType must be alphabetic')
          .optional()
          .describe('One of "Trade", "CorporateAction", "CashTransfer", "CashAmount". Omit for all.'),
      },
    },
    async ({ fromDate, toDate, accountKey, clientKey, transactionType }) => {
      // Unlike the portfolio endpoints, this one has no /me variant and requires ClientKey.
      const key = clientKey ?? ((await saxoGet('/port/v1/clients/me')) as { ClientKey: string }).ClientKey
      const params: Record<string, string> = { ClientKey: key, FromDate: fromDate, ToDate: toDate }
      if (accountKey) params.AccountKeys = accountKey
      if (transactionType) params.TransactionType = transactionType
      const data = await saxoGet('/hist/v1/transactions', params)
      return asResult(data, transactionsNote(data))
    },
  )

  server.registerTool(
    'instrument_search',
    {
      description:
        'Search tradable instruments by keyword. Returns Uic + AssetType identifiers used by other tools.',
      inputSchema: {
        keywords: z.string().describe('Search text, e.g. "Apple" or "AAPL"'),
        assetTypes: z
          .string()
          .optional()
          .describe('Comma-separated filter, e.g. "Stock,Etf,FxSpot". Omit for all.'),
      },
    },
    async ({ keywords, assetTypes }) => {
      const params: Record<string, string> = { Keywords: keywords }
      if (assetTypes) params.AssetTypes = assetTypes
      return asResult(await saxoGet('/ref/v1/instruments', params))
    },
  )

  server.registerTool(
    'instrument_details',
    {
      description: 'Full reference details for one instrument (tick size, trading sessions, currency).',
      inputSchema: {
        uic: z.number().int().describe('Instrument Uic from instrument_search'),
        assetType: z
          .string()
          .regex(/^[A-Za-z]+$/, 'AssetType must be alphabetic')
          .describe('AssetType from instrument_search, e.g. "Stock"'),
      },
    },
    async ({ uic, assetType }) =>
      asResult(await saxoGet(`/ref/v1/instruments/details/${uic}/${encodeURIComponent(assetType)}`)),
  )

  server.registerTool(
    'price',
    {
      description:
        'Snapshot info price (quote) for one or more instruments of the same asset type. ' +
        'Delayed or real-time depending on the account\'s market-data subscriptions. ' +
        'PriceType "NoAccess" means the account has no market-data access for that instrument.',
      inputSchema: {
        uics: z
          .string()
          .regex(/^\d+(,\d+)*$/, 'Uics must be comma-separated integers')
          .describe('Comma-separated Uic list, e.g. "211" or "211,212"'),
        assetType: z
          .string()
          .regex(/^[A-Za-z]+$/, 'AssetType must be alphabetic')
          .describe('AssetType, e.g. "Stock", "Etf", "FxSpot"'),
      },
    },
    async ({ uics, assetType }) => {
      const data = await saxoGet('/trade/v1/infoprices/list', {
        Uics: uics,
        AssetType: assetType,
      })
      return asResult(data, priceNote(data))
    },
  )

  return server
}
