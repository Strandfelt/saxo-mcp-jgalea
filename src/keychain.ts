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

// Writes go through `security -i` (commands on stdin) so the secret value
// never appears in the process argument list, where any same-user process
// could read it via ps during the write.
export function writeKeychain(service: string, value: string, label?: string): void {
  // `security -i` parses stdin line-by-line; a newline inside any field would
  // inject a second command. No legitimate token/service/label contains one.
  for (const field of [service, ACCOUNT, value, label ?? '']) {
    if (/[\r\n]/.test(field)) throw new Error('keychain fields must not contain newlines')
  }
  const q = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`
  const parts = ['add-generic-password', '-U', '-s', q(service), '-a', q(ACCOUNT)]
  if (label) parts.push('-l', q(label))
  parts.push('-w', q(value))
  execFileSync('/usr/bin/security', ['-i'], {
    input: `${parts.join(' ')}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
  })
}
