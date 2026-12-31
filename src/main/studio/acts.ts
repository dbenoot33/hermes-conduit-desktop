/**
 * What the person does to a film, as plain data: the Studio window sends these (index.ts), the phone's acts come back
 * as them through the film's copy on Hermes (mirror.ts), and the engine on a Hermes host does them for a film whose
 * home is there. `actOn` does every one that needs no window or local app: a file dialog, the folder in Explorer,
 * Codex and Claude Code, and the Room's docked chat stay with the window, and `actOn` answers NOT_HERE for those.
 */
import type { RoomChoices } from '../../shared/roomChoices'
import { basename } from 'node:path'
import { t } from '../../shared/i18n'
import type { ChangeKind, FrameMark, Plan, ShelfApproval, Track } from '../../shared/studio'
import type { Production } from './production'

export type Act =
  | { op: 'configure'; title?: string; sceneUrl?: string }
  | { op: 'plan'; plan: Plan }
  | { op: 'stage'; scene?: string; w?: number; h?: number; dur?: number }
  | { op: 'change'; where: 'stage' | 'cut' | 'shelf' | 'source' | 'board' | 'film'; cutKey?: string; mark?: FrameMark; overlay?: string; join?: number; beat?: string; source?: string; seconds?: [number, number]; scene?: string; kind?: ChangeKind; text?: string; t?: number; box?: number[] | null; object?: string | null; moves?: number[][] | null; inside?: { object: string; moves: number[][] }[] | null; cut?: string; frame?: number; range?: [number, number] | null; track?: Track; asset?: string; now?: boolean; to?: string; marks?: unknown }
  | { op: 'change-edit'; id: string; text?: string; kind?: ChangeKind }
  | { op: 'change-remove'; id: string }
  | { op: 'submit'; ids: string[] | null; to: string | null }
  | { op: 'approve-scene'; id: string; hash: string }
  | { op: 'approve-cut'; key?: string }
  | { op: 'save-pass'; name: string }
  | { op: 'approve-asset'; id: string; slot?: string; version?: number }
  | { op: 'command'; key: string; allow: boolean }
  | { op: 'reassign'; note: string; to: string }
  | { op: 'answer'; note: string; text: string }
  | { op: 'decline-asset'; id: string; why?: string }
  | { op: 'try-suggestion'; note: string }
  | { op: 'keep-suggestion'; note: string }
  | { op: 'dismiss-suggestion'; note: string; why?: string }
  | { op: 'confirm-said'; targets: ShelfApproval[] }
  | { op: 'forget-agent'; agent: string }
  | { op: 'peaks'; cut: string }
  | { op: 'hold'; t: number }
  | { op: 'showing'; file: string | null }
  | { op: 'rhythm'; cut?: string }
  | { op: 'reveal' }
  | { op: 'save-cut'; file: string; name: string }
  | { op: 'export-cut'; cut: 'working' | 'approved'; key: string }
  | { op: 'export-stop' }
  | { op: 'add-clips' }
  | { op: 'add-own'; paths?: string[]; need?: string }
  | { op: 'add-own-bytes'; name: string; bytes: Uint8Array; need?: string }
  | { op: 'inbox' }
  | { op: 'drop-need'; id: string }
  | { op: 'need-edit'; id: string; prompt: string }
  | { op: 'music' }
  | { op: 'no-music' }
  | { op: 'transcript'; source: string }
  | { op: 'codex-check' }
  | { op: 'codex-start'; text?: string }
  | { op: 'codex-stop' }
  | { op: 'claude-check' }
  | { op: 'claude-start'; text?: string }
  | { op: 'chat-open'; agent: string }
  | { op: 'chat-say'; agent: string; text: string }
  | { op: 'page-save'; name: string; text: string; base?: string }
  | { op: 'page-restore'; name: string; at: number }
  | { op: 'page-version'; name: string; at: number }
  | { op: 'page-folder' }
  | { op: 'agent-looks'; fresh?: boolean }
  | { op: 'move-to-host' }
  | { op: 'move-here' }
  /** How the person keeps this film's Room: Conduit's own, never sent to the film. */
  | { op: 'room'; room: RoomChoices }

/** An act only the window can do (a dialog, the folder, Codex or Claude Code). */
export const NOT_HERE: unique symbol = Symbol('not here')

export interface ActHooks {
  /** The film's title changed: Home's list follows. */
  retitled?(p: Production): void
  /** The person approved the cut (`n` shots): the bots' Bot Chats hear where the film stands. */
  cutApproved?(p: Production, key: string, n: number): void
  /** An agent is forgotten: a Codex or Claude Code Studio runs for it stops first. */
  agentForgotten?(p: Production, agent: string): void
}

