/** What the Studio window's preload offers (src/preload/studio.ts), and small helpers its parts share. */
import type { RoomChoices } from '../../../shared/roomChoices'
import type { ChangeKind, CutState, FrameMark, Pass, Plan, ProductionCard, ShelfApproval, StudioView, Track } from '@shared/studio'
import type { BrowserPlace } from '@shared/sharedBrowser'
import { t } from '@shared/i18n'

export type Act =
  | { op: 'configure'; title?: string; sceneUrl?: string }
  | { op: 'plan'; plan: Plan }
  | { op: 'stage'; scene?: string; w?: number; h?: number; dur?: number }
  | { op: 'change'; where: 'stage' | 'cut' | 'shelf' | 'source' | 'board' | 'film'; cutKey?: string; mark?: FrameMark; overlay?: string; join?: number; beat?: string; source?: string; seconds?: [number, number]; scene?: string; kind?: ChangeKind; text?: string; t?: number; box?: number[] | null; object?: string | null; moves?: number[][] | null; inside?: { object: string; moves: number[][] }[] | null; cut?: string; frame?: number; range?: [number, number] | null; track?: Track; asset?: string; now?: boolean; to?: string; marks?: { n: number; mark: FrameMark; t?: number; overlay?: string }[] }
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

export interface StudioHost {
  list(): Promise<ProductionCard[]>
  /** A production's poster as a data address, or null before its first Working Cut. */
  poster(id: string): Promise<string | null>
  openFolder(): Promise<string | null>
  open(id: string): Promise<string | null>
  forget(id: string): Promise<void>
  view(id: string): Promise<StudioView | null>
  act(id: string, a: Act): Promise<{ ok?: unknown; error?: string }>
  /** Where a file dropped on the window is on disk ('' when it isn't a file there). */
  pathOf?(f: File): string
  mcpConfig(): Promise<string | null>
  language(): Promise<string>
  /** Settings in Conduit's main window, on the switch that turns Studio off. */
  openSettings(): void
  /** Where a film chat's frame sits in this window (null: gone or hidden), for its shared browser (state/frameAt.ts). */
  frameAt?(frameId: number, at: BrowserPlace | null): void
  onChanged(listener: (id: string) => void): () => void
  /** Main asks to show a production (from a chat's side panel). */
  onShow?(listener: (id: string) => void): () => void
}

declare global {
  interface Window {
    studio: StudioHost
  }
}

export const host = (): StudioHost => window.studio

/** A Cut by id: the Working or Approved Cut, or a saved pass. */
export function cutOf(v: StudioView | null, id: string): CutState | Pass | undefined {
  if (!v) return undefined
  return id === 'working' || id === 'approved' ? v.cuts[id] : v.passes.find(p => p.id === id)
}

/** ` · Version 8` after a Working Cut's name, from the cut on screen, so one revision is never taken for another ('' when it has no number). */
export const versionAfter = (c: CutState | undefined): string => (c?.version ? ` · ${t('Version {number}', { number: c.version })}` : '')

/** Where the window plays one of the production's sources: Studio's server serves only the files the production lists. */
export function sourceUrl(v: Pick<StudioView, 'files'>, file: string): string {
  return v.files.replace(/\/file\?/, '/source?') + `&f=${encodeURIComponent(file)}`
}
