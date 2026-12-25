/**
 * Hatching a new pet with Hermes' image models (`pet.generate`, `pet.hatch`), the way Hermes Desktop does it:
 * four first looks from a few words or a picture, one picked and named, then hatched into a full pet that's
 * installed but not yet the bot's, which you keep (`pet.select`) or let go (`pet.remove`).
 *
 * One hatching at a time, kept here rather than in the picker, so closing Settings mid-way and opening it again
 * finds it where it was; it can take many minutes. Hermes streams the looks (`pet.generate.progress`) and the
 * rows it draws (`pet.hatch.progress`).
 *
 * It stays pinned to the dashboard it was started on (`host`): after a switch to another Hermes, main refuses its
 * calls instead of sending the first Hermes' tokens and slugs to the one shown now (issue 1312's fence).
 */
import { atom } from 'nanostores'
import { t } from '../../../shared/i18n'
import { HOST_NOT_SHOWN } from '../../../shared/ipc'
import { pinnedRpc } from '../gateway'
import { isMissingMethod } from './missingMethod'
import { rereadPets, type PetInfo } from './pets'

export interface PetDraft {
  index: number
  dataUri: string
}

export type HatchStep = 'idle' | 'drafting' | 'picking' | 'hatching' | 'hatched' | 'keeping' | 'failed'

export interface PetHatch {
  step: HatchStep
  /** The bot it's for: the picker it was started from. */
  profile: string
  /** That bot's name as people see it, for a hatch shown from another bot's picker. */
  botTitle: string
  /** The dashboard it was started on: its calls stay pinned to it, refused once another is shown. */
  host: string
  prompt: string
  reference: string | null
  token: string | null
  /** While hatching: the hatch's own stop token (the drafts' token still names the look). */
  cancel: string | null
  drafts: PetDraft[]
  picked: number | null
  name: string
  /** While hatching: what Hermes is drawing now. */
  stage: string | null
  /** Once hatched: the new pet, played before it's kept. */
  pet: (PetInfo & { slug: string }) | null
  error: string | null
}

const IDLE: PetHatch = {
  step: 'idle',
  profile: '',
  botTitle: '',
  host: '',
  prompt: '',
  reference: null,
  token: null,
  cancel: null,
  drafts: [],
  picked: null,
  name: '',
  stage: null,
  pet: null,
  error: null
}

export const $petHatch = atom<PetHatch>(IDLE)

const patch = (next: Partial<PetHatch>) => $petHatch.set({ ...$petHatch.get(), ...next })

/** Words that don't make a name: the pet's prompt is grounding, its first few other words name it until you do. */
const FILLER = new Set(['a', 'an', 'and', 'at', 'by', 'cute', 'for', 'from', 'in', 'of', 'on', 'style', 'the', 'to', 'with'])

export function nameFromPrompt(prompt: string): string {
  const words = prompt
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const kept = words.filter(w => !FILLER.has(w.toLowerCase()))
  // Whole words only, up to 28 characters (a first word longer than that is cut).
  let name = ''
  for (const word of (kept.length ? kept : words).slice(0, 3).map(w => w.charAt(0).toUpperCase() + w.slice(1))) {
    const next = name ? `${name} ${word}` : word
    if (next.length > 28) {
      if (!name) name = word.slice(0, 28)
      break
    }
    name = next
  }
  return name || t('Pet')
}

/** A `pet.hatch.progress` frame in words: the row being drawn ("waving, 3 of 9"), then putting it together, then saving. */
export function hatchStageText(frame: { event?: unknown; state?: unknown; done?: unknown; total?: unknown } | undefined): string | null {
  if (!frame) return null
  if (frame.event === 'row' && typeof frame.state === 'string' && frame.state) {
    const done = Number(frame.done)
    const total = Number(frame.total)
    return done > 0 && total > 0
      ? t('Drawing {pose} ({done} of {total})', {
          pose: frame.state,
          done,
          total
        })
      : t('Drawing {pose}', { pose: frame.state })
  }
  if (frame.event === 'compose') return t('Putting it together')
  if (frame.event === 'save') return t('Saving')
  return null
}

