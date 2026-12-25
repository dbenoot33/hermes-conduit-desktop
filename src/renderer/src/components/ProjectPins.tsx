import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { STATUS_PATH, askAgainMs, askPluginStatus, serves } from '../state/plugin'
import {
  MAX_FILE_BYTES,
  MAX_LINE,
  MAX_NOTE,
  MAX_TITLE,
  MAX_URL,
  PROJECT_PINS_CAPABILITY,
  actionPath,
  base64Of,
  draftBody,
  listPath,
  parsePins,
  pinSubtitle,
  type PinnedItem
} from '../state/projectPins'
import { ask, tell } from '../state/dialogs'
import { saveHostFile, sayIfFailed } from '../state/saveMedia'
import { sizeText } from '../state/workspace'
import { FileViewer } from './FileViewer'
import { HeaderMenu, useHeaderMenu } from './HeaderMenu'
import { Icon, type IconName } from './icons'

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
const ICONS: Record<PinnedItem['kind'], IconName> = { note: 'file', file: 'paperclip', link: 'link' }

/** Who the board says pinned an item from here. */
const PINNED_BY = 'CollaborativeIA for desktop'

type Editing = { kind: 'note' | 'link'; item?: PinnedItem }

/**
 * A project page's Pinned section (FEATURE_MAP "Project pinboard"): the notes, files and links pinned to the
 * project's folder on the host, which every new chat there starts with, the phone's project page showing the same
 * ones. Add pins a note, a link or a file (a file dropped on the section too); a row opens its note to edit, its
 * file in the viewer or its link in the browser, and its right-click has Edit and Unpin. Drawn only on a plugin that
 * serves `project-pins`. Credit: stephenlthorn's Project Knowledge (desktop#2064) showed the need, kept on one Mac.
 */
export function ProjectPins(props: { folder: string; profile: string | null; connected: boolean }) {
  // Drafts and pending saves belong to the board, not the socket connection.
  return <PinBoard key={JSON.stringify([props.folder, props.profile])} {...props} />
}

