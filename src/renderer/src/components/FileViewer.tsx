import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { isPagePath, stagedViewName, viewedType } from '@shared/viewFileRules'
import { isPastedTextName, type StagedAttachment } from '../state/attachments'
import { changePath, listPath, parseListing, parsePreview, readTextPath } from '../state/workspace'
import { askPluginStatus, askAgainMs, serves, STATUS_PATH } from '../state/plugin'
import { WORKSPACE_FILES_CAPABILITY, canEditPath, editRoot, editVersion, hasUnsavedWords, isConfiguration, readBack, saveOutcome, saveRefused, unsettledAfter } from '../state/artifactEditing'
import { usePageDialogs } from '../state/dialogs'
import { DelimitedPreview, type KeptTable } from './DelimitedPreview'
import { HeldButton } from './HeldButton'
import { Markdown } from './Markdown'
import { PageFrame, pageAddress } from './PagePreview'
import { inSelectMenu } from './Select'
import { openPageInBrowser, saveFromUrl } from '../state/saveMedia'
import { insertTwoSpaces, isIndentTab } from '../state/editorTab'
import { OverWindow } from './OverWindow'

/** How the viewer shows a file, by its name: a page, a copy (picture, sound, video, PDF) or its text. */
export type ViewerKind = 'page' | 'image' | 'audio' | 'video' | 'pdf' | 'markdown' | 'text'

export function viewerKind(path: string): ViewerKind {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''
  if (isPagePath(path)) return 'page'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  // What Conduit can draw from a copy goes by the copy's type; anything else (a HEIC, an AVI) is read as text, which says it isn't.
  const type = viewedType(path) ?? ''
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('audio/')) return 'audio'
  if (type.startsWith('video/')) return 'video'
  if (type === 'application/pdf') return 'pdf'
  return 'text'
}

type Shown = { url: string } | { text: string; truncated?: boolean } | { error: string } | null

/** How a file staged in the composer is shown: by its name, or its type when its name doesn't say; a page as its text, since it isn't on the host to draw. */
export function stagedViewerKind(staged: Pick<StagedAttachment, 'name' | 'mime'>): ViewerKind {
  const kind = viewerKind(stagedViewName(staged.name, staged.mime) ?? staged.name)
  if (kind === 'page') return 'text'
  // A recording in a video container (an audio-only .webm) plays as sound.
  return kind === 'video' && staged.mime.toLowerCase().startsWith('audio/') ? 'audio' : kind
}

/** A staged file's words, or null when its bytes aren't UTF-8 text. */
export function stagedText(base64: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.includes('\u0000') ? null : text
  } catch {
    return null
  }
}

/** Where the viewer's file is: on the Hermes host, which Download saves, or staged in the composer, not sent yet. */
export type ViewedFile =
  | { path: string; profile?: string; saving: boolean; onDownload: () => void }
  | { staged: ViewedBytes; onDownload?: () => void }
  | { reading: 'now' | 'failed' }

/** What the viewer needs of a file whose bytes are here: a staged file, or one read back for a sent message. */
export type ViewedBytes = Pick<StagedAttachment, 'name' | 'mime' | 'base64'>

type FileViewerProps = { file: ViewedFile; name: string; onClose: () => void }

/**
 * A file a chat's file card opens, over the window, as the phone's card opens
 * it in its viewers (desktop#554): a page in the sandboxed frame `::preview`
 * draws in, a picture, sound, video or PDF from a copy Conduit downloads
 * (viewFiles.ts), a Markdown file formatted, other text as it is. A file that
 * isn't text and none of those says so, and Download stays in its header,
 * with Open in Browser for a page (Eric 2026-11-25). A file staged in the
 * composer opens here too, from its chip, to check before it's sent
 * (desktop#611): from a copy of its bytes, its text read from them, a page as
 * its text; it has no Download, being the person's own file. A sent
 * message's file read back as bytes (`BytesViewer`) opens the same way, and
 * says it is loading, or couldn't be opened, until they're here.
 */
export function FileViewer(props: FileViewerProps) {
  const { file } = props
  if (!('path' in file)) {
    // Never render a copy's old media URL as the next file type while its read starts.
    const key = 'reading' in file ? file.reading : JSON.stringify(['staged', file.staged.name, file.staged.mime])
    return <FileView key={key} {...props} />
  }
  // Text reads, folder listings and saves all omit the default profile from the request.
  const kind = viewerKind(file.path)
  const profile = kind === 'text' || kind === 'markdown' ? file.profile || 'default' : file.profile
  // Within the window's dashboard, retire pending reads, saves and questions with the file they belong to.
  return <FileView key={JSON.stringify([profile, file.path])} {...props} profile={profile} />
}

