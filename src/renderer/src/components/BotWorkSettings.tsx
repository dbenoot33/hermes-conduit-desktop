import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway, shownHostHttp } from '../gateway'
import { SummaryHost } from '../state/useStepSummaries'
import { REASONING_LEVELS, type ModelProviderRow } from '../state/models'
import { ModelChooser } from './ModelChooser'
import { DecisionModelSettings } from './DecisionModelSettings'
import { retireTip } from '../state/tips'
import { WORK, noteWorkLimits, workPath } from '../state/work'
import { dashboardHost } from '../state/dashboardProfile'
import {
  WATCH_BUDGET_LIMITS,
  WATCH_BUDGET_PRESETS,
  approvalsCaption,
  coordinationCaption,
  helperUse,
  modelBody,
  workModelValue,
  withWorkModel,
  withWorkReasoning,
  parseWorkSettings,
  policyCaption,
  policyChoices,
  quickStepsChoices,
  readableOnTheWay,
  watchBudgetBody,
  watchBudgetChoice,
  watchBudgetFromInput,
  type Policy,
  type WatchBudget,
  type WatchBudgetChoice,
  type WorkSettings
} from '../state/workSettings'
import { Select } from './Select'

interface Props {
  bot: string
  botName: string
  /** The models to pick from, as the Model panel lists them. */
  providers: ModelProviderRow[] | null
  /** The shown dashboard's address: pins work-settings reads and writes across a switch (issue 1312). */
  host?: string
  /** The work panel's tip led here: Coordination is in view with its model list open. */
  opensHelper?: boolean
}

/**
 * Edit Bot > Work, after the phone's: each change saves at once, shows
 * what Hermes kept, and says so when it didn't save.
 */
export function BotWorkSettings(props: Props) {
  const contextHost = useContext(SummaryHost)
  const host = props.host ?? (contextHost || undefined)
  // A late load or save for the previous profile cannot populate this form.
  return <WorkSettingsForm key={JSON.stringify([host, props.bot])} {...props} host={host} />
}