function PinBoard({ folder, profile, connected }: { folder: string; profile: string | null; connected: boolean }) {
  const [served, setServed] = useState(false)
  const [items, setItems] = useState<PinnedItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [viewing, setViewing] = useState<PinnedItem | null>(null)
  const [pending, setPending] = useState(0)
  const saving = pending > 0
  const [dropping, setDropping] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const addMenu = useHeaderMenu()
  const rowMenu = useHeaderMenu()
  const [menuItem, setMenuItem] = useState<PinnedItem | null>(null)
  const board = useMemo(() => ({ folder, profile, connected }), [folder, profile, connected])
  const requests = useRef<{ board: typeof board; latest: number } | null>(null)
  useLayoutEffect(() => {
    const scope = { board, latest: 0 }
    requests.current = scope
    return () => { if (requests.current === scope) requests.current = null }
  }, [board])

  // An ask that couldn't tell (a timeout, a restart) is asked again rather than read as an old plugin.
  useEffect(() => {
    setServed(false)
    setError(null)
    if (!connected) return
    let alive = true
    let timer = 0
    const path = profile && profile !== 'default' ? `${STATUS_PATH}?profile=${encodeURIComponent(profile)}` : STATUS_PATH
    const check = (attempt: number) =>
      void askPluginStatus(() => gateway.http('GET', path, undefined, 8_000)).then(status => {
        if (!alive) return
        if (status === null) {
          timer = window.setTimeout(() => check(attempt + 1), askAgainMs(attempt))
          return
        }
        setServed(serves(status, [PROJECT_PINS_CAPABILITY]))
      })
    check(0)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [connected, profile])

  const reload = useCallback(async () => {
    const scope = requests.current
    // HTTP writes can finish after a socket reconnect. Read into the active
    // generation of this board, never into a different folder or profile.
    if (!scope?.board.connected) return
    const revision = ++scope.latest
    const latest = () => requests.current === scope && revision === scope.latest
    try {
      const listed = parsePins(await gateway.http('GET', listPath(board.folder, board.profile)))
      if (!latest()) return
      if (!listed) throw new Error(t('The CollaborativeIA notifier plugin gave an unexpected answer. Update it on your Hermes host and try again.'))
      setItems(listed)
      setError(null)
    } catch (e) {
      if (latest()) setError(reason(e))
    }
  }, [board])

  useEffect(() => {
    setItems(null)
    setError(null)
    if (connected && served) void reload()
  }, [connected, served, reload])

  const change = async (action: 'add' | 'edit' | 'remove', body: Record<string, unknown>) => {
    const scope = requests.current
    if (scope?.board !== board || !board.connected) return false
    setPending(n => n + 1)
    try {
      await gateway.http('POST', actionPath(action, profile), { folder, ...body }, 90_000)
      return !!requests.current
    } catch (e) {
      if (requests.current) void tell(t('Couldn’t update the pinboard: {reason}', { reason: reason(e) }))
      return false
    } finally {
      if (requests.current) {
        setPending(n => n - 1)
        void reload()
      }
    }
  }

  const pinFiles = async (files: FileList | File[]) => {
    const scope = requests.current
    if (scope?.board !== board || !board.connected) return
    const interrupted = (file: File) => {
      if (requests.current === scope) return false
      if (requests.current) void tell(t('Couldn’t update the pinboard: {reason}', { reason: `${file.name} — ${t('The connection to Hermes dropped.')}` }))
      return true
    }
    for (const file of Array.from(files)) {
      if (interrupted(file)) return
      if (file.size > MAX_FILE_BYTES) {
        void tell(t('{name} is larger than the {limit} MB a pinned file can be.', { name: file.name, limit: MAX_FILE_BYTES / (1024 * 1024) }))
        continue
      }
      let data: string
      try {
        data = base64Of(await file.arrayBuffer())
      } catch (e) {
        if (requests.current === scope) void tell(t('Couldn’t update the pinboard: {reason}', { reason: reason(e) }))
        break
      }
      if (interrupted(file)) return
      if (!(await change('add', { kind: 'file', name: file.name, data, by: PINNED_BY }))) break
    }
  }

  const unpin = async (item: PinnedItem) => {
    if (await ask(t('Unpin {name}?', { name: item.title }), { confirm: t('Unpin'), destructive: true })) {
      await change('remove', { id: item.id })
    }
  }

  const open = (item: PinnedItem) => {
    if (item.kind === 'link' && item.url) window.open(item.url, '_blank', 'noopener')
    else if (item.kind === 'note') setEditing({ kind: 'note', item })
    else if (item.path) setViewing(item)
  }

  if (!served && !editing) return null
  return (
    <div
      role="group"
      aria-label={t('Pinned')}
      className={dropping && served ? 'project-pins dropping' : 'project-pins'}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(served)
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={e => {
        // only Files drops belong to the board; a dragged text snippet keeps its default for the editor's fields
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(false)
        if (!served || !e.dataTransfer.files.length) return
        void pinFiles(e.dataTransfer.files)
      }}
    >
      <div className="sect project-lane project-pins-head">
        <Icon name="pin" />
        <span>{t('Pinned')}</span>
        {items?.length ? <span className="meta">{items.length}</span> : null}
        <button
          className="round small"
          aria-label={t('Add')}
          title={t('Add')}
          aria-haspopup="menu"
          disabled={!connected || !served || saving}
          onClick={e => {
            const box = e.currentTarget.getBoundingClientRect()
            addMenu.setOpen({ x: box.right, y: box.bottom + 4, fromRight: true })
          }}
        >
          <Icon name="plus" />
        </button>
      </div>
      {error ? <div className="empty">{t('Couldn’t read the pinboard: {reason}', { reason: error })}</div> : null}
      {items && !items.length && !error ? (
        <div className="empty project-pins-empty">{t('Pin notes, files and links every new chat in this project starts with.')}</div>
      ) : null}
      {(items ?? []).map(item => {
        const subtitle = pinSubtitle(item)
        return (
          <button
            key={item.id}
            className="row project-pin"
            title={item.by ? `${item.title} · ${item.by}` : item.title}
            onClick={() => open(item)}
            onContextMenu={e => {
              e.preventDefault()
              setMenuItem(item)
              rowMenu.setOpen({ x: e.clientX, y: e.clientY })
            }}
          >
            <span className="row-top">
              <span className="row-title">
                <Icon name={ICONS[item.kind]} />
                {item.title}
              </span>
              {item.kind === 'file' && item.size !== undefined ? <span className="meta row-time">{sizeText(item.size)}</span> : null}
            </span>
            {subtitle && subtitle !== item.title ? <span className="meta">{subtitle}</span> : null}
          </button>
        )
      })}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-label={t('Pin a file')}
        onChange={e => {
          const files = e.currentTarget.files
          if (files?.length) void pinFiles(Array.from(files))
          e.currentTarget.value = ''
        }}
      />
      <HeaderMenu
        menu={addMenu}
        items={[
          { key: 'note', label: t('Pin a note'), onClick: () => setEditing({ kind: 'note' }) },
          { key: 'link', label: t('Pin a link'), onClick: () => setEditing({ kind: 'link' }) },
          { key: 'file', label: t('Pin a file'), onClick: () => picker.current?.click() }
        ]}
      />
      <HeaderMenu
        menu={rowMenu}
        items={
          rowMenu.open && menuItem
            ? [
                ...(menuItem.kind === 'file'
                  ? []
                  : [{ key: 'edit', label: t('Edit'), onClick: () => setEditing({ kind: menuItem.kind as 'note' | 'link', item: menuItem }) }]),
                { key: 'unpin', label: t('Unpin'), danger: true, onClick: () => void unpin(menuItem) }
              ]
            : []
        }
      />
      {editing ? (
        <PinEditor
          key={editing.item?.id ?? editing.kind}
          editing={editing}
          saving={saving || !connected || !served}
          onCancel={() => setEditing(null)}
          onSave={async body => {
            const ok = editing.item
              ? await change('edit', { id: editing.item.id, expected_updated_at: editing.item.updatedAt, ...body })
              : await change('add', { kind: editing.kind, by: PINNED_BY, ...body })
            if (ok) setEditing(current => current === editing ? null : current)
          }}
        />
      ) : null}
      {viewing?.path ? (
        <FileViewer
          file={{ path: viewing.path, profile: profile ?? undefined, saving, onDownload: () => void saveHostFile(viewing.path!, profile).then(sayIfFailed) }}
          name={viewing.title}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </div>
  )
}

/** A note's or a link's sheet, in the look of Conduit's own dialogs: a note's title and text, a link's title, address and line. */
function PinEditor({
  editing,
  saving,
  onCancel,
  onSave
}: {
  editing: Editing
  saving: boolean
  onCancel: () => void
  onSave: (body: Record<string, string>) => void
}) {
  const note = editing.kind === 'note'
  const [title, setTitle] = useState(editing.item?.title ?? '')
  const [text, setText] = useState((note ? editing.item?.text : editing.item?.url) ?? '')
  const [line, setLine] = useState(editing.item?.line ?? '')
  const body = draftBody(editing.kind, { title, text, line })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])
  return (
    <div className="shortcuts-backdrop dialog-backdrop" onMouseDown={e => e.stopPropagation()} onClick={onCancel}>
      <form
        className="shortcuts-sheet consent-sheet conduit-dialog project-pin-editor"
        role="dialog"
        aria-modal="true"
        aria-label={note ? t('Pin a note') : t('Pin a link')}
        onClick={e => e.stopPropagation()}
        onSubmit={e => {
          e.preventDefault()
          if (body && !saving) onSave(body)
        }}
      >
        <h2>{note ? t('Pin a note') : t('Pin a link')}</h2>
        <label>
          {t('Title')}
          <input className="conduit-dialog-field" value={title} maxLength={MAX_TITLE} onChange={e => setTitle(e.target.value)} autoFocus={!note || !!editing.item} />
        </label>
        {note ? (
          <label>
            {t('Text')}
            <textarea className="conduit-dialog-field" rows={8} value={text} maxLength={MAX_NOTE} onChange={e => setText(e.target.value)} autoFocus={!editing.item} />
          </label>
        ) : (
          <>
            <label>
              {t('Address')}
              <input className="conduit-dialog-field" type="url" value={text} maxLength={MAX_URL} onChange={e => setText(e.target.value)} placeholder="https://" />
            </label>
            {text.trim() && !body ? (
              <div className="error-text" role="alert">
                {t('A link needs a valid http:// or https:// web address.')}
              </div>
            ) : null}
            <label>
              {t('Description')}
              <input className="conduit-dialog-field" value={line} maxLength={MAX_LINE} onChange={e => setLine(e.target.value)} />
            </label>
          </>
        )}
        <div className="consent-actions">
          <button type="button" className="secondary" onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button type="submit" className="primary" disabled={!body || saving}>
            {t('Save')}
          </button>
        </div>
      </form>
    </div>
  )
}
