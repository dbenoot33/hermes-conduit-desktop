/**
 * Client certificates (mTLS), after the phone's ClientCertificates.swift:
 * for a dashboard behind a proxy that asks for one (Caddy's or nginx's
 * client_auth, Traefik's mTLS, a company gateway). The person imports a
 * PKCS #12 file (.p12, .pfx) or a PEM certificate with its key for one
 * dashboard; Conduit presents it on that dashboard's REST calls and sockets
 * only, and never anywhere else. It is kept encrypted with the host's other
 * secrets (store.ts).
 *
 * Node's fetch and `ws` take the identity on their TLS options: fetch
 * through an undici Agent made for it, `ws` straight on its options.
 * Loading undici also puts it behind every other fetch in this process,
 * unless Electron's own copy loaded first, as it does when the computer sets
 * NODE_USE_ENV_PROXY. So a fix in undici needs both: this package and an
 * Electron that carries it (desktop#2653).
 */
import tls from 'node:tls'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { Duplex } from 'node:stream'
import { isIP } from 'node:net'
import { Agent, buildConnector } from 'undici'
import { t } from '../shared/i18n'
import type { ClientCertificate, ClientCertificateFile } from '../shared/ipc'
import type { Fetch } from './auth'

export type { ClientCertificate, ClientCertificateFile }

export type CertificateRead =
  | { ok: true; certificate: ClientCertificate }
  | { ok: false; reason: 'passphrase' | 'noKey' | 'noCertificate' | 'unreadable' | 'mismatch'; error: string }

const PEM_CERT = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
const PEM_KEY = /-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/

/** The TLS options that present `certificate`. */
export function secureOptions(certificate: ClientCertificate): tls.SecureContextOptions {
  // An empty password stays: a file that opens only with '' doesn't open without one.
  const passphrase = certificate.passphrase ?? undefined
  if (certificate.pfx) return { pfx: Buffer.from(certificate.pfx, 'base64'), passphrase }
  return { cert: certificate.cert, key: certificate.key, passphrase }
}

const name = (row: unknown): string => {
  if (!row || typeof row !== 'object') return ''
  const fields = row as Record<string, unknown>
  const pick = (key: string) => (Array.isArray(fields[key]) ? String((fields[key] as unknown[])[0] ?? '') : typeof fields[key] === 'string' ? (fields[key] as string) : '')
  return pick('CN') || pick('O') || pick('OU')
}

const failure = (reason: Exclude<CertificateRead, { ok: true }>['reason'], triedPassword = false): CertificateRead => {
  const error = {
    passphrase: triedPassword ? t('That password doesn’t open this certificate.') : t('Enter the certificate’s password.'),
    noKey: t('This file has no private key. Choose a .p12 or .pfx file, or the certificate together with its key.'),
    noCertificate: t('This file has no certificate. Choose a .p12 or .pfx file, or the certificate together with its key.'),
    unreadable: t('CollaborativeIA couldn’t read this certificate. Choose a .p12 or .pfx file, or a PEM certificate and its key.'),
    mismatch: t('This private key doesn’t belong to the certificate.')
  }[reason]
  return { ok: false, reason, error }
}

/** What `options` holds, read as Node would present it; the reason when it can't be. */
function describe(options: tls.SecureContextOptions): { ok: true; subject: string; issuer: string; expires: string; fingerprint: string } | { ok: false; reason: 'passphrase' | 'mismatch' | 'unreadable' | 'noCertificate' } {
  let context: tls.SecureContext
  try {
    context = tls.createSecureContext(options)
  } catch (error) {
    const text = `${(error as Error).message ?? ''} ${(error as { code?: string }).code ?? ''}`
    if (/mac verify|bad decrypt|BAD_DECRYPT|INCORRECT_PASSWORD|passphrase|DECODE_ERROR/i.test(text)) return { ok: false, reason: 'passphrase' }
    if (/KEY_VALUES_MISMATCH|key values mismatch/i.test(text)) return { ok: false, reason: 'mismatch' }
    return { ok: false, reason: 'unreadable' }
  }
  // An unconnected socket over the context reads its certificate without any handshake.
  const socket = new tls.TLSSocket(new Duplex({ read() {}, write(_chunk, _encoding, done) { done() } }), { secureContext: context })
  try {
    const cert = socket.getCertificate() as tls.PeerCertificate | null
    if (!cert || !('subject' in cert) || !cert.valid_to) return { ok: false, reason: 'noCertificate' }
    const expires = new Date(cert.valid_to)
    return {
      ok: true,
      subject: name(cert.subject) || t('Client certificate'),
      issuer: name(cert.issuer),
      expires: Number.isNaN(expires.getTime()) ? cert.valid_to : expires.toISOString(),
      fingerprint: cert.fingerprint256 ?? ''
    }
  } finally {
    socket.destroy()
  }
}

/**
 * The identity in the files the person chose: one PKCS #12 file, or PEM
 * certificate and key (one file holding both, or one of each). `passphrase`
 * opens a PKCS #12 file or an encrypted key.
 */
