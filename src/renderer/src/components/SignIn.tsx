import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { ClientCertificate, HostProbe, HostSummary, SignInMethod, TroubleshootingTopic } from '@shared/ipc'
import { t } from '@shared/i18n'
import { ServerCertificate } from './ServerCertificate'
import { ClientCertificateField } from './ClientCertificateField'
import { PairWithPhone } from './PairWithPhone'
import { HermesCloudPanel } from './HermesCloud'
import { IPhoneAppPanel } from './IPhoneApp'
import { Troubleshooting } from './Troubleshooting'
import { composerDrafts } from '../state/composerDrafts'
import { moveHost } from '../state/composerHistory'
import { copyHostData, finishHostMove, followHostMove, undoHostCopy } from '../state/hostData'
import { switchEndingCall } from '../state/callSwitch'
import { hostName } from '../state/hostNames'
import { savedHostUrls } from '../state/savedHosts'
import { hostOnOtherScheme } from '@shared/hostAddress'
import { useMouseBack } from '../state/mouseBack'
import { Icon } from './icons'

/** "Name: value" lines into headers, or the first line that isn't one. */
export function parseHeaderLines(text: string): { ok: true; headers: Record<string, string> } | { ok: false; line: string } {
  const headers: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon <= 0) return { ok: false, line }
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  return { ok: true, headers }
}

const methodLabels = (): Record<SignInMethod, string> => ({
  password: t('User name and password'),
  oidc: t('Browser'),
  browser: t('Sign-in page'),
  token: t('Session token'),
  open: t('No sign-in')
})

// An abandoned edit can still have provisional keys at its target until
// main answers. Don't let a second form reuse a copy about to be undone.
const staged = new Map<string, Promise<unknown>>()

function trackCopies<T>(target: string, pending: Promise<T>): Promise<T> {
  const tracked = pending.finally(() => staged.delete(target))
  staged.set(target, tracked)
  return tracked
}

/** Connect to a Hermes dashboard: its address first, then whatever sign-in it asks for. */
/** `onCancel`, when adding another host, goes back to the one that's open. */
/** `editing`: Edit Connection for the open host, its address and user name filled in; `onDone` after it signs in. */
/**
 * `repairing`, with `editing`: the phone's Repair Connection, for a host that
 * can't connect. It changes that host in its place, as Edit Connection does;
 * an address saved as another dashboard offers to switch to it instead.
 */
