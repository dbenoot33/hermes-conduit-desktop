/**
 * Settings > Multiplayer > Guests and Share with a guest, after the phone's
 * OwnerGuestsSection and ShareWithGuestSheet: the people this Hermes shares
 * bots with, each one's bots, chats, daily limit, "Can run commands and
 * schedule jobs" (off by default), Always allowed, devices and Revoke; and the
 * invite they paste or open. Every change is a PATCH that puts the old value
 * back, with the refusal's words, when it fails.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { locale, t } from '@shared/i18n'
import { useGuestReadiness, type OwnerClient } from '../state/guestReadiness'
import { RoomSetupSection } from './RoomSetupSection'
import {
  commandsCaption, DAILY_LIMITS, dailyLimitName, guestBotStatus, GuestsError, guestsCode, guestsMessage, lastSeen, MAX_GUEST_NAME, modeName, modeText, refreshGuestChats,
  liveProblem, permissionsNote, shareRiskNote, usageLine, type GuestBotStatus, type GuestInviteMade, type GuestLiveSetting, type GuestMode, type OwnerGuest,
} from '../state/guests'
import { ask } from '../state/dialogs'
import { keepLinkName, MAX_NAME_LENGTH, readLinkName } from '../state/roomLinks'
import { OwnerGuestSheet as Sheet } from './OwnerGuestSheet'
import { Select } from './Select'
import { SwitchRow } from './ModelSheet'

export interface OwnBot { id: string; name: string }

const seen = (seconds: number) => new Date(seconds * 1000).toLocaleString(locale(), { weekday: 'short', hour: 'numeric', minute: '2-digit' })

/** The same bots, in whatever order the host names them; "none known" isn't "none". */
const sameIds = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) =>
  !a || !b ? !a && !b : JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

/** A record without the ids a newer list no longer names; the same object when nothing went. */
const withoutGone = <T,>(all: Record<string, T>, keep: ReadonlySet<string>) => {
  const gone = Object.keys(all).filter((id) => !keep.has(id))
  if (!gone.length) return all
  const next = { ...all }
  for (const id of gone) delete next[id]
  return next
}

/** A queued change invalidated by an earlier conflict: never send it on a rebased draft. */
class DraftConflict extends GuestsError {
  constructor() { super('grant_changed') }
}

