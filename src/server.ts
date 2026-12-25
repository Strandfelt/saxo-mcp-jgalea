// MCP server: read-only Saxo Bank OpenAPI tools.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { currentEnv } from './auth.js'
import { positionLotsNote, positionsNote, priceNote, transactionsNote } from './notes.js'
import { saxoGet } from './saxo.js'

// An optional note goes first as its own text block so the assistant reads
// it before the raw JSON.
const asResult = (data: unknown, note?: string | null) => ({
  content: [
    ...(note ? [{ type: 'text' as const, text: note }] : []),
    { type: 'text' as const, text: JSON.stringify(data, null, 1) },
  ],
})

// Some endpoints have no /me variant and require ClientKey.
const resolveClientKey = async (clientKey?: string) =>
  clientKey ?? ((await saxoGet('/port/v1/clients/me')) as { ClientKey: string }).ClientKey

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
    'position_lots',
    {
      description:
        'Individual position records behind each net position: open date (ExecutionTimeOpen), open price (OpenPrice), ' +
        'amount and P&L. What a record means depends on PositionNettingProfile in client_info: ' +
        'with FIFO profiles, normally one record per remaining purchase; with AverageRealTime, all purchases are ' +
        'merged into one average-price record. With FifoEndOfDay, sold positions and their offsetting sales can ' +
        'stay listed until the end of the day. Use transactions for the actual trades.',
      inputSchema: {
        netPositionId: z
          .string()
          .optional()
          .describe('NetPositionId from the positions tool, to get the records of one instrument'),
        accountKey: z.string().optional().describe('AccountKey to scope to one account'),
        clientKey: z.string().optional().describe('ClientKey, defaults to the authenticated client'),
      },
    },
    async ({ netPositionId, accountKey, clientKey }) => {
      const params: Record<string, string> = {
        ClientKey: await resolveClientKey(clientKey),
        FieldGroups: 'PositionBase,PositionView,DisplayAndFormat',
      }
      if (accountKey) params.AccountKey = accountKey
      if (netPositionId) params.NetPositionId = netPositionId
      const data = await saxoGet('/port/v1/positions', params)
      return asResult(data, positionLotsNote(data))
    },
  )

  server.registerTool(
    'performance',
    {
      description:
        'Daily history of account value, cash balance, cash transfers and accumulated time-weighted return, ' +
        'in the currency of the client or account. Covers all accounts unless accountKey is given. ' +
        'Give fromDate and toDate, or a standardPeriod; defaults to the past year.',
      inputSchema: {
        fromDate: z.iso.date().optional().describe('Start date, YYYY-MM-DD. Requires toDate.'),
        toDate: z.iso.date().optional().describe('End date, YYYY-MM-DD. Requires fromDate.'),
        standardPeriod: z
          .enum(['Month', 'Quarter', 'Year', 'AllTime'])
          .optional()
          .describe('Trailing period ending now, not calendar-based. Cannot be combined with dates.'),
        accountKey: z.string().optional().describe('AccountKey to scope to one account'),
        clientKey: z.string().optional().describe('ClientKey, defaults to the authenticated client'),
      },
    },
    async ({ fromDate, toDate, standardPeriod, accountKey, clientKey }) => {
      if (!fromDate !== !toDate || (fromDate && standardPeriod)) {
        throw new Error('Give both fromDate and toDate, or only standardPeriod.')
      }
      const params: Record<string, string> = {
        ClientKey: await resolveClientKey(clientKey),
        FieldGroups: 'Balance_AccountValue,Balance_Cash,Balance_CashTransfer,TimeWeighted_Accumulated',
      }
      if (fromDate && toDate) {
        params.FromDate = fromDate
        params.ToDate = toDate
      } else {
        params.StandardPeriod = standardPeriod ?? 'Year'
      }
      if (accountKey) params.AccountKey = accountKey
      return asResult(await saxoGet('/hist/v4/performance/timeseries', params))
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
      const params: Record<string, string> = {
        ClientKey: await resolveClientKey(clientKey),
        FromDate: fromDate,
        ToDate: toDate,
      }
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

  server.registerTool(
    'price_history',
    {
      description:
        'Historical prices (open, high, low, close per bar) for one instrument, daily by default. ' +
        'FX and similar instruments return separate bid and ask values. ' +
        'Prices are adjusted for stock splits; Saxo does not document any dividend adjustment, ' +
        'so do not present them as total return. ' +
        'Without a date, returns the latest bars. For long periods, use weekly or monthly bars or several calls.',
      inputSchema: {
        uic: z.number().int().describe('Instrument Uic from instrument_search'),
        assetType: z
          .string()
          .regex(/^[A-Za-z]+$/, 'AssetType must be alphabetic')
          .describe('AssetType from instrument_search, e.g. "Stock", "Etf"'),
        horizon: z
          .number()
          .int()
          .positive()
          .default(1440)
          .describe('Bar length in minutes: 60 = hour, 1440 = day, 10080 = week, 43200 = month'),
        count: z.number().int().min(1).max(1200).default(250).describe('Number of bars, max 1200'),
        date: z.iso.date().optional().describe('Anchor date, YYYY-MM-DD (midnight UTC)'),
        mode: z
          .enum(['From', 'UpTo'])
          .default('From')
          .describe('Whether bars start at ("From") or end at ("UpTo") date. Ignored without date.'),
      },
    },
    async ({ uic, assetType, horizon, count, date, mode }) => {
      const params: Record<string, string> = {
        Uic: String(uic),
        AssetType: assetType,
        Horizon: String(horizon),
        Count: String(count),
        FieldGroups: 'ChartInfo,Data,DisplayAndFormat',
      }
      if (date) {
        params.Mode = mode
        params.Time = `${date}T00:00:00Z`
      }
      return asResult(await saxoGet('/chart/v3/charts', params))
    },
  )

  return server
}
