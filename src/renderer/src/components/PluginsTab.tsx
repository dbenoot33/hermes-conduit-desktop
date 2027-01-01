import { answerKeeper, keptAnswer } from '../state/keptAnswers'
import { keptLarge, largeKeeper } from '../state/keptLarge'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway, shownHostHttp, shownHostRpc } from '../gateway'
import { restartMark } from '../state/hostActions'
import {
  browseCatalog,
  CATALOG_PAGE,
  CATALOG_PATH,
  catalogCategories,
  catalogTiers,
  catalogToKeep,
  featured,
  HUB_CACHE_MS,
  HUB_PATH,
  filterCatalog,
  filterInstalled,
  installParams,
  managePlugins,
  parseCatalog,
  parseInstall,
  parseInstalled,
  parseUpdate,
  profileCatalog,
  readCatalog,
  sourceEntry,
  updateAvailable,
  type CatalogPlugin,
  type InstalledPlugin,
  type Tier
} from '../state/plugins'
import { Select } from './Select'
import { scoped } from '../state/capabilities'
import { settingsRow } from '../state/pluginSettings'
import { PluginActionsRow, PluginSettingsForm } from './PluginSettingsForm'
import { ask, tell } from '../state/dialogs'
import { PageLoading } from './PageLoading'
import { PluginRestart } from './PluginRestart'
import { DesktopPluginsSection } from './DesktopPluginsSection'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

function Switch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span />
    </label>
  )
}

const tierTitle = (tier: CatalogPlugin['tier']) => (tier === 'official' ? t('Official') : tier === 'verified' ? t('Verified') : t('Community'))

/**
 * The Plugins tab, after the phone's: the bot's installed plugins with their
 * switch, Update and Remove, then the catalog's plugins it doesn't have yet,
 * each with what it adds and Install: a shelf of featured ones, Browse All
 * with its tier and category, and a search, a page at a time. Every bot
 * manages its own (its profile's plugins).
 */
/** A kept answer read the way Hermes' is, or null when there's none or it no longer parses. */
function keptList<T>(path: string, parse: (raw: unknown) => T): T | null {
  const kept = keptAnswer(path)
  if (kept === undefined) return null
  try {
    return parse(kept)
  } catch {
    return null
  }
}

