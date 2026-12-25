/**
 * What went wrong reaching a dashboard, in the phone's words
 * (Conduit/Services/ConnectionFailure.swift): a network or TLS failure is
 * named by the check that failed, rather than shown as Node's own error.
 * No TLS check is ever overridden: a certificate this computer refuses
 * stays refused, and the message says what to fix.
 */
import { t } from '../shared/i18n'
import type { TroubleshootingTopic } from '../shared/ipc'
import { CLIENT_CERTIFICATE_ALERT } from './clientCertificates'

export type ConnectionFailureKind = 'timedOut' | 'hostNotFound' | 'unreachable' | 'localNetworkBlocked' | 'tlsUntrusted' | 'tlsBadDate' | 'tlsHostnameMismatch' | 'tlsClientCertificate' | 'tlsFailure'

const UNTRUSTED = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
  'CERT_REJECTED'
])

/** The error codes along `error`'s cause chain (fetch wraps the socket's in `cause`), and the addresses a host unreachable named. */
function codes(error: unknown): { codes: string[]; names: string[]; unreachable: string[] } {
  const found: string[] = []
  const names: string[] = []
  const unreachable: string[] = []
  const note = (row: { code?: unknown; address?: unknown }) => {
    if (typeof row.code !== 'string') return
    found.push(row.code)
    if (row.code === 'EHOSTUNREACH' && typeof row.address === 'string') unreachable.push(row.address)
  }
  let current: unknown = error
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const row = current as { code?: unknown; address?: unknown; name?: unknown; cause?: unknown; errors?: unknown }
    note(row)
    if (typeof row.name === 'string') names.push(row.name)
    // A host with several addresses fails each: an AggregateError holds them.
    if (Array.isArray(row.errors)) for (const inner of row.errors) if (inner && typeof inner === 'object') note(inner as { code?: unknown; address?: unknown })
    current = row.cause
  }
  return { codes: found, names, unreachable }
}

/** Node fetch wraps socket failures in cause, including a body cut short after headers.
 * Fail closed on mixed failures (e.g. one refused address and one timeout). */
const DROPPED = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH',
  'ECONNRESET', 'EHOSTDOWN', 'ENETDOWN', 'EPIPE', 'UND_ERR_SOCKET'
])

export function droppedTransport(error: unknown): boolean {
  const { codes: found, names } = codes(error)
  return !names.includes('AbortError') && !names.includes('TimeoutError') && found.length > 0 && found.every(code => DROPPED.has(code))
}

/**
 * An address macOS's Local Network privacy covers: a private or link-local
 * one. Tailscale's 100.64/10 and fd7a:115c:a1e0::/48 go through its own
 * interface, so they aren't.
 */
export function isLocalNetworkAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^::ffff:/, '')
  if (ip.startsWith('fd7a:115c:a1e0:')) return false
  return (
    /^10\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    /^169\.254\./.test(ip) ||
    /^fe[89ab][0-9a-f]:/.test(ip) ||
    /^f[cd][0-9a-f]{2}:/.test(ip)
  )
}

/**
 * Which failure `error` is, or null when it isn't one of these (the caller keeps its own words).
 * On a Mac, a host unreachable at a local address is what Local Network privacy
 * answers when it blocks Conduit (issue 902), so it says that rather than to check the dashboard.
 */
export function connectionFailureKind(error: unknown, platform: string = process.platform): ConnectionFailureKind | null {
  const { codes: found, names, unreachable } = codes(error)
  const has = (...wanted: string[]) => found.some(code => wanted.includes(code))
  if (has('CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID')) return 'tlsBadDate'
  if (has('ERR_TLS_CERT_ALTNAME_INVALID')) return 'tlsHostnameMismatch'
  if (found.some(code => UNTRUSTED.has(code))) return 'tlsUntrusted'
  // The server's alert that it wants a client certificate, or turned down the one presented (mTLS).
  if (found.some(code => CLIENT_CERTIFICATE_ALERT.test(code))) return 'tlsClientCertificate'
  if (found.some(code => code.startsWith('ERR_SSL_') || code.startsWith('ERR_TLS_')) || has('EPROTO')) return 'tlsFailure'
  if (names.includes('TimeoutError') || has('ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT')) return 'timedOut'
  if (has('ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME')) return 'hostNotFound'
  if (platform === 'darwin' && unreachable.some(isLocalNetworkAddress)) return 'localNetworkBlocked'
  if (has('ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EHOSTDOWN', 'ENETDOWN', 'UND_ERR_SOCKET')) return 'unreachable'
  return null
}

export function connectionFailureMessage(kind: ConnectionFailureKind): string {
  switch (kind) {
    case 'timedOut':
      return t('The dashboard did not respond in time. Check the address, the network connection, and whether the Hermes dashboard is running.')
    case 'hostNotFound':
      return t('CollaborativeIA could not find that host. Check the dashboard address and try again.')
    case 'unreachable':
      return t('CollaborativeIA could not connect to the dashboard at this address. Make sure the dashboard is running and that this device can reach it.')
    case 'localNetworkBlocked':
      return t('CollaborativeIA couldn’t reach the dashboard at this local address. If the Hermes machine is on and the dashboard is running, macOS may be blocking CollaborativeIA: turn it on in System Settings > Privacy & Security > Local Network (add CollaborativeIA there if it isn’t listed), then try again.')
    case 'tlsUntrusted':
      return t(
        'CollaborativeIA reached the server, but this computer doesn’t trust its TLS certificate. If you use your own certificate authority, install its root certificate in this computer’s trusted certificates, then try again.'
      )
    case 'tlsBadDate':
      return t('The dashboard certificate is expired or not yet valid. Check the certificate dates and this device’s date and time.')
    case 'tlsHostnameMismatch':
      return t(
        'CollaborativeIA reached the server, but its TLS certificate isn’t issued for this address. Connect with a name or IP address the certificate lists, or add this address to the certificate.'
      )
    case 'tlsClientCertificate':
      return t(
        'The server asks for a client certificate, or didn’t accept the one CollaborativeIA presented. Choose the certificate it accepts under Proxy sign-in, then try again.'
      )
    case 'tlsFailure':
      return t('CollaborativeIA could not establish a secure connection to the dashboard. The server’s TLS certificate may be misconfigured.')
  }
}

/**
 * The troubleshooting page a failure opens, after the phone's: a certificate
 * failure opens HTTPS & certificates; a timeout, an unknown host, an
 * unreachable server or a Mac's blocked local network opens Network & reachability.
 */
export function troubleshootingTopic(kind: unknown): TroubleshootingTopic | null {
  if (typeof kind !== 'string') return null
  if (kind.startsWith('tls')) return 'tls'
  return kind === 'timedOut' || kind === 'hostNotFound' || kind === 'unreachable' || kind === 'localNetworkBlocked' ? 'network' : null
}

/** `error` in the phone's words when it's a network or TLS failure, else null. */
export function describeConnectionFailure(error: unknown): string | null {
  const kind = connectionFailureKind(error)
  return kind ? connectionFailureMessage(kind) : null
}

/**
 * A 401 or 403 where no credentials were sent (the dashboard's status, read
 * before any sign-in): something in front of the dashboard, such as a
 * proxy's IP allowlist, refused this computer. Never bad credentials.
 */
export function accessDeniedMessage(): string {
  return t(
    'CollaborativeIA reached the server, but it refused this device. If a proxy, firewall or access list only lets in some networks, connect from one it allows, such as your VPN, Tailscale or home Wi-Fi.'
  )
}
