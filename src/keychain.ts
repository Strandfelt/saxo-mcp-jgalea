// macOS Keychain access via `security`. Shares the same service names and
// account as the finance-dashboard Saxo provider, so one OAuth serves both.

import { execFileSync } from 'node:child_process'

const ACCOUNT = process.env.SAXO_KEYCHAIN_ACCOUNT ?? 'rebelcode'

export const KC = {
  appKey: 'claude-saxo-app-key',
  appSecret: 'claude-saxo-app-secret',
  accessToken: 'claude-saxo-access-token',
  refreshToken: 'claude-saxo-refresh-token',
  expiresAt: 'claude-saxo-token-expires-at',
  env: 'claude-saxo-env',
} as const

export function readKeychain(service: string): string | null {
  try {
    const out = execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-s', service, '-a', ACCOUNT, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
    return out.trim() || null
  } catch {
    return null
  }
}

export function writeKeychain(service: string, value: string, label?: string): void {
  const args = ['add-generic-password', '-U', '-s', service, '-a', ACCOUNT]
  if (label) args.push('-l', label)
  args.push('-w', value)
  execFileSync('/usr/bin/security', args, { stdio: 'ignore' })
}
