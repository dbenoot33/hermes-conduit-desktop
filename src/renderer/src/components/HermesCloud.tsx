import { useEffect, useRef, useState } from 'react'
import type { CloudAgentSummary, CloudResult } from '@shared/ipc'
import { t } from '@shared/i18n'
import { savedHostUrls } from '../state/savedHosts'
import { switchEndingCall } from '../state/callSwitch'
import { hostName } from '../state/hostNames'

/** The portal's word for an agent's state, in the person's words. */
export function cloudAgentState(agent: CloudAgentSummary): string {
  if (agent.sleeping) return t('Asleep, wakes when you open it')
  switch (agent.status.toUpperCase()) {
    case 'RUNNING':
      return t('Running')
    case 'STARTING':
    case 'PROVISIONING':
    case 'CREATING':
      return t('Starting')
    case 'STOPPED':
    case 'STOPPING':
      return t('Stopped')
    case 'ERROR':
    case 'FAILED':
      return t('Not working')
    default:
      return agent.status ? agent.status.toLowerCase() : ''
  }
}

/**
 * Hermes Cloud: sign in to the Nous portal once, in the browser, and connect to
 * any agent it hosts for you without typing an address or signing in to each.
 * An agent already saved here opens instead.
 */
export function HermesCloudPanel({ onBack }: { onBack: () => void }) {
  const [result, setResult] = useState<CloudResult | null>(null)
  const [busy, setBusy] = useState<'signIn' | 'read' | string | null>('read')
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const cancelled = useRef(false)
  /** A portal sign-in is waiting on the browser: Back cancels it, so no sign-in lands with the panel gone. */
  const signingIn = useRef(false)

  useEffect(() => {
    alive.current = true
    void window.conduit.cloudStatus().then(answer => {
      if (!alive.current) return
      setResult(answer)
      setError(answer.ok ? null : answer.error)
      setBusy(null)
    })
    return () => {
      alive.current = false
      if (signingIn.current) void window.conduit.cloudCancelSignIn()
    }
  }, [])

  async function signIn() {
    setBusy('signIn')
    setError(null)
    cancelled.current = false
    signingIn.current = true
    const answer = await window.conduit.cloudSignIn().finally(() => {
      signingIn.current = false
    })
    if (!alive.current) return
    setBusy(null)
    if (answer.ok) setResult(answer)
    else if (cancelled.current) setResult(previous => previous ?? { ok: true, signedIn: answer.signedIn })
    else {
      setError(answer.error)
      setResult(previous => (previous?.ok ? { ...previous, signedIn: answer.signedIn } : answer))
    }
  }

  async function refresh() {
    setBusy('read')
    setError(null)
    const answer = await window.conduit.cloudStatus()
    if (!alive.current) return
    setBusy(null)
    setResult(answer)
    if (!answer.ok) setError(answer.error)
  }

  async function connect(agent: CloudAgentSummary) {
    if (!agent.url) return
    // Opening another dashboard ends a call on this one: ask first, as Switch does.
    // A saved agent goes by the name it has here.
    if (!(await switchEndingCall(saved.has(agent.url) ? hostName(agent.url) : agent.name))) return
    setBusy(agent.id)
    setError(null)
    const answer = await window.conduit.signIn({ url: agent.url, method: 'oidc', cloudAgent: agent.id })
    if (!alive.current) return
    setBusy(null)
    if (!answer.ok) setError(answer.error)
  }

  async function signOut() {
    await window.conduit.cloudSignOut()
    if (!alive.current) return
    setResult({ ok: true, signedIn: false })
    setError(null)
  }

  const signedIn = Boolean(result?.signedIn)
  const agents = result?.ok ? (result.agents ?? []) : []
  const team = result?.ok ? result.team : undefined
  const saved = new Set(savedHostUrls())

  return (
    <div className="signin-card cloud-card">
      <h1>{t('Hermes Cloud')}</h1>
      {!signedIn ? (
        <>
          <p>{t('Sign in with your Nous account once, and CollaborativeIA lists the agents Hermes Cloud runs for you. Pick one to connect, with no address to type.')}</p>
          {error ? <div className="error-text" role="alert">{error}</div> : null}
          <button className="primary" type="button" disabled={busy !== null} onClick={() => void signIn()}>
            {busy === 'signIn' ? t('Waiting for your browser…') : busy === 'read' ? t('Checking…') : t('Sign in with Nous Portal')}
          </button>
          {busy === 'signIn' ? (
            <button
              className="link-button"
              type="button"
              onClick={() => {
                cancelled.current = true
                void window.conduit.cloudCancelSignIn()
              }}
            >
              {t('Cancel sign-in')}
            </button>
          ) : null}
        </>
      ) : (
        <>
          <p>{team ? t('Your agents on Hermes Cloud, in {team}.', { team }) : t('Your agents on Hermes Cloud.')}</p>
          {error ? <div className="error-text" role="alert">{error}</div> : null}
          {busy === 'read' && !agents.length ? <p>{t('Checking…')}</p> : null}
          {result?.ok && result.agents !== undefined && !agents.length && busy !== 'read' ? <p>{t('This account has no agents on Hermes Cloud yet. Make one in Nous Portal, then check again.')}</p> : null}
          {agents.length ? (
            <ul className="cloud-agents" aria-label={t('Hermes Cloud agents')}>
              {agents.map(agent => {
                const isSaved = agent.url !== null && saved.has(agent.url)
                return (
                  <li key={agent.id} className="cloud-agent">
                    <div className="cloud-agent-text">
                      <span className="cloud-agent-name">{agent.name}</span>
                      <span className="cloud-agent-state">{cloudAgentState(agent)}</span>
                    </div>
                    {/* A saved one signs in again too, so one whose grant ran out opens signed in. */}
                    <button
                      className="secondary"
                      type="button"
                      disabled={busy !== null || !agent.url}
                      title={agent.url ? undefined : t('This agent has no dashboard to open yet.')}
                      onClick={() => void connect(agent)}
                    >
                      {busy === agent.id ? t('Connecting…') : isSaved ? t('Open') : t('Connect')}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : null}
          <button className="link-button" type="button" disabled={busy !== null} onClick={() => void refresh()}>
            {t('Check again')}
          </button>
          <button className="link-button" type="button" disabled={busy !== null} onClick={() => void signOut()}>
            {t('Sign out of Hermes Cloud')}
          </button>
        </>
      )}
      <button className="link-button" type="button" onClick={onBack}>
        {t('Back')}
      </button>
    </div>
  )
}
