import { describe, expect, it } from 'vitest'
import { REASONING_LEVELS, groupModels, modelName, listedProviderRow, offeredLevels, providersIncludingCurrent, reasoningLabel, reasoningTitle, typedModelId, steppedIndex, typedModelProviders } from '../src/renderer/src/state/models'
import { chooserLines } from '../src/renderer/src/state/modelChooser'
import { NOTHING_HIDDEN, editorMatches, modelHidden, modelKey, visibleProviders } from '../src/renderer/src/state/modelVisibility'
import { chatSettings } from '../src/renderer/src/state/useChat'

describe('the Model panel', () => {
  const providers = [
    { slug: 'openrouter', name: 'OpenRouter', models: ['anthropic/claude-sonnet', 'openai/gpt-5'], unavailable_models: ['openai/gpt-5'] },
    { slug: 'zai', name: 'Z.AI', models: ['glm-5.3', 'glm-5.3-flash'] },
    { slug: 'empty', name: 'Empty', models: [] }
  ]

  it('lists each provider’s runnable models, narrowed by every word typed', () => {
    expect(groupModels(providers, '')).toEqual([
      { slug: 'openrouter', name: 'OpenRouter', models: ['anthropic/claude-sonnet'] },
      { slug: 'zai', name: 'Z.AI', models: ['glm-5.3', 'glm-5.3-flash'] }
    ])
    expect(groupModels(providers, 'zai flash')).toEqual([{ slug: 'zai', name: 'Z.AI', models: ['glm-5.3-flash'] }])
    expect(groupModels(providers, 'nothing')).toEqual([])
  })

  it('shows the names Hermes sends for its models, and finds a model by its name or its id', () => {
    const home = { slug: 'home', name: 'Home Models', models: ['cloud-gpt', 'plain'], model_displays: { 'cloud-gpt': 'GPT-6.1 Sol', plain: ' ' } }
    expect(modelName(home, 'cloud-gpt')).toBe('GPT-6.1 Sol')
    expect(modelName(home, 'plain')).toBe('plain')
    expect(modelName(undefined, 'cloud-gpt')).toBe('cloud-gpt')
    // What a match holds, and so what is picked, stays the id.
    expect(groupModels([home], 'sol')).toEqual([{ slug: 'home', name: 'Home Models', models: ['cloud-gpt'] }])
    expect(groupModels([home], 'cloud')).toEqual([{ slug: 'home', name: 'Home Models', models: ['cloud-gpt'] }])
    expect(editorMatches([home], '6.1 sol')).toEqual([{ provider: home, models: ['cloud-gpt'] }])
    expect(chooserLines('home\ncloud-gpt', [home], 'Default')).toEqual({ title: 'GPT-6.1 Sol', detail: 'Home Models' })
  })

  it('shows the ids of two models Hermes gives one name, and still finds both by it', () => {
    const home = { slug: 'home', name: 'Home Models', models: ['cloud-gpt', 'cloud-gpt-fast', 'other'], model_displays: { 'cloud-gpt': 'GPT-6.1 Sol', 'cloud-gpt-fast': 'GPT-6.1 Sol ', other: 'Other' } }
    expect(home.models.map(model => modelName(home, model))).toEqual(['cloud-gpt', 'cloud-gpt-fast', 'Other'])
    // One the lists leave out takes no name from another.
    expect(modelName({ ...home, unavailable_models: ['cloud-gpt-fast'] }, 'cloud-gpt')).toBe('GPT-6.1 Sol')
    // Nor is a model called by another's id.
    expect(modelName({ ...home, model_displays: { 'cloud-gpt': 'other' } }, 'cloud-gpt')).toBe('cloud-gpt')
    expect(groupModels([home], 'sol')[0]?.models).toEqual(['cloud-gpt', 'cloud-gpt-fast'])
    expect(editorMatches([home], 'sol')[0]?.models).toEqual(['cloud-gpt', 'cloud-gpt-fast'])
  })

  it('takes no name from a shown model for one hidden with Edit, whichever list is asked', () => {
    const home = { slug: 'home', name: 'Home Models', models: ['cloud-gpt', 'cloud-gpt-fast'], model_displays: { 'cloud-gpt': 'GPT-6.1 Sol', 'cloud-gpt-fast': 'GPT-6.1 Sol' } }
    const visibility = { ...NOTHING_HIDDEN, hiddenModels: [modelKey('home', 'cloud-gpt-fast')] }
    const hidden = (model: string) => modelHidden(visibility, 'home', model)
    expect(modelName(visibleProviders(visibility, [home])[0], 'cloud-gpt')).toBe('GPT-6.1 Sol')
    expect(modelName(home, 'cloud-gpt', hidden)).toBe('GPT-6.1 Sol')
    expect(chooserLines('home\ncloud-gpt', [home], 'Default', visibility).title).toBe('GPT-6.1 Sol')
    // The hidden one, still found by a setting's search or held as a pick, shows its id.
    expect(modelName(home, 'cloud-gpt-fast', hidden)).toBe('cloud-gpt-fast')
    // Its id does take a name: it still shows as that where it's in use.
    const idNamed = { ...home, model_displays: { 'cloud-gpt': 'cloud-gpt-fast' } }
    expect(modelName(idNamed, 'cloud-gpt', hidden)).toBe('cloud-gpt')
    // With the whole provider hidden, two of one name are still told apart.
    expect(modelName(home, 'cloud-gpt', () => true)).toBe('cloud-gpt')
  })

  it('names reasoning levels, and a word it doesn’t know readably', () => {
    expect(reasoningTitle('none')).toBe('Off')
    expect(reasoningTitle('xhigh')).toBe('Extra High')
    expect(reasoningTitle('super_high')).toBe('Super high')
    // A label reads a hand-written saved level as Conduit names it; nothing set stays empty.
    expect(['High', ' off ', 'Disabled', 'false', ''].map(v => reasoningLabel(v))).toEqual(['High', 'Off', 'Off', 'Off', ''])
    expect(reasoningLabel(undefined)).toBe('')
  })

  it('reads the chat’s settings from Hermes’ session info', () => {
    expect(chatSettings({ model: 'm', provider: 'p', reasoning_effort: '', fast: true, service_tier: 'ultrafast', yolo: false })).toEqual({
      model: 'm',
      provider: 'p',
      reasoning: '',
      speed: 'ultrafast',
      yolo: false
    })
    expect(chatSettings({ fast: true, service_tier: 'priority' }).speed).toBe('fast')
    expect(chatSettings(undefined)).toEqual({})
    expect(chatSettings({ approval_mode: 'off' }).approvalMode).toBe('off')
  })
})

