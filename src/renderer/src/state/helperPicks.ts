/**
 * The models a bot's coordination helper is best picked from, out of the ones Hermes lists (its connected providers):
 * models made only to decide first, where one can do the job, then small, fast chat models. By name: Hermes doesn't say
 * how fast a model is, and a price only for some. The phone's HelperModelPicks.
 */
import { groupModels, type ModelProviderRow } from './models'
import type { ModelPick } from './modelQuickPicks'

export interface HelperPicks {
  decide: ModelPick[]
  chat: ModelPick[]
}

/** Where Conduit's plugin knows how to ask a decision model picked from the list (work_decision.PICKED). */
const DECIDES: Record<string, RegExp> = { 'opencode-go': /^jev-(\d+(?:\.\d+)*)$/, openrouter: /^typesafe\/jev-(\d+(?:\.\d+)*)$/ }
const SMALL = new Set(['flash', 'mini', 'nano', 'haiku', 'lite', 'fast', 'instant'])
/** Small ones that don't chat. */
const OTHER = new Set(['image', 'audio', 'tts', 'stt', 'transcribe', 'realtime', 'live', 'embed', 'embedding', 'embeddings', 'video', 'ocr', 'guard', 'rerank', 'search', 'research'])
export const CHAT_PICKS = 3

const newer = (a: string, b: string) => {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

export function isSmallChatModel(model: string): boolean {
  const words = model.toLowerCase().split('/').pop()!.split(/[^a-z0-9]+/)
  return words.some(word => SMALL.has(word)) && !words.some(word => OTHER.has(word))
}

/** One of each kind a provider, the bot's own provider first: its newest decision model, and the small one Hermes lists first. `decides`: whether a model that only decides can do the job. */
export function helperPicks(providers: readonly ModelProviderRow[] | null, decides: boolean, isHidden: (provider: string, model: string) => boolean = () => false): HelperPicks {
  const own = providers?.find(p => p.is_current)?.slug
  const groups = groupModels((providers ?? []).filter(p => p.authenticated !== false), '').sort((a, b) => Number(b.slug === own) - Number(a.slug === own))
  const decide: ModelPick[] = []
  const chat: ModelPick[] = []
  for (const { slug, models: listed } of groups) {
    const models = listed.filter(model => !isHidden(slug, model))
    const shape = DECIDES[slug]
    let best: { model: string; version: string } | null = null
    for (const model of decides && shape ? models : []) {
      const version = shape!.exec(model)?.[1]
      if (version && (!best || newer(version, best.version))) best = { model, version }
    }
    if (best) decide.push({ provider: slug, model: best.model })
    const small = models.find(isSmallChatModel)
    if (small && chat.length < CHAT_PICKS) chat.push({ provider: slug, model: small })
  }
  return { decide, chat }
}
