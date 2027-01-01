import { afterEach, describe, expect, it, vi } from 'vitest'
import { t } from '../src/shared/i18n'
import {
  $petLines,
  TOP_BAND,
  petPoint,
  petRow,
  petStateFor,
  placeOf,
  rankedPets,
  readPet,
  petKey,
  forgetPets,
  heldPet,
  $petsAsPictures,
  petPictureOn,
  showPetsAsPictures,
  $petBubble,
  DEFAULT_PET_BUBBLE,
  PET_BUBBLES,
  followPetBubble,
  petBubbleFrom,
  setPetBubble,
  type PetInfo
} from '../src/renderer/src/state/pets'
import { keptLarge, memoryLargeStore, setLargeStore } from '../src/renderer/src/state/keptLarge'
import { setKeptAnswersHost } from '../src/renderer/src/state/keptAnswers'
import { PET_LINE_MAX, petText, pluginPet } from '../src/renderer/src/plugins/pet'

describe('a pet’s pose', () => {
  it('goes in Hermes’ order: failed, done, waiting on you, a step, thinking, idle', () => {
    expect(petStateFor({ failed: true, done: true, needsYou: true, running: true })).toBe('failed')
    expect(petStateFor({ done: true, needsYou: true })).toBe('wave')
    expect(petStateFor({ needsYou: true, running: true })).toBe('waiting')
    expect(petStateFor({ running: true, doing: t('Thinking…') })).toBe('review')
    expect(petStateFor({ running: true, doing: t('Running a command') })).toBe('run')
    expect(petStateFor({ running: true })).toBe('run')
    expect(petStateFor({})).toBe('idle')
  })

  it('plays idle where the sheet has no frames for the pose (an older 8-row sheet has no waiting)', () => {
    const info: PetInfo = { enabled: true, stateRows: ['idle', 'running-right', 'running-left', 'waving', 'jumping', 'failed', 'running', 'review'], framesByState: { idle: 6, run: 8, wave: 4 } }
    expect(petRow(info, 'waiting')).toEqual({ row: 0, frames: 6 })
    expect(petRow(info, 'run')).toEqual({ row: 6, frames: 8 })
    expect(petRow(info, 'wave')).toEqual({ row: 3, frames: 4 })
  })
})

describe('where the floating pet sits', () => {
  const window = { width: 1200, height: 800 }
  const pet = { width: 64, height: 69 }

  it('starts at the bottom right, below the title bar', () => {
    const at = petPoint(null, window, pet)
    expect(at.x).toBe(window.width - pet.width - 8)
    expect(at.y).toBeGreaterThan(TOP_BAND)
    expect(at.y + pet.height).toBeLessThanOrEqual(window.height)
  })

  it('keeps its corner as the window changes size, wholly on screen', () => {
    const place = placeOf({ x: 1200 - 64 - 8, y: 44 }, window, pet)
    expect(petPoint(place, { width: 600, height: 400 }, pet)).toEqual({ x: 600 - 64 - 8, y: TOP_BAND })
  })

  it('never goes under the title bar, even in a window too short for it', () => {
    expect(petPoint({ x: 0, y: 0 }, { width: 300, height: 60 }, pet).y).toBe(TOP_BAND)
  })

  it('round-trips a drop', () => {
    const point = { x: 300, y: 200 }
    expect(petPoint(placeOf(point, window, pet), window, pet)).toEqual(point)
  })
})

describe('the gallery', () => {
  const gallery = {
    enabled: true,
    active: 'boba',
    pets: [
      { slug: 'zed', displayName: 'Zed', installed: false },
      { slug: 'cat', displayName: 'Cat', installed: false, curated: true },
      { slug: 'ant', displayName: 'Ant', installed: true },
      { slug: 'boba', displayName: 'Boba', installed: true }
    ]
  }
  it('opens on the bot’s pet, its installed ones and Hermes’ picks', () => {
    expect(rankedPets(gallery, '').map(p => p.slug)).toEqual(['boba', 'ant', 'cat', 'zed'])
  })
  it('finds a pet by name or slug, capped until a search narrows it', () => {
    expect(rankedPets(gallery, 'ZE').map(p => p.slug)).toEqual(['zed'])
    expect(rankedPets(gallery, '', 2)).toHaveLength(2)
  })
})