export function SignIn({
  notice,
  onCancel,
  editing,
  repairing,
  onDone,
  onJoinAsGuest
}: {
  notice?: string
  onCancel?: () => void
  /** Join as guest: someone else's shared bots, with no Hermes of one's own. */
  onJoinAsGuest?: () => void
  editing?: HostSummary
  repairing?: boolean
  onDone?: () => void
}) {
  const [address, setAddress] = useState(editing?.url ?? '')
  const [url, setUrl] = useState<string | null>(null)
  const [methods, setMethods] = useState<SignInMethod[]>([])
  const [method, setMethod] = useState<SignInMethod>('password')
  const [username, setUsername] = useState(editing?.username ?? '')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [signingIn, setSigningIn] = useState(false)
  const [probing, setProbing] = useState(false)
  const busy = signingIn || probing
  /** Identifies the current address check and any Hermes Cloud lookup it starts. */
  const probeNumber = useRef(0)
  const interactive = useRef<string | null>(null)
  function abandon(waitingOnly: boolean) {
    const id = interactive.current
    if (!id) return
    interactive.current = null
    void window.conduit.cancelSignIn(id, waitingOnly)
  }
  useLayoutEffect(() => () => {
    probeNumber.current++
    abandon(true)
  }, [])
  /** The dashboard the password and token on the sign-in form were typed for. */
  const typedFor = useRef<string | null>(null)
  useMouseBack(busy ? undefined : onCancel)
  const [error, setError] = useState<string | null>(notice ?? null)
  /** Repair's address saved as another dashboard: Switch goes there. */
  const [savedAs, setSavedAs] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)
  const [cloud, setCloud] = useState(false)
  /** The Hermes Cloud agent at this address, when this computer is signed in to Hermes Cloud: its browser sign-in goes through that. */
  const [cloudAt, setCloudAt] = useState<{ url: string; agent: string } | null>(null)
  const cloudAgent = cloudAt && cloudAt.url === url ? cloudAt.agent : null
  const [gettingApp, setGettingApp] = useState(false)
  const [proxyOpen, setProxyOpen] = useState(!!editing?.certificate)
  /** The client certificate chosen (mTLS); undefined keeps Connection Setup's saved one, null takes it off. */
  const [certificate, setCertificate] = useState<ClientCertificate | null | undefined>(undefined)
  const [accessId, setAccessId] = useState('')
  const [accessSecret, setAccessSecret] = useState('')
  const [otherHeaders, setOtherHeaders] = useState('')
  /** An address whose certificate this computer doesn't trust: Install this server's certificate. */
  const [untrusted, setUntrusted] = useState<string | null>(null)
  /** The troubleshooting page the last failure points to, and the one open. */
  const [help, setHelp] = useState<TroubleshootingTopic | null>(null)
  const [troubleshooting, setTroubleshooting] = useState<TroubleshootingTopic | null>(null)
  /** An address a sign-in page answered for (a login proxy in front of the dashboard): Open Sign-In Page signs in there, in Conduit's window. */
  const [signInPage, setSignInPage] = useState<string | null>(null)

  /** The proxy's headers as typed, or an error to show. */
  function proxyHeaders(): { ok: true; headers?: Record<string, string> } | { ok: false; error: string } {
    const parsed = parseHeaderLines(otherHeaders)
    if (!parsed.ok) return { ok: false, error: t('Write each header on its own line as Name: value. This one isn’t: {line}', { line: parsed.line }) }
    const headers = { ...parsed.headers }
    if (accessId.trim() || accessSecret.trim()) {
      headers['CF-Access-Client-Id'] = accessId.trim()
      headers['CF-Access-Client-Secret'] = accessSecret.trim()
    }
    return { ok: true, headers: Object.keys(headers).length ? headers : undefined }
  }

  function clearProbe() {
    probeNumber.current++
    setProbing(false)
    setError(null)
    setSavedAs(null)
    setUntrusted(null)
    setHelp(null)
    setSignInPage(null)
  }

  function leaveAddress(go: () => void) {
    return () => {
      if (probing || signingIn) clearProbe()
      if (interactive.current) {
        abandon(false)
        setSigningIn(false)
      }
      go()
    }
  }

  async function findHost(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    clearProbe()
    const proxy = proxyHeaders()
    if (!proxy.ok) {
      setError(proxy.error)
      return
    }
    setProbing(true)
    // Editing away and back also abandons this check. Only the current check
    // can offer actions, start sign-in or release a newer check's busy state.
    const check = probeNumber.current
    const probe: HostProbe = await window.conduit.probe(address, proxy.headers, certificate, editing?.url)
      .catch(() => ({ ok: false as const, error: t('Couldn’t connect') }))
    if (check !== probeNumber.current) return
    setProbing(false)
    if (!probe.ok) {
      setError(probe.error)
      setUntrusted(probe.untrusted ?? null)
      setHelp(probe.help ?? null)
      setSignInPage(probe.browser ?? null)
      return
    }
    // What was typed for one dashboard is never sent to another, as on the phone.
    if (typedFor.current !== null && typedFor.current !== probe.url) {
      setPassword('')
      setToken('')
    }
    typedFor.current = probe.url
    setCloudAt(null)
    if (probe.methods.includes('oidc')) void cloudAgentAt(probe.url, check)
    setUrl(probe.url)
    setMethods(probe.methods)
    setMethod(editing && probe.methods.includes(editing.method) ? editing.method : (probe.methods[0] ?? 'password'))
    // An open dashboard needs nothing more.
    if (probe.methods.length === 1 && probe.methods[0] === 'open') {
      await signIn(probe.url, 'open')
    }
  }

  /** Whether Hermes Cloud lists an agent at `target`, asked only when this computer is signed in to it. */
  async function cloudAgentAt(target: string, asked: number) {
    // Only the latest address's answer counts: an older one landing last would drop this one's offer.
    const kept = await window.conduit.cloudStatus(false)
    if (!kept.signedIn || asked !== probeNumber.current) return
    const listed = await window.conduit.cloudStatus()
    if (asked !== probeNumber.current) return
    const agent = listed.ok ? listed.agents?.find(a => a.url === target) : undefined
    if (agent) setCloudAt({ url: target, agent: agent.id })
  }

  async function signIn(target: string, chosen: SignInMethod) {
    const viaCloud = chosen === 'oidc' && cloudAgent && target === url ? cloudAgent : undefined
    const attemptId = chosen === 'browser' || chosen === 'oidc' ? crypto.randomUUID() : undefined
    interactive.current = attemptId ?? null
    setSigningIn(true)
    setError(null)
    setSavedAs(null)
    const check = probeNumber.current
    while (staged.has(target)) {
      await staged.get(target)
      if (check !== probeNumber.current || (attemptId && attemptId !== interactive.current)) {
        if (!attemptId) setSigningIn(false)
        return
      }
    }
    const proxy = proxyHeaders()
    const headers = proxy.ok ? proxy.headers : undefined
    const request = { url: target, method: chosen, cloudAgent: viaCloud, username, password, token, headers, ...(attemptId ? { attemptId } : {}) }
    // The main result decides the fate of the copies even if the screen
    // closed in the meantime. Only the live form gets UI updates.
    function finished() {
      if (attemptId && interactive.current !== attemptId) return false
      interactive.current = null
      setSigningIn(false)
      return true
    }
    if (editing) {
      // What this computer keeps for the host goes to its new address before that window opens.
      const copied = copyHostData(editing.url, target)
      const editingHost = window.conduit.editHost(editing.url, { ...request, certificate })
      const result = await (attemptId && copied.length ? trackCopies(target, editingHost) : editingHost)
      const current = finished()
      if (!result.ok) {
        undoHostCopy(copied)
        if (!current) return
        if (repairing && result.savedAs) {
          setSavedAs(result.savedAs)
          setError(t("This address is your saved dashboard “{name}”. Repair won't change its sign-in; switch to it instead.", { name: hostName(result.savedAs) }))
        } else setError(result.error)
        return
      }
      // Draft clears merge the old address's tombstones into the new one here,
      // so they must read the old key before finishHostMove removes it.
      composerDrafts.moveHost(editing.url, result.url)
      finishHostMove(editing.url, result.url)
      moveHost(editing.url, result.url)
      if (current) onDone?.()
      return
    }
    // A saved host whose address this is on the other scheme signs in again in its place:
    // what this computer keeps for it goes to the new address first, as for Edit Connection.
    const moving = hostOnOtherScheme(savedHostUrls(), target)
    const copied = moving ? copyHostData(moving, target) : []
    const signing = window.conduit.signIn({ ...request, ...(certificate ? { certificate } : {}) })
    const result = await (attemptId && copied.length ? trackCopies(target, signing) : signing)
    const current = finished()
    if (!result.ok) {
      undoHostCopy(copied)
      if (current) setError(result.error)
      return
    }
    // The main process decides which host moved: its list can hold one this window's read of it
    // did not, and a host it only saved beside (a store without `replace`) moves nothing.
    const moved = followHostMove(result.movedFrom, target, moving, copied)
    if (!moved) return
    composerDrafts.moveHost(moved, target)
    moveHost(moved, target)
  }

  const switchToSaved = savedAs ? (
    <button className="secondary" type="button" onClick={() => void switchEndingCall(hostName(savedAs)).then(ok => ok && window.conduit.switchHost(savedAs))}>
      {t('Switch')}
    </button>
  ) : null

  function submit(event: FormEvent) {
    event.preventDefault()
    if (url) void signIn(url, method)
  }

  if (pairing) {
    return (
      <div className="signin">
        <PairWithPhone onBack={() => setPairing(false)} />
      </div>
    )
  }

  if (cloud) {
    return (
      <div className="signin">
        <HermesCloudPanel onBack={() => setCloud(false)} />
      </div>
    )
  }

  if (gettingApp) {
    return (
      <div className="signin">
        <div className="signin-card pair-card">
          <h1>{t('CollaborativeIA on iPhone')}</h1>
          <IPhoneAppPanel />
          <button className="link-button" type="button" onClick={() => setGettingApp(false)}>
            {t('Back')}
          </button>
        </div>
      </div>
    )
  }

  if (troubleshooting) {
    return (
      <div className="signin">
        <Troubleshooting topic={troubleshooting} onTopic={setTroubleshooting} untrusted={untrusted} onBack={() => setTroubleshooting(null)} />
      </div>
    )
  }

  return (
    <div className="signin">
      {url === null ? (
        <form className="signin-card" onSubmit={findHost}>
          {onCancel ? (
            <button className="signin-back" type="button" onClick={leaveAddress(onCancel)}>
              <Icon name="back" />
              {t('Back')}
            </button>
          ) : null}
          <h1>{repairing ? t('Repair Connection') : editing ? t('Connection Setup') : onCancel ? t('Add another Hermes') : t('Connect to Hermes')}</h1>
          <p>
            {editing
              ? t('Change this dashboard’s address or how CollaborativeIA signs in. CollaborativeIA signs in again before it keeps the change, and leaves the connection as it was if that fails.')
              : t('Enter the address of your Hermes dashboard, the same one the CollaborativeIA app on your phone uses.')}
          </p>
          <label className="field">
            {t('Dashboard address')}
            <input
              autoFocus
              value={address}
              readOnly={signingIn}
              onChange={event => {
                clearProbe()
                setAddress(event.target.value)
              }}
              placeholder={t('hermes.example.com or 192.168.1.20:9119')}
              spellCheck={false}
              autoCapitalize="off"
            />
          </label>
          {proxyOpen ? (
            <fieldset className="proxy-fields">
              <legend>{t('Proxy sign-in')}</legend>
              <p className="hint">{t('For a dashboard behind Cloudflare Access or another proxy that checks headers. They go only to this address, over HTTPS.')}</p>
              <label className="field">
                {t('Cloudflare Access client ID')}
                <input value={accessId} onChange={e => setAccessId(e.target.value)} spellCheck={false} autoCapitalize="off" />
              </label>
              <label className="field">
                {t('Cloudflare Access client secret')}
                <input type="password" value={accessSecret} onChange={e => setAccessSecret(e.target.value)} />
              </label>
              <label className="field">
                {t('Other headers')}
                <textarea
                  rows={2}
                  value={otherHeaders}
                  onChange={e => setOtherHeaders(e.target.value)}
                  placeholder="X-Pangolin-Token: …"
                  spellCheck={false}
                  autoCapitalize="off"
                />
              </label>
              <ClientCertificateField value={certificate} saved={editing?.certificate} onChange={setCertificate} disabled={busy} />
            </fieldset>
          ) : null}
          {error ? <div className="error-text" role="alert">{error}</div> : null}
          {switchToSaved}
          {untrusted ? <ServerCertificate url={untrusted} /> : null}
          {error && signInPage ? (
            <button className="secondary" type="button" disabled={busy} onClick={() => void signIn(signInPage, 'browser')}>
              {t('Open Sign-In Page')}
            </button>
          ) : null}
          {error && help ? (
            <button className="link-button" type="button" onClick={() => setTroubleshooting(help)}>
              {t('Troubleshoot Connection')}
            </button>
          ) : null}
          <button className="primary" type="submit" disabled={busy || !address.trim()}>
            {busy ? t('Connecting…') : t('Continue')}
          </button>
          {!proxyOpen ? (
            <button className="link-button proxy-toggle" type="button" onClick={() => setProxyOpen(true)}>
              {t('Behind Cloudflare Access or another proxy?')}
            </button>
          ) : null}
          {editing ? (
            proxyOpen ? <p className="hint">{t('Leave the proxy sign-in empty to keep the one saved for this address.')}</p> : null
          ) : (
            <>
              <div className="or-line">{t('or')}</div>
              <button className="secondary pair-button" type="button" onClick={leaveAddress(() => setCloud(true))}>
                {t('Sign in with Hermes Cloud')}
              </button>
              <button className="secondary pair-button" type="button" onClick={leaveAddress(() => setPairing(true))}>
                {t('Pair with your iPhone')}
              </button>
              {onJoinAsGuest ? (
                <button className="secondary pair-button" type="button" onClick={leaveAddress(onJoinAsGuest)}>
                  {t('Join as guest')}
                </button>
              ) : null}
              <button className="link-button" type="button" onClick={leaveAddress(() => setGettingApp(true))}>
                {t('No CollaborativeIA on your iPhone yet?')}
              </button>
            </>
          )}
          {onCancel ? (
            <button className="link-button" type="button" onClick={leaveAddress(onCancel)}>
              {t('Cancel')}
            </button>
          ) : null}
        </form>
      ) : (
        <form className="signin-card" onSubmit={submit}>
          <h1>{t('Sign in')}</h1>
          <p>{url}</p>
          {methods.length > 1 ? (
            <div className="segmented" role="group" aria-label={t('Sign-in method')}>
              {methods.map(m => (
                <button key={m} type="button" disabled={busy} aria-pressed={m === method} onClick={() => setMethod(m)}>
                  {methodLabels()[m]}
                </button>
              ))}
            </div>
          ) : null}
          {method === 'password' ? (
            <>
              <label className="field">
                {t('User name')}
                <input autoFocus value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" spellCheck={false} />
              </label>
              <label className="field">
                {t('Password')}
                <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" />
              </label>
            </>
          ) : null}
          {method === 'token' ? (
            <label className="field">
              {t('Session token')}
              <input autoFocus value={token} onChange={e => setToken(e.target.value)} spellCheck={false} />
            </label>
          ) : null}
          {method === 'open' ? <p>{t('This dashboard doesn’t ask for a sign-in.')}</p> : null}
          {method === 'oidc' ? <p>{cloudAgent ? t('This is one of your Hermes Cloud agents, so CollaborativeIA signs in with your Hermes Cloud sign-in.') : t('This will open your browser to sign in.')}</p> : null}
          {method === 'browser' ? <p>{t('This opens the dashboard’s sign-in page in a CollaborativeIA window.')}</p> : null}
          {error ? <div className="error-text" role="alert">{error}</div> : null}
          {switchToSaved}
          <button className="primary" type="submit" disabled={busy}>
            {busy ? t('Signing in…') : method === 'oidc' ? (cloudAgent ? t('Sign in with Hermes Cloud') : t('Sign in with browser')) : method === 'browser' ? t('Open Sign-In Page') : t('Sign in')}
          </button>
          <button
            className="link-button"
            type="button"
            onClick={() => {
              if (busy && (method === 'oidc' || method === 'browser')) {
                abandon(false)
                setSigningIn(false)
              }
              setUrl(null)
              clearProbe()
            }}
          >
            {t('Use a different address')}
          </button>
        </form>
      )}
    </div>
  )
}
