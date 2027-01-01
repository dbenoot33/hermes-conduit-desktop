/**
 * The guest reminders list: per owner, the reminders the owner's plugin keeps
 * for this guest, soonest first, paused last, with Pause/Resume and Delete on
 * their own rows; a Shared guest also sees the owner's own jobs read only.
 * Conduit on iPhone's twin is GuestRemindersView.swift.
 */
import { t } from '@shared/i18n'
import type { GuestOwner } from '@shared/guestTypes'
import type { GuestReminderJob, GuestReminderRow } from '@shared/guestReminders'
import { instantTimeText, reminderHowText, reminderRowRepeatText, reminderTimeText } from '@shared/guestReminders'
import { ownerLabel } from '../../state/guestCopy'
import { guestReminders, useDayAndZone, useGuestReminders, type GuestRemindersView } from '../../state/guestReminders'
import { ask } from '../../state/dialogs'
import { GuestBotFace } from './GuestBotFaces'

const botNameOf = (owner: GuestOwner) => owner.bots[0]?.name ?? t('your agent')

export function GuestReminders({ owner }: { owner: GuestOwner }) {
  const state = useGuestReminders(owner)
  useDayAndZone()
  if (!owner.joined || !(owner.features ?? []).includes('reminders')) return null
  const botName = botNameOf(owner)
  const coming = state.rows.filter((row) => !row.paused)
  const paused = state.rows.filter((row) => row.paused)
  const shown = new Set(state.rows.map((row) => row.id))
  const looseError = state.actionError && !shown.has(state.actionError.id) ? state.actionError : null
  const empty = state.loaded && !state.rows.length

  return (
    <div className="guest-reminders">
      <header className="guest-reminders-head">
        <h1>{t('Reminders')}</h1>
      </header>
      <div className="guest-reminders-body">
        {state.error ? (
          <div className="guest-reminders-failed">
            <p className="hint error-text" role="alert">{state.error}</p>
            <button className="secondary" type="button" disabled={state.loading} onClick={() => void guestReminders.load(owner)}>{t('Try again')}</button>
          </div>
        ) : null}
        {looseError ? <p className="hint error-text" role="alert">{looseError.message}</p> : null}
        {!state.loaded && !state.error ? <p className="hint" role="status">{t('Loading…')}</p> : null}
        {empty ? (
          <div className="guest-reminders-empty">
            <p>{t('No reminders yet')}</p>
            <p className="hint">{t('Ask {bot} to remind you of something, like "Remind me to call Mum at five."', { bot: botName })}</p>
          </div>
        ) : null}
        {coming.length ? (
          <section className="guest-reminders-section" aria-label={t('Coming up')}>
            <h2>{t('Coming up')}</h2>
            <ul className="guest-reminders-list">
              {coming.map((row) => <ReminderRow key={row.id} owner={owner} row={row} state={state} />)}
            </ul>
          </section>
        ) : null}
        {paused.length ? (
          <section className="guest-reminders-section" aria-label={t('Paused')}>
            <h2>{t('Paused')}</h2>
            <ul className="guest-reminders-list">
              {paused.map((row) => <ReminderRow key={row.id} owner={owner} row={row} state={state} />)}
            </ul>
          </section>
        ) : null}
        {state.others.length ? (
          <section className="guest-reminders-section" aria-label={t('Set by {owner}', { owner: ownerLabel(owner.ownerName) })}>
            <h2>{t('Set by {owner}', { owner: ownerLabel(owner.ownerName) })}</h2>
            <ul className="guest-reminders-list">
              {state.others.map((job, index) => <OtherRow key={`${job.bot}:${job.name}:${index}`} job={job} bot={owner.bots.find((b) => b.id === job.bot)?.name ?? job.bot} />)}
            </ul>
          </section>
        ) : null}
        {state.rows.length ? <p className="hint guest-reminders-footer">{t('To add or change one, ask {bot}.', { bot: botName })}</p> : null}
      </div>
    </div>
  )
}

function ReminderRow({ owner, row, state }: { owner: GuestOwner; row: GuestReminderRow; state: GuestRemindersView }) {
  const busy = !!state.busy[row.id]
  const error = state.actionError?.id === row.id ? state.actionError : null
  const index = Math.max(0, owner.bots.findIndex((bot) => bot.id === row.bot))
  const bot = owner.bots.find((b) => b.id === row.bot) ?? { id: row.bot, name: row.bot }
  const repeat = reminderRowRepeatText(row)
  const when = reminderTimeText(row)
  async function remove() {
    if (!(await ask(t('Delete reminder?'), { confirm: t('Delete'), destructive: true }))) return
    await guestReminders.act(owner, 'delete', row.id)
  }
  return (
    <li className={`guest-reminder${busy ? ' busy' : ''}`} aria-busy={busy || undefined}>
      <div className="guest-reminder-main">
        <GuestBotFace bot={bot} index={index} size={28} owner={owner.inbox} />
        <div className="guest-reminder-text">
          <div className="guest-reminder-words">{row.text}</div>
          <div className="guest-reminder-meta">
            <span className="guest-reminder-bot">{bot.name}</span>
            {when ? <span>{when}</span> : null}
            {repeat ? <span>{repeat}</span> : null}
            <span>{reminderHowText(row.how)}</span>
          </div>
        </div>
      </div>
      <div className="guest-reminder-actions">
        <button className="secondary" type="button" disabled={busy}
          onClick={() => void guestReminders.act(owner, row.paused ? 'resume' : 'pause', row.id)}>
          {row.paused ? t('Resume') : t('Pause')}
        </button>
        <button className="secondary danger" type="button" disabled={busy} onClick={() => void remove()}>
          {t('Delete')}
        </button>
      </div>
      {error ? <p className="error-text guest-reminder-error" role="alert">{error.message}</p> : null}
    </li>
  )
}

function OtherRow({ job, bot }: { job: GuestReminderJob; bot: string }) {
  return (
    <li className="guest-reminder guest-reminder-other">
      <div className="guest-reminder-main">
        <div className="guest-reminder-text">
          <div className="guest-reminder-words">{job.name}</div>
          <div className="guest-reminder-meta">
            <span className="guest-reminder-bot">{bot}</span>
            <span>{job.at !== null && !job.paused ? instantTimeText(job.at) : t('Paused')}</span>
          </div>
        </div>
      </div>
    </li>
  )
}