export function readClientCertificate(files: ClientCertificateFile[], passphrase?: string): CertificateRead {
  if (!files.length) return failure('unreadable')
  const bytes = files.map(file => Buffer.from(file.data, 'base64'))
  const texts = bytes.map(b => b.toString('latin1'))
  const pem = texts.some(text => text.includes('-----BEGIN '))
  const secret = passphrase || undefined
  if (!pem) {
    if (files.length !== 1) return failure('unreadable')
    const pfx = files[0].data
    const read = describe({ pfx: bytes[0], passphrase: secret })
    // PKCS #12 files nearly always have a password; an empty one is tried as none too.
    if (!read.ok && read.reason === 'passphrase' && secret === undefined) {
      const empty = describe({ pfx: bytes[0], passphrase: '' })
      if (empty.ok) return { ok: true, certificate: { pfx, passphrase: '', ...summary(empty) } }
    }
    if (!read.ok) return failure(read.reason === 'mismatch' ? 'unreadable' : read.reason, secret !== undefined)
    return { ok: true, certificate: { pfx, ...(secret !== undefined ? { passphrase: secret } : {}), ...summary(read) } }
  }
  const all = texts.join('\n')
  const certs = all.match(PEM_CERT) ?? []
  const key = all.match(PEM_KEY)?.[0]
  if (!certs.length) return failure('noCertificate')
  if (!key) return failure('noKey')
  const encrypted = /ENCRYPTED PRIVATE KEY|Proc-Type: 4,ENCRYPTED/.test(key)
  if (encrypted && !secret) return failure('passphrase')
  // The leaf first, whatever order the files came in; the rest go with it as its chain.
  const cert = leafFirst(certs, key, secret).join('\n') + '\n'
  const read = describe({ cert, key, passphrase: secret })
  if (!read.ok) return failure(read.reason, secret !== undefined)
  return { ok: true, certificate: { cert, key: key + '\n', ...(secret !== undefined ? { passphrase: secret } : {}), ...summary(read) } }
}

const summary = (read: { subject: string; issuer: string; expires: string; fingerprint: string }) => ({
  subject: read.subject,
  issuer: read.issuer,
  expires: read.expires,
  fingerprint: read.fingerprint
})

/** A certificate as the renderer gets it from a choice or a check: without its secrets. */
export function certificateCard(certificate: ClientCertificate | undefined): Omit<ClientCertificate, 'pfx' | 'cert' | 'key' | 'passphrase'> | undefined {
  if (!certificate) return undefined
  return { subject: certificate.subject, issuer: certificate.issuer, expires: certificate.expires, fingerprint: certificate.fingerprint }
}

/** Whether a stored value still reads as a certificate (a store from another build, or a torn one, is dropped). */
export function storedCertificate(value: unknown): ClientCertificate | undefined {
  if (!value || typeof value !== 'object') return undefined
  const c = value as Partial<ClientCertificate>
  const text = (v: unknown) => typeof v === 'string'
  if (!text(c.subject) || !text(c.expires) || !text(c.fingerprint)) return undefined
  if (!(text(c.pfx) || (text(c.cert) && text(c.key)))) return undefined
  return {
    ...(c.pfx ? { pfx: c.pfx } : { cert: c.cert, key: c.key }),
    ...(typeof c.passphrase === 'string' ? { passphrase: c.passphrase } : {}),
    subject: c.subject!,
    issuer: typeof c.issuer === 'string' ? c.issuer : '',
    expires: c.expires!,
    fingerprint: c.fingerprint!
  }
}

/**
 * A certificate the window sent back, read again here: only one that still
 * opens with its password is used.
 */
export function checkClientCertificate(value: unknown): ClientCertificate | undefined {
  const stored = storedCertificate(value)
  if (!stored) return undefined
  const files = stored.pfx
    ? [{ name: 'certificate.p12', data: stored.pfx }]
    : [{ name: 'certificate.pem', data: Buffer.from(`${stored.cert}\n${stored.key}`).toString('base64') }]
  const read = readClientCertificate(files, stored.passphrase)
  return read.ok ? read.certificate : undefined
}

/** Whether `url` may present the certificate chosen for `baseUrl`: the same host and port, over HTTPS or WSS. */
export function presentsCertificate(url: string, baseUrl: string): boolean {
  try {
    const target = new URL(url)
    const base = new URL(baseUrl)
    if (base.protocol !== 'https:' || (target.protocol !== 'https:' && target.protocol !== 'wss:')) return false
    const port = (u: URL) => u.port || '443'
    return target.hostname.toLowerCase() === base.hostname.toLowerCase() && port(target) === port(base)
  } catch {
    return false
  }
}

/**
 * One Agent per certificate and dashboard: its connections and TLS sessions
 * are kept for the next request. Its connector presents the certificate
 * only on connections to the dashboard's host and port, so a redirect that
 * leaves the host is followed without it.
 */
const agents = new Map<string, Agent>()
const MAX_AGENTS = 16