describe('a typed model id (hermes-conduit issue 2841)', () => {
  const providers = [
    { slug: 'openai', name: 'OpenAI', models: ['gpt-5'] },
    { slug: 'deepinfra', name: 'DeepInfra', models: [] },
    { slug: 'custom:lab', name: 'Lab', models: ['qwen3'] }
  ]

  it('is one word of the search', () => {
    expect(typedModelId('  deepseek-v4-0528 ')).toBe('deepseek-v4-0528')
    expect(typedModelId('sonnet openrouter')).toBeNull()
    expect(typedModelId('  ')).toBeNull()
  })

  it('is offered on every provider that does not list it, the chat provider first', () => {
    expect(typedModelProviders(providers, 'gpt-5-preview').map(p => p.slug)).toEqual(['openai', 'deepinfra', 'custom:lab'])
    expect(typedModelProviders(providers, 'gpt-5-preview', 'custom:lab').map(p => p.slug)).toEqual(['custom:lab', 'openai', 'deepinfra'])
    expect(typedModelProviders(providers, 'GPT-5', 'openai').map(p => p.slug)).toEqual(['deepinfra', 'custom:lab'])
  })
})

describe('a provider Hermes’ answer leaves out (desktop#1392)', () => {
  const gemini = { slug: 'gemini', name: 'Gemini', models: ['gemini-4-hydrogen'] }
  const plugin = 'antigravity-subscription-directsdk'

  it('gets a one-model row for the model the chat runs on, first in the list', () => {
    const merged = providersIncludingCurrent([gemini], ' gemini-3.8-flash-high ', ` ${plugin} `)
    const added = { slug: plugin, name: plugin, models: ['gemini-3.8-flash-high'], is_current: true }
    expect(merged).toEqual([added, gemini])
    expect(groupModels(merged, 'flash')).toEqual([{ slug: plugin, name: plugin, models: ['gemini-3.8-flash-high'] }])
    // Nothing listed yet still gives the chat's model its row.
    expect(providersIncludingCurrent([], 'gemini-3.8-flash-high', plugin)).toEqual([added])
  })

  it('seeds an empty row, found by slug, name or alias, and keeps what Hermes said about it', () => {
    const skeleton = { slug: plugin, name: 'Antigravity Subscription DirectSDK', aliases: ['antigravity-direct'], models: [], is_current: true }
    const rows = [skeleton]
    const seeded = providersIncludingCurrent(rows, 'gemini-3.8-flash', ' Antigravity-Direct ')
    expect(seeded).toEqual([{ ...skeleton, models: ['gemini-3.8-flash'] }])
    expect(skeleton.models).toEqual([])
    expect(providersIncludingCurrent([skeleton], 'gemini-3.8-flash', 'Antigravity Subscription DirectSDK')[0]?.models).toEqual(['gemini-3.8-flash'])
  })

  it('leaves a populated row that lacks the model as Hermes filtered it', () => {
    const rows = [gemini]
    expect(providersIncludingCurrent(rows, 'gemini-4-neon', 'Gemini ')).toBe(rows)
  })

  it('finds a row by its slug, display name or alias, in any case', () => {
    const row = { slug: plugin, name: 'Antigravity Subscription DirectSDK', aliases: ['antigravity-direct'], models: [] }
    expect(listedProviderRow([row], ' ANTIGRAVITY-DIRECT ')).toBe(row)
    expect(listedProviderRow([row], 'antigravity_subscription_directsdk')).toBeUndefined()
    expect(listedProviderRow([row], '')).toBeUndefined()
    expect(listedProviderRow([row], undefined)).toBeUndefined()
    // The row with that slug comes before one it's an alias of.
    const own = { slug: 'antigravity-direct', name: 'Antigravity Direct', models: [] }
    expect(listedProviderRow([row, own], 'antigravity-direct')).toBe(own)
  })

  it('adds nothing without a usable selection, or for a bare custom provider', () => {
    const rows = [{ slug: 'custom:relay', name: 'Relay', models: [] }]
    expect(providersIncludingCurrent(rows, 'm', '')).toBe(rows)
    expect(providersIncludingCurrent(rows, ' ', plugin)).toBe(rows)
    expect(providersIncludingCurrent(rows, 'm', ' Custom ')).toBe(rows)
    expect(providersIncludingCurrent(rows, undefined, null)).toBe(rows)
  })
})