export function PluginsTab({ profile, query, host, updates = 0, updating = false }: {
  profile: string
  query: string
  host?: string
  /** Goes up with each plugin Check for Updates updated: the lists are read again. */
  updates?: number
  /** Updates from Check for Updates are on their way: a restart would cut them off. */
  updating?: boolean
}) {
  const [installed, setInstalled] = useState<InstalledPlugin[] | null>(null)
  const [catalog, setCatalog] = useState<CatalogPlugin[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [catalogFailed, setCatalogFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  // Changes on their way, another bot's too: the restart is the whole gateway's and would cut them off.
  const [running, setRunning] = useState(0)
  /**
   * The confirm dialog this instance has up for a plugin, if any. A dialog has no focus trap, so
   * behind its backdrop Save Settings is still a Tab stop: held from the click, a removal can't be
   * overtaken by a save it would leave writing to a plugin that's gone (issue 1768). It is the
   * dialog's own entry, not its name: a second Remove drops the first dialog (`confirm` aborts the
   * older ask), and only the hold that dialog took may be let go with it.
   */
  const [askOn, setAskOn] = useState<{ name: string } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  // When a change that waits for the gateway's restart last landed.
  const [changed, setChanged] = useState<number | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // Hermes' own plugin list, for each plugin's settings form; none on a Hermes without it.
  const [manage, setManage] = useState<unknown>(null)
  // Browse All (else the featured shelf), its filters, and how many pages of the list are drawn.
  const [browsing, setBrowsing] = useState(false)
  const [tier, setTier] = useState<Tier | ''>('')
  const [category, setCategory] = useState('')
  const [pages, setPages] = useState(1)

  const generation = useRef(0)
  /**
   * This instance's calls, to the dashboard it was drawn for: once another is shown, main refuses a
   * call pinned to the old one instead of sending it to the new one (issue 1182's rule, the other
   * tabs' `pinned(host)`). Reads and writes alike, since `act` re-reads after a switch.
   */
  const http = useMemo(() => (host ? shownHostHttp(host) : gateway.http), [host])
  const rpc = useMemo(() => (host ? shownHostRpc(host) : (method: string, params: Record<string, unknown>) => gateway.rpc(method, params)), [host])
  /**
   * The confirmation this instance has up, if any. Answering one after the shown dashboard changed
   * would remove, install or update on the dashboard now shown, so the dialog dies with the tab
   * that asked it, as `dialogs.ts` asks of every question (issue 1233).
   */
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [])
  /** `ask`, with this instance's signal: the promise answers false if the tab went away first. */
  const confirm = async (text: string, options: { confirm?: string; destructive?: boolean } = {}) => {
    asking.current?.abort()
    const mine = new AbortController()
    asking.current = mine
    try {
      return await ask(text, { ...options, signal: mine.signal })
    } finally {
      if (asking.current === mine) asking.current = null
    }
  }
  const restartRequest = (method: 'GET' | 'POST', path: string) => http(method, path, method === 'POST' ? {} : undefined, 30_000)
  /** The load whose catalog answer was drawn, so a kept one read later never covers it. */
  const catalogAnswered = useRef(0)
  /**
   * The catalog read still out, shared by the loads that want one: the route can hang for a long
   * time, and every change and settle read would otherwise start another read of the same ~10 MB
   * answer (desktop#1696). The answer goes to whichever load is current when it lands.
   */
  const catalogOut = useRef<Promise<unknown> | null>(null)

  /**
   * The catalog's answer: the one still out if there is one, else a read started now. Two loads in
   * a row therefore share a single read instead of stacking a second one on a hanging route.
   */
  const catalogAnswer = useCallback(() => {
    const out = catalogOut.current
    if (out) return out
    const read = readCatalog((method, path, body, timeout) => http(method, path, body, timeout))
    catalogOut.current = read
    const done = () => {
      if (catalogOut.current === read) catalogOut.current = null
    }
    void read.then(done, done)
    return read
  }, [http])

  /**
   * The bot's own plugins: the dashboard's list, and the gateway's, which names each one's catalog
   * entry and carries its settings. `withCatalog` reads the catalog too: a change to one bot's
   * plugins leaves the catalog as it is while one is drawn, since what each bot has comes from
   * these two. Right after a change only the gateway's list is read: the dashboard's still holds
   * the old answer (HUB_CACHE_MS).
   */
  const load = useCallback(async (withCatalog = true, withHub = true) => {
    // Another profile's answer landing late is dropped, not drawn under this one.
    const mine = ++generation.current
    const current = () => generation.current === mine
    setError(null)
    const keepHub = answerKeeper(scoped(HUB_PATH, profile))
    // The catalog is the same for every profile: kept once per dashboard, trimmed to what the tab
    // draws and in IndexedDB, since it's far past what one localStorage entry holds.
    const keepCatalog = largeKeeper(CATALOG_PATH)
    // Each answer is drawn the moment it lands: the installed list comes from the hub and
    // must not wait on the catalog, which is the slower of the two on a large host
    // (desktop#444).
    const hubRead = !withHub ? Promise.resolve() : http('GET', scoped(HUB_PATH, profile)).then(
      value => {
        if (!current()) return
        try {
          setInstalled(parseInstalled(value))
          keepHub(value)
        } catch {
          setError(t("Couldn't load agent plugins"))
        }
      },
      reason => {
        if (current()) setError(`${t("Couldn't load agent plugins")} ${message(reason)}`)
      }
    )
    const catalogRead = !withCatalog ? Promise.resolve() : catalogAnswer().then(
      value => {
        // A read a newer load replaced says nothing: it would draw over the newer one's answer.
        if (!current()) return
        try {
          setCatalog(parseCatalog(value))
          setCatalogFailed(false)
          catalogAnswered.current = mine
          keepCatalog(catalogToKeep(value))
        } catch {
          if (current()) setCatalogFailed(true)
        }
      },
      // A read a newer load replaced says nothing about the one still out.
      () => {
        if (current()) setCatalogFailed(true)
      }
    )
    const manageRead = rpc('plugins.manage', { action: 'list', profile }).then(
      value => {
        if (current()) setManage(value)
      },
      () => {
        if (current()) setManage(null)
      }
    )
    await Promise.allSettled([hubRead, catalogRead, manageRead])
  }, [profile, http, rpc, catalogAnswer])

  // The load of the profile on screen now: a change that settles after a profile switch reloads that one.
  const latestLoad = useRef(load)
  latestLoad.current = load

  // The catalog drawn now, and the bot on screen now, for answers that land after a switch.
  const catalogShown = useRef(catalog)
  catalogShown.current = catalog
  const shownProfile = useRef(profile)
  shownProfile.current = profile

  useEffect(() => {
    // What the tab listed last time on this dashboard and profile, until Hermes answers again. The
    // last bot's own list, outcome and busy row go: they'd stand in for this one's until it answers.
    setInstalled(keptList(scoped(HUB_PATH, profile), parseInstalled))
    setManage(null)
    setNote(null)
    setBusy(null)
    setAskOn(null)
    setOpen(null)
    const asked = generation.current + 1
    void load()
    // The kept catalog comes from IndexedDB, so it may land after Hermes' answer: it's drawn only
    // while none has come for this load, and not parsed at all over one already drawn (a bot switch).
    if (catalogShown.current) return
    void keptLarge(CATALOG_PATH).then(kept => {
      if (kept === undefined || catalogShown.current || generation.current !== asked || catalogAnswered.current === asked) return
      try {
        const list = parseCatalog(kept)
        setCatalog(current => current ?? list)
      } catch {
        // A kept answer that no longer parses is just not shown.
      }
    })
  }, [load])

  // The dashboard's list read again once its own cache has let go of the change (HUB_CACHE_MS). A
  // bot switch keeps it: it reads whichever bot is shown then, so a quick switch back to the bot the
  // change was made on still gets the list without it. Only leaving the tab drops it.
  const settleRead = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (settleRead.current) clearTimeout(settleRead.current)
      settleRead.current = null
    }
  }, [])

  /**
   * The bot's lists read again after a change, and the catalog too until one answer has been drawn:
   * a kept catalog can be drawn while Hermes' read is still out, and a change then replaces that
   * load, so the catalog is asked again and takes the read still out rather than the kept one.
   */
  const reload = (withHub = true) => latestLoad.current(!catalogShown.current || catalogAnswered.current === 0, withHub)

  /** The dashboard's list once more, when its cache has let go of a change just made. */
  const settle = () => {
    if (settleRead.current) clearTimeout(settleRead.current)
    settleRead.current = setTimeout(() => void reload(), HUB_CACHE_MS)
  }

  const updatesSeen = useRef(updates)
  useEffect(() => {
    if (updatesSeen.current === updates) return
    updatesSeen.current = updates
    void reload(false)
    settle()
  }, [updates])

  /** Whether the bot a change was started on is still the one on screen: its outcome is drawn only there. */
  const stillOn = (asked: string) => shownProfile.current === asked

  /**
   * Runs a change for the bot on screen. `run` is told whether that bot is still shown, since its
   * outcome is drawn only there.
   */
  async function act(name: string, run: (shown: () => boolean) => Promise<void>) {
    const asked = profile
    setBusy(name)
    setRunning(n => n + 1)
    setNote(null)
    let failed = false
    try {
      await run(() => stillOn(asked))
    } catch (e) {
      failed = true
      void tell(message(e))
    } finally {
      setRunning(n => n - 1)
      // After a switch the busy row is the new bot's own (the switch cleared this one's).
      if (stillOn(asked)) setBusy(null)
      // A refused change changed nothing: the dashboard's list is read at once to put back what the
      // switch or the row drew ahead of it. Either way it's read again once its cache has let go of
      // this change or an earlier one (HUB_CACHE_MS).
      if (mounted.current) {
        void reload(failed)
        settle()
      }
    }
  }

  /** A row of Hermes' own list for a plugin, by key, name or folder: the canonical key a switch names. */
  const manageKey = (plugin: InstalledPlugin) => {
    const row = settingsRow(manage, plugin.name, plugin.folder)
    return typeof row?.key === 'string' && row.key ? row.key : plugin.name
  }

  const flip = (plugin: InstalledPlugin, on: boolean) =>
    act(plugin.name, async () => {
      setInstalled(list => list && list.map(p => (p.name === plugin.name ? { ...p, status: on ? 'enabled' : 'disabled' } : p)))
      const answer = (await managePlugins(rpc, profile, 'toggle', { key: manageKey(plugin), enable: on })) as { restart_required?: unknown } | null
      // Turning one off waits for a restart; on loads it live when the gateway can. The restart
      // banner is the gateway's, so it shows whichever bot is on screen by then.
      if (!on || answer?.restart_required === true) setChanged(restartMark())
    })

  const update = (plugin: InstalledPlugin, accept = false) =>
    act(plugin.name, async shown => {
      const outcome = parseUpdate(await managePlugins(rpc, profile, 'update', { name: plugin.folder, ...(accept ? { accept_capabilities: true } : {}) }))
      if (outcome.kind === 'consent') {
        // Approved after another bot came on screen: nothing is sent for the one no longer shown.
        if ((await confirm(`${t('Plugin requires approval for {name}', { name: plugin.name })}\n\n${outcome.lines.join('\n')}`)) && shown()) {
          await update(plugin, true)
        }
        return
      }
      if (outcome.kind === 'upToDate') {
        if (shown()) setNote(t('{name} is up to date.', { name: plugin.name }))
      } else if (outcome.restart) setChanged(restartMark())
    })

  const remove = async (plugin: InstalledPlugin) => {
    const asked = profile
    // Held from the click, not from the removal: the confirm has no focus trap, so Save Settings
    // behind it is still reachable by Tab, and a save landing after the removal would write to a
    // plugin that's gone. Cleared on cancel here, and on a bot switch by the effect above.
    const mine = { name: plugin.name }
    setAskOn(mine)
    const confirmed = await confirm(t('Remove {name}?', { name: plugin.name }), { confirm: t('Remove'), destructive: true })
    if (!confirmed || !stillOn(asked)) {
      // Only this dialog's hold is let go. A second Remove opened while it was up dropped this
      // dialog and owns the lock now; taking it away would leave that dialog's Save reachable.
      if (stillOn(asked)) setAskOn(current => (current === mine ? null : current))
      return
    }
    // `act` takes the busy lock before the dialog's is let go, so the row is never held by neither.
    void act(plugin.name, async shown => {
      await managePlugins(rpc, profile, 'remove', { name: plugin.folder })
      // Gone from the list at once: the dashboard's own list still holds it for a few seconds. Not
      // from another bot's list drawn since, which may have a plugin of the same name.
      if (shown()) setInstalled(list => list && list.filter(p => p.name !== plugin.name))
      setChanged(restartMark())
    })
    setAskOn(current => (current === mine ? null : current))
  }

  const install = async (entry: CatalogPlugin) => {
    const asked = profile
    if (!(await confirm(t('Install {name}?', { name: entry.title }))) || !stillOn(asked)) return
    void act(entry.name, async shown => {
      const outcome = parseInstall(await managePlugins(rpc, profile, 'install', installParams(entry)), entry)
      if (outcome.restart) setChanged(restartMark())
      if (!shown()) return
      setNote(
        outcome.missingEnv.length
          ? t('{name} is installed. It needs {keys} set before it works.', { name: outcome.name, keys: outcome.missingEnv.join(', ') })
          : t('{name} is installed.', { name: outcome.name })
      )
    })
  }

  // What this bot has from the catalog, and the catalog's entries it doesn't have yet, matching the search.
  const mine = useMemo(() => profileCatalog(installed, manage, profile), [installed, manage, profile])
  const available = useMemo(() => filterCatalog(catalog ?? [], query, mine), [catalog, query, mine])
  const tiers = useMemo(() => catalogTiers(available), [available])
  const categories = useMemo(() => catalogCategories(available), [available])
  // A new list starts at its first page.
  useEffect(() => setPages(1), [query, browsing, tier, category, profile])

  // The desktop plugins come from another read, usually back long before
  // Hermes' own list: they show without waiting for it.
  if (!installed && !error)
    return (
      <>
        <PageLoading />
        <DesktopPluginsSection host={host} />
      </>
    )
  const shown = filterInstalled(installed ?? [], query)
  const searching = !!query.trim()
  // The catalog's three thousand entries are never drawn at once: the shelf, or a page of Browse All or of a search.
  const list = searching ? available : browsing ? browseCatalog(available, tier, category) : featured(available)
  const drawn = searching || browsing ? list.slice(0, pages * CATALOG_PAGE) : list
  return (
    <>
      <PluginRestart host={host} changed={changed} held={updating || running > 0} request={restartRequest} />
      {note ? <p className="meta cap-note">{note}</p> : null}
      <section className="pset-section">
        <h2>{t('Plugins')}</h2>
        <p className="meta">{t('Plugins extend the agent with tools, hooks and providers.')}</p>
        {error ? <p className="error-text">{error}</p> : null}
        {installed && !installed.length ? <p className="meta">{t('No agent plugins installed for this profile.')}</p> : null}
        {installed?.length && !shown.length ? <p className="meta">{t('No matching plugins')}</p> : null}
        {shown.map(plugin => {
          const expanded = open === `i:${plugin.name}`
          const entry = catalog ? sourceEntry(plugin, catalog, mine) : undefined
          return (
            <div key={plugin.name} className={`cap-row-block${plugin.status === 'enabled' ? '' : ' off'}`}>
              <div className="cap-row">
                <button className="cap-row-text" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : `i:${plugin.name}`)}>
                  <strong>{plugin.name}</strong>
                  <span className="cap-badge">
                    {[
                      plugin.version ? `v${plugin.version}` : '',
                      plugin.source,
                      plugin.status === 'inactive' ? t('Installed but not running') : '',
                      entry && updateAvailable(entry, mine) ? t('Update available') : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {plugin.description && !expanded ? <span className="meta cap-clamp">{plugin.description}</span> : null}
                </button>
                <Switch
                  label={plugin.name}
                  checked={plugin.status === 'enabled'}
                  disabled={busy === plugin.name}
                  onChange={on => void flip(plugin, on)}
                />
              </div>
              {expanded ? (
                <div className="cap-detail">
                  {plugin.description ? <p className="meta">{plugin.description}</p> : null}
                  {plugin.authCommand ? (
                    <div className="meta">
                      {t('Sign in on the host with')} <code>{plugin.authCommand}</code>
                    </div>
                  ) : null}
                  {entry ? <CatalogFacts entry={entry} /> : null}
                  {(() => {
                    const row = settingsRow(manage, plugin.name, plugin.folder)
                    // A change of this plugin in flight, or its confirm dialog up: both shut the row.
                    const held = busy === plugin.name || askOn?.name === plugin.name
                    const actions =
                      plugin.canUpdate || plugin.canRemove
                        ? (saving: boolean) => (
                            <span className="plugin-manage-actions">
                              {plugin.canUpdate ? (
                                <button className="secondary" disabled={saving || held} onClick={() => void update(plugin)}>
                                  {busy === plugin.name ? t('Working…') : t('Update')}
                                </button>
                              ) : null}
                              {plugin.canRemove ? (
                                <button className="secondary danger" disabled={saving || held} onClick={() => void remove(plugin)}>
                                  {t('Remove')}
                                </button>
                              ) : null}
                            </span>
                          )
                        : undefined
                    return row ? (
                      <PluginSettingsForm
                        key={`${profile}:${plugin.name}`}
                        rpc={rpc}
                        http={(method, path, body) => http(method, path, body, 30_000)}
                        pluginKey={typeof row.key === 'string' && row.key ? row.key : plugin.name}
                        row={row}
                        profile={profile}
                        onSaved={() => void reload(false)}
                        actions={actions}
                        locked={held}
                      />
                    ) : actions ? (
                      <PluginActionsRow>{actions(false)}</PluginActionsRow>
                    ) : null
                  })()}
                </div>
              ) : null}
            </div>
          )
        })}
      </section>
      <DesktopPluginsSection host={host} />
      <section className="pset-section">
        <h2>{t('Plugin catalog')}</h2>
        <p className="meta">{t("Reviewed plugins from Hermes' catalog.")}</p>
        {catalogFailed && !catalog ? <p className="meta">{t("Couldn't load the catalog.")}</p> : null}
        {!catalog && !catalogFailed ? <PageLoading /> : null}
        {catalog && available.length && !searching ? (
          <div className="plugin-browse-bar">
            <div className="segmented" role="group" aria-label={t('Plugin catalog')}>
              <button aria-pressed={!browsing} onClick={() => setBrowsing(false)}>
                {t('Featured')}
              </button>
              <button aria-pressed={browsing} onClick={() => setBrowsing(true)}>
                {t('Browse all {count} plugins', { count: available.length })}
              </button>
            </div>
            {browsing ? (
              <>
                {tiers.length > 1 ? (
                  <Select value={tier} aria-label={t('Tier')} onChange={picked => setTier(picked as Tier | '')}>
                    <option value="">{t('All')}</option>
                    {tiers.map(value => (
                      <option key={value} value={value}>
                        {tierTitle(value)}
                      </option>
                    ))}
                  </Select>
                ) : null}
                {categories.length > 1 ? (
                  <Select value={category} aria-label={t('Category')} onChange={setCategory}>
                    <option value="">{t('All Categories')}</option>
                    {categories.map(value => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {catalog && !list.length ? <p className="meta">{t('No matching plugins')}</p> : null}
        {drawn.map(entry => {
          const expanded = open === `c:${entry.name}`
          return (
            <div key={entry.name} className="cap-row-block">
              <div className="cap-row">
                {entry.image ? <img className="plugin-picture" src={entry.image} alt="" /> : null}
                <button className="cap-row-text" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : `c:${entry.name}`)}>
                  <strong>{entry.title}</strong>
                  <span className="cap-badge">{[tierTitle(entry.tier), entry.maintainer, entry.category].filter(Boolean).join(' · ')}</span>
                  {entry.description && !expanded ? <span className="meta cap-clamp">{entry.description}</span> : null}
                </button>
                <button className="secondary" disabled={busy === entry.name} onClick={() => install(entry)}>
                  {busy === entry.name ? t('Installing…') : t('Install')}
                </button>
              </div>
              {expanded ? (
                <div className="cap-detail">
                  {entry.description ? <p className="meta">{entry.description}</p> : null}
                  <CatalogFacts entry={entry} />
                  {entry.screenshots.length ? (
                    <div className="plugin-shots">
                      {entry.screenshots.map(src => (
                        <img key={src} src={src} alt="" />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
        {drawn.length < list.length ? (
          <div className="pset-actions">
            <button className="secondary" onClick={() => setPages(n => n + 1)}>
              {t('Show {count} more', { count: Math.min(CATALOG_PAGE, list.length - drawn.length) })}
            </button>
          </div>
        ) : null}
      </section>
    </>
  )
}

/** What a catalog plugin adds and needs, and where to read about it. */
function CatalogFacts({ entry }: { entry: CatalogPlugin }) {
  const facts: [string, string[]][] = [
    [t('Tools'), entry.tools],
    [t('Hooks'), entry.hooks],
    [t('Middleware'), entry.middleware],
    [t('Keys it needs'), entry.requiresEnv],
    [t('Known issues'), entry.knownIssues]
  ]
  return (
    <>
      {entry.version ? (
        <div className="meta">
          {t('Version')} {entry.version}
        </div>
      ) : null}
      {facts.map(([title, list]) =>
        list.length ? (
          <div key={title} className="meta">
            {title}: {list.join(', ')}
          </div>
        ) : null
      )}
      {entry.docs || entry.repo ? (
        <div className="pset-actions">
          {entry.docs ? (
            <a className="link" href={entry.docs} target="_blank" rel="noreferrer">
              {t('Documentation')}
            </a>
          ) : null}
          {entry.repo ? (
            <a className="link" href={entry.repo} target="_blank" rel="noreferrer">
              {t('Source')}
            </a>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