function agentFor(certificate: ClientCertificate, baseUrl: string): Agent {
  const base = new URL(baseUrl)
  const host = base.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const port = Number(base.port || 443)
  const key = `${host}:${port}\n${certificate.fingerprint}\n${certificate.passphrase ?? ''}\n${(certificate.pfx ?? certificate.key ?? '').length}`
  let agent = agents.get(key)
  if (!agent) {
    const presenting = buildConnector(secureOptions(certificate) as buildConnector.BuildOptions)
    const plain = buildConnector({})
    agent = new Agent({
      connect: (options, callback) => {
        const target = String(options.hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
        const targetPort = Number(options.port || (options.protocol === 'http:' ? 80 : 443))
        const mine = options.protocol === 'https:' && target === host && targetPort === port
        return (mine ? presenting : plain)(options, callback)
      }
    })
    agents.set(key, agent)
    while (agents.size > MAX_AGENTS) {
      const [oldest, old] = agents.entries().next().value as [string, Agent]
      agents.delete(oldest)
      void old.close().catch(() => {})
    }
  }
  return agent
}

/** A fetch that presents `certificate` to `baseUrl`'s host and port, and nowhere else. */
export function certificateFetch(fetchImpl: Fetch, baseUrl: string, certificate: ClientCertificate | undefined): Fetch {
  if (!certificate || !baseUrl.toLowerCase().startsWith('https://')) return fetchImpl
  return ((input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!presentsCertificate(url, baseUrl)) return fetchImpl(input, init)
    return fetchImpl(input, { ...init, dispatcher: agentFor(certificate, baseUrl) } as RequestInit)
  }) as Fetch
}

/** The socket options that present `certificate` to `url`, when it may. */
export function certificateSocketOptions(url: string, baseUrl: string, certificate: ClientCertificate | undefined): tls.SecureContextOptions {
  return certificate && presentsCertificate(url, baseUrl) ? secureOptions(certificate) : {}
}

/** The alerts a server sends when it wants a client certificate, or doesn't take the one it got (connectionFailure.ts). */
export const CLIENT_CERTIFICATE_ALERT = /^ERR_SSL_(?:TLSV13_ALERT_CERTIFICATE_REQUIRED|TLSV1_ALERT_CERTIFICATE_REQUIRED|SSLV3_ALERT_BAD_CERTIFICATE|TLSV1_ALERT_UNKNOWN_CA|SSLV3_ALERT_CERTIFICATE_UNKNOWN|SSLV3_ALERT_CERTIFICATE_EXPIRED|SSLV3_ALERT_CERTIFICATE_REVOKED)$/

/**
 * Whether the server at `url` turns this computer away for want of a client
 * certificate (or the one given). Fetch only says "other side closed" when a
 * TLS 1.3 server sends that alert after the handshake, so a failed read is
 * asked again on a socket of its own, which hears the alert. Nothing is
 * trusted or sent but a HEAD for /, and the socket closes at once.
 */
export function askedForClientCertificate(url: string, certificate?: ClientCertificate, timeoutMs = 8_000): Promise<boolean> {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return Promise.resolve(false)
  }
  if (target.protocol !== 'https:') return Promise.resolve(false)
  const host = target.hostname.replace(/^\[|\]$/g, '')
  return new Promise(resolve => {
    let done = false
    const finish = (asked: boolean) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(asked)
    }
    const socket = tls.connect(
      { host, port: Number(target.port || 443), servername: isIP(host) ? undefined : host, rejectUnauthorized: false, ...(certificate ? secureOptions(certificate) : {}) },
      () => socket.write(`HEAD / HTTP/1.1\r\nHost: ${target.host}\r\nConnection: close\r\n\r\n`)
    )
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.on('error', error => finish(CLIENT_CERTIFICATE_ALERT.test(String((error as { code?: unknown }).code ?? ''))))
    socket.on('data', () => finish(false))
    socket.on('close', () => finish(false))
  })
}

/**
 * Puts the certificate the private key belongs to first. A chain picked as
 * ca.crt then client.crt, or a bundle that lists the CA first, would
 * otherwise present the CA. When the key can't be read here, the one that
 * issued none of the others goes first.
 */
export function leafFirst(certs: string[], key: string, passphrase?: string): string[] {
  if (certs.length < 2) return certs
  let parsed: X509Certificate[]
  try {
    parsed = certs.map(pem => new X509Certificate(pem))
  } catch {
    return certs
  }
  let leaf = -1
  try {
    const privateKey = createPrivateKey({ key, ...(passphrase ? { passphrase } : {}) })
    leaf = parsed.findIndex(cert => cert.checkPrivateKey(privateKey))
  } catch {
    // An unreadable key fails in describe() with its own reason.
  }
  // x.checkIssued(y) is whether y issued x: the leaf is the one that issued none of the others.
  if (leaf < 0) leaf = parsed.findIndex(cert => !parsed.some(other => other !== cert && other.checkIssued(cert)))
  return leaf <= 0 ? certs : [certs[leaf], ...certs.filter((_, i) => i !== leaf)]
}