describe('the reasoning levels a model takes', () => {
  // A `model.options` row as Hermes 1.1 sends a llama.cpp endpoint's.
  const gufo = {
    slug: 'gufo',
    name: 'Gufo',
    aliases: ['custom:gufo', 'gufo'],
    models: ['Qwen4-35B-A3B', 'gemma', 'deepseek-local', 'always-thinks', 'own-words'],
    capabilities: {
      'Qwen4-35B-A3B': { reasoning_efforts: ['none', 'low', 'medium', 'max'] },
      gemma: { reasoning_efforts: ['none'] },
      'deepseek-local': {},
      'always-thinks': { can_disable_reasoning: false },
      'own-words': { reasoning_efforts: ['deep'], can_disable_reasoning: false }
    }
  }
  const noOff = REASONING_LEVELS.filter(level => level !== 'none')

  it('are the ones it declares, in the ladder’s order', () => {
    expect(offeredLevels(REASONING_LEVELS, gufo, 'Qwen4-35B-A3B')).toEqual(['none', 'low', 'medium', 'max'])
    expect(offeredLevels(REASONING_LEVELS, gufo, ' qwen4-35b-a3b ')).toEqual(['none', 'low', 'medium', 'max'])
    expect(offeredLevels(REASONING_LEVELS, gufo, 'gemma')).toEqual(['none'])
  })

  it('are the full ladder where Hermes says nothing narrower', () => {
    expect(offeredLevels(REASONING_LEVELS, gufo, 'deepseek-local')).toEqual(REASONING_LEVELS)
    expect(offeredLevels(REASONING_LEVELS, gufo, 'typed-by-hand')).toEqual(REASONING_LEVELS)
    expect(offeredLevels(REASONING_LEVELS, { slug: 'old', name: 'Old' }, 'm')).toEqual(REASONING_LEVELS)
    expect(offeredLevels(REASONING_LEVELS, undefined, null)).toEqual(REASONING_LEVELS)
  })

  it('leave Off out on a route that refuses it', () => {
    expect(offeredLevels(REASONING_LEVELS, gufo, 'always-thinks')).toEqual(noOff)
    // Even where it declares only words Conduit doesn't list.
    expect(offeredLevels(REASONING_LEVELS, gufo, 'own-words')).toEqual(noOff)
  })

  it('narrow a setting’s own levels, never to none', () => {
    expect(offeredLevels(noOff, gufo, 'Qwen4-35B-A3B')).toEqual(['low', 'medium', 'max'])
    expect(offeredLevels(noOff, gufo, 'gemma')).toEqual(noOff)
  })

  it('step from one it doesn’t take to the nearest on that side', () => {
    const levels = ['none', 'low', 'high']
    expect([steppedIndex(levels, 'low', 1), steppedIndex(levels, 'low', -1)]).toEqual([2, 0])
    expect([steppedIndex(levels, 'medium', 1), steppedIndex(levels, 'medium', -1)]).toEqual([2, 1])
    expect(steppedIndex(levels, 'max', -1)).toBe(2)
  })
})
