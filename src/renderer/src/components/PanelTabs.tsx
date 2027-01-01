import { t } from '@shared/i18n'
import type { WorkSnapshot } from '../state/work'

import type { PanelTab } from '../state/botPanelTab'

export type { PanelTab }

/** The count a bot's work shows, as its status's colour: needs you orange, then ready green, then working blue, then waiting grey. */
export function workCount(snapshot: WorkSnapshot | null | undefined): { tone: 'needs' | 'ready' | 'working' | 'waiting'; count: number; label: string } | null {
  if (!snapshot) return null
  if (snapshot.needsYou > 0) return { tone: 'needs', count: snapshot.needsYou, label: t('{count} needs you', { count: snapshot.needsYou }) }
  if (snapshot.ready > 0) return { tone: 'ready', count: snapshot.ready, label: t('{count} ready', { count: snapshot.ready }) }
  if (snapshot.working > 0) return { tone: 'working', count: snapshot.working, label: t('{count} working', { count: snapshot.working }) }
  const waiting = snapshot.waiting ?? 0
  if (waiting > 0) return { tone: 'waiting', count: waiting, label: t('{count} waiting', { count: waiting }) }
  return null
}

export function panelTabTitle(tab: PanelTab, paneTitles?: Readonly<Record<string, string>>): string {
  if (tab.startsWith('pane:')) return paneTitles?.[tab] ?? tab.slice(5)
  return tab === 'work' ? t('Work') : tab === 'chat' ? t('In This Chat') : tab === 'files' ? t('Files') : tab === 'studio' ? t('Studio') : t('Browser')
}

/**
 * The tabs atop the side panel (Eric, 2026-11-20, option C, softer): the
 * bot's Work, In This Chat and the chat's Files, where the chat has them,
 * and the bot's Browser (Eric, 2026-11-29), then a Hermes Desktop plugin's
 * panes, named by `paneTitles`.
 * The header keeps one button that shows or hides the panel.
 */
export function PanelTabs({ tabs, shown, onPick, work, paneTitles }: { tabs: PanelTab[]; shown: PanelTab; onPick: (tab: PanelTab) => void; work?: WorkSnapshot | null; paneTitles?: Readonly<Record<string, string>> }) {
  const count = workCount(work)
  return (
    <div className="panel-tabs" role="tablist" aria-label={t('Side panel')}>
      {tabs.map(tab => (
        <button key={tab} className={`panel-tab${tab === shown ? ' on' : ''}`} role="tab" aria-selected={tab === shown} onClick={() => onPick(tab)}>
          {panelTabTitle(tab, paneTitles)}
          {tab === 'work' && count ? (
            <span className={`panel-tab-count ${count.tone}`} aria-label={count.label}>
              {count.count}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  )
}
