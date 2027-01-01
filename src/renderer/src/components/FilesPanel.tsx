import { useCallback, useContext, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { CLOSE_KEYS, closeAndRefocus, closesTab } from '../state/tabClose'
import { gateway } from '../gateway'
import { SummaryHost } from '../state/useStepSummaries'
import { droppedWorkspaceReference, draggedWorkspaceReference, endWorkspaceDrag, startWorkspaceDrag, type WorkspaceReference } from '../state/workspaceReferences'
import { answerKeeper, keptAnswer } from '../state/keptAnswers'
import {
  baseName,
  changePath,
  childPath,
  dataUrlPath,
  fsListPath,
  isImage,
  listPath,
  parentPath,
  parseListing,
  parsePreview,
  parseSearch,
  partialNote,
  readTextPath,
  relativePath,
  searchPath,
  sizeText,
  validName,
  type FilePreview,
  type WorkspaceEntry,
  type WorkspaceListing,
  type WorkspaceSearch
} from '../state/workspace'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import { DocumentEditor } from './DocumentEditor'
import { DelimitedPreview, type KeptTable } from './DelimitedPreview'
import { viewerKind } from './FileViewer'
import { useMouseBack } from '../state/mouseBack'
import { saveHostFile, sayIfFailed } from '../state/saveMedia'
import { usePageDialogs } from '../state/dialogs'
import { useFittedMenu } from '../state/menuFit'
import { NO_TABS, closeTab, closeTabsUnder, renameTabs, showTab, updateTab, type FolderTabs } from '../state/folderTabs'
import { insertTwoSpaces, isIndentTab } from '../state/editorTab'
import { hasUnsavedWords, readBack, saveOutcome, saveRefused, unsettledAfter } from '../state/artifactEditing'

interface Props {
  /** The chat's working folder: the tree never goes above it. */
  root: string
  profile?: string
  /** Changes when a reply ends: the agent may have changed files. */
  refreshKey: number
  /** A file a reply named, opened on each new id. */
  reveal?: { path: string; id: number } | null
  /** Puts a path in the chat's draft. */
  onInsertPath: (path: string) => void
  onClose: () => void
  /** The side panel's tabs, atop it. */
  tabs?: ReactNode
  /** Drawn inside the workbench, which has its own frame and close. */
  embedded?: boolean
  /** On screen: a panel the workbench keeps hidden behind another view doesn't refresh as the window comes back. */
  shown?: boolean
}

type Listed = WorkspaceListing | { error: string } | 'loading'

type OpenFile = {
  entry: WorkspaceEntry
  preview: FilePreview | null
  image?: string
  error?: string
  /** The text being edited; undefined while reading. */
  draft?: string
  /** A Markdown file shown as its source rather than formatted, as the phone's Show Source (issue 1043). */
  source?: boolean
  /** A CSV or TSV table's filter, sort and page: they go with the tab. */
  table?: KeptTable
  saving?: boolean
  /** Last save begun on this tab, even if the response carried no date. */
  saveID?: symbol
  /** A folder's entries, for a folder a reply named (or one opened from it). */
  folder?: WorkspaceListing
  /** The folders opened before this one in the viewer, newest last: Back returns to them. */
  back?: WorkspaceEntry[]
  /** A reply ended since its text was read: going back to the tab reads it again. */
  stale?: boolean
  /** The file changed on the host while its changes were being typed: the editor says so, and Save asks first. */
  changedOnHost?: boolean
  /** The text of a save that failed without a refusal, while the host may hold it (hermes-conduit#5372). */
  unsettled?: string
}

type Menu = { entry: WorkspaceEntry; x: number; y: number }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** A Markdown file read as text: formatted by default, with Show Source beside Download, as on the phone (issue 1043). */
const formattable = (file: Pick<OpenFile, 'entry' | 'preview'>) =>
  !file.entry.isDirectory && viewerKind(file.entry.name) === 'markdown' && !!file.preview && !file.preview.binary

/** The least time between two refreshes from the window coming back into focus. */
const FOCUS_REFRESH_GAP = 5000

/**
 * The Folder beside the chat, after the phone's: the chat's working folder
 * as a tree, search, a file's text or picture, editing, and the changes a
 * row's menu makes. Without the plugin's routes it browses and reads through
 * Hermes' own, and offers no search or changes.
 */
export function FilesPanel({ root, profile, refreshKey, reveal, onInsertPath, onClose, tabs, embedded = false, shown: onScreen = true }: Props) {
  // Its questions go with it: a late Delete or Replace never reaches another Hermes (issue 1646).
  const { ask, askText } = usePageDialogs()
  const host = useContext(SummaryHost)
  const [plugin, setPlugin] = useState<boolean | null>(null)
  const [listings, setListings] = useState<Record<string, Listed>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([root]))
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<WorkspaceSearch | 'loading' | { error: string } | null>(null)
  // The open files, a tab each (issue 454); `open` is the one shown, none while the tree shows.
  const [files, setFilesState] = useState<FolderTabs<OpenFile>>(NO_TABS)
  const open = files.files.find(f => f.entry.path === files.active) ?? null
  // Every change lands in the ref at once: a save's answer or a Replace
  // question can arrive before React draws the tab that began it (#2246).
  const filesRef = useRef(files)
  const setFiles = useCallback((change: FolderTabs<OpenFile> | ((current: FolderTabs<OpenFile>) => FolderTabs<OpenFile>)) => {
    const next = typeof change === 'function' ? change(filesRef.current) : change
    filesRef.current = next
    setFilesState(next)
  }, [])
  const setTab = (path: string, change: (file: OpenFile) => OpenFile) => setFiles(current => updateTab(current, path, change))
  const [menu, setMenu] = useState<Menu | null>(null)
  const menuFit = useFittedMenu(menu)
  const [note, setNote] = useState<string | null>(null)
  // The folder a dragged row is over, lit while it is: a drop there moves the row in (issue 1625).
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const generation = useRef(0)
  const pluginRef = useRef<boolean | null>(null)
  pluginRef.current = plugin

  /** A folder's listing: the plugin's, else Hermes' own once the plugin said it doesn't serve it. */
  const list = useCallback(
    async (path: string) => {
      const mine = generation.current
      // The workspace's top folder opens on what it listed last time, then reads Hermes again (keptAnswers.ts).
      const keptPath = path === root ? `files:${profile ?? 'default'}:${root}` : null
      const keep = keptPath ? answerKeeper(keptPath) : null
      const kept = keptPath ? keptAnswer(keptPath) : undefined
      setListings(current =>
        current[path] && current[path] !== 'loading' ? current : { ...current, [path]: kept !== undefined ? parseListing(kept) : 'loading' }
      )
      let listed: Listed
      try {
        let raw: unknown
        if (pluginRef.current !== false) {
          try {
            raw = await gateway.http('GET', listPath(root, path, profile))
            if (pluginRef.current === null) setPlugin(true)
          } catch (e) {
            if ((e as { code?: unknown }).code !== 404) throw e
            setPlugin(false)
            pluginRef.current = false
            raw = await gateway.http('GET', fsListPath(path, profile))
          }
        } else {
          raw = await gateway.http('GET', fsListPath(path, profile))
        }
        listed = parseListing(raw)
        if (!('error' in listed)) keep?.(raw)
      } catch (e) {
        listed = { error: message(e) }
      }
      if (mine === generation.current) setListings(current => ({ ...current, [path]: listed }))
    },
    [root, profile]
  )

  // A new root starts over.
  useEffect(() => {
    generation.current++
    setPlugin(null)
    pluginRef.current = null
    setListings({})
    setExpanded(new Set([root]))
    setFiles(NO_TABS)
    setQuery('')
    setSearch(null)
    setDropTarget(null)
    void list(root)
  }, [root, profile, list])

  /**
   * The file on screen read again in place, its old text shown until the new
   * one lands (PocketManey, Reddit 2026-11-30: a file a scheduled job rewrote
   * kept its old text, Refresh too). Its folder's date is read first, so a
   * save never checks a date newer than the text shown. A tab with changes
   * keeps them, and says so when the file moved on; a failure keeps the text.
   */
  const reloadShown = useCallback(async () => {
    const current = filesRef.current
    const shown = current.files.find(f => f.entry.path === current.active)
    if (!shown || shown.entry.isDirectory || shown.folder || shown.image !== undefined || shown.saving || !shown.preview) return
    const path = shown.entry.path
    const mine = generation.current
    let dated = shown.entry
    if (pluginRef.current) {
      try {
        const folder = parseListing(await gateway.http('GET', listPath(root, parentPath(path), profile)))
        dated = folder.entries.find(row => row.path === path) ?? shown.entry
      } catch {
        // Outside the open folder, or not listed: the date it had.
      }
    }
    // Being edited with changes: kept, and told when the file moved on.
    if (hasUnsavedWords(shown.draft, shown.preview.text, shown.unsettled)) {
      if (mine === generation.current && dated.mtime !== undefined && dated.mtime !== shown.entry.mtime) {
        // Saved meanwhile: the save's own date stands, and the file is the user's.
        setTab(path, tab => (tab.draft !== undefined && tab.saveID === shown.saveID && tab.entry.mtime === shown.entry.mtime ? { ...tab, changedOnHost: true } : tab))
      }
      return
    }
    try {
      const preview = parsePreview(await gateway.http('GET', readTextPath(path, profile)))
      if (mine !== generation.current) return
      setTab(path, tab => {
        // A refresh started before a save cannot vouch for the saved text,
        // even if the save kept the old date or the listing looks newer.
        if (tab.saving || tab.saveID !== shown.saveID || !tab.preview) return tab
        // Overlapping refreshes: one may have already adopted a newer listing
        // while this read ran, so this read only replaces it when its own
        // listing is newer still. Saves change saveID and stop above.
        const newer = dated.mtime !== undefined && tab.entry.mtime !== undefined && dated.mtime > tab.entry.mtime
        if (tab.entry.mtime !== shown.entry.mtime && !newer) return tab
        // Typed into meanwhile: the changes stay, on the text they began from.
        if (hasUnsavedWords(tab.draft, tab.preview.text, tab.unsettled)) return tab
        // Text and date both current again: a save no longer asks, so the notice goes.
        // Without a date read just now the save still checks the old one, and asks.
        const changedOnHost = dated.mtime === undefined ? tab.changedOnHost : undefined
        return { ...tab, entry: dated.mtime === undefined ? tab.entry : dated, preview, error: undefined, stale: false, changedOnHost, draft: tab.draft === undefined ? undefined : preview.text }
      })
    } catch {
      // The text shown stays; a file that's gone shows its failure when opened again.
    }
  }, [root, profile])

  /** A folder shown in a tab (one a reply named, or one a move opened) lists again there. */
  const relistTab = useCallback((path: string) => {
    gateway
      .http('GET', fsListPath(path, profile))
      .then(raw => parseListing(raw))
      .then(listing => setTab(path, current => ({ ...current, folder: listing, error: undefined })))
      .catch(e => setTab(path, current => ({ ...current, error: message(e) })))
  }, [profile])

  const refresh = useCallback(() => {
    for (const path of expanded) void list(path)
    // A folder shown in a tab (one a reply named) lists again too.
    for (const tab of filesRef.current.files) if (tab.folder) relistTab(tab.entry.path)
    // The agent may have changed an open file: a tab without changes reads it again when
    // it's next picked, and the one on screen now, in place.
    setFiles(current => ({
      ...current,
      files: current.files.map(f => (f.draft === undefined && !f.entry.isDirectory ? { ...f, stale: true } : f))
    }))
    void reloadShown()
  }, [expanded, list, profile, reloadShown, relistTab])

  // Shown again in the workbench after another view: read what changed meanwhile.
  const wasOnScreen = useRef(onScreen)
  useEffect(() => {
    if (onScreen && !wasOnScreen.current) refresh()
    wasOnScreen.current = onScreen
  }, [onScreen, refresh])

  // Back to this window: a scheduled job or another app may have changed the open files.
  // At most once in a few seconds, as focus comes and goes.
  const focusRefreshed = useRef(0)
  useEffect(() => {
    if (!onScreen) return
    const onFocus = () => {
      if (document.visibilityState === 'hidden' || Date.now() - focusRefreshed.current < FOCUS_REFRESH_GAP) return
      focusRefreshed.current = Date.now()
      refresh()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [refresh, onScreen])

  // After a reply: the open folders again.
  const firstRefresh = useRef(true)
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false
      return
    }
    refresh()
    // Only the reply's end reads again, not each folder opened.
  }, [refreshKey])

  // Search as the words settle.
  useEffect(() => {
    const words = query.trim()
    if (!words || !plugin) {
      setSearch(null)
      return
    }
    setSearch('loading')
    let live = true
    const timer = setTimeout(() => {
      gateway
        .http('GET', searchPath(root, words, profile))
        .then(raw => live && setSearch(parseSearch(raw)))
        .catch(e => live && setSearch({ error: message(e) }))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, plugin, root, profile])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  const toggle = (entry: WorkspaceEntry) => {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(entry.path)) next.delete(entry.path)
      else {
        next.add(entry.path)
        void list(entry.path)
      }
      return next
    })
  }

  // A folder over the tree, wherever it is on the host: its entries, each opening in turn.
  // `inPlace`: in the shown tab's place, walking a folder a reply named (Back returns); else a tab of its own.
  const openFolder = async (entry: WorkspaceEntry, back: WorkspaceEntry[] = [], inPlace = false) => {
    const folder = { ...entry, isDirectory: true }
    setFiles(current => showTab(current, { entry: folder, preview: null, back }, inPlace))
    try {
      const listing = parseListing(await gateway.http('GET', fsListPath(folder.path, profile)))
      setTab(folder.path, current => ({ ...current, folder: listing }))
    } catch (e) {
      setTab(folder.path, current => ({ ...current, error: message(e) }))
    }
  }

  const openFile = async (entry: WorkspaceEntry, back: WorkspaceEntry[] = [], inPlace = false) => {
    if (entry.isDirectory) return openFolder(entry, back, inPlace)
    // A file already open goes back to its tab and the text read for it, unless a reply ended since.
    // Opened from a reply's folder too: a tab with changes is never read over (#549 review).
    const kept = files.files.find(f => f.entry.path === entry.path && !f.entry.isDirectory)
    if (kept && (!kept.stale || kept.draft !== undefined) && !kept.error) return setFiles(current => ({ ...current, active: entry.path }))
    // A stale tab read again keeps the folders it was walked through.
    setFiles(current => showTab(current, { entry, preview: null, back: kept && !inPlace ? (kept.back ?? []) : back, table: kept?.table ?? { current: null } }, inPlace && !kept))
    try {
      if (isImage(entry.name)) {
        const raw = (await gateway.http('GET', dataUrlPath(entry.path, profile))) as { data_url?: unknown; dataUrl?: unknown } | null
        const url = typeof raw?.data_url === 'string' ? raw.data_url : typeof raw?.dataUrl === 'string' ? raw.dataUrl : undefined
        setTab(entry.path, current => ({ ...current, image: url, error: url ? undefined : t("Couldn't open this file") }))
        return
      }
      const preview = parsePreview(await gateway.http('GET', readTextPath(entry.path, profile)))
      // A save checks the date the folder listed; one opened from search finds it in its folder.
      let dated = entry
      if (dated.mtime === undefined && pluginRef.current) {
        try {
          const folder = parseListing(await gateway.http('GET', listPath(root, parentPath(entry.path), profile)))
          dated = folder.entries.find(row => row.path === entry.path) ?? entry
        } catch {
          // Read only, then.
        }
      }
      setTab(entry.path, current => ({ ...current, entry: dated, preview }))
    } catch (e) {
      // A path a reply named that turns out to be a folder (Hermes: "Path points to a directory") shows its entries.
      if (/director/i.test(message(e))) return openFolder(entry, back, true)
      setTab(entry.path, current => ({ ...current, error: message(e) }))
    }
  }

  // A file a reply named: opened over the tree, wherever it is on the host.
  const revealed = useRef<number | null>(null)
  useEffect(() => {
    if (!reveal || reveal.id === revealed.current) return
    revealed.current = reveal.id
    const path = reveal.path.replace(/[\\/]+$/, '') || reveal.path
    void openFile({ name: baseName(path), path, isDirectory: /[\\/]$/.test(reveal.path) })
  })

  const change = async (action: Parameters<typeof changePath>[0], body: Record<string, unknown>, folders: string[]) => {
    setNote(null)
    try {
      return (await gateway.http('POST', changePath(action, profile), { root, ...body })) as { entry?: unknown } | null
    } catch (e) {
      setNote(message(e))
      // Refused: false, told apart from a change that answers with no body.
      return false as const
    } finally {
      for (const folder of folders) void list(folder)
    }
  }

  /**
   * Whether a row this window drags may go into `folder`: only for the profile
   * on screen, and never into itself or where it already is, as the phone's
   * tree rules.
   */
  const movesInto = (reference: WorkspaceReference, folder: string) =>
    (reference.profile ?? null) === (profile ?? null) &&
    folder !== reference.path &&
    folder !== parentPath(reference.path) &&
    !(reference.kind === 'folder' && folder.startsWith(childPath(reference.path, '')))

  /** A row dropped on a folder moves there, and its tab follows (#1625, the phone's ruling). */
  const moveInto = async (reference: WorkspaceReference, folder: string) => {
    const from = parentPath(reference.path)
    const moved = await change('move', { path: reference.path, to: folder, name: reference.name }, [folder, from])
    if (moved === false) return
    // The folder it went into opens on it.
    setExpanded(current => new Set(current).add(folder))
    // A folder shown in a tab reads again there, and the one it left: the row is gone
    // from the first and new to the second (the tree's listings are read by `change`).
    for (const tab of filesRef.current.files) {
      if (tab.folder && (tab.entry.path === from || tab.entry.path === folder)) relistTab(tab.entry.path)
    }
    setFiles(current => renameTabs(current, reference.path, childPath(folder, reference.name)))
  }

  /** A folder as a drop target for a dragged row, lit while the row is over it. */
  const dropProps = (folder: string) => ({
    onDragOver: (e: DragEvent<HTMLElement>) => {
      const reference = draggedWorkspaceReference(e.dataTransfer, host)
      if (!reference || !movesInto(reference, folder)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setDropTarget(folder)
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      // Moving onto the row's own icon or name is no leave of the row.
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
      setDropTarget(current => (current === folder ? null : current))
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      const reference = droppedWorkspaceReference(e.dataTransfer, host)
      setDropTarget(null)
      if (!reference || !movesInto(reference, folder)) return
      e.preventDefault()
      void moveInto(reference, folder)
    }
  })

  const askName = async (title: string, initial = '') => {
    const name = await askText(title, initial)
    if (name === null) return null
    if (!validName(name)) {
      setNote(t('That name can’t be used.'))
      return null
    }
    return name.trim()
  }

  const create = async (folder: string, kind: 'file' | 'folder') => {
    const name = await askName(kind === 'file' ? t('New file name') : t('New folder name'))
    if (!name) return
    setExpanded(current => new Set(current).add(folder))
    const made = await change(kind === 'file' ? 'new-file' : 'mkdir', { path: folder, name }, [folder])
    if (made && kind === 'file') {
      const entry = { name, path: childPath(folder, name), isDirectory: false }
      void openFile(entry)
    }
  }

  const save = async (replace = false, retry?: { path: string; saveID: symbol }) => {
    const target = retry ? filesRef.current.files.find(f => f.entry.path === retry.path) : open
    if (!target || target.draft === undefined) return
    // A Replace answer acts on the tab that asked, with the draft it shows
    // now: not a tab closed and opened again, or another save begun since.
    if (retry && (target.saveID !== retry.saveID || target.saving)) return
    const { entry, draft } = target
    const saveID = Symbol()
    setTab(entry.path, current => ({ ...current, saving: true, saveID }))
    setNote(null)
    const owns = () => filesRef.current.files.find(f => f.entry.path === entry.path)?.saveID === saveID
    // Text typed while the save ran stays as changes on the saved file, as on the phone.
    const landed = (mtime: number | undefined) => {
      setTab(entry.path, current => current.saveID !== saveID ? current : ({
        ...current,
        // Never pair this text with a later listing's date: another writer
        // may have beaten the listing. Keep the last guard until a fresh read.
        entry: { ...entry, mtime: mtime ?? entry.mtime },
        preview: current.preview && { ...current.preview, text: draft },
        draft: current.draft === draft ? undefined : current.draft,
        changedOnHost: undefined,
        unsettled: undefined,
        saving: false
      }))
      void list(parentPath(entry.path))
    }
    try {
      const answer = (await gateway.http('POST', changePath('save', profile), {
        root,
        path: entry.path,
        content: draft,
        ...(replace || entry.mtime === undefined ? {} : { expected_mtime: entry.mtime / 1000 })
      })) as { entry?: { mtime?: unknown } } | null
      landed(typeof answer?.entry?.mtime === 'number' ? answer.entry.mtime * 1000 : undefined)
    } catch (e) {
      const refused = saveRefused(e)
      const now = refused ? null : await readBack(gateway.http, root, entry.path, profile)
      const outcome = refused ? 'refused' : saveOutcome(draft, target.preview?.text, now?.text)
      if (outcome === 'landed') return landed(now?.version)
      setTab(entry.path, current =>
        current.saveID !== saveID
          ? current
          : { ...current, saving: false, unsettled: unsettledAfter(outcome, draft, target.preview?.text, current.unsettled) }
      )
      // A late failure for a tab that changed meanwhile (or another save) is
      // not this tab's to ask about or write.
      if (!owns()) return
      const text = message(e)
      if ((e as { code?: unknown }).code === 409 && await ask(`${text}\n\n${t('Replace it with your changes?')}`)) {
        if (owns()) void save(true, { path: entry.path, saveID })
      } else if (owns()) setNote(text)
    }
  }

  const row = (entry: WorkspaceEntry, depth: number) => (
    <div key={entry.path}>
      <button
        className={dropTarget === entry.path ? 'ws-row ws-drop' : 'ws-row'}
        style={{ paddingLeft: 10 + depth * 14 }}
        title={entry.path}
        draggable
        onDragStart={e => startWorkspaceDrag(e.dataTransfer, entry, host, profile)}
        onDragEnd={() => {
          endWorkspaceDrag()
          setDropTarget(null)
        }}
        {...(entry.isDirectory ? dropProps(entry.path) : {})}
        onClick={() => (entry.isDirectory ? toggle(entry) : void openFile(entry))}
        onContextMenu={e => {
          e.preventDefault()
          setMenu({ entry, x: e.clientX, y: e.clientY })
        }}
      >
        <span className="ws-twisty">{entry.isDirectory ? (expanded.has(entry.path) ? '▾' : '▸') : ''}</span>
        <Icon name={entry.isDirectory ? 'folder' : isImage(entry.name) ? 'image' : 'file'} />
        <span className="ws-name">{entry.name}</span>
      </button>
      {entry.isDirectory && expanded.has(entry.path) ? folderRows(entry.path, depth + 1) : null}
    </div>
  )

  const folderRows = (path: string, depth: number) => {
    const listed = listings[path]
    if (!listed || listed === 'loading') return <div className="ws-note" style={{ paddingLeft: 24 + depth * 14 }}>{t('Loading…')}</div>
    if ('error' in listed) return <div className="ws-note error-text" style={{ paddingLeft: 24 + depth * 14 }}>{listed.error}</div>
    if (!listed.entries.length) return <div className="ws-note" style={{ paddingLeft: 24 + depth * 14 }}>{t('Empty Folder')}</div>
    return listed.entries.map(entry => row(entry, depth))
  }

  // Whether closing the file drops words: typed ones, or ones a save still carries to the host (or may have).
  const dropsWords = (file: OpenFile) => hasUnsavedWords(file.draft, file.preview?.text, file.unsettled) || (!!file.saving && file.draft !== undefined)
  // Back: to the folder this was opened from, in the same tab; else to the tree, every tab kept with its changes.
  const closeViewer = async () => {
    const back = open?.back ?? []
    const previous = back.at(-1)
    if (!previous) return setFiles(current => ({ ...current, active: null }))
    if (open && dropsWords(open) && !(await ask(t('Discard unsaved changes?')))) return
    void openFolder(previous, back.slice(0, -1), true)
  }
  /** Cancel: the file as read, asking first when the words typed would go. */
  const cancelEdit = async (file: OpenFile) => {
    if (hasUnsavedWords(file.draft, file.preview?.text, file.unsettled) && !(await ask(t('Discard unsaved changes?')))) return
    setTab(file.entry.path, current => ({ ...current, draft: undefined, changedOnHost: undefined, unsettled: undefined }))
  }
  const closeFile = async (file: OpenFile) => {
    if (dropsWords(file) && !(await ask(t('Discard unsaved changes?')))) return
    setFiles(current => closeTab(current, file.entry.path))
  }
  const tabStrip =
    // One tab shows too while its folder couldn't be listed, so a click can try again.
    files.files.length > 1 || (!open && files.files.length) || (open?.entry.isDirectory && open.error) ? (
      <div className="ws-tabs">
        <div className="ws-tab-list" role="tablist" aria-label={t('Files')}>
          {files.files.map(file => (
            <div key={file.entry.path} className={`ws-tab${file.entry.path === files.active ? ' on' : ''}`}>
              <button
                role="tab"
                aria-selected={file.entry.path === files.active}
                title={file.entry.path}
                onClick={() =>
                  file.entry.isDirectory && !file.error
                    ? setFiles(current => ({ ...current, active: file.entry.path }))
                    : file.entry.isDirectory
                      ? void openFolder(file.entry, file.back ?? [])
                      : void openFile(file.entry)
                }
                onAuxClick={e => e.button === 1 && void closeFile(file)}
                aria-keyshortcuts={CLOSE_KEYS}
                onKeyDown={e => {
                  if (!closesTab(e)) return
                  e.preventDefault()
                  void closeAndRefocus(e.currentTarget, () => closeFile(file))
                }}
              >
                {file.draft !== undefined ? <span className="ws-tab-dot" aria-hidden="true" /> : null}
                {file.entry.name}
              </button>
              <button className="ws-tab-close" tabIndex={-1} aria-hidden="true" title={t('Close Tab')} onClick={() => void closeFile(file)}>
                ×
              </button>
            </div>
          ))}
        </div>
      </div>
    ) : null
  useMouseBack(open ? closeViewer : null)

  const viewer = open ? (
    <div className="ws-viewer">
      <div className="ws-viewer-head">
        <button className="staged-remove" data-back aria-label={t('Back')} title={t('Back')} onClick={closeViewer}>
          ‹
        </button>
        <span className="ws-viewer-name" title={open.entry.path}>
          {open.entry.name}
        </span>
        {open.preview?.size !== undefined ? <span className="meta">{sizeText(open.preview.size)}</span> : null}
        <span className="spacer" />
        {open.draft !== undefined ? (
          <>
            <button className="secondary" disabled={open.saving} onClick={() => void cancelEdit(open)}>
              {t('Cancel')}
            </button>
            <button className="primary" disabled={open.saving} onClick={() => void save()}>
              {open.saving ? t('Saving…') : t('Save')}
            </button>
          </>
        ) : open.entry.isDirectory ? null : (
          <>
            {formattable(open) ? (
              <button className="secondary" onClick={() => setTab(open.entry.path, current => ({ ...current, source: !current.source }))}>
                {open.source ? t('Show Formatted') : t('Show Source')}
              </button>
            ) : null}
            <button className="secondary" onClick={() => void saveHostFile(open.entry.path, profile).then(sayIfFailed)}>
              {t('Download')}
            </button>
            {plugin && open.preview && !open.preview.binary && !open.preview.truncated ? (
              <button className="secondary" onClick={() => setTab(open.entry.path, current => ({ ...current, draft: current.preview?.text ?? '' }))}>
                {t('Edit')}
              </button>
            ) : null}
          </>
        )}
      </div>
      {open.error ? <p className="error-text">{open.error}</p> : null}
      {open.folder ? (
        <div className="ws-folder">
          {open.folder.entries.length ? null : <p className="meta">{t('Empty Folder')}</p>}
          {open.folder.entries.map(entry => (
            <button
              key={entry.path}
              className={dropTarget === entry.path ? 'ws-row ws-drop' : 'ws-row'}
              title={entry.path}
              draggable
              onDragStart={e => startWorkspaceDrag(e.dataTransfer, entry, host, profile)}
              onDragEnd={() => {
                endWorkspaceDrag()
                setDropTarget(null)
              }}
              {...(entry.isDirectory ? dropProps(entry.path) : {})}
              onClick={() => void openFile(entry, [...(open.back ?? []), open.entry], true)}
            >
              <span className="ws-twisty" />
              <Icon name={entry.isDirectory ? 'folder' : isImage(entry.name) ? 'image' : 'file'} />
              <span className="ws-name">{entry.name}</span>
              {!entry.isDirectory && entry.size !== undefined ? <span className="meta">{sizeText(entry.size)}</span> : null}
            </button>
          ))}
        </div>
      ) : open.image ? (
        <div className="ws-image">
          <img src={open.image} alt={open.entry.name} />
        </div>
      ) : open.draft !== undefined ? (
        <>
          {open.changedOnHost ? (
            <p className="meta" role="status">
              {t('This file changed on your Hermes host after you started editing. Saving asks before replacing it.')}
            </p>
          ) : null}
          {viewerKind(open.entry.name) === 'markdown' ? (
            // A Markdown file gets the artifact editor's formatting and preview (desktop#2066).
            <DocumentEditor
              key={open.entry.path}
              name={open.entry.name}
              draft={open.draft}
              onChange={draft => setTab(open.entry.path, current => ({ ...current, draft }))}
              onSave={open.saving ? undefined : () => void save()}
            />
          ) : (
          <textarea
            className="ws-editor"
            aria-label={open.entry.name}
            value={open.draft}
            spellCheck={false}
            autoFocus
            onChange={e => {
              const draft = e.target.value
              setTab(open.entry.path, current => ({ ...current, draft }))
            }}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                void save()
              } else if (isIndentTab(e)) {
                e.preventDefault()
                const el = e.currentTarget
                const next = insertTwoSpaces(open.draft!, el.selectionStart, el.selectionEnd)
                setTab(open.entry.path, current => ({ ...current, draft: next.draft }))
                requestAnimationFrame(() => el.setSelectionRange(next.caret, next.caret))
              }
            }}
          />
          )}
        </>
      ) : open.preview ? (
        open.preview.binary ? (
          <p className="meta">{t("This file isn't text, so it can't be shown here.")}</p>
        ) : formattable(open) && !open.source ? (
          <div className="ws-markdown">
            <Markdown text={open.preview.text} />
            {open.preview.truncated ? <div className="meta">{t('Only the start of this file is shown.')}</div> : null}
          </div>
        ) : (
          <DelimitedPreview path={open.entry.path} text={open.preview.text} truncated={open.preview.truncated} kept={open.table}>
            <SourceLines preview={open.preview} />
          </DelimitedPreview>
        )
      ) : !open.error ? (
        <p className="meta">{t('Loading…')}</p>
      ) : null}
    </div>
  ) : null

  const partial = search && search !== 'loading' && !('error' in search) ? partialNote(search) : null
  const searchResults =
    search === 'loading' ? (
      <div className="ws-note">{t('Searching…')}</div>
    ) : search && 'error' in search ? (
      <div className="ws-note error-text">{search.error}</div>
    ) : search ? (
      <>
        {search.names.length || search.matches.length ? null : <div className="ws-note">{t('No Results')}</div>}
        {search.names.map(entry => (
          <button key={`n:${entry.path}`} className="ws-row" title={entry.path} onClick={() => (entry.isDirectory ? undefined : void openFile(entry))}>
            <Icon name={entry.isDirectory ? 'folder' : 'file'} />
            <span className="ws-name">{relativePath(root, entry.path)}</span>
          </button>
        ))}
        {search.matches.map((hit, index) => (
          <button key={`m:${hit.path}:${hit.line ?? index}`} className="ws-row ws-hit" title={hit.path} onClick={() => void openFile({ name: baseName(hit.path), path: hit.path, isDirectory: false })}>
            <span className="ws-name">
              {relativePath(root, hit.path)}
              {hit.line ? `:${hit.line}` : ''}
            </span>
            <span className="ws-snippet">{hit.text}</span>
          </button>
        ))}
        {partial ? (
          <div className="ws-note" role="status">
            {partial}
          </div>
        ) : null}
      </>
    ) : null

  return (
    <aside className={embedded ? 'ws-panel ws-embedded' : 'ws-panel'} aria-label={t('Files')}>
      {tabs}
      <div className={dropTarget === root ? 'ws-head ws-drop' : 'ws-head'} {...dropProps(root)}>
        <Icon name="folder" />
        <span className="ws-title" title={root}>
          {baseName(root) || root}
        </span>
        <span className="spacer" />
        {plugin ? (
          <>
            <button className="staged-remove" aria-label={t('New File')} title={t('New File')} onClick={() => void create(root, 'file')}>
              <Icon name="plus" />
            </button>
          </>
        ) : null}
        <button className="staged-remove" aria-label={t('Refresh')} title={t('Refresh')} onClick={refresh}>
          ↻
        </button>
        {embedded ? null : (
          <button className="staged-remove" aria-label={t('Close')} title={t('Close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        )}
      </div>
      {note ? (
        <div className="model-note" role="status">
          {note}
          <button className="staged-remove" aria-label={t('Close')} onClick={() => setNote(null)}>
            <Icon name="close" />
          </button>
        </div>
      ) : null}
      {tabStrip}
      {viewer ?? (
        <>
          {plugin ? (
            <label className="chatlist-search ws-search">
              <Icon name="search" />
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Search files')} spellCheck={false} />
            </label>
          ) : plugin === false ? (
            <p className="meta ws-plugin-note">{t('Update the CollaborativeIA plugin on this host to search and change files here.')}</p>
          ) : null}
          <div className="ws-tree">{query.trim() && plugin ? searchResults : folderRows(root, 0)}</div>
        </>
      )}
      {menu ? (
        <div ref={menuFit.ref} className="host-menu row-menu" role="menu" style={menuFit.style} onMouseDown={e => e.stopPropagation()}>
          <button
            role="menuitem"
            onClick={() => {
              onInsertPath(menu.entry.path)
              setMenu(null)
            }}
          >
            {t('Add to message')}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              void navigator.clipboard.writeText(menu.entry.path)
              setMenu(null)
            }}
          >
            {t('Copy Path')}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              void navigator.clipboard.writeText(relativePath(root, menu.entry.path))
              setMenu(null)
            }}
          >
            {t('Copy Relative Path')}
          </button>
          {plugin ? (
            <>
              {menu.entry.isDirectory ? (
                <>
                  <button
                    role="menuitem"
                    onClick={() => {
                      const folder = menu.entry.path
                      setMenu(null)
                      void create(folder, 'file')
                    }}
                  >
                    {t('New File')}
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      const folder = menu.entry.path
                      setMenu(null)
                      void create(folder, 'folder')
                    }}
                  >
                    {t('New Folder')}
                  </button>
                </>
              ) : null}
              <button
                role="menuitem"
                onClick={async () => {
                  const entry = menu.entry
                  setMenu(null)
                  const name = await askName(t('Rename'), entry.name)
                  if (!name || name === entry.name) return
                  const moved = await change('move', { path: entry.path, to: parentPath(entry.path), name }, [parentPath(entry.path)])
                  if (moved !== false) setFiles(current => renameTabs(current, entry.path, childPath(parentPath(entry.path), name)))
                }}
              >
                {t('Rename')}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const entry = menu.entry
                  setMenu(null)
                  void change('duplicate', { path: entry.path }, [parentPath(entry.path)])
                }}
              >
                {t('Duplicate')}
              </button>
              <button
                role="menuitem"
                className="danger"
                onClick={async () => {
                  const entry = menu.entry
                  setMenu(null)
                  if (!(await ask(t('Delete “{name}”? This can’t be undone.', { name: entry.name }), { confirm: t('Delete'), destructive: true }))) return
                  if ((await change('delete', { path: entry.path }, [parentPath(entry.path)])) !== false) setFiles(current => closeTabsUnder(current, entry.path))
                }}
              >
                {t('Delete')}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </aside>
  )
}

// Defer building the numbered lines until the source is actually visible.
function SourceLines({ preview }: { preview: FilePreview }) {
  return (
    <pre className="ws-code">
      {preview.text.split('\n').map((line, index) => (
        <div key={index} className="ws-line">
          <span className="ws-num">{index + 1}</span>
          <span>{line || ' '}</span>
        </div>
      ))}
      {preview.truncated ? <div className="meta">{t('Only the start of this file is shown.')}</div> : null}
    </pre>
  )
}