/** Whether this Hermes has an image model that can draw a pet. Unknown (an older Hermes, a failed read) says yes; the draft says otherwise. */
export async function canHatch(profile: string, host?: string): Promise<boolean> {
  try {
    const answer = await pinnedRpc(host)<{ available?: boolean } | null>('pet.generate.status', { profile })
    return answer?.available !== false
  } catch (error) {
    return !isMissingMethod(error)
  }
}

/** Bumped by every new round and every stop: an older call's answer, or its stream, then writes nothing. */
let round = 0

function listen(type: string, take: (payload: Record<string, unknown>) => void): () => void {
  if (typeof window === 'undefined' || !window.conduit?.onEvent) return () => {}
  return window.conduit.onEvent(event => {
    if (event.type === type && event.payload && typeof event.payload === 'object') take(event.payload as Record<string, unknown>)
  })
}

/** A call refused because another Hermes is shown (main's fence): its reason code says so, never its wording. */
const refusedOnHost = (error: unknown) => (error as { reason?: unknown } | null)?.reason === HOST_NOT_SHOWN

/** A refusal is stored as its reason code, not its message, so rewording it can't turn it into a hatch failure. */
const failure = (error: unknown) =>
  refusedOnHost(error) ? HOST_NOT_SHOWN : error instanceof Error ? error.message : String(error)

/** Whether a stored hatch error is a host refusal: the away note already names that, not a hatch failure. */
export function isHostRefusal(error: string | null | undefined): boolean {
  return error === HOST_NOT_SHOWN
}

/** Drops a stored hatch error: a refusal is stale once the hatch's own Hermes is shown again. */
export function clearHatchError(): void {
  if ($petHatch.get().error !== null) patch({ error: null })
}

/**
 * Four first looks for the bot's new pet, from words, a picture or both. A hatched pet not yet kept goes first.
 * `host`: the dashboard it's started from; every later call of this hatch stays pinned to it.
 */
export async function draftPet(
  profile: string,
  prompt: string,
  reference: string | null,
  botTitle = profile,
  host?: string
): Promise<void> {
  const words = prompt.trim()
  if (!words && !reference) return
  await letGo()
  const mine = ++round
  $petHatch.set({
    ...IDLE,
    step: 'drafting',
    profile,
    botTitle,
    host: host ?? '',
    prompt: words,
    reference
  })
  const off = listen('pet.generate.progress', frame => {
    if (mine !== round || $petHatch.get().step !== 'drafting') return
    if (typeof frame.token === 'string' && frame.token) patch({ token: frame.token })
    if (typeof frame.index !== 'number' || typeof frame.dataUri !== 'string' || !frame.dataUri) return
    const drafts = $petHatch.get().drafts
    if (drafts.some(d => d.index === frame.index)) return
    patch({
      drafts: [...drafts, { index: frame.index as number, dataUri: frame.dataUri }].sort((a, b) => a.index - b.index)
    })
  })
  try {
    const answer = await pinnedRpc(host)<{
      ok?: boolean
      token?: string
      drafts?: PetDraft[]
    } | null>('pet.generate', {
      profile,
      prompt: words,
      style: 'auto',
      count: 4,
      ...(reference ? { referenceImage: reference } : {})
    })
    if (mine !== round) return
    if (!answer?.ok || !answer.token || !answer.drafts?.length) throw new Error(t('Hermes drew no looks.'))
    patch({
      step: 'picking',
      token: answer.token,
      drafts: answer.drafts,
      picked: answer.drafts[0]!.index,
      name: nameFromPrompt(words)
    })
  } catch (error) {
    if (mine !== round) return
    patch({
      step: 'failed',
      error: isMissingMethod(error) ? t('This Hermes can’t hatch pets. They come with a newer Hermes.') : failure(error)
    })
  } finally {
    off()
  }
}

