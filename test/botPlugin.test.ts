import { describe, expect, it } from 'vitest'
import {
  BOT_PLUGIN,
  BOT_PLUGIN_PATH,
  botPluginPath,
  botPluginState,
  newBotStep,
  offersTurnOn,
  turnOnPluginForNewBot
} from '../src/renderer/src/state/botPlugin'
import { STATUS_PATH } from '../src/renderer/src/state/plugin'
import type { PluginStatus } from '../src/renderer/src/state/plugin'

const reported = (capabilities: string[]): PluginStatus => ({
  state: 'reported',
  version: '0.181.0',
  loadedVersion: '0.181.0',
  restartNeeded: false,
  capabilities,
  managedBy: null,
  degraded: []
})

describe('newBotStep', () => {
  it('turns the plugin on wherever the dashboard plugin can, clones included', () => {
    expect(newBotStep(reported([BOT_PLUGIN]), true)).toBe('turnOn')
    expect(newBotStep(reported([BOT_PLUGIN]), false)).toBe('turnOn')
  })
  it('asks a fresh bot to update an older plugin, and says nothing otherwise', () => {
    expect(newBotStep(reported(['session-usage']), true)).toBe('askForUpdate')
    expect(newBotStep(reported(['session-usage']), false)).toBe('nothing')
    expect(newBotStep({ state: 'unknown' }, true)).toBe('nothing')
  })
  it('never asks a host that keeps the plugin itself to update', () => {
    const managed = (managedBy: string): PluginStatus => ({ ...(reported(['session-usage']) as Extract<PluginStatus, { state: 'reported' }>), managedBy })
    expect(newBotStep(managed(''), true)).toBe('nothing')
    expect(newBotStep(managed('Hermes Cloud'), true)).toBe('nothing')
  })
  it('counts a plugin too old to say what it serves as older', () => {
    expect(newBotStep({ state: 'missing' }, true)).toBe('askForUpdate')
    expect(newBotStep({ state: 'missing' }, false)).toBe('nothing')
  })
})

describe('botPluginState', () => {
  it('offers Turn On only for a bot with it off that the dashboard can help', () => {
    expect(offersTurnOn(botPluginState({ on: false, can_turn_on: true }))).toBe(true)
    expect(offersTurnOn(botPluginState({ on: true, can_turn_on: true }))).toBe(false)
    expect(offersTurnOn(botPluginState({ on: false, can_turn_on: false }))).toBe(false)
    expect(offersTurnOn(botPluginState(null))).toBe(false)
    expect(botPluginState({ can_turn_on: true })).toBeNull()
    expect(offersTurnOn(null)).toBe(false)
  })
  it('names the bot and no profile', () => {
    expect(botPluginPath('a&b')).toBe(`${BOT_PLUGIN_PATH}?name=a%26b`)
  })
})

describe('turnOnPluginForNewBot', () => {
  const host = (on: boolean, post: () => unknown, canTurnOn = true, managed = false) => {
    const calls: string[] = []
    const http = async (method: string, path: string) => {
      calls.push(`${method} ${path}`)
      if (path === STATUS_PATH) return { ok: true, capabilities: [BOT_PLUGIN], ...(managed ? { managed: true } : {}) }
      if (method === 'GET') return { on, can_turn_on: canTurnOn }
      return post()
    }
    return { http, calls }
  }
  it('turns it on for a bot that has it off', async () => {
    const { http, calls } = host(false, () => ({ on: true, can_turn_on: true }))
    expect(await turnOnPluginForNewBot(http, 'furina', true)).toBeNull()
    expect(calls).toEqual([`GET ${STATUS_PATH}`, `GET ${botPluginPath('furina')}`, `POST ${BOT_PLUGIN_PATH}`])
  })
  it('tells a fresh bot to update a plugin too old to have the status route, and a clone nothing', async () => {
    const calls: string[] = []
    const http = async (method: string, path: string) => {
      calls.push(`${method} ${path}`)
      throw Object.assign(new Error('Not Found'), { code: 404 })
    }
    expect(await turnOnPluginForNewBot(http, 'furina', true)).toMatch(/Update the plugin/)
    expect(await turnOnPluginForNewBot(http, 'furina', false)).toBeNull()
    expect(calls).toEqual([`GET ${STATUS_PATH}`, `GET ${STATUS_PATH}`])
  })
  it('says nothing when the status read fails otherwise', async () => {
    const http = async () => {
      throw new Error('offline')
    }
    expect(await turnOnPluginForNewBot(http, 'furina', true)).toBeNull()
  })
  it('leaves a bot that has it already', async () => {
    const { http, calls } = host(true, () => ({}))
    expect(await turnOnPluginForNewBot(http, 'furina', false)).toBeNull()
    expect(calls).not.toContain(`POST ${BOT_PLUGIN_PATH}`)
  })
  it('says why when Hermes refuses', async () => {
    const { http } = host(false, () => {
      throw new Error('Hermes refused to turn the plugin on: recalled')
    })
    expect(await turnOnPluginForNewBot(http, 'furina', true)).toBe(
      "The CollaborativeIA plugin wasn't turned on for this agent: Hermes refused to turn the plugin on: recalled Edit the agent to try again."
    )
  })
  it("gives the host steps where the dashboard can't turn it on", async () => {
    const fresh = host(false, () => ({}), false)
    expect(await turnOnPluginForNewBot(fresh.http, 'furina', true)).toContain('“furina” profile')
    expect(fresh.calls).not.toContain(`POST ${BOT_PLUGIN_PATH}`)
    const clone = host(false, () => ({}), false)
    expect(await turnOnPluginForNewBot(clone.http, 'furina', false)).toContain('“furina” profile')
  })
  it("passes on a managed host's own reason, never the config.yaml steps", async () => {
    const managed = host(
      false,
      () => {
        throw new Error("The host manages the CollaborativeIA plugin, so it can't be turned on for profiles from Conduit")
      },
      false,
      true
    )
    const warning = await turnOnPluginForNewBot(managed.http, 'furina', true)
    expect(warning).toContain('The host manages the CollaborativeIA plugin')
    expect(warning).not.toContain('config.yaml')
    expect(managed.calls).toContain(`POST ${BOT_PLUGIN_PATH}`)
  })
})