describe('reading a bot’s pet', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('asks for the sheet only when its revision isn’t the one held', async () => {
    const calls: string[] = []
    const answers: Record<string, unknown> = {
      'pet.info.meta': { enabled: true, slug: 'boba', spritesheetRevision: 'r1', scale: 0.33 },
      'pet.info': { enabled: true, slug: 'boba', spritesheetRevision: 'r1', spritesheetBase64: 'AAAA', scale: 0.33 }
    }
    vi.stubGlobal('window', {
      conduit: {
        rpcOutcome: async (method: string, params: Record<string, unknown>) => {
          calls.push(`${method} ${params.profile}`)
          return { ok: true, result: answers[method] }
        }
      }
    })
    const key = petKey(undefined, 'Furina')
    await readPet(key)
    await readPet(key)
    expect(calls).toEqual(['pet.info.meta furina', 'pet.info furina', 'pet.info.meta furina'])
  })

  it('reads another dashboard’s bot’s pet through that dashboard’s kept connection', async () => {
    const calls: string[] = []
    vi.stubGlobal('window', {
      conduit: {
        rpcOutcome: async () => {
          throw new Error('asked the dashboard on screen')
        },
        keptRpc: async (host: string, method: string, params: Record<string, unknown>) => {
          calls.push(`${host} ${method} ${params.profile}`)
          return { ok: true, result: { enabled: true, slug: 'moss', spritesheetRevision: 'r2', spritesheetBase64: 'AAAA' } }
        }
      }
    })
    const key = petKey('https://far.example', 'Furina')
    await readPet(key)
    expect(calls[0]).toBe('https://far.example pet.info.meta furina')
    expect(heldPet(key)).toMatchObject({ slug: 'moss' })
  })

  it('draws the sheet kept on disk at the next launch, and downloads it again only once it changed', async () => {
    setLargeStore(memoryLargeStore())
    setKeptAnswersHost('https://hermes.example')
    const calls: Record<string, unknown>[] = []
    let revision = 'r1'
    let meta: () => Promise<void> = async () => {}
    vi.stubGlobal('window', {
      conduit: {
        rpcOutcome: async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, ...params })
          if (method === 'pet.info.meta') await meta()
          return { ok: true, result: { enabled: true, slug: 'boba', spritesheetRevision: revision, ...(method === 'pet.info' ? { spritesheetBase64: `sheet ${revision}` } : {}) } }
        }
      }
    })
    const key = petKey(undefined, 'Raiden')
    try {
      await readPet(key)
      expect(calls.map(c => c.method)).toEqual(['pet.info.meta', 'pet.info'])
      // The next launch: nothing in memory, and the kept sheet shows before Hermes answers.
      forgetPets()
      calls.length = 0
      let answer: () => void = () => {}
      meta = () => new Promise(resolve => (answer = resolve))
      const read = readPet(key)
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      expect(heldPet(key)).toMatchObject({ spritesheetBase64: 'sheet r1' })
      answer()
      await read
      expect(calls.map(c => c.method)).toEqual(['pet.info.meta'])
      // Another pet picked meanwhile.
      forgetPets()
      meta = async () => {}
      revision = 'r2'
      calls.length = 0
      await readPet(key)
      expect(calls).toEqual([
        { method: 'pet.info.meta', profile: 'raiden' },
        { method: 'pet.info', profile: 'raiden', knownRevision: 'r1' }
      ])
      expect(heldPet(key)).toMatchObject({ spritesheetBase64: 'sheet r2' })
      expect(await keptLarge('pet.info?profile=raiden')).toMatchObject({ spritesheetRevision: 'r2' })
    } finally {
      setKeptAnswersHost('')
      setLargeStore(null)
    }
  })

  it('drops an answer from before a dashboard switch, and the next look asks the new one', async () => {
    let answer: (value: unknown) => void = () => {}
    const calls: string[] = []
    vi.stubGlobal('window', {
      conduit: {
        rpcOutcome: (method: string) => {
          calls.push(method)
          if (calls.length === 1) return new Promise(resolve => (answer = resolve))
          return Promise.resolve({ ok: true, result: { enabled: false } })
        }
      }
    })
    const key = petKey(undefined, 'Nahida')
    const old = readPet(key)
    forgetPets('')
    const fresh = readPet(key)
    expect(fresh).not.toBe(old)
    await fresh
    answer({ ok: true, result: { enabled: true, slug: 'old', spritesheetRevision: 'r1' } })
    await old
    expect(heldPet(key)).toEqual({ enabled: false })
  })
})

