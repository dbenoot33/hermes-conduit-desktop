import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { useMouseBack } from '../state/mouseBack'
import { botNames, categoryTitle, LEVELS, levelCaption, levelTitle, readPolicy, savePolicy, type CategoryRule, type Level, type Policy } from '../state/botDirectory'
import { Select } from './Select'
import { SettingsBack } from './SettingsBack'
import { PageScope } from './SettingsScope'

const http = (method: string, path: string, body?: unknown) => gateway.http(method as 'GET' | 'POST', path, body)

/**
 * Settings > Bot directory, after the phone's: who may find each category's
 * entries, set once per category. A bot can narrow an entry of its own; only
 * the user widens, here or in a bot's Holds (Edit Bot).
 */
export function BotDirectoryPage({ profile, onBack }: { profile?: string; onBack: () => void }) {
  useMouseBack(onBack)
  const [policy, setPolicy] = useState<Policy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [picking, setPicking] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  // A profile switch while the page is open: the old profile's answer is dropped.
  const generation = useRef(0)

  const load = async () => {
    const mine = ++generation.current
    setError(null)
    try {
      const read = await readPolicy(http, profile)
      if (generation.current === mine) setPolicy(read)
    } catch {
      if (generation.current === mine) setError(t('Couldn’t read the agent directory.'))
    }
  }

  useEffect(() => {
    setPolicy(null)
    setPicking(null)
    void load()
  }, [profile])

  const save = async (rule: CategoryRule, level: Level, bots: string[] = []) => {
    setSaving(rule.category)
    setError(null)
    const mine = generation.current
    try {
      const saved = await savePolicy(http, rule.category, level, bots, profile)
      // Saved for a profile the page has since left: the table drawn now is another's.
      if (generation.current !== mine) return
      setPolicy(current => (current ? { ...current, categories: current.categories.map(c => (c.category === saved.category ? saved : c)) } : current))
      setPicking(null)
    } catch {
      if (generation.current !== mine) return
      setError(t('Couldn’t save that. Try again.'))
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="pset">
      <div className="pulse-head">
        <SettingsBack onBack={onBack} />
        <h1>{t('Agent directory')}</h1>
      </div>
      <PageScope page="directory" />
      <p className="meta">
        {t('Your agents register what they have, keep or can get, so the others know whom to ask. The directory holds titles, short descriptions and where things are, never their contents, and finding an entry gives an agent nothing: it still has to ask the agent that has it. An agent can make one of its entries more private; only you can open one up, here or in an agent’s Holds.'
        )}
      </p>
      <section className="pset-section" data-setting="directory.categories">
        <h2>{t('Who can find what')}</h2>
        {error ? <p className="error-text">{error}</p> : null}
        {!policy ? (
          error ? (
            <button className="secondary" onClick={() => void load()}>
              {t('Try Again')}
            </button>
          ) : (
            <p className="meta">{t('Loading…')}</p>
          )
        ) : (
          policy.categories.map(rule => {
            const title = categoryTitle(rule.category)
            return (
              <div key={rule.category} className="bot-hold-pick">
                <div className="bot-hold-head">
                  <span>
                    {title}
                    {rule.sensitive ? <span className="meta"> · {t('Sensitive')}</span> : null}
                  </span>
                  <Select
                    className="language-select"
                    value={rule.level}
                    aria-label={title}
                    disabled={saving !== null}
                    onChange={value => {
                      if (value === 'selected') {
                        setPicking(rule.category)
                        setPicked(rule.bots)
                      } else void save(rule, value as Level)
                    }}
                  >
                    {LEVELS.map(level => (
                      <option key={level} value={level}>
                        {levelTitle(level)}
                      </option>
                    ))}
                  </Select>
                </div>
                <span className="meta">{rule.level === 'selected' && rule.bots.length ? botNames(rule.bots, policy.bots) : levelCaption(rule.level)}</span>
                {rule.level === 'selected' && picking !== rule.category ? (
                  // The menu doesn't answer a pick of what it already shows, so the list opens from here.
                  <button
                    className="secondary"
                    aria-label={`${t('Change')}: ${title}`}
                    disabled={saving !== null}
                    onClick={() => {
                      setPicking(rule.category)
                      setPicked(rule.bots)
                    }}
                  >
                    {t('Change')}
                  </button>
                ) : null}
                {picking === rule.category ? (
                  <>
                    {policy.bots.map(bot => (
                      <label key={bot.profile} className="bot-hold-check">
                        <input
                          type="checkbox"
                          checked={picked.includes(bot.profile)}
                          onChange={e => setPicked(all => (e.target.checked ? [...all, bot.profile] : all.filter(p => p !== bot.profile)))}
                        />
                        {bot.name}
                      </label>
                    ))}
                    <div className="bot-hold-head">
                      <button className="secondary" onClick={() => setPicking(null)}>
                        {t('Cancel')}
                      </button>
                      <button className="primary" disabled={!picked.length || saving !== null} onClick={() => void save(rule, 'selected', picked)}>
                        {t('Save')}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            )
          })
        )}
      </section>
    </div>
  )
}