export function pickDraft(index: number) {
  if ($petHatch.get().step === 'picking') patch({ picked: index })
}

export function nameHatch(name: string) {
  patch({ name })
}

/** The picked look hatched into a full pet: installed on the bot's Hermes, not yet the bot's. */
export async function hatchPet(): Promise<void> {
  const now = $petHatch.get()
  const name = now.name.trim()
  if (now.step !== 'picking' || now.token === null || now.picked === null || !name) return
  const mine = ++round
  const cancel = crypto.randomUUID()
  patch({ step: 'hatching', stage: null, error: null, cancel })
  const off = listen('pet.hatch.progress', frame => {
    if (mine !== round || $petHatch.get().step !== 'hatching') return
    const stage = hatchStageText(frame)
    if (stage) patch({ stage })
  })
  const rpc = pinnedRpc(now.host)
  try {
    const answer = await rpc<{
      ok?: boolean
      slug?: string
      displayName?: string
      pet?: PetInfo
    } | null>('pet.hatch', {
      profile: now.profile,
      token: now.token,
      index: now.picked,
      name,
      cancelToken: cancel,
      prompt: now.prompt || name,
      style: 'auto'
    })
    if (mine !== round) {
      // Stopped while Hermes went on: what it made is let go.
      if (answer?.slug) void rpc('pet.remove', { profile: now.profile, slug: answer.slug }).catch(() => {})
      return
    }
    if (!answer?.ok || !answer.slug) throw new Error(t('Hermes didn’t hatch it.'))
    patch({
      step: 'hatched',
      stage: null,
      pet: {
        ...(answer.pet ?? { enabled: true }),
        enabled: true,
        slug: answer.slug,
        displayName: answer.displayName ?? name
      }
    })
  } catch (error) {
    if (mine !== round) return
    patch({ step: 'picking', stage: null, error: failure(error) })
  } finally {
    off()
  }
}

/** The hatched pet made the bot's own. */
export async function keepHatched(): Promise<void> {
  const now = $petHatch.get()
  if (now.step !== 'hatched' || !now.pet) return
  patch({ step: 'keeping', error: null })
  try {
    await pinnedRpc(now.host)('pet.select', {
      profile: now.profile,
      slug: now.pet.slug
    })
    rereadPets()
    $petHatch.set(IDLE)
  } catch (error) {
    patch({ step: 'hatched', error: failure(error) })
  }
}

/** Stops a round on its way (the looks that came kept) or lets a hatched pet go, deleting it; or, once stopped, starts over. */
export async function letGo(): Promise<void> {
  const now = $petHatch.get()
  round++
  const rpc = pinnedRpc(now.host)
  const stops = now.step === 'drafting' ? now.token : now.step === 'hatching' ? now.cancel : null
  if (stops) void rpc('pet.cancel', { profile: now.profile, token: stops }).catch(() => {})
  if ((now.step === 'hatched' || now.step === 'keeping') && now.pet) {
    try {
      await rpc('pet.remove', { profile: now.profile, slug: now.pet.slug })
    } catch (error) {
      // Still installed: it stays here, saying so, to be let go again or kept.
      patch({ step: 'hatched', error: failure(error) })
      return
    }
  }
  // A stop keeps the looks that came: one can still be picked and hatched.
  if ((now.step === 'drafting' || now.step === 'hatching') && now.drafts.length && now.token) {
    patch({
      step: 'picking',
      stage: null,
      cancel: null,
      picked: now.picked ?? now.drafts[0]!.index,
      name: now.name || nameFromPrompt(now.prompt)
    })
    return
  }
  $petHatch.set(IDLE)
}

/** A picture picked for the pet to look like, as a data URL Hermes takes (the largest Hermes Desktop sends). */
export const REFERENCE_MAX_BYTES = 8 * 1024 * 1024