/** Up to this many of the person's own files at once. */
export const ADD_OWN_AT_ONCE = 50

export async function actOn(p: Production, a: Act, hooks: ActHooks = {}): Promise<unknown> {
  switch (a.op) {
    case 'configure': {
      const done = p.configure(a)
      hooks.retitled?.(p)
      return done
    }
    case 'approve-cut': {
      const key = typeof a.key === 'string' ? a.key : undefined
      const n = p.approveCut(key)
      // the bots' Bot Chats say where the film stands
      if (n) hooks.cutApproved?.(p, key ?? String(Date.now()), n)
      return n
    }
    case 'forget-agent':
      hooks.agentForgotten?.(p, a.agent)
      return p.forget(a.agent)
    case 'add-own': {
      // the person's own files by path (dropped on the window, or fetched from the phone); picking them is the window's
      const paths = Array.isArray(a.paths) ? a.paths.filter((x): x is string => typeof x === 'string') : null
      if (!paths) return NOT_HERE
      const added: string[] = []
      const failed: string[] = []
      if (!a.need && paths.length > ADD_OWN_AT_ONCE) failed.push(t('{n} more were left out; add up to 50 at a time.', { n: paths.length - ADD_OWN_AT_ONCE }))
      for (const f of paths.slice(0, ADD_OWN_AT_ONCE)) {
        try {
          added.push((await p.addOwn(f, { need: typeof a.need === 'string' ? a.need : undefined })).id)
        } catch (e) {
          failed.push(`${basename(f)}: ${(e as Error).message}`)
        }
        // one file fills a need
        if (a.need) break
      }
      if (!added.length && failed.length) throw new Error(failed.join('\n'))
      return { added, ...(failed.length ? { failed } : {}) }
    }
    case 'plan':
      return p.setPlan(a.plan)
    case 'stage':
      return p.setStage(a)
    case 'change': {
      const { op: _op, ...b } = a
      return p.addChange(b)
    }
    case 'change-edit':
      return p.editChange(a.id, a)
    case 'change-remove':
      return p.removeChange(a.id)
    case 'submit':
      return p.submit(a.ids, a.to)
    case 'approve-scene':
      return p.approveScene(a.id, a.hash)
    case 'save-pass':
      return p.savePass(a.name)
    case 'approve-asset':
      return p.approveAsset(a.id, a.slot, a.version)
    case 'command':
      // only the person answers, here in Studio's window: an agent can't allow its own command
      return p.answerCommand(String(a.key), a.allow === true)
    case 'reassign':
      return p.reassign(a.note, a.to)
    case 'decline-asset':
      return p.declineAsset(String(a.id), typeof a.why === 'string' ? a.why.slice(0, 2000) : undefined)
    case 'try-suggestion':
      return p.trySuggestion(String(a.note))
    case 'keep-suggestion':
      return p.keepSuggestion(String(a.note))
    case 'dismiss-suggestion':
      return p.dismissSuggestion(String(a.note), typeof a.why === 'string' ? a.why.slice(0, 2000) : undefined)
    case 'confirm-said':
      return p.confirmSaid(a.targets)
    case 'answer':
      return p.answerNote(String(a.note), String(a.text ?? ''))
    case 'chat-say':
      // the person's words to an agent Studio runs, in the Room's conversation with it
      return p.chatSay(String(a.agent), String(a.text ?? ''))
    case 'page-save':
      // the person's edit of a Plan page, refused when the page changed since they opened it (base)
      return p.writePage('you', String(a.name ?? ''), String(a.text ?? ''), { base: typeof a.base === 'string' ? a.base : undefined })
    case 'page-restore':
      return p.restorePage(String(a.name ?? ''), Number(a.at))
    case 'page-version':
      return p.pageVersion(String(a.name ?? ''), Number(a.at))
    case 'peaks':
      return p.peaksOf(a.cut)
    case 'hold':
      return p.holdFrame(a.t)
    case 'showing':
      return p.showing(a.file)
    case 'rhythm':
      return p.rhythmFrames(a.cut)
    case 'export-stop':
      return p.cancelExport()
    case 'add-own-bytes':
      return { added: [(await p.addOwnBytes(String(a.name), a.bytes, { need: typeof a.need === 'string' ? a.need : undefined })).id] }
    case 'drop-need':
      return p.dropNeed(String(a.id))
    case 'need-edit':
      // the person rewrites what an agent asked them to make, before making it
      return p.editNeed(String(a.id), String(a.prompt ?? ''))
    case 'no-music':
      return p.setMusic(null)
    case 'transcript':
      // a transcript that can't be read says why in the window, never "Reading the transcript…" for good
      return p.transcript(a.source, undefined, { files: true, by: '' }).segments
    default:
      return NOT_HERE
  }
}
