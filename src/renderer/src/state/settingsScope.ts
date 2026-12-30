/**
 * What a setting affects and where it's kept (hermes-conduit issue 5553; its
 * feature map's Settings scope), after the phone's SettingsScope.swift: said
 * under a page's title, on a section or row that differs from its page, and
 * on a search result. The desktop has no Sync across devices, so its own
 * settings are this computer's alone.
 *
 * test/settingsScope.test.ts fails on a page with no answer, on an entry
 * settingsIndex.ts doesn't have, and on one that doesn't say its own.
 */
import { t } from '../../../shared/i18n'
import type { IndexedSetting, SettingsPage } from './settingsIndex'
import { speechOutput } from './speechOutput'

/** The profile in use, on Hermes · every profile, on Hermes · this computer · the profile in use, on this computer. */
export type SettingScope = 'profile' | 'host' | 'computer' | 'profileComputer'

/** Each page's scope; null for one that sets nothing. */
export const PAGE_SCOPES: Record<Exclude<SettingsPage, 'main'>, SettingScope | null> = {
  chat: 'computer',
  voice: 'computer',
  calls: 'profile',
  keys: 'computer',
  models: 'profile',
  memory: 'profile',
  capabilities: 'profile',
  workspace: 'profile',
  vault: 'profile',
  advanced: 'profile',
  pulse: 'host',
  browser: 'computer',
  multiplayer: 'host',
  directory: 'host',
  appearance: 'computer',
  notifications: 'computer',
  windows: 'computer',
  updates: 'computer',
  connection: 'computer',
  plugin: 'host',
  usage: null,
  help: null,
  iphone: null
}

/** The settings that aren't for what their page is, by their entry in settingsIndex.ts. */
export const SETTING_SCOPES: Record<string, SettingScope> = {
  'voice.listensWith': 'profile',
  'voice.speaksWith': 'profile',
  'voice.readAloudVoice': 'profile',
  'voice.dictationWords': 'host',
  'voice.wake': 'profileComputer',
  'workspace.terminals': 'host',
  'memory.pauseDelegation': 'host',
  'pulse.doIt': 'computer',
  'browser.guard': 'profileComputer',
  'browser.allowed': 'profileComputer',
  'browser.signins': 'profileComputer',
  'browser.data': 'profileComputer',
  'multiplayer.sharedWithYou': 'computer',
  'appearance.openOn': 'host',
  'appearance.groupChats': 'host',
  'appearance.pets': 'profile',
  'updates.hermes': 'host',
  'connection.gateway': 'host'
}

/** The pages whose settings aren't all for the same thing: Chat's config rows are the profile's. */
const mixed = new Set<string>(['chat', ...Object.keys(SETTING_SCOPES).map(id => id.split('.')[0]!)])
export const isMixed = (page: SettingsPage): boolean => mixed.has(page)

/**
 * An entry's scope as things stand: `profile` is the one in use, and
 * `dictationShared` whether its Hermes keeps the dictation words. None for a
 * page's own entry when its settings differ, or for one that sets nothing.
 */
export function settingScope(entry: Pick<IndexedSetting, 'id' | 'page'>, now: { profile?: string; dictationShared: boolean }): SettingScope | null {
  // Which bot's browser the page shows: it sets nothing.
  if (entry.id === 'browser.bot') return null
  if (entry.id === 'voice.dictationWords' && !now.dictationShared) return 'computer'
  if (entry.id === 'voice.speaksWith' || entry.id === 'voice.readAloudVoice') return speaksWithScope(now.profile)
  if (entry.page === 'main') return 'profile'
  if (entry.id.startsWith('config.')) return 'profile'
  if (entry.id.startsWith('page.') && isMixed(entry.page)) return null
  return SETTING_SCOPES[entry.id] ?? PAGE_SCOPES[entry.page]
}

/** Speaks with, by what's picked: Hermes' speech is on Hermes, this computer's voices and a speech server are kept here per profile. */
export const speaksWithScope = (profile?: string): SettingScope => (speechOutput(profile) === 'hermes' ? 'profile' : 'profileComputer')

export function scopeLabel(scope: SettingScope, profile: string): string {
  switch (scope) {
    case 'profile':
      return t('This profile · {name}', { name: profile })
    case 'host':
      return t('Every profile on this Hermes')
    case 'computer':
      return t('This computer only')
    case 'profileComputer':
      return t('This profile, on this computer only · {name}', { name: profile })
  }
}

/** Where it's kept, and what switching profiles does to it. */
export function scopeDetail(scope: SettingScope): string {
  switch (scope) {
    case 'profile':
      return t("Kept on your Hermes, so it's the same on all your devices. Each profile has its own.")
    case 'host':
      return t('Kept on your Hermes. It stays the same when you switch profiles.')
    case 'computer':
      return t('Kept on this computer. It stays the same when you switch profiles.')
    case 'profileComputer':
      return t('Kept on this computer. Each profile has its own.')
  }
}
