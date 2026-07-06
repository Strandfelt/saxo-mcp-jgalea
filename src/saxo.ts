// Thin Saxo OpenAPI client. Read-only: only GET endpoints are exposed.

import { currentEnv, ENDPOINTS, getValidAccessToken } from './auth.js'

export async function saxoGet(path: string, params?: Record<string, string>): Promise<unknown> {
  const env = currentEnv()
  const token = await getValidAccessToken(env)
  const qs = params ? `?${new URLSearchParams(params).toString()}` : ''
  const res = await fetch(`${ENDPOINTS[env].api}${path}${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`Saxo GET ${path}: HTTP ${res.status}${body ? ` — ${body.slice(0, 500)}` : ''}`)
  }
  if (res.status === 204) return {}
  return res.json()
}
