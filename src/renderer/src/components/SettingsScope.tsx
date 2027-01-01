import { createContext, useContext } from 'react'
import { t } from '@shared/i18n'
import type { SettingsPage } from '../state/settingsIndex'
import { isMixed, PAGE_SCOPES, scopeDetail, scopeLabel, SETTING_SCOPES, type SettingScope } from '../state/settingsScope'

/** The name of the profile Settings is on. A page that picks its own profile passes that one's. */
export const SettingsProfileName = createContext('')

/** Who a setting is for, in a line. */
export function ScopeLabel({ scope, name }: { scope: SettingScope; name?: string }) {
  const current = useContext(SettingsProfileName)
  return <p className="setting-scope">{scopeLabel(scope, name ?? current)}</p>
}

/** Under a page's title: who its settings are for and where they're kept. */
export function PageScope({ page, name }: { page: Exclude<SettingsPage, 'main'>; name?: string }) {
  const scope = PAGE_SCOPES[page]
  if (!scope) return null
  return (
    <div className="page-scope" data-page-scope={page}>
      <ScopeLabel scope={scope} name={name} />
      <p className="meta">
        {scopeDetail(scope)}
        {isMixed(page) ? ` ${t('Settings that differ say so.')}` : null}
      </p>
    </div>
  )
}

/** Beside a setting that isn't for what its page is, by its entry in settingsIndex.ts; `scope` where what's picked moves it. */
export function ScopeNote({ setting, name, scope = SETTING_SCOPES[setting] }: { setting: string; name?: string; scope?: SettingScope }) {
  return scope ? <ScopeLabel scope={scope} name={name} /> : null
}