function FileView({ file, name, onClose, profile }: FileViewerProps & { profile?: string }) {
  // Its questions go with it: a late Replace never saves over another Hermes' file (issue 1646).
  const { ask } = usePageDialogs()
  const staged = 'staged' in file ? file.staged : null
  const path = 'path' in file ? file.path : ''
  const kind = staged ? stagedViewerKind(staged) : viewerKind(path)
  const reading = 'reading' in file ? file.reading : null
  const [shown, setShown] = useState<Shown>(null)
  /**
   * A file on the host whose words the viewer shows is edited here, as the
   * Folder's tab edits it (issue 1627): the same plugin save, versioned by
   * the date its folder listed, so a file that changed on the host meanwhile
   * asks first. A kept copy, a page, a picture or sound, and a configuration
   * or environment file stay read-only.
   */
  const editHere = !!path && (kind === 'markdown' || kind === 'text') && canEditPath(path) && !isConfiguration(path)
  const [savesFiles, setSavesFiles] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [version, setVersion] = useState<number | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const pendingSave = useRef<string | null>(null)
  /** The text of a save that failed without a refusal, while the host may hold it (hermes-conduit#5372). */
  const unsettledSave = useRef<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  /** One question at a time: a second Escape under an open ask leaves that ask to the dialog's own Escape. */
  const asking = useRef(false)
  const askOnce = async (question: string) => {
    asking.current = true
    try {
      return await ask(question)
    } finally {
      asking.current = false
    }
  }
  // Whether this profile's plugin saves files (its workspace routes), for the header's Edit.
  useEffect(() => {
    if (!editHere) return
    let live = true
    let timer = 0
    // An ask that couldn't tell (a timeout, a restart just after an update) is asked again, as Artifacts' is.
    const status = profile && profile !== 'default' ? `${STATUS_PATH}?profile=${encodeURIComponent(profile)}` : STATUS_PATH
    const read = (attempt: number) =>
      void askPluginStatus(() => gateway.http('GET', status, undefined, 8_000)).then(answer => {
        if (!live) return
        if (answer === null && attempt < 2) {
          timer = window.setTimeout(() => read(attempt + 1), askAgainMs(attempt))
          return
        }
        setSavesFiles(!!answer && serves(answer, [WORKSPACE_FILES_CAPABILITY]))
      })
    read(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [editHere, profile])
  const [opening, setOpening] = useState(false)
  const pendingEdit = useRef(false)
  /** The ticket this viewer's copy is held by, while a picture, sound, video or PDF is shown from it (desktop#2546). */
  const viewTicket = useRef<string | null>(null)
  // A table's filter, sort and page, through an edit.
  const table = useMemo<KeptTable>(() => ({ current: null }), [path, staged])
  useEffect(() => {
    return () => {
      pendingEdit.current = false
    }
  }, [])
  useEffect(() => {
    let live = true
    setShown(null)
    // Edit can finish its own fresh read (and even save) before the opening preview arrives.
    const show = (next: Shown) => live && setShown(current => current ?? next)
    const failed = (e: unknown) => show({ error: e instanceof Error && e.message ? e.message : t("Couldn't open this file.") })
    if (reading) {
      if (reading === 'failed') show({ error: t("Couldn't open this file.") })
    } else if (staged) {
      if (kind === 'markdown' || kind === 'text') {
        const text = stagedText(staged.base64)
        show(text === null ? { error: t("This file isn't text, so it can't be shown here.") } : { text })
      } else {
        // Closing the viewer, or its file changing, stops a copy still downloading, and lets a shown one go (desktop#2546).
        const ticket = crypto.randomUUID()
        viewTicket.current = ticket
        window.conduit.viewStagedFile(staged.name, staged.mime, staged.base64, ticket).then(answer => show('url' in answer ? { url: answer.url } : { error: answer.error }), failed)
        return () => {
          live = false
          if (viewTicket.current === ticket) viewTicket.current = null
          window.conduit.cancelViewHostFile(ticket)
        }
      }
    } else if (kind === 'page') {
      void pageAddress(path, profile).then(url => show(url ? { url } : { error: t("Couldn't open this file.") }), failed)
    } else if (kind === 'markdown' || kind === 'text') {
      gateway
        .http('GET', readTextPath(path, profile), undefined, 30_000)
        .then(raw => {
          const preview = parsePreview(raw)
          show(preview.binary ? { error: t("This file isn't text, so it can't be shown here.") } : { text: preview.text, truncated: preview.truncated })
        })
        .catch(failed)
    } else {
      // Closing the viewer, or its file changing, stops a copy still downloading, and lets the copy it showed go (desktop#2546).
      const ticket = crypto.randomUUID()
      viewTicket.current = ticket
      window.conduit.viewHostFile(path, profile, ticket).then(answer => show('url' in answer ? { url: answer.url } : { error: answer.error }), failed)
      return () => {
        live = false
        if (viewTicket.current === ticket) viewTicket.current = null
        window.conduit.cancelViewHostFile(ticket)
      }
    }
    return () => {
      live = false
    }
  }, [path, profile, kind, staged, reading])
  /** Edit: the version its folder lists, then its whole text read again, the Folder's own save (issue 1627). */
  const startEdit = async () => {
    if (pendingEdit.current) return
    pendingEdit.current = true
    setOpening(true)
    setNote(null)
    try {
      const root = editRoot(path)
      const found = editVersion(path, parseListing(await gateway.http('GET', listPath(root, root, profile))))
      if (!pendingEdit.current) return
      if (found === undefined) throw new Error(t("This file couldn't be opened for editing."))
      const preview = parsePreview(await gateway.http('GET', readTextPath(path, profile), undefined, 30_000))
      if (!pendingEdit.current) return
      if (preview.binary || preview.truncated) throw new Error(t("This file couldn't be opened for editing."))
      setVersion(found)
      setShown({ text: preview.text })
      setDraft(preview.text)
    } catch (e) {
      setNote(e instanceof Error && e.message ? e.message : t("This file couldn't be opened for editing."))
    } finally {
      pendingEdit.current = false
      setOpening(false)
    }
  }
  /** Save: over the version editing began from, and (asked first) whatever the host has now when it moved on. */
  const save = async (replace = false) => {
    const content = draftRef.current
    if (content === null || pendingSave.current !== null) return
    pendingSave.current = content
    setSaving(true)
    setNote(null)
    const root = editRoot(path)
    const landed = (dated: number | undefined) => {
      unsettledSave.current = null
      setVersion(dated ?? version)
      setShown({ text: content })
      // Text typed while the save ran stays as changes on the saved file, as the Folder keeps it.
      if (draftRef.current === content) setDraft(null)
    }
    try {
      const answer = (await gateway.http('POST', changePath('save', profile), {
        root,
        path,
        content,
        ...(replace || version === undefined ? {} : { expected_mtime: version / 1000 })
      })) as { entry?: { mtime?: unknown } } | null
      // A save answered without a date: list the folder again, else keep the old one, so the next save doesn't ask falsely.
      let dated = typeof answer?.entry?.mtime === 'number' ? answer.entry.mtime * 1000 : undefined
      if (dated === undefined)
        dated = await gateway
          .http('GET', listPath(root, root, profile))
          .then(raw => editVersion(path, parseListing(raw)))
          .catch(() => undefined)
      landed(dated)
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      const refused = saveRefused(e)
      const now = refused ? null : await readBack(gateway.http, root, path, profile)
      const read = shown && 'text' in shown ? shown.text : undefined
      const outcome = refused ? 'refused' : saveOutcome(content, read, now?.text)
      pendingSave.current = null
      setSaving(false)
      if (outcome === 'landed') return landed(now?.version)
      unsettledSave.current = unsettledAfter(outcome, content, read, unsettledSave.current ?? undefined) ?? null
      if ((e as { code?: unknown }).code === 409 && (await askOnce(`${text}\n\n${t('Replace it with your changes?')}`))) return save(true)
      setNote(text)
      return
    }
    pendingSave.current = null
    setSaving(false)
  }
  /** Whether leaving the editor drops words typed here. */
  const dropsWords = () =>
    hasUnsavedWords(draftRef.current ?? undefined, shown && 'text' in shown ? shown.text : undefined, pendingSave.current ?? undefined, unsettledSave.current ?? undefined)
  /** Done and Escape, asking first when the words typed here would go. */
  const close = useCallback(async () => {
    // An ask is up: Escape belongs to its dialog, which cancels it.
    if (asking.current) return
    if (dropsWords() && !(await askOnce(t('Discard unsaved changes?')))) return
    setDraft(null)
    onClose()
  }, [shown, onClose])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inSelectMenu(event)) {
        event.preventDefault()
        event.stopPropagation()
        void close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])
  /** A picture, sound or video that couldn't show its copy: let it go now, since the effect's cleanup only runs when the viewer closes. */
  const unplayable = () => {
    if (viewTicket.current) {
      window.conduit.cancelViewHostFile(viewTicket.current)
      viewTicket.current = null
    }
    setShown({ error: t("Couldn't open this file.") })
  }
  const body = () => {
    if (draft !== null)
      return (
        <textarea
          className="ws-editor"
          aria-label={name}
          value={draft}
          spellCheck={false}
          autoFocus
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              void save()
            } else if (isIndentTab(e)) {
              // The Folder editor's Tab: two spaces where the caret is, as code is indented.
              e.preventDefault()
              const el = e.currentTarget
              const next = insertTwoSpaces(draft, el.selectionStart, el.selectionEnd)
              setDraft(next.draft)
              requestAnimationFrame(() => el.setSelectionRange(next.caret, next.caret))
            }
          }}
        />
      )
    if (shown === null) return <p className="meta file-viewer-note">{t('Loading…')}</p>
    if ('error' in shown) return <p className="meta file-viewer-note" role="alert">{shown.error}</p>
    if ('text' in shown)
      return kind === 'markdown' ? (
        <div className="file-viewer-text file-viewer-markdown" role="region" aria-label={name} tabIndex={0}>
          <Markdown text={shown.text} />
        </div>
      ) : (
        <DelimitedPreview path={staged?.name ?? path} text={shown.text} truncated={shown.truncated} kept={table}>
          {/* A stop for Tab, so the arrows scroll it. */}
          <pre className={isPastedTextName(staged?.name ?? path) ? 'file-viewer-text file-viewer-paste' : 'ws-code file-viewer-text'} role="region" aria-label={name} tabIndex={0}>{shown.text}</pre>
        </DelimitedPreview>
      )
    switch (kind) {
      case 'page':
        return <PageFrame url={shown.url} title={name} onEscape={onClose} />
      case 'image':
        return (
          <div className="file-viewer-media">
            <img src={shown.url} alt={name} onError={unplayable} />
          </div>
        )
      case 'audio':
        return (
          <div className="file-viewer-media">
            <audio controls autoPlay aria-label={name} src={shown.url} onError={unplayable} />
          </div>
        )
      case 'video':
        return (
          <div className="file-viewer-media">
            <video controls autoPlay aria-label={name} src={shown.url} onError={unplayable} />
          </div>
        )
      default:
        return <iframe className="file-viewer-pdf" title={name} src={shown.url} />
    }
  }
  // `assistant`: drawn on the page now, it keeps the reply's text styles (Markdown, code) it had inside the reply.
  // It takes the focus itself, not its first button: a held Enter would press that.
  return (
    <OverWindow>
      <div className="page-full file-viewer assistant" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
        <div className="page-full-head">
          <span className="page-preview-name" title={path || name}>
            {name}
          </span>
          {draft !== null ? (
            <>
              <HeldButton
                className="secondary"
                held={saving}
                onClick={async () => {
                  if (dropsWords() && !(await askOnce(t('Discard unsaved changes?')))) return
                  unsettledSave.current = null
                  setDraft(null)
                  setNote(null)
                }}
              >
                {t('Cancel')}
              </HeldButton>
              <HeldButton className="primary" held={saving} onClick={() => void save()}>
                {saving ? t('Saving…') : t('Save')}
              </HeldButton>
            </>
          ) : (
            <>
              {'path' in file && kind === 'page' ? (
                <button className="secondary" onClick={() => void openPageInBrowser(path, profile)}>
                  {t('Open in Browser')}
                </button>
              ) : null}
              {'path' in file || ('staged' in file && file.onDownload) ? (
                <HeldButton className="secondary" held={'path' in file && file.saving} onClick={file.onDownload!}>
                  {t('Download')}
                </HeldButton>
              ) : null}
              {editHere && savesFiles ? (
                <HeldButton className="secondary" held={opening} onClick={() => void startEdit()}>
                  {t('Edit')}
                </HeldButton>
              ) : null}
            </>
          )}
          <button className="secondary" onClick={() => void close()}>
            {t('Done')}
          </button>
        </div>
        {note ? <p className="meta file-viewer-note" role="alert">{note}</p> : null}
        {body()}
      </div>
    </OverWindow>
  )
}

/**
 * A sent message's file whose bytes are read when it's opened (a room's file,
 * from Hermes or the plugin's store), shown as a staged file is. A read that
 * answers null, or fails, says the file couldn't be opened. `downloads`: a file of another combined dashboard's
 * host, which Download saves from the bytes read.
 */
export function BytesViewer({ read, name, onClose, downloads = false }: { read: () => Promise<ViewedBytes | null>; name: string; onClose: () => void; downloads?: boolean }) {
  const [bytes, setBytes] = useState<ViewedBytes | null | undefined>(undefined)
  const reader = useRef(read)
  useEffect(() => {
    let live = true
    reader.current().then(
      answer => live && setBytes(answer),
      () => live && setBytes(null)
    )
    return () => {
      live = false
    }
  }, [])
  const file = useMemo<ViewedFile>(
    () =>
      bytes
        ? { staged: bytes, onDownload: downloads ? () => void saveFromUrl(`data:${bytes.mime};base64,${bytes.base64}`, name) : undefined }
        : { reading: bytes === null ? 'failed' : 'now' },
    [bytes, downloads, name]
  )
  return <FileViewer file={file} name={name} onClose={onClose} />
}
