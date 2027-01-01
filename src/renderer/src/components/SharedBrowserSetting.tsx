import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { LinksOpenIn } from '@shared/ipc'
import { browserKey, type BotGuard, type GuardKind, type GuardLevel, type SigninsCopied, type SigninSource } from '@shared/sharedBrowser'
import { callsReadPages, setCallsReadPages } from '../state/callBrowser'
import { useBrowserOpens, writeBrowserOpens } from '../state/browserButton'
import { ask } from '../state/dialogs'
import { finishCopying, noSigninSourceNote, noteCopied, signinsCopiedNote, startCopying, type CopiedNotes } from '../state/browserSignins'
import { Select } from './Select'
import { ScopeNote } from './SettingsScope'

/** What a kind of held press is called in the list of what's always allowed. */
export function guardKindName(kind: GuardKind): string {
  return kind === 'spend' ? t('Buying') : kind === 'send' ? t('Sending and posting') : kind === 'delete' ? t('Deleting and cancelling') : t('Any press')
}

/**
 * Settings › Browser & this computer › Browser: each bot's guard in the browser it shares with the
 * user (main/sharedBrowserGuard.ts). A bot's press that buys, sends or
 * deletes waits for the user's OK on a card (Eric, 2026-11-29: enforced, with
 * the user able to override); here they pick what's asked about, take back an
 * "always allow", and clear a bot's browsing data. Kept per dashboard and
 * bot, as each bot's browser is. Above them, for the whole app: which
 * browser a link in a chat opens in (desktop#882), and whether a voice
 * call may read a page aloud (state/callBrowser.ts).
 */
