// Plain-language notes added ahead of raw Saxo JSON when the data can be
// misread. The JSON itself is never altered.

interface PositionView {
  CurrentPriceType?: string
  CalculationReliability?: string
}

// A row from either /netpositions (NetPosition*) or /positions (Position*).
interface Position {
  NetPositionView?: PositionView
  PositionView?: PositionView
  DisplayAndFormat?: { Symbol?: string }
  NetPositionBase?: { Uic?: number }
  PositionBase?: { Uic?: number }
}

interface InfoPrice {
  Uic?: number
  Quote?: { PriceTypeBid?: string; PriceTypeAsk?: string }
  DisplayAndFormat?: { Symbol?: string }
}

const MAX_SYMBOLS = 10

function rows<T>(data: unknown): T[] {
  const d = (data as { Data?: unknown } | null)?.Data
  return Array.isArray(d) ? (d as T[]) : []
}

function symbolList(symbols: string[]): string {
  const shown = symbols.slice(0, MAX_SYMBOLS).join(', ')
  return symbols.length > MAX_SYMBOLS ? `${shown}, …` : shown
}

export function positionsNote(data: unknown): string | null {
  const all = rows<Position>(data)
  const unpriced = all.filter((p) => {
    const v = p.NetPositionView ?? p.PositionView
    if (!v) return false
    return v.CurrentPriceType === 'None' || (v.CalculationReliability ?? 'Ok') !== 'Ok'
  })
  if (unpriced.length === 0) return null
  const symbols = unpriced.map(
    (p) => p.DisplayAndFormat?.Symbol ?? String((p.NetPositionBase ?? p.PositionBase)?.Uic ?? '?'),
  )
  return (
    `Note: no market-data access for ${unpriced.length} of ${all.length} positions (${symbolList(symbols)}). ` +
    'For these, CurrentPrice and Exposure are 0 because they are unknown, not because the price is zero, ' +
    'and P&L is Saxo\'s approximation (CalculationReliability is not "Ok"). ' +
    'Use the balances tool for account totals. ' +
    'To get prices, enable market-data subscriptions for these exchanges on the Saxo account.'
  )
}

export function priceNote(data: unknown): string | null {
  const all = rows<InfoPrice>(data)
  const denied = all.filter(
    (q) => q.Quote?.PriceTypeBid === 'NoAccess' || q.Quote?.PriceTypeAsk === 'NoAccess',
  )
  if (denied.length === 0) return null
  const ids = denied.map((q) => q.DisplayAndFormat?.Symbol ?? String(q.Uic ?? '?'))
  return (
    `Note: no market-data access for ${denied.length} of ${all.length} instruments (${symbolList(ids)}). ` +
    'Saxo returned no quote for these (PriceType "NoAccess"); missing Bid/Ask/Mid values are unknown, not zero. ' +
    'To get prices, enable market-data subscriptions for these exchanges on the Saxo account.'
  )
}

export function transactionsNote(data: unknown): string | null {
  if (!(data as { __next?: string } | null)?.__next) return null
  return (
    `Note: incomplete result. Saxo returned only the first ${rows(data).length} transactions for this period; ` +
    'do not total these. Use a shorter date range to get the rest.'
  )
}

export function positionLotsNote(data: unknown): string | null {
  const incomplete = (data as { __next?: string } | null)?.__next
    ? `Note: incomplete result. Saxo returned only the first ${rows(data).length} position records; ` +
      'do not total these. Filter by netPositionId or accountKey to get the rest.'
    : null
  return [incomplete, positionsNote(data)].filter(Boolean).join('\n') || null
}