/** The guests and what each change does to the list: kept here so the section and a guest's sheet show the same. */
export function useOwnerGuests(client: OwnerClient) {
  const [guests, setGuests] = useState<OwnerGuest[]>([])
  const shownGuests = useRef<OwnerGuest[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [stillStopping, setStillStopping] = useState<Record<string, string>>({})
  const [working, setWorking] = useState<Set<string>>(new Set())
  // What a "still stopping" notice's Try again repeats: the revoke, or the device removal, it came from.
  const again = useRef(new Map<string, () => Promise<boolean>>())
  // One guest's changes go to the plugin one at a time; the row it last confirmed is what a failure goes back to.
  const sending = useRef(new Map<string, Promise<void>>())
  /** A guest's changes that haven't been answered, oldest first. */
  const open = useRef(new Map<string, ((g: OwnerGuest) => OwnerGuest)[]>())
  const generation = useRef(new Map<string, number>())
  const epochs = useRef(new Map<string, number>())
  const confirmed = useRef(new Map<string, OwnerGuest>())
  // Reads apply in success order, errors only from the newest request; revoke invalidates reads started before it.
  const loads = useRef(0)
  const applied = useRef(0)
  /** Guests whose change was refused, each with the first read that can show what's set now: one
   * started before the refusal may still answer with the old grant. */
  const waiting = useRef(new Map<string, number>())

  const updateGuests = useCallback((update: (all: OwnerGuest[]) => OwnerGuest[]) => {
    shownGuests.current = update(shownGuests.current)
    setGuests(shownGuests.current)
  }, [])

  const load = useCallback(async () => {
    const mine = ++loads.current
    try {
      const list = await client.list()
      if (mine <= applied.current) return
      applied.current = mine
      for (const [id, first] of waiting.current) if (mine >= first) waiting.current.delete(id)
      const decoded = list.guests
      const active = decoded.filter((g) => !g.revoked)
      const incomplete = list.complete === false
      let next = active
      let nextConfirmed = new Map(active.map((g) => [g.id, g]))
      if (incomplete) {
        // A malformed row must not hide a guest whose revoke/remove controls the owner still needs.
        // Keep the previous display order for active and retained rows; only new rows go last.
        const activeById = new Map(active.map((g) => [g.id, g]))
        const decodedIds = new Set(decoded.map((g) => g.id))
        const placed = new Set<string>()
        const merged: OwnerGuest[] = []
        for (const previous of shownGuests.current) {
          const current = activeById.get(previous.id)
          if (current) {
            merged.push(current)
            placed.add(previous.id)
          } else if (!decodedIds.has(previous.id) && !previous.revoked) {
            merged.push(previous)
            placed.add(previous.id)
            nextConfirmed.set(previous.id, confirmed.current.get(previous.id) ?? previous)
          }
        }
        for (const g of active) {
          if (placed.has(g.id)) continue
          merged.push(g)
          placed.add(g.id)
        }
        next = merged
      }
      // Keep showing a change that hasn't been answered on top of the row just read, which is
      // what a failure goes back to.
      updateGuests(() => next.map((g) => (open.current.get(g.id) ?? []).reduce((row, apply) => apply(row), g)))
      confirmed.current = nextConfirmed
      // A guest a newer list no longer names (revoked elsewhere) keeps no per-guest hook state.
      // Its last conflict error stays: it is the only word on why the guest went.
      const present = new Set(next.map((g) => g.id))
      for (const map of [sending, generation, epochs, again, waiting]) {
        for (const id of [...map.current.keys()]) if (!present.has(id)) map.current.delete(id)
      }
      setStillStopping((all) => withoutGone(all, present))
      if (mine === loads.current) {
        setLoadError(incomplete ? guestsMessage(new GuestsError('incomplete_roster')) : null)
      }
    } catch (error) {
      if (mine !== loads.current) return
      setLoadError(guestsMessage(error))
    }
  }, [client, updateGuests])

  /** A guest's change landed: a read started before it must not put the old grant, name, limit or device back.
   * Another guest whose change was refused still waits for that read, so it's asked again. */
  const landed = (id: string) => {
    loads.current += 1
    applied.current = loads.current
    waiting.current.delete(id)
    if (waiting.current.size) void load()
  }

  const shown = (id: string) => shownGuests.current.some((g) => g.id === id)

  const setError = (id: string, words: string | null) => setErrors((all) => {
    const next = { ...all }
    if (words) next[id] = words
    else delete next[id]
    return next
  })

  /** Shows the change at once and sends it after the guest's earlier ones, so each answer holds every
   * change before it. The newest change's answer is shown; a failure goes back to the plugin's last
   * word, unless a newer change is still to answer. */
  async function change(id: string, apply: (g: OwnerGuest) => OwnerGuest, send: () => Promise<OwnerGuest>) {
    const before = guests.find((g) => g.id === id)
    if (!before) return
    if (!confirmed.current.has(id)) confirmed.current.set(id, before)
    updateGuests((all) => all.map((g) => (g.id === id ? apply(g) : g)))
    setError(id, null)
    const mine = (generation.current.get(id) ?? 0) + 1
    generation.current.set(id, mine)
    const epoch = epochs.current.get(id) ?? 0
    const previous = sending.current.get(id) ?? Promise.resolve()
    const run = previous.then(async () => {
      if ((epochs.current.get(id) ?? 0) !== epoch) throw new DraftConflict()
      try {
        return await send()
      } catch (error) {
        const code = guestsCode(error)
        if (code === 'grant_changed' || code === 'stale_bot') epochs.current.set(id, epoch + 1)
        throw error
      }
    })
    sending.current.set(id, run.then(() => undefined, () => undefined))
    open.current.set(id, [...(open.current.get(id) ?? []), apply])
    const answered = () => {
      const left = (open.current.get(id) ?? []).filter((other) => other !== apply)
      if (left.length) open.current.set(id, left)
      else open.current.delete(id)
    }
    try {
      const after = await run
      answered()
      landed(id)
      if (!shown(id)) return
      confirmed.current.set(id, after)
      if (generation.current.get(id) === mine) updateGuests((all) => all.map((g) => (g.id === id ? after : g)))
    } catch (error) {
      answered()
      // Revoked while this waited: there's no row left to put back or to tell.
      if (!shown(id)) return
      const back = confirmed.current.get(id) ?? before
      if (generation.current.get(id) === mine) updateGuests((all) => all.map((g) => (g.id === id ? back : g)))
      const code = guestsCode(error)
      if (code === 'grant_changed') {
        if (!(error instanceof DraftConflict)) {
          waiting.current.set(id, loads.current + 1)
          void load()
        }
        setError(id, guestsMessage(error, before.name))
      } else if (code === 'stale_bot') {
        waiting.current.set(id, loads.current + 1)
        void load()
        setError(id, guestsMessage(error, before.name))
      } else setError(id, guestsMessage(error, before.name))
    }
  }

  async function ending(id: string, run: () => Promise<void>, done: () => void): Promise<boolean> {
    const name = guests.find((g) => g.id === id)?.name
    setWorking((all) => new Set(all).add(id))
    try {
      await run()
      landed(id)
      done()
      again.current.delete(id)
      setStillStopping(({ [id]: _over, ...all }) => all)
      setError(id, null)
      return true
    } catch (error) {
      if (guestsCode(error) === 'run_still_going') {
        again.current.set(id, () => ending(id, run, done))
        setStillStopping((all) => ({ ...all, [id]: guestsMessage(error, name) }))
        setError(id, null)
      } else setError(id, guestsMessage(error, name))
      return false
    } finally {
      setWorking((all) => {
        const next = new Set(all)
        next.delete(id)
        return next
      })
    }
  }

  return {
    client, guests, loadError, errors, stillStopping, working, load,
    setCommands: (id: string, on: boolean) => guests.find(g => g.id === id)?.commands === on
      ? Promise.resolve() : change(id, (g) => ({ ...g, commands: on }), () => client.update(id, { commands: on })),
    setName: (id: string, name: string) => {
      const trimmed = name.trim().slice(0, MAX_GUEST_NAME)
      if (!trimmed || guests.find((g) => g.id === id)?.name === trimmed) return Promise.resolve()
      return change(id, (g) => ({ ...g, name: trimmed }), () => client.update(id, { name: trimmed })).then(refreshGuestChats)
    },
    setMode: (id: string, mode: GuestMode) => guests.find(g => g.id === id)?.mode === mode
      ? Promise.resolve() : change(id, (g) => ({ ...g, mode }), () => client.update(id, { mode })),
    // Derive the PATCH from the last confirmed bots *inside* the queue. An
    // earlier failed addition must not ride along on a later removal or edit.
    setBot(id: string, bot: string, on: boolean, readiness: ReturnType<typeof useGuestReadiness>) {
      // The revision the owner saw when they acted. A newer confirmed grant refuses
      // this draft instead of rebasing it onto rights the owner hasn't reviewed.
      const expected = guests.find((g) => g.id === id)?.grantRevision ?? null
      const apply = (g: OwnerGuest) => {
        const bots = on ? [...new Set([...g.bots, bot])] : g.bots.filter(b => b !== bot)
        return { ...g, bots }
      }
      return change(id, apply, async () => {
        const latest = confirmed.current.get(id)
        if (!latest) throw new GuestsError('unknown_guest')
        const { bots } = apply(latest)
        if (!bots.length || latest.bots.includes(bot) === on) return latest
        if ((latest.grantRevision ?? null) !== expected) throw new GuestsError('grant_changed')
        if (on) {
          if (latest.staleBots?.includes(bot)) throw new GuestsError('stale_bot')
          const result = await readiness.check([bot])
          if (result.status === 'unknown') throw new Error(t('Could not check sharing'))
          if (result.status !== 'ready') throw new GuestsError('bot_not_ready', result.blockers.get(bot) ?? undefined)
          if ((confirmed.current.get(id)?.grantRevision ?? null) !== expected) throw new GuestsError('grant_changed')
        }
        try {
          const update: { bots: string[]; grantRevision?: string } = { bots }
          if (expected) update.grantRevision = expected
          return await client.update(id, update)
        } catch (error) {
          if (on && guestsCode(error) === 'bot_not_ready') void readiness.check([bot])
          throw error
        }
      })
    },
    setDailyLimit: (id: string, limit: number | null) => guests.find(g => g.id === id)?.capPerDay === limit
      ? Promise.resolve() : change(id, (g) => ({ ...g, capPerDay: limit }), () => client.update(id, { capPerDay: limit })),
    clearAllowed: (id: string, allowed: OwnerGuest['allowed'][number]) =>
      change(id, (g) => ({ ...g, allowed: g.allowed.filter((a) => a.bot !== allowed.bot || a.pattern !== allowed.pattern) }), () => client.clearAllowed(id, allowed)),
    revoke: (id: string, deletePrivateChats: boolean) =>
      ending(id, () => client.revoke(id, deletePrivateChats), () => {
        updateGuests((all) => all.filter((g) => g.id !== id))
        // Revoked for good, so nothing kept for them is needed again.
        for (const kept of [sending, generation, epochs, confirmed]) kept.current.delete(id)
        refreshGuestChats()
      }),
    /** Try again on a "still stopping" notice. */
    stopAgain: (id: string) => again.current.get(id)?.() ?? Promise.resolve(false),
    removeDevice: (id: string, device: string) =>
      ending(id, () => client.removeDevice(id, device), () => {
        updateGuests((all) => all.map((g) => (g.id === id ? { ...g, devices: g.devices.filter((d) => d.id !== device) } : g)))
        const last = confirmed.current.get(id)
        if (last) confirmed.current.set(id, { ...last, devices: last.devices.filter((d) => d.id !== device) })
      }),
  }
}

export type OwnerGuestsModel = ReturnType<typeof useOwnerGuests>

/** "Furina, Zhongli · Shared"; stale and roster-missing IDs stay visible, never mapped to a same-key replacement. */
export const guestSummary = (guest: OwnerGuest, bots: readonly OwnBot[]) => {
  const roster = bots.map((b) => b.id)
  const names = guest.bots.map((id) => {
    const status = guestBotStatus(guest, id, roster)
    if (status === 'stale') return `${id} (${t('No longer on this host')})`
    if (status === 'missing') return `${id} (${t('Not in this agent list')})`
    return bots.find((b) => b.id === id)?.name ?? id
  })
  return `${names.join(', ')} · ${modeName(guest.mode)}`
}

export function GuestsSection({ bots, owner, client, model }: { bots: OwnBot[]; owner: string | null; client: OwnerClient; model?: OwnerGuestsModel }) {
  const own = useOwnerGuests(client)
  const guests = model ?? own
  const [inviting, setInviting] = useState(false)
  const [opened, setOpened] = useState<string | null>(null)
  useEffect(() => { void guests.load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const openGuest = opened ? guests.guests.find((g) => g.id === opened) : undefined
  return (
    <section className="pset-section" data-setting="multiplayer.guests">
      <h2>{t('Guests')}</h2>
      <p className="meta">{t('People you share agents with. They chat from CollaborativeIA on their own phone or computer, with no Hermes of their own.')}</p>
      {guests.loadError ? <p className="error-text">{guests.loadError} <button type="button" className="link" onClick={() => void guests.load()}>{t('Try again')}</button></p> : null}
      {guests.guests.map((guest) => (
        <button key={guest.id} type="button" className="link-row guest-owner-row" onClick={() => setOpened(guest.id)}>
          <span className="link-row-text">
            <strong>{guest.name}</strong>
            <span className="meta">{guestSummary(guest, bots)}</span>
            <span className="meta">
              {lastSeen(guest) !== null ? `${t('Last seen')} ${seen(lastSeen(guest)!)} · ` : ''}{usageLine(guest)}
            </span>
          </span>
        </button>
      ))}
      <div className="link-actions">
        <button type="button" className="secondary" disabled={!bots.length} onClick={() => setInviting(true)}>{t('Share with a guest')}</button>
      </div>
      {inviting ? <ShareWithGuestSheet bots={bots} owner={owner} client={guests.client} onClose={() => { setInviting(false); void guests.load() }} /> : null}
      {openGuest ? <GuestSheet guest={openGuest} bots={bots} owner={owner} model={guests} onClose={() => setOpened(null)} /> : null}
    </section>
  )
}

/** Whether guests can make Live calls with a bot: its own API billing switch, turned on only after the cost is read. */
export function GuestLiveSwitch({ bot, client, disabled }: { bot: OwnBot; client: OwnerClient; disabled: boolean }) {
  const [setting, setSetting] = useState<GuestLiveSetting | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const { id } = bot
  useEffect(() => {
    let current = true
    setSetting(null)
    void client.live?.([id]).then((all) => { if (current) setSetting(all?.get(id) ?? null) }, () => undefined)
    return () => { current = false }
  }, [client, id])
  if (!setting) return null
  const change = async (on: boolean) => {
    if (on && !(await ask(`${t('Let guests make Live calls with {bot}?', { bot: bot.name })}\n\n${t("OpenAI bills this Hermes' API key about $0.05 a minute, and the agent's own work costs extra. CollaborativeIA sets no time limit; you can set a spending limit in your OpenAI account. This also allows your own calls on the API key.")}\n\n${t("Guests talk to OpenAI. Its terms ask for a parent's or guardian's OK for anyone under 18, and don't allow personal data of children under 13 without its zero data retention.")}`,
      { confirm: t('Turn on') }))) return
    setWorking(true)
    setError(null)
    try {
      setSetting(await client.setLive(id, on))
    } catch (e) {
      setError(guestsMessage(e))
      // A lost answer may still have changed it: the switch shows what the host has now.
      const now = await client.live([id]).catch(() => null)
      if (now?.get(id)) setSetting(now.get(id)!)
      else if (guestsCode(e) === null) setError(t("We don't know if this changed. Check your connection, then set it again."))
    } finally {
      setWorking(false)
    }
  }
  const problem = liveProblem(setting)
  return (
    <div className="guest-live-setting">
      <SwitchRow label={t('Live calls')} checked={setting.enabled} disabled={disabled || working || (!setting.enabled && !setting.available)}
        onChange={(on) => void change(on)} />
      <p className={problem ? 'warning-text' : 'meta'}>{problem ?? t('For every guest of this agent. Calls run on your OpenAI API key.')}</p>
      {error ? <p className="error-text">{error}</p> : null}
    </div>
  )
}

function ReadinessRow({ bot, client, readiness, disabled, state = 'present' }: {
  bot: OwnBot; client: OwnerClient; readiness: ReturnType<typeof useGuestReadiness>; disabled: boolean; state?: GuestBotStatus
}) {
  const [open, setOpen] = useState(false)
  if (state === 'stale') return (
    <div className="guest-readiness"><span role="status" className="warning-text">{t('No longer on this host')}</span></div>
  )
  const status = readiness.status(bot.id)
  // A device invite checks a live bot this list doesn't show: say what holds it back, or the invite stays off with no reason.
  if (!readiness.known(bot.id) || (state === 'missing' && status !== 'blocked' && status !== 'unknown')) return (
    <div className="guest-readiness"><span role="status" className="warning-text">{t('Not in this agent list')}</span></div>
  )
  const refresh = () => { void readiness.check([bot.id]) }
  const words = status === 'ready' ? t('Ready to share') : status === 'checking' ? t('Checking…')
    : status === 'blocked' ? t('Not ready to share') : t('Could not check sharing')
  const blocker = status === 'blocked' ? readiness.blocker(bot.id) : null
  return (
    <>
      <div className="guest-readiness">
        <span role="status" className={status === 'ready' || status === 'checking' ? 'meta' : 'warning-text'}>{words}</span>
        {status === 'blocked' || open ? (
          <button type="button" className="link" disabled={disabled} aria-expanded={open}
            onClick={() => { setOpen(!open); if (open) refresh() }}>{open ? t('Done') : t('Set up')}</button>
        ) : null}
        <button type="button" className="link" disabled={disabled || status === 'checking'} onClick={refresh}>{t('Check again')}</button>
      </div>
      {blocker ? <p className="meta guest-blocker selectable">{blocker}</p> : null}
      {open ? <RoomSetupSection host={client.host} profile={bot.id} profileName={bot.name} setup={client.setup} onSaved={refresh} /> : null}
    </>
  )
}

export function GuestSheet({ guest, bots, owner, model, onClose }: {
  guest: OwnerGuest
  bots: OwnBot[]
  owner: string | null
  model: OwnerGuestsModel
  onClose: () => void
}) {
  const [name, setName] = useState(guest.name)
  const [deleteChats, setDeleteChats] = useState(false)
  const [invitingDevice, setInvitingDevice] = useState(false)
  const id = guest.id
  // Closing the sheet invalidates the readiness read needed by a queued grant.
  const [savingBots, setSavingBots] = useState(false)
  const working = savingBots || model.working.has(id)
  const stopping = model.stillStopping[id]
  const rosterIds = bots.map((b) => b.id)
  // Keep a missing bot visible so it can still be removed.
  const available = [...bots, ...guest.bots.filter(b => !bots.some(bot => bot.id === b)).map(b => ({ id: b, name: b }))]
  const checkable = rosterIds.filter((b) => !guest.staleBots?.includes(b))
  const readiness = useGuestReadiness(model.client, invitingDevice ? [] : available.map(b => b.id), checkable)
  // A guest's sole bot stale or missing from the roster: a ready replacement can be switched on
  // first, which frees the last-bot rule. With none ready, point to setting one up, or to
  // revoking when the host has no other bot. A roster gap alone is never called stale.
  const soleId = guest.bots.length === 1 ? guest.bots[0]! : null
  const soleStatus = soleId ? guestBotStatus(guest, soleId, rosterIds) : null
  const soleProblem = soleStatus === 'stale' || soleStatus === 'missing'
  const replacements = bots.filter((b) => !guest.bots.includes(b.id))
  // A live roster bot with the stale grant's own key is not a replacement the switch
  // can use: the stale grant keeps that key, so only another bot (or revoke) repairs it.
  const sameKeyReplacement = soleStatus === 'stale' && soleId !== null && rosterIds.includes(soleId)
  const replacementsChecked = replacements.every((b) => {
    const status = readiness.status(b.id)
    return status === 'ready' || status === 'blocked'
  })
  const anyReplacementReady = replacements.some((b) => readiness.status(b.id) === 'ready')
  const soleNote = !soleProblem ? null : !replacements.length && !sameKeyReplacement
    ? (soleStatus === 'stale'
      ? t('This is {name}’s only agent, and it is no longer on this host. Add an agent to this host, or revoke this guest’s access.', { name: guest.name })
      : t('This is {name}’s only agent, and it isn’t in this agent list. Add an agent to this host, or revoke this guest’s access.', { name: guest.name }))
    : anyReplacementReady
      ? (soleStatus === 'stale'
        ? t('This is {name}’s only agent, and it is no longer on this host. Add a ready replacement agent and switch it on here, then remove this one, or revoke this guest’s access.', { name: guest.name })
        : t('This is {name}’s only agent, and it isn’t in this agent list. Add a ready replacement agent and switch it on here, then remove this one, or revoke this guest’s access.', { name: guest.name }))
      : (soleStatus === 'stale'
        ? t('This is {name}’s only agent, and it is no longer on this host. Set up another agent and switch it on here, then remove this one, or revoke this guest’s access.', { name: guest.name })
        : t('This is {name}’s only agent, and it isn’t in this agent list. Set up another agent and switch it on here, then remove this one, or revoke this guest’s access.', { name: guest.name }))
  const repairIds = guest.bots.filter((id) => guestBotStatus(guest, id, rosterIds) === 'stale')
  const needsRepair = repairIds.length > 0
  const chatBot = guest.bots.length === 1
    ? (() => {
        const id = guest.bots[0]!
        const status = guestBotStatus(guest, id, rosterIds)
        return status === 'present' ? (available.find((b) => b.id === id)?.name ?? id) : id
      })()
    : t('these agents')
  if (invitingDevice) return <ShareWithGuestSheet bots={bots} owner={owner} client={model.client} guest={guest} reload={model.load} onClose={() => { setInvitingDevice(false); void model.load() }} />

  async function revoke() {
    if (!(await ask(`${t('Stop sharing with {name}?', { name: guest.name })}\n${t("Their devices are signed out at once and any reply they're waiting on stops.")}`,
      { confirm: t('Revoke'), destructive: true }))) return
    if (await model.revoke(id, deleteChats)) onClose()
  }
  async function removeDevice(device: OwnerGuest['devices'][number]) {
    if (!(await ask(t('Remove {name}?', { name: device.name || t('A device') }), { confirm: t('Remove device'), destructive: true }))) return
    await model.removeDevice(id, device.id)
  }

  return (
    <Sheet title={guest.name} working={working} done onClose={onClose}>
      {model.errors[id] ? <p className="error-text">{model.errors[id]}</p> : null}
      {stopping ? (
        <p className="error-text">{stopping} <button type="button" className="link" onClick={() => void model.stopAgain(id)}>{t('Try again')}</button></p>
      ) : null}
      <h3>{t('Name')}</h3>
      <input className="input-ask-field" value={name} maxLength={MAX_GUEST_NAME} placeholder={t("Guest's name")} aria-label={t("Guest's name")}
        onChange={(e) => setName(e.target.value)} onBlur={() => void model.setName(id, name)}
        onKeyDown={(e) => { if (e.key === 'Enter') void model.setName(id, name) }} />
      <h3>{t('Agents')}</h3>
      {available.map((bot) => {
        const state = guestBotStatus(guest, bot.id, rosterIds)
        const granted = guest.bots.includes(bot.id)
        return (
          <div key={bot.id}>
            <SwitchRow label={state === 'present' ? bot.name : bot.id} checked={granted}
              disabled={working || (granted ? guest.bots.length === 1 : state !== 'present' || readiness.status(bot.id) !== 'ready')}
              onChange={(on) => {
                setSavingBots(true)
                void model.setBot(id, bot.id, on, readiness).finally(() => setSavingBots(false))
              }} />
            <ReadinessRow bot={bot} client={model.client} readiness={readiness} disabled={working} state={state} />
            {granted && state === 'present' ? <GuestLiveSwitch bot={bot} client={model.client} disabled={working} /> : null}
          </div>
        )
      })}
      {soleNote && replacementsChecked ? (
        <p className="meta guest-readiness-note">{soleNote}</p>
      ) : null}
      <h3>{t('Chats')}</h3>
      <div className="segmented" role="group" aria-label={t('Chats')}>
        {(['shared', 'private'] as const).map((mode) => (
          <button key={mode} type="button" aria-pressed={guest.mode === mode} onClick={() => void model.setMode(id, mode)}>{modeName(mode)}</button>
        ))}
      </div>
      <p className="meta">{t("Applies to {name}'s new chats.", { name: guest.name })}</p>
      <p className="meta">{modeText(guest.mode, guest.name, chatBot, guest.bots.length > 1)}</p>
      <h3>{t('Daily limit')}</h3>
      <div className="segmented wraps" role="group" aria-label={t('Daily limit')}>
        {DAILY_LIMITS.map((limit) => (
          <button key={String(limit)} type="button" aria-pressed={guest.capPerDay === limit} onClick={() => void model.setDailyLimit(id, limit)}>
            {dailyLimitName(limit)}
          </button>
        ))}
      </div>
      <div className="guest-owner-group">
        <SwitchRow label={t('Can run commands and schedule jobs')} checked={guest.commands} onChange={(on) => void model.setCommands(id, on)} />
        <p className="meta">{commandsCaption(guest.name)}</p>
        {guest.allowed.length ? (
          <>
            <h3>{t('Always allowed')}</h3>
            {guest.allowed.map((allowed) => (
              <div key={`${allowed.bot}\n${allowed.pattern}`} className="link-row">
                <div className="link-row-text">
                  <strong>{bots.find((b) => b.id === allowed.bot)?.name ?? allowed.bot}</strong>
                  <span className="meta"><code>{allowed.pattern}</code></span>
                </div>
                <button type="button" className="link" onClick={() => void model.clearAllowed(id, allowed)}>{t('Clear')}</button>
              </div>
            ))}
          </>
        ) : null}
      </div>
      <h3>{t('Devices')}</h3>
      {guest.devices.map((device) => (
        <div key={device.id} className="link-row">
          <div className="link-row-text">
            <strong>{device.name || t('A device')}</strong>
            {device.lastSeen !== null ? <span className="meta">{t('Last seen')} {seen(device.lastSeen)}</span> : null}
          </div>
          <button type="button" className="link danger" disabled={working} onClick={() => void removeDevice(device)}>{t('Remove device')}</button>
        </div>
      ))}
      <div className="link-actions">
        <button type="button" className="secondary" disabled={working || needsRepair} onClick={() => setInvitingDevice(true)}>{t('Invite another device')}</button>
      </div>
      {needsRepair ? (
        <p className="meta guest-device-note">{t('Remove or replace {bots} in the guest editor before inviting another device.', { bots: repairIds.join(', ') })}</p>
      ) : null}
      <div className="guest-owner-group destructive">
        <SwitchRow label={t("Also delete {name}'s private chats", { name: guest.name })} checked={deleteChats} onChange={setDeleteChats} />
        <div className="link-actions">
          <button type="button" className="secondary danger" disabled={working} onClick={() => void revoke()}>{working ? t('Working…') : t('Revoke')}</button>
        </div>
      </div>
    </Sheet>
  )
}

/** Share with a guest: their name, how they share, which bots; then the invite's code, its link and how long it works. */
export function ShareWithGuestSheet({ bots, owner, client, bot, guest, reload, onClose }: {
  bots: OwnBot[]
  owner: string | null
  client: OwnerClient
  /** The bot it was opened from (Bots Home's menu): shared first. */
  bot?: OwnBot
  /** Invite another device: the guest is kept, only a new device joins. */
  guest?: OwnerGuest
  reload?: () => Promise<void>
  onClose: () => void
}) {
  const [draftName, setName] = useState('')
  const name = guest?.name ?? draftName
  const [draftMode, setMode] = useState<GuestMode>('shared')
  const mode = guest?.mode ?? draftMode
  const [selected, setShared] = useState<OwnBot[]>(() => bot ? [bot] : bots.slice(0, 1))
  const rosterIds = bots.map((b) => b.id)
  const shared = guest ? guest.bots.map((id) => {
    const found = bots.find((b) => b.id === id)
    return { id, name: found && guestBotStatus(guest, id, rosterIds) === 'present' ? found.name : id }
  }) : selected
  const repairIds = guest ? guest.bots.filter((id) => guestBotStatus(guest, id, rosterIds) === 'stale') : []
  const needsRepair = repairIds.length > 0
  const [made, setMade] = useState<GuestInviteMade | null>(null)
  const profiles = shared.map(b => b.id)
  // A device invite checks every current grant, including hidden live bots the
  // owner's roster doesn't list; a new invite still only checks roster bots.
  const checkable = guest ? profiles.filter((id) => !guest.staleBots?.includes(id)) : rosterIds
  const readiness = useGuestReadiness(client, made ? [] : profiles, checkable)
  const [qr, setQr] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  // The submit-time recheck's "Could not check sharing" clears when a later check succeeds;
  // an invite or roster refusal stays until the next submit.
  const [error, setError] = useState<{ text: string; check?: boolean } | null>(null)
  const [copied, setCopied] = useState(false)
  // No Multiplayer name yet: ask, so the guest doesn't see the invite as from "Your host".
  // Read again when the sheet opens: a name typed in an earlier sheet this visit is kept, not the page's copy.
  const [keptOwner] = useState(() => owner?.trim() || readLinkName().trim() || null)
  const asksOwner = !keptOwner
  const [ownerName, setOwnerName] = useState('')
  const trimmed = name.trim()
  const guestName = trimmed || t('Your guest')
  const botName = shared.length === 1 ? shared[0]!.name : t('these agents')
  const addable = bots.filter((b) => !shared.some((s) => s.id === b.id))

  async function make() {
    if (!trimmed || !readiness.ready || working || needsRepair || (asksOwner && !ownerName.trim())) return
    setWorking(true)
    setError(null)
    try {
      if (guest) {
        const list = await client.list()
        // Another guest's unreadable row doesn't matter here. Unread or named twice says nothing
        // about this one; only a whole list proves they're gone.
        const rows = list.guests.filter(g => g.id === guest.id)
        if (rows.length > 1 || (!rows.length && list.complete === false)) throw new GuestsError('incomplete_roster')
        const current = rows.find(g => !g.revoked)
        if (!current || current.name !== name || current.mode !== mode || !sameIds(current.bots, profiles)
          || !sameIds(current.staleBots, guest.staleBots)
          || (current.grantRevision ?? null) !== (guest.grantRevision ?? null)) {
          await reload?.()
          setError({ text: t('The switches changed somewhere else. They show what’s set now; try again.') })
          return
        }
      }
      const result = await readiness.check(profiles)
      if (result.status === 'unknown') setError({ text: t('Could not check sharing'), check: true })
      if (result.status !== 'ready') return
      const typedOwner = ownerName.trim().slice(0, MAX_NAME_LENGTH)
      const invite = guest?.grantRevision
        ? await client.invite(trimmed.slice(0, MAX_GUEST_NAME), mode, profiles, asksOwner ? typedOwner : keptOwner, guest.id, guest.grantRevision)
        : await client.invite(trimmed.slice(0, MAX_GUEST_NAME), mode, profiles, asksOwner ? typedOwner : keptOwner, guest?.id)
      if (asksOwner) keepLinkName(typedOwner)
      setMade(invite)
    } catch (e) {
      const code = guestsCode(e)
      setError({ text: guestsMessage(e) })
      if (code === 'bot_not_ready') void readiness.check(profiles)
      if (code === 'grant_changed' || code === 'stale_bot') await reload?.()
    } finally {
      setWorking(false)
    }
  }

  useEffect(() => {
    if (readiness.ready) setError((shown) => (shown?.check ? null : shown))
  }, [readiness.ready, error])

  useEffect(() => {
    if (!made) return
    let live = true
    void QRCode.toDataURL(made.url, { errorCorrectionLevel: 'M', margin: 1, width: 560, color: { dark: '#000000', light: '#ffffff' } }).then((url) => live && setQr(url)).catch(() => undefined)
    return () => { live = false }
  }, [made])

  return (
    <Sheet title={t('Share with a guest')} working={working} done={!!made} onClose={onClose}>
      {made ? (
        <>
          <h3>{t('Invite code')}</h3>
          <p className="meta">{t('Have {name} open CollaborativeIA, choose Join as guest, and scan this code or paste the invite.', { name: made.name })}</p>
          {qr ? <img className="link-qr" src={qr} alt={t("The invite's QR code")} /> : <div className="link-qr" />}
          <div className="link-invite-text">
            <code className="selectable">{made.url}</code>
            <button type="button" className="secondary" onClick={() => { window.conduit.copyText(made.url); setCopied(true) }}>
              {copied ? t('Copied') : t('Copy invite')}
            </button>
          </div>
          <p className="meta">{t('Good for one join in the next 24 hours.')}</p>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void make() }}>
          <h3>{t('Guest')}</h3>
          {guest ? <p><strong>{guest.name}</strong></p> : (
            <input className="input-ask-field" disabled={working} value={name} maxLength={MAX_GUEST_NAME} placeholder={t("Guest's name")}
              aria-label={t("Guest's name")} onChange={(e) => setName(e.target.value)} />
          )}
          {asksOwner ? (
            <>
              <input className="input-ask-field" disabled={working} value={ownerName} maxLength={MAX_NAME_LENGTH} placeholder={t('Your name')}
                aria-label={t('Your name')} onChange={(e) => setOwnerName(e.target.value)} />
              <p className="meta">{t('Your guest sees the invite is from this name.')}</p>
            </>
          ) : null}
          <h3>{t('How they share {bot}', { bot: botName })}</h3>
          <div className="segmented" role="group" aria-label={t('How they share {bot}', { bot: botName })}>
            {(['shared', 'private'] as const).map((each) => (
              <button key={each} type="button" aria-pressed={mode === each} disabled={working || !!guest} onClick={() => setMode(each)}>{modeName(each)}</button>
            ))}
          </div>
          <p className="meta">{modeText(mode, guestName, botName, shared.length > 1)}</p>
          <p className="meta">{permissionsNote(guestName, botName, shared.length > 1)}</p>
          <p className="meta">{shareRiskNote(trimmed)}</p>
          <h3>{t('Agents')}</h3>
          {shared.map((each) => {
            const state = guest ? guestBotStatus(guest, each.id, rosterIds) : (readiness.known(each.id) ? 'present' : 'missing')
            return (
              <div key={each.id}>
                <div className="link-row">
                  <div className="link-row-text"><strong>{state === 'present' ? each.name : each.id}</strong></div>
                  {!guest && (shared.length > 1 || state === 'missing') ? (
                    <button type="button" className="link danger" disabled={working} onClick={() => setShared((all) => all.filter((b) => b.id !== each.id))}>{t('Remove')}</button>
                  ) : null}
                </div>
                <ReadinessRow bot={each} client={client} readiness={readiness} disabled={working} state={state} />
                {state === 'present' && readiness.status(each.id) === 'ready' ? <GuestLiveSwitch bot={each} client={client} disabled={working} /> : null}
              </div>
            )
          })}
          {needsRepair ? (
            <p className="meta guest-device-note">{t('Remove or replace {bots} in the guest editor before inviting another device.', { bots: repairIds.join(', ') })}</p>
          ) : null}
          {addable.length && !guest ? (
            <Select className="input-ask-field" value="" disabled={working} aria-label={t('Add another agent')}
              onChange={(picked) => { const add = addable.find((b) => b.id === picked); if (add) setShared((all) => [...all, add]) }}>
              <option value="">{t('Add another agent')}</option>
              {addable.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
            </Select>
          ) : null}
          {error ? <p className="error-text">{error.text}</p> : null}
          <div className="link-actions">
            <button type="submit" className="primary" disabled={working || !trimmed || !readiness.ready || needsRepair || (asksOwner && !ownerName.trim())}>
              {working ? t('Working…') : t('Show invite code')}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  )
}
