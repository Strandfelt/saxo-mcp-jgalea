import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, expect, it, vi } from 'vitest'
import { saxoGet } from './saxo.js'
import { buildServer } from './server.js'

vi.mock('./saxo.js', () => ({ saxoGet: vi.fn() }))
const get = vi.mocked(saxoGet)

async function call(name: string, args: Record<string, unknown>) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '0' })
  await Promise.all([buildServer().connect(a), client.connect(b)])
  return client.callTool({ name, arguments: args })
}

beforeEach(() => {
  get.mockReset()
  get.mockImplementation(async (path) => (path === '/port/v1/clients/me' ? { ClientKey: 'CK' } : { Data: [] }))
})

it('price_history defaults to the latest daily bars', async () => {
  await call('price_history', { uic: 211, assetType: 'Stock' })
  const [path, params] = get.mock.lastCall!
  expect(path).toBe('/chart/v3/charts')
  expect(params).toMatchObject({ Uic: '211', AssetType: 'Stock', Horizon: '1440', Count: '250' })
  expect(params).not.toHaveProperty('Mode')
})

it('price_history anchors on a date', async () => {
  await call('price_history', { uic: 211, assetType: 'Stock', date: '2026-01-02' })
  expect(get.mock.lastCall![1]).toMatchObject({ Mode: 'From', Time: '2026-01-02T00:00:00Z' })
})

it('performance uses dates or a standard period, never both', async () => {
  await call('performance', {})
  expect(get.mock.lastCall![0]).toBe('/hist/v4/performance/timeseries')
  expect(get.mock.lastCall![1]).toMatchObject({
    ClientKey: 'CK',
    StandardPeriod: 'Year',
    FieldGroups: 'Balance_AccountValue,Balance_Cash,Balance_CashTransfer,TimeWeighted_Accumulated',
  })

  await call('performance', { fromDate: '2026-01-01', toDate: '2026-06-30' })
  expect(get.mock.lastCall![1]).toMatchObject({ FromDate: '2026-01-01', ToDate: '2026-06-30' })
  expect(get.mock.lastCall![1]).not.toHaveProperty('StandardPeriod')

  get.mockClear()
  expect((await call('performance', { fromDate: '2026-01-01' })).isError).toBe(true)
  expect(
    (await call('performance', { fromDate: '2026-01-01', toDate: '2026-06-30', standardPeriod: 'Year' })).isError,
  ).toBe(true)
  expect(get).not.toHaveBeenCalled()
})

it('position_lots filters by net position and resolves the client', async () => {
  await call('position_lots', { netPositionId: 'N1' })
  expect(get.mock.lastCall![0]).toBe('/port/v1/positions')
  expect(get.mock.lastCall![1]).toMatchObject({ ClientKey: 'CK', NetPositionId: 'N1' })
})

it('transactions still resolves the client', async () => {
  await call('transactions', { fromDate: '2026-01-01', toDate: '2026-01-31' })
  expect(get.mock.lastCall![1]).toEqual({ ClientKey: 'CK', FromDate: '2026-01-01', ToDate: '2026-01-31' })
})