export function SharedBrowserSetting({ bots, host }: { bots: readonly { name: string; title: string }[]; host: string }) {
  const [picked, setPicked] = useState('')
  const bot = bots.find(each => each.name === picked) ?? bots[0]
  const key = host && bot ? browserKey(host, bot.name) : null
  const [guard, setGuard] = useState<BotGuard | null>(null)
  const [cleared, setCleared] = useState<string | null>(null)
  // The user's own browsers on this computer, and what copying one's sign-ins into this bot's browser did (desktop#1143).
  const [sources, setSources] = useState<SigninSource[] | null>(null)
  const [source, setSource] = useState('')
  // The bots whose sign-ins are being copied: another bot picked meanwhile can still copy its own, and one only once.
  const [copying, setCopying] = useState<ReadonlySet<string>>(() => new Set())
  // What each bot's last copy said, by browser key: one that finishes late can't take another's note (desktop#1162).
  const [copied, setCopied] = useState<CopiedNotes>({})
  useEffect(() => {
    let current = true
    void window.conduit.browser.signinSources().then(found => current && setSources(found), () => current && setSources([]))
    return () => {
      current = false
    }
  }, [])
  // Where a link in a chat opens: one choice for the app, not a bot's.
  const [links, setLinks] = useState<LinksOpenIn>('computer')
  useEffect(() => {
    let current = true
    void window.conduit.linksOpenIn().then(where => current && setLinks(where), () => undefined)
    return () => {
      current = false
    }
  }, [])
  // Whether a call's voice may read a page aloud: the app's choice too, off until switched on (callBrowser.ts).
  const [callsRead, setCallsRead] = useState(callsReadPages)
  // Where the chat header's Browser button opens it: the app's choice too, beside the chat until changed (desktop issue 1155).
  const browserOpens = useBrowserOpens()
  const pickLinks = (where: string) => void window.conduit.setLinksOpenIn(where === 'conduit' ? 'conduit' : 'computer').then(setLinks, () => undefined)
  useEffect(() => {
    setGuard(null)
    setCleared(null)
    if (!key) return
    let current = true
    void window.conduit.browser
      .guard(key)
      .then(read => current && setGuard(read))
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [key])
  const linksRow = (
    <>
      <dt data-setting="browser.links">{t('Open links in')}</dt>
      <dd>
        <Select value={links} onChange={pickLinks} aria-label={t('Open links in')}>
          <option value="computer">{t('Default browser')}</option>
          <option value="conduit">{t('CollaborativeIA’s browser')}</option>
        </Select>
        <p className="meta">{t('Where a link in a chat opens when you click it. A right-click on a link offers both.')}</p>
      </dd>
      <dt data-setting="browser.button">{t('Browser button opens')}</dt>
      <dd>
        <Select value={browserOpens} onChange={where => writeBrowserOpens(where === 'window' ? 'window' : 'beside')} aria-label={t('Browser button opens')}>
          <option value="beside">{t('Beside the chat')}</option>
          <option value="window">{t('Its own window')}</option>
        </Select>
        <p className="meta">{t('Where the globe at the top of a chat opens the agent’s browser. The side panel’s Browser tab is there either way.')}</p>
      </dd>
      <dt data-setting="browser.calls">{t('Voice calls')}</dt>
      <dd>
        <label className="toggle">
          <input
            type="checkbox" role="switch"
            checked={callsRead}
            onChange={e => {
              setCallsRead(e.target.checked)
              setCallsReadPages(e.target.checked)
            }}
          />
          {t('Read pages aloud')}
        </label>
        <p className="meta">
          {t('In a call, the voice is told which page is showing here, and can open a page, scroll it and go back on its own. With this on, it can also read the page to you: the page’s text then goes to the company that runs the call’s voice. Applies to the next call.')}
        </p>
      </dd>
    </>
  )
  // The app's own choice shows whether or not a bot's rows can: before the bots are read, and on a dashboard that lists none.
  if (!key || !bot)
    return (
      <section className="settings-group">
        <h2>{t('Browser')}</h2>
        <dl className="settings-card browser-setting">{linksRow}</dl>
      </section>
    )
  const name = bot.title || bot.name
  const setLevel = (level: string) => void window.conduit.browser.setGuardLevel(key, level as GuardLevel).then(setGuard).catch(() => undefined)
  const forget = (site: string, kind: GuardKind) => void window.conduit.browser.forgetAllowance(key, site, kind).then(setGuard).catch(() => undefined)
  // A browser that locks its sign-ins to itself is named in the caption, never offered (desktop#1143).
  const offered = sources?.filter(each => !each.locked) ?? null
  const from = offered?.find(each => each.id === source) ?? offered?.[0]
  const copySignins = async () => {
    if (!from || copying.has(key)) return
    setCopying(current => startCopying(current, key))
    const result = await window.conduit.browser.copySignins(key, from.id).catch((): SigninsCopied => ({ ok: false, failure: 'failed' }))
    setCopying(current => finishCopying(current, key))
    setCopied(current => noteCopied(current, key, signinsCopiedNote(result, from.name, name)))
  }
  const clear = async () => {
    if (!(await ask(`${t('Clear {agent}’s browsing data?', { agent: name })}\n\n${t('This closes its tabs and signs its browser out of every site.')}`, { confirm: t('Clear'), destructive: true }))) return
    await window.conduit.browser.clear(key).catch(() => undefined)
    setCleared(key)
  }
  return (
    <section className="settings-group">
      <h2>{t('Browser')}</h2>
      <dl className="settings-card browser-setting">
        {linksRow}
        {bots.length > 1 && (
          <>
            <dt data-setting="browser.bot">{t('Agent')}</dt>
            <dd>
              <Select value={bot.name} onChange={setPicked} aria-label={t('Agent')}>
                {bots.map(each => (
                  <option key={each.name} value={each.name}>
                    {each.title || each.name}
                  </option>
                ))}
              </Select>
              <p className="meta">{t('Each agent has a browser of its own: its tabs, its sign-ins, and what it may do there without asking.')}</p>
            </dd>
          </>
        )}
        <dt data-setting="browser.guard">{t('Ask before the agent presses')}</dt>
        <dd>
          <ScopeNote setting="browser.guard" name={bot.title || bot.name} />
          <Select value={guard?.level ?? 'ask'} onChange={setLevel} disabled={!guard} aria-label={t('Ask before the agent presses')}>
            <option value="ask">{t('What buys, sends or deletes')}</option>
            <option value="every">{t('Everything')}</option>
            <option value="never">{t('Nothing (never ask)')}</option>
          </Select>
          <p className="meta">
            {guard?.level === 'never'
              ? t('{agent} can buy, send and delete in its browser without asking you.', { agent: name })
              : t('A press that’s held waits for your OK on a card in the chat, and nothing is pressed until you answer. Your own clicks are never held.')}
          </p>
        </dd>
        <dt data-setting="browser.allowed">{t('Always allowed')}</dt>
        <dd>
          <ScopeNote setting="browser.allowed" name={bot.title || bot.name} />
          {guard?.always.length ? (
            <ul className="browser-allowed">
              {guard.always.map(allowed => (
                <li key={`${allowed.site} ${allowed.kind}`}>
                  <span className="selectable">{allowed.site}</span>
                  <span className="meta">{guardKindName(allowed.kind)}</span>
                  <button className="secondary" onClick={() => forget(allowed.site, allowed.kind)} aria-label={t('Remove {name}', { name: `${allowed.site}, ${guardKindName(allowed.kind)}` })}>
                    {t('Remove')}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="meta">{t('Nothing yet. “Always allow” on a card adds its site here.')}</p>
          )}
          {guard?.level === 'every' && guard.always.length > 0 && <p className="meta">{t('Not used while the agent asks before everything.')}</p>}
        </dd>
        <dt data-setting="browser.signins">{t('Sign-ins from your browser')}</dt>
        <dd>
          <ScopeNote setting="browser.signins" name={bot.title || bot.name} />
          {offered?.length ? (
            <div className="browser-signins">
              {offered.length > 1 && (
                <Select value={from?.id ?? ''} onChange={setSource} aria-label={t('Sign-ins from your browser')}>
                  {offered.map(each => (
                    <option key={each.id} value={each.id}>
                      {each.name}
                    </option>
                  ))}
                </Select>
              )}
              <button className="secondary" disabled={copying.has(key)} onClick={() => void copySignins()}>
                {copying.has(key) ? t('Copying…') : from && offered.length === 1 ? t('Copy Sign-Ins from {browser}', { browser: from.name }) : t('Copy Sign-Ins')}
              </button>
            </div>
          ) : null}
          <p className="meta">
            {copied[key] ??
              (sources && !offered?.length
                ? noSigninSourceNote(sources.filter(each => each.locked), name)
                : t('Signs {agent}’s browser in where you’re signed in in your own browser, passkey and Google sign-ins included. Your passwords stay there. Copy again for newer sign-ins.', { agent: name }))}
          </p>
        </dd>
        <dt data-setting="browser.data">{t('Browsing data')}</dt>
        <dd>
          <ScopeNote setting="browser.data" name={bot.title || bot.name} />
          <button className="secondary danger" onClick={() => void clear()}>{t('Clear Browsing Data…')}</button>
          <p className="meta">{cleared === key ? t('Cleared.') : t('Closes {agent}’s tabs and signs its browser out of every site.', { agent: name })}</p>
        </dd>
      </dl>
    </section>
  )
}
