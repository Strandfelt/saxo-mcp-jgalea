import { describe, expect, it } from 'vitest'
import { positionLotsNote, positionsNote, priceNote, transactionsNote } from './notes.js'

const pos = (symbol: string, type: string, reliability: string) => ({
  DisplayAndFormat: { Symbol: symbol },
  NetPositionView: { CurrentPrice: 0, CurrentPriceType: type, CalculationReliability: reliability },
})

describe('positionsNote', () => {
  it('is null when every position is priced', () => {
    expect(positionsNote({ Data: [pos('AAPL:xnas', 'Bid', 'Ok')] })).toBeNull()
  })

  it('is null for empty or unexpected data', () => {
    expect(positionsNote({ Data: [] })).toBeNull()
    expect(positionsNote(null)).toBeNull()
  })

  it('names unpriced positions and counts them', () => {
    const note = positionsNote({
      Data: [pos('VWS:xcse', 'None', 'ApproximatedPrice'), pos('MSFT:xnas', 'Bid', 'Ok')],
    })
    expect(note).toContain('1 of 2 positions (VWS:xcse)')
    expect(note).not.toContain('MSFT')
  })

  it('caps the symbol list', () => {
    const data = { Data: Array.from({ length: 12 }, (_, i) => pos(`S${i}`, 'None', 'ApproximatedPrice')) }
    const note = positionsNote(data)!
    expect(note).toContain('12 of 12')
    expect(note).toContain('S9, …')
    expect(note).not.toContain('S10')
  })
})

describe('priceNote', () => {
  it('flags NoAccess quotes', () => {
    const note = priceNote({
      Data: [
        { Uic: 211, Quote: { PriceTypeBid: 'NoAccess', PriceTypeAsk: 'NoAccess' } },
        { Uic: 21, Quote: { PriceTypeBid: 'Tradable', PriceTypeAsk: 'Tradable', Mid: 1.1 } },
      ],
    })
    expect(note).toContain('1 of 2 instruments (211)')
  })

  it('is null when quotes are available', () => {
    expect(priceNote({ Data: [{ Uic: 21, Quote: { PriceTypeBid: 'Tradable' } }] })).toBeNull()
  })
})

describe('transactionsNote', () => {
  it('flags a result with more pages', () => {
    expect(transactionsNote({ Data: [{}, {}], __next: 'https://example.test' })).toContain('first 2 transactions')
  })

  it('is null when the result is complete', () => {
    expect(transactionsNote({ __count: 1, Data: [{}] })).toBeNull()
    expect(transactionsNote({})).toBeNull()
  })
})

describe('positionLotsNote', () => {
  it('flags both a partial result and unpriced records', () => {
    const lot = { PositionBase: { Uic: 211 }, PositionView: { CurrentPriceType: 'None' } }
    const note = positionLotsNote({ Data: [lot], __next: 'https://example.test' })
    expect(note).toContain('first 1 position records')
    expect(note).toContain('1 of 1 positions (211)')
  })

  it('is null when complete and priced', () => {
    expect(positionLotsNote({ Data: [{ PositionView: { CurrentPriceType: 'Bid', CalculationReliability: 'Ok' } }] })).toBeNull()
  })
})
