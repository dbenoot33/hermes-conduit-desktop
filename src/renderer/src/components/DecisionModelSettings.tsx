import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { ask } from '../state/dialogs'
import type { ModelProviderRow } from '../state/models'
import { WORK, workPath } from '../state/work'
import { DECISION_TASK, decisionEntryProblem, decisionFormatCaption, decisionTestResult, type DecisionModel } from '../state/workSettings'
import { ModelChooser } from './ModelChooser'

interface Props {
  bot: string
  decision: DecisionModel
  providers: ModelProviderRow[] | null
  /** The page's calls, pinned to its dashboard. */
  http: (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>
  disabled: boolean
  /** Whether the key would reach this Hermes unencrypted. */
  keyInTheOpen: boolean
  /** Saves the switch through the page, which shows what the host kept. */
  onSwitch: (on: boolean) => Promise<boolean>
}

/**
 * Edit Bot > Work > Coordination: the model that decides which workstreams should hear about a finding. Any model in
 * the picker, or a name, endpoint and key entered by hand. The host keeps the key and never sends it back.
 */
export function DecisionModelSettings({ bot, decision, providers, http, disabled, keyInTheOpen, onSwitch }: Props) {
  const [byHand, setByHand] = useState(false)
  const [model, setModel] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'' | 'saving' | 'testing'>('')
  const [error, setError] = useState('')
  const [tested, setTested] = useState<{ works: boolean; text: string } | null>(null)
  const leaving = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    leaving.current = controller
    return () => controller.abort()
  }, [])

  const entered = !!decision.endpoint
  const locked = disabled || busy !== ''
  const problem = decisionEntryProblem({ model, endpoint })

  const openByHand = () => {
    setModel(entered ? decision.model : '')
    setEndpoint(decision.endpoint)
    setKey('')
    setError('')
    setByHand(true)
  }

  const assign = async (body: Record<string, unknown>): Promise<void> => {
    if (locked) return
    setBusy('saving')
    setError('')
    setTested(null)
    try {
      const path = bot && bot !== 'default' ? `/api/model/set?profile=${encodeURIComponent(bot)}` : '/api/model/set'
      const full = { scope: 'auxiliary', task: DECISION_TASK, ...body }
      let answer = (await http('POST', path, full)) as { confirm_required?: unknown; confirm_message?: unknown } | null
      if (answer?.confirm_required === true) {
        const note = typeof answer.confirm_message === 'string' && answer.confirm_message ? answer.confirm_message : t('Use This Model?')
        if (!(await ask(note, { signal: leaving.current?.signal }))) return
        answer = (await http('POST', path, { ...full, confirm_expensive_model: true })) as typeof answer
        // Asked again: it wasn't saved, so say so and keep what was typed.
        if (answer?.confirm_required === true) throw new Error(note)
      }
      setKey('')
      setByHand(false)
      // Also re-reads the settings, so the row shows what the host kept.
      await onSwitch(true)
    } catch (e) {
      setError(t('Couldn’t save that change: {error}', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setBusy('')
    }
  }

  const test = async () => {
    if (locked) return
    setBusy('testing')
    setTested(null)
    try {
      setTested(decisionTestResult(await http('POST', workPath(`${WORK}/test-model`, bot), {})))
    } catch {
      setTested({ works: false, text: t('Couldn’t run the test. Try again.') })
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <label className="toggle">
        <input type="checkbox" role="switch" checked={decision.on} disabled={locked} onChange={e => void onSwitch(e.target.checked)} />
        {t('Let a Model Pass On Findings')}
      </label>
      <p className="meta">
        {t('When a workstream finds or changes something, this model decides which others should hear about it. It’s sent the finding and what the others are working on. Off: they only message each other themselves.')}
      </p>
      {decision.on ? (
        <>
          <div className="pset-row">
            <span>{t('Decision Model')}</span>
            <ModelChooser
              value={decision.model ? `${entered ? t('Entered by Hand') : decision.provider}\n${decision.model}` : ''}
              providers={providers}
              defaultLabel={decision.automatic || decision.model ? t('Automatic') : null}
              emptyLabel={t('Choose a Model')}
              label={t('Decision Model')}
              disabled={locked}
              onChange={next => {
                const [provider = '', picked = ''] = next.split('\n')
                void assign(picked ? { provider, model: picked } : { provider: 'auto', model: '' })
              }}
            />
          </div>
          {entered ? <p className="meta decision-model-endpoint">{decision.endpoint}</p> : null}
          {decision.format ? <p className="meta">{decisionFormatCaption(decision.format)}</p> : null}
          {decision.automatic ? <p className="meta">{t('Hermes chooses the helper model. Pick one to use a decision model instead.')}</p> : null}
          {byHand ? (
            <div className="decision-model-form">
              <label className="provider-field">
                <span className="meta">{t('Model Name')}</span>
                <input value={model} disabled={locked} placeholder="gpt-6-luna" spellCheck={false} onChange={e => setModel(e.target.value)} />
              </label>
              <label className="provider-field">
                <span className="meta">{t('Endpoint')}</span>
                <input value={endpoint} disabled={locked} placeholder="https://api.openai.com/v1/decisions" spellCheck={false} onChange={e => setEndpoint(e.target.value)} />
                {endpoint.trim() && problem ? <span className="meta voice-call-problem">{problem}</span> : null}
              </label>
              <label className="provider-field">
                <span className="meta">{t('API key')}</span>
                <input
                  type="password"
                  value={key}
                  disabled={locked}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={decision.hasKey ? t('Saved. Type to replace it.') : t('Leave empty if it needs none')}
                  onChange={e => setKey(e.target.value)}
                />
                <span className="meta">{t('The key stays on your Hermes computer and isn’t shown again.')}</span>
                {keyInTheOpen ? <span className="meta">{t('This Hermes is reached without encryption, so the key is sent that way too. Save it only on a network you trust.')}</span> : null}
              </label>
              <div className="local-live-buttons">
                <button
                  type="button"
                  className="primary"
                  disabled={locked || !!problem}
                  onClick={() => void assign({ provider: 'custom', model: model.trim(), base_url: endpoint.trim(), ...(key.trim() ? { api_key: key.trim() } : {}) })}
                >
                  {busy === 'saving' ? t('Saving…') : t('Save')}
                </button>
                <button type="button" className="secondary" disabled={busy === 'saving'} onClick={() => setByHand(false)}>
                  {t('Cancel')}
                </button>
              </div>
            </div>
          ) : (
            <div className="local-live-buttons">
              <button type="button" className="secondary" disabled={locked} onClick={openByHand}>
                {entered ? t('Edit Endpoint') : t('Enter One by Hand')}
              </button>
              <button type="button" className="secondary" disabled={locked || !(decision.model || decision.automatic)} onClick={() => void test()}>
                {busy === 'testing' ? t('Testing…') : t('Test')}
              </button>
            </div>
          )}
          {error ? <p className="error-text">{error}</p> : null}
          {tested ? (
            <p className={tested.works ? 'meta' : 'error-text'} role="status">
              {tested.text}
            </p>
          ) : null}
        </>
      ) : null}
    </>
  )
}