function WorkSettingsForm({ bot, botName, providers, host: pageHost, opensHelper }: Props) {
  const [helperFirst, setHelperFirst] = useState(!!opensHelper)
  const coordinationRef = useRef<HTMLElement>(null)
  const http = useMemo(() => (pageHost ? shownHostHttp(pageHost) : gateway.http), [pageHost])
  const [settings, setSettings] = useState<WorkSettings | null>(null)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [customBudgetOpen, setCustomBudgetOpen] = useState(false)
  // The preset on its way to the host. The numbers below stay the host's until it answers.
  const [pendingBudget, setPendingBudget] = useState<WatchBudgetChoice | null>(null)
  // null while the fields follow the host's pair, so a stored pair shows its own
  // numbers on the first paint instead of flashing the bounds warning (#2266).
  const [readsInput, setReadsInput] = useState<string | null>(null)
  const [wakeupsInput, setWakeupsInput] = useState<string | null>(null)
  const path = workPath(`${WORK}/settings`, bot)

  const load = async () => {
    setLoadError(false)
    try {
      setSettings(parseWorkSettings(await http('GET', path)))
    } catch (e) {
      // An older plugin, or none: no Work section.
      if ((e as { code?: unknown }).code === 404) setMissing(true)
      else setLoadError(true)
    }
  }

  useEffect(() => {
    void load()
  }, [bot])

  // Its list is open: the tip is done, and Coordination turned off and on again later doesn't open it again.
  const helperOpened = () => {
    coordinationRef.current?.scrollIntoView({ block: 'start' })
    setHelperFirst(false)
    retireTip('helperModel')
  }

  // A draft follows the host's pair again when that pair changes (a preset saved). Another bot or host is
  // another form, by its key.
  useEffect(() => {
    setReadsInput(null)
    setWakeupsInput(null)
  }, [settings?.watchBudget?.reads, settings?.watchBudget?.wakeups])

  // Hidden with Work or Coordination off: numbers not applied go, also the ones typed over a saved Custom pair. Only
  // once that's saved: a save that fails brings them back.
  const budgetHidden = settings?.policy === 'off' || settings?.coordination === 'off'
  useEffect(() => {
    if (!budgetHidden || saving) return
    setCustomBudgetOpen(false)
    setReadsInput(null)
    setWakeupsInput(null)
  }, [budgetHidden, saving])

  const save = async (change: Record<string, unknown>, shown: Partial<WorkSettings>): Promise<boolean> => {
    if (!settings || saving) return false
    const before = settings
    // Keep the committed pair visible until confirmed. In particular, don't
    // overwrite a custom draft on a failed save: Apply must be retryable.
    if (!shown.watchBudget) setSettings({ ...settings, ...shown })
    setSaving(true)
    setSaveError(false)
    try {
      const saved = parseWorkSettings(await http('POST', path, change))
      const expected = shown.watchBudget
      if (expected && (saved.watchBudget?.reads !== expected.reads || saved.watchBudget.wakeups !== expected.wakeups)) {
        setSaveError(true)
        return false
      }
      setSettings(saved)
      return true
    } catch {
      setSettings(before)
      setSaveError(true)
      return false
    } finally {
      setSaving(false)
      // Whatever came of it: one with no answer may have been saved.
      if ('max_running' in change || 'policy' in change) noteWorkLimits(pageHost ?? dashboardHost(), bot)
    }
  }

  const saveBudget = (budget: WatchBudget) => save(watchBudgetBody(budget), { watchBudget: budget })

  if (missing) return null
  if (!settings)
    return (
      <section className="pset-section">
        <h2>{t('Work')}</h2>
        {loadError ? (
          <div className="pset-row">
            <span className="meta">{t('Couldn’t load the work settings.')}</span>
            <button className="secondary" onClick={() => void load()}>
              {t('Try Again')}
            </button>
          </div>
        ) : (
          <p className="meta">{t('Loading…')}</p>
        )}
      </section>
    )

  const on = settings.policy !== 'off'
  const use = helperUse(settings)
  const steps = quickStepsChoices(settings)
  const modelValue = workModelValue(settings.model)
  const watchBudget = settings.watchBudget
  const budgetChoice: WatchBudgetChoice = pendingBudget ? pendingBudget : customBudgetOpen ? 'custom' : watchBudget ? watchBudgetChoice(watchBudget) : 'standard'
  const readsShown = readsInput ?? (watchBudget ? String(watchBudget.reads) : '')
  const wakeupsShown = wakeupsInput ?? (watchBudget ? String(watchBudget.wakeups) : '')
  const budgetDraft = watchBudgetFromInput(readsShown, wakeupsShown)
  const canApplyBudget =
    !!budgetDraft && !!watchBudget && !saving && (budgetDraft.reads !== watchBudget.reads || budgetDraft.wakeups !== watchBudget.wakeups)

  const pickBudget = (picked: string) => {
    const choice = picked as WatchBudgetChoice
    if (choice === 'custom') {
      // A fresh draft starts at what the host holds, not at an earlier edit.
      setReadsInput(null)
      setWakeupsInput(null)
      setCustomBudgetOpen(true)
      return
    }
    setCustomBudgetOpen(false)
    if (!watchBudget) return
    const preset = WATCH_BUDGET_PRESETS[choice]
    if (preset.reads === watchBudget.reads && preset.wakeups === watchBudget.wakeups) return
    setPendingBudget(choice)
    void saveBudget(preset).finally(() => setPendingBudget(null))
  }

  const applyBudget = async () => {
    if (!budgetDraft || !canApplyBudget) return
    if (await saveBudget(budgetDraft)) setCustomBudgetOpen(false)
  }

  return (
    <>
      <section className="pset-section">
        <h2>{t('Work')}</h2>
        {saveError ? <p className="error-text">{t('Couldn’t save that change. Try again.')}</p> : null}
        {settings.unavailable ? (
          <>
            <p className="pset-warn">{t('Workstreams can’t run on this Hermes.')}</p>
            <p className="meta">{settings.unavailable}</p>
          </>
        ) : null}
        <label className="toggle">
          <input
            type="checkbox" role="switch"
            checked={on}
            disabled={saving}
            onChange={e => void save({ policy: e.target.checked ? 'lookups' : 'off' }, { policy: e.target.checked ? 'lookups' : 'off' })}
          />
          {t('Coordinate Work')}
        </label>
        <p className="meta">
          {on
            ? t('{agent} starts a chat of its own for longer tasks, works on them in the background, and tells you in its Agent Chat when they’re done.', {
                agent: botName
              })
            : t('{agent} does everything in its Agent Chat itself. Work that’s already running carries on.', { agent: botName })}
        </p>
        {on ? (
          <>
            <div className="pset-row">
              <span>{t('What It Does Itself')}</span>
              <Select
                aria-label={t('What It Does Itself')}
                className="language-select"
                value={settings.policy}
                disabled={saving}
                onChange={picked => void save({ policy: picked }, { policy: picked as Policy })}
              >
                {policyChoices(settings).map(choice => (
                  <option key={choice.id} value={choice.id}>
                    {choice.title}
                  </option>
                ))}
              </Select>
            </div>
            <p className="meta">{policyCaption(settings.policy, botName)}</p>
            {settings.policy === 'lookups' && settings.quickSteps !== undefined && steps.length > 1 ? (
              <>
                <div className="pset-row">
                  <span>{t('Steps in One Turn')}</span>
                  <Select
                    aria-label={t('Steps in One Turn')}
                    className="language-select"
                    value={settings.quickSteps}
                    disabled={saving}
                    onChange={picked => void save({ quick_steps: Number(picked) }, { quickSteps: Number(picked) })}
                  >
                    {steps.map(n => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </div>
                <p className="meta">
                  {t('{agent} does up to {steps} steps of a task in its Agent Chat. A task that needs more carries on in the background.', {
                    agent: botName,
                    steps: String(settings.quickSteps)
                  })}
                </p>
              </>
            ) : null}
            <div className="pset-row">
              <span>{t('Running at Once')}</span>
              <Select
                aria-label={t('Running at Once')}
                className="language-select"
                value={settings.maxRunning}
                disabled={saving}
                onChange={picked => void save({ max_running: Number(picked) }, { maxRunning: Number(picked) })}
              >
                {Array.from({ length: Math.max(settings.maxRunningLimit, settings.maxRunning) }, (_, i) => i + 1).map(n => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </div>
            <p className="meta">
              {t('When this many are running, {agent} waits for one to finish or sends new work to one that’s already on it.', { agent: botName })}{' '}
              {t('One waiting on its own background job counts too, since it carries on by itself.')}
            </p>
          </>
        ) : null}
      </section>

      {on && settings.managedWork !== undefined ? (
        <section className="pset-section">
          <h2>{t('New Way of Working (Beta)')}</h2>
          <label className="toggle">
            <input
              type="checkbox" role="switch"
              checked={settings.managedWork}
              disabled={saving}
              onChange={e => void save({ managed_work: e.target.checked ? 'on' : 'off' }, { managedWork: e.target.checked })}
            />
            {t('Use It for This Agent')}
          </label>
          <p className="meta">
            {t(
              'You talk to each workstream directly, and workstreams tell each other what matters, so {bot} has less to pass on. CollaborativeIA turns this on unless you turn it off here. Work that’s already running carries on either way.',
              { bot: botName }
            )}
          </p>
        </section>
      ) : null}

      {on && settings.coordination ? (
        <section ref={coordinationRef} className="pset-section">
          <h2>{t('Coordination')}</h2>
          <div className="pset-row">
            <span>{t('Between Workstreams')}</span>
            <Select segments
              aria-label={t('Between Workstreams')}
              value={settings.coordination}
              disabled={saving}
              onChange={picked => void save({ coordination: picked }, { coordination: picked as WorkSettings['coordination'] })}
            >
              <option value="ask">{t('Ask Me First')}</option>
              <option value="auto">{t('Automatic')}</option>
              <option value="off">{t('Off')}</option>
            </Select>
          </div>
          <p className="meta">{coordinationCaption(settings.coordination, botName)}</p>
          {settings.decision && (settings.coordination === 'auto' || use === 'reads') ? (
            <DecisionModelSettings
              key={settings.coordination}
              bot={bot}
              botName={botName}
              use={use ?? (settings.managedWork === false ? 'reads' : 'decides')}
              modelOnly={settings.coordination !== 'auto'}
              onOpened={helperFirst ? helperOpened : undefined}
              onSaved={load}
              decision={settings.decision}
              providers={providers}
              http={http}
              disabled={saving}
              keyInTheOpen={readableOnTheWay(pageHost)}
              onSwitch={next => save({ impact_route: next ? 'on' : 'off' }, { decision: { ...settings.decision!, on: next } })}
            />
          ) : null}
          {settings.coordination !== 'off' && watchBudget ? (
            <>
              <div className="pset-row">
                <span>{t('Watch Budget')}</span>
                <Select
                  className="language-select"
                  aria-label={t('Watch Budget')}
                  value={budgetChoice}
                  disabled={saving}
                  onChange={pickBudget}
                >
                  <option value="economy">{t('Economy')}</option>
                  <option value="standard">{t('Standard')}</option>
                  <option value="high">{t('High')}</option>
                  <option value="custom">{t('Custom')}</option>
                </Select>
              </div>
              <p className="meta">
                {pendingBudget
                  ? t('Saving…')
                  : t('{reads} helper model reads and {wakeups} Agent Chat wakeups per rolling hour.', {
                      reads: String(watchBudget.reads),
                      wakeups: String(watchBudget.wakeups)
                    })}
              </p>
              {budgetChoice === 'custom' ? (
                <>
                  <div className="pset-row watch-budget-row">
                    <label className="watch-budget-field">
                      <span>{t('Helper Model Reads')}</span>
                      <input
                        className="pset-number"
                        type="number"
                        min={WATCH_BUDGET_LIMITS.reads.min}
                        max={WATCH_BUDGET_LIMITS.reads.max}
                        step={1}
                        aria-label={t('Helper Model Reads')}
                        value={readsShown}
                        disabled={saving}
                        onChange={e => setReadsInput(e.target.value)}
                      />
                    </label>
                    <label className="watch-budget-field">
                      <span>{t('Agent Chat Wakeups')}</span>
                      <input
                        className="pset-number"
                        type="number"
                        min={WATCH_BUDGET_LIMITS.wakeups.min}
                        max={WATCH_BUDGET_LIMITS.wakeups.max}
                        step={1}
                        aria-label={t('Agent Chat Wakeups')}
                        value={wakeupsShown}
                        disabled={saving}
                        onChange={e => setWakeupsInput(e.target.value)}
                      />
                    </label>
                    <button type="button" className="secondary" disabled={!canApplyBudget} onClick={() => void applyBudget()}>
                      {t('Apply')}
                    </button>
                  </div>
                  {!budgetDraft ? (
                    <p className="meta" role="alert">
                      {t('Reads must be 1 to 240, and wakeups 1 to 120.')}
                    </p>
                  ) : null}
                </>
              ) : null}
              <p className="meta">{t('Each rolling hour: Economy allows 10 reads and 4 wakeups, Standard allows 30 reads and 12 wakeups, and High allows 120 reads and 48 wakeups.')}</p>
              <p className="meta">
                {t(
                  'A read is the helper model reading what workstreams report; a wakeup is a turn started in the agent’s Agent Chat. Higher limits may spend more tokens; lower limits may miss checks or delay alerts. These limits don’t cap total tokens or ordinary work completion updates, and they don’t change how many workstreams run at once or what they’re allowed to do.'
                )}
              </p>
            </>
          ) : null}
          <p className="meta">{t('This doesn’t change what workstreams may do: their approvals stay as set under Safety.')}</p>
        </section>
      ) : null}

      {on ? (
        <section className="pset-section">
          <h2>{t('Workstream Model')}</h2>
          <div className="pset-row">
            <span>{t('Model')}</span>
            <ModelChooser
              value={modelValue}
              providers={providers}
              defaultLabel={t('Same as Agent Chat')}
              label={t('Workstream Model')}
              disabled={saving}
              // Hermes' per-session reasoning, as on the phone: on Same as Bot Chat, the Bot Chat's model at this level.
              reasoning={{
                value: settings.model?.reasoningEffort ?? '',
                levels: REASONING_LEVELS,
                inheritLabel: t('Default'),
                disabled: saving,
                onChange: level => {
                  const pick = withWorkReasoning(settings.model, level)
                  void save({ workstream_model: modelBody(pick) }, { model: pick })
                }
              }}
              onChange={next => {
                const [provider = '', model = ''] = next.split('\n')
                const pick = withWorkModel(settings.model, provider, model)
                void save({ workstream_model: modelBody(pick) }, { model: pick })
              }}
            />
          </div>
          <p className="meta">{t('New workstreams start on this model, and so does new work sent to an older one, unless you changed that one’s model in its chat. A turn that’s already running keeps its own.')}</p>
        </section>
      ) : null}

      {on ? (
        <section className="pset-section">
          <h2>{t('Safety')}</h2>
          <div className="pset-row">
            <span>{t('After a Restart')}</span>
            <Select segments
              aria-label={t('After a Restart')}
              value={settings.afterRestart}
              disabled={saving}
              onChange={picked => void save({ after_restart: picked }, { afterRestart: picked as WorkSettings['afterRestart'] })}
            >
              <option value="continue">{t('Continue Safe Work')}</option>
              <option value="ask">{t('Ask Me First')}</option>
            </Select>
          </div>
          <p className="meta">{t('Work cut off during a step that can change things always waits for you. This is for the rest.')}</p>
          <div className="pset-row">
            <span>{t('Approvals in Workstreams')}</span>
            <Select segments
              aria-label={t('Approvals in Workstreams')}
              value={settings.approvals}
              disabled={saving}
              onChange={picked => void save({ workstream_approvals: picked }, { approvals: picked as WorkSettings['approvals'] })}
            >
              <option value="chats">{t('Same as Chats')}</option>
              <option value="ask">{t('Ask Me First')}</option>
              <option value="off">{t('Don’t Ask')}</option>
            </Select>
          </div>
          <p className="meta">{approvalsCaption(settings, botName)}</p>
        </section>
      ) : null}
    </>
  )
}
