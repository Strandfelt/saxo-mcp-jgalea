// OS credential store access. Other local tools can share these items (same
// service names + account) so one OAuth serves them all.
//
// - macOS: login Keychain via `/usr/bin/security`.
// - Windows: Credential Manager ("Web Credentials", via the WinRT
//   PasswordVault) driven by the built-in Windows PowerShell 5.1.
//
// Secret values never appear on a process command line on either platform:
// they travel over stdin.

import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export const ACCOUNT = process.env.SAXO_KEYCHAIN_ACCOUNT ?? 'saxo-mcp'

export const KC = {
  appKey: 'claude-saxo-app-key',
  appSecret: 'claude-saxo-app-secret',
  accessToken: 'claude-saxo-access-token',
  refreshToken: 'claude-saxo-refresh-token',
  expiresAt: 'claude-saxo-token-expires-at',
  env: 'claude-saxo-env',
} as const

export interface KeychainEntry {
  service: string
  value: string
  label?: string
}

export const STORE_NAME = process.platform === 'win32' ? 'Windows Credential Manager' : 'Keychain'

export function readKeychain(service: string): string | null {
  return readKeychainMany([service])[0] ?? null
}

// Reads several items in one round trip (one PowerShell start on Windows).
export function readKeychainMany(services: string[]): (string | null)[] {
  if (process.platform === 'win32') return winRead(services)
  if (process.platform === 'darwin') return services.map(macRead)
  throw unsupported()
}

export function writeKeychain(service: string, value: string, label?: string): void {
  writeKeychainMany([{ service, value, label }])
}

// Writes in the order given; callers rely on that for crash safety.
export function writeKeychainMany(entries: KeychainEntry[]): void {
  for (const e of entries) {
    for (const field of [e.service, ACCOUNT, e.value, e.label ?? '']) {
      if (/[\r\n]/.test(field)) throw new Error('keychain fields must not contain newlines')
    }
  }
  if (process.platform === 'win32') return winWrite(entries)
  if (process.platform === 'darwin') return entries.forEach(macWrite)
  throw unsupported()
}

// Removes items; missing ones are ignored.
export function deleteKeychainMany(services: string[]): void {
  if (process.platform === 'win32') {
    winRun({ op: 'delete', services })
    return
  }
  if (process.platform === 'darwin') {
    for (const service of services) {
      try {
        execFileSync('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', ACCOUNT], {
          stdio: 'ignore',
        })
      } catch {
        // not present
      }
    }
    return
  }
  throw unsupported()
}

function unsupported(): Error {
  return new Error(`saxo-mcp supports macOS and Windows; ${process.platform} has no credential store backend`)
}

// ── macOS ────────────────────────────────────────────────────────────────

function macRead(service: string): string | null {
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
// could read it via ps during the write. `security -i` parses stdin
// line-by-line, which is why newlines are rejected above.
function macWrite({ service, value, label }: KeychainEntry): void {
  const q = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`
  const parts = ['add-generic-password', '-U', '-s', q(service), '-a', q(ACCOUNT)]
  if (label) parts.push('-l', q(label))
  parts.push('-w', q(value))
  execFileSync('/usr/bin/security', ['-i'], {
    input: `${parts.join(' ')}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
  })
}

// ── Windows ──────────────────────────────────────────────────────────────
//
// The script is fixed (passed via -EncodedCommand); all data, including
// secrets, arrives as JSON on stdin, so nothing user-controlled is ever
// parsed as PowerShell. Items are stored as resource=<service>,
// user=<ACCOUNT>. Uses Windows PowerShell 5.1 (always present), since the
// WinRT type loader isn't available in PowerShell 7.

const WIN_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$null = [Windows.Security.Credentials.PasswordVault, Windows.Security.Credentials, ContentType = WindowsRuntime]
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
$vault = New-Object Windows.Security.Credentials.PasswordVault
if ($req.op -eq 'read') {
  $out = @()
  foreach ($s in $req.services) {
    try {
      $c = $vault.Retrieve($s, $req.account)
      $c.RetrievePassword()
      $out += ,$c.Password
    } catch {
      $out += ,$null
    }
  }
  [Console]::Out.Write((ConvertTo-Json -InputObject @($out) -Compress))
} elseif ($req.op -eq 'write') {
  foreach ($e in $req.entries) {
    try { $vault.Remove($vault.Retrieve($e.service, $req.account)) } catch {}
    $vault.Add((New-Object Windows.Security.Credentials.PasswordCredential($e.service, $req.account, $e.value)))
  }
  [Console]::Out.Write('ok')
} elseif ($req.op -eq 'delete') {
  foreach ($s in $req.services) {
    try { $vault.Remove($vault.Retrieve($s, $req.account)) } catch {}
  }
  [Console]::Out.Write('ok')
}
`
const WIN_ENCODED = Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64')

function powershellPath(): string {
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function winRun(request: object): string {
  return execFileSync(
    powershellPath(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WIN_ENCODED],
    {
      input: JSON.stringify({ ...request, account: ACCOUNT }),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 15_000,
    },
  )
}

function winRead(services: string[]): (string | null)[] {
  try {
    const parsed = JSON.parse(winRun({ op: 'read', services })) as unknown
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    return services.map((_, i) => {
      const v = arr[i]
      return typeof v === 'string' && v.trim() ? v.trim() : null
    })
  } catch {
    return services.map(() => null)
  }
}

function winWrite(entries: KeychainEntry[]): void {
  const out = winRun({ op: 'write', entries: entries.map(({ service, value }) => ({ service, value })) })
  if (out.trim() !== 'ok') throw new Error('writing to Windows Credential Manager failed')
}
