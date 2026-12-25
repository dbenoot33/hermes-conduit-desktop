/**
 * Sites whose certificate the user chose to open anyway in a bot's browser
 * (desktop issue 1967): a device on their network with a certificate of its
 * own. Only the user's click in the panel adds one: the bot has no action for
 * it. Each is that host's certificate and no other, in that bot's browser,
 * until Conduit quits.
 */

/** What the user can go past, by Chromium's name: an unknown issuer, another site's name, a date out of range. A revoked one isn't here. */
const CAN_GO_PAST = new Set(['net::ERR_CERT_AUTHORITY_INVALID', 'net::ERR_CERT_COMMON_NAME_INVALID', 'net::ERR_CERT_DATE_INVALID'])

/** A page that didn't open over its certificate, for the panel's Open Anyway. */
export interface UntrustedPage {
  url: string
  host: string
  fingerprint: string
}

/** The site an address names, with its port; '' for one without a certificate. */
function secureHost(url: string): string {
  try {
    const { protocol, host } = new URL(url)
    return protocol === 'https:' || protocol === 'wss:' ? host : ''
  } catch {
    return ''
  }
}

/** The page the user can open anyway, or null when its problem isn't one to go past. */
export function untrustedPage(url: string, error: string, fingerprint: string): UntrustedPage | null {
  const host = secureHost(url)
  return host && fingerprint && CAN_GO_PAST.has(error) ? { url, host, fingerprint } : null
}

export class CertificateTrust {
  /** By browser key: the hosts opened anyway, each with its certificate. */
  private readonly trusted = new Map<string, Map<string, string>>()

  trust(key: string, page: UntrustedPage): void {
    const hosts = this.trusted.get(key) ?? new Map<string, string>()
    hosts.set(page.host, page.fingerprint)
    this.trusted.set(key, hosts)
  }

  /** Whether the user opened this site anyway, with this same certificate and a problem they could go past. */
  allows(key: string, url: string, error: string, fingerprint: string): boolean {
    const page = untrustedPage(url, error, fingerprint)
    return !!page && this.trusted.get(key)?.get(page.host) === fingerprint
  }

  forget(key: string): void {
    this.trusted.delete(key)
  }
}