describe('a plugin’s line on the pet (ctx.pet)', () => {
  afterEach(() => $petLines.set([]))

  it('is plain text on one line, cut at 120 characters', () => {
    expect(petText('a‮b\n\tc  d')).toBe('a b c d')
    expect(petText('x'.repeat(200))).toHaveLength(PET_LINE_MAX)
  })

  it('keeps three lines a plugin, the oldest going, and its name over them', () => {
    const disposers: (() => void)[] = []
    const pet = pluginPet('wallet', 'Pet Wallet', dispose => {
      disposers.push(dispose)
      return dispose
    })
    for (const id of ['a', 'b', 'c', 'd']) pet.say(`line ${id}`, { id })
    expect($petLines.get().map(l => l.id)).toEqual(['b', 'c', 'd'])
    expect($petLines.get()[0]!.pluginName).toBe('Pet Wallet')
    pet.say('again', { id: 'c' })
    expect($petLines.get().filter(l => l.id === 'c')).toHaveLength(1)
    pet.clear('b')
    expect($petLines.get().map(l => l.id)).toEqual(['d', 'c'])
    disposers.forEach(dispose => dispose())
    expect($petLines.get()).toEqual([])
  })

  it('drops lines past ten in 10 seconds', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pet = pluginPet('chatty', 'Chatty', dispose => dispose)
    for (let i = 0; i < 12; i++) pet.say(`line ${i}`)
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('doesn’t count an empty line against the limit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pet = pluginPet('quiet', 'Quiet', dispose => dispose)
    for (let i = 0; i < 12; i++) pet.say('   ')
    pet.say('still heard')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('pets as bots’ pictures', () => {
  it('is off until turned on', () => {
    expect($petsAsPictures.get()).toBe(false)
    showPetsAsPictures(true)
    expect($petsAsPictures.get()).toBe(true)
    showPetsAsPictures(false)
    expect($petsAsPictures.get()).toBe(false)
  })

  it('stands in only with both switches on', () => {
    expect(petPictureOn(true, true)).toBe(true)
    expect(petPictureOn(true, false)).toBe(false)
    expect(petPictureOn(false, true)).toBe(false)
  })
})

describe('speech bubble look', () => {
  afterEach(() => setPetBubble(DEFAULT_PET_BUBBLE))

  it('starts on Comic and reads only the looks it knows', () => {
    expect(DEFAULT_PET_BUBBLE).toBe('comic')
    expect(PET_BUBBLES).toEqual(['plain', 'comic', 'cloud', 'pixel', 'candy'])
    expect(petBubbleFrom(null)).toBe('comic')
    expect(petBubbleFrom('pixel')).toBe('pixel')
    expect(petBubbleFrom('plain')).toBe('plain')
    expect(petBubbleFrom('sparkly')).toBe('comic')
  })

  it('follows a look picked in another window, and only that key', () => {
    followPetBubble({ key: 'conduit.pets.bubble', newValue: 'pixel' })
    expect($petBubble.get()).toBe('pixel')
    followPetBubble({ key: 'conduit.pets.size', newValue: 'candy' })
    expect($petBubble.get()).toBe('pixel')
    followPetBubble({ key: 'conduit.pets.bubble', newValue: null })
    expect($petBubble.get()).toBe('comic')
  })

  it('goes back to the default look when another window clears storage', () => {
    followPetBubble({ key: 'conduit.pets.bubble', newValue: 'cloud' })
    followPetBubble({ key: null, newValue: null })
    expect($petBubble.get()).toBe('comic')
  })

  it('keeps a picked look', () => {
    setPetBubble('cloud')
    expect($petBubble.get()).toBe('cloud')
  })
})
