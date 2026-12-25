import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { MAX_NOTES_BYTES, MAX_PURPOSE_CHARACTERS, botsToAdd, contextSave, rosterAfter, rosterName, type Room, type RoomContext, type Routing } from '../state/groups'
import type { Bot } from '../state/bots'
import { gateway } from '../gateway'
import { answerKeeper, keptAnswer } from '../state/keptAnswers'
import { groupRouterSlot, hasOwnModel, type HelperSlot } from '../state/helperModels'
import { openModelsSettings } from '../state/modelsLink'
import { inSelectMenu, Select } from './Select'

const AUXILIARY = '/api/model/auxiliary'

/**
 * Pick who answers automatically: the model that picks, the default profile's Group router helper, which Hermes
 * uses for every auto-routed room on this Hermes (hermes-conduit#2909). Change opens Settings > Models & providers for the
 * default profile. Shown once Hermes lists the slot (the plugin adds it from 0.187.0).
 */
function RouterModelRow({ mainBot, onOpen }: { mainBot: string; onOpen: () => void }) {
  const [slot, setSlot] = useState<HelperSlot | null>(() => groupRouterSlot(keptAnswer(AUXILIARY)))
  useEffect(() => {
    let live = true
    const keep = answerKeeper(AUXILIARY)
    gateway
      .http('GET', AUXILIARY)
      .then(raw => {
        if (!live) return
        keep(raw)
        setSlot(groupRouterSlot(raw))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  if (!slot) return null
  return (
    <>
      <div className="room-router">
        <span>{t('Model')}</span>
        <span className="meta">{hasOwnModel(slot) ? slot.model : t('Same as chats')}</span>
        <button type="button" className="link" onClick={onOpen}>
          {t('Change')}
        </button>
      </div>
      <p className="meta">
        {t('This is {name}’s Group router helper. It picks who answers in every group chat on this Hermes set to pick automatically.', { name: mainBot })}
      </p>
    </>
  )
}

/**
 * Members (hermes-conduit#4704): the room's members, each of this Hermes' with Remove (asked first), and Add Bot with
 * the bots the host can seat. Each change goes as it's picked, apart from Save, through `groups.members.update`, which
 * Hermes offers from 1.0; the host changes an idle room only, and a bot added reads the room's purpose, notes and
 * recent messages on its first turn.
 */
function RoomMembers({ room, bots, rosterNames, onChange }: { room: Room; bots: readonly Bot[]; rosterNames?: readonly string[]; onChange: (members: Record<string, unknown>[]) => Promise<void> }) {
  const [served, setServed] = useState<{ edits: boolean; seatable: string[] | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let retry: ReturnType<typeof setTimeout> | undefined
    // A read that fails is tried once more, so a passing hiccup doesn't hide Members for the sheet's life.
    const read = (again: boolean) =>
      gateway
        .rpc<{ methods?: unknown; seatable_profiles?: unknown }>('groups.capabilities')
        .then(raw => {
          if (!live) return
          const methods = Array.isArray(raw?.methods) ? raw.methods : []
          const seatable = Array.isArray(raw?.seatable_profiles) ? raw.seatable_profiles.filter((p): p is string => typeof p === 'string') : null
          setServed({ edits: methods.includes('groups.members.update'), seatable })
        })
        .catch(() => {
          if (live && again) retry = setTimeout(() => void read(false), 1500)
        })
    void read(true)
    return () => {
      live = false
      if (retry) clearTimeout(retry)
    }
  }, [])
  if (!served?.edits) return null
  const toAdd = botsToAdd(room, bots, served.seatable, rosterNames)
  const name = rosterName
  async function change(next: { add?: Bot; remove?: string }) {
    const rows = rosterAfter(room, next)
    if (typeof rows === 'string') return setError(rows)
    setBusy(true)
    setError(null)
    try {
      await onChange(rows)
      setAsking(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <h3>{t('Members')}</h3>
      <ul className="room-roster">
        {room.members.map(member => (
          <li key={member.memberId} className="room-roster-row">
            <span className="room-roster-name">{name(member)}</span>
            {member.handle ? <span className="meta">@{member.handle}</span> : null}
            {!member.peer && room.members.length > 2 ? (
              asking === member.memberId ? (
                <span className="room-roster-ask">
                  <button type="button" className="link danger" disabled={busy} onClick={() => void change({ remove: member.memberId })}>
                    {t('Remove {name}', { name: name(member) })}
                  </button>
                  <button type="button" className="link" disabled={busy} onClick={() => setAsking(null)}>
                    {t('Cancel')}
                  </button>
                </span>
              ) : (
                <button type="button" className="link" disabled={busy} onClick={() => setAsking(member.memberId)}>
                  {t('Remove')}
                </button>
              )
            ) : null}
          </li>
        ))}
      </ul>
      {toAdd.length ? (
        <Select
          className="input-ask-field"
          aria-label={t('Add Agent')}
          value=""
          disabled={busy}
          onChange={picked => {
            const bot = toAdd.find(b => b.name === picked)
            if (bot) void change({ add: bot })
          }}
        >
          <option value="">{t('Add Agent')}</option>
          {toAdd.map(bot => (
            <option key={bot.name} value={bot.name}>
              {bot.title}
            </option>
          ))}
        </Select>
      ) : null}
      {busy ? <p className="meta" role="status">{t('Saving…')}</p> : null}
      {error ? <p className="ask-error">{error}</p> : null}
      <p className="meta">{t('A agent that joins reads the purpose, notes and recent messages on its first turn. The room shows who joined or left.')}</p>
    </>
  )
}

const modeTitle = (mode: Routing) =>
  mode === 'everyone' ? t('Everyone answers') : mode === 'lead' ? t('A lead picks who answers') : t('Pick who answers automatically')

function modeCaption(draft: RoomContext): string {
  if (draft.newerRouting) return t('This room answers in a way set in a newer app. It stays that way unless you pick another.')
  switch (draft.routing) {
    case 'everyone':
      return t('Every member gets a turn on a message that names nobody.')
    case 'lead':
      return t('The lead picks who takes a message that names nobody. @mentions and @everyone still go straight to those members.')
    case 'auto':
      return t('A quick model call picks who a message is for. @mentions still go straight to the members you name.')
  }
}

const LEAD_PUSHES = '/api/plugins/conduit_push/rooms/pushes'

/**
 * Whether only the lead's replies in the room notify (`/rooms/pushes`, notifier issue 1899), as the room has it and as
 * picked here; null until the plugin answers, and on one without the setting. The plugin decides each reply's quiet
 * once, for the phone's push and this app's own notification alike.
 */
function useLeadPushes(roomId: string, routes: boolean) {
  const [kept, setKept] = useState<boolean | null>(null)
  const [picked, setPicked] = useState<boolean | null>(null)
  useEffect(() => {
    if (!routes) return
    let live = true
    gateway
      .http<{ lead_only?: unknown }>('GET', `${LEAD_PUSHES}?room_id=${encodeURIComponent(roomId)}`)
      .then(raw => {
        if (!live || typeof raw?.lead_only !== 'boolean') return
        setKept(raw.lead_only)
        setPicked(raw.lead_only)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [roomId, routes])
  return { kept, picked, setPicked }
}

/**
 * A hosted room's Group Settings, after the phone's sheet: its purpose,
 * shared notes, and where the host routes, who answers a message that names
 * nobody. Hermes routes; this only sets it.
 */
export function RoomSettings({
  room,
  context,
  modes,
  mainBot,
  bots = [],
  rosterNames,
  onSave,
  onChangeMembers,
  onClose
}: {
  room: Room
  context: RoomContext
  /** This Hermes' bots, for Add Bot. */
  bots?: readonly Bot[]
  /** Every name this Hermes' roster holds, hidden bots included (Add Bot's previous-name check). */
  rosterNames?: readonly string[]
  /** Changes the room's members; Members shows only with it, on a host that edits rosters. */
  onChangeMembers?: (members: Record<string, unknown>[]) => Promise<void>
  /** The Who answers choices the host offers; none on a host before routing. */
  modes: Routing[]
  /** The default profile's bot, whose Group router helper picks in an automatic room. */
  mainBot: string
  onSave: (save: Record<string, unknown>) => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState<RoomContext>(context)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const first = useRef<HTMLInputElement>(null)
  const update = (patch: Partial<RoomContext>) => setDraft(current => ({ ...current, ...patch }))

  useEffect(() => {
    first.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inSelectMenu(event) && !saving) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, saving])

  const purposeTooLong = draft.purpose.trim().length > MAX_PURPOSE_CHARACTERS
  const notesTooLong = new TextEncoder().encode(draft.notes).length > MAX_NOTES_BYTES
  const leadMissing = draft.routing === 'lead' && !draft.newerRouting && !room.members.some(m => m.memberId === draft.leadMemberId)
  const leadPushes = useLeadPushes(room.roomId, modes.includes('lead'))
  // A lead on another Hermes sends no notifications here, so the plugin keeps every member's.
  const lead = room.members.find(m => m.memberId === draft.leadMemberId)
  const offersLeadPushes = leadPushes.picked !== null && draft.routing === 'lead' && !draft.newerRouting && !!lead && !lead.peer
  const leadPushesEdited = offersLeadPushes && leadPushes.picked !== leadPushes.kept
  const contextEdited =
    draft.purpose !== context.purpose ||
    draft.notes !== context.notes ||
    draft.routing !== context.routing ||
    draft.leadMemberId !== context.leadMemberId ||
    draft.newerRouting !== context.newerRouting
  const canSave = (contextEdited || leadPushesEdited) && !saving && !purposeTooLong && !notesTooLong && !leadMissing

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError(null)
    try {
      if (contextEdited) await onSave(contextSave(draft, context))
      if (leadPushesEdited) await gateway.http('PUT', LEAD_PUSHES, { room_id: room.roomId, lead_only: leadPushes.picked })
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setSaving(false)
    }
  }

  return (
    <div className="shortcuts-backdrop" onClick={() => !saving && onClose()}>
      {/* A form can't carry the dialog role: the sheet is the dialog and the form fills it. */}
      <div className="shortcuts-sheet room-settings" role="dialog" aria-modal="true" aria-label={t('Group Settings')} onClick={e => e.stopPropagation()}>
        <form
          className="room-settings-form"
          onSubmit={e => {
            e.preventDefault()
            void save()
          }}
        >
        <header>
          <button type="button" className="link" onClick={onClose} disabled={saving}>
            {t('Cancel')}
          </button>
          <h2>{t('Group Settings')}</h2>
          <button type="submit" className="link strong" disabled={!canSave}>
            {saving ? t('Saving…') : t('Save')}
          </button>
        </header>
        {error ? <p className="ask-error">{error}</p> : null}

        {onChangeMembers && !room.disbanded ? <RoomMembers room={room} bots={bots} rosterNames={rosterNames} onChange={onChangeMembers} /> : null}

        <h3>{t('Purpose')}</h3>
        <input
          ref={first}
          className="input-ask-field"
          value={draft.purpose}
          placeholder={t('What this room is for, in one line')}
          aria-label={t('Purpose')}
          onChange={e => update({ purpose: e.target.value })}
        />
        {purposeTooLong ? <p className="ask-error">{t('Keep the purpose under 500 characters.')}</p> : null}

        <h3>{t('Shared notes')}</h3>
        <textarea
          className="input-ask-field"
          rows={4}
          value={draft.notes}
          placeholder={t('Facts every member should keep in mind')}
          aria-label={t('Shared notes')}
          onChange={e => update({ notes: e.target.value })}
        />
        {notesTooLong ? <p className="ask-error">{t('Shared notes are too long. Keep them under 4 KB.')}</p> : null}
        <p className="meta">{t('Every member reads the purpose and notes with each message. A change applies from the next message.')}</p>

        {modes.length ? (
          <>
            <h3>{t('Who answers')}</h3>
            <div role="radiogroup" aria-label={t('Who answers')} className="room-modes">
              {context.newerRouting ? (
                <label className="room-mode">
                  <input type="radio" name="routing" checked={!!draft.newerRouting} onChange={() => update({ newerRouting: context.newerRouting })} />
                  <span>{t('As set elsewhere ({mode})', { mode: context.newerRouting })}</span>
                </label>
              ) : null}
              {modes.map(mode => (
                <label key={mode} className="room-mode">
                  <input
                    type="radio"
                    name="routing"
                    checked={!draft.newerRouting && draft.routing === mode}
                    onChange={() =>
                      update({
                        routing: mode,
                        newerRouting: '',
                        leadMemberId: mode === 'lead' ? draft.leadMemberId || context.leadMemberId || room.members[0]?.memberId || '' : ''
                      })
                    }
                  />
                  <span>{modeTitle(mode)}</span>
                </label>
              ))}
            </div>
            <p className="meta">{modeCaption(draft)}</p>
            {draft.routing === 'auto' && !draft.newerRouting ? (
              <RouterModelRow
                mainBot={mainBot}
                onOpen={() => {
                  onClose()
                  openModelsSettings('default')
                }}
              />
            ) : null}
            {draft.routing === 'lead' && !draft.newerRouting ? (
              <>
                <h3>{t('Lead')}</h3>
                <div role="radiogroup" aria-label={t('Lead')} className="room-modes">
                  {room.members.map(member => (
                    <label key={member.memberId} className="room-mode">
                      <input
                        type="radio"
                        name="lead"
                        checked={draft.leadMemberId === member.memberId}
                        onChange={() => update({ leadMemberId: member.memberId })}
                      />
                      <span>{member.displayName ?? member.profile ?? member.memberId}</span>
                    </label>
                  ))}
                </div>
                {offersLeadPushes ? (
                  <>
                    <label className="room-mode">
                      <input type="checkbox" checked={leadPushes.picked === true} onChange={e => leadPushes.setPicked(e.target.checked)} />
                      <span>{t("Notify me only of the lead's replies")}</span>
                    </label>
                    <p className="meta">
                      {t("The other members' replies stay in the room. Their approvals, questions and failed turns still notify you.")}
                    </p>
                  </>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
        </form>
      </div>
    </div>
  )
}
